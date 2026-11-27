/**
 * T13.20: password reset and recovery, change password, sign out everywhere.
 * Real Express on an ephemeral 127.0.0.1 port, a temp data root under os.tmpdir(), the file
 * outbox as the only "email", no network, nothing in server/data. NR15.24, NR15.25, NR15.30.
 */
import { createRequire } from "node:module";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openAccountStore, type AccountStore } from "../../server/src/auth/accountStore";
import { createAuth, type OmniAuth } from "../../server/src/auth/auth";
import type { AuthRateLimits } from "../../server/src/auth/authConfig";
import { EXPOSED_ROUTES, createAuthRouter } from "../../server/src/auth/routes";
import { FileOutboxSender, readOutbox, type OutboxRecord } from "../../server/src/email/fileOutbox";
import type { EmailSender } from "../../server/src/email/sender";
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

const hostedConfig = (dataRoot: string): HostedConfig => ({
  mode: "hosted",
  dataRoot,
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
});

type Reply = { status: number; headers: http.IncomingHttpHeaders; text: string; json: unknown; setCookie: string[] };
type CallOptions = { body?: unknown; cookie?: string; origin?: string | null };

type Env = {
  store: AccountStore;
  omni: OmniAuth;
  outbox: string;
  call(method: string, urlPath: string, options?: CallOptions): Promise<Reply>;
};

const cleanups: (() => Promise<void> | void)[] = [];
let tmp = "";
let counter = 0;

async function startEnv(options: { rateLimits?: Partial<AuthRateLimits>; sender?: EmailSender } = {}): Promise<Env> {
  const root = path.join(tmp, `root-${++counter}`);
  const store = openAccountStore({ dataRoot: root });
  cleanups.push(() => store.close());
  const outbox = path.join(root, "outbox");
  const config = hostedConfig(root);
  const sender = options.sender ?? new FileOutboxSender({ config: { mode: "local" }, dir: outbox });
  const omni = createAuth({ store, config, emailSender: sender, rateLimits: options.rateLimits ?? GENEROUS });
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
      if (o.body !== undefined) {
        payload = JSON.stringify(o.body);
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
  return { store, omni, outbox, call };
}

const sessionCookie = (reply: Reply): string => {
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
const settle = (ms = 300) => new Promise((r) => setTimeout(r, ms));
const tokenFromMail = (mail: OutboxRecord): string =>
  new URL(/https?:\/\/[^\s]+/.exec(mail.text)?.[0] ?? "").searchParams.get("token") ?? "";
const rows = <T>(env: Env, sql: string, ...params: unknown[]): T[] => env.store.db.prepare(sql).all(...params) as T[];
const me = async (env: Env, cookie: string) =>
  ((await env.call("GET", "/api/auth/me", { cookie })).json as { authenticated: boolean }).authenticated;

const signIn = (env: Env, email: string, password = PASSWORD) =>
  env.call("POST", "/api/auth/sign-in/email", { body: { email, password } });
const requestReset = (env: Env, email: string) => env.call("POST", "/api/auth/request-password-reset", { body: { email } });
const reset = (env: Env, token: string, newPassword: string) =>
  env.call("POST", "/api/auth/reset-password", { body: { token, newPassword } });

async function register(env: Env, email: string, verify = true): Promise<void> {
  const before = (await readOutbox(env.outbox)).length;
  const r = await env.call("POST", "/api/auth/sign-up/email", { body: { email, password: PASSWORD } });
  expect(r.status).toBe(200);
  const mails = await waitForMail(env, before + 1);
  if (verify) {
    const token = tokenFromMail(mails[mails.length - 1] as OutboxRecord);
    const v = await env.call("GET", `/api/auth/verify-email?token=${encodeURIComponent(token)}`, { origin: null });
    expect(v.status).toBe(200);
  }
}

/** Requests a reset and returns the token from the new mail. */
async function resetToken(env: Env, email: string): Promise<string> {
  const before = (await readOutbox(env.outbox)).length;
  expect((await requestReset(env, email)).status).toBe(200);
  const mails = await waitForMail(env, before + 1);
  expect(mails).toHaveLength(before + 1);
  return tokenFromMail(mails[mails.length - 1] as OutboxRecord);
}

let logged: string[] = [];

beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "omni-auth-recovery-"));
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

