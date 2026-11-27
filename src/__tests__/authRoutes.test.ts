/**
 * T13.19: hosted registration, email verification, login, logout, session cookie, /api/auth/me.
 * Real Express on an ephemeral 127.0.0.1 port, a temp data root under os.tmpdir(), the file
 * outbox as the only "email", no network, no real address, nothing in server/data.
 * NR15.21 to NR15.25, NR15.27, NR15.28, NR15.30, NR15.31.
 */
import { createRequire } from "node:module";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openAccountStore, type AccountStore } from "../../server/src/auth/accountStore";
import {
  AuthSchemaDriftError,
  PASSWORD_REJECTED_MESSAGE,
  REGISTRATION_CLOSED_MESSAGE,
  createAuth,
  getSessionForRequest,
  isDisallowedPassword,
  type OmniAuth,
} from "../../server/src/auth/auth";
import type { AuthLifetimes, AuthRateLimits } from "../../server/src/auth/authConfig";
import { COMMON_PASSWORDS, LITERAL_COMMON_COUNT, isCommonPassword } from "../../server/src/auth/commonPasswords";
import { EXPOSED_ROUTES, createAuthRouter } from "../../server/src/auth/routes";
import { FileOutboxSender, readOutbox, type OutboxRecord } from "../../server/src/email/fileOutbox";
import type { EmailMessage, EmailSender } from "../../server/src/email/sender";
import { applyHardening, genericErrorHandler } from "../../server/src/http/hardening";
import type { HostedConfig } from "../../server/src/hostedConfig";
import { loopbackAgent } from "./helpers/loopbackAgent";

const serverRequire = createRequire(path.resolve(__dirname, "..", "..", "server", "package.json"));
const express = serverRequire("express") as typeof import("express");

vi.setConfig({ testTimeout: 30000 });

const BASE = "https://omni.example.test";
const ORIGIN = BASE;
const PASSWORD = "correct horse battery";
const OTHER_PASSWORD = "another long passphrase";
const GENERIC_LOGIN_ERROR = "Invalid email or password";

const GENEROUS: Partial<AuthRateLimits> = {
  fallback: { window: 60, max: 10000 },
  signIn: { window: 60, max: 10000 },
  signUp: { window: 60, max: 10000 },
  resendVerification: { window: 60, max: 10000 },
  requestPasswordReset: { window: 60, max: 10000 },
};

function hostedConfig(dataRoot: string, over: Partial<HostedConfig> = {}): HostedConfig {
  return {
    mode: "hosted",
    dataRoot,
    authSecret: "t13-19-test-secret-t13-19-test-secret-0123456789",
    publicBaseUrl: BASE,
    allowedOrigins: [ORIGIN],
    emailProvider: "api",
    emailFrom: "no-reply@omni.example.test",
    unverifiedTtlDays: 7,
    aiDailyBudgetUsd: 5,
    publicAccess: true,
    deleteInactiveDays: undefined,
    allowInsecureLocalhost: false,
    trustProxy: 1,
    ...over,
  };
}

type Reply = { status: number; headers: http.IncomingHttpHeaders; text: string; json: unknown; setCookie: string[] };
type CallOptions = { body?: unknown; rawBody?: string; cookie?: string; origin?: string | null; headers?: Record<string, string> };

type Env = {
  port: number;
  root: string;
  store: AccountStore;
  omni: OmniAuth;
  outbox: string;
  config: HostedConfig;
  call(method: string, urlPath: string, options?: CallOptions): Promise<Reply>;
  close(): Promise<void>;
};

const cleanups: (() => Promise<void> | void)[] = [];
let tmp = "";
let counter = 0;

type EnvOptions = {
  config?: Partial<HostedConfig>;
  rateLimits?: Partial<AuthRateLimits>;
  lifetimes?: Partial<AuthLifetimes>;
  store?: AccountStore;
  root?: string;
  outbox?: string;
  sender?: EmailSender;
  now?: () => Date;
};

