/**
 * Gateway limits (design §16.5). All values are provisional and stay on the
 * server. Nothing in this file is ever returned to a client or logged.
 */
import type { OmniMode } from "../config";

export interface GatewayLimits {
  /** Prompt size cap in characters (normal pressure). */
  promptCapChars: number;
  /** Factor applied to the prompt cap while conserving. */
  conservingCapFactor: number;
  /** Rough characters per token for the pre-call estimate. */
  charsPerToken: number;
  /** Output tokens assumed before the call. */
  estimatedOutputTokens: number;

  ownerBurstTokens: number;
  ownerBurstWindowMs: number;
  ownerDailyTokens: number;
  ipBurstTokens: number;
  ipBurstWindowMs: number;

  globalRequestsPerMinute: number;
  maxConcurrent: number;
  maxQueue: number;
  queueTimeoutMs: number;
  callTimeoutMs: number;

  /** Fraction of the daily budget at which pressure becomes "conserving". */
  conservingAt: number;
  cacheTtlMs: number;
  cacheMaxEntries: number;

  breakerThreshold: number;
  breakerBaseBackoffMs: number;
  breakerMaxBackoffMs: number;
  /** A back-off longer than this is reported as "later" instead of "soon". */
  soonThresholdMs: number;

  /** Consecutive ledger write failures that pause the gateway (fail closed, T13.15). */
  ledgerFailureThreshold: number;
  /** While paused for ledger failures, the minimum gap between probe writes. */
  ledgerProbeBackoffMs: number;

  /** USD per million tokens, used only for the internal spend estimate. */
  inputUsdPerMillion: number;
  outputUsdPerMillion: number;
}

const COMMON = {
  conservingCapFactor: 0.5,
  charsPerToken: 4,
  conservingAt: 0.8,
  cacheTtlMs: 10 * 60_000,
  cacheMaxEntries: 200,
  breakerThreshold: 3,
  breakerBaseBackoffMs: 30_000,
  breakerMaxBackoffMs: 15 * 60_000,
  soonThresholdMs: 5 * 60_000,
  ledgerFailureThreshold: 3,
  ledgerProbeBackoffMs: 30_000,
  // Official standard-tier prices for the configured model (checked 2026-11-26).
  inputUsdPerMillion: 0.3,
  outputUsdPerMillion: 2.5,
  callTimeoutMs: 120_000,
};

export const LOCAL_LIMITS: GatewayLimits = {
  ...COMMON,
  promptCapChars: 200_000,
  estimatedOutputTokens: 8_192,
  ownerBurstTokens: 50_000_000,
  ownerBurstWindowMs: 60_000,
  ownerDailyTokens: 5_000_000_000,
  ipBurstTokens: 100_000_000,
  ipBurstWindowMs: 60_000,
  globalRequestsPerMinute: 100_000,
  maxConcurrent: 64,
  maxQueue: 256,
  queueTimeoutMs: 60_000,
};

export const HOSTED_LIMITS: GatewayLimits = {
  ...COMMON,
  promptCapChars: 60_000,
  estimatedOutputTokens: 4_096,
  ownerBurstTokens: 60_000,
  ownerBurstWindowMs: 60_000,
  ownerDailyTokens: 600_000,
  ipBurstTokens: 240_000,
  ipBurstWindowMs: 60_000,
  globalRequestsPerMinute: 60,
  maxConcurrent: 4,
  maxQueue: 20,
  queueTimeoutMs: 20_000,
};

export function defaultLimits(mode: OmniMode): GatewayLimits {
  return mode === "hosted" ? { ...HOSTED_LIMITS } : { ...LOCAL_LIMITS };
}
