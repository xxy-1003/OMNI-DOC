/**
 * T13.11: abuse protection v1. The one HostedLimits object (defaults, env, bounds), the route
 * policy table checked against the real route list, body caps per route family, the global /api
 * request limiter, and the daily sign-up cap per address. NR15.11, NR15.14, NR15.18, NR15.27.
 * Real Express on an ephemeral 127.0.0.1 port with the keep-alive loopbackAgent, temp roots under
 * os.tmpdir(), the file outbox as the only "email", a mock provider. No Gemini, nothing in server/data.
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createGlobalApiLimiter } from "../../server/src/abuse/globalLimiter";
import {
  DEFAULT_API_REQUESTS_PER_MINUTE,
  DEFAULT_BODY_BYTES,
  HostedLimitsError,
  ROUTE_POLICIES,
  defaultHostedLimits,
  parseByteSize,
  policyFor,
  resolveHostedLimits,
  type HostedLimits,
} from "../../server/src/abuse/limits";
import type { ApiMount } from "../../server/src/app";
import { AUTH_BODY_LIMIT, AUTH_RATE_LIMITS, IP_BACKSTOP, IP_BACKSTOP_PATHS, RATE_LIMITED_BODY } from "../../server/src/auth/authConfig";
import { EXPOSED_ROUTES } from "../../server/src/auth/routes";
import { resetDataConfigForTests, type GatewayConfig } from "../../server/src/config";
import { createGateway, setGatewayForTests } from "../../server/src/gateway";
import { HOSTED_LIMITS } from "../../server/src/gateway/gatewayLimits";
import { HOSTED_IMPORT_JSON_LIMIT, HOSTED_JSON_LIMIT } from "../../server/src/http/hardening";
import { resetStorageForTests } from "../../server/src/storage";
import { PASSWORD, signedIn, startAbuseEnv, type AbuseEnv, type AbuseEnvOptions, type CallOptions } from "./helpers/abuseEnv";

vi.setConfig({ testTimeout: 60000 });

const DOC_ID = "11111111-2222-4333-8444-555555555555";
const T0 = Date.parse("2030-01-01T00:00:00.000Z");

let tmp = "";
const envs: AbuseEnv[] = [];

async function start(options: AbuseEnvOptions = {}): Promise<AbuseEnv> {
  const env = await startAbuseEnv(tmp, options);
  envs.push(env);
  return env;
}

beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "omni-abuse-limits-"));
  vi.stubEnv("OMNI_DATA_DIR", path.join(tmp, "legacy-data"));
  resetDataConfigForTests();
  resetStorageForTests();
  for (const method of ["log", "error", "warn"] as const) vi.spyOn(console, method).mockImplementation(() => undefined);
});

afterEach(async () => {
  while (envs.length) await envs.pop()?.close();
  setGatewayForTests(null);
  resetDataConfigForTests();
  resetStorageForTests();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(tmp, { recursive: true, force: true });
});

/* ------------------------------------------------------------------ HostedLimits object */