async function startEnv(options: EnvOptions = {}): Promise<Env> {
  const root = options.root ?? path.join(tmp, `root-${++counter}`);
  const store = options.store ?? openAccountStore({ dataRoot: root });
  if (!options.store) cleanups.push(() => store.close());
  const outbox = options.outbox ?? path.join(root, "outbox");
  const config = hostedConfig(root, options.config);
  const sender = options.sender ?? new FileOutboxSender({ config: { mode: "local" }, dir: outbox });
  const omni = createAuth({
    store,
    config,
    emailSender: sender,
    now: options.now,
    rateLimits: options.rateLimits ?? GENEROUS,
    lifetimes: options.lifetimes,
  });
  const app = express();
  applyHardening(app, config);
  app.use("/api/auth", createAuthRouter(omni));
  app.use(express.json({ limit: "1mb" }));
  app.get("/api/whoami", async (req, res) => {
    res.json(await getSessionForRequest(omni, req));
  });
  app.use(genericErrorHandler);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;

  const call: Env["call"] = (method, urlPath, o = {}) =>
    new Promise((resolve, reject) => {
      const headers: Record<string, string> = { ...(o.headers ?? {}) };
      const origin = o.origin === undefined ? ORIGIN : o.origin;
      if (origin !== null) headers.origin = origin;
      if (o.cookie) headers.cookie = o.cookie;
      let payload: string | undefined;
      if (o.rawBody !== undefined) payload = o.rawBody;
      else if (o.body !== undefined) payload = JSON.stringify(o.body);
      if (payload !== undefined) {
        headers["content-type"] = "application/json";
        headers["content-length"] = String(Buffer.byteLength(payload));
      }
      const req = http.request({ host: "127.0.0.1", port, method, path: urlPath, headers, agent: loopbackAgent }, (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (c: string) => (text += c));
        res.on("end", () => {
          const json = ((): unknown => {
            try {
              return text === "" ? null : JSON.parse(text);
            } catch {
              return null;
            }
          })();
          resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json, setCookie: res.headers["set-cookie"] ?? [] });
        });
      });
      req.on("error", reject);
      if (payload !== undefined) req.write(payload);
      req.end();
    });

  const env: Env = {
    port,
    root,
    store,
    omni,
    outbox,
    config,
    call,
    close: () =>
      new Promise<void>((resolve) => {
        loopbackAgent.destroy();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
  cleanups.push(() => env.close());
  return env;
}

const cookieHeader = (reply: Reply): string => {
  const first = reply.setCookie.find((c) => /session_token=/.test(c) && !/Max-Age=0/i.test(c));
  if (!first) throw new Error("no session cookie");
  return first.split(";")[0] as string;
};

async function waitForMail(env: Env, count: number, timeoutMs = 4000): Promise<OutboxRecord[]> {
  const start = Date.now();
  for (;;) {
    const mails = await readOutbox(env.outbox);
    if (mails.length >= count || Date.now() - start > timeoutMs) return mails;
    await new Promise((r) => setTimeout(r, 25));
  }
}

const tokenFromMail = (mail: OutboxRecord): string => {
  const link = /https?:\/\/[^\s]+/.exec(mail.text)?.[0] ?? "";
  return new URL(link).searchParams.get("token") ?? "";
};

const signUp = (env: Env, email: string, password = PASSWORD, extra: CallOptions = {}) =>
  env.call("POST", "/api/auth/sign-up/email", { body: { email, password }, ...extra });
const signIn = (env: Env, email: string, password = PASSWORD, extra: CallOptions = {}) =>
  env.call("POST", "/api/auth/sign-in/email", { body: { email, password }, ...extra });

async function register(env: Env, email: string, verify = true): Promise<string> {
  const before = (await readOutbox(env.outbox)).length;
  const reply = await signUp(env, email);
  expect(reply.status).toBe(200);
  const mails = await waitForMail(env, before + 1);
  const mail = mails[mails.length - 1] as OutboxRecord;
  if (verify) {
    const v = await env.call("GET", `/api/auth/verify-email?token=${encodeURIComponent(tokenFromMail(mail))}`, { origin: null });
    expect(v.status).toBe(200);
  }
  return tokenFromMail(mail);
}

const rows = <T>(env: Env, sql: string, ...params: unknown[]): T[] => env.store.db.prepare(sql).all(...params) as T[];

let logged: string[] = [];

beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "omni-auth-routes-"));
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

/* ------------------------------------------------------------------ registration and verification */

describe("registration and email verification (NR15.21)", () => {
  it("sends one verification mail with an https link on PUBLIC_BASE_URL, and the link verifies the account", async () => {
    const env = await startEnv();
    const reply = await signUp(env, "alice@example.test");
    expect(reply.status).toBe(200);
    expect(reply.json).toEqual({ success: true });

    const mails = await waitForMail(env, 1);
    expect(mails).toHaveLength(1);
    const mail = mails[0] as OutboxRecord;
    expect(mail.to).toBe("alice@example.test");
    expect(mail.tag).toBe("verification");
    const link = /https:\/\/[^\s]+/.exec(mail.text)?.[0] ?? "";
    expect(link.startsWith(`${BASE}/verify-email?token=`)).toBe(true);

    expect(env.store.findByEmailNormalized("alice@example.test")?.emailVerified).toBe(false);
    const token = tokenFromMail(mail);
    const verified = await env.call("GET", `/api/auth/verify-email?token=${encodeURIComponent(token)}`, { origin: null });
    expect(verified.status).toBe(200);
    expect(env.store.findByEmailNormalized("alice@example.test")?.emailVerified).toBe(true);

    // The library keeps no copy of the verification token (signed, expiring link): nothing in the
    // verification table can contain it, and no other table does either.
    const dump = JSON.stringify(
      ["verification", "user", "account", "session", "security_events"].map((t) => rows(env, `SELECT * FROM "${t}"`))
    );
    expect(dump).not.toContain(token);
    // Opening the link does not sign anybody in.
    expect(verified.setCookie).toHaveLength(0);
    expect(rows(env, `SELECT id FROM "session"`)).toHaveLength(0);
  });

  it("rejects an expired link and a tampered link, and leaves the account unverified", async () => {
    const env = await startEnv({ lifetimes: { verificationExpiresInSeconds: 1 } });
    await signUp(env, "bob@example.test");
    const [mail] = await waitForMail(env, 1);
    const token = tokenFromMail(mail as OutboxRecord);
    await new Promise((r) => setTimeout(r, 2300));
    const expired = await env.call("GET", `/api/auth/verify-email?token=${encodeURIComponent(token)}`, { origin: null });
    expect(expired.status).toBe(401);
    const tampered = await env.call("GET", `/api/auth/verify-email?token=${encodeURIComponent(token.slice(0, -3) + "AAA")}`, { origin: null });
    expect(tampered.status).toBe(401);
    expect(env.store.findByEmailNormalized("bob@example.test")?.emailVerified).toBe(false);
  });

  it("stores only the email, a hash and timestamps: the name is empty and the password is argon2id", async () => {
    const env = await startEnv();
    await signUp(env, "carol@example.test", PASSWORD, { body: { email: "carol@example.test", password: PASSWORD, name: "Carol Real Name" } });
    const [user] = rows<{ name: string; email: string }>(env, `SELECT name, email FROM "user"`);
    expect(user).toEqual({ name: "", email: "carol@example.test" });
    const [account] = rows<{ password: string; providerId: string }>(env, `SELECT password, providerId FROM "account"`);
    expect(account?.providerId).toBe("credential");
    expect(account?.password.startsWith("$argon2id$v=19$m=19456,t=2,p=1$")).toBe(true);
    expect(account?.password).not.toContain(PASSWORD);
  });

  it("records account-created and email-verified security events without any email or secret", async () => {
    const env = await startEnv();
    await register(env, "dave@example.test");
    const id = env.store.findByEmailNormalized("dave@example.test")?.id as string;
    const kinds = env.store.listSecurityEvents(id).map((e) => e.kind);
    expect(kinds).toEqual(expect.arrayContaining(["account-created", "email-verified"]));
    expect(JSON.stringify(rows(env, `SELECT * FROM "security_events"`))).not.toContain("dave@example.test");
  });
});

