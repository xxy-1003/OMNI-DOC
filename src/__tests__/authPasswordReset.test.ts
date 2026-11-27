/**
 * T13.20: password reset, change password, sign out everywhere (NR15.24, NR15.25).
 * Real Express on an ephemeral 127.0.0.1 port, temp data root under os.tmpdir(), the file outbox
 * as the only "email", no network.
 */
import { createRequire } from "node:module";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openAccountStore, type AccountStore } from "../../server/src/auth/accountStore";
import { PASSWORD_REJECTED_MESSAGE, createAuth, type OmniAuth } from "../../server/src/auth/auth";
import type { AuthRateLimits } from "../../server/src/auth/authConfig";
import { EXPOSED_ROUTES, createAuthRouter } from "../../server/src/auth/routes";
import { FileOutboxSender, readOutbox, type OutboxRecord } from "../../server/src/email/fileOutbox";
import { applyHardening, genericErrorHandler } from "../../server/src/http/hardening";
import type { HostedConfig } from "../../server/src/hostedConfig";
import { loopbackAgent } from "./helpers/loopbackAgent";

const serverRequire = createRequire(path.resolve(__dirname, "..", "..", "server", "package.json"));
const express = serverRequire("express") as typeof import("express");

vi.setConfig({ testTimeout: 30000 });

const BASE = "https://omni.example.test";
const PASSWORD = "correct horse battery";
const NEW_PASSWORD = "a brand new passphrase";
const THIRD_PASSWORD = "yet another passphrase";

const GENEROUS: Partial<AuthRateLimits> = {
  fallback: { window: 60, max: 10000 },
  signIn: { window: 60, max: 10000 },
  signUp: { window: 60, max: 10000 },
  resendVerification: { window: 60, max: 10000 },
  requestPasswordReset: { window: 60, max: 10000 },
  resetPassword: { window: 60, max: 10000 },
  changePassword: { window: 60, max: 10000 },
};

type Reply = { status: number; headers: http.IncomingHttpHeaders; text: string; json: unknown; setCookie: string[] };
type CallOptions = { body?: unknown; cookie?: string; origin?: string | null };
type Env = {
  root: string;
  store: AccountStore;
  omni: OmniAuth;
  outbox: string;
  call(method: string, urlPath: string, options?: CallOptions): Promise<Reply>;
};

const cleanups: (() => Promise<void> | void)[] = [];
let tmp = "";
let counter = 0;
let logged: string[] = [];

async function startEnv(rateLimits: Partial<AuthRateLimits> = GENEROUS): Promise<Env> {
  const root = path.join(tmp, `root-${++counter}`);
  const store = openAccountStore({ dataRoot: root });
  cleanups.push(() => store.close());
  const outbox = path.join(root, "outbox");
  const config: HostedConfig = {
    mode: "hosted",
    dataRoot: root,
    authSecret: "t13-20-test-secret-t13-20-test-secret-0123456789",
    publicBaseUrl: BASE,
    allowedOrigins: [BASE],
    emailProvider: "api",
    emailFrom: "no-reply@omni.example.test",
    unverifiedTtlDays: 7,
    aiDailyBudgetUsd: 5,
    publicAccess: true,
    deleteInactiveDays: undefined,
    allowInsecureLocalhost: false,
    trustProxy: 1,
  };
  const omni = createAuth({
    store,
    config,
    emailSender: new FileOutboxSender({ config: { mode: "local" }, dir: outbox }),
    rateLimits,
  });
  const app = express();
  applyHardening(app, config);
  app.use("/api/auth", createAuthRouter(omni));
  app.use(express.json({ limit: "1mb" }));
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
  const call: Env["call"] = (method, urlPath, o = {}) =>
    new Promise((resolve, reject) => {
      const headers: Record<string, string> = {};
      const origin = o.origin === undefined ? BASE : o.origin;
      if (origin !== null) headers.origin = origin;
      if (o.cookie) headers.cookie = o.cookie;
      let payload: string | undefined;
      if (o.body !== undefined) payload = JSON.stringify(o.body);
      if (payload !== undefined) {
        headers["content-type"] = "application/json";
        headers["content-length"] = String(Buffer.byteLength(payload));
      }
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
          resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json, setCookie: res.headers["set-cookie"] ?? [] });
        });
      });
      req.on("error", reject);
      if (payload !== undefined) req.write(payload);
      req.end();
    });
  return { root, store, omni, outbox, call };
}

