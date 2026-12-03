/**
 * Per-call guard around the Gemini SDK's own retries (installed @google/genai 3.3.0).
 *
 * Who retries what:
 *   - HTTP statuses 408, 429, 500, 502, 503 and 504: only the SDK (`SDK_RETRY_OPTIONS`, 3 attempts in total).
 *     This guard never re-sends a request that got an HTTP answer. It only decides, from the answer, whether
 *     the SDK's next attempt should happen at all, and whether to wait longer first.
 *   - A connection that fails without an HTTP answer: only this guard, at most once per call. The SDK cannot
 *     do it: its retry library stops on Node's `TypeError("fetch failed")`, so it never retries one.
 *
 * Why a guard is needed for HTTP retries too: the SDK's retry loop ignores Retry-After, retries every 429
 * the same way, and does not know the pipeline's deadline. The guard is installed through the SDK's own
 * `httpOptions.fetch` hook. When it decides the SDK must not retry, it aborts the stop signal it gave the
 * SDK; the SDK then reports the real HTTP error (with its status) instead of trying again.
 *
 * Limits for one call (one `generateContent`): at most 3 SDK attempts plus 1 transport retry, so at most
 * 4 HTTP requests. The two counts are separate and add up; neither multiplies the other. The provider turns
 * off the SDK's automatic continuation, which would otherwise send further requests ("hops"), each with its
 * own retries; the ceiling (maxRequestsPerCall) is still enforced here before every request, as a backstop.
 */

/** A connection failure is retried at most once: 2 transport attempts in total, per call. */
export const TRANSPORT_ATTEMPTS = 2;
/** Wait before the transport retry: 250 ms times a random factor between 1 and 2. */
export const TRANSPORT_RETRY_BASE_MS = 250;
/** A Retry-After (header or the provider's RetryInfo) longer than this ends the retries instead of waiting. */
export const MAX_HONORED_RETRY_AFTER_MS = 8_000;
/** No further attempt starts unless at least this much of the deadline would be left when it starts. */
export const MIN_ATTEMPT_BUDGET_MS = 10_000;

/**
 * Hard ceiling on outbound HTTP requests for one call: the SDK's attempts plus the one transport retry.
 * Enforced before every request, whatever the SDK asks for, so neither a client configured with more
 * attempts nor a multi-request SDK feature can exceed it. With SDK_RETRY_OPTIONS this is 3 + 1 = 4.
 */
export function maxRequestsPerCall(sdkAttempts: number): number {
  return sdkAttempts + TRANSPORT_ATTEMPTS - 1;
}

/**
 * Connection failures worth one more try. Each was produced locally with Node's fetch or is the
 * standard Node code for the case: ECONNRESET (reset by the other side), ETIMEDOUT (connection timed out),
 * UND_ERR_SOCKET (undici: "other side closed" after the request was sent).
 *
 * Not here, on purpose: ECONNREFUSED (nothing listens; usually lasts, so it is never retried), DNS errors,
 * TLS and certificate errors, and anything without one of these codes.
 */
export const TRANSIENT_TRANSPORT_CODES: ReadonlySet<string> = new Set(["ECONNRESET", "ETIMEDOUT", "UND_ERR_SOCKET"]);

/** The SDK's retryable statuses (kept equal to SDK_RETRY_OPTIONS.httpStatusCodes by a test). */
export const SDK_RETRYABLE_STATUSES: ReadonlySet<number> = new Set([408, 429, 500, 502, 503, 504]);

const MAX_CAUSE_DEPTH = 4;

/**
 * The transient code behind a failed fetch, or undefined when it must not be retried. Only Node's own
 * `TypeError("fetch failed")` qualifies, and only when its cause chain holds a code from
 * TRANSIENT_TRANSPORT_CODES. Any other TypeError (a bad URL, a programming error) is never retried.
 */
export function transientTransportCode(error: unknown): string | undefined {
  if (!(error instanceof TypeError) || error.message !== "fetch failed") return undefined;
  let cause: unknown = (error as { cause?: unknown }).cause;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && cause && typeof cause === "object"; depth++) {
    const c = cause as { code?: unknown; errors?: unknown; cause?: unknown };
    if (c.code === "ECONNREFUSED") return undefined;
    if (typeof c.code === "string" && TRANSIENT_TRANSPORT_CODES.has(c.code)) return c.code;
    // Several addresses tried at once (AggregateError): retry only if every one failed transiently.
    if (Array.isArray(c.errors) && c.errors.length > 0) {
      const codes = c.errors.map((e) => (e && typeof e === "object" ? (e as { code?: unknown }).code : undefined));
      return codes.every((code) => typeof code === "string" && TRANSIENT_TRANSPORT_CODES.has(code)) ? (codes[0] as string) : undefined;
    }
    cause = c.cause;
  }
  return undefined;
}

