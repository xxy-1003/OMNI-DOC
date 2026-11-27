/**
 * Hosted authentication on Better Auth 1.7.28 (T13.19; decision record T13.16; design 16.3).
 *
 * createAuth({ store, config, emailSender }) returns the configured library instance plus the few
 * helpers the rest of the server needs. Nothing here runs in local or sandbox mode.
 *
 * Decisions that differ from the plain library defaults (each is covered by a test):
 *  - Schema: the tables come from our versioned migration (0001_init.sql). The library never
 *    migrates. assertSchemaCompatible() asks getMigrations() what it would still create or add
 *    and refuses to start when that is not empty (F8).
 *  - requireEmailVerification is FALSE on purpose. With it true the library refuses to sign an
 *    unverified account in, but the design (16.3.7) lets an unverified user sign in to a "check
 *    your email" screen and resend the mail. Verification is enforced by requireVerified (T13.2)
 *    on workspace and AI routes. The uniform answer for sign-up on an existing email, which the
 *    library ties to that flag, is kept through autoSignIn: false (same code path, sign-up.mjs).
 *  - autoSignIn is false and autoSignInAfterVerification is false. Registering and opening a
 *    link never creates a session. A mail link opened in another browser, or replayed, only
 *    confirms the address. The user then signs in with the password.
 *  - The verification link is a signed, expiring token (24 h) that the library does not store.
 *    It is idempotent, not single-use (F1, open decision). The verification table holds nothing
 *    for it, so there is no raw token at rest. storeIdentifier: "hashed" protects reset tokens
 *    from T13.20.
 *  - Mail goes out through sendNoThrow and is NOT awaited, so response time and shape never
 *    depend on delivery or on whether the address is known (F4).
 *  - The client address for the rate limiter comes from Express req.ip through a private header
 *    (CLIENT_IP_HEADER), so X-Forwarded-For counts only when OMNI_TRUST_PROXY says so (F3).
 *  - Success bodies of sign-up and sign-in are replaced by { success: true }. The library
 *    would return the session token in the body, which would make the httpOnly cookie pointless,
 *    and the new user's id.
 *  - Absolute 90 day session cap (F5): session.absoluteExpiresAt is set when the session is
 *    created. getSessionForRequest() refuses and deletes a session past it.
 *  - Cookie names are "omni.session_token" (prefix "omni"), "__Secure-" in front when Secure.
 */
import type { IncomingHttpHeaders, ServerResponse } from "node:http";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { APIError, createAuthMiddleware, isAPIError } from "better-auth/api";
import { getMigrations } from "better-auth/db/migration";
import { fromNodeHeaders } from "better-auth/node";
import { hash as argonHash, verify as argonVerify } from "@node-rs/argon2";
import { sendNoThrow } from "../email/sendNoThrow";
import type { EmailSender } from "../email/sender";
import { passwordChangedEmail, passwordResetEmail, verificationEmail } from "../email/templates";
import type { HostedConfig } from "../hostedConfig";
import { logEvent, redactError, redactText } from "../http/logging";
import { generateAccountId, normalizeEmail, type AccountStore } from "./accountStore";
import {
  ARGON2_PARAMS,
  AUTH_LIFETIMES,
  AUTH_RATE_LIMITS,
  CLIENT_IP_HEADER,
  COOKIE_PREFIX,
  DEFAULT_SIGNUP_PER_IP_PER_DAY,
  LOGIN_LOCKOUT,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  RESET_MAIL_CAP,
  type AuthLifetimes,
  type AuthRateLimits,
  type IpBackstopRule,
} from "./authConfig";
import { isCommonPassword } from "./commonPasswords";
import { createIpBackstop, type IpBackstop } from "./ipBackstop";
import { createLoginThrottle, type LockoutPolicy } from "./loginThrottle";
import { createSignupCap, type SignupCap } from "./signupCap";

/* ------------------------------------------------------------------ password policy */

