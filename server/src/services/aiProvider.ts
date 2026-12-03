import { createHash } from "node:crypto";
import { resolveModelConfig } from "../gateway/modelConfig";
import { analyzeQuota, createRetryGuard } from "./geminiRetryGuard";

/**
 * Token usage reported by the provider. `reported` is true only when both parts are reported.
 * `inputReported` / `outputReported` say which part is real; an unreported part is 0 and the
 * gateway estimates it. When absent they default to `reported`.
 */
export interface ProviderUsage {
  inputTokens: number;
  outputTokens: number;
  reported: boolean;
  inputReported?: boolean;
  outputReported?: boolean;
  /** Known lower bound of output tokens when output is unreported (e.g. thinking tokens). Not a reported value. */
  outputMinTokens?: number;
}

export interface ProviderResult {
  text: string;
  usage: ProviderUsage;
}

/** One provider call. */
export interface GenerateInput {
  prompt: string;
  signal: AbortSignal;
  /**
   * Epoch milliseconds by which the caller needs an answer. Retries never start an attempt that could not
   * finish in time. The signal still enforces the hard stop. Absent: no deadline beyond the signal.
   */
  deadline?: number;
  /**
   * Set by the gateway: asked before each retry, so retries share the gateway's upstream request rate
   * instead of adding to it. False drops the retry. Absent: retries are not rate-limited by a caller.
   */
  permitRetry?: () => boolean;
}

export interface AIProvider {
  /** Returns the raw JSON text produced by the model. */
  generateJson(input: GenerateInput): Promise<string>;
  /** Returns the text plus token usage. Never exposes the model name. */
  generateWithUsage?(input: GenerateInput): Promise<ProviderResult>;
  /**
   * False when the provider knows it has no credentials, so no call can succeed. A local check only:
   * it never contacts the service. Providers that do not implement it count as configured.
   */
  isConfigured?(): boolean;
  /**
   * A short one-way hash of the current credentials, or undefined without any. Lets the gateway notice that
   * a rejected key was replaced. Never the key itself, and never sent to a client or a log.
   */
  credentialFingerprint?(): string | undefined;
}

/** Uses generateWithUsage when present; otherwise wraps generateJson with usage marked absent. */
export async function generateWithUsage(
  provider: AIProvider,
  input: GenerateInput,
): Promise<ProviderResult> {
  if (provider.generateWithUsage) return provider.generateWithUsage(input);
  return {
    text: await provider.generateJson(input),
    usage: { inputTokens: 0, outputTokens: 0, reported: false, inputReported: false, outputReported: false },
  };
}

const validCount = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;

/**
 * Maps Gemini usageMetadata to ProviderUsage. Thinking tokens are billed as output.
 * Input = promptTokenCount + toolUsePromptTokenCount (tool-use tokens are separate from the
 * prompt count and are billed as input). Output = totalTokenCount - input when total is valid
 * and >= input (so thinking tokens are included and nothing is counted twice); otherwise
 * candidatesTokenCount + thoughtsTokenCount (thoughts missing = 0, candidates required).
 * Invalid values (negative, NaN, infinite) count as missing. Cached tokens are already part
 * of promptTokenCount and are ignored.
 *
 * Thinking tokens without a usable output count: when output itself is unreported (no usable
 * total, no candidatesTokenCount) but thoughtsTokenCount is valid, that count is a known lower
 * bound of billed output. It is returned as `outputMinTokens`, a floor and not a reported value,
 * so `outputReported` stays false and the gateway still estimates the output (visible answer
 * tokens are unknown), then uses max(estimate, floor). Rule: counts the provider did report
 * are never ignored, and unknown parts are still estimated.
 */
export function usageFromGemini(meta: GeminiUsageMetadata | undefined): ProviderUsage {
  const prompt = validCount(meta?.promptTokenCount);
  const input = prompt === undefined ? undefined : prompt + (validCount(meta?.toolUsePromptTokenCount) ?? 0);
  const total = validCount(meta?.totalTokenCount);
  const candidates = validCount(meta?.candidatesTokenCount);
  let output: number | undefined;
  if (input !== undefined && total !== undefined && total >= input) {
    output = total - input;
  } else if (candidates !== undefined) {
    output = candidates + (validCount(meta?.thoughtsTokenCount) ?? 0);
  }
  const thoughts = validCount(meta?.thoughtsTokenCount);
  const floor = output === undefined && thoughts !== undefined && thoughts > 0 ? thoughts : undefined;
  return {
    ...(floor !== undefined ? { outputMinTokens: floor } : {}),
    inputTokens: input ?? 0,
    outputTokens: output ?? 0,
    reported: input !== undefined && output !== undefined,
    inputReported: input !== undefined,
    outputReported: output !== undefined,
  };
}

