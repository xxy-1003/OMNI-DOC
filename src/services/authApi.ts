/**
 * Typed calls to the hosted /api/auth routes (T13.22, design 16.3.7, NR15.21 to NR15.31).
 *
 * - Every call sends the session cookie (credentials "include"). These calls only happen once the
 *   server is known to be hosted, except the detection call, which is credential-aware (below).
 * - No call ever throws. The result is { ok: true, data } or { ok: false, error } where the error
 *   carries a KIND and fixed friendly wording. The server's own message text is never shown:
 *   only its `code` and the HTTP status are read.
 * - Passwords and tokens travel in the JSON body (or, for the emailed verification link only, in
 *   the token query the server itself put in the link). Nothing is kept in browser storage.
 */
import { API_URL } from "./api";

export type AuthErrorKind =
  | "invalid-credentials"
  | "registration-closed"
  | "rate-limited"
  | "invalid-token"
  | "password-rejected"
  | "validation"
  | "unauthorized"
  | "forbidden"
  | "network"
  | "unknown";

export interface AuthError {
  kind: AuthErrorKind;
  /** Fixed friendly text. Safe to show. */
  message: string;
}

export type AuthResult<T> = { ok: true; data: T } | { ok: false; error: AuthError };

/** What GET /api/auth/me answers. Exactly these three fields. */
export interface MeInfo {
  authenticated: boolean;
  emailVerified: boolean;
  email: string | null;
}

/** Where a call is made from, so the same HTTP status can read differently (a 401 at sign-in is a wrong password). */
export type AuthContext = "sign-in" | "sign-up" | "token" | "change-password" | "generic";

export const AUTH_MESSAGES: Record<AuthErrorKind, string> = {
  "invalid-credentials": "Email or password is incorrect",
  "registration-closed": "Registration is not open yet",
  "rate-limited": "Too many attempts. Please wait a few minutes and try again.",
  "invalid-token": "This link is not valid or has expired. You can ask for a new one.",
  "password-rejected": "Choose a different password. This one is not allowed.",
  validation: "Please check your details and try again.",
  unauthorized: "Your session ended, sign in again",
  forbidden: "That is not allowed right now.",
  network: "Could not reach the server. Check your connection and try again.",
  unknown: "Something went wrong. Please try again.",
};

export function authError(kind: AuthErrorKind): AuthError {
  return { kind, message: AUTH_MESSAGES[kind] };
}

function codeOf(body: unknown): string | undefined {
  const code = body && typeof body === "object" ? (body as { code?: unknown }).code : undefined;
  return typeof code === "string" ? code : undefined;
}

/**
 * Maps an HTTP failure to a friendly error. Pure. Reads the status and the server's `code` only,
 * never its message text, so no server wording (or anything it might echo) reaches the screen.
 */
