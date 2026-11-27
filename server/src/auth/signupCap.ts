/**
 * Daily cap on sign-ups per client address (T13.11, NR15.18, NR15.27).
 *
 * Counted in the account database (table ip_counters, kind "signup-day") under an HMAC of the
 * grouped address, per UTC day, so a restart does not reset it. Every sign-up that the server
 * answers with 200 counts, whether the address was new or already registered: the answer to a
 * sign-up must not depend on whether the email exists (NR15.24), and a cap that only counted new
 * accounts would show that difference once it is reached.
 *
 * Over the cap the router answers the same generic 429 as every other limit. Nothing here is
 * shown to a client. A database failure lets the request through (logged, no detail): the library
 * rate limit and the backstop still apply to sign-up.
 */
import { logEvent } from "../http/logging";
import type { AccountStore, IpCounterRow } from "./accountStore";
import { ipCounterKey, roundRetryAfter } from "./ipBackstop";

export type SignupCap = {
  /** True when the address has used its sign-ups for today. Pure read. */
  isFull(ip: string | undefined): { full: false } | { full: true; retryAfterSeconds: number };
  /** Counts one answered sign-up for the address. */
  record(ip: string | undefined): void;
};

const DAY_SECONDS = 24 * 60 * 60;
/** Rows of finished days are kept this long, then deleted. */
const RETENTION_SECONDS = 2 * DAY_SECONDS;
const MAX_ROWS = 50_000;

export function createSignupCap(options: {
  store: AccountStore;
  secret: string;
  perDay: number;
  now?: () => Date;
}): SignupCap {
  const { store, secret, perDay } = options;
  const now = options.now ?? (() => new Date());
  const dayStart = (): number => Math.floor(now().getTime() / 1000 / DAY_SECONDS) * DAY_SECONDS;
  const key = (ip: string | undefined): string => ipCounterKey(secret, "signup-day", ip);

  return {
    isFull(ip) {
      try {
        const today = dayStart();
        const row = store.getIpCounter("signup-day", key(ip));
        if (row && row.windowStart === today && row.count >= perDay) {
          const untilMidnight = today + DAY_SECONDS - Math.floor(now().getTime() / 1000);
          return { full: true, retryAfterSeconds: roundRetryAfter(untilMidnight) };
        }
      } catch {
        logEvent("abuse.signup-cap-failed", {}, "error");
      }
      return { full: false };
    },
    record(ip) {
      try {
        const today = dayStart();
        const nowSec = Math.floor(now().getTime() / 1000);
        const keyHash = key(ip);
        store.updateIpCounter("signup-day", keyHash, (current) => {
          const count = current && current.windowStart === today ? current.count + 1 : 1;
          if (!current) {
            store.pruneIpCounters("signup-day", nowSec - RETENTION_SECONDS, nowSec);
            store.trimIpCounters("signup-day", MAX_ROWS - 1);
          }
          const next: IpCounterRow = {
            kind: "signup-day",
            keyHash,
            windowStart: today,
            count,
            strikes: 0,
            blockedUntil: 0,
            lastStrike: 0,
            touched: nowSec,
          };
          return { next, result: undefined };
        });
      } catch {
        logEvent("abuse.signup-cap-failed", {}, "error");
      }
    },
  };
}