/** Coarse error class for callers that must not depend on provider detail. */
export type ProviderErrorClass = "quota" | "timeout" | "config" | "other";

export type ProviderErrorKind =
  | "quota"
  | "timeout"
  | "not-found"
  | "not-configured"
  /** The service rejected the credentials (HTTP 401, 403, or 400 naming the API key). A configuration problem. */
  | "auth"
  | "other";

export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  /** Upstream "retry after" hint in milliseconds, when the provider gave one. Read by the gateway breaker. */
  readonly retryAfterMs?: number;
  /**
   * Quota errors only: the provider said a daily quota is used up (or is zero), so waiting a few seconds
   * will not help. The gateway then pauses AI at once instead of letting further requests through.
   */
  readonly quotaExhausted?: boolean;

  constructor(kind: ProviderErrorKind, message?: string, retryAfterMs?: number, extra: { quotaExhausted?: boolean } = {}) {
    super(message ?? kind);
    this.name = "ProviderError";
    this.kind = kind;
    if (typeof retryAfterMs === "number" && Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
      this.retryAfterMs = Math.round(retryAfterMs);
    }
    if (kind === "quota" && extra.quotaExhausted === true) this.quotaExhausted = true;
  }

  get errorClass(): ProviderErrorClass {
    switch (this.kind) {
      case "quota":
        return "quota";
      case "timeout":
        return "timeout";
      case "not-found":
      case "not-configured":
      case "auth":
        return "config";
      default:
        return "other";
    }
  }
}

export interface GeminiUsageMetadata {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  thoughtsTokenCount?: number;
  toolUsePromptTokenCount?: number;
  cachedContentTokenCount?: number;
  totalTokenCount?: number;
}

/** Minimal shape of the Gemini client used by the provider. */
export interface GeminiLike {
  models: {
    generateContent(args: {
      model: string;
      contents: string;
      config: {
        responseMimeType: string;
        abortSignal?: AbortSignal;
        maxOutputTokens?: number;
        thinkingConfig?: { thinkingLevel: string };
        /** Per-request HTTP options. The provider sets `fetch` to its retry guard (see geminiRetryGuard.ts). */
        httpOptions?: { fetch?: typeof fetch };
        /**
         * Always false. The SDK's default would re-send the request ("hops") while a response ends with
         * finish reason CONTINUATION, each hop with its own retries and billing, with no limit on the number
         * of hops. That only happens with long decode (Gemini 4 models, max output above 65,536 tokens),
         * which OMNI does not use. Client-side only: it is not sent to the API.
         */
        automaticContinuation?: boolean;
      };
    }): Promise<{
      text?: string | undefined;
      usageMetadata?: GeminiUsageMetadata | undefined;
      /** Read only to detect an unfinished answer (see isIncomplete). */
      candidates?: Array<{ finishReason?: string; continuationToken?: string }> | undefined;
    }>;
  };
}

export interface GeminiProviderOptions {
  getApiKey: () => string | undefined;
  getModel: () => string | Promise<string>;
  createClient?: (apiKey: string) => GeminiLike | Promise<GeminiLike>;
  /** Optional output cap (visible output plus thinking). Omitted or invalid: nothing is sent. */
  getMaxOutputTokens?: () => number | undefined;
  /** Optional thinking level (minimal, low, medium, high). Omitted or invalid: nothing is sent. */
  getThinkingLevel?: () => string | undefined;
  /**
   * Retries on (default). False sends every call exactly once: no SDK retries, no transport retry, no
   * Retry-After wait (GEMINI_SDK_RETRY=off, and the live harnesses, which count each request).
   * With `createClient` the client's own retry settings must agree; the default client follows this.
   */
  retries?: boolean;
}

const THINKING_LEVELS = ["MINIMAL", "LOW", "MEDIUM", "HIGH"] as const;

