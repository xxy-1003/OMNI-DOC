/**
 * T13.21: brute-force and enumeration protection of sign-in. Per-account progressive lockout,
 * the same answer for locked / known-wrong / unknown addresses, unknown-address throttling keyed
 * by an HMAC, per-address backstop (spoofed X-Forwarded-For cannot change the bucket), generic
 * 429, security events without addresses, no secrets in logs, operator unlock, migration 0002.
 * Real Express on an ephemeral 127.0.0.1 port, temp data root under os.tmpdir(), the file outbox
 * as the only "email", no network, nothing in server/data. NR15.27, NR15.31, decision record F2/F3.
 */
import { createRequire } from "node:module";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openAccountStore, type AccountStore } from "../../server/src/auth/accountStore";
import { INVALID_LOGIN_MESSAGE, createAuth, unlockAccount, type OmniAuth } from "../../server/src/auth/auth";
import { RATE_LIMITED_BODY, type AuthRateLimits, type IpBackstopRule } from "../../server/src/auth/authConfig";
import type { LockoutPolicy } from "../../server/src/auth/loginThrottle";
import { loadMigrations, migrate, REQUIRED_TABLES } from "../../server/src/auth/migrator";
import { createAuthRouter } from "../../server/src/auth/routes";
import { FileOutboxSender, readOutbox, type OutboxRecord } from "../../server/src/email/fileOutbox";
import { applyHardening, genericErrorHandler } from "../../server/src/http/hardening";
import type { HostedConfig } from "../../server/src/hostedConfig";
import { loopbackAgent } from "./helpers/loopbackAgent";

const serverRequire = createRequire(path.resolve(__dirname, "..", "..", "server", "package.json"));
const express = serverRequire("express") as typeof import("express");
const Database = serverRequire("better-sqlite3") as typeof import("better-sqlite3");

vi.setConfig({ testTimeout: 60000 });

const BASE = "https://omni.example.test";
const PASSWORD = "correct horse battery";
const WRONG = "another long passphrase";
const GENEROUS: Partial<AuthRateLimits> = {
  fallback: { window: 60, max: 10000 },
  signIn: { window: 60, max: 10000 },
  signUp: { window: 60, max: 10000 },
  resendVerification: { window: 60, max: 10000 },
  requestPasswordReset: { window: 60, max: 10000 },
};
const T0 = Date.parse("2030-01-01T00:00:00.000Z");

type Reply = { status: number; headers: http.IncomingHttpHeaders; text: string; json: unknown; ms: number };
type Env = {
  store: AccountStore;
  omni: OmniAuth;
  outbox: string;
  clock: { t: number };
  call(method: string, urlPath: string, body?: unknown, headers?: Record<string, string>): Promise<Reply>;
};
type EnvOptions = { trustProxy?: HostedConfig["trustProxy"]; lockout?: Partial<LockoutPolicy>; ipBackstop?: Partial<IpBackstopRule> };

const cleanups: (() => Promise<void> | void)[] = [];
let tmp = "";
let counter = 0;
let logged: string[] = [];

async function startEnv(options: EnvOptions = {}): Promise<Env> {
  const root = path.join(tmp, `root-${++counter}`);
  const clock = { t: T0 };
  // Store and auth share the injected clock, so the stored timestamps and the lock windows agree.
  const store = openAccountStore({ dataRoot: root }, { now: () => new Date(clock.t) });
  cleanups.push(() => store.close());
  const outbox = path.join(root, "outbox");
  const config: HostedConfig = {
    mode: "hosted",
    dataRoot: root,
    authSecret: "t13-21-test-secret-t13-21-test-secret-0123456789",
    publicBaseUrl: BASE,
    allowedOrigins: [BASE],
    emailProvider: "api",
    emailFrom: "no-reply@omni.example.test",
    unverifiedTtlDays: 7,
    aiDailyBudgetUsd: 5,
    publicAccess: true,
    deleteInactiveDays: undefined,
    allowInsecureLocalhost: false,
    trustProxy: options.trustProxy ?? false,
  };
  const omni = createAuth({
    store,
    config,
    emailSender: new FileOutboxSender({ config: { mode: "local" }, dir: outbox }),
    now: () => new Date(clock.t),
    rateLimits: GENEROUS,
    lockout: options.lockout,
    ipBackstop: options.ipBackstop,
  });
  const app = express();
  applyHardening(app, config);
  app.use("/api/auth", createAuthRouter(omni));
  app.use(genericErrorHandler);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        loopbackAgent.destroy();
        server.closeAllConnections();
        server.close(() => resolve());
      })
  );

  const call: Env["call"] = (method, urlPath, body, extra = {}) =>
    new Promise((resolve, reject) => {
      const headers: Record<string, string> = { origin: BASE, ...extra };
      const payload = body === undefined ? undefined : JSON.stringify(body);
      if (payload !== undefined) {
        headers["content-type"] = "application/json";
        headers["content-length"] = String(Buffer.byteLength(payload));
      }
      const started = performance.now();
      const req = http.request({ host: "127.0.0.1", port, method, path: urlPath, headers, agent: loopbackAgent }, (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (c: string) => (text += c));
        res.on("end", () => {
          let json: unknown = null;
          try {
            json = text === "" ? null : JSON.parse(text);
          } catch {
            /* not json */
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json, ms: performance.now() - started });
        });
      });
      req.on("error", reject);
      if (payload !== undefined) req.write(payload);
      req.end();
    });
  return { store, omni, outbox, clock, call };
}

