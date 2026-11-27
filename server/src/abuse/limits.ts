/**
 * Hosted abuse limits in one place (T13.11; NR15.11, NR15.14, NR15.18, NR15.27; design 16.5).
 *
 * `resolveHostedLimits(env)` returns ONE HostedLimits object. Every number below has a safe
 * default (the values the code already used, nothing changed), a validated bound and an
 * environment variable. A value outside its bound, or an inconsistent pair, makes the server
 * refuse to start with a HostedLimitsError that names the variables only, never the values.
 * Nothing in this file is ever sent to a client or written to a log.
 *
 * Layers, from the outside in (hosted mode only; local and sandbox keep their own behaviour):
 *
 *   1. api-global         every /api request, per client address, before any auth work.
 *                         OMNI_LIMIT_API_REQUESTS_PER_MINUTE (default 300). In memory: a
 *                         one-minute window, a restart losing it costs nothing.
 *   2. auth routes        library rate limit per address and path (authConfig AUTH_RATE_LIMITS),
 *                         OMNI_LIMIT_AUTH_<ROUTE>_MAX / _WINDOW_SECONDS, plus
 *   3. auth-ip-backstop   one bucket per address over sign-in, sign-up, resend, reset requests.
 *                         OMNI_LIMIT_IP_BACKSTOP_MAX / _WINDOW_SECONDS. Persisted (ip_counters).
 *   4. signup-daily       sign-ups per address and UTC day. OMNI_LIMIT_SIGNUP_PER_IP_PER_DAY
 *                         (default 10). Persisted (ip_counters).
 *   5. ai-fair-use        in the AI gateway, per account (ownerDailyTokens, ownerBurstTokens),
 *                         per address across accounts (ipBurstTokens) and for the whole server
 *                         (globalRequestsPerMinute). The defaults are today's HOSTED_LIMITS. The
 *                         proposals in cost-estimate.md section 14 are NOT approved and are not
 *                         the defaults here; the operator can set them through the variables.
 *   6. body caps          per route family (see bodyBytes). 413 with a fixed body.
 *
 * The invisible challenge for suspicious behaviour (NR15.18) is deferred. No hook exists for it.
 *
 * ROUTE_POLICIES is the table of every state-changing /api route with its body family and rate
 * classes. A test walks the real route list and fails when a route is missing from it, so a new
 * route cannot ship without a decision on both.
 */
import { AUTH_RATE_LIMITS, DEFAULT_SIGNUP_PER_IP_PER_DAY, IP_BACKSTOP, type AuthRateLimits, type IpBackstopRule } from "../auth/authConfig";
import { HOSTED_LIMITS, type GatewayLimits } from "../gateway/gatewayLimits";

/* ------------------------------------------------------------------ types */

/** The gateway values this module owns. Merged over HOSTED_LIMITS by createGateway. */
export type HostedGatewayLimits = Pick<
  GatewayLimits,
  | "ownerDailyTokens"
  | "ownerBurstTokens"
  | "ownerBurstWindowMs"
  | "ipBurstTokens"
  | "ipBurstWindowMs"
  | "globalRequestsPerMinute"
>;

export type BodyFamily = "auth" | "documents" | "ai" | "chat" | "import";

export type HostedLimits = {
  /** Library rate limits per address and auth path. */
  auth: AuthRateLimits;
  /** Per-address backstop over the throttled auth endpoints. */
  ipBackstop: IpBackstopRule;
  /** Sign-ups answered per address and UTC day. */
  signupPerIpPerDay: number;
  /** All /api routes, per address. Fixed one-minute window. */
  globalApi: { windowSeconds: number; maxRequests: number; maxTrackedAddresses: number };
  gateway: HostedGatewayLimits;
  /** Largest JSON body in bytes per route family. `import` is reserved: no route uses it yet. */
  bodyBytes: Record<BodyFamily, number>;
};

export class HostedLimitsError extends Error {
  /** Names of the offending variables. Never values. */
  readonly settings: readonly string[];
  constructor(settings: readonly string[]) {
    super(`Hosted limits are invalid. Check these settings: ${settings.join(", ")}.`);
    this.name = "HostedLimitsError";
    this.settings = settings;
  }
}

/* ------------------------------------------------------------------ defaults */

const KIB = 1024;
const MIB = 1024 * 1024;

/** authConfig AUTH_BODY_LIMIT ("16kb") and hardening HOSTED_JSON_LIMIT ("1mb") in bytes (a test keeps them in step). */
export const DEFAULT_BODY_BYTES: Readonly<Record<BodyFamily, number>> = {
  auth: 16 * KIB,
  documents: MIB,
  ai: MIB,
  chat: MIB,
  import: 5 * MIB,
};

export const DEFAULT_API_REQUESTS_PER_MINUTE = 300;
const GLOBAL_API_WINDOW_SECONDS = 60;
const GLOBAL_API_MAX_TRACKED = 10_000;

/** Defaults with nothing read from the environment. */
export function defaultHostedLimits(): HostedLimits {
  return resolveHostedLimits({});
}

