import type { ErrorRequestHandler } from "express";

/** Fixed client-facing messages for POST /api/ai/chat. They never contain provider internals or the key. */
export const CHAT_MESSAGES = {
  tooLarge: "The request is too large.",
  documentTooLarge: "Document too large for the Assistant",
  notConfigured: "The AI service is not configured.",
  failed: "The Assistant request failed.",
  internal: "The Assistant request failed.",
} as const;

export function chatErrorBody(message: string): { success: false; message: string } {
  return { success: false, message };
}

/**
 * Error handler for the chat router. Maps body-parser's `entity.too.large` to 413 and any other
 * error (including malformed JSON) to a generic response without internals.
 */
export const chatErrorHandler: ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }
  const e = (err ?? {}) as { type?: unknown; status?: unknown; statusCode?: unknown };

  if (e.type === "entity.too.large") {
    res.status(413).json(chatErrorBody(CHAT_MESSAGES.tooLarge));
    return;
  }
  if (e.type === "entity.parse.failed") {
    res.status(400).json(chatErrorBody("The request body is not valid JSON."));
    return;
  }
  console.error(
    JSON.stringify({ type: "chat-internal", stage: "request-validation", ts: new Date().toISOString() }),
  );
  res.status(500).json(chatErrorBody(CHAT_MESSAGES.internal));
};