export const PASSWORD_REJECTED_MESSAGE = "Choose a different password. This one is too easy to guess.";
export const PASSWORD_UNCHANGED_MESSAGE = "Choose a different password. The new one must differ from the current one.";
export const REGISTRATION_CLOSED_MESSAGE = "Registration is closed.";

/** Routes whose body carries a new password (reset and change are exposed from T13.20). */
const PASSWORD_FIELD_BY_PATH: Readonly<Record<string, "password" | "newPassword">> = {
  "/sign-up/email": "password",
  "/reset-password": "newPassword",
  "/change-password": "newPassword",
};

/** Routes whose body carries an email that must be normalized before the library sees it. */
const EMAIL_PATHS = new Set(["/sign-up/email", "/sign-in/email", "/send-verification-email", "/request-password-reset"]);

/** True when the password may not be used: common, or equal to the email (or its local part). */
export function isDisallowedPassword(password: string, email: unknown): boolean {
  if (isCommonPassword(password)) return true;
  if (typeof email === "string") {
    const normalized = normalizeEmail(email);
    const local = normalized.split("@")[0] ?? "";
    const lowered = password.normalize("NFKC").toLowerCase();
    if (lowered === normalized || (local !== "" && lowered === local)) return true;
  }
  return false;
}

/* ------------------------------------------------------------------ types */

export type SessionInfo = {
  accountId: string;
  email: string;
  emailVerified: boolean;
  sessionId: string;
};

export type CreateAuthOptions = {
  /** Open account store. Its database is the one the library uses. */
  store: AccountStore;
  config: HostedConfig;
  emailSender: EmailSender;
  now?: () => Date;
  /** Test and tuning hooks. Defaults live in authConfig.ts. */
  rateLimits?: Partial<AuthRateLimits>;
  rateLimitEnabled?: boolean;
  lifetimes?: Partial<AuthLifetimes>;
  /** Sign-in lockout policy (T13.21). Defaults: LOGIN_LOCKOUT. */
  lockout?: Partial<LockoutPolicy>;
  /** Per-address backstop over all throttled auth endpoints. Defaults: IP_BACKSTOP. */
  ipBackstop?: Partial<IpBackstopRule>;
  /** Sign-ups answered per address and UTC day (T13.11). Default: DEFAULT_SIGNUP_PER_IP_PER_DAY. */
  signupPerIpPerDay?: number;
};

export class AuthSchemaDriftError extends Error {
  readonly tables: readonly string[];
  constructor(tables: readonly string[]) {
    super(`Account database does not match what the auth library expects (${tables.join(", ")}). Refusing to start.`);
    this.name = "AuthSchemaDriftError";
    this.tables = tables;
  }
}

type SessionLike = { token: string; createdAt: Date | string; absoluteExpiresAt?: Date | string | null };

export type OmniAuth = {
  /** The Better Auth instance (for toNodeHandler and the exposed routes). */
  readonly auth: ReturnType<typeof betterAuth>;
  readonly store: AccountStore;
  readonly config: HostedConfig;
  /**
   * The session of a request, or null. Checks the 90 day cap (deleting a session that passed it).
   * With `res` the refreshed cookie of a sliding session is forwarded to the client.
   * T13.2's OwnerIdentity is built on this. Never returns the token.
   */
  getSessionForRequest(req: { headers: IncomingHttpHeaders }, res?: Pick<ServerResponse, "appendHeader">): Promise<SessionInfo | null>;
  /** Throws AuthSchemaDriftError when the library expects tables or columns the migration lacks. */
  assertSchemaCompatible(): Promise<void>;
  /** Per-address backstop used by the router (T13.21). */
  readonly ipBackstop: IpBackstop;
  /** Daily sign-up cap per address, used by the router (T13.11). */
  readonly signupCap: SignupCap;
  /**
   * Operator hook (not exposed over HTTP): clears the failed-login counter and the lock of an
   * address. Takes the email, normalizes it, returns true when something was cleared.
   */
  unlockAccount(emailNormalized: string): boolean;
};

/** The one error a failed or throttled sign-in produces. Same status, code and text as the library's. */
export const INVALID_LOGIN_MESSAGE = "Invalid email or password";