export interface QuotaInfo {
  /**
   * True when the provider says a daily quota is used up, or that the quota is zero. Waiting seconds will
   * not help, so the SDK must not retry. Read from the standard Google error details (google.rpc.QuotaFailure).
   */
  exhausted: boolean;
  /** The provider's google.rpc.RetryInfo delay, in milliseconds. */
  retryDelayMs?: number;
}

const DAILY_QUOTA = /per[ _-]?day|daily/i;

function parseDuration(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const m = /^\s*(\d+(?:\.\d+)?)s\s*$/.exec(value);
  return m ? Math.round(Number(m[1]) * 1000) : undefined;
}

/**
 * Reads a Google error body: an object, or the JSON text the SDK puts into its error message.
 * Unknown shapes give `{ exhausted: false }`: the caller then treats the 429 as temporary, which the
 * SDK's 3-attempt limit keeps bounded.
 */
export function analyzeQuota(body: unknown): QuotaInfo {
  let value = body;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return { exhausted: false };
    }
  }
  const details = (value as { error?: { details?: unknown } } | null)?.error?.details;
  if (!Array.isArray(details)) return { exhausted: false };
  let exhausted = false;
  let retryDelayMs: number | undefined;
  for (const d of details) {
    if (!d || typeof d !== "object") continue;
    const type = String((d as { "@type"?: unknown })["@type"] ?? "");
    if (type.endsWith("google.rpc.QuotaFailure")) {
      const violations = (d as { violations?: unknown }).violations;
      for (const v of Array.isArray(violations) ? violations : []) {
        const x = (v ?? {}) as { quotaId?: unknown; quotaMetric?: unknown; description?: unknown; quotaValue?: unknown };
        const text = [x.quotaId, x.quotaMetric, x.description].filter((s) => typeof s === "string").join(" ");
        if (DAILY_QUOTA.test(text) || x.quotaValue === "0" || x.quotaValue === 0) exhausted = true;
      }
    } else if (type.endsWith("google.rpc.RetryInfo")) {
      retryDelayMs = parseDuration((d as { retryDelay?: unknown }).retryDelay) ?? retryDelayMs;
    }
  }
  return { exhausted, ...(retryDelayMs !== undefined ? { retryDelayMs } : {}) };
}

/** Retry-After as milliseconds: seconds, or an HTTP date in the future. */
export function retryAfterHeaderMs(headers: Headers, now: number): number | undefined {
  const raw = headers.get("retry-after")?.trim();
  if (!raw) return undefined;
  if (/^\d+(\.\d+)?$/.test(raw)) return Math.round(Number(raw) * 1000);
  const date = Date.parse(raw);
  return Number.isFinite(date) && date > now ? date - now : undefined;
}

/** The SDK's longest possible wait before retry number `retry` (1 = the first retry), in milliseconds. */
export function maxSdkBackoffMs(retry: number, policy: { initialDelay: number; maxDelay: number; expBase: number; jitter: number }): number {
  const randomFactor = policy.jitter > 0 ? 2 : 1;
  return Math.min(policy.maxDelay * 1000, Math.round(randomFactor * policy.initialDelay * 1000 * policy.expBase ** (retry - 1)));
}

export type StopReason = "quota-exhausted" | "retry-after-too-long" | "deadline" | "rate-limit" | "budget";

/** Thrown, without sending anything, when a request would go past the call's ceiling. */
export class RetryBudgetError extends Error {
  constructor() {
    super("The AI request budget for this call was used up.");
    this.name = "RetryBudgetError";
  }
}

export interface RetryGuardOptions {
  /** The call's own signal. When it fires nothing more is sent and every wait ends at once. */
  signal: AbortSignal;
  /** Epoch milliseconds. No attempt starts with less than MIN_ATTEMPT_BUDGET_MS left. Absent: no deadline. */
  deadline?: number;
  /** The SDK's attempts and backoff (SDK_RETRY_OPTIONS). */
  sdkPolicy: { attempts: number; initialDelay: number; maxDelay: number; expBase: number; jitter: number };
  /**
   * Asked once before each retry (SDK or transport) is allowed, never for the first request. False means
   * "no upstream capacity for a retry now" (the gateway's shared request rate, or AI paused): the retry is
   * dropped at once and the last failure is reported. True reserves the capacity. Absent: always allowed.
   */
  permitRetry?: () => boolean;
  /** Test hooks. */
  fetch?: typeof fetch;
  now?: () => number;
  random?: () => number;
}