/* ------------------------------------------------------------------ reset */

describe("password reset (NR15.24)", () => {
  it("sends one reset mail with an https SPA link and a 1 hour text; the token is stored hashed with a 1 h expiry", async () => {
    const env = await startEnv();
    await register(env, "alice@example.test");
    const token = await resetToken(env, "alice@example.test");
    const mails = await readOutbox(env.outbox);
    const mail = mails[mails.length - 1] as OutboxRecord;
    expect(mail.to).toBe("alice@example.test");
    expect(mail.tag).toBe("password-reset");
    expect(/https:\/\/[^\s]+/.exec(mail.text)?.[0]?.startsWith(`${BASE}/reset-password?token=`)).toBe(true);
    expect(mail.text).toContain("1 hour");
    expect(token.length).toBeGreaterThan(10);

    const verification = rows<{ identifier: string; value: string; expiresAt: string }>(env, `SELECT * FROM "verification"`);
    expect(verification).toHaveLength(1);
    expect(JSON.stringify(verification)).not.toContain(token);
    const ttl = new Date(verification[0]!.expiresAt).getTime() - Date.now();
    expect(ttl).toBeGreaterThan(59 * 60_000);
    expect(ttl).toBeLessThanOrEqual(60 * 60_000 + 5000);
  });

  it("changes the password, revokes all sessions, issues none, sends the notice, and the token works once", async () => {
    const env = await startEnv();
    await register(env, "bob@example.test");
    const a = sessionCookie(await signIn(env, "bob@example.test"));
    const b = sessionCookie(await signIn(env, "bob@example.test"));
    expect(await me(env, a)).toBe(true);
    const token = await resetToken(env, "bob@example.test");

    const done = await reset(env, token, NEW_PASSWORD);
    expect(done.status).toBe(200);
    expect(done.setCookie.filter((c) => /session_token=/.test(c) && !/Max-Age=0/i.test(c))).toHaveLength(0);
    expect(rows(env, `SELECT id FROM "session"`)).toHaveLength(0);
    expect(await me(env, a)).toBe(false);
    expect(await me(env, b)).toBe(false);
    expect((await signIn(env, "bob@example.test", PASSWORD)).status).toBe(401);
    expect((await signIn(env, "bob@example.test", NEW_PASSWORD)).status).toBe(200);

    const second = await reset(env, token, THIRD_PASSWORD);
    expect(second.status).toBe(400);
    expect(JSON.stringify(second.json)).toMatch(/INVALID_TOKEN|invalid token/i);
    expect((await signIn(env, "bob@example.test", THIRD_PASSWORD)).status).toBe(401);
    expect((await signIn(env, "bob@example.test", NEW_PASSWORD)).status).toBe(200);

    const mails = await waitForMail(env, 3);
    const notice = mails.filter((m) => m.tag === "password-changed");
    expect(notice).toHaveLength(1);
    expect(notice[0]?.to).toBe("bob@example.test");
    expect(notice[0]?.text).toContain(`${BASE}/forgot-password`);

    const id = env.store.findByEmailNormalized("bob@example.test")?.id as string;
    expect(env.store.listSecurityEvents(id).map((e) => e.kind)).toEqual(
      expect.arrayContaining(["password-reset-requested", "password-reset-completed"])
    );
  });

  it("rejects an expired token (generic 400) and an unknown token, and changes nothing", async () => {
    const env = await startEnv();
    await register(env, "carol@example.test");
    const token = await resetToken(env, "carol@example.test");
    // The library compares expiresAt with the wall clock, so age the stored row instead of the clock.
    env.store.db.prepare(`UPDATE "verification" SET expiresAt = ?`).run(new Date(Date.now() - 1000).toISOString());
    const expired = await reset(env, token, NEW_PASSWORD);
    const unknown = await reset(env, "not-a-real-token", NEW_PASSWORD);
    expect(expired.status).toBe(400);
    expect(unknown.status).toBe(400);
    expect(expired.json).toEqual(unknown.json);
    expect((await signIn(env, "carol@example.test", PASSWORD)).status).toBe(200);
  });

  it("applies the password policy: too short, too long and common passwords are rejected and the token stays usable", async () => {
    const env = await startEnv();
    await register(env, "dave@example.test");
    const token = await resetToken(env, "dave@example.test");
    for (const bad of ["short", "x".repeat(129), "password1234", "Password1234"]) {
      const r = await reset(env, token, bad);
      expect(r.status).toBe(400);
    }
    expect((await signIn(env, "dave@example.test", PASSWORD)).status).toBe(200);
    expect((await reset(env, token, "p".repeat(128))).status).toBe(200);
  });
});