const cookieOf = (reply: Reply): string => {
  const c = reply.setCookie.find((x) => /session_token=/.test(x) && !/Max-Age=0/i.test(x));
  if (!c) throw new Error("no session cookie");
  return c.split(";")[0] as string;
};

async function waitForMail(env: Env, count: number, timeoutMs = 4000): Promise<OutboxRecord[]> {
  const start = Date.now();
  for (;;) {
    const mails = await readOutbox(env.outbox);
    if (mails.length >= count || Date.now() - start > timeoutMs) return mails;
    await new Promise((r) => setTimeout(r, 25));
  }
}

const tokenOf = (mail: OutboxRecord): string =>
  new URL(/https?:\/\/[^\s]+/.exec(mail.text)?.[0] ?? "").searchParams.get("token") ?? "";

const rows = <T>(env: Env, sql: string, ...params: unknown[]): T[] => env.store.db.prepare(sql).all(...params) as T[];
const me = async (env: Env, cookie: string) =>
  (await env.call("GET", "/api/auth/me", { cookie })).json as { authenticated: boolean };
const signIn = (env: Env, email: string, password: string) =>
  env.call("POST", "/api/auth/sign-in/email", { body: { email, password } });
const requestReset = (env: Env, email: string, extra: CallOptions = {}) =>
  env.call("POST", "/api/auth/request-password-reset", { body: { email }, ...extra });
const resetWith = (env: Env, token: string, newPassword: string) =>
  env.call("POST", "/api/auth/reset-password", { body: { token, newPassword } });

async function register(env: Env, email: string, verify = true): Promise<void> {
  const before = (await readOutbox(env.outbox)).length;
  expect((await env.call("POST", "/api/auth/sign-up/email", { body: { email, password: PASSWORD } })).status).toBe(200);
  const mails = await waitForMail(env, before + 1);
  if (verify) {
    const token = tokenOf(mails[mails.length - 1] as OutboxRecord);
    expect((await env.call("GET", `/api/auth/verify-email?token=${encodeURIComponent(token)}`, { origin: null })).status).toBe(200);
  }
}

/** Requests a reset and returns the token from the new mail. */
async function resetToken(env: Env, email: string): Promise<string> {
  const before = (await readOutbox(env.outbox)).filter((m) => m.tag === "password-reset").length;
  expect((await requestReset(env, email)).status).toBe(200);
  const start = Date.now();
  for (;;) {
    const mails = (await readOutbox(env.outbox)).filter((m) => m.tag === "password-reset");
    if (mails.length > before) return tokenOf(mails[mails.length - 1] as OutboxRecord);
    if (Date.now() - start > 4000) throw new Error("no reset mail");
    await new Promise((r) => setTimeout(r, 25));
  }
}

const mailsTagged = async (env: Env, tag: string) => (await readOutbox(env.outbox)).filter((m) => m.tag === tag);
const kinds = (env: Env, email: string) =>
  env.store.listSecurityEvents(env.store.findByEmailNormalized(email)?.id as string).map((e) => e.kind);

beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "omni-auth-reset-"));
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

