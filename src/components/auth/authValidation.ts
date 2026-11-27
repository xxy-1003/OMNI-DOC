/** Client-side checks for the account forms. Pure. The server stays the authority (NR15.21). */

export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 128;
export const EMAIL_MAX_LENGTH = 254;

export const PASSWORD_HINT = `Use ${PASSWORD_MIN_LENGTH} to ${PASSWORD_MAX_LENGTH} characters. A few words in a row make a good password.`;

export const EMAIL_ERROR = "Enter a valid email address.";
export const PASSWORD_LENGTH_ERROR = `Your password must be ${PASSWORD_MIN_LENGTH} to ${PASSWORD_MAX_LENGTH} characters.`;
export const ACK_ERROR = "Please confirm that you have read the notice before creating an account.";

export function trimEmail(value: string): string {
  return value.trim();
}

/** A deliberately loose check: one "@", something on both sides, a dot in the domain, no spaces. */
export function validateEmail(value: string): string | null {
  const email = trimEmail(value);
  if (email.length === 0 || email.length > EMAIL_MAX_LENGTH) return EMAIL_ERROR;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? null : EMAIL_ERROR;
}

/** Length only (no composition rules). The password is never trimmed. */
export function validateNewPassword(value: string): string | null {
  return value.length >= PASSWORD_MIN_LENGTH && value.length <= PASSWORD_MAX_LENGTH ? null : PASSWORD_LENGTH_ERROR;
}

export interface SignUpInput {
  email: string;
  password: string;
  acknowledged: boolean;
}

/** The first problem that stops a sign-up submit, or null. The acknowledgement is required. */
export function signUpProblem(input: SignUpInput): string | null {
  return validateEmail(input.email) ?? validateNewPassword(input.password) ?? (input.acknowledged ? null : ACK_ERROR);
}
