/**
 * Friendly wording for a refused save because of a workspace cap (T13.4, design 16.12).
 * Pure. Reads the status and the server's `code` / `limit` only, never its message text, and the
 * wording carries no number.
 */

export const WORKSPACE_FULL_MESSAGE = "Your workspace is full. Delete or export documents to free space.";
export const DOCUMENT_TOO_LARGE_MESSAGE = "This document is too large to save.";
export const UNVERIFIED_LIMIT_MESSAGE = "Verify your email to create more documents.";

const BY_CODE: Record<string, string> = {
  WORKSPACE_LIMIT: WORKSPACE_FULL_MESSAGE,
  DOC_COUNT: WORKSPACE_FULL_MESSAGE,
  WORKSPACE_SIZE: WORKSPACE_FULL_MESSAGE,
  DOC_SIZE: DOCUMENT_TOO_LARGE_MESSAGE,
  UNVERIFIED_LIMIT: UNVERIFIED_LIMIT_MESSAGE,
};

/**
 * The message for a failed document save/create/restore, or null when the failure is not a
 * workspace cap. `limit` (the specific cap) wins over `code`. A bare 413 means a too-large body.
 */
export function workspaceLimitMessage(status: number, code?: unknown, limit?: unknown): string | null {
  const has = (value: unknown): value is string => typeof value === "string" && Object.hasOwn(BY_CODE, value);
  if (has(limit)) return BY_CODE[limit] ?? null;
  if (has(code)) return BY_CODE[code] ?? null;
  return status === 413 ? DOCUMENT_TOO_LARGE_MESSAGE : null;
}

/** Reads a failed document response and returns the friendly cap message, or null. Never throws. */
export async function workspaceLimitMessageFrom(response: Response): Promise<string | null> {
  let code: unknown;
  let limit: unknown;
  try {
    const body = (await response.clone().json()) as { code?: unknown; limit?: unknown } | null;
    code = body?.code;
    limit = body?.limit;
  } catch {
    // not JSON: only the status counts
  }
  return workspaceLimitMessage(response.status, code, limit);
}