export interface RetryGuard {
  /** Goes to the SDK as `httpOptions.fetch` for this one call. */
  fetch: typeof fetch;
  /** Goes to the SDK as `abortSignal`: fires with the call's signal, or when the guard ends the retries. */
  sdkSignal: AbortSignal;
  /** What happened, for classification and tests. */
  readonly stats: {
    httpRequests: number;
    transportRetries: number;
    stopReason?: StopReason;
    /** Retry-After or RetryInfo of the last refused answer, for the gateway breaker. */
    retryAfterMs?: number;
    quotaExhausted: boolean;
  };
}

function abortError(): Error {
  return Object.assign(new Error("The AI request was cancelled."), { name: "AbortError" });
}

/** Waits `ms`, or rejects at once when `signal` fires. */
function wait(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export function createRetryGuard(options: RetryGuardOptions): RetryGuard {
  const baseFetch = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const stop = new AbortController();
  const sdkSignal = AbortSignal.any([options.signal, stop.signal]);
  const stats: RetryGuard["stats"] = { httpRequests: 0, transportRetries: 0, quotaExhausted: false };
  let sdkAttempt = 0;

  /** Is there room for one more attempt that starts after `waitMs`? */
  const hasBudget = (waitMs: number): boolean =>
    options.deadline === undefined || options.deadline - now() - waitMs >= MIN_ATTEMPT_BUDGET_MS;

  const end = (reason: StopReason): void => {
    stats.stopReason ??= reason;
    stop.abort();
  };

  const ceiling = maxRequestsPerCall(options.sdkPolicy.attempts);

  /** Refuses, without sending, anything past the call's ceiling. */
  const refuseOverBudget = (): void => {
    if (stats.httpRequests < ceiling) return;
    end("budget");
    throw new RetryBudgetError();
  };

  /** One SDK attempt: the request, plus at most one transport retry for the whole call. */
  const send = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    for (;;) {
      if (options.signal.aborted) throw abortError();
      refuseOverBudget();
      stats.httpRequests += 1;
      try {
        return await baseFetch(input, init);
      } catch (error) {
        const code = transientTransportCode(error);
        const delay = Math.round(TRANSPORT_RETRY_BASE_MS * (1 + random()));
        if (!code || stats.transportRetries >= TRANSPORT_ATTEMPTS - 1 || options.signal.aborted || !hasBudget(delay)) throw error;
        // Asked last, because a "yes" reserves upstream capacity.
        if (options.permitRetry?.() === false) {
          stats.stopReason ??= "rate-limit";
          throw error;
        }
        stats.transportRetries += 1;
        await wait(delay, options.signal);
      }
    }
  };

  const guardedFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    sdkAttempt += 1;
    // The SDK never gets more attempts than the policy allows, even if its own client says otherwise.
    if (sdkAttempt > options.sdkPolicy.attempts) {
      end("budget");
      throw new RetryBudgetError();
    }
    const response = await send(input, init);
    // Success, a final status, or the SDK's last attempt: nothing to decide.
    if (response.ok || !SDK_RETRYABLE_STATUSES.has(response.status) || sdkAttempt >= options.sdkPolicy.attempts) {
      if (!response.ok) {
        const hint = retryAfterHeaderMs(response.headers, now());
        if (hint !== undefined) stats.retryAfterMs = hint; // for the breaker; the body is left to the SDK
      }
      return response;
    }

    // The SDK would retry. Read the answer once, then hand the SDK an identical copy.
    const text = await response.text();
    const copy = new Response(text, { status: response.status, statusText: response.statusText, headers: response.headers });

    let waitMs = 0;
    const quota = response.status === 429 ? analyzeQuota(text) : { exhausted: false };
    const hint = retryAfterHeaderMs(response.headers, now()) ?? quota.retryDelayMs;
    if (hint !== undefined) stats.retryAfterMs = hint;

    if (quota.exhausted) {
      stats.quotaExhausted = true;
      end("quota-exhausted");
    } else if (hint !== undefined && hint > MAX_HONORED_RETRY_AFTER_MS) {
      end("retry-after-too-long");
    } else {
      waitMs = hint ?? 0;
      if (!hasBudget(waitMs + maxSdkBackoffMs(sdkAttempt, options.sdkPolicy))) end("deadline");
      // Asked last, because a "yes" reserves upstream capacity for the retry.
      else if (options.permitRetry?.() === false) end("rate-limit");
    }

    // Respect Retry-After before the SDK's own (shorter) backoff starts. Ends at once on cancellation.
    if (!stop.signal.aborted && waitMs > 0) await wait(waitMs, options.signal);
    return copy;
  };

  return { fetch: guardedFetch as typeof fetch, sdkSignal, stats };
}