/* ------------------------------------------------------------------ route policy table */

export type RateClass =
  | "api-global"
  | "ai-fair-use"
  | "auth-ip-backstop"
  | "signup-daily"
  | `auth:${keyof AuthRateLimits}`;

export type RoutePolicy = {
  method: "POST" | "PUT" | "PATCH" | "DELETE";
  /** Express route template, exactly as registered ("/api/documents/:id"). */
  path: string;
  body: BodyFamily;
  rate: readonly RateClass[];
};

const GLOBAL: readonly RateClass[] = ["api-global"];
const AI: readonly RateClass[] = ["api-global", "ai-fair-use"];

export const ROUTE_POLICIES: readonly RoutePolicy[] = [
  // Documents: body cap plus the global limit. Storage caps belong to T13.4.
  { method: "POST", path: "/api/documents", body: "documents", rate: GLOBAL },
  { method: "PUT", path: "/api/documents/:id", body: "documents", rate: GLOBAL },
  { method: "DELETE", path: "/api/documents/:id", body: "documents", rate: GLOBAL },
  { method: "POST", path: "/api/documents/:id/history/:versionId/restore", body: "documents", rate: GLOBAL },
  // AI: the gateway meters every call (per account, per address, global) on top of the global limit.
  { method: "POST", path: "/api/ai/generate", body: "ai", rate: AI },
  { method: "POST", path: "/api/ai/edit", body: "ai", rate: AI },
  { method: "POST", path: "/api/ai/chat", body: "chat", rate: AI },
  // Auth (mounted by the auth router, so not part of apiMounts; the test reads EXPOSED_ROUTES).
  { method: "POST", path: "/api/auth/sign-in/email", body: "auth", rate: ["api-global", "auth-ip-backstop", "auth:signIn"] },
  { method: "POST", path: "/api/auth/sign-up/email", body: "auth", rate: ["api-global", "auth-ip-backstop", "signup-daily", "auth:signUp"] },
  { method: "POST", path: "/api/auth/sign-out", body: "auth", rate: ["api-global", "auth:fallback"] },
  {
    method: "POST",
    path: "/api/auth/send-verification-email",
    body: "auth",
    rate: ["api-global", "auth-ip-backstop", "auth:resendVerification"],
  },
  {
    method: "POST",
    path: "/api/auth/request-password-reset",
    body: "auth",
    rate: ["api-global", "auth-ip-backstop", "auth:requestPasswordReset"],
  },
  { method: "POST", path: "/api/auth/reset-password", body: "auth", rate: ["api-global", "auth-ip-backstop", "auth:resetPassword"] },
  { method: "POST", path: "/api/auth/change-password", body: "auth", rate: ["api-global", "auth:changePassword"] },
  { method: "POST", path: "/api/auth/revoke-sessions", body: "auth", rate: ["api-global", "auth:fallback"] },
  { method: "POST", path: "/api/auth/revoke-other-sessions", body: "auth", rate: ["api-global", "auth:fallback"] },
];

export function policyFor(method: string, template: string): RoutePolicy | undefined {
  return ROUTE_POLICIES.find((p) => p.method === method.toUpperCase() && p.path === template);
}

/* ------------------------------------------------------------------ environment */

const text = (value: string | undefined): string => (value ?? "").trim();

/** Variable name part of an auth route, e.g. signIn -> SIGN_IN. */
const AUTH_ENV_NAMES: Readonly<Record<keyof AuthRateLimits, string>> = {
  fallback: "FALLBACK",
  signIn: "SIGN_IN",
  signUp: "SIGN_UP",
  resendVerification: "RESEND_VERIFICATION",
  requestPasswordReset: "REQUEST_PASSWORD_RESET",
  resetPassword: "RESET_PASSWORD",
  changePassword: "CHANGE_PASSWORD",
};

/** "1048576", "512kb", "2mb" (body-parser style, 1 kb = 1024 bytes). null when not a size. */
export function parseByteSize(value: string): number | null {
  const m = /^(\d+)\s*(b|kb|mb)?$/i.exec(value.trim());
  if (!m) return null;
  const unit = (m[2] ?? "b").toLowerCase();
  const n = Number(m[1]) * (unit === "mb" ? MIB : unit === "kb" ? KIB : 1);
  return Number.isSafeInteger(n) ? n : null;
}