/** Positive integer from an env-style value, or undefined. */
export function parseMaxOutputTokens(value: unknown): number | undefined {
  const n = typeof value === "string" ? (value.trim() === "" ? NaN : Number(value)) : value;
  return typeof n === "number" && Number.isInteger(n) && n > 0 ? n : undefined;
}

/** Upper-case Gemini thinking level from an env-style value, or undefined when not one of the known levels. */
export function parseThinkingLevel(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const v = value.trim().toUpperCase();
  return (THINKING_LEVELS as readonly string[]).includes(v) ? v : undefined;
}

/**
 * Model used by the chat endpoint only: GEMINI_MODEL (trimmed) or the shared
 * default. `ai.ts` is imported lazily so it (and the SDK) load only when the
 * override is absent.
 */
export async function getChatModel(): Promise<string> {
  const { MODEL } = await import("./ai");
  return resolveModelConfig({ env: process.env, defaultModel: MODEL }).model;
}

/** The retry settings of the SDK's `httpOptions.retryOptions` (installed @google/genai). */
export interface SdkRetryOptions {
  /** Attempts in total, the first request included. 1 means no retry. */
  attempts: number;
  /** Seconds before the first retry. */
  initialDelay: number;
  /** Seconds. A delay never grows past this. */
  maxDelay: number;
  /** Each retry waits this many times longer than the one before. */
  expBase: number;
  /**
   * Not a duration. Any value above 0 switches randomisation on: every delay is multiplied by a random
   * factor between 1 and 2, so clients that failed together do not retry together.
   */
  jitter: number;
  /** Only these HTTP statuses are retried. Any other status (400, 401, 403, 404 ...) is final. */
  httpStatusCodes: number[];
}

/**
 * The SDK's HTTP-status retries (checked on @google/genai 3.3.0). Without `retryOptions` the SDK sends each
 * request exactly once; with these it retries only the listed statuses, at most 3 attempts in total.
 *
 * Delays: 1 to 2 s before the second attempt and 2 to 4 s before the third (the SDK's own exponential
 * backoff with randomisation). What the SDK does NOT do, and the retry guard (geminiRetryGuard.ts) adds:
 *   - It ignores Retry-After. The guard waits for a hint up to 8 s, and ends the retries for a longer one.
 *   - It retries every 429 alike. The guard ends the retries when the provider says the quota is used up.
 *   - It does not know the pipeline's deadline. The guard starts no attempt that could not finish in time.
 *   - It never retries a dropped connection (Node's TypeError "fetch failed" stops its retry library).
 *     The guard retries recognised transient connection failures once per call.
 * A response with status 200 is never retried: invalid JSON or output that fails validation is the
 * pipeline's own single retry.
 */
export const SDK_RETRY_OPTIONS: Readonly<SdkRetryOptions> = Object.freeze({
  attempts: 3,
  initialDelay: 1,
  maxDelay: 8,
  expBase: 2,
  jitter: 1,
  httpStatusCodes: [408, 429, 500, 502, 503, 504],
});

export interface SdkClientOptions {
  /** Send each request once (live harness, GEMINI_SDK_RETRY=off). */
  noRetry?: boolean;
  /** Replaces the API base URL. Only for tests against a local mock server. */
  baseUrl?: string;
  /** Replaces parts of SDK_RETRY_OPTIONS (tests use short delays). Ignored with `noRetry`. */
  retry?: Partial<SdkRetryOptions>;
}

/** The `httpOptions` handed to the SDK. Exported so the configuration can be tested without a network. */
export function sdkHttpOptions(options: SdkClientOptions = {}): { baseUrl?: string; retryOptions: Partial<SdkRetryOptions> } {
  const retryOptions: Partial<SdkRetryOptions> = options.noRetry
    ? { attempts: 1 }
    : { ...SDK_RETRY_OPTIONS, httpStatusCodes: [...SDK_RETRY_OPTIONS.httpStatusCodes], ...options.retry };
  return { ...(options.baseUrl !== undefined ? { baseUrl: options.baseUrl } : {}), retryOptions };
}

/** The SDK is imported only here. Retries come from `SDK_RETRY_OPTIONS`; `noRetry` sends each request once. */
export async function createGeminiSdkClient(apiKey: string, options: SdkClientOptions = {}): Promise<GeminiLike> {
  const { GoogleGenAI } = await import("@google/genai");
  return new GoogleGenAI({ apiKey, httpOptions: sdkHttpOptions(options) }) as unknown as GeminiLike;
}