const signIn = (env: Env, email: string, password = PASSWORD, headers?: Record<string, string>) =>
  env.call("POST", "/api/auth/sign-in/email", { email, password }, headers);

async function register(env: Env, email: string, verify = true): Promise<void> {
  const before = (await readOutbox(env.outbox)).length;
  expect((await env.call("POST", "/api/auth/sign-up/email", { email, password: PASSWORD })).status).toBe(200);
  let mails: OutboxRecord[] = [];
  for (let i = 0; i < 200; i++) {
    mails = await readOutbox(env.outbox);
    if (mails.length > before) break;
    await new Promise((r) => setTimeout(r, 25));
  }
  if (!verify) return;
  const link = /https?:\/\/[^\s]+/.exec((mails[mails.length - 1] as OutboxRecord).text)?.[0] ?? "";
  const token = new URL(link).searchParams.get("token") ?? "";
  const v = await env.call("GET", `/api/auth/verify-email?token=${encodeURIComponent(token)}`);
  expect(v.status).toBe(200);
}

const rows = <T>(env: Env, sql: string, ...params: unknown[]): T[] => env.store.db.prepare(sql).all(...params) as T[];
const userRow = (env: Env, email: string) =>
  rows<{ failedLoginCount: number; lockedUntil: string | null }>(env, `SELECT failedLoginCount, lockedUntil FROM "user" WHERE email = ?`, email)[0];
const throttleRows = (env: Env) => rows<{ keyHash: string; failedCount: number; lockedUntil: string | null }>(env, `SELECT * FROM login_throttle`);
const kinds = (env: Env) => rows<{ kind: string }>(env, `SELECT kind FROM security_events ORDER BY id`).map((r) => r.kind);

/** Headers that may legitimately differ between two answers. */
const VOLATILE = new Set(["date", "x-request-id", "connection", "keep-alive", "etag"]);
const shapeOf = (r: Reply): string => JSON.stringify([r.status, r.text, Object.keys(r.headers).filter((k) => !VOLATILE.has(k)).sort()]);

beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "omni-auth-throttle-"));
  logged = [];
  const capture = (...args: unknown[]) => {
    logged.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
  };
  vi.spyOn(console, "log").mockImplementation(capture);
  vi.spyOn(console, "error").mockImplementation(capture);
  vi.spyOn(console, "warn").mockImplementation(capture);
});

afterEach(async () => {
  while (cleanups.length) {
    try {
      await cleanups.pop()?.();
    } catch {
      /* already closed */
    }
  }
  vi.restoreAllMocks();
  rmSync(tmp, { recursive: true, force: true });
});

