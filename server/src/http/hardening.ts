/**
 * HTTP hardening for hosted mode (design 16.2, 16.3.5; NR15.2, NR15.18, NR15.25, NR15.31).
 *
 * Local and sandbox mode keep today's behaviour: the open cors(), no origin check, no extra
 * headers beyond three harmless ones, the default JSON body limit. Everything strict is
 * hosted-only and takes its settings from HostedConfig.
 *
 * Nothing here reads a cookie, an email or a secret. Nothing here logs a header or a body.
 */
import { randomUUID } from "node:crypto";
import cors from "cors";
import type { ErrorRequestHandler, Express, NextFunction, RequestHandler, Response } from "express";
import type { OmniRuntimeConfig } from "../hostedConfig";
import { logEvent, redactText } from "./logging";

/** Generic client-facing bodies. They never carry internals. */
export const HTTP_MESSAGES = {
  forbidden: "This request was not allowed.",
  tooLarge: "The request is too large.",
  badJson: "The request body is not valid JSON.",
  internal: "Something went wrong.",
} as const;

/* ------------------------------------------------------------------ body size caps (8) */

/** Express's own default, kept for local and sandbox mode so nothing changes there. */
export const LOCAL_JSON_LIMIT = "100kb";
/** Hosted general JSON limit. */
export const HOSTED_JSON_LIMIT = "1mb";
/** Larger limit reserved for the import route (later task). Not used by any route yet. */
export const HOSTED_IMPORT_JSON_LIMIT = "5mb";

export function generalJsonLimit(runtime: OmniRuntimeConfig): string {
  return runtime.mode === "hosted" ? HOSTED_JSON_LIMIT : LOCAL_JSON_LIMIT;
}

/* ------------------------------------------------------------------ CORS (1) */

const CORS_METHODS = "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS";
const CORS_HEADERS = "Content-Type, X-Request-Id";
const CORS_MAX_AGE_SECONDS = "600";

/**
 * Exact-match origin allow-list. An allowed origin gets Access-Control-Allow-Origin (that origin,
 * never "*") and Allow-Credentials. Any other origin gets no CORS header at all. Preflight is
 * answered here. Vary: Origin is always set so caches do not mix the answers.
 */
export function hostedCors(allowedOrigins: readonly string[]): RequestHandler {
  const allowed = new Set(allowedOrigins);
  return (req, res, next) => {
    res.vary("Origin");
    const origin = req.headers.origin;
    const isAllowed = typeof origin === "string" && allowed.has(origin);
    if (isAllowed) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Credentials", "true");
    }
    const isPreflight = req.method === "OPTIONS" && req.headers["access-control-request-method"] !== undefined;
    if (isPreflight) {
      if (isAllowed) {
        res.setHeader("Access-Control-Allow-Methods", CORS_METHODS);
        res.setHeader("Access-Control-Allow-Headers", CORS_HEADERS);
        res.setHeader("Access-Control-Max-Age", CORS_MAX_AGE_SECONDS);
      }
      res.status(204).end();
      return;
    }
    next();
  };
}

/** The CORS middleware for this runtime: the open cors() in local/sandbox, the allow-list when hosted. */
export function corsFor(runtime: OmniRuntimeConfig): RequestHandler {
  return runtime.mode === "hosted" ? hostedCors(runtime.allowedOrigins) : cors();
}

/* ------------------------------------------------------------------ origin check (2) */

const STATE_CHANGING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function originOfReferer(referer: string): string | null {
  try {
    const url = new URL(referer);
    return url.origin === "null" ? null : url.origin;
  } catch {
    return null;
  }
}

/**
 * CSRF defence in depth next to SameSite=Lax (16.3.5). For POST, PUT, PATCH and DELETE the Origin
 * header (or, when it is absent, the Referer's origin) must be in the allow-list. Otherwise: 403
 * with a generic body. GET, HEAD and OPTIONS are exempt. T13.2 mounts this on the auth and API
 * routes in hosted mode.
 */
export function requireAllowedOrigin(allowedOrigins: readonly string[]): RequestHandler {
  const allowed = new Set(allowedOrigins);
  return (req, res, next) => {
    if (!STATE_CHANGING.has(req.method)) {
      next();
      return;
    }
    const origin = req.headers.origin;
    let seen: string | null = null;
    if (typeof origin === "string") seen = origin;
    else if (typeof req.headers.referer === "string") seen = originOfReferer(req.headers.referer);
    if (seen !== null && allowed.has(seen)) {
      next();
      return;
    }
    res.status(403).json({ success: false, message: HTTP_MESSAGES.forbidden });
  };
}

/** Origin check for this runtime: active when hosted, a pass-through otherwise. */
export function originCheckFor(runtime: OmniRuntimeConfig): RequestHandler {
  return runtime.mode === "hosted" ? requireAllowedOrigin(runtime.allowedOrigins) : (_req, _res, next) => next();
}

