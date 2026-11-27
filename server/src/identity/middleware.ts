/**
 * attachOwner, requireAuth, requireVerified (design 16.3.1, NR15.4, NR15.25).
 *
 * Answers are fixed generic bodies. They never say whether an account exists and never carry an
 * id, an email or a reason beyond "sign in" / "verify your email". Any resolver error fails
 * closed: the request is treated as signed out.
 */
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { logEvent } from "../http/logging";
import { getRequestId } from "../http/hardening";
import type { OwnerResolver } from "./ownerIdentity";

export const SIGN_IN_REQUIRED = { error: "Sign in required" } as const;
export const VERIFY_EMAIL_FIRST = { error: "Verify your email first" } as const;

/** Resolves the owner once and stores it on req.owner (null when signed out or on any error). */
export function attachOwner(resolver: OwnerResolver): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      req.owner = await resolver.resolveOwner(req, res);
    } catch {
      req.owner = null;
      logEvent("owner-resolve-failed", { id: getRequestId(res) }, "error");
    }
    next();
  };
}

export const requireAuth: RequestHandler = (req, res, next) => {
  if (!req.owner) {
    res.status(401).json(SIGN_IN_REQUIRED);
    return;
  }
  next();
};

export const requireVerified: RequestHandler = (req, res, next) => {
  if (!req.owner) {
    res.status(401).json(SIGN_IN_REQUIRED);
    return;
  }
  if (!req.owner.verified) {
    res.status(403).json(VERIFY_EMAIL_FIRST);
    return;
  }
  next();
};

/**
 * Routes under /api that need no sign-in. Everything else under /api is closed by default.
 * Matching is exact and case-sensitive, so a differently written path is simply not public.
 */
export const PUBLIC_API_ROUTES: ReadonlySet<string> = new Set(["GET /api/health", "HEAD /api/health", "GET /api/ai/status", "HEAD /api/ai/status"]);
export const PUBLIC_API_PREFIXES: readonly string[] = ["/api/auth"];

export function isPublicApiRoute(method: string, fullPath: string): boolean {
  if (PUBLIC_API_ROUTES.has(`${method} ${fullPath}`)) return true;
  return PUBLIC_API_PREFIXES.some((p) => fullPath === p || fullPath.startsWith(`${p}/`));
}

/** Runs `inner` for every request except the public routes. Mount it on "/api". */
export function exceptPublic(inner: RequestHandler): RequestHandler {
  return (req, res, next) => {
    const fullPath = (req.baseUrl + req.path).split("?")[0] ?? "";
    if (isPublicApiRoute(req.method, fullPath)) {
      next();
      return;
    }
    inner(req, res, next);
  };
}