/* ------------------------------------------------------------------ uniform responses */

describe("uniform responses (NR15.24)", () => {
  it("sign-up for an existing email answers like a new one, sends nothing to the requester, creates nothing", async () => {
    const env = await startEnv();
    await register(env, "erin@example.test", false);
    const fresh = await signUp(env, "frank@example.test");
    const again = await signUp(env, "erin@example.test", OTHER_PASSWORD);
    expect(again.status).toBe(fresh.status);
    expect(again.json).toEqual(fresh.json);
    expect(Object.keys(again.headers).filter((h) => h === "set-cookie")).toEqual([]);
    // Two mails (erin's first, frank's), none for the repeated sign-up. Allow a late arrival.
    await new Promise((r) => setTimeout(r, 400));
    const mails = await readOutbox(env.outbox);
    expect(mails.map((m) => m.to).sort()).toEqual(["erin@example.test", "frank@example.test"]);
    expect(rows(env, `SELECT id FROM "user"`)).toHaveLength(2);
    // The existing account's password was not replaced.
    expect((await signIn(env, "erin@example.test", OTHER_PASSWORD)).status).toBe(401);
    expect((await signIn(env, "erin@example.test", PASSWORD)).status).toBe(200);
  });

  it("resend for an unknown address answers like one for an unverified address; a verified one sends nothing", async () => {
    const env = await startEnv();
    await register(env, "gina@example.test", false);
    await register(env, "hugo@example.test", true);
    expect((await readOutbox(env.outbox)).length).toBe(2);
    const known = await env.call("POST", "/api/auth/send-verification-email", { body: { email: "gina@example.test" } });
    const unknown = await env.call("POST", "/api/auth/send-verification-email", { body: { email: "nobody@example.test" } });
    const verified = await env.call("POST", "/api/auth/send-verification-email", { body: { email: "hugo@example.test" } });
    expect(known.status).toBe(200);
    expect(unknown.status).toBe(known.status);
    expect(verified.status).toBe(known.status);
    expect(unknown.json).toEqual(known.json);
    expect(verified.json).toEqual(known.json);
    const mails = await waitForMail(env, 3);
    await new Promise((r) => setTimeout(r, 300));
    const all = await readOutbox(env.outbox);
    expect(all.length).toBe(Math.max(3, mails.length));
    expect(all.filter((m) => m.to === "nobody@example.test")).toHaveLength(0);
    expect(all.filter((m) => m.to === "hugo@example.test")).toHaveLength(1);
    expect(all.filter((m) => m.to === "gina@example.test")).toHaveLength(2);
  });

  it("login with a wrong password and with an unknown email give the same 401 and body", async () => {
    const env = await startEnv();
    await register(env, "ivan@example.test");
    const wrong = await signIn(env, "ivan@example.test", OTHER_PASSWORD);
    const unknown = await signIn(env, "nobody@example.test", OTHER_PASSWORD);
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(unknown.json).toEqual(wrong.json);
    expect(JSON.stringify(wrong.json)).toContain(GENERIC_LOGIN_ERROR);
    expect(wrong.setCookie).toHaveLength(0);
  });

  it("timing is roughly equal for new vs existing sign-up and for known vs unknown login", async () => {
    const env = await startEnv();
    await register(env, "judy@example.test");
    const mean = async (run: (i: number) => Promise<unknown>, n = 6): Promise<number> => {
      const t0 = performance.now();
      for (let i = 0; i < n; i++) await run(i);
      return (performance.now() - t0) / n;
    };
    const newSignUp = await mean((i) => signUp(env, `new${i}@example.test`));
    const existingSignUp = await mean(() => signUp(env, "judy@example.test"));
    const wrongPw = await mean(() => signIn(env, "judy@example.test", OTHER_PASSWORD));
    const unknownLogin = await mean(() => signIn(env, "nobody@example.test", OTHER_PASSWORD));
    // Generous bound: both paths hash once. A missing hash would be a gap of one argon2 run or more.
    expect(Math.abs(newSignUp - existingSignUp)).toBeLessThan(250);
    expect(Math.abs(wrongPw - unknownLogin)).toBeLessThan(250);
  });

  it("a slow email provider does not slow the sign-up response (mail is not awaited)", async () => {
    const delivered: string[] = [];
    const slow: EmailSender = {
      async send(message: EmailMessage) {
        await new Promise((r) => setTimeout(r, 1500));
        delivered.push(message.tag);
        return {};
      },
    };
    const env = await startEnv({ sender: slow });
    const t0 = performance.now();
    const reply = await signUp(env, "kate@example.test");
    const elapsed = performance.now() - t0;
    expect(reply.status).toBe(200);
    expect(elapsed).toBeLessThan(1200);
    await new Promise((r) => setTimeout(r, 1800));
    expect(delivered).toEqual(["verification"]);
  });

  it("a failing email provider still gives a normal answer", async () => {
    const broken: EmailSender = {
      async send() {
        throw new Error("smtp down for kate@example.test");
      },
    };
    const env = await startEnv({ sender: broken });
    const reply = await signUp(env, "kate@example.test");
    expect(reply.status).toBe(200);
    expect(reply.json).toEqual({ success: true });
    await new Promise((r) => setTimeout(r, 200));
    expect(logged.join("\n")).not.toContain("kate@example.test");
  });
});

