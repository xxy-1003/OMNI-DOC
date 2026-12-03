/**
 * Gemini retries: the SDK's HTTP-status retries, the per-call retry guard, and the transport retry.
 *
 * Two layers, both deterministic and offline:
 *   1. The real @google/genai client against a local mock HTTP server (counts every request it receives).
 *   2. The guard alone with a fake fetch, for failure shapes a local server cannot produce on demand.
 * Nothing here reaches Google, and the "key" is a made-up placeholder the mock never checks.
 *
 * The production policy is used as it is, except that the SDK's own delays are shortened with `FAST` so
 * the tests are quick. Attempt counts, status lists, the transport budget and the guard's limits are real.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  SDK_RETRY_OPTIONS,
  createGeminiProvider,
  createGeminiSdkClient,
  sdkClientFactoryFor,
  sdkHttpOptions,
  ProviderError,
  type SdkRetryOptions,
} from "../../server/src/services/aiProvider";
import {
  MAX_HONORED_RETRY_AFTER_MS,
  MIN_ATTEMPT_BUDGET_MS,
  SDK_RETRYABLE_STATUSES,
  TRANSPORT_ATTEMPTS,
  analyzeQuota,
  createRetryGuard,
  maxRequestsPerCall,
  maxSdkBackoffMs,
  transientTransportCode,
} from "../../server/src/services/geminiRetryGuard";
import { createAiGateway } from "../../server/src/gateway/aiGateway";
import type { GatewayConfig } from "../../server/src/config";
import type { ChatRequest } from "@shared/assistant";
import { isIncomplete, type AIProvider } from "../../server/src/services/aiProvider";
import { runAssistant } from "../../server/src/services/assistantPipeline";
import { editDocument, generateDocumentFromPrompt } from "../../server/src/services/ai";
import { createChatHandler } from "../../server/src/routes/chat";
import type { Request as ExpressRequest, Response as ExpressResponse } from "express";

const KEY = "placeholder-credential-for-tests";
/** Real policy, short SDK waits (seconds). */
const FAST: Partial<SdkRetryOptions> = { initialDelay: 0.01, maxDelay: 0.05 };

// ---------------------------------------------------------------------------------------------
// Mock Gemini server
// ---------------------------------------------------------------------------------------------

/**
 * One answer. A number is a plain error with that status; "reset" drops the connection after the request;
 * "continue" is a 200 whose candidate ends with finish reason CONTINUATION and a continuation token.
 */
type Step =
  | number
  | "reset"
  | "continue"
  /** A CONTINUATION hop whose partial text happens to be a complete, valid pipeline answer. */
  | "continue-valid"
  /** A 200 whose candidate ends with the given finish reason (MAX_TOKENS, STOP ...), with usage. */
  | { finish: string; text: string }
  | { status: number; headers?: Record<string, string>; body?: unknown; text?: string };

/** A complete answer the chat pipeline accepts (same as aiProvider.test.ts). */
const VALID_ANSWER = JSON.stringify({ intent: "explain", reply: "ok", operations: [] });
let plan: Step[] = [];
let hits = 0;
let server: http.Server;
let baseUrl = "";

const ERROR_BODY: Record<number, { code: number; message: string; status: string }> = {
  400: { code: 400, message: "Invalid JSON payload received. Unknown name.", status: "INVALID_ARGUMENT" },
  401: { code: 401, message: "Request had invalid authentication credentials.", status: "UNAUTHENTICATED" },
  403: { code: 403, message: "Permission denied.", status: "PERMISSION_DENIED" },
  404: { code: 404, message: "models/x is not found for API version v1beta", status: "NOT_FOUND" },
  408: { code: 408, message: "Request timeout.", status: "DEADLINE_EXCEEDED" },
  429: { code: 429, message: "Resource has been exhausted (e.g. check quota).", status: "RESOURCE_EXHAUSTED" },
  500: { code: 500, message: "Internal error.", status: "INTERNAL" },
  502: { code: 502, message: "Bad gateway.", status: "INTERNAL" },
  503: { code: 503, message: "The model is overloaded. Please try again later.", status: "UNAVAILABLE" },
  504: { code: 504, message: "Gateway timeout.", status: "DEADLINE_EXCEEDED" },
};

const okBody = (text: string) => ({
  candidates: [{ content: { parts: [{ text }] } }],
  usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
});

/** A 429 in Google's error format, with a QuotaFailure and optionally a RetryInfo. */
function quota429(quotaId: string, retryDelay?: string, quotaValue = "250") {
  return {
    status: 429,
    body: {
      error: {
        code: 429,
        message: "You exceeded your current quota, please check your plan and billing details.",
        status: "RESOURCE_EXHAUSTED",
        details: [
          {
            "@type": "type.googleapis.com/google.rpc.QuotaFailure",
            violations: [{ quotaMetric: "generativelanguage.googleapis.com/generate_content_requests", quotaId, quotaValue }],
          },
          ...(retryDelay ? [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay }] : []),
        ],
      },
    },
  } satisfies Step;
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      hits += 1;
      const step = plan[Math.min(hits - 1, plan.length - 1)] ?? 200;
      if (step === "reset") {
        req.socket.destroy(); // undici: TypeError("fetch failed") caused by UND_ERR_SOCKET
        return;
      }
      const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
        res.writeHead(status, { "content-type": "application/json", ...headers });
        res.end(JSON.stringify(body));
      };
      if (step === "continue" || step === "continue-valid") {
        return send(200, {
          candidates: [
            {
              content: { parts: [{ text: step === "continue" ? '{"part":' : VALID_ANSWER }] },
              finishReason: "CONTINUATION",
              continuationToken: `token-${hits}`,
            },
          ],
          usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 50, totalTokenCount: 150 },
        });
      }
      if (typeof step === "object" && "finish" in step) {
        return send(200, {
          candidates: [{ content: { parts: [{ text: step.text }] }, finishReason: step.finish }],
          usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 60, totalTokenCount: 180 },
        });
      }
      if (typeof step === "number") return step === 200 ? send(200, okBody('{"ok":true}')) : send(step, { error: ERROR_BODY[step] });
      if (step.status === 200) return send(200, okBody(step.text ?? '{"ok":true}'), step.headers);
      return send(step.status, step.body ?? { error: ERROR_BODY[step.status] }, step.headers);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  plan = [];
  hits = 0;
});