/** True only for GEMINI_SDK_RETRY=off (case-insensitive, trimmed). Anything else keeps the transport retries. */
export function isSdkRetryOff(value: unknown): boolean {
  return typeof value === "string" && value.trim().toLowerCase() === "off";
}

/**
 * Client factory for the production provider. Returns undefined (the default client, with the transport
 * retries of SDK_RETRY_OPTIONS) unless GEMINI_SDK_RETRY=off, in which case each request is sent once.
 */
export function sdkClientFactoryFor(
  env: NodeJS.ProcessEnv,
  create: typeof createGeminiSdkClient = createGeminiSdkClient,
): ((apiKey: string) => Promise<GeminiLike>) | undefined {
  return isSdkRetryOff(env.GEMINI_SDK_RETRY) ? (apiKey) => create(apiKey, { noRetry: true }) : undefined;
}



function headerValue(headers: unknown, name: string): string | undefined {
  if (!headers || typeof headers !== "object") return undefined;
  const h = headers as { get?: unknown } & Record<string, unknown>;
  if (typeof h.get === "function") {
    const v = (h.get as (n: string) => unknown).call(h, name);
    return typeof v === "string" ? v : undefined;
  }
  for (const [k, v] of Object.entries(h)) {
    if (k.toLowerCase() === name && typeof v === "string") return v;
  }
  return undefined;
}

/**
 * Reads a retry hint from upstream error headers (`Retry-After`, seconds or an
 * HTTP date) or from the message ("retryDelay":"30s", "retry in 12.5s").
 * Returns milliseconds, or undefined when there is no usable hint.
 */
export function extractRetryAfterMs(error: unknown, now: number = Date.now()): number | undefined {
  const e = (error ?? {}) as { headers?: unknown; response?: { headers?: unknown }; message?: unknown };
  const raw = (headerValue(e.headers, "retry-after") ?? headerValue(e.response?.headers, "retry-after"))?.trim();
  if (raw) {
    if (/^\d+(\.\d+)?$/.test(raw)) return Math.round(Number(raw) * 1000) || undefined;
    const date = Date.parse(raw);
    if (Number.isFinite(date) && date > now) return date - now;
  }
  const message = typeof e.message === "string" ? e.message : "";
  const m =
    /retryDelay\\?"?\s*:\s*\\?"?(\d+(?:\.\d+)?)s/i.exec(message) ?? /retry in (\d+(?:\.\d+)?)\s*s/i.exec(message);
  if (m) return Math.round(Number(m[1]) * 1000) || undefined;
  return undefined;
}

/**
 * Google answers a bad key with HTTP 400 and a message that names the key, for example "API key not valid"
 * or "API key expired" (reason API_KEY_INVALID). Only that wording counts: a 400 about the model name or the
 * request body is not an authentication problem.
 */
const API_KEY_PROBLEM = /api[ _]key[ _](?:not[ _]valid|not[ _]found|invalid|expired|is[ _]invalid)|invalid[ _]api[ _]key/i;

/** True when the HTTP status and message show that the service rejected our credentials. */
function isAuthFailure(status: number | undefined, message: string): boolean {
  if (status === 401 || status === 403) return true;
  return status === 400 && API_KEY_PROBLEM.test(message);
}

/** What the retry guard saw, used where the SDK's error lost it (the Retry-After header). */
interface GuardHints {
  retryAfterMs?: number;
  quotaExhausted?: boolean;
}

function classifyError(error: unknown, signal: AbortSignal, hints: GuardHints = {}): ProviderError {
  if (error instanceof ProviderError) return error;

  const err = (error ?? {}) as { status?: unknown; code?: unknown; name?: unknown; message?: unknown };
  const status = typeof err.status === "number" ? err.status : typeof err.code === "number" ? err.code : undefined;
  const message = typeof err.message === "string" ? err.message : "";
  const retryAfterMs = extractRetryAfterMs(error) ?? hints.retryAfterMs;

  if (signal.aborted || err.name === "AbortError") {
    return new ProviderError("timeout", "The AI request timed out.");
  }
  // A real 429 stays a quota error whatever its text says. The SDK's message is the provider's JSON body.
  if (status === 429 || message.includes("RESOURCE_EXHAUSTED")) {
    const quotaExhausted = hints.quotaExhausted === true || analyzeQuota(message).exhausted;
    return new ProviderError("quota", "The AI quota was exceeded.", retryAfterMs, { quotaExhausted });
  }
  // Before the model check below: "API key not found" must not be read as a missing model.
  if (isAuthFailure(status, message)) {
    return new ProviderError("auth", "The AI service rejected its credentials.");
  }
  if (status === 404 || /not found/i.test(message)) {
    return new ProviderError("not-found", "The AI model was not found.");
  }
  return new ProviderError("other", "The AI request failed.", status !== undefined && status >= 500 ? retryAfterMs : undefined);
}