export function mapAuthFailure(status: number, body: unknown, context: AuthContext = "generic"): AuthError {
  const code = codeOf(body);
  if (status === 429) return authError("rate-limited");
  if (code === "REGISTRATION_CLOSED") return authError("registration-closed");
  if (code === "INVALID_EMAIL_OR_PASSWORD") return authError("invalid-credentials");
  if (code === "PASSWORD_NOT_ALLOWED" || code === "PASSWORD_TOO_SHORT" || code === "PASSWORD_TOO_LONG") {
    return authError("password-rejected");
  }
  if (code === "INVALID_TOKEN" || code === "TOKEN_EXPIRED") return authError("invalid-token");
  if (context === "sign-in" && (status === 401 || status === 400)) return authError("invalid-credentials");
  if (context === "token" && (status === 400 || status === 401 || status === 403)) return authError("invalid-token");
  if (context === "change-password" && status === 400) {
    return { kind: "validation", message: "Could not change the password. Check your current password and the new one." };
  }
  if (status === 401) return authError("unauthorized");
  if (status === 403) return authError("forbidden");
  if (status === 400 || status === 422) return authError("validation");
  return authError("unknown");
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

async function call(
  method: "GET" | "POST",
  path: string,
  body: Record<string, unknown> | undefined,
  context: AuthContext,
): Promise<AuthResult<unknown>> {
  let response: Response;
  try {
    response = await fetch(`${API_URL}/api/auth${path}`, {
      method,
      credentials: "include",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    return { ok: false, error: authError("network") };
  }
  const json = await readJson(response);
  if (!response.ok) return { ok: false, error: mapAuthFailure(response.status, json, context) };
  return { ok: true, data: json };
}

// --------------------------------------------------------------- the calls

export function signUp(email: string, password: string): Promise<AuthResult<unknown>> {
  return call("POST", "/sign-up/email", { email, password }, "sign-up");
}

export function signIn(email: string, password: string): Promise<AuthResult<unknown>> {
  return call("POST", "/sign-in/email", { email, password }, "sign-in");
}

export function signOut(): Promise<AuthResult<unknown>> {
  return call("POST", "/sign-out", {}, "generic");
}

const LINK_PARAM = "token";

function linkQuery(value: string): string {
  return `${LINK_PARAM}=${encodeURIComponent(value)}`;
}

/** Called once when the user opens the emailed link. Reads the token from the link only. */
export function verifyEmail(token: string): Promise<AuthResult<unknown>> {
  const query = linkQuery(token);
  return call("GET", `/verify-email?${query}`, undefined, "token");
}

export function sendVerificationEmail(email: string): Promise<AuthResult<unknown>> {
  return call("POST", "/send-verification-email", { email }, "generic");
}

export function requestPasswordReset(email: string): Promise<AuthResult<unknown>> {
  return call("POST", "/request-password-reset", { email }, "generic");
}

export function resetPassword(token: string, newPassword: string): Promise<AuthResult<unknown>> {
  return call("POST", "/reset-password", { token, newPassword }, "token");
}

export function changePassword(currentPassword: string, newPassword: string): Promise<AuthResult<unknown>> {
  return call("POST", "/change-password", { currentPassword, newPassword }, "change-password");
}

export function revokeSessions(): Promise<AuthResult<unknown>> {
  return call("POST", "/revoke-sessions", {}, "generic");
}

// ------------------------------------------------------------ detection

/** Reads the three fields of a /me answer, or null when the body is not that shape. */
export function parseMe(body: unknown): MeInfo | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  if (typeof b.authenticated !== "boolean") return null;
  return {
    authenticated: b.authenticated,
    emailVerified: b.authenticated && b.emailVerified === true,
    email: b.authenticated && typeof b.email === "string" ? b.email : null,
  };
}

export type Detection = { mode: "hosted"; me: MeInfo } | { mode: "local" } | { mode: "unknown" };

async function fetchMe(credentials: RequestCredentials): Promise<{ status: number; me: MeInfo | null } | null> {
  try {
    const response = await fetch(`${API_URL}/api/auth/me`, { credentials });
    let me: MeInfo | null = null;
    if (response.ok) me = parseMe(await readJson(response));
    return { status: response.status, me };
  } catch {
    return null;
  }
}

/**
 * Finds out whether the server is hosted (has accounts) or local/sandbox (no accounts).
 * GET /api/health does not report the mode, so the answer comes from GET /api/auth/me:
 *   - 200 with a JSON body that has a boolean `authenticated` -> hosted.
 *   - 404 -> local or sandbox (the auth router is not mounted there).
 *   - anything else (network failure, 5xx, an HTML page from a static host) -> unknown.
 * The first request is sent WITHOUT credentials when the API is on another origin, because a
 * local server answers with `Access-Control-Allow-Origin: *`, which a browser rejects for a
 * credentialed request. When that first call proves the server is hosted, one more request with
 * credentials reads the real session.
 */
export async function detectAuthMode(): Promise<Detection> {
  const crossOrigin = API_URL !== "";
  const first = await fetchMe(crossOrigin ? "omit" : "same-origin");
  if (!first) return { mode: "unknown" };
  if (first.status === 404) return { mode: "local" };
  if (first.status !== 200 || !first.me) return { mode: "unknown" };
  if (!crossOrigin) return { mode: "hosted", me: first.me };
  const second = await fetchMe("include");
  return { mode: "hosted", me: second?.me ?? first.me };
}

/** The current session, read with credentials. Null when the call failed. */
export async function getMe(): Promise<MeInfo | null> {
  const result = await fetchMe("include");
  return result?.me ?? null;
}