describe("password reset (NR15.24)", () => {
  it("sends one mail with an https SPA link and 1 h expiry text; the token is stored hashed", async () => {
    const env = await startEnv();
    await register(env, "alice@example.test");
    const reply = await requestReset(env, "alice@example.test");
    expect(reply.status).toBe(200);
    const [mail] = await mailsTagged(env, "password-reset");
    expect(mail?.to).toBe("alice@example.test");
    const link = /https:\/\/[^\s]+/.exec(mail?.text ?? "")?.[0] ?? "";
    expect(link.startsWith(`${BASE}/reset-password?token=`)).toBe(true);
    expect(mail?.text).toContain("1 hour");
    const token = tokenOf(mail as OutboxRecord);
    expect(token.length).toBeGreaterThan(10);
    const dump = JSON.stringify(rows(env, `SELECT * FROM "verification"`));
    expect(dump).not.toContain(token);
    expect(rows(env, `SELECT id FROM "verification"`)).toHaveLength(1);
    const [v] = rows<{ expiresAt: string }>(env, `SELECT expiresAt FROM "verification"`);
    const ttl = new Date(v?.expiresAt as string).getTime() - Date.now();
    expect(ttl).toBeGreaterThan(55 * 60_000);
    expect(ttl).toBeLessThanOrEqual(60 * 60_000 + 5000);
  });

  it("a reset changes the password, revokes all sessions, issues none, is single use, and sends the notice", async () => {
    const env = await startEnv();
    await register(env, "bob@example.test");
    const c1 = cookieOf(await signIn(env, "bob@example.test", PASSWORD));
    const c2 = cookieOf(await signIn(env, "bob@example.test", PASSWORD));
    const token = await resetToken(env, "bob@example.test");

    const done = await resetWith(env, token, NEW_PASSWORD);
    expect(done.status).toBe(200);
    expect(done.setCookie.filter((c) => /session_token=/.test(c) && !/Max-Age=0/i.test(c))).toHaveLength(0);
    expect(rows(env, `SELECT id FROM "session"`)).toHaveLength(0);
    expect((await me(env, c1)).authenticated).toBe(false);
    expect((await me(env, c2)).authenticated).toBe(false);
    expect((await signIn(env, "bob@example.test", PASSWORD)).status).toBe(401);
    expect((await signIn(env, "bob@example.test", NEW_PASSWORD)).status).toBe(200);

    const again = await resetWith(env, token, THIRD_PASSWORD);
    const bogus = await resetWith(env, "not-a-real-token-at-all-0000", THIRD_PASSWORD);
    expect(again.status).toBe(400);
    expect(again.json).toEqual(bogus.json);
    expect((await signIn(env, "bob@example.test", THIRD_PASSWORD)).status).toBe(401);

    const notices = await waitForMail(env, 3);
    expect(notices.filter((m) => m.tag === "password-changed")).toHaveLength(1);
    expect(kinds(env, "bob@example.test")).toEqual(expect.arrayContaining(["password-reset-requested", "password-reset-completed"]));
  });

  it("rejects an expired token", async () => {
    const env = await startEnv();
    await register(env, "carol@example.test");
    const token = await resetToken(env, "carol@example.test");
    env.store.db.prepare(`UPDATE "verification" SET expiresAt = ?`).run(new Date(Date.now() - 1000).toISOString());
    const reply = await resetWith(env, token, NEW_PASSWORD);
    expect(reply.status).toBe(400);
    expect((await signIn(env, "carol@example.test", PASSWORD)).status).toBe(200);
  });

  it("applies the password policy to a reset and keeps the token usable after a rejection", async () => {
    const env = await startEnv();
    await register(env, "dave@example.test");
    const token = await resetToken(env, "dave@example.test");
    for (const bad of ["password123", "short"]) {
      const r = await resetWith(env, token, bad);
      expect(r.status).toBe(400);
    }
    const common = await resetWith(env, token, "password123");
    expect(JSON.stringify(common.json)).toContain(PASSWORD_REJECTED_MESSAGE);
    expect((await resetWith(env, token, "x".repeat(129))).status).toBe(400);
    expect((await resetWith(env, token, NEW_PASSWORD)).status).toBe(200);
  });

  it("answers the same for unknown, known and unverified addresses, in similar time; only known ones get mail", async () => {
    const env = await startEnv();
    await register(env, "erin@example.test");
    await register(env, "fred@example.test", false);
    const known = await requestReset(env, "erin@example.test");
    const unverified = await requestReset(env, "fred@example.test");
    const unknown = await requestReset(env, "nobody@example.test");
    expect(unknown.status).toBe(known.status);
    expect(unverified.status).toBe(known.status);
    expect(unknown.json).toEqual(known.json);
    expect(unverified.json).toEqual(known.json);
    expect(unknown.setCookie).toEqual(known.setCookie);
    await new Promise((r) => setTimeout(r, 300));
    const sent = await mailsTagged(env, "password-reset");
    expect(sent.map((m) => m.to).sort()).toEqual(["erin@example.test", "fred@example.test"]);

    const mean = async (email: string, n = 5): Promise<number> => {
      const t0 = performance.now();
      for (let i = 0; i < n; i++) await requestReset(env, email);
      return (performance.now() - t0) / n;
    };
    const tKnown = await mean("erin@example.test");
    const tUnknown = await mean("nobody@example.test");
    expect(Math.abs(tKnown - tUnknown)).toBeLessThan(250);
  });

  it("caps reset mails per account per hour; the answer stays the same", async () => {
    const env = await startEnv();
    await register(env, "gina@example.test");
    const replies: Reply[] = [];
    for (let i = 0; i < 6; i++) replies.push(await requestReset(env, "gina@example.test"));
    expect(new Set(replies.map((r) => r.status))).toEqual(new Set([200]));
    expect(new Set(replies.map((r) => JSON.stringify(r.json))).size).toBe(1);
    await new Promise((r) => setTimeout(r, 400));
    expect(await mailsTagged(env, "password-reset")).toHaveLength(3);
  });

  it("rate limits request-password-reset per IP (default 3 per hour)", async () => {
    const env = await startEnv({ ...GENEROUS, requestPasswordReset: { window: 3600, max: 3 } });
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) statuses.push((await requestReset(env, `u${i}@example.test`)).status);
    expect(statuses).toEqual([200, 200, 200, 429, 429]);
  });

  it("does not expose the library's GET reset-password/:token redirect", async () => {
    const env = await startEnv();
    const r = await env.call("GET", "/api/auth/reset-password/abc?callbackURL=%2F", { origin: null });
    expect(r.status).toBe(404);
    expect(r.headers.location).toBeUndefined();
  });
});