/* ------------------------------------------------------------------ security headers (3) */

/**
 * Content-Security-Policy for the built SPA. The Vite build (checked in dist/index.html) has one
 * module script and one stylesheet, both same-origin files, and no inline script or style, so
 * 'unsafe-inline' is not needed. React sets style props through the CSSOM, which CSP allows.
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

export const STRICT_TRANSPORT_SECURITY = "max-age=31536000; includeSubDomains";
export const PERMISSIONS_POLICY = "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()";

/**
 * Hosted: the full set. Local and sandbox: only nosniff and Referrer-Policy, which cannot break
 * Vite dev, the sandbox web ports or tests. X-Powered-By is removed in every mode.
 */
export function securityHeaders(runtime: OmniRuntimeConfig): RequestHandler {
  const hosted = runtime.mode === "hosted";
  return (_req, res, next) => {
    res.removeHeader("X-Powered-By");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    if (hosted) {
      res.setHeader("Content-Security-Policy", CONTENT_SECURITY_POLICY);
      res.setHeader("Strict-Transport-Security", STRICT_TRANSPORT_SECURITY);
      res.setHeader("Permissions-Policy", PERMISSIONS_POLICY);
      res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
      res.setHeader("X-Frame-Options", "DENY");
    }
    next();
  };
}

/** Cache-Control: no-store on /api responses. Hosted only. Mount with app.use("/api", ...). */
export function apiNoStore(runtime: OmniRuntimeConfig): RequestHandler {
  const hosted = runtime.mode === "hosted";
  return (_req, res, next) => {
    if (hosted) res.setHeader("Cache-Control", "no-store");
    next();
  };
}

/* ------------------------------------------------------------------ request ids (5) */

const REQUEST_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** An inbound id is accepted only if it is 1 to 64 characters of [A-Za-z0-9_-]. Otherwise ignored. */
export function acceptableRequestId(value: unknown): value is string {
  return typeof value === "string" && REQUEST_ID_RE.test(value);
}

/** Sets res.locals.requestId and the X-Request-Id response header. */
export function requestId(): RequestHandler {
  return (req, res, next) => {
    const inbound = req.headers["x-request-id"];
    const id = acceptableRequestId(inbound) ? inbound : randomUUID();
    res.locals.requestId = id;
    res.setHeader("X-Request-Id", id);
    next();
  };
}

export function getRequestId(res: Pick<Response, "locals">): string {
  const id: unknown = res.locals?.requestId;
  return typeof id === "string" ? id : "unknown";
}

/* ------------------------------------------------------------------ request log (6) */

/**
 * One redacted log line per finished request: id, method, path WITHOUT the query string, status,
 * duration. No header, no cookie, no body, no client address.
 */
export function requestLogger(
  write: (type: string, fields: Record<string, unknown>) => void = (type, fields) => logEvent(type, fields),
): RequestHandler {
  return (req, res, next) => {
    const start = Date.now();
    res.on("finish", () => {
      const path = (req.originalUrl ?? req.url).split("?")[0] ?? "";
      write("request", {
        id: getRequestId(res),
        method: req.method,
        path: redactText(path),
        status: res.statusCode,
        ms: Date.now() - start,
      });
    });
    next();
  };
}

/* ------------------------------------------------------------------ generic errors (8) */

/**
 * Final error handler (hosted): 413 for an oversized body, 400 for malformed JSON, 500 for
 * anything else, always with a fixed body. The error itself is never sent or logged here.
 */
export const genericErrorHandler: ErrorRequestHandler = (err, _req, res, next: NextFunction) => {
  if (res.headersSent) {
    next(err);
    return;
  }
  const e = (err ?? {}) as { type?: unknown };
  if (e.type === "entity.too.large") {
    res.status(413).json({ success: false, message: HTTP_MESSAGES.tooLarge });
    return;
  }
  if (e.type === "entity.parse.failed") {
    res.status(400).json({ success: false, message: HTTP_MESSAGES.badJson });
    return;
  }
  logEvent("http-internal", { id: getRequestId(res) }, "error");
  res.status(500).json({ success: false, message: HTTP_MESSAGES.internal });
};

/* ------------------------------------------------------------------ wiring */

/**
 * Applies the app-wide parts in order: trust proxy, X-Powered-By, request id, request log (hosted),
 * security headers, CORS, /api no-store. Local and sandbox mode only get the open cors(), the id
 * and the harmless headers.
 */
export function applyHardening(app: Express, runtime: OmniRuntimeConfig): void {
  app.disable("x-powered-by");
  if (runtime.mode === "hosted") app.set("trust proxy", runtime.trustProxy);
  app.use(requestId());
  if (runtime.mode === "hosted") app.use(requestLogger());
  app.use(securityHeaders(runtime));
  app.use(corsFor(runtime));
  app.use("/api", apiNoStore(runtime));
}
