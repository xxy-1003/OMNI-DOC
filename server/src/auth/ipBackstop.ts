/**
 * Per-address progressive backstop across the throttled auth endpoints (T13.21, NR15.27).
 *
 * The library's rateLimit gives each path its own small budget. This adds one more bucket per
 * client address over all of them: after `max` requests in a window the address is blocked, for
 * longer each time it happens again. With `persistence` (hosted mode, T13.11) the counters live in
 * the account database (table ip_counters, migration 0003) under an HMAC of the grouped address,
 * so a restart does not forget them. Without it they are in memory (unit tests, DB failure
 * fallback). The address comes from Express req.ip, so a client-set X-Forwarded-For counts only
 * when OMNI_TRUST_PROXY says so. IPv6 is grouped by /64.
 */
import { createHmac } from "node:crypto";
import { logEvent } from "../http/logging";
import type { AccountStore, IpCounterRow } from "./accountStore";
import { IP_BACKSTOP, RETRY_AFTER_MAX_SECONDS, RETRY_AFTER_STEP_SECONDS, type IpBackstopRule } from "./authConfig";

export type BackstopDecision = { allowed: true } | { allowed: false; retryAfterSeconds: number };

export type IpBackstop = {
  check(ip: string | undefined): BackstopDecision;
  /** Number of tracked addresses (tests). */
  size(): number;
};

type Entry = { windowStart: number; count: number; strikes: number; blockedUntil: number; lastStrike: number; touched: number };

/** Groups an address: IPv6 by /64, everything else as is. */
export function bucketOf(ip: string | undefined): string {
  if (!ip) return "unknown";
  let value = ip.toLowerCase();
  if (value.startsWith("::ffff:") && value.includes(".")) return value.slice(7); // IPv4-mapped
  const zone = value.indexOf("%");
  if (zone >= 0) value = value.slice(0, zone);
  if (!value.includes(":")) return value;
  const [head, tail = ""] = value.split("::");
  const headParts = head ? head.split(":") : [];
  const tailParts = value.includes("::") && tail ? tail.split(":") : [];
  const missing = value.includes("::") ? 8 - headParts.length - tailParts.length : 0;
  const groups = [...headParts, ...Array<string>(Math.max(0, missing)).fill("0"), ...tailParts];
  return `v6:${groups.slice(0, 4).map((g) => g.padStart(4, "0")).join(":")}`;
}

/** Rounds a wait up to a multiple of RETRY_AFTER_STEP_SECONDS and caps it. Never below one step. */
export function roundRetryAfter(seconds: number): number {
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 1;
  const rounded = Math.ceil(safe / RETRY_AFTER_STEP_SECONDS) * RETRY_AFTER_STEP_SECONDS;
  return Math.min(Math.max(rounded, RETRY_AFTER_STEP_SECONDS), RETRY_AFTER_MAX_SECONDS);
}

/** One step of the backstop for an address: counts the request and decides. Pure (entry is replaced). */
export function advanceBackstop(
  previous: Entry | undefined,
  t: number,
  rule: Pick<IpBackstopRule, "windowSeconds" | "max" | "blockSeconds" | "strikeMemorySeconds">
): { entry: Entry; decision: BackstopDecision } {
  const e: Entry = previous ? { ...previous } : { windowStart: t, count: 0, strikes: 0, blockedUntil: 0, lastStrike: 0, touched: t };
  e.touched = t;
  if (e.blockedUntil > t) {
    return { entry: e, decision: { allowed: false, retryAfterSeconds: roundRetryAfter((e.blockedUntil - t) / 1000) } };
  }
  if (t - e.windowStart >= rule.windowSeconds * 1000) {
    e.windowStart = t;
    e.count = 0;
  }
  e.count += 1;
  if (e.count <= rule.max) return { entry: e, decision: { allowed: true } };
  if (e.strikes > 0 && t - e.lastStrike > rule.strikeMemorySeconds * 1000) e.strikes = 0;
  const seconds = rule.blockSeconds[Math.min(e.strikes, rule.blockSeconds.length - 1)] ?? 60;
  e.strikes += 1;
  e.lastStrike = t;
  e.blockedUntil = t + seconds * 1000;
  e.windowStart = t;
  e.count = 0;
  return { entry: e, decision: { allowed: false, retryAfterSeconds: roundRetryAfter(seconds) } };
}

