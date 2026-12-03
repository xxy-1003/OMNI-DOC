/**
 * One shared mapping from gateway failures to HTTP responses (design §16.12).
 * Used by chat, generate and edit. Only the five coarse kinds exist here, with
 * fixed messages: no numbers, limits, quota or model names ever appear.
 */
import type { Response } from "express";
import { FRIENDLY_MESSAGES, GatewayError, type GatewayFailureKind } from "./aiGateway";

/** `misconfigured` means the service rejected our credentials (a setup problem, not an outage). */
export const GATEWAY_STATUS: Record<GatewayFailureKind, 503 | 429 | 413> = {
  "unavailable-soon": 503,
  "unavailable-later": 503,
  "too-large": 413,
  busy: 429,
  misconfigured: 503,
};

export const GATEWAY_CODES: Record<GatewayFailureKind, string> = {
  "unavailable-soon": "ai-unavailable-soon",
  "unavailable-later": "ai-unavailable-later",
  "too-large": "ai-too-large",
  busy: "ai-busy",
  misconfigured: "ai-misconfigured",
};

export interface FriendlyFailure {
  status: 503 | 429 | 413;
  message: string;
  code: string;
}

/** Returns the friendly failure for a GatewayError, or null for any other error. */
export function mapGatewayError(error: unknown): FriendlyFailure | null {
  if (!(error instanceof GatewayError)) return null;
  const kind = error.kind;
  if (!(kind in GATEWAY_STATUS)) return null;
  return { status: GATEWAY_STATUS[kind], message: FRIENDLY_MESSAGES[kind], code: GATEWAY_CODES[kind] };
}

/** Sends the friendly response when `error` is a GatewayError. Returns whether it did. */
export function sendGatewayError(res: Response, error: unknown, extra: Record<string, unknown> = {}): boolean {
  const failure = mapGatewayError(error);
  if (!failure) return false;
  res.status(failure.status).json({ success: false, ...extra, message: failure.message, code: failure.code });
  return true;
}
