/**
 * Express router for /api/auth (T13.19, design 16.3.5). Mount it BEFORE the global express.json():
 *
 *   app.use("/api/auth", createAuthRouter(omni));
 *
 * Only the routes in EXPOSED_ROUTES reach the library. Everything else under /api/auth answers
 * 404 with a fixed body, so a route added by a library upgrade or plugin is closed until it is
 * listed here. Left out on purpose:
 *   - GET /get-session and GET /list-sessions: their bodies carry the raw session token, which
 *     would defeat the httpOnly cookie. GET /me replaces get-session.
 *   - revoke-session (by token), GET reset-password/:token, delete-user, social and everything else.
 *
 * The same router answers:
 *   GET /me -> exactly { authenticated, emailVerified, email }. No session id, token or user id.
 *   200 with authenticated:false when there is no (valid) session.
 */
import type { Request, RequestHandler, Response } from "express";
import express, { Router } from "express";
import { toNodeHandler } from "better-auth/node";
import { HTTP_MESSAGES, getRequestId, requestId, requireAllowedOrigin } from "../http/hardening";
import { logEvent } from "../http/logging";
import { AUTH_BODY_LIMIT, CLIENT_IP_HEADER, IP_BACKSTOP_PATHS, RATE_LIMITED_BODY } from "./authConfig";
import type { OmniAuth } from "./auth";
import { roundRetryAfter } from "./ipBackstop";

/** "METHOD /path" below the mount point. The match is exact: no trailing slash, no case folding. */
export const EXPOSED_ROUTES: ReadonlySet<string> = new Set([
  "POST /sign-up/email",
  "POST /sign-in/email",
  "POST /sign-out",
  "GET /verify-email",
  "POST /send-verification-email",
  // T13.20. The reset link opens the SPA page /reset-password?token=, which POSTs the token
  // here. The library's GET /reset-password/:token redirect is NOT exposed (it would carry the
  // token into a redirect and needs no SPA help), so it answers 404.
  "POST /request-password-reset",
  "POST /reset-password",
  "POST /change-password",
  "POST /revoke-sessions",
  "POST /revoke-other-sessions",
]);

export const NOT_FOUND_BODY = { success: false, message: "Not found." } as const;

export type MeResponse = { authenticated: boolean; emailVerified: boolean; email: string | null };

export type AuthRouterOptions = {
  /** Largest JSON body, in bytes or body-parser units. Default AUTH_BODY_LIMIT (abuse/limits.ts bodyBytes.auth). */
  bodyLimit?: number | string;
};

export function createAuthRouter(omni: OmniAuth, options: AuthRouterOptions = {}): Router {
  const router = Router();
  const handler = toNodeHandler(omni.auth);

  // Request id (reuses the one applyHardening set), and no-store on every auth answer.
  const ensureRequestId = requestId();
  router.use((req, res, next) => {
    if (typeof res.locals.requestId === "string") next();
    else ensureRequestId(req, res, next);
  });
  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  // Origin (or Referer) must be allowed on POST, PUT, PATCH and DELETE.
  router.use(requireAllowedOrigin(omni.config.allowedOrigins));

  // Rate-limited answers become a security event (no address, no email: an IP hash only).
  router.use((req, res, next) => {
    res.on("finish", () => {
      if (res.statusCode !== 429) return;
      try {
        omni.store.recordSecurityEvent({ kind: "rate-limited", ip: req.ip });
      } catch {
        logEvent("auth.event-failed", { id: getRequestId(res) }, "error");
      }
    });
    next();
  });

  // Every 429 leaves with the same fixed body and a rounded, capped Retry-After. The library's
  // own limiter sends X-Retry-After with an exact number of seconds; that header is removed.
  router.use((_req, res, next) => {
    const original = res.writeHead.bind(res) as (...args: unknown[]) => Response;
    (res as unknown as { writeHead: (...args: unknown[]) => Response }).writeHead = (...args: unknown[]) => {
      if (args[0] === 429 || res.statusCode === 429) {
        const exact = Number(res.getHeader("x-retry-after") ?? res.getHeader("retry-after"));
        res.removeHeader("x-retry-after");
        res.setHeader("Retry-After", String(roundRetryAfter(exact)));
      }
      return original(...args);
    };
    next();
  });

  // Our own endpoint, before the allow-list so it is not forwarded to the library.
  router.get("/me", async (req: Request, res: Response) => {
    const session = await omni.getSessionForRequest(req, res);
    const body: MeResponse = session
      ? { authenticated: true, emailVerified: session.emailVerified, email: session.email }
      : { authenticated: false, emailVerified: false, email: null };
    res.json(body);
  });

  // Allow-list.
  router.use((req, res, next) => {
    if (EXPOSED_ROUTES.has(`${req.method} ${req.path}`)) next();
    else res.status(404).json(NOT_FOUND_BODY);
  });

  // Backstop per client address over all throttled endpoints (T13.21). req.ip is Express's own
  // answer: the socket address, or X-Forwarded-For only behind OMNI_TRUST_PROXY.
  router.use((req, res, next) => {
    if (req.method !== "POST" || !IP_BACKSTOP_PATHS.has(req.path)) {
      next();
      return;
    }
    const decision = omni.ipBackstop.check(req.ip);
    if (decision.allowed) {
      next();
      return;
    }
    res.status(429);
    res.setHeader("Retry-After", String(decision.retryAfterSeconds));
    res.json(RATE_LIMITED_BODY);
  });

  // Daily sign-up cap per address (T13.11). Every sign-up answered with 200 counts, new email or
  // not, so the cap cannot be used to tell registered addresses from unknown ones.
  router.use((req, res, next) => {
    if (req.method !== "POST" || req.path !== "/sign-up/email") {
      next();
      return;
    }
    const state = omni.signupCap.isFull(req.ip);
    if (state.full) {
      res.status(429);
      res.setHeader("Retry-After", String(state.retryAfterSeconds));
      res.json(RATE_LIMITED_BODY);
      return;
    }
    // Counted when the status line is written, so the next request from the client already sees it.
    const ip = req.ip;
    const original = res.writeHead.bind(res) as (...args: unknown[]) => Response;
    let counted = false;
    (res as unknown as { writeHead: (...args: unknown[]) => Response }).writeHead = (...args: unknown[]) => {
      const status = typeof args[0] === "number" ? args[0] : res.statusCode;
      if (status === 200 && !counted) {
        counted = true;
        omni.signupCap.record(ip);
      }
      return original(...args);
    };
    next();
  });

  // Small bounded JSON body, parsed here so a huge or broken body never reaches the library.
  // better-call reads a parsed req.body when the stream is already consumed.
  router.use(express.json({ limit: options.bodyLimit ?? AUTH_BODY_LIMIT }));

  const forward: RequestHandler = (req: Request, res: Response) => {
    // The rate limiter's client address: Express req.ip (socket address, or X-Forwarded-For only
    // behind OMNI_TRUST_PROXY). Always overwritten, never taken from the client.
    if (req.ip) req.headers[CLIENT_IP_HEADER] = req.ip;
    else delete req.headers[CLIENT_IP_HEADER];
    void handler(req, res).catch(() => {
      if (!res.headersSent) res.status(500).json({ success: false, message: HTTP_MESSAGES.internal });
    });
  };
  router.all("/*splat", forward);

  // Anything the allow-list let through that has no route above cannot happen; keep a 404 anyway.
  router.use((_req, res) => {
    res.status(404).json(NOT_FOUND_BODY);
  });

  return router;
}