const toSeconds = (ms: number): number => Math.floor(ms / 1000);

const ENTRY_FROM_ROW = (row: IpCounterRow): Entry => ({
  windowStart: row.windowStart * 1000,
  count: row.count,
  strikes: row.strikes,
  blockedUntil: row.blockedUntil * 1000,
  lastStrike: row.lastStrike * 1000,
  touched: row.touched * 1000,
});

/** HMAC key of a grouped address. Never the address. `label` separates the counters of different kinds. */
export function ipCounterKey(secret: string, label: string, ip: string | undefined): string {
  return createHmac("sha256", secret).update(`omni:${label}:v1:${bucketOf(ip)}`).digest("hex");
}

export type IpBackstopPersistence = { store: AccountStore; secret: string };

/**
 * Backstop kept in the account database (T13.11, design 16.3.6: limits survive a restart).
 * Keys are HMACs of the grouped address, times are whole seconds, old rows are pruned and the
 * table is capped. If the database fails, the in-memory backstop answers instead (logged, no
 * detail) so a flood is still slowed down.
 */
function createPersistedBackstop(options: {
  now: () => Date;
  rule: IpBackstopRule;
  persistence: IpBackstopPersistence;
  fallback: IpBackstop;
}): IpBackstop {
  const { now, rule, persistence, fallback } = options;
  const { store, secret } = persistence;
  return {
    size: () => store.countIpCounters("backstop"),
    check(ip) {
      const t = now().getTime();
      const keyHash = ipCounterKey(secret, "ip-backstop", ip);
      try {
        return store.updateIpCounter("backstop", keyHash, (current) => {
          const { entry, decision } = advanceBackstop(current ? ENTRY_FROM_ROW(current) : undefined, t, rule);
          const next: IpCounterRow = {
            kind: "backstop",
            keyHash,
            windowStart: toSeconds(entry.windowStart),
            count: entry.count,
            strikes: entry.strikes,
            blockedUntil: Math.ceil(entry.blockedUntil / 1000),
            lastStrike: toSeconds(entry.lastStrike),
            touched: toSeconds(entry.touched),
          };
          if (!current) {
            // New address: drop what is no longer needed, then keep the table within its cap.
            const nowSec = toSeconds(t);
            store.pruneIpCounters("backstop", nowSec - (rule.strikeMemorySeconds + rule.windowSeconds), nowSec);
            store.trimIpCounters("backstop", Math.max(0, rule.maxTrackedAddresses - 1));
          }
          return { next, result: decision };
        });
      } catch {
        logEvent("abuse.backstop-store-failed", {}, "error");
        return fallback.check(ip);
      }
    },
  };
}

export function createIpBackstop(
  options: { now?: () => Date; rule?: Partial<IpBackstopRule>; persistence?: IpBackstopPersistence } = {}
): IpBackstop {
  const now = options.now ?? (() => new Date());
  const rule: IpBackstopRule = { ...IP_BACKSTOP, ...options.rule };
  const memory = createMemoryBackstop(now, rule);
  return options.persistence ? createPersistedBackstop({ now, rule, persistence: options.persistence, fallback: memory }) : memory;
}

function createMemoryBackstop(now: () => Date, rule: IpBackstopRule): IpBackstop {
  const entries = new Map<string, Entry>();

  const evict = (t: number): void => {
    if (entries.size < rule.maxTrackedAddresses) return;
    for (const [key, e] of entries) {
      if (e.blockedUntil <= t && t - e.touched > rule.windowSeconds * 1000) entries.delete(key);
    }
    // Still full: drop the least recently used unblocked entries (Map iterates in insertion order).
    for (const [key, e] of entries) {
      if (entries.size < rule.maxTrackedAddresses) break;
      if (e.blockedUntil <= t) entries.delete(key);
    }
  };

  return {
    size: () => entries.size,
    check(ip) {
      const t = now().getTime();
      const key = bucketOf(ip);
      const previous = entries.get(key);
      if (!previous) evict(t);
      const { entry, decision } = advanceBackstop(previous, t, rule);
      entries.delete(key); // re-insert so the Map stays in recently-used order
      entries.set(key, entry);
      return decision;
    },
  };
}
