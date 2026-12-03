/**
 * Configuration and credential failures, the missing-key status, and the deadline the retries respect.
 * Fake clients and in-memory gateways only: no network, no live AI, no real key.
 */
import { describe, expect, it } from "vitest";
import type { Request, Response } from "express";
import type { ChatRequest } from "@shared/assistant";
import {
  createGeminiProvider,
  ProviderError,
  type AIProvider,
  type GeminiLike,
  type GenerateInput,
} from "../../server/src/services/aiProvider";
import { createAiGateway, FRIENDLY_MESSAGES, GatewayError } from "../../server/src/gateway/aiGateway";
import { GATEWAY_CODES, GATEWAY_STATUS, mapGatewayError } from "../../server/src/gateway/friendlyErrors";
import { createStatusHandler } from "../../server/src/routes/aiStatus";
import { runAssistant } from "../../server/src/services/assistantPipeline";
import type { GatewayConfig } from "../../server/src/config";
import { createAiStatusStore, FRIENDLY_DEFAULTS, friendlyFailureMessage, isAiFailureCode } from "../store/aiStatusStore";

const local: GatewayConfig = { mode: "local", aiEnabled: true, dailyBudgetUsd: undefined, publicReleaseApproved: false };
const owner = (id = "owner-1") => ({ ownerId: id, ip: "127.0.0.1" });
const SECRET = "placeholder-secret-value-not-a-key-1234";

/** An error shaped like the SDK's ApiError: its message is the provider's JSON error body. */
const apiError = (status: number, message: string, statusText = "ERROR") =>
  Object.assign(new Error(JSON.stringify({ error: { code: status, message, status: statusText } })), { name: "ApiError", status });

/** A provider whose (fake) client throws `error` on every call, counting the calls. */
function failingProvider(error: unknown, key: string | undefined = SECRET) {
  let calls = 0;
  const client: GeminiLike = {
    models: {
      generateContent: async () => {
        calls += 1;
        throw error;
      },
    },
  };
  const provider = createGeminiProvider({ getApiKey: () => key, getModel: () => "m", createClient: () => client });
  return { provider, calls: () => calls };
}

async function kindOf(provider: AIProvider): Promise<ProviderError> {
  try {
    await provider.generateJson({ prompt: "p", signal: new AbortController().signal });
  } catch (e) {
    expect(e).toBeInstanceOf(ProviderError);
    return e as ProviderError;
  }
  throw new Error("expected a failure");
}