describe("resolveHostedLimits", () => {
  it("defaults equal the values the code used before (nothing changed, cost-estimate 14 is not applied)", () => {
    const limits = defaultHostedLimits();
    expect(limits.auth).toEqual(AUTH_RATE_LIMITS);
    expect(limits.ipBackstop).toEqual(IP_BACKSTOP);
    expect(limits.gateway).toEqual({
      ownerDailyTokens: HOSTED_LIMITS.ownerDailyTokens,
      ownerBurstTokens: HOSTED_LIMITS.ownerBurstTokens,
      ownerBurstWindowMs: HOSTED_LIMITS.ownerBurstWindowMs,
      ipBurstTokens: HOSTED_LIMITS.ipBurstTokens,
      ipBurstWindowMs: HOSTED_LIMITS.ipBurstWindowMs,
      globalRequestsPerMinute: HOSTED_LIMITS.globalRequestsPerMinute,
    });
    // The proposed, not approved values stay out of the defaults.
    expect(limits.gateway.ownerDailyTokens).toBe(600_000);
    expect(limits.gateway.ownerBurstTokens).toBe(60_000);
    expect(limits.gateway.ipBurstTokens).toBe(240_000);
    expect(limits.gateway.globalRequestsPerMinute).toBe(60);
    expect(limits.globalApi.maxRequests).toBe(DEFAULT_API_REQUESTS_PER_MINUTE);
    expect(limits.globalApi.maxRequests).toBe(300);
    expect(limits.signupPerIpPerDay).toBe(10);
  });

  it("body caps: auth 16 kB, documents and ai 1 MB, chat 1 MB, import 5 MB reserved, in step with the HTTP constants", () => {
    const { bodyBytes } = defaultHostedLimits();
    expect(bodyBytes).toEqual({ auth: 16384, documents: 1048576, ai: 1048576, chat: 1048576, import: 5242880 });
    expect(parseByteSize(AUTH_BODY_LIMIT)).toBe(DEFAULT_BODY_BYTES.auth);
    expect(parseByteSize(HOSTED_JSON_LIMIT)).toBe(DEFAULT_BODY_BYTES.documents);
    expect(parseByteSize(HOSTED_IMPORT_JSON_LIMIT)).toBe(DEFAULT_BODY_BYTES.import);
  });

  it("reads every value from the environment", () => {
    const limits = resolveHostedLimits({
      OMNI_LIMIT_OWNER_DAILY_TOKENS: "300000",
      OMNI_LIMIT_OWNER_BURST_TOKENS: "30000",
      OMNI_LIMIT_IP_BURST_TOKENS: "90000",
      OMNI_LIMIT_GLOBAL_AI_REQUESTS_PER_MINUTE: "20",
      OMNI_LIMIT_API_REQUESTS_PER_MINUTE: "120",
      OMNI_LIMIT_SIGNUP_PER_IP_PER_DAY: "5",
      OMNI_LIMIT_IP_BACKSTOP_MAX: "40",
      OMNI_LIMIT_IP_BACKSTOP_WINDOW_SECONDS: "300",
      OMNI_LIMIT_AUTH_SIGN_IN_MAX: "7",
      OMNI_LIMIT_AUTH_SIGN_IN_WINDOW_SECONDS: "120",
      OMNI_LIMIT_BODY_AUTH_BYTES: "8kb",
      OMNI_LIMIT_BODY_DOCUMENTS_BYTES: "2mb",
      OMNI_LIMIT_BODY_CHAT_BYTES: "524288",
    });
    expect(limits.gateway).toMatchObject({ ownerDailyTokens: 300000, ownerBurstTokens: 30000, ipBurstTokens: 90000, globalRequestsPerMinute: 20 });
    expect(limits.globalApi.maxRequests).toBe(120);
    expect(limits.signupPerIpPerDay).toBe(5);
    expect(limits.ipBackstop).toMatchObject({ max: 40, windowSeconds: 300 });
    expect(limits.auth.signIn).toEqual({ window: 120, max: 7 });
    expect(limits.auth.signUp).toEqual(AUTH_RATE_LIMITS.signUp);
    expect(limits.bodyBytes).toMatchObject({ auth: 8192, documents: 2097152, chat: 524288 });
  });

  it("keeps ASSISTANT_MAX_BODY_BYTES as the chat default and lets the new variable win", () => {
    expect(resolveHostedLimits({ ASSISTANT_MAX_BODY_BYTES: "2mb" }).bodyBytes.chat).toBe(2 * 1024 * 1024);
    expect(resolveHostedLimits({ ASSISTANT_MAX_BODY_BYTES: "2mb", OMNI_LIMIT_BODY_CHAT_BYTES: "300kb" }).bodyBytes.chat).toBe(300 * 1024);
  });

  it("refuses bad values and names only the variables, never the values", () => {
    const cases: [Record<string, string>, string[]][] = [
      [{ OMNI_LIMIT_OWNER_DAILY_TOKENS: "abc" }, ["OMNI_LIMIT_OWNER_DAILY_TOKENS"]],
      [{ OMNI_LIMIT_OWNER_DAILY_TOKENS: "10" }, ["OMNI_LIMIT_OWNER_DAILY_TOKENS"]],
      [{ OMNI_LIMIT_API_REQUESTS_PER_MINUTE: "0" }, ["OMNI_LIMIT_API_REQUESTS_PER_MINUTE"]],
      [{ OMNI_LIMIT_SIGNUP_PER_IP_PER_DAY: "-3" }, ["OMNI_LIMIT_SIGNUP_PER_IP_PER_DAY"]],
      [{ OMNI_LIMIT_BODY_AUTH_BYTES: "9mb" }, ["OMNI_LIMIT_BODY_AUTH_BYTES"]],
      [{ OMNI_LIMIT_BODY_DOCUMENTS_BYTES: "1.5mb" }, ["OMNI_LIMIT_BODY_DOCUMENTS_BYTES"]],
      [{ ASSISTANT_MAX_BODY_BYTES: "huge" }, ["ASSISTANT_MAX_BODY_BYTES"]],
      [{ OMNI_LIMIT_AUTH_SIGN_IN_MAX: "999999999" }, ["OMNI_LIMIT_AUTH_SIGN_IN_MAX"]],
      // Inconsistent pairs.
      [
        { OMNI_LIMIT_OWNER_BURST_TOKENS: "50000", OMNI_LIMIT_IP_BURST_TOKENS: "40000" },
        ["OMNI_LIMIT_OWNER_BURST_TOKENS", "OMNI_LIMIT_IP_BURST_TOKENS"],
      ],
      [
        { OMNI_LIMIT_OWNER_BURST_TOKENS: "50000", OMNI_LIMIT_OWNER_DAILY_TOKENS: "40000" },
        ["OMNI_LIMIT_OWNER_BURST_TOKENS", "OMNI_LIMIT_OWNER_DAILY_TOKENS"],
      ],
    ];
    for (const [env, names] of cases) {
      let error: unknown;
      try {
        resolveHostedLimits(env);
      } catch (e) {
        error = e;
      }
      expect(error, JSON.stringify(env)).toBeInstanceOf(HostedLimitsError);
      expect([...(error as HostedLimitsError).settings].sort()).toEqual([...names].sort());
      for (const value of Object.values(env)) expect((error as Error).message).not.toContain(value);
    }
  });

  it("the gateway of a hosted server takes its fair-use values from the environment", () => {
    const hosted: GatewayConfig = { mode: "hosted", aiEnabled: true, dailyBudgetUsd: 5, publicReleaseApproved: true };
    const provider = { generateJson: async () => "{}", generateWithUsage: vi.fn() } as never;
    const gateway = createGateway({
      env: { NODE_ENV: "test", OMNI_LIMIT_OWNER_DAILY_TOKENS: "123456", OMNI_LIMIT_IP_BURST_TOKENS: "98765" },
      config: hosted,
      provider,
    });
    const limits = (gateway as unknown as { limits: Record<string, number> }).limits;
    expect(limits.ownerDailyTokens).toBe(123456);
    expect(limits.ipBurstTokens).toBe(98765);
    expect(limits.ownerBurstTokens).toBe(HOSTED_LIMITS.ownerBurstTokens); // untouched default
    expect(limits.promptCapChars).toBe(HOSTED_LIMITS.promptCapChars);
    // A bad value stops the gateway from being built (index.ts then refuses to start).
    expect(() => createGateway({ env: { NODE_ENV: "test", OMNI_LIMIT_OWNER_BURST_TOKENS: "x" }, config: hosted, provider })).toThrow(HostedLimitsError);
  });
});

