export const MAX_MESSAGE_LENGTH = 8000;
export const MAX_HISTORY = 20;

export type MessageValidation =
  | { ok: true }
  | { ok: false; reason: "empty" | "too-long" };

/** Shared by the Input_Bar and the server: non-empty after trimming, at most MAX_MESSAGE_LENGTH characters. */
export function validateMessageText(text: string): MessageValidation {
  if (text.trim().length === 0) return { ok: false, reason: "empty" };
  if (text.length > MAX_MESSAGE_LENGTH) return { ok: false, reason: "too-long" };
  return { ok: true };
}
