/**
 * What each account form does on submit, as plain async functions (no React), so the rules can be
 * tested with a stubbed fetch. Every function returns { ok: true } or { ok: false, message } with
 * fixed friendly wording. No function keeps, logs or returns a password or a token.
 */
import {
  changePassword,
  requestPasswordReset,
  resetPassword,
  sendVerificationEmail,
  signIn,
  signUp,
  verifyEmail,
  getMe,
  type AuthResult,
  type MeInfo,
} from "../../services/authApi";
import { useAuthStore } from "../../store/authStore";
import { signUpProblem, trimEmail, validateEmail, validateNewPassword, type SignUpInput } from "./authValidation";

export type ActionFailure = { ok: false; message: string };
export type ActionResult = { ok: true } | ActionFailure;

export const SIGN_UP_SENT_MESSAGE =
  "Check your email. If this address can be registered, a verification link is on its way. Then sign in.";
export const RESEND_NEUTRAL_MESSAGE = "If this account needs verification, a new link is on its way. Check your inbox.";
export const FORGOT_NEUTRAL_MESSAGE = "If an account exists for this email, a reset link is on its way. Check your inbox.";
export const RESET_DONE_MESSAGE = "Your password was changed. You can sign in now.";
export const VERIFY_OK_MESSAGE = "Your email is verified.";
export const MISSING_TOKEN_MESSAGE = "This link is not valid or has expired. You can ask for a new one.";

const fail = (message: string): ActionFailure => ({ ok: false, message });
const fromResult = (r: AuthResult<unknown>): ActionResult => (r.ok ? { ok: true } : fail(r.error.message));

export async function submitSignUp(input: SignUpInput): Promise<ActionResult> {
  const problem = signUpProblem(input);
  if (problem) return fail(problem);
  return fromResult(await signUp(trimEmail(input.email), input.password));
}

/** Signs in, then reads the session. `reload` is true when a different account signed in over an ended session. */
export async function submitSignIn(
  email: string,
  password: string,
): Promise<{ ok: true; reload: boolean } | { ok: false; message: string }> {
  const emailProblem = validateEmail(email);
  if (emailProblem || password.length === 0) return fail("Email or password is incorrect");
  const result = await signIn(trimEmail(email), password);
  if (!result.ok) return fail(result.error.message);
  const me: MeInfo | null = await getMe();
  if (!me || !me.authenticated) return fail("Something went wrong. Please try again.");
  return { ok: true, reload: useAuthStore.getState().completeSignIn(me) };
}

const verifyCache = new Map<string, Promise<ActionResult>>();

/** Calls verify-email at most once per token for this page load (React may run an effect twice). */
export function verifyEmailOnce(token: string): Promise<ActionResult> {
  if (token.length === 0) return Promise.resolve(fail(MISSING_TOKEN_MESSAGE));
  let pending = verifyCache.get(token);
  if (!pending) {
    pending = verifyEmail(token).then(fromResult);
    verifyCache.set(token, pending);
  }
  return pending;
}

/** Test seam. */
export function resetVerifyCacheForTests(): void {
  verifyCache.clear();
}

/** Always the same neutral answer, except when the request was throttled or could not be sent. */
export async function submitResend(email: string): Promise<ActionResult & { message: string }> {
  const problem = validateEmail(email);
  if (problem) return { ok: false, message: problem };
  const result = await sendVerificationEmail(trimEmail(email));
  if (!result.ok && (result.error.kind === "rate-limited" || result.error.kind === "network")) {
    return { ok: false, message: result.error.message };
  }
  return { ok: true, message: RESEND_NEUTRAL_MESSAGE };
}

export async function submitForgot(email: string): Promise<ActionResult & { message: string }> {
  const problem = validateEmail(email);
  if (problem) return { ok: false, message: problem };
  const result = await requestPasswordReset(trimEmail(email));
  if (!result.ok && (result.error.kind === "rate-limited" || result.error.kind === "network")) {
    return { ok: false, message: result.error.message };
  }
  return { ok: true, message: FORGOT_NEUTRAL_MESSAGE };
}

export async function submitReset(token: string, newPassword: string): Promise<ActionResult> {
  if (token.length === 0) return fail(MISSING_TOKEN_MESSAGE);
  const problem = validateNewPassword(newPassword);
  if (problem) return fail(problem);
  return fromResult(await resetPassword(token, newPassword));
}

export async function submitChangePassword(current: string, next: string): Promise<ActionResult> {
  if (current.length === 0) return fail("Enter your current password.");
  const problem = validateNewPassword(next);
  if (problem) return fail(problem);
  return fromResult(await changePassword(current, next));
}