/* ------------------------------------------------------------------ request uniformity, caps */

describe("request-password-reset: uniform answer, limits (NR15.24)", () => {
  it("answers identically for unknown, verified and unverified addresses; mail only for known ones", async () => {
    const env = await startEnv();
    await register(env, "erin@example.test", true);
    await register(env, "frank@example.test", false);
    const before = (await readOutbox(env.outbox)).length;
    const verified = await requestReset(env, "erin@example.test");
    const unverified = await requestReset(env, "frank@example.test");
    const unknown = await requestReset(env, "nobody@example.test");
    for (const r of [unverified, unknown]) {
      expect(r.status).toBe(verified.status);
      expect(r.json).toEqual(verified.json);
      expect(r.setCookie).toHaveLength(0);
    }
    expect(verified.status).toBe(200);
    await waitForMail(env, before + 2);
    await settle();
    const resets = (await readOutbox(env.outbox)).filter((m) => m.tag === "password-reset");
    expect(resets.map((m) => m.to).sort()).toEqual(["erin@example.test", "frank@example.test"]);
  });

  it("response time does not depend on the address being known, nor on a slow mail provider", async () => {
    const slow: EmailSender = {
      async send() {
        await new Promise((r) => setTimeout(r, 1500));
        return {};
      },
    };
    const env = await startEnv({ sender: slow });
    await register(env, "gina@example.test", false);
    const mean = async (run: (i: number) => Promise<unknown>, n = 3): Promise<number> => {
      const t0 = performance.now();
      for (let i = 0; i < n; i++) await run(i);
      return (performance.now() - t0) / n;
    };
    const known = await mean(() => requestReset(env, "gina@example.test"));
    const unknown = await mean((i) => requestReset(env, `nobody${i}@example.test`));
    expect(known).toBeLessThan(1000);
    expect(Math.abs(known - unknown)).toBeLessThan(250);
  });

  it("caps reset mails per account (3 per hour, normalized address); extra requests look the same and send nothing", async () => {
    const env = await startEnv();
    await register(env, "hugo@example.test");
    const variants = ["hugo@example.test", "  HUGO@Example.test ", "ＨＵＧＯ@example.test", "hugo@example.test", "hugo@example.test"];
    const replies: Reply[] = [];
    for (const v of variants) replies.push(await requestReset(env, v));
    for (const r of replies) {
      expect(r.status).toBe(200);
      expect(r.json).toEqual(replies[0]?.json);
    }
    await waitForMail(env, 4);
    await settle();
    const resets = (await readOutbox(env.outbox)).filter((m) => m.tag === "password-reset");
    expect(resets).toHaveLength(3);
  });

  it("limits requests per IP (customRules) with a 429", async () => {
    const env = await startEnv({ rateLimits: { ...GENEROUS, requestPasswordReset: { window: 3600, max: 3 } } });
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) statuses.push((await requestReset(env, `x${i}@example.test`)).status);
    expect(statuses).toEqual([200, 200, 200, 429, 429]);
  });
});

/* ------------------------------------------------------------------ change password, sign out everywhere */

