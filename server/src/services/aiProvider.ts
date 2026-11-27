import { resolveModelConfig } from "../gateway/modelConfig";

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

export interface AIProvider {
  /** Returns the raw JSON text produced by the model. */
  generateJson(input: { prompt: string; signal: AbortSignal }): Promise<string>;
  /** Returns the text plus token usage. Never exposes the model name. */
  generateWithUsage?(input: { prompt: string; signal: AbortSignal }): Promise<ProviderResult>;
}

/** Uses generateWithUsage when present; otherwise wraps generateJson with usage marked absent. */
export async function generateWithUsage(
  provider: AIProvider,
  input: { prompt: string; signal: AbortSignal },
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
  | "other";

export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  /** Upstream "retry after" hint in milliseconds, when the provider gave one. Read by the gateway breaker. */
  readonly retryAfterMs?: number;

  constructor(kind: ProviderErrorKind, message?: string, retryAfterMs?: number) {
    super(message ?? kind);
    this.name = "ProviderError";
    this.kind = kind;
    if (typeof retryAfterMs === "number" && Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
      this.retryAfterMs = Math.round(retryAfterMs);
    }
  }

  get errorClass(): ProviderErrorClass {
    switch (this.kind) {
      case "quota":
        return "quota";
      case "timeout":
        return "timeout";
      case "not-found":
      case "not-configured":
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
      };
    }): Promise<{
      text?: string | undefined;
      usageMetadata?: GeminiUsageMetadata | undefined;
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

/** The SDK is imported only here. `noRetry` makes the SDK itself send each request once (live harness). */
export async function createGeminiSdkClient(apiKey: string, options: { noRetry?: boolean } = {}): Promise<GeminiLike> {
  const { GoogleGenAI } = await import("@google/genai");
  return new GoogleGenAI({
    apiKey,
    ...(options.noRetry ? { httpOptions: { retryOptions: { attempts: 1 } } } : {}),
  }) as unknown as GeminiLike;
}

/** True only for GEMINI_SDK_RETRY=off (case-insensitive, trimmed). Anything else keeps the SDK default. */
export function isSdkRetryOff(value: unknown): boolean {
  return typeof value === "string" && value.trim().toLowerCase() === "off";
}

/**
 * Client factory for the production provider. Returns undefined (provider default, SDK retries
 * unchanged) unless GEMINI_SDK_RETRY=off, in which case the SDK sends each request once.
 */
export function sdkClientFactoryFor(
  env: NodeJS.ProcessEnv,
  create: typeof createGeminiSdkClient = createGeminiSdkClient,
): ((apiKey: string) => Promise<GeminiLike>) | undefined {
  return isSdkRetryOff(env.GEMINI_SDK_RETRY) ? (apiKey) => create(apiKey, { noRetry: true }) : undefined;
}

async function defaultCreateClient(apiKey: string): Promise<GeminiLike> {
  return createGeminiSdkClient(apiKey);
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

function classifyError(error: unknown, signal: AbortSignal): ProviderError {
  if (error instanceof ProviderError) return error;

  const err = (error ?? {}) as { status?: unknown; code?: unknown; name?: unknown; message?: unknown };
  const status = typeof err.status === "number" ? err.status : typeof err.code === "number" ? err.code : undefined;
  const message = typeof err.message === "string" ? err.message : "";

  if (signal.aborted || err.name === "AbortError") {
    return new ProviderError("timeout", "The AI request timed out.");
  }
  if (status === 429 || message.includes("RESOURCE_EXHAUSTED")) {
    return new ProviderError("quota", "The AI quota was exceeded.", extractRetryAfterMs(error));
  }
  if (status === 404 || /not found/i.test(message)) {
    return new ProviderError("not-found", "The AI model was not found.");
  }
  return new ProviderError("other", "The AI request failed.", status !== undefined && status >= 500 ? extractRetryAfterMs(error) : undefined);
}

export function createGeminiProvider(opts: GeminiProviderOptions): AIProvider {
  const generate = async ({
    prompt,
    signal,
  }: {
    prompt: string;
    signal: AbortSignal;
  }): Promise<ProviderResult> => {
    {
      const apiKey = opts.getApiKey()?.trim();
      if (!apiKey) {
        throw new ProviderError("not-configured", "The AI service is not configured.");
      }

      try {
        const client = await (opts.createClient ?? defaultCreateClient)(apiKey);
        const model = await opts.getModel();
        const maxOutputTokens = parseMaxOutputTokens(opts.getMaxOutputTokens?.());
        const thinkingLevel = parseThinkingLevel(opts.getThinkingLevel?.());
        const response = await client.models.generateContent({
          model,
          contents: prompt,
          config: {
            responseMimeType: "application/json",
            abortSignal: signal,
            ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
            ...(thinkingLevel !== undefined ? { thinkingConfig: { thinkingLevel } } : {}),
          },
        });
        return { text: response.text ?? "", usage: usageFromGemini(response.usageMetadata) };
      } catch (error) {
        throw classifyError(error, signal);
      }
    }
  };
  return {
    generateWithUsage: generate,
    async generateJson(input) {
      return (await generate(input)).text;
    },
  };
}
