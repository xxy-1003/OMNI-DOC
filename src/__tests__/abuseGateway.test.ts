/**
 * T13.11: per-account AI fair use wired to the gateway in hosted mode, through real Express.
 * Independent budgets and bursts per account, the friendly "try later" outcome, the per-address
 * backstop across accounts (and req.ip, not X-Forwarded-For, as its key), unverified accounts
 * kept out, a closed release that never calls the provider, and a leak check: no count or limit
 * value in any response body, header or log line. NR15.11, NR15.14, NR15.18.
 * Mock provider only. Keep-alive loopbackAgent, temp roots under os.tmpdir(), no Gemini, no server/data.
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RATE_LIMITED_BODY } from "../../server/src/auth/authConfig";
import { resetDataConfigForTests } from "../../server/src/config";
import { setGatewayForTests } from "../../server/src/gateway";
import { FRIENDLY_MESSAGES } from "../../server/src/gateway/aiGateway";
import { GATEWAY_CODES } from "../../server/src/gateway/friendlyErrors";
import { HOSTED_LIMITS } from "../../server/src/gateway/gatewayLimits";
import { resetStorageForTests } from "../../server/src/storage";
import { buildGenerationPrompt } from "../../server/src/services/aiPrompt";
import { PASSWORD, signedIn, startAbuseEnv, type AbuseEnv, type AbuseEnvOptions, type Reply } from "./helpers/abuseEnv";

vi.setConfig({ testTimeout: 60000 });

let tmp = "";
const envs: AbuseEnv[] = [];

async function start(options: AbuseEnvOptions = {}): Promise<AbuseEnv> {
  const env = await startAbuseEnv(tmp, options);
  envs.push(env);
  return env;
}

let logLines: string[] = [];

beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "omni-abuse-gateway-"));
  vi.stubEnv("OMNI_DATA_DIR", path.join(tmp, "legacy-data"));
  resetDataConfigForTests();
  resetStorageForTests();
  logLines = [];
  for (const method of ["log", "error", "warn", "info"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logLines.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
    });
  }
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

/** The gateway's pre-call estimate for POST /api/ai/generate {prompt: PROMPT} in hosted mode. */
const PROMPT = "make a doc";
const ESTIMATE = Math.ceil(buildGenerationPrompt(PROMPT, new Date().toISOString()).length / 4) + HOSTED_LIMITS.estimatedOutputTokens;
/** Real usage of one mock call. Bigger than the slack below, so a second call no longer fits. */
const USAGE = { inputTokens: 2500, outputTokens: 1000 };
const SLACK = 2000;

const generate = (env: AbuseEnv, cookie: string, headers?: Record<string, string>) =>
  env.call("POST", "/api/ai/generate", { body: { prompt: PROMPT }, cookie, ...(headers ? { headers } : {}) });

const friendly = (kind: keyof typeof FRIENDLY_MESSAGES, reply: Reply): void => {
  expect(reply.status).toBe(503);
  expect(reply.json).toEqual({ success: false, persisted: false, message: FRIENDLY_MESSAGES[kind], code: GATEWAY_CODES[kind] });
};