/* ------------------------------------------------------------------ email normalization */

describe("email normalization and collisions", () => {
  it("treats case, spaces and full-width letters as the same address; one account, one mail", async () => {
    const env = await startEnv();
    await register(env, "Alice@Example.TEST", false);
    const spaced = await signUp(env, "  alice@example.test ");
    const wide = await signUp(env, "\uFF21\uFF2C\uFF29\uFF23\uFF25@example.test"); // full-width ALICE
    expect(spaced.status).toBe(200);
    expect(wide.status).toBe(200);
    await new Promise((r) => setTimeout(r, 300));
    expect(rows<{ email: string }>(env, `SELECT email FROM "user"`)).toEqual([{ email: "alice@example.test" }]);
    expect(await readOutbox(env.outbox)).toHaveLength(1);
    // Verify and sign in with a differently written address.
    const [mail] = await readOutbox(env.outbox);
    await env.call("GET", `/api/auth/verify-email?token=${encodeURIComponent(tokenFromMail(mail as OutboxRecord))}`, { origin: null });
    expect((await signIn(env, " ALICE@example.test")).status).toBe(200);
  });
});

/* ------------------------------------------------------------------ login, cookie, /me, logout */

describe("login, session cookie, /me and logout (NR15.22, NR15.25)", () => {
  it("sets a signed, HttpOnly, Secure, SameSite=Lax, Path=/ cookie without a Domain, and no token in the body", async () => {
    const env = await startEnv();
    await register(env, "liam@example.test");
    const reply = await signIn(env, "liam@example.test");
    expect(reply.status).toBe(200);
    expect(reply.json).toEqual({ success: true });
    const cookies = reply.setCookie.filter((c) => /session_token=/.test(c));
    expect(cookies).toHaveLength(1);
    const cookie = cookies[0] as string;
    expect(cookie.startsWith("__Secure-omni.session_token=")).toBe(true);
    expect(cookie).toMatch(/;\s*HttpOnly/i);
    expect(cookie).toMatch(/;\s*Secure/i);
    expect(cookie).toMatch(/;\s*SameSite=Lax/i);
    expect(cookie).toMatch(/;\s*Path=\//i);
    expect(cookie).not.toMatch(/Domain=/i);
    const [row] = rows<{ token: string }>(env, `SELECT token FROM "session"`);
    expect(reply.text).not.toContain(row?.token ?? "no-token");
    // The cookie value is "<token>.<signature>", not the bare token.
    const value = decodeURIComponent(cookie.split(";")[0]!.split("=")[1]!);
    expect(value.startsWith(`${row?.token}.`)).toBe(true);
    expect(reply.headers["cache-control"]).toBe("no-store");
  });

  it("omits Secure only for an explicitly allowed http localhost base URL", async () => {
    const env = await startEnv({ config: { publicBaseUrl: "http://localhost:5173", allowedOrigins: ["http://localhost:5173"], allowInsecureLocalhost: true } });
    await signUp(env, "mia@example.test", PASSWORD, { origin: "http://localhost:5173" });
    const [mail] = await waitForMail(env, 1);
    await env.call("GET", `/api/auth/verify-email?token=${encodeURIComponent(tokenFromMail(mail as OutboxRecord))}`, { origin: null });
    const reply = await signIn(env, "mia@example.test", PASSWORD, { origin: "http://localhost:5173" });
    expect(reply.status).toBe(200);
    const cookie = reply.setCookie.find((c) => /session_token=/.test(c)) as string;
    expect(cookie.startsWith("omni.session_token=")).toBe(true);
    expect(cookie).not.toMatch(/;\s*Secure/i);
    expect(cookie).toMatch(/;\s*HttpOnly/i);
  });

  it("/me: exact shape, no id or token; unauthenticated is 200 with authenticated:false", async () => {
    const env = await startEnv();
    const none = await env.call("GET", "/api/auth/me");
    expect(none.status).toBe(200);
    expect(none.json).toEqual({ authenticated: false, emailVerified: false, email: null });

    await register(env, "nina@example.test", false);
    const login = await signIn(env, "nina@example.test");
    expect(login.status).toBe(200); // an unverified account may sign in
    const cookie = cookieHeader(login);
    const unverified = await env.call("GET", "/api/auth/me", { cookie });
    expect(unverified.json).toEqual({ authenticated: true, emailVerified: false, email: "nina@example.test" });
    expect(Object.keys(unverified.json as object).sort()).toEqual(["authenticated", "email", "emailVerified"]);

    const [mail] = await readOutbox(env.outbox);
    await env.call("GET", `/api/auth/verify-email?token=${encodeURIComponent(tokenFromMail(mail as OutboxRecord))}`, { origin: null });
    const verified = await env.call("GET", "/api/auth/me", { cookie });
    expect(verified.json).toEqual({ authenticated: true, emailVerified: true, email: "nina@example.test" });

    const [session] = rows<{ id: string; token: string; userId: string }>(env, `SELECT id, token, userId FROM "session"`);
    for (const secret of [session?.id, session?.token, session?.userId]) {
      expect(verified.text).not.toContain(secret ?? "x");
    }
  });

  it("getSessionForRequest returns the documented fields and never the token", async () => {
    const env = await startEnv();
    await register(env, "omar@example.test");
    const cookie = cookieHeader(await signIn(env, "omar@example.test"));
    const who = await env.call("GET", "/api/whoami", { cookie });
    const [session] = rows<{ id: string; token: string; userId: string }>(env, `SELECT id, token, userId FROM "session"`);
    expect(who.json).toEqual({ accountId: session?.userId, email: "omar@example.test", emailVerified: true, sessionId: session?.id });
    expect(who.text).not.toContain(session?.token ?? "x");
    expect((await env.call("GET", "/api/whoami")).json).toBeNull();
  });

  it("a modified or unsigned cookie is not a session", async () => {
    const env = await startEnv();
    await register(env, "pia@example.test");
    const cookie = cookieHeader(await signIn(env, "pia@example.test"));
    expect(((await env.call("GET", "/api/auth/me", { cookie })).json as { authenticated: boolean }).authenticated).toBe(true);
    const [name, raw] = cookie.split("=") as [string, string];
    const value = decodeURIComponent(raw);
    const dot = value.lastIndexOf(".");
    const sig = value.slice(dot + 1);
    const flipped = (sig[0] === "A" ? "B" : "A") + sig.slice(1);
    const tampered = `${name}=${encodeURIComponent(`${value.slice(0, dot)}.${flipped}`)}`;
    const bare = `${name}=${encodeURIComponent(value.slice(0, dot))}`;
    for (const bad of [tampered, bare, `${name}=garbage`]) {
      const me = await env.call("GET", "/api/auth/me", { cookie: bad });
      expect(me.json).toEqual({ authenticated: false, emailVerified: false, email: null });
    }
  });

  it("session fixation: a cookie planted before login is ignored, a new id is issued on every login", async () => {
    const env = await startEnv();
    await register(env, "quinn@example.test");
    const planted = "__Secure-omni.session_token=attacker-chosen-value.AAAA";
    const first = await signIn(env, "quinn@example.test", PASSWORD, { cookie: planted });
    const second = await signIn(env, "quinn@example.test");
    expect(first.status).toBe(200);
    const tokens = rows<{ token: string }>(env, `SELECT token FROM "session"`).map((r) => r.token);
    expect(tokens).toHaveLength(2);
    expect(tokens.join(" ")).not.toContain("attacker-chosen-value");
    expect(cookieHeader(first)).not.toBe(cookieHeader(second));
    expect(cookieHeader(first)).not.toContain("attacker-chosen-value");
    // The planted value never works.
    expect(((await env.call("GET", "/api/auth/me", { cookie: planted })).json as { authenticated: boolean }).authenticated).toBe(false);
  });

  it("logout revokes the session on the server: the old cookie stops working and the row is gone", async () => {
    const env = await startEnv();
    await register(env, "rosa@example.test");
    const cookie = cookieHeader(await signIn(env, "rosa@example.test"));
    expect(rows(env, `SELECT id FROM "session"`)).toHaveLength(1);
    const out = await env.call("POST", "/api/auth/sign-out", { cookie });
    expect(out.status).toBe(200);
    expect(rows(env, `SELECT id FROM "session"`)).toHaveLength(0);
    expect(((await env.call("GET", "/api/auth/me", { cookie })).json as { authenticated: boolean }).authenticated).toBe(false);
    const id = env.store.findByEmailNormalized("rosa@example.test")?.id as string;
    expect(env.store.listSecurityEvents(id).map((e) => e.kind)).toEqual(expect.arrayContaining(["login-succeeded", "logout"]));
  });

  it("records login failures against the account (counter, event) and success clears the counter", async () => {
    const env = await startEnv();
    await register(env, "sam@example.test");
    const id = env.store.findByEmailNormalized("sam@example.test")?.id as string;
    await signIn(env, "sam@example.test", OTHER_PASSWORD);
    await signIn(env, "sam@example.test", OTHER_PASSWORD);
    await signIn(env, "nobody@example.test", OTHER_PASSWORD);
    expect(env.store.findByEmailNormalized("sam@example.test")?.failedLoginCount).toBe(2);
    expect(env.store.listSecurityEvents(id).filter((e) => e.kind === "login-failed")).toHaveLength(2);
    expect(rows<{ n: number }>(env, `SELECT COUNT(*) AS n FROM security_events WHERE kind='login-failed' AND accountId IS NULL`)[0]?.n).toBe(1);
    await signIn(env, "sam@example.test");
    expect(env.store.findByEmailNormalized("sam@example.test")?.failedLoginCount).toBe(0);
  });
});

/* ------------------------------------------------------------------ absolute cap */

describe("absolute session lifetime (F5)", () => {
  it("sets the cap at creation and refuses a session past it, deleting the row", async () => {
    const env = await startEnv();
    await register(env, "tina@example.test");
    const cookie = cookieHeader(await signIn(env, "tina@example.test"));
    const [row] = rows<{ createdAt: string; absoluteExpiresAt: string }>(env, `SELECT createdAt, absoluteExpiresAt FROM "session"`);
    const span = new Date(row!.absoluteExpiresAt).getTime() - new Date(row!.createdAt).getTime();
    expect(Math.round(span / 86_400_000)).toBe(90);

    env.store.db.prepare(`UPDATE "session" SET absoluteExpiresAt = ?`).run(new Date(Date.now() - 1000).toISOString());
    const me = await env.call("GET", "/api/auth/me", { cookie });
    expect(me.json).toEqual({ authenticated: false, emailVerified: false, email: null });
    expect(rows(env, `SELECT id FROM "session"`)).toHaveLength(0);
  });

  it("a row without the column falls back to createdAt + 90 days", async () => {
    const env = await startEnv();
    await register(env, "uma@example.test");
    const cookie = cookieHeader(await signIn(env, "uma@example.test"));
    const old = new Date(Date.now() - 91 * 86_400_000).toISOString();
    env.store.db.prepare(`UPDATE "session" SET absoluteExpiresAt = NULL, createdAt = ?`).run(old);
    expect(((await env.call("GET", "/api/auth/me", { cookie })).json as { authenticated: boolean }).authenticated).toBe(false);
    expect(rows(env, `SELECT id FROM "session"`)).toHaveLength(0);
  });

  it("uses the injected clock for the cap", async () => {
    let clock = Date.now();
    const env = await startEnv({ now: () => new Date(clock) });
    await register(env, "vic@example.test");
    const cookie = cookieHeader(await signIn(env, "vic@example.test"));
    clock += 89 * 86_400_000;
    expect(((await env.call("GET", "/api/whoami", { cookie })).json as object | null) !== null).toBe(true);
    clock += 2 * 86_400_000;
    expect((await env.call("GET", "/api/whoami", { cookie })).json).toBeNull();
  });
});

/* ------------------------------------------------------------------ password policy */

describe("password policy (NR15.23)", () => {
  it("rejects short, long, common and email-local-part passwords with a generic message, and accepts 10 and 128", async () => {
    const env = await startEnv();
    const attempt = (email: string, password: string) => signUp(env, email, password);
    const short = await attempt("w1@example.test", "a1b2c3d4e"); // 9
    const long = await attempt("w2@example.test", "x".repeat(129));
    expect(short.status).toBe(400);
    expect(long.status).toBe(400);

    const common = await attempt("w3@example.test", "Password123");
    const upper = await attempt("w4@example.test", "QWERTYUIOP");
    const local = await attempt("alexander-long@example.test", "Alexander-Long");
    for (const reply of [common, upper, local]) {
      expect(reply.status).toBe(400);
      expect(JSON.stringify(reply.json)).toContain(PASSWORD_REJECTED_MESSAGE);
    }
    expect(JSON.stringify(common.json)).toBe(JSON.stringify(upper.json));
    expect(rows(env, `SELECT id FROM "user"`)).toHaveLength(0);

    expect((await attempt("w5@example.test", "q7!vL9#zR2")).status).toBe(200); // exactly 10
    expect((await attempt("w6@example.test", `Zx9-${"k".repeat(124)}`)).status).toBe(200); // exactly 128
  });

  it("embeds a real blocklist", () => {
    expect(LITERAL_COMMON_COUNT).toBeGreaterThanOrEqual(300);
    expect(COMMON_PASSWORDS.size).toBeGreaterThan(LITERAL_COMMON_COUNT);
    expect(isCommonPassword("PaSsWoRd1234")).toBe(true);
    expect(isCommonPassword("correct horse battery")).toBe(false);
  });

  it("property: a password equal to the email local part, in any letter case, is disallowed", () => {
    fc.assert(
      fc.property(
        fc.stringMatching(/^[a-z0-9][a-z0-9.\-_]{9,20}$/),
        fc.array(fc.boolean(), { minLength: 21, maxLength: 21 }),
        (local, flips) => {
          const cased = [...local].map((ch, i) => (flips[i] ? ch.toUpperCase() : ch)).join("");
          return isDisallowedPassword(cased, `${local}@example.test`) === true;
        }
      ),
      { numRuns: 100 }
    );
  });

  it("property: every blocklist entry is disallowed whatever its letter case", () => {
    const entries = [...COMMON_PASSWORDS];
    fc.assert(
      fc.property(fc.nat(entries.length - 1), fc.boolean(), (i, upper) => {
        const entry = entries[i] as string;
        return isDisallowedPassword(upper ? entry.toUpperCase() : entry, "someone@example.test");
      }),
      { numRuns: 200 }
    );
  });
});

/* ------------------------------------------------------------------ exposure, origin, closed state */

describe("route allow-list, origin check, closed registration", () => {
  it("answers 404 for every library route that is not exposed, including look-alike paths", async () => {
    const env = await startEnv();
    await register(env, "wes@example.test");
    const cookie = cookieHeader(await signIn(env, "wes@example.test"));
    const closed: [string, string][] = [
      ["GET", "/api/auth/list-sessions"],
      ["GET", "/api/auth/get-session"],
      ["POST", "/api/auth/revoke-session"],
      ["POST", "/api/auth/delete-user"],
      ["POST", "/api/auth/change-email"],
      ["POST", "/api/auth/update-user"],
      ["POST", "/api/auth/sign-in/social"],
      ["POST", "/api/auth/link-social"],
      ["GET", "/api/auth/callback/google"],
      ["GET", "/api/auth/ok"],
      ["GET", "/api/auth/error"],
      ["GET", "/api/auth/reference"],
      ["GET", "/api/auth/open-api/generate-schema"],
      ["POST", "/api/auth/sign-in/email/"],
      ["POST", "/api/auth/SIGN-IN/EMAIL"],
      ["POST", "/api/auth/sign-in/%65mail"],
      ["POST", "/api/auth//sign-in/email"],
      ["GET", "/api/auth/sign-in/email"],
      ["POST", "/api/auth/verify-email"],
      ["POST", "/api/auth/me"],
      ["GET", "/api/auth/"],
      ["GET", "/api/auth"],
    ];
    for (const [method, url] of closed) {
      const reply = await env.call(method, url, { cookie, body: method === "POST" ? {} : undefined });
      expect([url, reply.status]).toEqual([url, 404]);
      expect(reply.json).toEqual({ success: false, message: "Not found." });
    }
    expect(EXPOSED_ROUTES.size).toBe(10); // T13.20 added reset, change-password and the two revoke routes
    expect(rows(env, `SELECT id FROM "session"`)).toHaveLength(1);
  });

  it("rejects a state-changing request from another origin or with no origin (403), allows GET", async () => {
    const env = await startEnv();
    const evil = await signUp(env, "xena@example.test", PASSWORD, { origin: "https://evil.example.net" });
    const none = await signUp(env, "xena@example.test", PASSWORD, { origin: null });
    expect(evil.status).toBe(403);
    expect(none.status).toBe(403);
    expect((await signIn(env, "xena@example.test", PASSWORD, { origin: "https://evil.example.net" })).status).toBe(403);
    expect((await env.call("POST", "/api/auth/sign-out", { origin: "https://evil.example.net" })).status).toBe(403);
    expect(rows(env, `SELECT id FROM "user"`)).toHaveLength(0);
    expect((await env.call("GET", "/api/auth/me", { origin: null })).status).toBe(200);
    // Referer from an allowed origin is accepted when Origin is absent.
    const viaReferer = await signUp(env, "xena@example.test", PASSWORD, { origin: null, headers: { referer: `${ORIGIN}/sign-up` } });
    expect(viaReferer.status).toBe(200);
  });

  it("closed state: sign-up is a generic 403 and creates nothing; existing accounts still sign in", async () => {
    const root = path.join(tmp, "closed-root");
    const open = await startEnv({ root });
    await register(open, "yara@example.test");
    await open.close();
    const closed = await startEnv({ root, store: open.store, config: { publicAccess: false }, outbox: path.join(root, "outbox2") });
    const reply = await signUp(closed, "zed@example.test");
    expect(reply.status).toBe(403);
    expect(JSON.stringify(reply.json)).toContain(REGISTRATION_CLOSED_MESSAGE);
    // The same answer for an address that already exists: closed does not reveal accounts.
    const existing = await signUp(closed, "yara@example.test");
    expect(existing.status).toBe(403);
    expect(existing.json).toEqual(reply.json);
    expect(closed.store.findByEmailNormalized("zed@example.test")).toBeUndefined();
    expect(await readOutbox(closed.outbox)).toHaveLength(0);
    const login = await signIn(closed, "yara@example.test");
    expect(login.status).toBe(200);
    expect(((await closed.call("GET", "/api/auth/me", { cookie: cookieHeader(login) })).json as { authenticated: boolean }).authenticated).toBe(true);
  });

  it("an oversized auth body is refused before the library sees it", async () => {
    const env = await startEnv();
    const reply = await env.call("POST", "/api/auth/sign-up/email", { rawBody: JSON.stringify({ email: "a@b.test", password: "p".repeat(40_000) }) });
    expect(reply.status).toBe(413);
    expect((await env.call("POST", "/api/auth/sign-in/email", { rawBody: "{not json" })).status).toBe(400);
  });
});

/* ------------------------------------------------------------------ rate limit, client address */

describe("rate limiting (NR15.27) and the client address (F3)", () => {
  const tight: Partial<AuthRateLimits> = { ...GENEROUS, signIn: { window: 60, max: 2 } };

  it("limits sign-in per client address and records a rate-limited event; another address is unaffected", async () => {
    const env = await startEnv({ rateLimits: tight, config: { trustProxy: 1 } });
    const attempt = (ip: string) => signIn(env, "nobody@example.test", OTHER_PASSWORD, { headers: { "x-forwarded-for": ip } });
    expect((await attempt("198.51.100.7")).status).toBe(401);
    expect((await attempt("198.51.100.7")).status).toBe(401);
    const limited = await attempt("198.51.100.7");
    expect(limited.status).toBe(429);
    expect((await attempt("198.51.100.8")).status).toBe(401);
    expect(rows<{ n: number }>(env, `SELECT COUNT(*) AS n FROM security_events WHERE kind='rate-limited'`)[0]?.n).toBe(1);
    // The counters live in the account database.
    expect(rows(env, `SELECT key FROM "rateLimit"`).length).toBeGreaterThan(0);
  });

  it("without OMNI_TRUST_PROXY a client-supplied X-Forwarded-For (or the private header) does not buy a new bucket", async () => {
    const env = await startEnv({ rateLimits: tight, config: { trustProxy: false } });
    const attempt = (n: number) =>
      signIn(env, "nobody@example.test", OTHER_PASSWORD, { headers: { "x-forwarded-for": `203.0.113.${n}`, "x-omni-client-ip": `203.0.113.${n + 100}` } });
    expect((await attempt(1)).status).toBe(401);
    expect((await attempt(2)).status).toBe(401);
    expect((await attempt(3)).status).toBe(429);
  });

  it("limits sign-up and resend with their own rules", async () => {
    const env = await startEnv({
      rateLimits: { ...GENEROUS, signUp: { window: 60, max: 1 }, resendVerification: { window: 60, max: 1 } },
    });
    expect((await signUp(env, "r1@example.test")).status).toBe(200);
    expect((await signUp(env, "r2@example.test")).status).toBe(429);
    expect((await env.call("POST", "/api/auth/send-verification-email", { body: { email: "r1@example.test" } })).status).toBe(200);
    expect((await env.call("POST", "/api/auth/send-verification-email", { body: { email: "r1@example.test" } })).status).toBe(429);
  });
});

/* ------------------------------------------------------------------ schema drift, logs */

describe("startup schema check (F8) and logs (NR15.30, NR15.31)", () => {
  it("passes against the migrated schema and fails when a column the library needs is missing", async () => {
    const env = await startEnv();
    await expect(env.omni.assertSchemaCompatible()).resolves.toBeUndefined();
    env.store.db.exec(`ALTER TABLE "session" DROP COLUMN "absoluteExpiresAt"`);
    await expect(env.omni.assertSchemaCompatible()).rejects.toBeInstanceOf(AuthSchemaDriftError);
    await expect(env.omni.assertSchemaCompatible()).rejects.toThrow(/session/);
  });

  it("never writes a password, token, cookie value or email address to a log line", async () => {
    const env = await startEnv();
    const email = "leak.check@example.test";
    const token = await register(env, email);
    const login = await signIn(env, email);
    const cookie = cookieHeader(login);
    const [session] = rows<{ token: string }>(env, `SELECT token FROM "session"`);
    await signIn(env, email, OTHER_PASSWORD);
    await signIn(env, "other.nobody@example.test", OTHER_PASSWORD);
    await signUp(env, email, OTHER_PASSWORD);
    await signUp(env, "short@example.test", "x");
    await env.call("GET", "/api/auth/me", { cookie });
    await env.call("POST", "/api/auth/sign-out", { cookie });
    await new Promise((r) => setTimeout(r, 200));
    const text = logged.join("\n");
    expect(text.length).toBeGreaterThan(0); // the request log exists
    for (const secret of [PASSWORD, OTHER_PASSWORD, token, session?.token ?? "x", cookie.split("=")[1] ?? "x", "leak.check", "other.nobody", "short@"]) {
      expect(text).not.toContain(secret);
    }
    expect(text).not.toContain(env.config.authSecret);
    // The library's own console format never appears: every line comes through our redactor.
    expect(text).not.toContain("[Better Auth]");
  });
});
