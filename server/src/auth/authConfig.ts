/**
 * Auth tuning constants in one place (T13.19, NR15.21 to NR15.27). Change a number here, not in
 * auth.ts. Times are in seconds unless the name says otherwise.
 */

export type RateRule = { window: number; max: number };

/** Per client address and path, stored in the account database (table "rateLimit"). */
export type AuthRateLimits = {
  /** Every other auth route that is exposed. */
  fallback: RateRule;
  signIn: RateRule;
  signUp: RateRule;
  resendVerification: RateRule;
  requestPasswordReset: RateRule;
  resetPassword: RateRule;
  changePassword: RateRule;
};

export const AUTH_RATE_LIMITS: Readonly<AuthRateLimits> = {
  fallback: { window: 60, max: 100 },
  signIn: { window: 10 * 60, max: 5 },
  signUp: { window: 60 * 60, max: 3 },
  resendVerification: { window: 60 * 60, max: 3 },
  requestPasswordReset: { window: 60 * 60, max: 3 },
  resetPassword: { window: 10 * 60, max: 10 },
  changePassword: { window: 10 * 60, max: 10 },
};

export type AuthLifetimes = {
  /** Idle lifetime. The session is extended on use (sliding). NR15.25 proposes 30 days. */
  sessionIdleSeconds: number;
  /** How often the sliding expiry is written back. */
  sessionUpdateAgeSeconds: number;
  /** Absolute cap from the moment of sign-in, however active the session is (F5). Proposed 90 days. */
  sessionAbsoluteSeconds: number;
  /** Sensitive actions (later: account deletion) need a sign-in at most this old. */
  sessionFreshAgeSeconds: number;
  /** Verification link lifetime, NR15.21. */
  verificationExpiresInSeconds: number;
  /** Reset link lifetime, NR15.24 (1 h). */
  resetExpiresInSeconds: number;
};

export const AUTH_LIFETIMES: Readonly<AuthLifetimes> = {
  sessionIdleSeconds: 30 * 24 * 60 * 60,
  sessionUpdateAgeSeconds: 24 * 60 * 60,
  sessionAbsoluteSeconds: 90 * 24 * 60 * 60,
  sessionFreshAgeSeconds: 15 * 60,
  verificationExpiresInSeconds: 24 * 60 * 60,
  resetExpiresInSeconds: 60 * 60,
};

/** Reset mails one account may receive per window (counted from security events). Extra requests are dropped silently. */
export const RESET_MAIL_CAP: Readonly<RateRule> = { window: 60 * 60, max: 3 };

export const MIN_PASSWORD_LENGTH = 10;
export const MAX_PASSWORD_LENGTH = 128;

/** argon2id, OWASP minimum profile: 19 MiB, 2 iterations, 1 lane. */
export const ARGON2_PARAMS = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

/** Cookie name prefix. Cookie names become "omni.session_token" or "__Secure-omni.session_token". */
export const COOKIE_PREFIX = "omni";

/**
 * Private request header that carries the client address from Express (req.ip, which honours
 * OMNI_TRUST_PROXY and nothing else) to the library's rate limiter. The router overwrites it on
 * every request, so a client cannot set it.
 */
export const CLIENT_IP_HEADER = "x-omni-client-ip";

/**
 * Per-account (and per-unknown-address) sign-in throttling, NR15.27, F2.
 *
 * Failures are counted per normalized email until a successful sign-in. From `threshold`
 * consecutive failures the address is locked. Every further failure after a lock has run out
 * locks again with the next, longer window (count = threshold uses windowsSeconds[0], count =
 * threshold + 1 uses windowsSeconds[1], and so on, capped at the last entry). While locked the
 * answer is the same 401 as for a wrong password and not even the right password is accepted.
 */
export const LOGIN_LOCKOUT = {
  threshold: 5,
  windowsSeconds: [60, 5 * 60, 15 * 60, 60 * 60],
  /** Throttle rows of unknown addresses nobody touched for this long are deleted. */
  unknownRetentionSeconds: 30 * 24 * 60 * 60,
} as const;

/**
 * Backstop per client address across every throttled auth endpoint (sign-in, sign-up, resend,
 * reset). More than `max` requests in `windowSeconds` blocks the address for the next entry of
 * `blockSeconds` (escalating while blocks repeat within `strikeMemorySeconds`, capped at the last).
 * IPv6 addresses are grouped by /64. Hosted mode keeps the counters in the account database
 * (table ip_counters, T13.11) so they survive a restart; without a store they are in memory.
 */
export const IP_BACKSTOP = {
  windowSeconds: 10 * 60,
  max: 120,
  blockSeconds: [60, 5 * 60, 15 * 60, 60 * 60],
  strikeMemorySeconds: 24 * 60 * 60,
  maxTrackedAddresses: 10_000,
} as const;
export type IpBackstopRule = {
  windowSeconds: number;
  max: number;
  blockSeconds: readonly number[];
  strikeMemorySeconds: number;
  maxTrackedAddresses: number;
};

/** Paths (below /api/auth) the backstop counts. Method is always POST. */
export const IP_BACKSTOP_PATHS: ReadonlySet<string> = new Set([
  "/sign-in/email",
  "/sign-up/email",
  "/send-verification-email",
  "/request-password-reset",
  "/reset-password",
]);

/** Fixed body of every 429 from the auth routes. No counts, no times. */
export const RATE_LIMITED_BODY = { message: "Too many requests. Please try again later." } as const;
/** Retry-After is rounded up to a multiple of this and capped, so it never shows exact counters. */
export const RETRY_AFTER_STEP_SECONDS = 30;
export const RETRY_AFTER_MAX_SECONDS = 3600;

/** Sign-ups answered per client address and UTC day (T13.11). Configurable through abuse/limits.ts. */
export const DEFAULT_SIGNUP_PER_IP_PER_DAY = 10;

/** Largest JSON body the auth routes accept. */
export const AUTH_BODY_LIMIT = "16kb";