describe("per-account progressive lockout (NR15.27, F2)", () => {
  it("locks a known address after 5 failures; the lock hides itself and refuses even the right password", async () => {
    const env = await startEnv();
    await register(env, "lock@example.test");
    const wrong: Reply[] = [];
    for (let i = 0; i < 5; i++) wrong.push(await signIn(env, "lock@example.test", WRONG));
    expect(userRow(env, "lock@example.test")).toEqual({
      failedLoginCount: 5,
      lockedUntil: new Date(T0 + 60_000).toISOString(),
    });
    // Right password while locked answers like a wrong one.
    const locked = await signIn(env, "lock@example.test", PASSWORD);
    expect(locked.status).toBe(401);
    expect(shapeOf(locked)).toBe(shapeOf(wrong[0] as Reply));
    expect(userRow(env, "lock@example.test")?.failedLoginCount).toBe(5); // locked attempts are not counted
    expect(kinds(env)).toContain("login-locked");
    expect(kinds(env).filter((k) => k === "login-locked")).toHaveLength(1);
  });

  it("answers locked, known-wrong, unknown and differently cased addresses identically", async () => {
    const env = await startEnv();
    await register(env, "same@example.test");
    const knownWrong = await signIn(env, "same@example.test", WRONG);
    const unknown = await signIn(env, "ghost@example.test", WRONG);
    for (let i = 0; i < 4; i++) await signIn(env, "same@example.test", WRONG);
    const lockedWrong = await signIn(env, "same@example.test", WRONG);
    const lockedRight = await signIn(env, "SAME@Example.test ", PASSWORD);
    expect(knownWrong.status).toBe(401);
    expect(knownWrong.json).toMatchObject({ message: INVALID_LOGIN_MESSAGE });
    for (const other of [unknown, lockedWrong, lockedRight]) expect(shapeOf(other)).toBe(shapeOf(knownWrong));
    expect(userRow(env, "same@example.test")?.lockedUntil).not.toBeNull();
  });

  it("escalates the window, expires the lock, and resets on success", async () => {
    const env = await startEnv();
    await register(env, "esc@example.test");
    for (let i = 0; i < 5; i++) await signIn(env, "esc@example.test", WRONG);
    expect((await signIn(env, "esc@example.test", PASSWORD)).status).toBe(401);
    env.clock.t = T0 + 59_000;
    expect((await signIn(env, "esc@example.test", PASSWORD)).status).toBe(401);
    env.clock.t = T0 + 61_000;
    // One more failure after the lock ran out: next, longer window (5 minutes).
    await signIn(env, "esc@example.test", WRONG);
    expect(userRow(env, "esc@example.test")?.lockedUntil).toBe(new Date(T0 + 61_000 + 300_000).toISOString());
    env.clock.t = T0 + 61_000 + 301_000;
    const ok = await signIn(env, "esc@example.test", PASSWORD);
    expect(ok.status).toBe(200);
    expect(ok.json).toEqual({ success: true });
    expect(userRow(env, "esc@example.test")).toEqual({ failedLoginCount: 0, lockedUntil: null });
    // The counter starts again: 4 failures do not lock.
    for (let i = 0; i < 4; i++) await signIn(env, "esc@example.test", WRONG);
    expect(userRow(env, "esc@example.test")?.lockedUntil).toBeNull();
  });

  it("honours a custom threshold", async () => {
    const env = await startEnv({ lockout: { threshold: 2 } });
    await register(env, "two@example.test");
    for (let i = 0; i < 2; i++) await signIn(env, "two@example.test", WRONG);
    expect(userRow(env, "two@example.test")?.lockedUntil).not.toBeNull();
  });
});

describe("unknown addresses are throttled like known ones (F2)", () => {
  it("locks after the same 5 failures, keyed by a 64 hex HMAC and never by the email", async () => {
    const env = await startEnv();
    const email = "nobody-at-all@example.test";
    for (let i = 0; i < 4; i++) await signIn(env, email, WRONG);
    expect(throttleRows(env)[0]?.lockedUntil).toBeNull();
    await signIn(env, email, WRONG);
    const [row] = throttleRows(env);
    expect(throttleRows(env)).toHaveLength(1);
    expect(row?.failedCount).toBe(5);
    expect(row?.lockedUntil).toBe(new Date(T0 + 60_000).toISOString());
    expect(row?.keyHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(rows(env, `SELECT * FROM login_throttle`))).not.toContain("nobody");
    // Casing and spacing map to the same key.
    await signIn(env, " NOBODY-at-all@example.test", WRONG);
    expect(throttleRows(env)).toHaveLength(1);
    // The lock expires and escalates exactly like a known address.
    env.clock.t = T0 + 61_000;
    await signIn(env, email, WRONG);
    expect(throttleRows(env)[0]?.lockedUntil).toBe(new Date(T0 + 61_000 + 300_000).toISOString());
    // The account list is untouched: no user row appears.
    expect(rows(env, `SELECT id FROM "user"`)).toHaveLength(0);
  });

  it("operator unlockAccount clears known and unknown addresses; nothing to clear returns false", async () => {
    const env = await startEnv();
    await register(env, "unlock@example.test");
    for (let i = 0; i < 5; i++) await signIn(env, "unlock@example.test", WRONG);
    for (let i = 0; i < 5; i++) await signIn(env, "stranger@example.test", WRONG);
    expect((await signIn(env, "unlock@example.test", PASSWORD)).status).toBe(401);
    expect(unlockAccount(env.omni, "unlock@example.test")).toBe(true);
    expect(userRow(env, "unlock@example.test")).toEqual({ failedLoginCount: 0, lockedUntil: null });
    expect((await signIn(env, "unlock@example.test", PASSWORD)).status).toBe(200);
    expect(env.omni.unlockAccount("stranger@example.test")).toBe(true);
    expect(throttleRows(env)).toHaveLength(0);
    expect(env.omni.unlockAccount("stranger@example.test")).toBe(false);
    expect(env.omni.unlockAccount("never-seen@example.test")).toBe(false);
  });
});

