/**
 * T13.2: OwnerIdentity, requireAuth, requireVerified and their use in createApp.
 * Real Express on an ephemeral 127.0.0.1 port, temp roots under os.tmpdir(), the file outbox as
 * the only "email", a mock model provider (no Gemini, no network), nothing in server/data.
 * NR15.1, NR15.4, NR15.25.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, type ApiMount } from "../../server/src/app";
import { isAccountId, openAccountStore, type AccountStore } from "../../server/src/auth/accountStore";
import { createAuth, type OmniAuth } from "../../server/src/auth/auth";
import { createAuthRouter } from "../../server/src/auth/routes";
import { resetDataConfigForTests, type DataConfig, type GatewayConfig } from "../../server/src/config";
import { FileOutboxSender, readOutbox, type OutboxRecord } from "../../server/src/email/fileOutbox";
import { createAiGateway, type AiGateway } from "../../server/src/gateway/aiGateway";
import { LOCAL_OWNER_ID, ownerFor, setGatewayForTests } from "../../server/src/gateway";
import type { HostedConfig } from "../../server/src/hostedConfig";
import { loopbackAgent } from "./helpers/loopbackAgent";
import {
  LOCAL_OWNER,
  PUBLIC_API_PREFIXES,
  PUBLIC_API_ROUTES,
  createOwnerResolver,
  ownerOf,
  type OwnerResolver,
} from "../../server/src/identity";
import { createStorageManager } from "../../server/src/storage/documentStorage";
import { resetStorageForTests } from "../../server/src/storage";
import type { AIProvider } from "../../server/src/services/aiProvider";

vi.setConfig({ testTimeout: 30000 });

const BASE = "https://omni.example.test";
const PASSWORD = "correct horse battery";
const DOC_ID = "11111111-2222-4333-8444-555555555555";
const SIGN_IN_BODY = { error: "Sign in required" };
const VERIFY_BODY = { error: "Verify your email first" };

const GENEROUS = {
  fallback: { window: 60, max: 10000 },
  signIn: { window: 60, max: 10000 },
  signUp: { window: 60, max: 10000 },
  resendVerification: { window: 60, max: 10000 },
  requestPasswordReset: { window: 60, max: 10000 },
};

function hostedConfig(dataRoot: string): HostedConfig {
  return {
    mode: "hosted",
    dataRoot,
    authSecret: "t13-2-test-secret-t13-2-test-secret-0123456789",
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
}

type Reply = { status: number; text: string; json: unknown; setCookie: string[] };
type CallOptions = { body?: unknown; cookie?: string; origin?: string | null };

type Env = {
  root: string;
  store?: AccountStore;
  omni?: OmniAuth;
  outbox: string;
  app: ReturnType<typeof createApp>;
  gateway: AiGateway;
  providerCalls: () => number;
  call(method: string, urlPath: string, options?: CallOptions): Promise<Reply>;
};

const cleanups: (() => Promise<void> | void)[] = [];
let tmp = "";
let counter = 0;

const mockProvider = (counter: { n: number }): AIProvider => ({
  generateJson: async () => "{}",
  generateWithUsage: async () => {
    counter.n += 1;
    return { text: "not json", usage: { inputTokens: 10, outputTokens: 5, reported: true } };
  },
});

async function startEnv(mode: "hosted" | "local", resolverOverride?: OwnerResolver): Promise<Env> {
  const root = path.join(tmp, `root-${++counter}`);
  const outbox = path.join(root, "outbox");
  const dataConfig: DataConfig = {
    root,
    documentsDir: path.join(root, "documents"),
    historyDir: path.join(root, "history"),
    sandbox: false,
    port: 0,
    label: "default",
  };
  const storage =
    mode === "hosted"
      ? createStorageManager({ mode: "hosted", hostedRoot: root, isAccountId })
      : createStorageManager({ mode: "local", documentsDir: dataConfig.documentsDir, historyDir: dataConfig.historyDir });
  const calls = { n: 0 };
  const gatewayConfig: GatewayConfig =
    mode === "hosted"
      ? { mode: "hosted", aiEnabled: true, dailyBudgetUsd: 5, publicReleaseApproved: true }
      : { mode: "local", aiEnabled: true, dailyBudgetUsd: undefined, publicReleaseApproved: false };
  const gateway = createAiGateway({ provider: mockProvider(calls), config: gatewayConfig });
  setGatewayForTests(gateway);

  let store: AccountStore | undefined;
  let omni: OmniAuth | undefined;
  let app: ReturnType<typeof createApp>;
  if (mode === "hosted") {
    const config = hostedConfig(root);
    store = openAccountStore({ dataRoot: root });
    const openStore = store;
    cleanups.push(() => openStore.close());
    omni = createAuth({
      store,
      config,
      emailSender: new FileOutboxSender({ config: { mode: "local" }, dir: outbox }),
      rateLimits: GENEROUS,
    });
    const auth = omni;
    app = createApp({
      runtime: config,
      dataConfig,
      storage,
      ownerResolver:
        resolverOverride ??
        createOwnerResolver("hosted", { getSessionForRequest: (req, res) => auth.getSessionForRequest(req, res), isAccountId }),
      authMount: createAuthRouter(omni),
    });
  } else {
    app = createApp({
      runtime: { mode: "local" },
      dataConfig,
      storage,
      ownerResolver: resolverOverride ?? createOwnerResolver("local"),
    });
  }

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        loopbackAgent.destroy();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );

  const call: Env["call"] = (method, urlPath, o = {}) =>
    new Promise((resolve, reject) => {
      const headers: Record<string, string> = {};
      const origin = o.origin === undefined ? (mode === "hosted" ? BASE : null) : o.origin;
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
          let json: unknown;
          try {
            json = text === "" ? null : JSON.parse(text);
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode ?? 0, text, json, setCookie: res.headers["set-cookie"] ?? [] });
        });
      });
      req.on("error", reject);
      if (payload !== undefined) req.write(payload);
      req.end();
    });

  return { root, store, omni, outbox, app, gateway, providerCalls: () => calls.n, call };
}

async function waitForMail(env: Env, count: number): Promise<OutboxRecord[]> {
  const start = Date.now();
  for (;;) {
    const mails = await readOutbox(env.outbox);
    if (mails.length >= count || Date.now() - start > 4000) return mails;
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** Registers, optionally verifies, signs in and returns the session cookie. */
async function signedIn(env: Env, email: string, verify: boolean): Promise<string> {
  const before = (await readOutbox(env.outbox)).length;
  const up = await env.call("POST", "/api/auth/sign-up/email", { body: { email, password: PASSWORD } });
  expect(up.status).toBe(200);
  if (verify) {
    const mails = await waitForMail(env, before + 1);
    const mail = mails[mails.length - 1] as OutboxRecord;
    const link = /https?:\/\/[^\s]+/.exec(mail.text)?.[0] ?? "";
    const token = new URL(link).searchParams.get("token") ?? "";
    const v = await env.call("GET", `/api/auth/verify-email?token=${encodeURIComponent(token)}`, { origin: null });
    expect(v.status).toBe(200);
  }
  const inn = await env.call("POST", "/api/auth/sign-in/email", { body: { email, password: PASSWORD } });
  expect(inn.status).toBe(200);
  const first = inn.setCookie.find((c) => /session_token=/.test(c) && !/Max-Age=0/i.test(c));
  if (!first) throw new Error("no session cookie");
  return first.split(";")[0] as string;
}

beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "omni-owner-identity-"));
  // The legacy AI router asks getStorage() lazily. Keep it away from server/data.
  vi.stubEnv("OMNI_DATA_DIR", path.join(tmp, "legacy-data"));
  resetDataConfigForTests();
  resetStorageForTests();
  for (const method of ["log", "error", "warn"] as const) vi.spyOn(console, method).mockImplementation(() => undefined);
});

afterEach(async () => {
  while (cleanups.length) {
    try {
      await cleanups.pop()?.();
    } catch {
      /* already closed */
    }
  }
  setGatewayForTests(null);
  resetDataConfigForTests();
  resetStorageForTests();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(tmp, { recursive: true, force: true });
});

/* ------------------------------------------------------------------ resolver (unit) */

describe("createOwnerResolver", () => {
  const req = { headers: {} };

  it("local and sandbox always return the implicit owner and never read a session", async () => {
    const getSessionForRequest = vi.fn();
    const resolver = createOwnerResolver("local", { getSessionForRequest, isAccountId });
    await expect(resolver.resolveOwner(req)).resolves.toEqual({
      ownerId: "local",
      accountId: null,
      verified: true,
      implicit: true,
    });
    expect(getSessionForRequest).not.toHaveBeenCalled();
    expect(LOCAL_OWNER.implicit).toBe(true);
  });

  const accountId = "0b6e2a8e-3c0f-4f43-9d0e-6a3d8d7a1c11";
  const session = (over: Record<string, unknown>) => ({
    getSessionForRequest: async () => ({ accountId, emailVerified: true, email: "a@example.test", sessionId: "s", ...over }),
    isAccountId,
  });

  it("hosted maps the session to ownerId = accountId and verified = emailVerified", async () => {
    await expect(createOwnerResolver("hosted", session({})).resolveOwner(req)).resolves.toEqual({
      ownerId: accountId,
      accountId,
      verified: true,
      implicit: false,
    });
    const unverified = await createOwnerResolver("hosted", session({ emailVerified: false })).resolveOwner(req);
    expect(unverified?.verified).toBe(false);
  });

  it("hosted returns null without a session and for a malformed account id", async () => {
    const none = createOwnerResolver("hosted", { getSessionForRequest: async () => null, isAccountId });
    await expect(none.resolveOwner(req)).resolves.toBeNull();
    for (const bad of ["", "../../etc", "not-a-uuid", "A@example.test"]) {
      await expect(createOwnerResolver("hosted", session({ accountId: bad })).resolveOwner(req)).resolves.toBeNull();
    }
  });

  it("hosted without session dependencies refuses to be built", () => {
    expect(() => createOwnerResolver("hosted")).toThrow();
  });

  it("ownerOf throws when no owner is attached", () => {
    expect(() => ownerOf({})).toThrow();
    expect(() => ownerOf({ owner: null })).toThrow();
    expect(ownerOf({ owner: { ...LOCAL_OWNER } }).ownerId).toBe("local");
  });
});