describe("change password and sign out everywhere (NR15.25)", () => {
  it("change-password needs the current password, rotates this session, revokes others, notifies", async () => {
    const env = await startEnv();
    await register(env, "hugo@example.test");
    const a = cookieOf(await signIn(env, "hugo@example.test", PASSWORD));
    const b = cookieOf(await signIn(env, "hugo@example.test", PASSWORD));
    const [before] = rows<{ id: string }>(env, `SELECT id FROM "session"`);

    const wrong = await env.call("POST", "/api/auth/change-password", { cookie: a, body: { currentPassword: "wrong password!!", newPassword: NEW_PASSWORD } });
    expect(wrong.status).toBe(400);
    expect(rows(env, `SELECT id FROM "session"`)).toHaveLength(2);
    const ok = await env.call("POST", "/api/auth/change-password", {
      cookie: a,
      body: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD, revokeOtherSessions: false },
    });
    expect(ok.status).toBe(200);
    expect(ok.json).toEqual({ success: true });
    const fresh = cookieOf(ok);
    expect(fresh).not.toBe(a);
    expect((await me(env, a)).authenticated).toBe(false);
    expect((await me(env, b)).authenticated).toBe(false);
    expect((await me(env, fresh)).authenticated).toBe(true);
    const left = rows<{ id: string }>(env, `SELECT id FROM "session"`);
    expect(left).toHaveLength(1);
    expect(left[0]?.id).not.toBe(before?.id);
    expect((await signIn(env, "hugo@example.test", PASSWORD)).status).toBe(401);
    expect((await signIn(env, "hugo@example.test", NEW_PASSWORD)).status).toBe(200);
    await waitForMail(env, 2);
    expect(await mailsTagged(env, "password-changed")).toHaveLength(1);
    expect(kinds(env, "hugo@example.test")).toContain("password-changed");
  });

  it("rejects new == old, a common password, and an unauthenticated call", async () => {
    const env = await startEnv();
    await register(env, "ivan@example.test");
    const cookie = cookieOf(await signIn(env, "ivan@example.test", PASSWORD));
    const same = await env.call("POST", "/api/auth/change-password", { cookie, body: { currentPassword: PASSWORD, newPassword: PASSWORD } });
    expect(same.status).toBe(400);
    const common = await env.call("POST", "/api/auth/change-password", { cookie, body: { currentPassword: PASSWORD, newPassword: "password123" } });
    expect(common.status).toBe(400);
    expect(JSON.stringify(common.json)).toContain(PASSWORD_REJECTED_MESSAGE);
    const anon = await env.call("POST", "/api/auth/change-password", { body: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD } });
    expect(anon.status).toBe(401);
    expect((await signIn(env, "ivan@example.test", PASSWORD)).status).toBe(200);
  });

  it("revoke-sessions signs out everywhere (old cookies stop working); revoke-other-sessions keeps this one", async () => {
    const env = await startEnv();
    await register(env, "judy@example.test");
    const a = cookieOf(await signIn(env, "judy@example.test", PASSWORD));
    const b = cookieOf(await signIn(env, "judy@example.test", PASSWORD));
    const c = cookieOf(await signIn(env, "judy@example.test", PASSWORD));

    const others = await env.call("POST", "/api/auth/revoke-other-sessions", { cookie: a });
    expect(others.status).toBe(200);
    expect((await me(env, a)).authenticated).toBe(true);
    expect((await me(env, b)).authenticated).toBe(false);
    expect((await me(env, c)).authenticated).toBe(false);

    const d = cookieOf(await signIn(env, "judy@example.test", PASSWORD));
    const all = await env.call("POST", "/api/auth/revoke-sessions", { cookie: d });
    expect(all.status).toBe(200);
    expect(rows(env, `SELECT id FROM "session"`)).toHaveLength(0);
    expect((await me(env, a)).authenticated).toBe(false);
    expect((await me(env, d)).authenticated).toBe(false);
    expect(kinds(env, "judy@example.test").filter((k) => k === "sessions-revoked")).toHaveLength(2);
    expect((await env.call("POST", "/api/auth/revoke-sessions", {})).status).toBe(401);
  });
});