/** Convenience wrapper so callers can use a plain function. */
export function getSessionForRequest(
  omni: OmniAuth,
  req: { headers: IncomingHttpHeaders },
  res?: Pick<ServerResponse, "appendHeader">
): Promise<SessionInfo | null> {
  return omni.getSessionForRequest(req, res);
}

/** Operator unlock by normalized email (T13.21). Not reachable over HTTP. */
export function unlockAccount(omni: OmniAuth, emailNormalized: string): boolean {
  return omni.unlockAccount(emailNormalized);
}

/* ------------------------------------------------------------------ factory */

function asDate(value: unknown): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === "string" || typeof value === "number") {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

function bodyOf(ctx: { body?: unknown }): Record<string, unknown> | undefined {
  const b = ctx.body;
  return b !== null && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : undefined;
}

export function createAuth(options: CreateAuthOptions): OmniAuth {
  const { store, config, emailSender } = options;
  const now = options.now ?? (() => new Date());
  const lifetimes: AuthLifetimes = { ...AUTH_LIFETIMES, ...options.lifetimes };
  const limits: AuthRateLimits = { ...AUTH_RATE_LIMITS, ...options.rateLimits };
  const throttle = createLoginThrottle({
    store,
    secret: config.authSecret,
    now,
    policy: { ...LOGIN_LOCKOUT, ...options.lockout },
  });
  // Persisted in the account database (migration 0003): a restart does not reset the counters.
  const ipBackstop = createIpBackstop({ now, rule: options.ipBackstop, persistence: { store, secret: config.authSecret } });
  const signupCap = createSignupCap({
    store,
    secret: config.authSecret,
    perDay: options.signupPerIpPerDay ?? DEFAULT_SIGNUP_PER_IP_PER_DAY,
    now,
  });
  const insecureHttp = config.allowInsecureLocalhost && new URL(config.publicBaseUrl).protocol !== "https:";
  // Hosted mode always sets Secure. Plain http is only possible for localhost tests/dev, and only
  // when the operator explicitly allowed it (hostedConfig refuses http otherwise).
  const secure = !insecureHttp;

  const safeEvent = (event: Parameters<AccountStore["recordSecurityEvent"]>[0]): void => {
    try {
      store.recordSecurityEvent(event);
    } catch (error) {
      logEvent("auth.event-failed", { error: redactError(error) }, "error");
    }
  };
  const clientIp = (headers: Headers | undefined): string | undefined => headers?.get(CLIENT_IP_HEADER) ?? undefined;
  /** Password-changed notice (reset completed or change-password). Not awaited, never throws. */
  const sendPasswordChangedNotice = (to: string): void => {
    const mail = passwordChangedEmail({ publicBaseUrl: config.publicBaseUrl, allowInsecureLocalhost: config.allowInsecureLocalhost });
    void sendNoThrow(emailSender, { to, tag: "password-changed", ...mail });
  };

  const authOptions = {
    appName: "Omni-Doc",
    baseURL: config.publicBaseUrl,
    secret: config.authSecret,
    database: store.db,
    trustedOrigins: [...config.allowedOrigins],
    telemetry: { enabled: false },
    // Errors only, through our redactor. The library's own messages and arguments are not trusted
    // to be free of addresses or tokens, so only a redacted message and error name are written.
    logger: {
      level: "error" as const,
      log: (level: string, message: string, ...args: unknown[]) => {
        const detail = args.length > 0 ? redactError(args[0]) : "";
        logEvent("auth.library", { level, message: `${redactText(String(message))}${detail ? ` ${detail}` : ""}` }, "error");
      },
    },
    // The router's own error logging prints the raw message through the library's default
    // console logger. Take it over: client errors (4xx) are normal and are counted as security
    // events instead; anything else is logged once, redacted.
    onAPIError: {
      onError: (error: unknown) => {
        const status = (error as { statusCode?: unknown } | null)?.statusCode;
        if (typeof status === "number" && status < 500) return;
        logEvent("auth.api-error", { error: redactError(error) }, "error");
      },
    },
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: false, // see the file header
      autoSignIn: false,
      minPasswordLength: MIN_PASSWORD_LENGTH,
      maxPasswordLength: MAX_PASSWORD_LENGTH,
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: lifetimes.resetExpiresInSeconds,
      // T13.20. Not awaited and no delivery detail in the answer. A known account over the hourly
      // mail cap gets the same answer, the mail is dropped silently.
      sendResetPassword: async ({ user, token }: { user: { id: string; email: string }; token: string }) => {
        const since = new Date(now().getTime() - RESET_MAIL_CAP.window * 1000).toISOString();
        const sent = (
          store.db
            .prepare(`SELECT COUNT(*) AS n FROM security_events WHERE accountId = ? AND kind = 'password-reset-requested' AND createdAt >= ?`)
            .get(user.id, since) as { n: number }
        ).n;
        if (sent >= RESET_MAIL_CAP.max) return;
        safeEvent({ accountId: user.id, kind: "password-reset-requested" });
        const mail = passwordResetEmail({
          publicBaseUrl: config.publicBaseUrl,
          token,
          expiryHours: lifetimes.resetExpiresInSeconds / 3600,
          allowInsecureLocalhost: config.allowInsecureLocalhost,
        });
        void sendNoThrow(emailSender, { to: user.email, tag: "password-reset", ...mail });
      },
      onPasswordReset: async ({ user }: { user: { id: string; email: string } }) => {
        safeEvent({ accountId: user.id, kind: "password-reset-completed" });
        sendPasswordChangedNotice(user.email);
      },
      password: {
        hash: (password: string) => argonHash(password, { algorithm: 2, ...ARGON2_PARAMS }),
        verify: async ({ hash, password }: { hash: string; password: string }) => {
          try {
            return await argonVerify(hash, password);
          } catch {
            return false; // a malformed stored hash never signs anyone in
          }
        },
      },
    },
    emailVerification: {
      expiresIn: lifetimes.verificationExpiresInSeconds,
      sendOnSignUp: true,
      autoSignInAfterVerification: false,
      sendVerificationEmail: async ({ user, token }: { user: { email: string }; token: string }) => {
        // Not awaited: the HTTP response must not wait for, or reveal, delivery (F4).
        const mail = verificationEmail({
          publicBaseUrl: config.publicBaseUrl,
          token,
          expiryHours: lifetimes.verificationExpiresInSeconds / 3600,
          allowInsecureLocalhost: config.allowInsecureLocalhost,
        });
        void sendNoThrow(emailSender, { to: user.email, tag: "verification", ...mail });
      },
      afterEmailVerification: async (user: { id: string }) => {
        safeEvent({ accountId: user.id, kind: "email-verified" });
      },
    },
    verification: { storeIdentifier: "hashed" as const },
    session: {
      expiresIn: lifetimes.sessionIdleSeconds,
      updateAge: lifetimes.sessionUpdateAgeSeconds,
      freshAge: lifetimes.sessionFreshAgeSeconds,
      cookieCache: { enabled: false },
      additionalFields: {
        absoluteExpiresAt: { type: "date" as const, required: false, input: false },
      },
    },
    advanced: {
      useSecureCookies: secure,
      cookiePrefix: COOKIE_PREFIX,
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax" as const, secure, path: "/" },
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
      database: {
        // Random UUIDv4 for every table. Users get exactly generateAccountId() (the opaque account
        // id used as ownerId). The tables have no database default, so `false` is not an option.
        generateId: () => generateAccountId(),
      },
    },
    rateLimit: {
      enabled: options.rateLimitEnabled ?? true,
      window: limits.fallback.window,
      max: limits.fallback.max,
      storage: "database" as const,
      customRules: {
        "/sign-in/email": limits.signIn,
        "/sign-up/email": limits.signUp,
        "/send-verification-email": limits.resendVerification,
        "/request-password-reset": limits.requestPasswordReset,
        "/reset-password": limits.resetPassword,
        "/change-password": limits.changePassword,
      },
    },
    databaseHooks: {
      user: {
        create: {
          after: async (user: { id: string }) => {
            safeEvent({ accountId: user.id, kind: "account-created" });
          },
        },
      },
      session: {
        create: {
          before: async (session: Record<string, unknown>) => ({
            data: { ...session, absoluteExpiresAt: new Date(now().getTime() + lifetimes.sessionAbsoluteSeconds * 1000) },
          }),
        },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        const body = bodyOf(ctx);
        // Closed state (OMNI_PUBLIC_RELEASE not 1): no new accounts. Existing accounts sign in.
        if (ctx.path === "/sign-up/email" && !config.publicAccess) {
          throw new APIError("FORBIDDEN", { message: REGISTRATION_CLOSED_MESSAGE, code: "REGISTRATION_CLOSED" });
        }
        if (ctx.path === "/sign-out") {
          // Same lookup the library's sign-out does, before it deletes the session.
          try {
            const sessionToken = await ctx.getSignedCookie(ctx.context.authCookies.sessionToken.name, ctx.context.secret);
            const current = sessionToken ? await ctx.context.internalAdapter.findSession(sessionToken) : null;
            if (current) safeEvent({ accountId: current.user.id, kind: "logout", ip: clientIp(ctx.request?.headers) });
          } catch {
            /* the event is best effort; sign-out itself must not fail because of it */
          }
          return;
        }
        if (!body) return;
        // Locked address (T13.21): answer exactly like a wrong password. The same amount of work
        // is done first (one argon2 hash, which is what the library does for an unknown address),
        // so neither the answer nor its timing shows the lock. The right password is not tried.
        if (ctx.path === "/sign-in/email" && typeof body.email === "string" && throttle.isLocked(body.email)) {
          await argonHash(typeof body.password === "string" ? body.password : "", { algorithm: 2, ...ARGON2_PARAMS }).catch(() => "");
          safeEvent({
            accountId: store.findByEmailNormalized(body.email)?.id ?? null,
            kind: "login-failed",
            ip: clientIp(ctx.request?.headers),
          });
          throw new APIError("UNAUTHORIZED", { message: INVALID_LOGIN_MESSAGE, code: "INVALID_EMAIL_OR_PASSWORD" });
        }
        // One normalization for storage and lookup (trim, NFKC, lowercase).
        let normalizedBody: Record<string, unknown> | undefined;
        if (EMAIL_PATHS.has(ctx.path) && typeof body.email === "string") {
          normalizedBody = { ...body, email: normalizeEmail(body.email) };
        }
        // Data minimization (NR15.30): the library wants a name, we keep none.
        if (ctx.path === "/sign-up/email") normalizedBody = { ...(normalizedBody ?? body), name: "" };
        const passwordField = PASSWORD_FIELD_BY_PATH[ctx.path];
        if (passwordField) {
          const password = body[passwordField];
          const email = normalizedBody?.email ?? body.email;
          if (typeof password === "string" && isDisallowedPassword(password, email)) {
            throw new APIError("BAD_REQUEST", { message: PASSWORD_REJECTED_MESSAGE, code: "PASSWORD_NOT_ALLOWED" });
          }
        }
        if (ctx.path === "/change-password") {
          if (typeof body.newPassword === "string" && body.newPassword === body.currentPassword) {
            throw new APIError("BAD_REQUEST", { message: PASSWORD_UNCHANGED_MESSAGE, code: "PASSWORD_NOT_ALLOWED" });
          }
          // Other devices are always signed out; the client cannot opt out. The library then
          // also issues a fresh session id for this device (rotation).
          normalizedBody = { ...(normalizedBody ?? body), revokeOtherSessions: true };
        }
        if (normalizedBody) return { context: { body: normalizedBody } };
        return;
      }),
      after: createAuthMiddleware(async (ctx) => {
        const returned: unknown = ctx.context.returned;
        const failed = isAPIError(returned) || returned instanceof Error;
        const ip = clientIp(ctx.request?.headers);
        const body = bodyOf(ctx);
        const email = typeof body?.email === "string" ? body.email : undefined;

        if (ctx.path === "/sign-in/email") {
          if (failed) {
            // Only a real credential failure (401) counts. A locked address was already answered
            // and logged in the before hook. The answer to the client is the library's generic 401
            // for known, unknown and locked addresses alike.
            const status = isAPIError(returned) ? (returned as { statusCode?: unknown }).statusCode : undefined;
            if (status !== 401 || !email) {
              safeEvent({ accountId: null, kind: "login-failed", ip });
              return;
            }
            if (throttle.isLocked(email)) return;
            const result = throttle.recordFailure(email);
            safeEvent({ accountId: result.accountId, kind: "login-failed", ip });
            if (result.lockedNow) safeEvent({ accountId: result.accountId, kind: "login-locked", ip });
            return;
          }
          const userId = ctx.context.newSession?.user.id;
          if (userId) {
            store.recordLoginSuccess(userId);
            safeEvent({ accountId: userId, kind: "login-succeeded", ip });
          }
          return ctx.json({ success: true });
        }
        if (ctx.path === "/sign-up/email" && !failed) {
          // New and existing address get the same fixed body. The library's would carry a user
          // object (with the real id for a new account) and `token`.
          return ctx.json({ success: true });
        }
        if (ctx.path === "/change-password" && !failed) {
          // The library's body has the new session token and the user object. Replace it.
          const user = ctx.context.session?.user ?? ctx.context.newSession?.user;
          if (user) {
            safeEvent({ accountId: user.id, kind: "password-changed", ip });
            sendPasswordChangedNotice(user.email);
          }
          return ctx.json({ success: true });
        }
        if ((ctx.path === "/revoke-sessions" || ctx.path === "/revoke-other-sessions") && !failed) {
          const userId = ctx.context.session?.user.id;
          if (userId) safeEvent({ accountId: userId, kind: "sessions-revoked", ip });
          return;
        }
        if (ctx.path === "/send-verification-email" && !failed && email) {
          const account = store.findByEmailNormalized(email);
          if (account && !account.emailVerified) safeEvent({ accountId: account.id, kind: "verification-resent", ip });
        }
        return;
      }),
    },
  } satisfies BetterAuthOptions;

  const auth = betterAuth(authOptions as BetterAuthOptions);

  async function revoke(token: string): Promise<void> {
    try {
      const context = await auth.$context;
      await context.internalAdapter.deleteSession(token);
    } catch (error) {
      logEvent("auth.revoke-failed", { error: redactError(error) }, "error");
    }
  }

  return {
    auth,
    store,
    config,
    async getSessionForRequest(req, res) {
      const result = await auth.api.getSession({
        headers: fromNodeHeaders(req.headers),
        returnHeaders: true,
      });
      const found = result.response as { session: SessionLike & { id: string }; user: { id: string; email: string; emailVerified: boolean } } | null;
      if (!found) return null;
      // Absolute cap. A row without the column (older data) falls back to createdAt + cap.
      const created = asDate(found.session.createdAt);
      const absolute =
        asDate(found.session.absoluteExpiresAt) ??
        (created ? new Date(created.getTime() + lifetimes.sessionAbsoluteSeconds * 1000) : null);
      if (!absolute || absolute.getTime() <= now().getTime()) {
        await revoke(found.session.token);
        return null;
      }
      if (res) {
        for (const cookie of result.headers.getSetCookie()) res.appendHeader("Set-Cookie", cookie);
      }
      return {
        accountId: found.user.id,
        email: found.user.email,
        emailVerified: found.user.emailVerified === true,
        sessionId: found.session.id,
      };
    },
    ipBackstop,
    signupCap,
    unlockAccount: (emailNormalized) => throttle.unlock(emailNormalized),
    async assertSchemaCompatible() {
      const { toBeCreated, toBeAdded } = await getMigrations(authOptions as BetterAuthOptions);
      const tables = [...new Set([...toBeCreated, ...toBeAdded].map((t) => t.table))];
      if (tables.length > 0) throw new AuthSchemaDriftError(tables);
    },
  };
}