describe("per-account fair use (hosted)", () => {
  it("two accounts have independent short-burst budgets, and one exhausting its burst gets 'try later' alone", async () => {
    const env = await start({ usage: USAGE, gatewayLimits: { ownerBurstTokens: ESTIMATE + SLACK } });
    const a = await signedIn(env, "burst-a@example.test", true);
    const b = await signedIn(env, "burst-b@example.test", true);

    expect((await generate(env, a)).status).not.toBe(503); // reaches the model; the mock's text is not JSON
    expect(env.providerCalls()).toBe(1);
    friendly("unavailable-soon", await generate(env, a)); // A's burst is used up
    expect(env.providerCalls()).toBe(1); // the refused call never reached the provider

    expect((await generate(env, b)).status).not.toBe(503); // B is not affected
    expect(env.providerCalls()).toBe(2);
    friendly("unavailable-soon", await generate(env, b));
    friendly("unavailable-soon", await generate(env, a)); // still only A's own window
    expect(env.providerCalls()).toBe(2);
  });

  it("two accounts have independent daily budgets, and the daily outcome is the 'later' message", async () => {
    const env = await start({ usage: USAGE, gatewayLimits: { ownerDailyTokens: ESTIMATE + SLACK } });
    const a = await signedIn(env, "daily-a@example.test", true);
    const b = await signedIn(env, "daily-b@example.test", true);

    expect((await generate(env, a)).status).not.toBe(503);
    friendly("unavailable-later", await generate(env, a));
    expect((await generate(env, b)).status).not.toBe(503);
    friendly("unavailable-later", await generate(env, b));
    expect(env.providerCalls()).toBe(2);
    // The ledger is keyed by account: each of the two spent its own allowance.
    const ledger = (env.gateway as unknown as { ledger: { ownerTokens(id: string): number } }).ledger;
    const idA = env.store.findByEmailNormalized("daily-a@example.test")?.id as string;
    const idB = env.store.findByEmailNormalized("daily-b@example.test")?.id as string;
    expect(ledger.ownerTokens(idA)).toBe(3500);
    expect(ledger.ownerTokens(idB)).toBe(3500);
  });

  it("the per-address backstop applies across accounts behind one address, and X-Forwarded-For cannot change its key", async () => {
    const env = await start({
      usage: USAGE,
      trustProxy: false,
      gatewayLimits: { ipBurstTokens: ESTIMATE + SLACK, ownerBurstTokens: 1_000_000 },
    });
    const a = await signedIn(env, "ip-a@example.test", true);
    const b = await signedIn(env, "ip-b@example.test", true);
    expect((await generate(env, a, { "x-forwarded-for": "198.51.100.1" })).status).not.toBe(503);
    // A different account and a different claimed client address: the real address is the same.
    friendly("unavailable-soon", await generate(env, b, { "x-forwarded-for": "198.51.100.2" }));
    friendly("unavailable-soon", await generate(env, b, { "x-forwarded-for": "203.0.113.200" }));
    expect(env.providerCalls()).toBe(1);
  });

  it("behind a trusted proxy the address is the one the proxy reports, so other addresses keep their own budget", async () => {
    const env = await start({
      usage: USAGE,
      trustProxy: 1,
      gatewayLimits: { ipBurstTokens: ESTIMATE + SLACK, ownerBurstTokens: 1_000_000 },
    });
    const a = await signedIn(env, "px-a@example.test", true);
    const b = await signedIn(env, "px-b@example.test", true);
    expect((await generate(env, a, { "x-forwarded-for": "198.51.100.1" })).status).not.toBe(503);
    expect((await generate(env, b, { "x-forwarded-for": "198.51.100.2" })).status).not.toBe(503); // other address
    expect(env.providerCalls()).toBe(2);
    friendly("unavailable-soon", await generate(env, b, { "x-forwarded-for": "198.51.100.1" })); // A's address
    expect(env.providerCalls()).toBe(2);
  });

  it("an unverified account cannot reach the gateway (403) and nothing is spent", async () => {
    const env = await start();
    const cookie = await signedIn(env, "unverified@example.test", false);
    for (const [url, body] of [
      ["/api/ai/generate", { prompt: PROMPT }],
      ["/api/ai/edit", { documentId: "11111111-2222-4333-8444-555555555555", instruction: "x" }],
      ["/api/ai/chat", { message: "hello" }],
    ] as const) {
      const r = await env.call("POST", url, { body, cookie });
      expect(r.status, url).toBe(403);
      expect(r.json).toEqual({ error: "Verify your email first" });
    }
    expect(env.providerCalls()).toBe(0);
    const ledger = (env.gateway as unknown as { ledger: { today(): { requests: number } } }).ledger;
    expect(ledger.today().requests).toBe(0);
  });

  it("a closed-release server never calls the provider, even for a verified account, and says 'later'", async () => {
    const root = path.join(tmp, "closed-root");
    const open = await start({ root });
    await signedIn(open, "early@example.test", true);
    await open.close();
    envs.splice(envs.indexOf(open), 1);

    const closed = await start({ root, publicRelease: false });
    // Registration stays closed; the existing account still signs in.
    expect((await closed.call("POST", "/api/auth/sign-up/email", { body: { email: "late@example.test", password: PASSWORD } })).status).toBe(403);
    const inn = await closed.call("POST", "/api/auth/sign-in/email", { body: { email: "early@example.test", password: PASSWORD } });
    expect(inn.status).toBe(200);
    const cookie = (inn.setCookie.find((c) => /session_token=/.test(c)) as string).split(";")[0] as string;
    for (let i = 0; i < 3; i++) friendly("unavailable-later", await generate(closed, cookie));
    expect(closed.providerCalls()).toBe(0);
    const status = await closed.call("GET", "/api/ai/status");
    expect(status.json).toEqual({ available: false, try: "later" });
  });
});