describe("credential and configuration failures are classified as configuration, not as an outage", () => {
  it.each([
    ["401", apiError(401, "Request had invalid authentication credentials.", "UNAUTHENTICATED")],
    ["403", apiError(403, "Permission denied: consumer has been suspended.", "PERMISSION_DENIED")],
    ["400 API key not valid", apiError(400, "API key not valid. Please pass a valid API key.", "INVALID_ARGUMENT")],
    ["400 API key expired", apiError(400, "API key expired. Please renew the API key.", "INVALID_ARGUMENT")],
    ["400 API key not found", apiError(400, "API key not found. Please pass a valid API key.", "INVALID_ARGUMENT")],
  ])("%s becomes an auth (configuration) failure", async (_name, error) => {
    const e = await kindOf(failingProvider(error).provider);
    expect(e.kind).toBe("auth");
    expect(e.errorClass).toBe("config");
  });

  it.each([
    ["400 about the request body", apiError(400, "Invalid JSON payload received. Unknown name \"x\".", "INVALID_ARGUMENT"), "other"],
    ["400 about the model name", apiError(400, "* GenerateContentRequest.model: unexpected model name format", "INVALID_ARGUMENT"), "other"],
    ["400 that mentions a key field, not the API key", apiError(400, "Invalid value at 'contents[0].parts[0]' (key): missing", "INVALID_ARGUMENT"), "other"],
    ["404 invalid model", apiError(404, "models/x is not found for API version v1beta", "NOT_FOUND"), "not-found"],
    ["429 rate limit", apiError(429, "Resource has been exhausted (e.g. check quota).", "RESOURCE_EXHAUSTED"), "quota"],
    ["429 whose text mentions an invalid API key", apiError(429, "Quota exceeded for API key not valid project", "RESOURCE_EXHAUSTED"), "quota"],
    ["503 overloaded", apiError(503, "The model is overloaded.", "UNAVAILABLE"), "other"],
  ])("%s keeps its classification (%s)", async (_name, error, kind) => {
    expect((await kindOf(failingProvider(error).provider)).kind).toBe(kind);
  });

  it("a 429 stays distinguishable from an invalid key, and an exhausted quota is flagged", async () => {
    const daily = Object.assign(
      new Error(
        JSON.stringify({
          error: {
            code: 429,
            status: "RESOURCE_EXHAUSTED",
            details: [
              {
                "@type": "type.googleapis.com/google.rpc.QuotaFailure",
                violations: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier" }],
              },
            ],
          },
        }),
      ),
      { name: "ApiError", status: 429 },
    );
    const e = await kindOf(failingProvider(daily).provider);
    expect(e.kind).toBe("quota");
    expect(e.quotaExhausted).toBe(true);
    const plain = await kindOf(failingProvider(apiError(429, "slow down", "RESOURCE_EXHAUSTED")).provider);
    expect(plain.quotaExhausted).toBeUndefined();
  });

  it("the error says nothing about the key, the headers or the provider's wording", async () => {
    const e = await kindOf(failingProvider(apiError(401, `Request had invalid authentication credentials for ${SECRET}.`)).provider);
    const everything = `${e.message} ${JSON.stringify(e)} ${String(e.stack)}`;
    expect(everything).not.toContain(SECRET);
    expect(everything).not.toMatch(/authentication credentials|x-goog-api-key/i);
  });
});

describe("the gateway: configuration failures never open the breaker", () => {
  it("rejected credentials: every request gets the 'misconfigured' message; only the first reaches the service", async () => {
    const fake = failingProvider(apiError(401, "Request had invalid authentication credentials."));
    const gw = createAiGateway({ provider: fake.provider, config: local });
    for (let i = 0; i < 5; i++) {
      const outcome = await gw.call(owner(`o${i}`), { prompt: "a" });
      expect(outcome).toEqual({ ok: false, kind: "misconfigured", message: FRIENDLY_MESSAGES.misconfigured });
    }
    // The confirmed failure is held (not the outage breaker): later calls get the same answer locally.
    expect(fake.calls()).toBe(1);
    expect(gw.available()).toEqual({ available: false, try: "later" });
  });

  it("a 403 and a 400 'API key not valid' behave the same way", async () => {
    for (const error of [apiError(403, "Permission denied."), apiError(400, "API key not valid. Please pass a valid API key.")]) {
      const fake = failingProvider(error);
      const gw = createAiGateway({ provider: fake.provider, config: local });
      for (let i = 0; i < 4; i++) {
        expect(await gw.call(owner(`o${i}`), { prompt: "a" })).toEqual({ ok: false, kind: "misconfigured", message: FRIENDLY_MESSAGES.misconfigured });
      }
      expect(fake.calls()).toBe(1);
      expect(gw.available()).toEqual({ available: false, try: "later" });
    }
  });

  it("an invalid model keeps its 'later' answer, is held the same way, and is not counted as an outage", async () => {
    const fake = failingProvider(apiError(404, "models/x is not found"));
    const gw = createAiGateway({ provider: fake.provider, config: local });
    for (let i = 0; i < 4; i++) expect(await gw.call(owner(`o${i}`), { prompt: "a" })).toMatchObject({ ok: false, kind: "unavailable-later" });
    expect(fake.calls()).toBe(1);
    expect(gw.available()).toEqual({ available: false, try: "later" });
  });

  it("a real outage still opens the breaker after three failures (unchanged)", async () => {
    const fake = failingProvider(apiError(503, "overloaded"));
    const gw = createAiGateway({ provider: fake.provider, config: local });
    for (let i = 0; i < 5; i++) await gw.call(owner(`o${i}`), { prompt: "a" });
    expect(fake.calls()).toBe(3);
    expect(gw.available()).toMatchObject({ available: false });
  });

  it("an exhausted quota pauses AI at once, for 'later', so no further request is sent", async () => {
    const error = new ProviderError("quota", "x", undefined, { quotaExhausted: true });
    let calls = 0;
    const provider: AIProvider = { generateJson: async () => "", generateWithUsage: async () => { calls += 1; throw error; } };
    const gw = createAiGateway({ provider, config: local });
    expect(await gw.call(owner("a"), { prompt: "a" })).toMatchObject({ ok: false, kind: "unavailable-later" });
    expect(await gw.call(owner("b"), { prompt: "b" })).toMatchObject({ ok: false, kind: "unavailable-later" });
    expect(calls).toBe(1);
    expect(gw.available()).toEqual({ available: false, try: "later" });
  });

  it("maps 'misconfigured' to HTTP 503 with its own code and the fixed message", () => {
    expect(GATEWAY_STATUS.misconfigured).toBe(503);
    expect(GATEWAY_CODES.misconfigured).toBe("ai-misconfigured");
    expect(mapGatewayError(new GatewayError("misconfigured"))).toEqual({
      status: 503,
      message: FRIENDLY_MESSAGES.misconfigured,
      code: "ai-misconfigured",
    });
    expect(FRIENDLY_MESSAGES.misconfigured).not.toMatch(/\d|gemini|flash|key|quota|limit/i);
  });
});