/** The production provider (retries on by default) with the real SDK client pointed at the mock. */
function providerWith(options: { retry?: Partial<SdkRetryOptions>; retries?: boolean } = {}) {
  const retries = options.retries !== false;
  return createGeminiProvider({
    getApiKey: () => KEY,
    getModel: () => "test-model",
    retries,
    createClient: () => createGeminiSdkClient(KEY, { baseUrl, ...(retries ? { retry: { ...FAST, ...options.retry } } : { noRetry: true }) }),
  });
}

const run = (
  provider: ReturnType<typeof providerWith>,
  signal: AbortSignal = new AbortController().signal,
  deadline?: number,
) => provider.generateWithUsage!({ prompt: "p", signal, ...(deadline !== undefined ? { deadline } : {}) });

async function failure(p: Promise<unknown>): Promise<ProviderError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(ProviderError);
    return e as ProviderError;
  }
  throw new Error("expected the call to fail");
}

const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------------------------
// Policy
// ---------------------------------------------------------------------------------------------

describe("the retry policy", () => {
  it("SDK: 3 attempts, 1 s start, doubling, capped at 8 s, randomised, for 408/429/500/502/503/504 only", () => {
    expect(SDK_RETRY_OPTIONS).toEqual({
      attempts: 3,
      initialDelay: 1,
      maxDelay: 8,
      expBase: 2,
      jitter: 1,
      httpStatusCodes: [408, 429, 500, 502, 503, 504],
    });
    expect([...SDK_RETRYABLE_STATUSES]).toEqual(SDK_RETRY_OPTIONS.httpStatusCodes);
  });

  it("transport: 2 attempts per call; Retry-After honoured up to 8 s; 10 s minimum budget for a new attempt", () => {
    expect(TRANSPORT_ATTEMPTS).toBe(2);
    expect(MAX_HONORED_RETRY_AFTER_MS).toBe(8_000);
    expect(MIN_ATTEMPT_BUDGET_MS).toBe(10_000);
  });

  it("models the SDK's longest wait: 2 s before the first retry, 4 s before the second, never over 8 s", () => {
    expect(maxSdkBackoffMs(1, SDK_RETRY_OPTIONS)).toBe(2_000);
    expect(maxSdkBackoffMs(2, SDK_RETRY_OPTIONS)).toBe(4_000);
    expect(maxSdkBackoffMs(5, SDK_RETRY_OPTIONS)).toBe(8_000);
    expect(maxSdkBackoffMs(1, { ...SDK_RETRY_OPTIONS, jitter: 0 })).toBe(1_000);
  });

  it("reaches the SDK client: the default carries the policy, noRetry means one attempt, overrides merge", () => {
    expect(sdkHttpOptions().retryOptions).toEqual(SDK_RETRY_OPTIONS);
    expect(sdkHttpOptions({ noRetry: true }).retryOptions).toEqual({ attempts: 1 });
    expect(sdkHttpOptions({ retry: { attempts: 2 }, baseUrl: "http://x" })).toEqual({
      baseUrl: "http://x",
      retryOptions: { ...SDK_RETRY_OPTIONS, attempts: 2 },
    });
    sdkHttpOptions().retryOptions.httpStatusCodes!.push(418); // the shared constant is never handed out
    expect(SDK_RETRY_OPTIONS.httpStatusCodes).toEqual([408, 429, 500, 502, 503, 504]);
  });
});

// ---------------------------------------------------------------------------------------------
// HTTP-status retries (the SDK)
// ---------------------------------------------------------------------------------------------

describe("transient HTTP failures are retried by the SDK", () => {
  it("503 then 200 succeeds on the second request", async () => {
    plan = [503, 200];
    expect((await run(providerWith())).text).toBe('{"ok":true}');
    expect(hits).toBe(2);
  });

  it("429 then 200 succeeds on the second request", async () => {
    plan = [429, 200];
    expect((await run(providerWith())).text).toBe('{"ok":true}');
    expect(hits).toBe(2);
  });

  it.each([408, 500, 502, 504])("%i then 200 succeeds on the second request", async (status) => {
    plan = [status, 200];
    expect((await run(providerWith())).text).toBe('{"ok":true}');
    expect(hits).toBe(2);
  });

  it("a persistent 503 stops after exactly three requests", async () => {
    plan = [503];
    expect((await failure(run(providerWith()))).kind).toBe("other");
    expect(hits).toBe(3);
  });

  it("a persistent 429 without quota details stops after exactly three requests, as a quota error", async () => {
    plan = [429];
    expect((await failure(run(providerWith()))).kind).toBe("quota");
    expect(hits).toBe(3);
  });
});

