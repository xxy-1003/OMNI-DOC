/**
 * Global request limiter for every /api route in hosted mode (T13.11, NR15.18).
 *
 * One fixed window per client address (IPv6 grouped by /64, the address is Express req.ip so
 * X-Forwarded-For counts only behind OMNI_TRUST_PROXY). It is mounted before the origin check, the
 * owner lookup and the auth router, so a flood of unauthenticated requests costs one Map lookup.
 * The status and health routes are included on purpose.
 *
 * Over the limit: 429 with the fixed body of every other 429, no counter, and a Retry-After that
 * is rounded up to 30 s steps. In memory only: a one-minute window gains nothing from persistence.
 */
import type { RequestHandler } from "express";
import { RATE_LIMITED_BODY } from "../auth/authConfig";
import { bucketOf, roundRetryAfter } from "../auth/ipBackstop";

export type GlobalLimiterOptions = {
  windowSeconds: number;
  maxRequests: number;
  maxTrackedAddresses: number;
  /** Milliseconds since the epoch. Tests inject a clock. */
  now?: () => number;
};

type Window = { start: number; count: number };

export function createGlobalApiLimiter(options: GlobalLimiterOptions): RequestHandler {
  const now = options.now ?? Date.now;
  const windowMs = options.windowSeconds * 1000;
  const windows = new Map<string, Window>();

  const evict = (t: number): void => {
    if (windows.size < options.maxTrackedAddresses) return;
    for (const [key, w] of windows) if (t - w.start >= windowMs) windows.delete(key);
    // Still full: drop the oldest windows (Map iterates in insertion order).
    for (const key of windows.keys()) {
      if (windows.size < options.maxTrackedAddresses) break;
      windows.delete(key);
    }
  };

  return (req, res, next) => {
    const t = now();
    const key = bucketOf(req.ip);
    let w = windows.get(key);
    if (!w || t - w.start >= windowMs) {
      if (!w) evict(t);
      windows.delete(key); // re-insert: insertion order stays oldest-first
      w = { start: t, count: 0 };
      windows.set(key, w);
    }
    if (w.count >= options.maxRequests) {
      res.status(429);
      res.setHeader("Retry-After", String(roundRetryAfter((w.start + windowMs - t) / 1000)));
      res.json(RATE_LIMITED_BODY);
      return;
    }
    w.count += 1;
    next();
  };
}