describe("ownerFor (gateway key)", () => {
  it("uses the account id for a hosted owner and the old key otherwise", () => {
    const base = { ip: "9.9.9.9" } as never;
    expect(ownerFor(base)).toEqual({ ownerId: LOCAL_OWNER_ID, ip: "9.9.9.9" });
    expect(ownerFor({ ...(base as object), owner: { ...LOCAL_OWNER } } as never).ownerId).toBe(LOCAL_OWNER_ID);
    const hosted = { ownerId: "acc-1", accountId: "acc-1", verified: true, implicit: false };
    expect(ownerFor({ ...(base as object), owner: hosted } as never)).toEqual({ ownerId: "acc-1", ip: "9.9.9.9" });
  });
});

/* ------------------------------------------------------------------ hosted gate */

describe("hosted: unauthenticated requests", () => {
  it("answer 401 with one generic body on documents, history, restore, delete, chat and AI routes", async () => {
    const env = await startEnv("hosted");
    const cases: [string, string][] = [
      ["POST", "/api/documents"],
      ["GET", "/api/documents"],
      ["GET", `/api/documents/${DOC_ID}`],
      ["PUT", `/api/documents/${DOC_ID}`],
      ["DELETE", `/api/documents/${DOC_ID}`],
      ["GET", `/api/documents/${DOC_ID}/history`],
      ["POST", `/api/documents/${DOC_ID}/history/v1/restore`],
      ["POST", "/api/ai/chat"],
      ["POST", "/api/ai/generate"],
      ["POST", "/api/ai/edit"],
    ];
    for (const [method, url] of cases) {
      const reply = await env.call(method, url, { body: {} });
      expect(reply.status, `${method} ${url}`).toBe(401);
      expect(reply.json).toEqual(SIGN_IN_BODY);
    }
    expect(env.providerCalls()).toBe(0);
  });

  it("answer the same for garbage, forged and missing cookies, so nothing reveals an account", async () => {
    const env = await startEnv("hosted");
    await signedIn(env, "alice@example.test", true);
    const replies = await Promise.all(
      [undefined, "omni.session_token=garbage", "__Secure-omni.session_token=abc.def", "x=y"].map((cookie) =>
        env.call("GET", "/api/documents", { ...(cookie ? { cookie } : {}) }),
      ),
    );
    for (const r of replies) {
      expect(r.status).toBe(401);
      expect(r.text).toBe(JSON.stringify(SIGN_IN_BODY));
    }
  });

  it("leave the public routes open: health, ai/status and auth/me", async () => {
    const env = await startEnv("hosted");
    expect((await env.call("GET", "/api/health")).status).toBe(200);
    const status = await env.call("GET", "/api/ai/status");
    expect(status.status).toBe(200);
    expect(status.json).toEqual({ available: true });
    const me = await env.call("GET", "/api/auth/me");
    expect(me.status).toBe(200);
    expect(me.json).toMatchObject({ authenticated: false });
  });

  it("fail closed when the resolver throws", async () => {
    const broken: OwnerResolver = {
      resolveOwner: async () => {
        throw new Error("database unavailable alice@example.test");
      },
    };
    const env = await startEnv("hosted", broken);
    const reply = await env.call("GET", "/api/documents");
    expect(reply.status).toBe(401);
    expect(reply.json).toEqual(SIGN_IN_BODY);
    expect(reply.text).not.toContain("alice");
  });
});