const chatRequest = (): ChatRequest =>
  ({
    message: "Explain this",
    view: "text",
    history: [],
    document: {
      id: "doc-1",
      title: "Title",
      schemaVersion: 1,
      createdAt: "2024-01-01T00:00:00.000Z",
      updatedAt: "2024-01-01T00:00:00.000Z",
      blocks: [{ id: "b1", type: "paragraph", content: "Hello" }],
      relationships: [],
      views: {},
    },
  }) as ChatRequest;

describe("the chat pipeline answers a credential failure with the safe configuration message", () => {
  it("through the gateway", async () => {
    const gw = createAiGateway({ provider: failingProvider(apiError(401, "bad credentials")).provider, config: local });
    const result = await runAssistant({ request: chatRequest(), provider: gw.asProvider(owner()) });
    expect(result).toEqual({ ok: false, status: 503, message: FRIENDLY_MESSAGES.misconfigured, code: "ai-misconfigured" });
  });

  it("with a provider used directly (no gateway)", async () => {
    const result = await runAssistant({ request: chatRequest(), provider: failingProvider(apiError(403, "denied")).provider });
    expect(result).toEqual({ ok: false, status: 503, message: FRIENDLY_MESSAGES.misconfigured, code: "ai-misconfigured" });
  });

  it("does not run the validation retry after a credential failure", async () => {
    const fake = failingProvider(apiError(401, "bad credentials"));
    await runAssistant({ request: chatRequest(), provider: fake.provider });
    expect(fake.calls()).toBe(1);
  });
});