describe("final failures are sent once", () => {
  it.each([
    [400, "other"],
    [401, "auth"],
    [403, "auth"],
    [404, "not-found"],
  ] as const)("%i is sent once and classified %s", async (status, kind) => {
    plan = [status, 200]; // a retry would have succeeded: it must not happen
    expect((await failure(run(providerWith()))).kind).toBe(kind);
    expect(hits).toBe(1);
  });

  it("a 400 saying the API key is invalid is sent once and is an authentication failure", async () => {
    plan = [{ status: 400, body: { error: { code: 400, message: "API key not valid. Please pass a valid API key.", status: "INVALID_ARGUMENT" } } }, 200];
    expect((await failure(run(providerWith()))).kind).toBe("auth");
    expect(hits).toBe(1);
  });

  it("a 200 whose text is not JSON is returned as it is (the pipeline owns that retry)", async () => {
    plan = [{ status: 200, text: "this is { not json" }];
    expect((await run(providerWith())).text).toBe("this is { not json");
    expect(hits).toBe(1);
  });

  it("an error never carries the key or the provider's wording", async () => {
    plan = [401];
    const error = await failure(run(providerWith()));
    const everything = `${error.message} ${JSON.stringify(error)} ${String(error.stack)}`;
    expect(everything).not.toContain(KEY);
    expect(everything).not.toContain("invalid authentication credentials");
  });
});

// ---------------------------------------------------------------------------------------------
// 429: temporary rate limit versus used-up quota, and Retry-After
// ---------------------------------------------------------------------------------------------