describe("route allow-list, origin check, logs", () => {
  const NEW_POSTS = ["/request-password-reset", "/reset-password", "/change-password", "/revoke-sessions", "/revoke-other-sessions"];

  it("exposes exactly the new POST routes and keeps the others closed", async () => {
    for (const p of NEW_POSTS) expect(EXPOSED_ROUTES.has(`POST ${p}`)).toBe(true);
    const env = await startEnv();
    for (const [m, p] of [["GET", "/list-sessions"], ["POST", "/revoke-session"], ["POST", "/set-password"], ["POST", "/verify-password"], ["POST", "/delete-user"], ["GET", "/reset-password/x"]] as const) {
      expect((await env.call(m, `/api/auth${p}`, { body: m === "POST" ? {} : undefined })).status).toBe(404);
    }
  });

  it("every new POST route refuses a missing or foreign Origin", async () => {
    const env = await startEnv();
    for (const p of NEW_POSTS) {
      const none = await env.call("POST", `/api/auth${p}`, { origin: null, body: { email: "a@example.test" } });
      const evil = await env.call("POST", `/api/auth${p}`, { origin: "https://evil.example", body: { email: "a@example.test" } });
      expect([none.status, evil.status]).toEqual([403, 403]);
    }
    expect(await mailsTagged(env, "password-reset")).toHaveLength(0);
  });

  it("writes no password, token or email to the logs, and none to security events", async () => {
    const env = await startEnv();
    await register(env, "kim@example.test");
    const a = cookieOf(await signIn(env, "kim@example.test", PASSWORD));
    const token = await resetToken(env, "kim@example.test");
    await resetWith(env, token, "password123");
    await resetWith(env, token, NEW_PASSWORD);
    await env.call("POST", "/api/auth/change-password", { cookie: a, body: { currentPassword: PASSWORD, newPassword: THIRD_PASSWORD } });
    await new Promise((r) => setTimeout(r, 400));
    const log = logged.join("\n");
    for (const secret of ["kim@example.test", token, PASSWORD, NEW_PASSWORD, THIRD_PASSWORD]) expect(log).not.toContain(secret);
    expect(JSON.stringify(rows(env, `SELECT * FROM "security_events"`))).not.toContain("kim@example.test");
  });
});