describe("hosted: verified and unverified accounts", () => {
  it("lets an unverified account use documents but answers 403 on every AI route", async () => {
    const env = await startEnv("hosted");
    const cookie = await signedIn(env, "bob@example.test", false);

    const list = await env.call("GET", "/api/documents", { cookie });
    expect(list.status).toBe(200);
    const created = await env.call("POST", "/api/documents", { cookie, body: { title: "Mine" } });
    expect(created.status).toBe(201);

    for (const url of ["/api/ai/chat", "/api/ai/generate", "/api/ai/edit"]) {
      const reply = await env.call("POST", url, { cookie, body: { prompt: "hello", message: "hello" } });
      expect(reply.status, url).toBe(403);
      expect(reply.json).toEqual(VERIFY_BODY);
    }
    expect(env.providerCalls()).toBe(0);
    // The public status stays open for an unverified account too.
    expect((await env.call("GET", "/api/ai/status", { cookie })).status).toBe(200);
  });

  it("lets a verified account through to documents and to the AI routes", async () => {
    const env = await startEnv("hosted");
    const cookie = await signedIn(env, "carol@example.test", true);
    expect((await env.call("GET", "/api/documents", { cookie })).status).toBe(200);
    const chat = await env.call("POST", "/api/ai/chat", { cookie, body: {} });
    expect(chat.status).toBe(400); // reached the route's own validation
    const generate = await env.call("POST", "/api/ai/generate", { cookie, body: {} });
    expect(generate.status).toBe(400);
    const edit = await env.call("POST", "/api/ai/edit", { cookie, body: {} });
    expect(edit.status).toBe(400);
  });

  it("keys the gateway by the account id in hosted mode (and never the local key or the email)", async () => {
    const env = await startEnv("hosted");
    const email = "dave@example.test";
    const cookie = await signedIn(env, email, true);
    const accountId = env.store?.findByEmailNormalized(email)?.id as string;
    expect(isAccountId(accountId)).toBe(true);

    await env.call("POST", "/api/ai/generate", { cookie, body: { prompt: "make a doc" } });
    expect(env.providerCalls()).toBe(1);
    const ledger = (env.gateway as unknown as { ledger: { ownerTokens(id: string): number; today(): unknown } }).ledger;
    expect(ledger.ownerTokens(accountId)).toBeGreaterThan(0);
    expect(ledger.ownerTokens(LOCAL_OWNER_ID)).toBe(0);
    expect(ledger.ownerTokens(email)).toBe(0);
    expect(JSON.stringify(ledger.today())).not.toContain("dave");
    expect(JSON.stringify(ledger.today())).not.toContain(accountId);
  });
});

/* ------------------------------------------------------------------ local and sandbox */

describe("local and sandbox: nothing changes", () => {
  it("serves documents, status, health and the AI routes without any sign-in", async () => {
    const env = await startEnv("local");
    expect((await env.call("GET", "/api/documents")).status).toBe(200);
    expect((await env.call("POST", "/api/documents", { body: { title: "Local" } })).status).toBe(201);
    expect((await env.call("GET", "/api/health")).status).toBe(200);
    expect((await env.call("GET", "/api/ai/status")).status).toBe(200);
    expect((await env.call("POST", "/api/ai/chat", { body: {} })).status).toBe(400);
    expect((await env.call("POST", "/api/ai/edit", { body: {} })).status).toBe(400);
  });

  it("keeps the old gateway key", async () => {
    const env = await startEnv("local");
    await env.call("POST", "/api/ai/generate", { body: { prompt: "make a doc" } });
    expect(env.providerCalls()).toBe(1);
    const ledger = (env.gateway as unknown as { ledger: { ownerTokens(id: string): number } }).ledger;
    expect(ledger.ownerTokens(LOCAL_OWNER_ID)).toBeGreaterThan(0);
  });

  it("does not require the origin header or a cookie on state-changing requests", async () => {
    const env = await startEnv("local");
    const reply = await env.call("POST", "/api/documents", { body: { title: "x" }, origin: "https://elsewhere.example" });
    expect(reply.status).toBe(201);
  });
});