/* ------------------------------------------------------------------ leak check */

describe("no count or limit value reaches a client or a log", () => {
  // Values nobody would write by accident, so a substring search is meaningful.
  const BURST = 876543;
  const IP_BURST = 998877;
  const DAILY = 987654;
  const BIG_USAGE = 880000;

  it("covers 429 (global, backstop, sign-up cap) and 503 (burst) responses, headers and log lines", async () => {
    const seen: Reply[] = [];
    const env = await start({
      usage: { inputTokens: BIG_USAGE, outputTokens: 0 },
      gatewayLimits: { ownerBurstTokens: BURST, ipBurstTokens: IP_BURST, ownerDailyTokens: DAILY },
      limits: {
        globalApi: { windowSeconds: 60, maxRequests: 30, maxTrackedAddresses: 100 },
        signupPerIpPerDay: 2,
        ipBackstop: { max: 6, windowSeconds: 600, blockSeconds: [60, 300, 900], strikeMemorySeconds: 86_400, maxTrackedAddresses: 10_000 },
      },
    });
    const recording: AbuseEnv = {
      ...env,
      call: async (...args) => {
        const reply = await env.call(...args);
        seen.push(reply);
        return reply;
      },
    };

    const a = await signedIn(recording, "leak-a@example.test", true);
    const b = await signedIn(recording, "leak-b@example.test", true);
    const capped = await recording.call("POST", "/api/auth/sign-up/email", { body: { email: "leak-c@example.test", password: PASSWORD } });
    expect(capped.status).toBe(429); // sign-up cap
    const backstop: number[] = [];
    for (let i = 0; i < 4; i++) {
      backstop.push((await recording.call("POST", "/api/auth/sign-in/email", { body: { email: "nobody@example.test", password: PASSWORD } })).status);
    }
    expect(backstop).toContain(429); // address backstop
    expect((await generate(recording, a)).status).not.toBe(503);
    friendly("unavailable-soon", await generate(recording, a)); // burst
    expect((await generate(recording, b)).status).not.toBe(503);
    expect((await recording.call("GET", "/api/ai/status")).json).toEqual({ available: true });
    const flood: number[] = [];
    for (let i = 0; i < 20; i++) flood.push((await recording.call("GET", "/api/ai/status")).status);
    expect(flood).toContain(429); // global limit

    expect(seen.filter((r) => r.status === 429).length).toBeGreaterThanOrEqual(4);
    expect(seen.filter((r) => r.status === 503).length).toBeGreaterThanOrEqual(1);

    const friendlyTexts = new Set(Object.values(FRIENDLY_MESSAGES));
    const secrets = [BURST, IP_BURST, DAILY, BIG_USAGE].map(String);
    for (const reply of seen) {
      const everything = reply.text + JSON.stringify(reply.headers);
      for (const value of secrets) expect(everything).not.toContain(value);
      for (const name of Object.keys(reply.headers)) expect(name).not.toMatch(/ratelimit|x-retry-after|remaining|quota|usage/i);
      if (reply.status === 429) {
        expect(reply.text).toBe(JSON.stringify(RATE_LIMITED_BODY));
        const retry = Number(reply.headers["retry-after"]);
        expect(Number.isInteger(retry) && retry % 30 === 0 && retry >= 30 && retry <= 3600).toBe(true);
      }
      if (reply.status === 503) {
        const body = reply.json as Record<string, unknown>;
        expect(Object.keys(body).sort()).toEqual(["code", "message", "persisted", "success"]);
        expect(friendlyTexts.has(body.message as string)).toBe(true);
        expect(String(body.message) + String(body.code)).not.toMatch(/\d/);
      }
    }
    expect(logLines.length).toBeGreaterThan(0); // the request log ran, so the check below is not vacuous
    const logs = logLines.join("\n");
    for (const value of secrets) expect(logs).not.toContain(value);
    expect(logs).not.toMatch(/remaining|quota|tokens|ownerBurst|ipBurst|ownerDaily/i);
  });
});
