/**
 * AI gateway (design §16.5). Every AI call goes through `call`.
 *
 * What a caller can see: the provider result, or one of four coarse failure
 * kinds with a fixed friendly message. No count, limit, remaining quota, price
 * or model name appears in any returned object, error message or log line.
 */
import { createHash } from "node:crypto";
import { assertNotProtected, defaultProtectedDirs, resolveGatewayConfig, type GatewayConfig } from "../config";
import {
  generateWithUsage,
  ProviderError,
  type AIProvider,
  type GenerateInput,
  type ProviderResult,
} from "../services/aiProvider";
import { defaultLimits, type GatewayLimits } from "./gatewayLimits";
import { DailyLedger } from "./ledger";

export type GatewayFailureKind = "unavailable-soon" | "unavailable-later" | "too-large" | "busy" | "misconfigured";
export type PressureStep = "normal" | "conserving" | "paused";

export const FRIENDLY_MESSAGES: Record<GatewayFailureKind, string> = {
  // Wording from design §16.12. No numbers, limits or model names.
  "unavailable-soon": "AI is taking a short break. Try again in a few minutes. Everything else still works.",
  "unavailable-later": "AI is resting for now and will be back later. You can keep writing, and Extract still works.",
  "too-large": "This document is a bit long for AI to read in one go. Extract still works on any size.",
  busy: "AI is busy with your previous request. Please wait for it to finish.",
  // The service rejected our credentials. Says only that setup needs attention: no key, header or provider detail.
  misconfigured: "AI isn't set up correctly right now. Please let the site owner know. Writing, editing and Extract still work.",
};

export interface GatewayOwner {
  ownerId: string;
  ip: string;
}

export interface GatewayRequest {
  prompt: string;
  signal?: AbortSignal;
  /** Epoch milliseconds by which the caller needs an answer (the pipeline deadline). Retries respect it. */
  deadline?: number;
  /** "retry" marks a validation retry: billed like any call, never answered from the reuse cache. */
  purpose?: "primary" | "retry";
}

export type GatewayOutcome =
  | { ok: true; result: ProviderResult }
  | { ok: false; kind: GatewayFailureKind; message: string };

/** Thrown by the provider view (`asProvider`). Carries only the coarse kind. */
export class GatewayError extends Error {
  readonly kind: GatewayFailureKind;
  constructor(kind: GatewayFailureKind) {
    super(FRIENDLY_MESSAGES[kind]);
    this.name = "GatewayError";
    this.kind = kind;
  }
}

export interface AiGatewayOptions {
  provider: AIProvider;
  /** Defaults to resolveGatewayConfig(process.env). */
  config?: GatewayConfig;
  /** Defaults by mode. Partial overrides are merged. */
  limits?: Partial<GatewayLimits>;
  /** Ledger directory. Undefined keeps the ledger in memory. Never use server/data. */
  ledgerDir?: string;
  /** Replaces the ledger file writer. For failure-injection tests only. */
  ledgerWriter?: (file: string, data: unknown) => Promise<void>;
  /** Milliseconds since the epoch. */
  clock?: () => number;
  /** Coarse event names only, never numbers or limits. */
  log?: (event: string) => void;
}

type Entry = { t: number; tokens: number };
type Waiter = { resolve: (r: "ok" | "timeout") => void; timer: ReturnType<typeof setTimeout> };

const RATE_WINDOW_MS = 60_000;