describe("timing (no oracle)", () => {
  it("known-wrong, unknown, locked and unverified sign-ins take about the same time", async () => {
    const env = await startEnv({ lockout: { threshold: 1000 } });
    await register(env, "known@example.test");
    await register(env, "locked@example.test");
    await register(env, "unverified@example.test", false);
    // Lock one account directly (the injected clock stays at T0).
    env.store.setLockedUntil(env.store.findByEmailNormalized("locked@example.test")?.id as string, new Date(T0 + 3_600_000).toISOString());
    const cases: Record<string, (i: number) => Promise<Reply>> = {
      knownWrong: () => signIn(env, "known@example.test", WRONG),
      unknown: (i) => signIn(env, `ghost${i}@example.test`, WRONG),
      locked: () => signIn(env, "locked@example.test", PASSWORD),
      unverifiedWrong: () => signIn(env, "unverified@example.test", WRONG),
    };
    const samples = 6;
    const means: Record<string, number> = {};
    const bodies = new Set<string>();
    for (const run of Object.values(cases)) await run(-1); // warm-up, sequential on purpose (argon2 is ~19 MiB each)
    for (const [name, run] of Object.entries(cases)) {
      let total = 0;
      for (let i = 0; i < samples; i++) {
        const r = await run(i);
        expect(r.status).toBe(401);
        bodies.add(shapeOf(r));
        total += r.ms;
      }
      means[name] = total / samples;
    }
    expect(bodies.size).toBe(1);
    const values = Object.values(means);
    const [low, high] = [Math.min(...values), Math.max(...values)];
    // Generous: a leak would be one extra or one missing argon2 run (a factor of 2 or more).
    expect(high - low, JSON.stringify(means)).toBeLessThan(150);
    expect(high / low, JSON.stringify(means)).toBeLessThan(2.5);
  });
});

describe("per-address backstop and generic 429 (F3, NR15.27)", () => {
  it("blocks an address after max requests across endpoints with a fixed body and a rounded Retry-After", async () => {
    const env = await startEnv({ ipBackstop: { max: 3 } });
    const signUp = (n: number) => env.call("POST", "/api/auth/sign-up/email", { email: `x${n}@example.test`, password: PASSWORD });
    expect((await signIn(env, "a@example.test", WRONG)).status).toBe(401);
    expect((await signUp(1)).status).toBe(200);
    expect((await signIn(env, "b@example.test", WRONG)).status).toBe(401);
    const limited = await signIn(env, "c@example.test", WRONG);
    expect(limited.status).toBe(429);
    expect(limited.json).toEqual(RATE_LIMITED_BODY);
    const retry = Number(limited.headers["retry-after"]);
    expect(retry).toBeGreaterThanOrEqual(30);
    expect(retry % 30).toBe(0);
    expect(limited.headers["x-retry-after"]).toBeUndefined();
    // The same body on another endpoint, and no email or count in it.
    const other = await signUp(2);
    expect(other.status).toBe(429);
    expect(other.text).toBe(limited.text);
    expect(other.text).not.toMatch(/example\.test|\d/);
    // Rate-limited events carry a hash only.
    const events = rows<{ accountId: string | null; ipHash: string | null }>(env, `SELECT accountId, ipHash FROM security_events WHERE kind = 'rate-limited'`);
    expect(events.length).toBe(2);
    for (const e of events) {
      expect(e.accountId).toBeNull();
      expect(e.ipHash).toMatch(/^[0-9a-f]{32}$/);
    }
  });

  it("a spoofed X-Forwarded-For does not change the bucket (no trusted proxy)", async () => {
    const env = await startEnv({ trustProxy: false, ipBackstop: { max: 2 } });
    const results: number[] = [];
    for (let i = 0; i < 4; i++) results.push((await signIn(env, "spoof@example.test", WRONG, { "x-forwarded-for": `203.0.113.${i + 1}` })).status);
    expect(results).toEqual([401, 401, 429, 429]);
  });

  it("behind one trusted proxy the client-supplied part of X-Forwarded-For is ignored too", async () => {
    const env = await startEnv({ trustProxy: 1, ipBackstop: { max: 2 } });
    const results: number[] = [];
    // The proxy appends the real peer (198.51.100.7); the client prefix is attacker-chosen.
    for (let i = 0; i < 4; i++) results.push((await signIn(env, "spoof@example.test", WRONG, { "x-forwarded-for": `10.9.8.${i}, 198.51.100.7` })).status);
    expect(results).toEqual([401, 401, 429, 429]);
    expect((await signIn(env, "spoof@example.test", WRONG, { "x-forwarded-for": "198.51.100.8" })).status).toBe(401);
  });

  it("a client-set private address header cannot select the library's rate-limit bucket either", async () => {
    const env = await startEnv({ trustProxy: false, ipBackstop: { max: 2 } });
    const r = [];
    for (let i = 0; i < 3; i++) r.push((await signIn(env, "h@example.test", WRONG, { "x-omni-client-ip": `192.0.2.${i}` })).status);
    expect(r).toEqual([401, 401, 429]);
  });
});