describe("GET /api/ai/status with and without a key", () => {
  const statusOf = (key: string | undefined) => {
    const provider = createGeminiProvider({ getApiKey: () => key, getModel: () => "m", createClient: () => ({ models: { generateContent: async () => ({ text: "{}" }) } }) });
    const gw = createAiGateway({ provider, config: local });
    const res = { body: undefined as unknown, statusCode: 200, status(c: number) { this.statusCode = c; return this; }, json(b: unknown) { this.body = b; return this; }, set() { return this; } };
    createStatusHandler(() => gw)({} as Request, res as unknown as Response);
    return res;
  };

  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["whitespace only", "   \t "],
  ])("a %s key: unavailable, try later", (_name, key) => {
    expect(statusOf(key).body).toEqual({ available: false, try: "later" });
  });

  it("a configured key keeps the existing answer", () => {
    expect(statusOf(SECRET).body).toEqual({ available: true });
  });

  it("the answer never contains the key", () => {
    for (const key of [SECRET, ` ${SECRET} `, undefined]) expect(JSON.stringify(statusOf(key).body)).not.toContain(SECRET);
  });

  it("checks the key locally: no request is made to find out", async () => {
    let calls = 0;
    const provider = createGeminiProvider({ getApiKey: () => SECRET, getModel: () => "m", createClient: () => ({ models: { generateContent: async () => { calls += 1; return { text: "{}" }; } } }) });
    createAiGateway({ provider, config: local }).available();
    expect(provider.isConfigured?.()).toBe(true);
    expect(calls).toBe(0);
  });

  it("a provider without isConfigured counts as configured (unchanged behaviour)", () => {
    const provider: AIProvider = { generateJson: async () => "{}" };
    expect(createAiGateway({ provider, config: local }).available()).toEqual({ available: true });
  });
});

describe("the deadline reaches the provider", () => {
  const recording = () => {
    const seen: GenerateInput[] = [];
    const provider: AIProvider = {
      generateJson: async () => "{}",
      generateWithUsage: async (input) => {
        seen.push(input);
        return { text: '{"reply":"ok","operations":[]}', usage: { inputTokens: 1, outputTokens: 1, reported: true } };
      },
    };
    return { provider, seen };
  };

  it("the gateway passes the earlier of the caller's deadline and its own call timeout", async () => {
    const { provider, seen } = recording();
    const gw = createAiGateway({ provider, config: local, clock: () => 1_000_000, limits: { callTimeoutMs: 120_000 } });
    await gw.call(owner("a"), { prompt: "a", deadline: 1_030_000 });
    await gw.call(owner("b"), { prompt: "b", deadline: 9_000_000 });
    await gw.call(owner("c"), { prompt: "c" });
    expect(seen.map((s) => s.deadline)).toEqual([1_030_000, 1_120_000, 1_120_000]);
  });

  it("asProvider passes the deadline through", async () => {
    const { provider, seen } = recording();
    const gw = createAiGateway({ provider, config: local, clock: () => 1_000_000 });
    await gw.asProvider(owner()).generateJson({ prompt: "p", signal: new AbortController().signal, deadline: 1_010_000 });
    expect(seen[0].deadline).toBe(1_010_000);
  });

  it("the pipeline gives every provider call its 60 s deadline", async () => {
    const seen: GenerateInput[] = [];
    const provider: AIProvider = { generateJson: async (input) => { seen.push(input); return "not json"; } };
    const before = Date.now();
    await runAssistant({ request: chatRequest(), provider });
    const after = Date.now();
    expect(seen).toHaveLength(2); // the first answer failed validation: one validation retry, same deadline
    for (const s of seen) {
      expect(s.deadline).toBeGreaterThanOrEqual(before + 60_000);
      expect(s.deadline).toBeLessThanOrEqual(after + 60_000);
    }
    expect(seen[0].deadline).toBe(seen[1].deadline);
  });
});