/* ------------------------------------------------------------------ route policy table */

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

/** Route templates ("/api/documents/:id") as registered, from the app's own route list. */
function discoverApiRoutes(app: AbuseEnv["app"]): Found[] {
  const top = (app as unknown as { router: { stack: { route?: { path: string; methods: Record<string, boolean> } }[] } }).router;
  const found = routesOfRouter(top, "").filter((r) => r.path.startsWith("/api"));
  for (const mount of app.locals.apiMounts as ApiMount[]) found.push(...routesOfRouter(mount.router as never, mount.prefix));
  return found;
}

const STATE_CHANGING = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const concrete = (template: string): string => template.replace(":versionId", "v1").replace(":id", DOC_ID);

describe("every state-changing /api route has a body cap and a rate limit class", () => {
  it("the table covers the real route list (apiMounts and the auth allow-list) in both directions", async () => {
    const env = await start();
    const real = discoverApiRoutes(env.app).filter((r) => STATE_CHANGING.has(r.method));
    for (const expected of [
      "POST /api/documents",
      "PUT /api/documents/:id",
      "DELETE /api/documents/:id",
      "POST /api/documents/:id/history/:versionId/restore",
      "POST /api/ai/chat",
      "POST /api/ai/generate",
      "POST /api/ai/edit",
    ]) {
      expect(real.map((r) => `${r.method} ${r.path}`), "the walk must see the route").toContain(expected);
    }
    const auth = [...EXPOSED_ROUTES].filter((r) => r.split(" ")[0] !== "GET").map((r) => {
      const [method, p] = r.split(" ") as [string, string];
      return { method, path: `/api/auth${p}` };
    });
    expect(auth.length).toBeGreaterThanOrEqual(8);

    const everyRoute = [...real, ...auth];
    for (const route of everyRoute) {
      const policy = policyFor(route.method, route.path);
      expect(policy, `${route.method} ${route.path} has no entry in ROUTE_POLICIES`).toBeDefined();
      expect(policy?.rate).toContain("api-global");
      expect(policy?.rate.length).toBeGreaterThan(0);
      expect(DEFAULT_BODY_BYTES[policy?.body ?? "import"]).toBeGreaterThan(0);
    }
    // No stale entry: every policy is a real route.
    const keys = new Set(everyRoute.map((r) => `${r.method} ${r.path}`));
    for (const p of ROUTE_POLICIES) expect(keys.has(`${p.method} ${p.path}`), `stale policy ${p.method} ${p.path}`).toBe(true);
  });

  it("route families map to the right cap and class", () => {
    for (const p of ROUTE_POLICIES) {
      if (p.path.startsWith("/api/auth/")) expect(p.body).toBe("auth");
      if (p.path.startsWith("/api/documents")) expect(p.body).toBe("documents");
      if (p.path === "/api/ai/chat") expect(p.body).toBe("chat");
      if (p.path === "/api/ai/generate" || p.path === "/api/ai/edit") expect(p.body).toBe("ai");
      // Every route that can reach the model is metered by the gateway.
      if (p.path.startsWith("/api/ai/")) expect(p.rate).toContain("ai-fair-use");
      // Auth routes: a library class that exists, and the backstop exactly on the backstop paths.
      if (p.path.startsWith("/api/auth/")) {
        const cls = p.rate.find((r) => r.startsWith("auth:"));
        expect(cls, p.path).toBeDefined();
        expect(Object.keys(AUTH_RATE_LIMITS)).toContain((cls as string).slice("auth:".length));
        expect(p.rate.includes("auth-ip-backstop"), p.path).toBe(IP_BACKSTOP_PATHS.has(p.path.slice("/api/auth".length)));
      }
    }
    expect(policyFor("POST", "/api/auth/sign-up/email")?.rate).toContain("signup-daily");
    expect(policyFor("POST", "/api/auth/sign-in/email")?.rate).not.toContain("signup-daily");
  });

  it("oversized bodies get 413 on every state-changing route, small ones pass the cap", async () => {
    const caps = { auth: 1024, documents: 2048, ai: 3072, chat: 4096, import: 8192 };
    const env = await start({ limits: { bodyBytes: caps } });
    const cookie = await signedIn(env, "caps@example.test", true);
    for (const policy of ROUTE_POLICIES) {
      const url = concrete(policy.path);
      const big = JSON.stringify({ x: "a".repeat(caps[policy.body] + 64) });
      const over = await env.call(policy.method, url, { rawBody: big, cookie });
      expect(over.status, `${policy.method} ${policy.path} oversized`).toBe(413);
      expect(over.text).not.toMatch(/\d{4}/); // no cap number in the answer
      const small = await env.call(policy.method, url, { rawBody: "{}", cookie });
      expect(small.status, `${policy.method} ${policy.path} small`).not.toBe(413);
    }
  });

  it("the default caps apply when nothing is configured (auth 16 kB, documents 1 MB)", async () => {
    const env = await start();
    const cookie = await signedIn(env, "defaults@example.test", true);
    const authBig = await env.call("POST", "/api/auth/sign-in/email", { rawBody: JSON.stringify({ x: "a".repeat(16 * 1024) }) });
    expect(authBig.status).toBe(413);
    const docBig = await env.call("PUT", `/api/documents/${DOC_ID}`, { rawBody: JSON.stringify({ x: "a".repeat(1024 * 1024) }), cookie });
    expect(docBig.status).toBe(413);
    expect((await env.call("POST", "/api/documents", { body: { title: "fits" }, cookie })).status).toBe(201);
  });
});