describe("security events and logs (NR15.31)", () => {
  it("records failed, locked, succeeded and rate-limited events with an IP hash only, never an address, password or token", async () => {
    const env = await startEnv({ ipBackstop: { max: 8 } });
    const email = "events-person@example.test";
    await register(env, email);
    for (let i = 0; i < 5; i++) await signIn(env, email, WRONG);
    for (let i = 0; i < 3; i++) await signIn(env, "ghost-events@example.test", "S3cret-unknown-pw-9");
    // Requests so far: 1 sign-up, 5 wrong, 3 unknown = 9 > 8, so the last one was answered 429.
    expect(kinds(env).filter((k) => k === "rate-limited")).toHaveLength(1);
    const all = kinds(env);
    expect(all).toEqual(expect.arrayContaining(["login-failed", "login-locked", "rate-limited"]));
    unlockAccount(env.omni, email);
    // Backstop is full for this address; a fresh env with a roomy backstop proves login-succeeded.
    const roomy = await startEnv();
    await register(roomy, "ok@example.test");
    expect((await signIn(roomy, "ok@example.test", PASSWORD)).status).toBe(200);
    expect(kinds(roomy)).toContain("login-succeeded");

    for (const e of [env, roomy]) {
      const events = rows<Record<string, unknown>>(e, `SELECT * FROM security_events`);
      for (const row of events) {
        expect(Object.keys(row).sort()).toEqual(["accountId", "createdAt", "id", "ipHash", "kind"]);
        if (row.ipHash !== null) expect(row.ipHash).toMatch(/^[0-9a-f]{32}$/);
      }
      const dump = JSON.stringify([events, rows(e, `SELECT * FROM login_throttle`)]);
      expect(dump).not.toMatch(/@|example\.test|127\.0\.0\.1|S3cret|correct horse|another long/);
    }
    const log = logged.join("\n");
    expect(log).not.toMatch(/events-person|ghost-events|ok@example|S3cret|correct horse|another long|127\.0\.0\.1/);
    expect(log).not.toMatch(/token=|session_token|Bearer /i);
  });
});

describe("migration 0002 (F8)", () => {
  it("is shipped, applies on top of 0001 for an existing database, and the schema drift check passes", async () => {
    const all = loadMigrations();
    expect(all.map((m) => m.name)).toEqual(expect.arrayContaining(["init", "login_throttle"]));
    expect(all[1]?.version).toBe(2);

    // Upgrade path: a database that only knows 0001 gets 0002 later.
    const root = path.join(tmp, "upgrade");
    mkdirSync(path.join(root, "auth"), { recursive: true });
    const old = new Database(path.join(root, "auth", "auth.sqlite"));
    try {
      expect(migrate(old, all.slice(0, 1))).toEqual([1]);
      expect(old.prepare(`SELECT name FROM sqlite_master WHERE name = 'login_throttle'`).get()).toBeUndefined();
    } finally {
      old.close();
    }
    const upgraded = openAccountStore({ dataRoot: root });
    cleanups.push(() => upgraded.close());
    expect(upgraded.db.prepare(`SELECT version FROM schema_migrations ORDER BY version`).all()).toEqual([{ version: 1 }, { version: 2 }, { version: 3 }]);
    for (const table of REQUIRED_TABLES) {
      expect(upgraded.db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table), table).toBeDefined();
    }
    expect(migrate(upgraded.db)).toEqual([]); // idempotent

    const env = await startEnv();
    await expect(env.omni.assertSchemaCompatible()).resolves.toBeUndefined();
  });
});
