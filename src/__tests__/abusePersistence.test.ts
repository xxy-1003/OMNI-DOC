/**
 * T13.11: the per-address abuse counters survive a restart (design 16.3.6, NR15.27).
 * Migration 0003 (ip_counters), the persisted IP backstop and the daily sign-up cap: restart
 * simulation (a new store on the same file keeps the counters), HMAC keys, coarse times, pruning,
 * size cap, fallback when the database fails, and the same through real Express.
 * Temp roots under os.tmpdir(), keep-alive loopbackAgent, no network, nothing in server/data.
 */
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openAccountStore, type AccountStore } from "../../server/src/auth/accountStore";
import { RATE_LIMITED_BODY } from "../../server/src/auth/authConfig";
import { bucketOf, createIpBackstop, ipCounterKey } from "../../server/src/auth/ipBackstop";
import { REQUIRED_TABLES, loadMigrations, migrate } from "../../server/src/auth/migrator";
import { createSignupCap } from "../../server/src/auth/signupCap";
import { setGatewayForTests } from "../../server/src/gateway";
import { PASSWORD, startAbuseEnv, type AbuseEnv } from "./helpers/abuseEnv";

const serverRequire = createRequire(path.resolve(__dirname, "..", "..", "server", "package.json"));
const Database = serverRequire("better-sqlite3") as typeof import("better-sqlite3");

vi.setConfig({ testTimeout: 60000 });

const SECRET = "t13-11-persistence-secret-0123456789abcdef";
const T0 = Date.parse("2030-01-01T00:00:00.000Z");
const IP = "203.0.113.77";

let tmp = "";
let counter = 0;
const stores: AccountStore[] = [];
const envs: AbuseEnv[] = [];

function openStore(root: string, clock?: { t: number }): AccountStore {
  const store = openAccountStore({ dataRoot: root }, clock ? { now: () => new Date(clock.t) } : {});
  stores.push(store);
  return store;
}
const newRoot = (): string => path.join(tmp, `root-${++counter}`);

beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "omni-abuse-persist-"));
  for (const method of ["log", "error", "warn"] as const) vi.spyOn(console, method).mockImplementation(() => undefined);
});

afterEach(async () => {
  while (envs.length) await envs.pop()?.close();
  while (stores.length) {
    try {
      stores.pop()?.close();
    } catch {
      /* already closed */
    }
  }
  setGatewayForTests(null);
  vi.restoreAllMocks();
  rmSync(tmp, { recursive: true, force: true });
});

/* ------------------------------------------------------------------ migration 0003 */

describe("migration 0003", () => {
  it("is shipped as version 3 'ip_counters', upgrades an older database and keeps the schema check green", async () => {
    const all = loadMigrations();
    expect(all[2]).toMatchObject({ version: 3, name: "ip_counters" });
    expect(REQUIRED_TABLES).toContain("ip_counters");

    const root = newRoot();
    mkdirSync(path.join(root, "auth"), { recursive: true });
    const old = new Database(path.join(root, "auth", "auth.sqlite"));
    try {
      expect(migrate(old, all.slice(0, 2))).toEqual([1, 2]);
      expect(old.prepare(`SELECT name FROM sqlite_master WHERE name = 'ip_counters'`).get()).toBeUndefined();
    } finally {
      old.close();
    }
    const upgraded = openStore(root);
    expect(upgraded.db.prepare(`SELECT version FROM schema_migrations ORDER BY version`).all()).toEqual([{ version: 1 }, { version: 2 }, { version: 3 }]);
    expect(migrate(upgraded.db)).toEqual([]);
    // The table refuses an unknown kind and a key that is not a 64 character hash.
    const insert = upgraded.db.prepare(`INSERT INTO ip_counters (kind, keyHash, windowStart, touched) VALUES (?, ?, 0, 0)`);
    expect(() => insert.run("other", "a".repeat(64))).toThrow();
    expect(() => insert.run("backstop", "203.0.113.77")).toThrow();

    const env = await startAbuseEnv(tmp);
    envs.push(env);
    await expect(env.omni.assertSchemaCompatible()).resolves.toBeUndefined();
  });
});

/* ------------------------------------------------------------------ IP backstop */