export function resolveHostedLimits(env: NodeJS.ProcessEnv = process.env): HostedLimits {
  const bad: string[] = [];

  /** Whole number in [min, max]; the default when unset; the name is recorded when invalid. */
  const int = (name: string, fallback: number, min: number, max: number): number => {
    const raw = text(env[name]);
    if (raw === "") return fallback;
    const n = /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isSafeInteger(n) || n < min || n > max) {
      bad.push(name);
      return fallback;
    }
    return n;
  };
  const bytes = (name: string, fallback: number, min: number, max: number): number => {
    const raw = text(env[name]);
    if (raw === "") return fallback;
    const n = parseByteSize(raw);
    if (n === null || n < min || n > max) {
      bad.push(name);
      return fallback;
    }
    return n;
  };

  // Auth routes: a window in seconds and a request count each.
  const auth = {} as AuthRateLimits;
  for (const key of Object.keys(AUTH_RATE_LIMITS) as (keyof AuthRateLimits)[]) {
    const label = AUTH_ENV_NAMES[key];
    const base = AUTH_RATE_LIMITS[key];
    auth[key] = {
      window: int(`OMNI_LIMIT_AUTH_${label}_WINDOW_SECONDS`, base.window, 1, 86_400),
      max: int(`OMNI_LIMIT_AUTH_${label}_MAX`, base.max, 1, 100_000),
    };
  }

  const ipBackstop: IpBackstopRule = {
    ...IP_BACKSTOP,
    blockSeconds: [...IP_BACKSTOP.blockSeconds],
    windowSeconds: int("OMNI_LIMIT_IP_BACKSTOP_WINDOW_SECONDS", IP_BACKSTOP.windowSeconds, 10, 86_400),
    max: int("OMNI_LIMIT_IP_BACKSTOP_MAX", IP_BACKSTOP.max, 1, 100_000),
  };

  const gateway: HostedGatewayLimits = {
    ownerDailyTokens: int("OMNI_LIMIT_OWNER_DAILY_TOKENS", HOSTED_LIMITS.ownerDailyTokens, 1_000, 1_000_000_000),
    ownerBurstTokens: int("OMNI_LIMIT_OWNER_BURST_TOKENS", HOSTED_LIMITS.ownerBurstTokens, 1_000, 100_000_000),
    ownerBurstWindowMs: 1000 * int("OMNI_LIMIT_OWNER_BURST_WINDOW_SECONDS", HOSTED_LIMITS.ownerBurstWindowMs / 1000, 10, 3_600),
    ipBurstTokens: int("OMNI_LIMIT_IP_BURST_TOKENS", HOSTED_LIMITS.ipBurstTokens, 1_000, 1_000_000_000),
    ipBurstWindowMs: 1000 * int("OMNI_LIMIT_IP_BURST_WINDOW_SECONDS", HOSTED_LIMITS.ipBurstWindowMs / 1000, 10, 3_600),
    globalRequestsPerMinute: int("OMNI_LIMIT_GLOBAL_AI_REQUESTS_PER_MINUTE", HOSTED_LIMITS.globalRequestsPerMinute, 1, 10_000),
  };
  // The per-address backstop is looser than one account, and one burst fits in one day.
  if (gateway.ownerBurstTokens > gateway.ipBurstTokens) bad.push("OMNI_LIMIT_OWNER_BURST_TOKENS", "OMNI_LIMIT_IP_BURST_TOKENS");
  if (gateway.ownerBurstTokens > gateway.ownerDailyTokens) bad.push("OMNI_LIMIT_OWNER_BURST_TOKENS", "OMNI_LIMIT_OWNER_DAILY_TOKENS");

  // The chat cap keeps its existing variable (ASSISTANT_MAX_BODY_BYTES) unless the new one is set.
  const chatDefault = text(env.ASSISTANT_MAX_BODY_BYTES) === "" ? DEFAULT_BODY_BYTES.chat : (parseByteSize(text(env.ASSISTANT_MAX_BODY_BYTES)) ?? -1);
  if (chatDefault === -1) bad.push("ASSISTANT_MAX_BODY_BYTES");
  const bodyBytes: Record<BodyFamily, number> = {
    auth: bytes("OMNI_LIMIT_BODY_AUTH_BYTES", DEFAULT_BODY_BYTES.auth, KIB, MIB),
    documents: bytes("OMNI_LIMIT_BODY_DOCUMENTS_BYTES", DEFAULT_BODY_BYTES.documents, 16 * KIB, 50 * MIB),
    ai: bytes("OMNI_LIMIT_BODY_AI_BYTES", DEFAULT_BODY_BYTES.ai, 16 * KIB, 50 * MIB),
    chat: bytes("OMNI_LIMIT_BODY_CHAT_BYTES", chatDefault === -1 ? DEFAULT_BODY_BYTES.chat : chatDefault, 16 * KIB, 50 * MIB),
    import: bytes("OMNI_LIMIT_BODY_IMPORT_BYTES", DEFAULT_BODY_BYTES.import, 16 * KIB, 100 * MIB),
  };

  const limits: HostedLimits = {
    auth,
    ipBackstop,
    signupPerIpPerDay: int("OMNI_LIMIT_SIGNUP_PER_IP_PER_DAY", DEFAULT_SIGNUP_PER_IP_PER_DAY, 1, 10_000),
    globalApi: {
      windowSeconds: GLOBAL_API_WINDOW_SECONDS,
      maxRequests: int("OMNI_LIMIT_API_REQUESTS_PER_MINUTE", DEFAULT_API_REQUESTS_PER_MINUTE, 10, 1_000_000),
      maxTrackedAddresses: GLOBAL_API_MAX_TRACKED,
    },
    gateway,
    bodyBytes,
  };
  if (bad.length > 0) throw new HostedLimitsError([...new Set(bad)]);
  return limits;
}