/* ------------------------------------------------------------------ global /api limiter */

describe("global request limiter for every /api route (hosted)", () => {
  const tinyApi = (maxRequests: number): Partial<HostedLimits> => ({
    globalApi: { windowSeconds: 60, maxRequests, maxTrackedAddresses: 100 },
  });

  it("answers a generic 429 with a rounded Retry-After and no counters, before any auth work", async () => {
    const clock = { t: T0 };
    const env = await start({ limits: tinyApi(5), clock: () => clock.t });
    for (let i = 0; i < 5; i++) expect((await env.call("GET", "/api/ai/status")).status).toBe(200);

    const limited = await env.call("GET", "/api/ai/status"); // the public status route is limited too
    expect(limited.status).toBe(429);
    expect(limited.json).toEqual(RATE_LIMITED_BODY);
    expect(limited.text).toBe(JSON.stringify(RATE_LIMITED_BODY));
    const retry = Number(limited.headers["retry-after"]);
    expect(Number.isInteger(retry)).toBe(true);
    expect(retry % 30).toBe(0);
    expect(retry).toBeGreaterThanOrEqual(30);
    expect(retry).toBeLessThanOrEqual(3600);
    for (const name of Object.keys(limited.headers)) expect(name).not.toMatch(/ratelimit|x-retry-after|remaining/i);
    expect(limited.headers["x-request-id"]).toBeTruthy(); // hardening ran before the limiter
    expect(limited.headers["cache-control"]).toBe("no-store");

    // Everything under /api is cheap to refuse: no session, wrong origin, unknown path, every route.
    const attempts: [string, string, CallOptions][] = [
      ["GET", "/api/health", {}],
      ["GET", "/api/auth/me", {}],
      ["GET", "/api/not-a-route", {}],
      ["GET", "/api/documents", {}],
      ["POST", "/api/documents", { origin: "https://evil.example", body: {} }],
      ["POST", "/api/auth/sign-in/email", { origin: null, body: { email: "x@example.test", password: PASSWORD } }],
      ...ROUTE_POLICIES.map((p): [string, string, CallOptions] => [p.method, concrete(p.path), { body: {} }]),
    ];
    for (const [method, url, opts] of attempts) {
      const r = await env.call(method, url, opts);
      expect(r.status, `${method} ${url}`).toBe(429);
      expect(r.text).toBe(JSON.stringify(RATE_LIMITED_BODY));
    }
    // Outside /api nothing changes.
    expect((await env.call("GET", "/")).status).toBe(200);

    // The window passes and the address is served again.
    clock.t += 61_000;
    expect((await env.call("GET", "/api/ai/status")).status).toBe(200);
  });

  it("counts per address: a spoofed X-Forwarded-For gets no fresh budget unless a trusted proxy sets it", async () => {
    const spoof = await start({ limits: tinyApi(2), trustProxy: false });
    for (const ip of ["198.51.100.1", "198.51.100.2", "198.51.100.3"]) {
      await spoof.call("GET", "/api/ai/status", { headers: { "x-forwarded-for": ip } });
    }
    expect((await spoof.call("GET", "/api/ai/status", { headers: { "x-forwarded-for": "203.0.113.9" } })).status).toBe(429);

    const proxied = await start({ limits: tinyApi(2), trustProxy: 1 });
    for (let i = 0; i < 2; i++) await proxied.call("GET", "/api/ai/status", { headers: { "x-forwarded-for": "198.51.100.1" } });
    expect((await proxied.call("GET", "/api/ai/status", { headers: { "x-forwarded-for": "198.51.100.1" } })).status).toBe(429);
    // A different client address behind the proxy has its own budget.
    expect((await proxied.call("GET", "/api/ai/status", { headers: { "x-forwarded-for": "198.51.100.2" } })).status).toBe(200);
  });

  it("the default budget is generous: ordinary use never meets it", async () => {
    const env = await start();
    for (let i = 0; i < 40; i++) expect((await env.call("GET", "/api/ai/status")).status).toBe(200);
  });

  it("bounds its memory: with a small table the oldest addresses are dropped", () => {
    const handler = createGlobalApiLimiter({ windowSeconds: 60, maxRequests: 1, maxTrackedAddresses: 3, now: () => T0 });
    const answers: number[] = [];
    const run = (ip: string): void => {
      const res = {
        statusCode: 200,
        status(code: number) {
          this.statusCode = code;
          return this;
        },
        setHeader() {
          return this;
        },
        json() {
          return this;
        },
      };
      handler({ ip } as never, res as never, () => answers.push(200));
      if (res.statusCode === 429) answers.push(429);
    };
    for (const ip of ["1.1.1.1", "2.2.2.2", "3.3.3.3", "4.4.4.4"]) run(ip); // 4th evicts the first
    run("4.4.4.4"); // still tracked: limited
    run("1.1.1.1"); // was evicted: served again
    expect(answers).toEqual([200, 200, 200, 200, 429, 200]);
  });
});