describe("persisted IP backstop", () => {
  const rule = { max: 3, windowSeconds: 600, blockSeconds: [60, 300, 900], strikeMemorySeconds: 86_400 };
  const backstopOn = (store: AccountStore, clock: { t: number }, extra: Partial<typeof rule & { maxTrackedAddresses: number }> = {}) =>
    createIpBackstop({ now: () => new Date(clock.t), rule: { ...rule, ...extra }, persistence: { store, secret: SECRET } });

  it("a new store instance on the same file keeps the counters and the block (restart simulation)", () => {
    const root = newRoot();
    const clock = { t: T0 };
    const first = openStore(root, clock);
    const a = backstopOn(first, clock);
    expect([1, 2, 3].map(() => a.check(IP).allowed)).toEqual([true, true, true]);
    const blocked = a.check(IP);
    expect(blocked.allowed).toBe(false);
    first.close();

    // "Restart": a new connection, a new store object, a new backstop. Nothing is shared in memory.
    const second = openStore(root, clock);
    const b = backstopOn(second, clock);
    const stillBlocked = b.check(IP);
    expect(stillBlocked.allowed).toBe(false);
    expect(stillBlocked.allowed === false && stillBlocked.retryAfterSeconds % 30).toBe(0);
    expect(b.check("198.51.100.1").allowed).toBe(true); // another address is not affected

    // The block runs out, then the second strike is a longer block, still after a restart.
    clock.t += 61_000;
    expect([1, 2, 3].map(() => b.check(IP).allowed)).toEqual([true, true, true]);
    second.close();
    const third = openStore(root, clock);
    const c = backstopOn(third, clock);
    const second_block = c.check(IP);
    expect(second_block).toMatchObject({ allowed: false, retryAfterSeconds: 300 });
  });

  it("a count that is part-way through the window is kept across a restart", () => {
    const root = newRoot();
    const clock = { t: T0 };
    const first = openStore(root, clock);
    const a = backstopOn(first, clock);
    a.check(IP);
    a.check(IP);
    first.close();
    const b = backstopOn(openStore(root, clock), clock);
    expect(b.check(IP).allowed).toBe(true); // third
    expect(b.check(IP).allowed).toBe(false); // fourth
  });

  it("stores an HMAC of the grouped address and whole seconds, never the address", () => {
    const root = newRoot();
    const clock = { t: T0 + 1234 }; // not a whole second
    const store = openStore(root, clock);
    const backstop = backstopOn(store, clock);
    backstop.check(IP);
    backstop.check("2001:db8:abcd:12:aaaa:bbbb:cccc:dddd");
    backstop.check("2001:db8:abcd:12::1"); // same /64 as the previous one
    const rows = store.db.prepare(`SELECT * FROM ip_counters ORDER BY keyHash`).all() as Record<string, unknown>[];
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.keyHash).toMatch(/^[0-9a-f]{64}$/);
      for (const column of ["windowStart", "touched", "blockedUntil", "lastStrike", "count"]) {
        expect(Number.isInteger(row[column]), column).toBe(true);
      }
      expect(row.touched).toBe(Math.floor(clock.t / 1000));
    }
    expect(rows.map((r) => r.keyHash)).toContain(ipCounterKey(SECRET, "ip-backstop", IP));
    expect(ipCounterKey(SECRET, "ip-backstop", "2001:db8:abcd:12::1")).toBe(ipCounterKey(SECRET, "ip-backstop", "2001:db8:abcd:12:aaaa:bbbb:cccc:dddd"));
    // Neither the key of another secret nor of another kind matches.
    expect(ipCounterKey("another-secret-another-secret-0000000", "ip-backstop", IP)).not.toBe(ipCounterKey(SECRET, "ip-backstop", IP));
    expect(ipCounterKey(SECRET, "signup-day", IP)).not.toBe(ipCounterKey(SECRET, "ip-backstop", IP));
    expect(bucketOf(IP)).toBe(IP);

    // Not in the database file either (main file and write-ahead log).
    store.db.pragma("wal_checkpoint(TRUNCATE)");
    const dir = path.join(root, "auth");
    for (const name of readdirSync(dir)) {
      const bytes = readFileSync(path.join(dir, name)).toString("latin1");
      expect(bytes, name).not.toContain(IP);
      expect(bytes, name).not.toContain("2001:db8:abcd");
    }
  });

  it("prunes rows nobody needs any more when a new address arrives", () => {
    const clock = { t: T0 };
    const store = openStore(newRoot(), clock);
    const backstop = backstopOn(store, clock);
    backstop.check("198.51.100.1");
    backstop.check("198.51.100.2");
    expect(store.countIpCounters("backstop")).toBe(2);
    clock.t += (86_400 + 600 + 60) * 1000; // past the strike memory and the window
    backstop.check("198.51.100.3");
    expect(store.countIpCounters("backstop")).toBe(1);
  });

  it("caps the table size and keeps the most recent addresses", () => {
    const clock = { t: T0 };
    const store = openStore(newRoot(), clock);
    const backstop = backstopOn(store, clock, { maxTrackedAddresses: 3 });
    for (let i = 1; i <= 8; i++) {
      clock.t += 1000;
      backstop.check(`198.51.100.${i}`);
    }
    expect(store.countIpCounters("backstop")).toBeLessThanOrEqual(3);
    // The most recent addresses are the ones kept.
    const kept = store.getIpCounter("backstop", ipCounterKey(SECRET, "ip-backstop", "198.51.100.8"));
    expect(kept).toBeDefined();
    expect(store.getIpCounter("backstop", ipCounterKey(SECRET, "ip-backstop", "198.51.100.1"))).toBeUndefined();
  });

  it("falls back to the in-memory backstop when the database fails (and still slows a flood down)", () => {
    const clock = { t: T0 };
    const store = openStore(newRoot(), clock);
    const backstop = backstopOn(store, clock);
    store.close();
    const results = [1, 2, 3, 4].map(() => backstop.check(IP).allowed);
    expect(results).toEqual([true, true, true, false]);
  });
});