describe("the frontend knows the new code", () => {
  it("has the same fixed wording as the server and treats it as an AI failure code", () => {
    expect(isAiFailureCode("ai-misconfigured")).toBe(true);
    expect(FRIENDLY_DEFAULTS["ai-misconfigured"]).toBe(FRIENDLY_MESSAGES.misconfigured);
    expect(friendlyFailureMessage("ai-misconfigured")).toBe(FRIENDLY_MESSAGES.misconfigured);
  });

  it("marks AI unavailable (try later) after a 'misconfigured' failure, without a network call", () => {
    let checks = 0;
    const store = createAiStatusStore({ getStatus: async () => { checks += 1; return { state: "available" }; }, now: () => 5, minIntervalMs: 60_000 });
    store.getState().noteFailure("ai-misconfigured");
    expect(store.getState()).toMatchObject({ status: "unavailable", tryAgain: "later" });
    expect(checks).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
// Status consistency after a confirmed configuration failure, and recovery
// ---------------------------------------------------------------------------------------------

describe("status after a confirmed configuration failure", () => {
  /** A gateway over a provider whose key and failure can be changed, with a clock the test moves. */
  function setup(initialKey: string | undefined) {
    let key = initialKey;
    let failure: unknown = apiError(401, "Request had invalid authentication credentials.");
    let now = 1_000_000;
    let calls = 0;
    const client: GeminiLike = {
      models: {
        generateContent: async () => {
          calls += 1;
          if (failure) throw failure;
          return { text: "{}" };
        },
      },
    };
    const provider = createGeminiProvider({ getApiKey: () => key, getModel: () => "m", createClient: () => client });
    const gw = createAiGateway({ provider, config: local, clock: () => now });
    const statusBody = () => {
      const res = { body: undefined as unknown, statusCode: 200, status(c: number) { this.statusCode = c; return this; }, json(b: unknown) { this.body = b; return this; }, set() { return this; } };
      createStatusHandler(() => gw)({} as Request, res as unknown as Response);
      return res.body;
    };
    return {
      gw,
      statusBody,
      calls: () => calls,
      setKey: (k: string | undefined) => { key = k; },
      setFailure: (f: unknown) => { failure = f; },
      advance: (ms: number) => { now += ms; },
    };
  }
  const HOLD_MS = 15 * 60_000; // breakerMaxBackoffMs

  it("missing and whitespace-only keys are unavailable; a configured key is available before any failure", () => {
    expect(setup(undefined).statusBody()).toEqual({ available: false, try: "later" });
    expect(setup("  \t ").statusBody()).toEqual({ available: false, try: "later" });
    expect(setup(SECRET).statusBody()).toEqual({ available: true });
  });

  it("a recently rejected key: unavailable, although the key is present, and no status check sends anything", async () => {
    const s = setup(SECRET);
    expect(await s.gw.call(owner(), { prompt: "a" })).toMatchObject({ kind: "misconfigured" });
    for (let i = 0; i < 5; i++) expect(s.statusBody()).toEqual({ available: false, try: "later" });
    expect(s.calls()).toBe(1);
  });

  it("keeps the same error response and message for every call while held", async () => {
    const s = setup(SECRET);
    const first = await s.gw.call(owner("a"), { prompt: "a" });
    const later = await s.gw.call(owner("b"), { prompt: "b" });
    expect(later).toEqual(first);
    expect(later).toEqual({ ok: false, kind: "misconfigured", message: FRIENDLY_MESSAGES.misconfigured });
  });

  it("recovers at once when the key is replaced: available, and the next call reaches the service", async () => {
    const s = setup(SECRET);
    await s.gw.call(owner(), { prompt: "a" });
    s.setKey("another-placeholder-value-5678");
    s.setFailure(undefined);
    expect(s.statusBody()).toEqual({ available: true });
    expect(await s.gw.call(owner(), { prompt: "b" })).toMatchObject({ ok: true });
    expect(s.calls()).toBe(2);
  });

  it("recovers when the hold expires: one real request tests the key again", async () => {
    const s = setup(SECRET);
    await s.gw.call(owner(), { prompt: "a" });
    s.advance(HOLD_MS - 1);
    expect(s.statusBody()).toEqual({ available: false, try: "later" });
    s.advance(1);
    expect(s.statusBody()).toEqual({ available: true });
    // Still rejected: the hold comes back after exactly one more request.
    expect(await s.gw.call(owner(), { prompt: "b" })).toMatchObject({ kind: "misconfigured" });
    expect(s.statusBody()).toEqual({ available: false, try: "later" });
    expect(s.calls()).toBe(2);
    // Fixed in the meantime (for example on the provider's side): the next tested request succeeds.
    s.advance(HOLD_MS);
    s.setFailure(undefined);
    expect(await s.gw.call(owner(), { prompt: "c" })).toMatchObject({ ok: true });
    expect(s.statusBody()).toEqual({ available: true });
  });

  it("removing the key after a rejection reports the missing key (still unavailable)", async () => {
    const s = setup(SECRET);
    await s.gw.call(owner(), { prompt: "a" });
    s.setKey(undefined);
    expect(s.statusBody()).toEqual({ available: false, try: "later" });
  });

  it("transient failures never create a configuration hold (the breaker handles them, unchanged)", async () => {
    const s = setup(SECRET);
    s.setFailure(apiError(503, "overloaded"));
    expect(await s.gw.call(owner(), { prompt: "a" })).toMatchObject({ kind: "unavailable-soon" });
    s.setFailure(undefined);
    expect(s.statusBody()).toEqual({ available: true });
    expect(await s.gw.call(owner(), { prompt: "b" })).toMatchObject({ ok: true });
  });

  it("the status answer never contains the key or its fingerprint", async () => {
    const s = setup(SECRET);
    await s.gw.call(owner(), { prompt: "a" });
    const body = JSON.stringify(s.statusBody());
    expect(body).not.toContain(SECRET);
    expect(body).not.toMatch(/[0-9a-f]{16}/);
  });
});

// ---------------------------------------------------------------------------------------------
// Retries share the gateway's upstream request rate
// ---------------------------------------------------------------------------------------------

describe("retries ask the gateway for upstream capacity", () => {
  /** A fake provider that, inside its one call, asks for `asks` retries and records the answers. */
  function asking(asks: number, gate?: Promise<void>) {
    const answers: boolean[] = [];
    const provider: AIProvider = {
      generateJson: async () => "{}",
      generateWithUsage: async (input) => {
        await gate;
        for (let i = 0; i < asks; i++) answers.push(input.permitRetry?.() ?? true);
        return { text: "{}", usage: { inputTokens: 1, outputTokens: 1, reported: true } };
      },
    };
    return { provider, answers };
  }

  it("each permitted retry uses one slot of globalRequestsPerMinute; past the limit retries are refused", async () => {
    const { provider, answers } = asking(3);
    const gw = createAiGateway({ provider, config: local, clock: () => 1_000, limits: { globalRequestsPerMinute: 3 } });
    expect((await gw.call(owner(), { prompt: "a" })).ok).toBe(true);
    // The call itself used 1 of 3 slots; two retries fit, the third does not.
    expect(answers).toEqual([true, true, false]);
  });

  it("permitted retries count against new calls in the same minute (no extra upstream traffic)", async () => {
    let now = 1_000;
    const { provider } = asking(2);
    const gw = createAiGateway({ provider, config: local, clock: () => now, limits: { globalRequestsPerMinute: 3, queueTimeoutMs: 50 } });
    await gw.call(owner("a"), { prompt: "a" }); // 1 call + 2 retries = 3 upstream requests
    expect(await gw.call(owner("b"), { prompt: "b" })).toMatchObject({ ok: false, kind: "unavailable-soon" }); // queued, then timed out
    now += 60_000; // the window moves on
    expect((await gw.call(owner("c"), { prompt: "c" })).ok).toBe(true);
  });

  it("a retry is refused while the breaker is open", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = asking(1, gate);
    let failing = 0;
    const provider: AIProvider = {
      generateJson: async () => "{}",
      generateWithUsage: async (input) => {
        if (input.prompt === "fails") {
          failing += 1;
          throw new ProviderError("other", "x");
        }
        return slow.provider.generateWithUsage!(input);
      },
    };
    const gw = createAiGateway({ provider, config: local, limits: { breakerThreshold: 1 } });
    const pending = gw.call(owner("slow"), { prompt: "slow" });
    await gw.call(owner("fast"), { prompt: "fails" }); // opens the breaker
    release();
    await pending;
    expect(failing).toBe(1);
    expect(slow.answers).toEqual([false]);
  });

  it("local defaults leave retries unaffected", async () => {
    const { provider, answers } = asking(2);
    const gw = createAiGateway({ provider, config: local });
    await gw.call(owner(), { prompt: "a" });
    expect(answers).toEqual([true, true]);
  });
});