function hashKey(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function retryAfterMsOf(error: unknown): number | undefined {
  const e = error as { retryAfterMs?: unknown; retryAfterSeconds?: unknown } | null;
  if (typeof e?.retryAfterMs === "number" && e.retryAfterMs > 0) return e.retryAfterMs;
  if (typeof e?.retryAfterSeconds === "number" && e.retryAfterSeconds > 0) return e.retryAfterSeconds * 1000;
  return undefined;
}

export class AiGateway {
  private readonly provider: AIProvider;
  private readonly config: GatewayConfig;
  private readonly limits: GatewayLimits;
  private readonly clock: () => number;
  private readonly log: (event: string) => void;
  private readonly ledger: DailyLedger;
  private readonly budgetUsd: number;

  private killed: boolean;
  private readonly ownerInFlight = new Set<string>();
  private readonly ownerBurst = new Map<string, Entry[]>();
  private readonly ipBurst = new Map<string, Entry[]>();
  private globalInFlight = 0;
  private readonly rateStamps: number[] = [];
  private readonly queue: Waiter[] = [];
  private pumpTimer: ReturnType<typeof setTimeout> | undefined;
  private reservedCostUsd = 0;
  private consecutiveFailures = 0;
  private breakerOpenUntil = 0;
  /**
   * A configuration failure the service confirmed (rejected credentials, or an unknown model). While it
   * holds, AI is reported unavailable and calls get the same answer without contacting the service. It ends
   * when the credentials change (another fingerprint) or after breakerMaxBackoffMs, when one real request
   * may test the configuration again. Not part of the breaker: it never counts as an outage.
   */
  private configHold: { kind: GatewayFailureKind; fingerprint: string | undefined; until: number } | null = null;
  private readonly cache = new Map<string, { result: ProviderResult; expires: number }>();

  constructor(options: AiGatewayOptions) {
    this.provider = options.provider;
    this.config = options.config ?? resolveGatewayConfig();
    this.limits = { ...defaultLimits(this.config.mode), ...(options.limits ?? {}) };
    this.clock = options.clock ?? Date.now;
    this.log = options.log ?? (() => {});
    this.killed = !this.config.aiEnabled;
    this.budgetUsd = this.config.dailyBudgetUsd ?? Number.POSITIVE_INFINITY;
    if (options.ledgerDir) assertNotProtected([options.ledgerDir], defaultProtectedDirs());
    this.ledger = new DailyLedger(options.ledgerDir, this.clock, {
      onEvent: (event) => this.log(event),
      failureThreshold: this.limits.ledgerFailureThreshold,
      probeBackoffMs: this.limits.ledgerProbeBackoffMs,
      write: options.ledgerWriter,
    });
  }

  // ---- public surface ------------------------------------------------------

  setKillSwitch(on: boolean): void {
    this.killed = on;
    this.log(on ? "gateway:kill-on" : "gateway:kill-off");
  }

  /** Current pressure step. Internal use (and the status route in T12.3 via `available()`). */
  pressure(): PressureStep {
    if (this.killed) return "paused";
    if (this.ledger.isPersistencePaused()) return "paused";
    const day = this.ledger.today();
    if (!day) return "paused";
    if (!Number.isFinite(this.budgetUsd)) return "normal";
    const spent = day.costUsd + this.reservedCostUsd;
    if (spent >= this.budgetUsd) return "paused";
    if (spent >= this.budgetUsd * this.limits.conservingAt) return "conserving";
    return "normal";
  }

  /** For GET /api/ai/status: availability and a coarse hint only. */
  available(): { available: true } | { available: false; try: "soon" | "later" } {
    this.ledger.maybeProbe();
    // No credentials: no call can succeed. A local check; the service is not contacted.
    if (this.provider.isConfigured?.() === false) return { available: false, try: "later" };
    // Credentials (or the model) the service rejected recently: a present key is not a working key.
    if (this.activeConfigHold()) return { available: false, try: "later" };
    if (this.pressure() === "paused") return { available: false, try: "later" };
    const wait = this.breakerOpenUntil - this.clock();
    if (wait > 0) return { available: false, try: wait > this.limits.soonThresholdMs ? "later" : "soon" };
    return { available: true };
  }

  async call(owner: GatewayOwner, request: GatewayRequest): Promise<GatewayOutcome> {
    const fail = (kind: GatewayFailureKind, event: string): GatewayOutcome => {
      this.log(`gateway:${event}`);
      return { ok: false, kind, message: FRIENDLY_MESSAGES[kind] };
    };

    // 1. Admission.
    const ownerId = typeof owner?.ownerId === "string" ? owner.ownerId : "";
    const ip = typeof owner?.ip === "string" && owner.ip !== "" ? owner.ip : "unknown";
    if (ownerId === "" || ownerId.length > 256 || typeof request?.prompt !== "string" || request.prompt === "") {
      return fail("unavailable-later", "rejected-identity");
    }
    this.ledger.maybeProbe();
    const step = this.pressure();
    const cap =
      step === "conserving"
        ? Math.floor(this.limits.promptCapChars * this.limits.conservingCapFactor)
        : this.limits.promptCapChars;
    if (request.prompt.length > cap) return fail("too-large", "rejected-size");

    // 2. Kill switch, hard budget, ledger health, breaker.
    if (step === "paused") return fail("unavailable-later", "paused");
    const breakerWait = this.breakerOpenUntil - this.clock();
    if (breakerWait > 0) {
      return fail(breakerWait > this.limits.soonThresholdMs ? "unavailable-later" : "unavailable-soon", "breaker-open");
    }
    // A confirmed configuration failure: the same answer as last time, without sending anything.
    const hold = this.activeConfigHold();
    if (hold) return fail(hold.kind, "config-hold");

    // 3. Reuse of an identical answer (conserving only; never for a retry).
    const retry = request.purpose === "retry";
    const cacheKey = hashKey(`${ownerId}\u0000${request.prompt}`);
    if (step === "conserving" && !retry) {
      const hit = this.cache.get(cacheKey);
      if (hit && hit.expires > this.clock()) {
        this.log("gateway:reused");
        return { ok: true, result: { text: hit.result.text, usage: { inputTokens: 0, outputTokens: 0, reported: false, inputReported: false, outputReported: false } } };
      }
    }

    // 4. One in-flight request per owner.
    if (this.ownerInFlight.has(ownerId)) return fail("busy", "owner-busy");

    // 5. Fair use, backstop and budget, on the pre-call estimate.
    const estIn = Math.ceil(request.prompt.length / this.limits.charsPerToken);
    const estOut = step === "conserving" ? Math.ceil(this.limits.estimatedOutputTokens / 2) : this.limits.estimatedOutputTokens;
    const estTokens = estIn + estOut;
    const now = this.clock();
    if (this.ledger.ownerTokens(ownerId) + estTokens > this.limits.ownerDailyTokens) {
      return fail("unavailable-later", "owner-daily");
    }
    if (this.windowSum(this.ownerBurst, ownerId, now, this.limits.ownerBurstWindowMs) + estTokens > this.limits.ownerBurstTokens) {
      return fail("unavailable-soon", "owner-burst");
    }
    if (this.windowSum(this.ipBurst, ip, now, this.limits.ipBurstWindowMs) + estTokens > this.limits.ipBurstTokens) {
      return fail("unavailable-soon", "ip-backstop");
    }
    const estCost = this.costOf(estIn, estOut);
    const day = this.ledger.today();
    if (!day) return fail("unavailable-later", "ledger-unavailable");
    if (day.costUsd + this.reservedCostUsd + estCost > this.budgetUsd) return fail("unavailable-later", "budget");

    // 6. Reserve, then wait for a global slot.
    this.ownerInFlight.add(ownerId);
    this.reservedCostUsd += estCost;
    const ownerEntry: Entry = { t: now, tokens: estTokens };
    const ipEntry: Entry = { t: now, tokens: estTokens };
    this.push(this.ownerBurst, ownerId, ownerEntry);
    this.push(this.ipBurst, ip, ipEntry);

    let slotHeld = false;
    // Each permitted retry reserves one more request's estimate, so calls in flight cannot together promise
    // more than the budget. Released with the call; only usage the provider reports is ever recorded.
    let retryReserved = 0;
    const permitRetry = (): boolean => {
      if (!this.permitUpstreamRetry(estCost)) return false;
      retryReserved += estCost;
      this.reservedCostUsd += estCost;
      return true;
    };
    const release = (): void => {
      this.ownerInFlight.delete(ownerId);
      this.reservedCostUsd = Math.max(0, this.reservedCostUsd - estCost - retryReserved);
      retryReserved = 0;
      if (slotHeld) {
        this.globalInFlight -= 1;
        slotHeld = false;
      }
      this.pump();
    };
    const dropReservation = (): void => {
      ownerEntry.tokens = 0;
      ipEntry.tokens = 0;
    };

    try {
      const slot = await this.acquireSlot();
      if (slot === "full") {
        dropReservation();
        return fail("busy", "queue-full");
      }
      if (slot === "timeout") {
        dropReservation();
        return fail("unavailable-soon", "queue-timeout");
      }
      slotHeld = true;
      if (this.pressure() === "paused" || this.breakerOpenUntil > this.clock()) {
        dropReservation();
        return fail("unavailable-soon", "stopped-while-queued");
      }

      // 7. The upstream call.
      const controller = new AbortController();
      const onAbort = (): void => controller.abort();
      if (request.signal?.aborted) controller.abort();
      request.signal?.addEventListener("abort", onAbort, { once: true });
      const timer = setTimeout(() => controller.abort(), this.limits.callTimeoutMs);
      // The earlier of the caller's deadline and this call's own timeout: no retry starts past either.
      const deadline = Math.min(request.deadline ?? Number.POSITIVE_INFINITY, this.clock() + this.limits.callTimeoutMs);
      try {
        const result = await generateWithUsage(this.provider, {
          prompt: request.prompt,
          signal: controller.signal,
          deadline,
          permitRetry,
        });
        this.consecutiveFailures = 0;
        // Use each reported part as is; estimate only the part the provider did not report.
        const inReported = result.usage.inputReported ?? result.usage.reported;
        const outReported = result.usage.outputReported ?? result.usage.reported;
        const inTok = inReported ? result.usage.inputTokens : estIn;
        // An unreported output is the estimate, but never below a known floor (e.g. thinking tokens).
        const outFloor = result.usage.outputMinTokens;
        const outTok = outReported
          ? result.usage.outputTokens
          : typeof outFloor === "number" && Number.isFinite(outFloor) && outFloor > 0
            ? Math.max(estOut, outFloor)
            : estOut;
        // Correct the pre-call estimate with what was actually used.
        ownerEntry.tokens = inTok + outTok;
        ipEntry.tokens = inTok + outTok;
        this.ledger.record(ownerId, inTok, outTok, this.costOf(inTok, outTok));
        if (!retry) this.remember(cacheKey, result);
        this.log("gateway:ok");
        return { ok: true, result };
      } catch (error) {
        dropReservation();
        return this.failFromUpstream(error);
      } finally {
        clearTimeout(timer);
        request.signal?.removeEventListener("abort", onAbort);
      }
    } finally {
      release();
    }
  }

  /** Same as `call` with purpose "retry": the pipeline's validation retry, billed and never reused. */
  callRetry(owner: GatewayOwner, request: Omit<GatewayRequest, "purpose">): Promise<GatewayOutcome> {
    return this.call(owner, { ...request, purpose: "retry" });
  }

  /** Provider-shaped view for one owner. Failures throw GatewayError with only the coarse kind. */
  asProvider(owner: GatewayOwner, purpose: "primary" | "retry" = "primary"): AIProvider {
    const run = async (input: GenerateInput): Promise<ProviderResult> => {
      const outcome = await this.call(owner, {
        prompt: input.prompt,
        signal: input.signal,
        ...(input.deadline !== undefined ? { deadline: input.deadline } : {}),
        purpose,
      });
      if (!outcome.ok) throw new GatewayError(outcome.kind);
      return outcome.result;
    };
    return {
      generateWithUsage: run,
      generateJson: async (input) => (await run(input)).text,
    };
  }

  /** Resolves when ledger writes have finished (tests, shutdown). */
  flush(): Promise<void> {
    return this.ledger.flush();
  }

  // ---- internals -----------------------------------------------------------

  /** The configuration hold, if it still applies. A changed key or an expired hold ends it. */
  private activeConfigHold(): { kind: GatewayFailureKind } | null {
    const hold = this.configHold;
    if (!hold) return null;
    if (this.clock() >= hold.until || this.provider.credentialFingerprint?.() !== hold.fingerprint) {
      this.configHold = null;
      this.log("gateway:config-hold-cleared");
      return null;
    }
    return hold;
  }

  /**
   * One retry of a call already in flight asks here first, so retries share the global request rate
   * (globalRequestsPerMinute counts actual upstream requests, not only calls) and the daily budget. A retry
   * is refused, never queued, when the rate window is full, when AI is paused, when the breaker is open, or
   * when the budget has no room for one more request of `estCost`. A "yes" takes a rate slot; the caller
   * then reserves `estCost` until the call ends.
   */
  private permitUpstreamRetry(estCost: number): boolean {
    const now = this.clock();
    while (this.rateStamps.length > 0 && now - this.rateStamps[0] >= RATE_WINDOW_MS) this.rateStamps.shift();
    const day = this.ledger.today();
    const noBudget = !day || day.costUsd + this.reservedCostUsd + estCost > this.budgetUsd;
    if (this.pressure() === "paused" || this.breakerOpenUntil > now || this.rateStamps.length >= this.limits.globalRequestsPerMinute || noBudget) {
      this.log("gateway:retry-refused");
      return false;
    }
    this.rateStamps.push(now);
    return true;
  }

  private costOf(inTok: number, outTok: number): number {
    return (inTok * this.limits.inputUsdPerMillion + outTok * this.limits.outputUsdPerMillion) / 1_000_000;
  }

  private push(map: Map<string, Entry[]>, key: string, entry: Entry): void {
    const list = map.get(key);
    if (list) list.push(entry);
    else map.set(key, [entry]);
  }

  private windowSum(map: Map<string, Entry[]>, key: string, now: number, windowMs: number): number {
    const list = map.get(key);
    if (!list) return 0;
    const live = list.filter((e) => now - e.t < windowMs && e.tokens > 0);
    if (live.length === 0) {
      map.delete(key);
      return 0;
    }
    if (live.length !== list.length) map.set(key, live);
    return live.reduce((sum, e) => sum + e.tokens, 0);
  }

  private remember(key: string, result: ProviderResult): void {
    if (this.cache.size >= this.limits.cacheMaxEntries) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(key, { result, expires: this.clock() + this.limits.cacheTtlMs });
  }

  private failFromUpstream(error: unknown): GatewayOutcome {
    const cls = error instanceof ProviderError ? error.errorClass : "other";
    let kind: GatewayFailureKind = "unavailable-soon";
    if (cls === "config") {
      // A configuration problem is not a service outage: it never counts toward the breaker. Rejected
      // credentials get their own message; a missing key or model keeps the "later" wording it always had.
      if (error instanceof ProviderError && error.kind === "auth") {
        kind = "misconfigured";
        this.log("gateway:upstream-auth");
      } else {
        kind = "unavailable-later";
      }
      // Confirmed by the service (not a missing key, which is checked locally): hold it for status and calls.
      if (error instanceof ProviderError && (error.kind === "auth" || error.kind === "not-found")) {
        this.configHold = { kind, fingerprint: this.provider.credentialFingerprint?.(), until: this.clock() + this.limits.breakerMaxBackoffMs };
        this.log("gateway:config-hold");
      }
    } else if (cls === "quota" || cls === "other") {
      // Upstream 429 or 5xx: count toward the breaker. Our own limits never reach here.
      this.consecutiveFailures += 1;
      const hinted = retryAfterMsOf(error);
      const overThreshold = this.consecutiveFailures - this.limits.breakerThreshold;
      let backoff: number | undefined;
      if (overThreshold >= 0) {
        backoff = Math.min(
          this.limits.breakerMaxBackoffMs,
          this.limits.breakerBaseBackoffMs * 2 ** Math.min(overThreshold, 20),
        );
      }
      if (hinted !== undefined) backoff = Math.max(backoff ?? 0, Math.min(hinted, this.limits.breakerMaxBackoffMs));
      // A used-up quota (the provider said so) will not recover in seconds: pause at once, for the longest step.
      if (error instanceof ProviderError && error.quotaExhausted) backoff = this.limits.breakerMaxBackoffMs;
      if (backoff !== undefined) {
        this.breakerOpenUntil = this.clock() + backoff;
        if (backoff > this.limits.soonThresholdMs) kind = "unavailable-later";
        this.log("gateway:breaker-open");
      }
    }
    this.log(`gateway:upstream-${cls}`);
    return { ok: false, kind, message: FRIENDLY_MESSAGES[kind] };
  }

  private canStart(): boolean {
    if (this.globalInFlight >= this.limits.maxConcurrent) return false;
    const now = this.clock();
    while (this.rateStamps.length > 0 && now - this.rateStamps[0] >= RATE_WINDOW_MS) this.rateStamps.shift();
    return this.rateStamps.length < this.limits.globalRequestsPerMinute;
  }

  private takeSlot(): void {
    this.globalInFlight += 1;
    this.rateStamps.push(this.clock());
  }

  private acquireSlot(): Promise<"ok" | "timeout" | "full"> {
    if (this.queue.length === 0 && this.canStart()) {
      this.takeSlot();
      return Promise.resolve("ok");
    }
    if (this.queue.length >= this.limits.maxQueue) return Promise.resolve("full");
    return new Promise((resolve) => {
      const waiter: Waiter = {
        resolve,
        timer: setTimeout(() => {
          const i = this.queue.indexOf(waiter);
          if (i >= 0) this.queue.splice(i, 1);
          resolve("timeout");
        }, this.limits.queueTimeoutMs),
      };
      this.queue.push(waiter);
      this.pump();
    });
  }

  private pump(): void {
    while (this.queue.length > 0 && this.canStart()) {
      const waiter = this.queue.shift() as Waiter;
      clearTimeout(waiter.timer);
      this.takeSlot();
      waiter.resolve("ok");
    }
    // Blocked by the rate cap only: wake up when the oldest stamp leaves the window.
    if (this.queue.length > 0 && this.globalInFlight < this.limits.maxConcurrent && !this.pumpTimer) {
      const delay = Math.max(1, this.rateStamps[0] + RATE_WINDOW_MS - this.clock());
      this.pumpTimer = setTimeout(() => {
        this.pumpTimer = undefined;
        this.pump();
      }, delay);
      this.pumpTimer.unref?.();
    }
  }
}

export function createAiGateway(options: AiGatewayOptions): AiGateway {
  return new AiGateway(options);
}
