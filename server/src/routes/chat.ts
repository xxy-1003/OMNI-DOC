/**
 * POST /api/ai/chat
 *
 * Check order: field validation (400), prompt size (413), API key (503), then the pipeline.
 * Never writes to disk. The key is read from the server environment only.
 */

import { Router, type Request, type Response } from "express";
import { ChatRequestSchema } from "../../../shared/assistant/changeSet";
import { validateMessageText } from "../../../shared/assistant/messageRules";
import { getGateway, ownerFor } from "../gateway";
import { sendGatewayError } from "../gateway/friendlyErrors";
import type { AIProvider } from "../services/aiProvider";
import { runAssistant, type PipelineLogEntry } from "../services/assistantPipeline";
import { CHAT_MESSAGES, chatErrorBody } from "../services/chatErrors";

export const DEFAULT_MAX_PROMPT_CHARS = 200000;

export interface ChatDeps {
  provider: AIProvider;
  /** Used for the validation retry (billed like any call). Defaults to `provider`. */
  retryProvider?: AIProvider;
  getApiKey(): string | undefined;
  maxPromptChars: number;
  now(): number;
  log(entry: PipelineLogEntry): void;
}

const FIELD_MESSAGES: Record<string, string> = {
  message: "Invalid field: message must be 1 to 8000 characters.",
  document: "Invalid field: document does not match the document schema.",
  view: "Invalid field: view (Active_View) must be one of text, grid, mindmap, flowchart.",
  history: "Invalid field: history (Conversation history) must have at most 20 messages of at most 8000 characters.",
  selectedContext: "Invalid field: selectedContext must contain unique Block ids of the document.",
  intent: "Invalid field: intent may only be update.",
  updateBlockIds:
    "Invalid field: an update request needs updateBlockIds with at least one unique Block id of the document, and updateBlockIds is only allowed with intent update.",
};

function failingField(body: unknown): string | null {
  const obj = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};

  if (typeof obj.message !== "string" || validateMessageText(obj.message).ok === false) {
    return "message";
  }
  const parsed = ChatRequestSchema.safeParse(body);
  if (parsed.success) return null;
  const first = parsed.error.issues[0]?.path[0];
  return typeof first === "string" && first in FIELD_MESSAGES ? first : "request";
}

export function createChatHandler(deps: ChatDeps) {
  const logEntry = (type: string, stage: PipelineLogEntry["stage"]) => {
    try {
      deps.log({ type, stage, ts: new Date(deps.now()).toISOString() });
    } catch {
      // logging must never break the request
    }
  };

  return async function chatHandler(req: Request, res: Response): Promise<void> {
    const body: unknown = req.body;

    // 1. Field validation
    const field = failingField(body);
    if (field !== null) {
      logEntry("invalid-request", "request-validation");
      res
        .status(400)
        .json(chatErrorBody(FIELD_MESSAGES[field] ?? "Invalid request."));
      return;
    }
    const parsed = ChatRequestSchema.parse(body);

    // 2. Prompt size
    if (JSON.stringify(parsed).length > deps.maxPromptChars) {
      logEntry("too-large", "request-validation");
      res.status(413).json(chatErrorBody(CHAT_MESSAGES.documentTooLarge));
      return;
    }

    // 3. API key (identical response for absent, empty, and whitespace-only)
    if (!deps.getApiKey()?.trim()) {
      logEntry("not-configured", "request-validation");
      res.status(503).json(chatErrorBody(CHAT_MESSAGES.notConfigured));
      return;
    }

    // 4. Pipeline
    try {
      const result = await runAssistant({ request: parsed, provider: deps.provider,
        ...(deps.retryProvider ? { retryProvider: deps.retryProvider } : {}),
        log: deps.log,
      });
      if (!result.ok) {
        res
          .status(result.status)
          .json(result.code ? { ...chatErrorBody(result.message), code: result.code } : chatErrorBody(result.message));
        return;
      }
      res.json({
        success: true,
        documentId: result.documentId,
        reply: result.reply,
        changeSet: result.changeSet,
        targetView: result.targetView,
        warnings: result.warnings,
        ...(result.intent ? { intent: result.intent } : {}),
        ...(result.updateBlockIds ? { updateBlockIds: result.updateBlockIds } : {}),
        ...(result.scopeExpansion ? { scopeExpansion: result.scopeExpansion } : {}),
      });
    } catch (error) {
      if (sendGatewayError(res, error)) return;
      logEntry("unexpected", "provider-call");
      res.status(502).json(chatErrorBody(CHAT_MESSAGES.failed));
    }
  };
}

function readMaxPromptChars(): number {
  const n = Number.parseInt(process.env.ASSISTANT_MAX_PROMPT_CHARS ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_MAX_PROMPT_CHARS;
}

export const chatRouter = Router();

chatRouter.post(
  "/",
  (req, res) => {
    const handler = createChatHandler({
      provider: getGateway().asProvider(ownerFor(req)),
      retryProvider: getGateway().asProvider(ownerFor(req), "retry"),
      getApiKey: () => process.env.GEMINI_API_KEY,
      maxPromptChars: readMaxPromptChars(),
      now: () => Date.now(),
      log: (entry) => console.error(JSON.stringify(entry)),
    });
    return handler(req, res);
  },
);

export default chatRouter;