describe("change password and sign out everywhere (NR15.25)", () => {
  it("needs the current password; keeps this session with a new id; revokes others; sends the notice", async () => {
    const env = await startEnv();
    await register(env, "ivan@example.test");
    const current = sessionCookie(await signIn(env, "ivan@example.test"));
    const other = sessionCookie(await signIn(env, "ivan@example.test"));

    const wrong = await env.call("POST", "/api/auth/change-password", {
      cookie: current,
      body: { currentPassword: "not the password", newPassword: NEW_PASSWORD },
    });
    expect(wrong.status).toBe(400);
    expect(await me(env, other)).toBe(true);
    expect((await signIn(env, "ivan@example.test", PASSWORD)).status).toBe(200);

    const ok = await env.call("POST", "/api/auth/change-password", {
      cookie: current,
      // the client cannot opt out of revoking other sessions
      body: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD, revokeOtherSessions: false },
    });
    expect(ok.status).toBe(200);
    expect(ok.json).toEqual({ success: true });
    const rotated = sessionCookie(ok);
    expect(rotated).not.toBe(current);
    expect(await me(env, rotated)).toBe(true);
    expect(await me(env, current)).toBe(false);
    expect(await me(env, other)).toBe(false);
    expect((await signIn(env, "ivan@example.test", PASSWORD)).status).toBe(401);
    expect((await signIn(env, "ivan@example.test", NEW_PASSWORD)).status).toBe(200);

    const notice = (await waitForMail(env, 2)).filter((m) => m.tag === "password-changed");
    expect(notice).toHaveLength(1);
    const id = env.store.findByEmailNormalized("ivan@example.test")?.id as string;
    expect(env.store.listSecurityEvents(id).map((e) => e.kind)).toContain("password-changed");
  });

  it("rejects a new password equal to the old one, and common or out-of-bounds ones, with a generic 400", async () => {
    const env = await startEnv();
    await register(env, "judy@example.test");
    const cookie = sessionCookie(await signIn(env, "judy@example.test"));
    const same = await env.call("POST", "/api/auth/change-password", {
      cookie,
      body: { currentPassword: PASSWORD, newPassword: PASSWORD },
    });
    expect(same.status).toBe(400);
    expect((same.json as { code?: string }).code).toBe("PASSWORD_NOT_ALLOWED");
    for (const bad of ["password1234", "short", "x".repeat(129)]) {
      const r = await env.call("POST", "/api/auth/change-password", { cookie, body: { currentPassword: PASSWORD, newPassword: bad } });
      expect(r.status).toBe(400);
    }
    expect((await signIn(env, "judy@example.test", PASSWORD)).status).toBe(200);
    expect((await readOutbox(env.outbox)).filter((m) => m.tag === "password-changed")).toHaveLength(0);
  });

  it("requires a session", async () => {
    const env = await startEnv();
    for (const p of ["/api/auth/change-password", "/api/auth/revoke-sessions", "/api/auth/revoke-other-sessions"]) {
      const r = await env.call("POST", p, { body: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD } });
      expect(r.status).toBe(401);
    }
  });

  it("revoke-sessions signs out every device, including this one", async () => {
    const env = await startEnv();
    await register(env, "kate@example.test");
    const cookies = [
      sessionCookie(await signIn(env, "kate@example.test")),
      sessionCookie(await signIn(env, "kate@example.test")),
      sessionCookie(await signIn(env, "kate@example.test")),
    ];
    const out = await env.call("POST", "/api/auth/revoke-sessions", { cookie: cookies[0], body: {} });
    expect(out.status).toBe(200);
    expect(rows(env, `SELECT id FROM "session"`)).toHaveLength(0);
    for (const c of cookies) expect(await me(env, c)).toBe(false);
    const id = env.store.findByEmailNormalized("kate@example.test")?.id as string;
    expect(env.store.listSecurityEvents(id).map((e) => e.kind)).toContain("sessions-revoked");
  });

  it("revoke-other-sessions keeps this device only", async () => {
    const env = await startEnv();
    await register(env, "liam@example.test");
    const keep = sessionCookie(await signIn(env, "liam@example.test"));
    const drop = sessionCookie(await signIn(env, "liam@example.test"));
    expect((await env.call("POST", "/api/auth/revoke-other-sessions", { cookie: keep, body: {} })).status).toBe(200);
    expect(await me(env, keep)).toBe(true);
    expect(await me(env, drop)).toBe(false);
  });
});

/* ------------------------------------------------------------------ exposure */