/* ------------------------------------------------------------------ route protection */

type Found = { method: string; path: string };

function routesOfRouter(router: { stack: { route?: { path: string; methods: Record<string, boolean> } }[] }, prefix: string): Found[] {
  const out: Found[] = [];
  for (const layer of router.stack) {
    const route = layer.route;
    if (!route) continue;
    const full = route.path === "/" ? prefix : `${prefix}${route.path}`;
    for (const [method, on] of Object.entries(route.methods)) if (on) out.push({ method: method.toUpperCase(), path: full });
  }
  return out;
}

function discoverApiRoutes(app: ReturnType<typeof createApp>): Found[] {
  const found: Found[] = [];
  const top = (app as unknown as { router: { stack: { route?: { path: string; methods: Record<string, boolean> } }[] } }).router;
  found.push(...routesOfRouter(top, "").filter((r) => r.path.startsWith("/api")));
  for (const mount of app.locals.apiMounts as ApiMount[]) {
    found.push(...routesOfRouter(mount.router as never, mount.prefix));
  }
  return found.map((r) => ({
    method: r.method,
    path: r.path.replace(":versionId", "v1").replace(":id", DOC_ID),
  }));
}

describe("route protection (hosted)", () => {
  it("every route registered under /api answers 401 without a cookie unless it is on the public list", async () => {
    const env = await startEnv("hosted");
    const routes = discoverApiRoutes(env.app);
    const keys = routes.map((r) => `${r.method} ${r.path}`);
    // The walk must really see the routes (guards against a vacuous pass).
    for (const expected of [
      "POST /api/documents",
      "GET /api/documents",
      `GET /api/documents/${DOC_ID}`,
      `PUT /api/documents/${DOC_ID}`,
      `DELETE /api/documents/${DOC_ID}`,
      `GET /api/documents/${DOC_ID}/history`,
      `POST /api/documents/${DOC_ID}/history/v1/restore`,
      "POST /api/ai/chat",
      "POST /api/ai/generate",
      "POST /api/ai/edit",
      "GET /api/ai/status",
      "GET /api/health",
    ]) {
      expect(keys).toContain(expected);
    }

    for (const { method, path: url } of routes) {
      const isPublic =
        PUBLIC_API_ROUTES.has(`${method} ${url}`) || PUBLIC_API_PREFIXES.some((p) => url === p || url.startsWith(`${p}/`));
      const reply = await env.call(method, url, { body: {} });
      if (isPublic) expect(reply.status, `${method} ${url}`).toBe(200);
      else {
        expect(reply.status, `${method} ${url}`).toBe(401);
        expect(reply.json).toEqual(SIGN_IN_BODY);
      }
    }
  });

  it("closes unknown /api paths and odd spellings of public paths by default", async () => {
    const env = await startEnv("hosted");
    for (const url of ["/api/not-a-route", "/api/documents-new", "/api/HEALTH", "/api/health/", "/api/AI/status", "/api/ai/status/x"]) {
      for (const method of ["GET", "POST"]) {
        const reply = await env.call(method, url, { body: {} });
        expect(reply.status, `${method} ${url}`).toBe(401);
      }
    }
  });

  it("the origin check covers every state-changing route (403 before any sign-in check)", async () => {
    const env = await startEnv("hosted");
    const state = discoverApiRoutes(env.app).filter((r) => ["POST", "PUT", "PATCH", "DELETE"].includes(r.method));
    expect(state.length).toBeGreaterThanOrEqual(7);
    for (const { method, path: url } of state) {
      const evil = await env.call(method, url, { body: {}, origin: "https://evil.example" });
      expect(evil.status, `${method} ${url}`).toBe(403);
      const none = await env.call(method, url, { body: {}, origin: null });
      expect(none.status, `${method} ${url} (no origin)`).toBe(403);
    }
  });
});