/* ------------------------------------------------------------------ registration abuse */

describe("daily sign-up cap per address", () => {
  const up = (env: AbuseEnv, email: string, headers?: Record<string, string>) =>
    env.call("POST", "/api/auth/sign-up/email", { body: { email, password: PASSWORD }, ...(headers ? { headers } : {}) });

  it("allows the configured number a day, then a generic 429, uniform for new and registered emails, and resets the next day", async () => {
    const clock = { t: T0 };
    const env = await start({ limits: { signupPerIpPerDay: 3 }, clock: () => clock.t });
    expect((await up(env, "a@example.test")).status).toBe(200);
    expect((await up(env, "b@example.test")).status).toBe(200);
    expect((await up(env, "a@example.test")).status).toBe(200); // already registered: same answer, same count

    const newEmail = await up(env, "c@example.test");
    const knownEmail = await up(env, "a@example.test");
    for (const r of [newEmail, knownEmail]) {
      expect(r.status).toBe(429);
      expect(r.text).toBe(JSON.stringify(RATE_LIMITED_BODY));
      expect(Number(r.headers["retry-after"]) % 30).toBe(0);
    }
    expect(newEmail.headers["retry-after"]).toBe(knownEmail.headers["retry-after"]);
    expect(env.store.findByEmailNormalized("c@example.test")).toBeUndefined();

    // A spoofed X-Forwarded-For does not pick another bucket.
    expect((await up(env, "d@example.test", { "x-forwarded-for": "203.0.113.50" })).status).toBe(429);
    // Sign-in is not a sign-up: existing accounts are unaffected.
    expect((await env.call("POST", "/api/auth/sign-in/email", { body: { email: "a@example.test", password: PASSWORD } })).status).toBe(200);

    clock.t += 24 * 60 * 60 * 1000 + 1000;
    expect((await up(env, "c@example.test")).status).toBe(200);
  });

  it("counts only answered sign-ups: a rejected password does not use the cap", async () => {
    const env = await start({ limits: { signupPerIpPerDay: 2 } });
    expect((await env.call("POST", "/api/auth/sign-up/email", { body: { email: "w@example.test", password: "short" } })).status).toBe(400);
    expect((await up(env, "x@example.test")).status).toBe(200);
    expect((await up(env, "y@example.test")).status).toBe(200);
    expect((await up(env, "z@example.test")).status).toBe(429);
  });

  it("the closed state is unchanged: 403 'Registration is closed.' and nothing is counted", async () => {
    const env = await start({ publicRelease: false, limits: { signupPerIpPerDay: 1 } });
    for (let i = 0; i < 3; i++) {
      const r = await up(env, `closed${i}@example.test`);
      expect(r.status).toBe(403);
      expect(r.json).toMatchObject({ message: "Registration is closed." });
    }
    expect(env.store.countIpCounters("signup-day")).toBe(0);
  });

  it("is configurable through the environment (default 10)", () => {
    expect(resolveHostedLimits({ OMNI_LIMIT_SIGNUP_PER_IP_PER_DAY: "25" }).signupPerIpPerDay).toBe(25);
    expect(defaultHostedLimits().signupPerIpPerDay).toBe(10);
  });
});