describe("route exposure and origin check", () => {
  it("lists exactly the T13.20 additions and keeps session listing, token revoke and the reset callback closed", async () => {
    for (const r of ["POST /request-password-reset", "POST /reset-password", "POST /change-password", "POST /revoke-sessions", "POST /revoke-other-sessions"]) {
      expect(EXPOSED_ROUTES.has(r)).toBe(true);
    }
    for (const r of ["GET /list-sessions", "POST /revoke-session", "GET /reset-password/abc", "GET /reset-password", "POST /delete-user"]) {
      expect(EXPOSED_ROUTES.has(r)).toBe(false);
    }
    const env = await startEnv();
    await register(env, "mia@example.test");
    const cookie = sessionCookie(await signIn(env, "mia@example.test"));
    expect((await env.call("GET", "/api/auth/list-sessions", { cookie })).status).toBe(404);
    expect((await env.call("POST", "/api/auth/revoke-session", { cookie, body: { token: "x" } })).status).toBe(404);
    const cb = await env.call("GET", "/api/auth/reset-password/sometoken?callbackURL=%2Freset-password", { cookie });
    expect(cb.status).toBe(404);
    expect(cb.headers.location).toBeUndefined();
  });

  it("refuses the new POST routes from a foreign or missing origin", async () => {
    const env = await startEnv();
    await register(env, "nina@example.test");
    const cookie = sessionCookie(await signIn(env, "nina@example.test"));
    const paths = ["request-password-reset", "reset-password", "change-password", "revoke-sessions", "revoke-other-sessions"];
    for (const p of paths) {
      for (const origin of ["https://evil.example", null]) {
        const r = await env.call("POST", `/api/auth/${p}`, {
          cookie,
          origin,
          body: { email: "nina@example.test", token: "t", newPassword: NEW_PASSWORD, currentPassword: PASSWORD },
        });
        expect(r.status).toBe(403);
      }
    }
    expect(await me(env, cookie)).toBe(true);
    expect((await signIn(env, "nina@example.test", PASSWORD)).status).toBe(200);
  });

  it("rejects an oversized body before it reaches the library", async () => {
    const env = await startEnv();
    const r = await env.call("POST", "/api/auth/reset-password", { body: { token: "t", newPassword: "x".repeat(40_000) } });
    expect(r.status).toBe(413);
  });
});

/* ------------------------------------------------------------------ logs and events */

describe("no secrets in logs or security events (NR15.30)", () => {
  it("keeps passwords, tokens and addresses out of logs and the events table across the whole flow", async () => {
    const env = await startEnv();
    await register(env, "omar@example.test");
    const cookie = sessionCookie(await signIn(env, "omar@example.test"));
    const token = await resetToken(env, "omar@example.test");
    await requestReset(env, "nobody@example.test");
    await reset(env, "bad-token-value-123456", NEW_PASSWORD);
    await reset(env, token, NEW_PASSWORD);
    await env.call("POST", "/api/auth/change-password", { cookie, body: { currentPassword: PASSWORD, newPassword: THIRD_PASSWORD } });
    const fresh = sessionCookie(await signIn(env, "omar@example.test", NEW_PASSWORD));
    const changed = await env.call("POST", "/api/auth/change-password", {
      cookie: fresh,
      body: { currentPassword: NEW_PASSWORD, newPassword: THIRD_PASSWORD },
    });
    expect(changed.status).toBe(200);
    // change-password rotates the session id, so the old cookie is gone; use the new one.
    expect((await env.call("POST", "/api/auth/revoke-sessions", { cookie: sessionCookie(changed), body: {} })).status).toBe(200);
    await settle();

    const out = logged.join("\n");
    const events = JSON.stringify(rows(env, `SELECT * FROM "security_events"`));
    for (const secret of [PASSWORD, NEW_PASSWORD, THIRD_PASSWORD, token, "omar@example.test", "nobody@example.test", "bad-token-value-123456"]) {
      expect(out).not.toContain(secret);
      expect(events).not.toContain(secret);
    }
    const kinds = rows<{ kind: string }>(env, `SELECT DISTINCT kind FROM "security_events"`).map((r) => r.kind);
    expect(kinds).toEqual(expect.arrayContaining(["password-reset-requested", "password-reset-completed", "password-changed", "sessions-revoked"]));
  });
});