/**
 * Settles as soon as `signal` fires. The SDK waits out its retry delay with a timer that an abort does not
 * interrupt, so without this a cancelled call would only report back when that delay ends. Nothing more is
 * sent once the signal has fired: the SDK re-checks its signal after each failure, the guard checks before
 * each request, and a fetch started with an aborted signal sends nothing. A late result is ignored.
 */
function rejectOnAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  const aborted = () => Object.assign(new Error("The AI request was cancelled."), { name: "AbortError" });
  if (signal.aborted) {
    work.catch(() => undefined);
    return Promise.reject(aborted());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(aborted());
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/**
 * True when the answer stopped part-way: finish reason CONTINUATION (it expects a continuation request),
 * MAX_TOKENS (it hit the output-token cap), or any continuation token (the API also sends one on intermediate
 * checkpoints). The SDK returns such partial text as if it were the whole answer, and a cut-off prefix can
 * still be valid JSON, so it must never reach validation.
 */
export function isIncomplete(candidate: { finishReason?: string; continuationToken?: string } | undefined): boolean {
  const reason = candidate?.finishReason;
  return reason === "CONTINUATION" || reason === "MAX_TOKENS" || Boolean(candidate?.continuationToken);
}

export function createGeminiProvider(opts: GeminiProviderOptions): AIProvider {
  const retries = opts.retries !== false;
  const createClient =
    opts.createClient ?? ((apiKey: string) => createGeminiSdkClient(apiKey, retries ? {} : { noRetry: true }));

  const generate = async ({ prompt, signal, deadline, permitRetry }: GenerateInput): Promise<ProviderResult> => {
    const apiKey = opts.getApiKey()?.trim();
    if (!apiKey) {
      throw new ProviderError("not-configured", "The AI service is not configured.");
    }

    // One guard per call, so its counts and its stop signal belong to this call only.
    const guard = retries
      ? createRetryGuard({
          signal,
          ...(deadline !== undefined ? { deadline } : {}),
          ...(permitRetry ? { permitRetry } : {}),
          sdkPolicy: SDK_RETRY_OPTIONS,
        })
      : undefined;
    try {
      const client = await createClient(apiKey);
      const model = await opts.getModel();
      const maxOutputTokens = parseMaxOutputTokens(opts.getMaxOutputTokens?.());
      const thinkingLevel = parseThinkingLevel(opts.getThinkingLevel?.());
      const response = await rejectOnAbort(
        client.models.generateContent({
          model,
          contents: prompt,
          config: {
            responseMimeType: "application/json",
            // One call is one request plus its bounded retries: no continuation hops (see GeminiLike).
            automaticContinuation: false,
            abortSignal: guard ? guard.sdkSignal : signal,
            ...(guard ? { httpOptions: { fetch: guard.fetch } } : {}),
            ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
            ...(thinkingLevel !== undefined ? { thinkingConfig: { thinkingLevel } } : {}),
          },
        }),
        signal,
      );
      // An unfinished answer is never passed on as text, even when its first part happens to be valid JSON.
      // Its usage is kept: the tokens were generated and are billed, so the gateway still records them.
      const text = isIncomplete(response.candidates?.[0]) ? "" : (response.text ?? "");
      return { text, usage: usageFromGemini(response.usageMetadata) };
    } catch (error) {
      throw classifyError(error, signal, guard ? guard.stats : {});
    }
  };
  return {
    generateWithUsage: generate,
    async generateJson(input) {
      return (await generate(input)).text;
    },
    // A local check of the key, read the same way a call reads it. It never contacts the service.
    isConfigured: () => Boolean(opts.getApiKey()?.trim()),
    credentialFingerprint: () => {
      const key = opts.getApiKey()?.trim();
      return key ? createHash("sha256").update(key).digest("hex").slice(0, 16) : undefined;
    },
  };
}