/* ------------------------------------------------------------------ sign-up cap */

describe("persisted sign-up cap", () => {
  it("keeps the daily count across a restart and resets with the UTC day", () => {
    const root = newRoot();
    const clock = { t: T0 + 3 * 3600 * 1000 };
    const first = openStore(root, clock);
    const capA = createSignupCap({ store: first, secret: SECRET, perDay: 2, now: () => new Date(clock.t) });
    expect(capA.isFull(IP).full).toBe(false);
    capA.record(IP);
    capA.record(IP);
    expect(capA.isFull(IP).full).toBe(true);
    first.close();

    const second = openStore(root, clock);
    const capB = createSignupCap({ store: second, secret: SECRET, perDay: 2, now: () => new Date(clock.t) });
    const state = capB.isFull(IP);
    expect(state.full).toBe(true);
    expect(state.full && state.retryAfterSeconds % 30).toBe(0);
    expect(capB.isFull("198.51.100.9").full).toBe(false);

    clock.t = T0 + 24 * 3600 * 1000 + 1000; // next UTC day
    expect(capB.isFull(IP).full).toBe(false);
    capB.record(IP);
    expect(capB.isFull(IP).full).toBe(false);
    const row = second.db.prepare(`SELECT count, windowStart FROM ip_counters WHERE kind = 'signup-day'`).all();
    expect(row).toEqual([{ count: 1, windowStart: Math.floor(clock.t / 1000 / 86400) * 86400 }]);
  });
});

/* ------------------------------------------------------------------ through Express */

describe("restart through the real server", () => {
  const signIn = (env: AbuseEnv) =>
    env.call("POST", "/api/auth/sign-in/email", { body: { email: "nobody@example.test", password: PASSWORD } });

  it("the backstop block outlives a server restart on the same account database", async () => {
    const root = newRoot();
    const ipBackstop = { max: 3, windowSeconds: 600, blockSeconds: [60, 300, 900], strikeMemorySeconds: 86_400, maxTrackedAddresses: 10_000 };
    const first = await startAbuseEnv(tmp, { root, limits: { ipBackstop } });
    envs.push(first);
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) statuses.push((await signIn(first)).status);
    expect(statuses).toEqual([401, 401, 401, 429]);
    await first.close();
    envs.splice(envs.indexOf(first), 1);

    const second = await startAbuseEnv(tmp, { root, limits: { ipBackstop } });
    envs.push(second);
    const again = await signIn(second);
    expect(again.status).toBe(429);
    expect(again.json).toEqual(RATE_LIMITED_BODY);
    expect(Number(again.headers["retry-after"]) % 30).toBe(0);
  });

  it("the daily sign-up cap outlives a server restart", async () => {
    const root = newRoot();
    const clock = { t: T0 };
    const up = (env: AbuseEnv, email: string) =>
      env.call("POST", "/api/auth/sign-up/email", { body: { email, password: PASSWORD } });
    const first = await startAbuseEnv(tmp, { root, limits: { signupPerIpPerDay: 2 }, clock: () => clock.t });
    envs.push(first);
    expect((await up(first, "one@example.test")).status).toBe(200);
    expect((await up(first, "two@example.test")).status).toBe(200);
    await first.close();
    envs.splice(envs.indexOf(first), 1);

    const second = await startAbuseEnv(tmp, { root, limits: { signupPerIpPerDay: 2 }, clock: () => clock.t });
    envs.push(second);
    expect((await up(second, "three@example.test")).status).toBe(429);
    expect(second.store.findByEmailNormalized("three@example.test")).toBeUndefined();
  });
});