describe("quota and Retry-After", () => {
  it("a used-up daily quota is not retried, and is reported as exhausted", async () => {
    plan = [quota429("GenerateRequestsPerDayPerProjectPerModel-FreeTier", "23s"), 200];
    const error = await failure(run(providerWith()));
    expect(error.kind).toBe("quota");
    expect(error.quotaExhausted).toBe(true);
    expect(hits).toBe(1);
  });

  it("a quota of zero is not retried", async () => {
    plan = [quota429("GenerateRequestsPerMinutePerProjectPerModel", undefined, "0"), 200];
    expect((await failure(run(providerWith()))).quotaExhausted).toBe(true);
    expect(hits).toBe(1);
  });

  it("a per-minute rate limit with a short RetryInfo is waited for, then retried", async () => {
    plan = [quota429("GenerateRequestsPerMinutePerProjectPerModel", "0.3s"), 200];
    const started = Date.now();
    expect((await run(providerWith())).text).toBe('{"ok":true}');
    expect(Date.now() - started).toBeGreaterThanOrEqual(290);
    expect(hits).toBe(2);
  });

  it("a short Retry-After header is waited for, then retried", async () => {
    plan = [{ status: 503, headers: { "retry-after": "0.3" } }, 200];
    const started = Date.now();
    expect((await run(providerWith())).text).toBe('{"ok":true}');
    expect(Date.now() - started).toBeGreaterThanOrEqual(290);
    expect(hits).toBe(2);
  });

  it("a Retry-After longer than 8 s ends the retries and the hint reaches the error (for the breaker)", async () => {
    plan = [{ status: 429, headers: { "retry-after": "30" } }, 200];
    const error = await failure(run(providerWith()));
    expect(error.kind).toBe("quota");
    expect(error.quotaExhausted).toBeUndefined();
    expect(error.retryAfterMs).toBe(30_000);
    expect(hits).toBe(1);
  });

  it("a long RetryInfo in the body ends the retries too", async () => {
    plan = [quota429("GenerateRequestsPerMinutePerProjectPerModel", "45s"), 200];
    const error = await failure(run(providerWith()));
    expect(error.retryAfterMs).toBe(45_000);
    expect(hits).toBe(1);
  });

  it("reads Google's quota details; anything unknown counts as temporary", () => {
    expect(analyzeQuota(quota429("GenerateRequestsPerDayPerProjectPerModel-FreeTier").body)).toEqual({ exhausted: true });
    expect(analyzeQuota(quota429("GenerateRequestsPerMinutePerProjectPerModel", "12s").body)).toEqual({ exhausted: false, retryDelayMs: 12_000 });
    expect(analyzeQuota(JSON.stringify(quota429("X-daily-limit").body)).exhausted).toBe(true);
    for (const unknown of ["not json", "{}", { error: {} }, { error: { details: "x" } }, null]) {
      expect(analyzeQuota(unknown)).toEqual({ exhausted: false });
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Transport retries (the guard)
// ---------------------------------------------------------------------------------------------

describe("transient connection failures are retried once per call", () => {
  it("a dropped connection then success: two requests", async () => {
    plan = ["reset", 200];
    expect((await run(providerWith())).text).toBe('{"ok":true}');
    expect(hits).toBe(2);
  });

  it("a persistent dropped connection stops after exactly two requests (the SDK adds none)", async () => {
    plan = ["reset"];
    expect((await failure(run(providerWith()))).kind).toBe("other");
    expect(hits).toBe(TRANSPORT_ATTEMPTS);
  });
});

describe("SDK and transport retries add up; they never multiply", () => {
  it.each<[string, Step[], number]>([
    ["a drop then a persistent 503: 4 requests (1 transport retry + 3 SDK attempts)", ["reset", 503], 4],
    ["a persistent 503 with a drop in the middle: 4 requests", [503, "reset", 503], 4],
    ["503, then drops: the transport budget runs out and the SDK stops: 3 requests", [503, "reset", "reset", 200], 3],
    ["drops then 503s, alternating: 3 requests", ["reset", 503, "reset", 503], 3],
  ])("%s", async (_name, steps, expected) => {
    plan = steps;
    await failure(run(providerWith()));
    expect(hits).toBe(expected);
    expect(hits).toBeLessThanOrEqual(SDK_RETRY_OPTIONS.attempts + TRANSPORT_ATTEMPTS - 1);
  });
});

// ---------------------------------------------------------------------------------------------
// The four-request ceiling, counted at the mock server
// ---------------------------------------------------------------------------------------------

describe("the ceiling: never more than 4 requests reach the server for one call", () => {
  it("the ceiling is the SDK's 3 attempts plus the 1 transport retry", () => {
    expect(maxRequestsPerCall(SDK_RETRY_OPTIONS.attempts)).toBe(4);
  });

  it.each<[string, Step[], number, "ok" | "fail"]>([
    ["503 → reset → 429 → 503: 4 requests, fails", [503, "reset", 429, 503], 4, "fail"],
    ["reset → 503 → 503 → 503: 4 requests, fails", ["reset", 503, 503, 503], 4, "fail"],
    ["429 → reset → 503 → success: 4 requests, succeeds (the budget permits it)", [429, "reset", 503, 200], 4, "ok"],
    ["503 → 503 → reset → success: 4 requests, succeeds", [503, 503, "reset", 200], 4, "ok"],
    ["reset → 503 → reset: 3 requests, fails (no transport budget left)", ["reset", 503, "reset", 200], 3, "fail"],
    ["persistent transport failure: 2 requests", ["reset"], 2, "fail"],
    ["persistent HTTP failure (503): 3 requests", [503], 3, "fail"],
    ["persistent 429: 3 requests", [429], 3, "fail"],
  ])("%s", async (_name, steps, expected, outcome) => {
    plan = steps;
    if (outcome === "ok") expect((await run(providerWith())).text).toBe('{"ok":true}');
    else await failure(run(providerWith()));
    expect(hits).toBe(expected);
  });

  /**
   * Independent model of the rules: up to 3 SDK attempts; a dropped connection is re-sent once per call;
   * a second drop ends the call (the SDK never retries it); any HTTP failure in the list is retried by the SDK.
   */
  function expectedRequests(steps: Step[]): number {
    const at = (n: number) => steps[Math.min(n, steps.length - 1)];
    let requests = 0;
    let transportUsed = 0;
    for (let attempt = 1; attempt <= 3; attempt++) {
      let step = at(requests++);
      if (step === "reset" && transportUsed < 1) {
        transportUsed += 1;
        step = at(requests++);
      }
      if (step === "reset" || step === 200) return requests;
    }
    return requests;
  }

  const kinds: Step[] = [503, 429, "reset"];
  const every: Step[][] = kinds.flatMap((a) => kinds.flatMap((b) => kinds.map((c) => [a, b, c])));
  it.each(every.map((steps) => [steps.join(" → "), steps] as const))("every mix of failures, %s: at most 4, as the rules say", async (_name, steps) => {
    plan = [...steps];
    await failure(run(providerWith()));
    expect(hits).toBe(expectedRequests([...steps]));
    expect(hits).toBeLessThanOrEqual(4);
  });

  it("a client configured with more attempts cannot exceed the ceiling (the guard refuses the extras)", async () => {
    plan = [503];
    await failure(run(providerWith({ retry: { attempts: 6 } })));
    expect(hits).toBe(3);
    hits = 0;
    plan = ["reset", 503];
    await failure(run(providerWith({ retry: { attempts: 6 } })));
    expect(hits).toBe(4);
  });
});

describe("automatic continuation is off: one call is one request plus its bounded retries", () => {
  it("the SDK on its own would keep sending while the answer says CONTINUATION (the gap this closes)", async () => {
    plan = ["continue", "continue", 200];
    const bare = await createGeminiSdkClient(KEY, { baseUrl, retry: FAST });
    await bare.models.generateContent({ model: "m", contents: "p", config: { responseMimeType: "application/json" } });
    expect(hits).toBe(3);
  });

  it("the provider sends one request and passes no partial text on, but keeps the reported usage", async () => {
    plan = ["continue"];
    const result = await run(providerWith());
    expect(result.text).toBe("");
    expect(result.usage).toMatchObject({ inputTokens: 100, outputTokens: 50, reported: true });
    expect(hits).toBe(1);
  });

  it("with retries off too", async () => {
    plan = ["continue"];
    await run(providerWith({ retries: false }));
    expect(hits).toBe(1);
  });

  it("continuation does not reopen the retry budget: 503 → CONTINUATION ends after 2 requests", async () => {
    plan = [503, "continue"];
    await run(providerWith());
    expect(hits).toBe(2);
  });
});

describe("the gateway's shared request rate limits retries too (counted at the server)", () => {
  const local: GatewayConfig = { mode: "local", aiEnabled: true, dailyBudgetUsd: undefined, publicReleaseApproved: false };
  const owner = { ownerId: "o", ip: "127.0.0.1" };

  it.each([
    ["globalRequestsPerMinute 1: a persistent 503 reaches the server once (no retry fits)", 1, 1],
    ["globalRequestsPerMinute 2: twice (one retry fits)", 2, 2],
    ["globalRequestsPerMinute 3: three times (both retries fit)", 3, 3],
    ["globalRequestsPerMinute 60 (hosted default): three times (the SDK limit)", 60, 3],
  ])("%s", async (_name, rpm, expected) => {
    plan = [503];
    const gw = createAiGateway({ provider: providerWith(), config: local, limits: { globalRequestsPerMinute: rpm } });
    expect((await gw.call(owner, { prompt: "p" })).ok).toBe(false);
    expect(hits).toBe(expected);
  });

  it("a transport retry is refused the same way when the minute's requests are used up", async () => {
    plan = ["reset", 200];
    const gw = createAiGateway({ provider: providerWith(), config: local, limits: { globalRequestsPerMinute: 1 } });
    expect((await gw.call(owner, { prompt: "p" })).ok).toBe(false);
    expect(hits).toBe(1);
  });

  it("with retries off, the gateway changes nothing: one request", async () => {
    plan = [503, 200];
    const gw = createAiGateway({ provider: providerWith({ retries: false }), config: local });
    expect((await gw.call(owner, { prompt: "p" })).ok).toBe(false);
    expect(hits).toBe(1);
  });
});

/** A fetch that fails the way Node's does: TypeError("fetch failed") with a cause. */
const fetchFailed = (cause: unknown) => Object.assign(new TypeError("fetch failed"), { cause });
const withCode = (code: string) => Object.assign(new Error(code), { code });

function fakeFetch(...outcomes: Array<Error | number>) {
  let i = 0;
  const calls: number[] = [];
  const impl = (async () => {
    const outcome = outcomes[Math.min(i++, outcomes.length - 1)];
    calls.push(i);
    if (outcome instanceof Error) throw outcome;
    return new Response(JSON.stringify(okBody("{}")), { status: outcome, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

function guardWith(impl: typeof fetch, extra: { signal?: AbortSignal; deadline?: number } = {}) {
  return createRetryGuard({ signal: extra.signal ?? new AbortController().signal, sdkPolicy: SDK_RETRY_OPTIONS, fetch: impl, random: () => 0, ...(extra.deadline !== undefined ? { deadline: extra.deadline } : {}) });
}

describe("which connection failures count as transient", () => {
  it.each(["ECONNRESET", "ETIMEDOUT", "UND_ERR_SOCKET"])("%s is retried once, then succeeds", async (code) => {
    const fake = fakeFetch(fetchFailed(withCode(code)), 200);
    const guard = guardWith(fake.impl);
    expect((await guard.fetch("http://x", {})).status).toBe(200);
    expect(fake.calls).toHaveLength(2);
    expect(guard.stats.transportRetries).toBe(1);
  });

  it("a code nested deeper in the cause chain counts", () => {
    expect(transientTransportCode(fetchFailed(Object.assign(new Error("wrap"), { cause: withCode("ECONNRESET") })))).toBe("ECONNRESET");
  });

  it.each([
    ["ECONNREFUSED (nothing listens)", fetchFailed(withCode("ECONNREFUSED"))],
    ["ECONNREFUSED behind a transient-looking wrapper", fetchFailed(Object.assign(withCode("ECONNREFUSED"), { cause: withCode("ECONNRESET") }))],
    ["a DNS failure", fetchFailed(withCode("ENOTFOUND"))],
    ["fetch failed with no code (blocked port)", fetchFailed(new Error("bad port"))],
    ["fetch failed with no cause", new TypeError("fetch failed")],
    ["an arbitrary TypeError (a bad URL)", Object.assign(new TypeError("Failed to parse URL from x"), { cause: withCode("ERR_INVALID_URL") })],
    ["a programming error that only mentions a transient code", Object.assign(new TypeError("x is not a function"), { cause: withCode("ECONNRESET") })],
    ["a non-TypeError with a transient code", withCode("ECONNRESET")],
    ["several addresses, one refused", fetchFailed(Object.assign(new AggregateError([withCode("ECONNRESET"), withCode("ECONNREFUSED")]), {}))],
  ])("%s is never retried", async (_name, error) => {
    expect(transientTransportCode(error)).toBeUndefined();
    const fake = fakeFetch(error, 200);
    await expect(guardWith(fake.impl).fetch("http://x", {})).rejects.toBe(error);
    expect(fake.calls).toHaveLength(1);
  });

  it("several addresses that all reset count as transient", () => {
    expect(transientTransportCode(fetchFailed(new AggregateError([withCode("ECONNRESET"), withCode("ETIMEDOUT")])))).toBe("ECONNRESET");
  });

  it("the transport budget is per call, not per SDK attempt", async () => {
    const fake = fakeFetch(fetchFailed(withCode("ECONNRESET")), 503, fetchFailed(withCode("ECONNRESET")));
    const guard = guardWith(fake.impl);
    expect((await guard.fetch("http://x", {})).status).toBe(503); // first SDK attempt: drop, retry, 503
    await expect(guard.fetch("http://x", {})).rejects.toThrow("fetch failed"); // second SDK attempt: no budget left
    expect(fake.calls).toHaveLength(3);
  });
});

// ---------------------------------------------------------------------------------------------
// Deadline and cancellation
// ---------------------------------------------------------------------------------------------

describe("the deadline", () => {
  it("prevents a further SDK attempt when too little time would be left", async () => {
    plan = [503, 200];
    // 11 s left: after the SDK's longest first wait (2 s) only 9 s would remain, below the 10 s minimum.
    const error = await failure(run(providerWith(), new AbortController().signal, Date.now() + 11_000));
    expect(error.kind).toBe("other");
    expect(hits).toBe(1);
  });

  it("allows the retries when there is time", async () => {
    plan = [503, 503, 200];
    expect((await run(providerWith(), new AbortController().signal, Date.now() + 60_000)).text).toBe('{"ok":true}');
    expect(hits).toBe(3);
  });

  it("counts a Retry-After wait against the deadline", async () => {
    plan = [{ status: 503, headers: { "retry-after": "5" } }, 200];
    await failure(run(providerWith(), new AbortController().signal, Date.now() + 15_000)); // 15 - 5 - 2 < 10
    expect(hits).toBe(1);
  });

  it("prevents the transport retry when too little time would be left", async () => {
    plan = ["reset", 200];
    await failure(run(providerWith(), new AbortController().signal, Date.now() + MIN_ATTEMPT_BUDGET_MS + 100));
    expect(hits).toBe(1);
  });
});

describe("cancellation", () => {
  it("an abort during the SDK's wait between attempts ends the call at once and sends nothing more", async () => {
    plan = [503];
    const controller = new AbortController();
    const started = Date.now();
    const pending = failure(run(providerWith({ retry: { initialDelay: 0.6, maxDelay: 1 } }), controller.signal));
    setTimeout(() => controller.abort(), 150);
    expect((await pending).kind).toBe("timeout");
    expect(Date.now() - started).toBeLessThan(450);
    await settle(1500); // the SDK's own timer runs out: it must not send for a cancelled call
    expect(hits).toBe(1);
  });

  it("an abort during a Retry-After wait ends the call at once and sends nothing more", async () => {
    plan = [{ status: 503, headers: { "retry-after": "5" } }];
    const controller = new AbortController();
    const started = Date.now();
    const pending = failure(run(providerWith(), controller.signal));
    setTimeout(() => controller.abort(), 150);
    expect((await pending).kind).toBe("timeout");
    expect(Date.now() - started).toBeLessThan(450);
    await settle(300);
    expect(hits).toBe(1);
  });

  it("an abort during the transport retry wait ends the call at once and sends nothing more", async () => {
    const controller = new AbortController();
    const fake = fakeFetch(fetchFailed(withCode("ECONNRESET")), 200);
    const guard = createRetryGuard({ signal: controller.signal, sdkPolicy: SDK_RETRY_OPTIONS, fetch: fake.impl, random: () => 1 });
    const pending = guard.fetch("http://x", {});
    setTimeout(() => controller.abort(), 50); // the transport wait is 500 ms here
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await settle(600);
    expect(fake.calls).toHaveLength(1);
  });

  it("a call cancelled before it starts sends nothing", async () => {
    plan = [200];
    const controller = new AbortController();
    controller.abort();
    expect((await failure(run(providerWith(), controller.signal))).kind).toBe("timeout");
    expect(hits).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
// Retries off
// ---------------------------------------------------------------------------------------------

describe("retries off (GEMINI_SDK_RETRY=off, live harnesses): exactly one request per call", () => {
  const offProvider = () => {
    const factory = sdkClientFactoryFor({ GEMINI_SDK_RETRY: "off" }, (key, options) => createGeminiSdkClient(key, { ...options, baseUrl }));
    expect(factory).toBeDefined();
    return createGeminiProvider({ getApiKey: () => KEY, getModel: () => "test-model", retries: false, createClient: factory! });
  };

  it.each<[string, Step[]]>([
    ["503 then 200", [503, 200]],
    ["429 then 200", [429, 200]],
    ["a dropped connection then 200", ["reset", 200]],
  ])("%s: one request, then the failure", async (_name, steps) => {
    plan = steps;
    await failure(run(offProvider()));
    expect(hits).toBe(1);
  });

  it("does not wait for a Retry-After it will not use", async () => {
    plan = [{ status: 503, headers: { "retry-after": "5" } }, 200];
    const started = Date.now();
    await failure(run(offProvider()));
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(hits).toBe(1);
  });

  it("the default provider of the switch is a one-request provider too (no guard is installed)", async () => {
    plan = ["reset", 200];
    await failure(run(providerWith({ retries: false })));
    expect(hits).toBe(1);
  });

  it("any other value keeps the retries", () => {
    expect(sdkClientFactoryFor({})).toBeUndefined();
    expect(sdkClientFactoryFor({ GEMINI_SDK_RETRY: "on" })).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------------------------
// Partial output (CONTINUATION) is never accepted as a complete answer
// ---------------------------------------------------------------------------------------------

describe("an unfinished answer cannot become a change", () => {
  const local: GatewayConfig = { mode: "local", aiEnabled: true, dailyBudgetUsd: undefined, publicReleaseApproved: false };
  const owner = { ownerId: "o", ip: "127.0.0.1" };
  const request = () =>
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

  it("control: the same answer, finished, is accepted", async () => {
    plan = [{ status: 200, text: VALID_ANSWER }];
    const gw = createAiGateway({ provider: providerWith(), config: local });
    expect(await runAssistant({ request: request(), provider: gw.asProvider(owner) })).toMatchObject({ ok: true, reply: "ok" });
    expect(hits).toBe(1);
  });

  it("a CONTINUATION hop whose partial text is valid JSON is rejected; the validation retry is one more request", async () => {
    plan = ["continue-valid"];
    const gw = createAiGateway({ provider: providerWith(), config: local });
    const result = await runAssistant({ request: request(), provider: gw.asProvider(owner), retryProvider: gw.asProvider(owner, "retry") });
    expect(result).toMatchObject({ ok: false, status: 502 });
    expect(result).not.toHaveProperty("changeSet");
    expect(hits).toBe(2);
  });

  it("the legacy generate route refuses it too", async () => {
    plan = ["continue-valid"];
    await expect(generateDocumentFromPrompt("a doc", providerWith())).rejects.toThrow(/empty response/);
    expect(hits).toBe(1);
  });

  it("recognises CONTINUATION, MAX_TOKENS and a continuation token alone (an intermediate checkpoint) as unfinished", () => {
    expect(isIncomplete({ finishReason: "CONTINUATION" })).toBe(true);
    expect(isIncomplete({ finishReason: "MAX_TOKENS" })).toBe(true);
    expect(isIncomplete({ continuationToken: "t" })).toBe(true);
    expect(isIncomplete({ finishReason: "STOP", continuationToken: "t" })).toBe(true);
    expect(isIncomplete({ finishReason: "STOP" })).toBe(false);
    expect(isIncomplete({ finishReason: "SAFETY" })).toBe(false); // not cut off: left to validation, as before
    expect(isIncomplete({})).toBe(false);
    expect(isIncomplete(undefined)).toBe(false);
  });

  const MAX_VALID = { finish: "MAX_TOKENS", text: VALID_ANSWER };
  const MAX_MALFORMED = { finish: "MAX_TOKENS", text: '{"intent":"explain","reply":"o' };
  const STOP_VALID = { finish: "STOP", text: VALID_ANSWER };

  it("STOP with valid JSON is accepted, with its text and usage", async () => {
    plan = [STOP_VALID];
    const result = await run(providerWith());
    expect(result.text).toBe(VALID_ANSWER);
    expect(result.usage).toMatchObject({ inputTokens: 120, outputTokens: 60, reported: true });
    const gw = createAiGateway({ provider: providerWith(), config: local });
    expect(await runAssistant({ request: request(), provider: gw.asProvider(owner) })).toMatchObject({ ok: true, reply: "ok" });
  });

  it.each([
    ["MAX_TOKENS with valid JSON", MAX_VALID],
    ["MAX_TOKENS with malformed JSON", MAX_MALFORMED],
    ["CONTINUATION with valid JSON", "continue-valid" as const],
  ])("%s: the provider returns empty text and keeps the reported usage", async (_name, step) => {
    plan = [step];
    const result = await run(providerWith());
    expect(result.text).toBe("");
    expect(result.usage.reported).toBe(true);
    expect(result.usage.inputTokens).toBeGreaterThan(0);
    expect(result.usage.outputTokens).toBeGreaterThan(0);
    expect(hits).toBe(1); // a 200 is never re-sent by the transport or SDK retries
  });

  it.each([
    ["MAX_TOKENS with valid JSON", MAX_VALID],
    ["MAX_TOKENS with malformed JSON", MAX_MALFORMED],
  ])("%s twice: the one validation retry runs, then 502 with no change set", async (_name, step) => {
    plan = [step];
    const gw = createAiGateway({ provider: providerWith(), config: local });
    const result = await runAssistant({ request: request(), provider: gw.asProvider(owner), retryProvider: gw.asProvider(owner, "retry") });
    expect(result).toEqual({ ok: false, status: 502, message: "The Assistant could not produce a valid result." });
    expect(hits).toBe(2);
  });

  it("MAX_TOKENS, then a finished answer: the existing validation retry succeeds", async () => {
    plan = [MAX_VALID, STOP_VALID];
    const gw = createAiGateway({ provider: providerWith(), config: local });
    const result = await runAssistant({ request: request(), provider: gw.asProvider(owner), retryProvider: gw.asProvider(owner, "retry") });
    expect(result).toMatchObject({ ok: true, reply: "ok" });
    expect(hits).toBe(2);
  });

  it("the chat route answers incomplete output with its existing error and no change set", async () => {
    plan = [MAX_VALID];
    const gw = createAiGateway({ provider: providerWith(), config: local });
    const handler = createChatHandler({
      provider: gw.asProvider(owner),
      retryProvider: gw.asProvider(owner, "retry"),
      getApiKey: () => KEY,
      maxPromptChars: 200_000,
      now: () => Date.now(),
      log: () => undefined,
    });
    const res = {
      statusCode: 200,
      body: undefined as unknown,
      status(c: number) { this.statusCode = c; return this; },
      json(b: unknown) { this.body = b; return this; },
    };
    const { document, message, view, history } = request();
    await handler({ body: { message, document, view, history } } as unknown as ExpressRequest, res as unknown as ExpressResponse);
    expect(res.statusCode).toBe(502);
    expect(res.body).toEqual({ success: false, message: "The Assistant could not produce a valid result." });
    expect(JSON.stringify(res.body)).not.toContain("changeSet");
    expect(hits).toBe(2);
  });

  it("the legacy generate and edit routes reject MAX_TOKENS output", async () => {
    plan = [MAX_VALID];
    await expect(generateDocumentFromPrompt("a doc", providerWith())).rejects.toThrow(/empty response/);
    await expect(editDocument(request().document, "fix it", providerWith())).rejects.toThrow(/empty response/);
    expect(hits).toBe(2);
  });

  it("the gateway records the usage of an incomplete answer (it was generated and billed)", async () => {
    // Budget of one request's estimate: a call with no recorded usage would leave the next call admitted.
    const oneRequestUsd = (1 * 0.3 + 8_192 * 2.5) / 1_000_000;
    plan = [{ finish: "MAX_TOKENS", text: "x" }];
    const recorded: number[] = [];
    const gw = createAiGateway({
      provider: providerWith(),
      config: { mode: "local", aiEnabled: true, dailyBudgetUsd: oneRequestUsd * 1.0001, publicReleaseApproved: false },
      log: (event) => { if (event === "gateway:ok") recorded.push(1); },
    });
    const outcome = await gw.call(owner, { prompt: "p" });
    expect(outcome.ok).toBe(true); // a successful upstream call, with empty text
    expect(outcome.ok && outcome.result.text).toBe("");
    expect(outcome.ok && outcome.result.usage).toMatchObject({ inputTokens: 120, outputTokens: 60, reported: true });
    expect(recorded).toEqual([1]); // the ledger.record path ran
    // 120 in + 60 out is now on the ledger, so a second full estimate no longer fits the budget.
    expect(await gw.call(owner, { prompt: "p" })).toMatchObject({ ok: false, kind: "unavailable-later" });
  });
});

// ---------------------------------------------------------------------------------------------
// The daily budget covers retries, counted at the server
// ---------------------------------------------------------------------------------------------

describe("retries must fit in the daily budget", () => {
  /** What the gateway reserves for one request of prompt "p" in local mode: 1 input token, 8,192 output tokens. */
  const ONE_REQUEST_USD = (1 * 0.3 + 8_192 * 2.5) / 1_000_000;
  const owner = { ownerId: "o", ip: "127.0.0.1" };
  const withBudget = (requests: number): GatewayConfig => ({
    mode: "local",
    aiEnabled: true,
    dailyBudgetUsd: ONE_REQUEST_USD * requests,
    publicReleaseApproved: false,
  });

  it.each([
    ["room for 1.5 requests: no retry fits, a persistent 503 reaches the server once", 1.5, 1],
    ["room for 2.5 requests: one retry fits", 2.5, 2],
    ["room for 10 requests: both SDK retries fit", 10, 3],
  ])("%s", async (_name, room, expected) => {
    plan = [503];
    const gw = createAiGateway({ provider: providerWith(), config: withBudget(room) });
    expect((await gw.call(owner, { prompt: "p" })).ok).toBe(false);
    expect(hits).toBe(expected);
  });

  it("a transport retry needs budget room too", async () => {
    plan = ["reset", 200];
    const gw = createAiGateway({ provider: providerWith(), config: withBudget(1.5) });
    expect((await gw.call(owner, { prompt: "p" })).ok).toBe(false);
    expect(hits).toBe(1);
  });

  it("the retry reservations end with the call: the next call is admitted", async () => {
    plan = [503, 200];
    const gw = createAiGateway({ provider: providerWith(), config: withBudget(1.5) });
    expect((await gw.call(owner, { prompt: "p" })).ok).toBe(false); // 1 request, retry refused
    expect((await gw.call(owner, { prompt: "p" })).ok).toBe(true); // admitted again, then 200
    expect(hits).toBe(2);
  });

  it("calls in flight share the room: a call's permitted retries keep another call out until it ends", async () => {
    // Deterministic: call A takes its retries and stays open while call B asks to start.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const answers: boolean[] = [];
    const provider: AIProvider = {
      generateJson: async () => "{}",
      generateWithUsage: async (input) => {
        if (input.prompt === "p") {
          answers.push(input.permitRetry!(), input.permitRetry!(), input.permitRetry!());
          await gate;
        }
        return { text: "{}", usage: { inputTokens: 1, outputTokens: 1, reported: true } };
      },
    };
    const gw = createAiGateway({ provider, config: withBudget(3.5) });
    const a = gw.call({ ownerId: "a", ip: "1" }, { prompt: "p" });
    await settle(10);
    expect(answers).toEqual([true, true, false]); // A: 1 request + 2 retries = 3 of 3.5 requests' room
    expect(await gw.call({ ownerId: "b", ip: "2" }, { prompt: "q" })).toMatchObject({ ok: false, kind: "unavailable-later" }); // budget
    release();
    expect((await a).ok).toBe(true);
    expect((await gw.call({ ownerId: "b", ip: "2" }, { prompt: "q" })).ok).toBe(true); // A's reservations are gone
  });

  it("without a budget (local default) retries are unaffected", async () => {
    plan = [503];
    const gw = createAiGateway({ provider: providerWith(), config: { mode: "local", aiEnabled: true, dailyBudgetUsd: undefined, publicReleaseApproved: false } });
    await gw.call(owner, { prompt: "p" });
    expect(hits).toBe(3);
  });
});
