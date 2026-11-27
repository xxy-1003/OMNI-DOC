/**
 * Handlers for the legacy AI routes. They take the AI calls and the storage as
 * parameters, so they can be tested without a model or the Gemini SDK.
 *
 * Neither route writes anything. Both return a proposal for the user to review:
 *
 *  - POST /api/ai/generate  returns a new document that has NOT been created
 *    ("persisted": false), with a Change_Set that fills an empty document with it.
 *    The client creates the document only if the user approves.
 *  - POST /api/ai/edit      returns the proposed document and a Change_Set against the stored
 *    document ("persisted": false). The stored document is read, never written.
 *
 * Both responses are checked before they are sent: the Change_Set must be valid, must apply
 * cleanly, and (for edit) must pass the original-content protection rules.
 */
import type { Request, Response } from "express";
import { ChangeSetSchema } from "../../../shared/assistant/changeSet";
import type { ChangeSet } from "../../../shared/assistant/changeSet";
import { validateOwnership } from "../../../shared/assistant/ownershipRules";
import { namedViews, validateSourceProtection } from "../../../shared/assistant/protection";
import type { OmniDocument } from "../../../shared/document";
import { describeOriginIssue, findOriginIssuesForOperations } from "../../../shared/document/provenance";
import { describeCrossOwnerRelationship, findCrossOwnerRelationships } from "../../../shared/document/relationshipRules";
import { applyChangeSet } from "../../../src/core/document/changeSet";
import { diffDocumentsToChangeSet, newDocumentChangeSet } from "../services/documentDiff";
import type { DocumentStorage, StorageSource } from "../storage/documentStorage";
import { sendGatewayError } from "../gateway/friendlyErrors";
import { logError } from "../http/logging";
import { isValidDocumentId, scopeFor } from "./documents";

export interface AiHandlerDeps {
  /** A source gives the store of the request's owner. A bare store is one fixed store (tests). */
  storage: DocumentStorage | StorageSource;
  /** `req` lets the caller pick the gateway owner and IP for this request. */
  generate: (prompt: string, req: Request) => Promise<OmniDocument>;
  edit: (document: OmniDocument, instruction: string, req: Request) => Promise<OmniDocument>;
  log?: (message: string, error: unknown) => void;
}

const MAX_TEXT = 8000;
const errorCode = (error: unknown): string | undefined => (error as NodeJS.ErrnoException | undefined)?.code;

/** The Change_Set must pass the shared schema and apply cleanly to `base`. */
function checkChangeSet(base: OmniDocument, changeSet: ChangeSet): { ok: true; document: OmniDocument } | { ok: false; reason: string } {
  const parsed = ChangeSetSchema.safeParse(changeSet);
  if (!parsed.success) return { ok: false, reason: "The AI result is too large or not in a valid form." };
  const applied = applyChangeSet(base, parsed.data);
  if (!applied.ok) return { ok: false, reason: `The AI result does not fit the document (${applied.error.kind}).` };
  return { ok: true, document: applied.document };
}

export function createAiHandlers({ storage, generate, edit, log }: AiHandlerDeps) {
  const report = log ?? logError;

  return {
    async generate(req: Request, res: Response) {
      try {
        const prompt = (req.body as { prompt?: unknown } | undefined)?.prompt;
        if (typeof prompt !== "string" || !prompt.trim()) {
          return res.status(400).json({ success: false, message: "Please provide a prompt." });
        }
        if (prompt.length > MAX_TEXT) {
          return res.status(400).json({ success: false, message: "Prompt cannot exceed 8000 characters." });
        }
        const document = await generate(prompt.trim(), req);
        const changeSet = newDocumentChangeSet(document);
        // Provenance points only at original text, never at itself or at another derived block.
        const originIssues = findOriginIssuesForOperations({ blocks: [] }, changeSet.operations);
        if (originIssues.length > 0) {
          return res.status(422).json({
            success: false,
            persisted: false,
            code: "invalid-origin",
            message: `${originIssues.map(describeOriginIssue).join(" ")} Nothing was created.`,
          });
        }
        const checked = checkChangeSet({ ...document, blocks: [], relationships: [] }, changeSet);
        if (!checked.ok) {
          return res.status(422).json({ success: false, persisted: false, message: `${checked.reason} Nothing was created.` });
        }

        // A relationship never joins blocks of different views (V7).
        const crossOwner = findCrossOwnerRelationships({ blocks: [], relationships: [] }, changeSet.operations);
        if (crossOwner.length > 0) {
          return res.status(422).json({
            success: false,
            persisted: false,
            code: "cross-owner-relationship",
            message: `${crossOwner.map(describeCrossOwnerRelationship).join(" ")} Nothing was created.`,
          });
        }

        // The document is not created here. It is a proposal until the user approves it.
        res.set("Deprecation", "true");
        res.json({
          success: true,
          persisted: false,
          message: "AI document proposed. Nothing was created or saved. Review it, then create the document.",
          document,
          changeSet,
          warnings: [],
        });
      } catch (error) {
        if (sendGatewayError(res, error, { persisted: false })) return;
        report("AI generation error:", error);
        res.status(500).json({ success: false, persisted: false, message: "Unable to generate document using AI." });
      }
    },

    async edit(req: Request, res: Response) {
      try {
        const { documentId, instruction } = (req.body ?? {}) as { documentId?: unknown; instruction?: unknown };
        if (typeof documentId !== "string" || !documentId.trim()) {
          return res.status(400).json({ success: false, message: "Please provide a document ID." });
        }
        if (typeof instruction !== "string" || !instruction.trim()) {
          return res.status(400).json({ success: false, message: "Please provide an editing instruction." });
        }
        if (instruction.length > MAX_TEXT) {
          return res.status(400).json({ success: false, message: "Instruction cannot exceed 8000 characters." });
        }
        const id = documentId.trim();
        if (!isValidDocumentId(id)) {
          return res.status(400).json({ success: false, message: "Invalid document ID." });
        }

        const scope = scopeFor(storage, req, res);
        if (!scope) return;
        const existing = await scope.read(id); // another owner's id is a missing file: 404 below
        const message = instruction.trim();
        const proposed = await edit(existing, message, req);
        const changeSet = diffDocumentsToChangeSet(existing, proposed);

        const originIssues = findOriginIssuesForOperations(existing, changeSet.operations);
        if (originIssues.length > 0) {
          return res.status(422).json({
            success: false,
            persisted: false,
            code: "invalid-origin",
            message: `${originIssues.map(describeOriginIssue).join(" ")} Nothing was changed.`,
          });
        }
        const checked = checkChangeSet(existing, changeSet);
        if (!checked.ok) {
          return res.status(422).json({ success: false, persisted: false, message: `${checked.reason} Nothing was changed.` });
        }
        // A relationship never joins blocks of different views (V7). Checked before anything else.
        const crossOwner = findCrossOwnerRelationships(existing, changeSet.operations);
        if (crossOwner.length > 0) {
          return res.status(422).json({
            success: false,
            persisted: false,
            code: "cross-owner-relationship",
            message: `${crossOwner.map(describeCrossOwnerRelationship).join(" ")} Nothing was changed.`,
          });
        }
        // Like the chat, the instruction decides the target view: Text, unless it names exactly one
        // other view. Content for another view may only be added.
        const named = namedViews(message, "text");
        const targetView = named.length === 1 ? named[0] : "text";
        const protection = validateSourceProtection({
          changeSet,
          document: existing,
          intent: "edit",
          targetView,
          activeView: "text",
          message,
          selectedIds: [],
        });
        if (!protection.ok) {
          return res.status(422).json({
            success: false,
            persisted: false,
            message: `${protection.violations.join(" ")} Nothing was changed.`,
          });
        }
        // Each view owns its own kinds of block: new blocks and links must belong to the target view.
        const ownership = validateOwnership(changeSet, existing, checked.document, targetView);
        if (ownership.length > 0) {
          return res.status(422).json({
            success: false,
            persisted: false,
            message: `${ownership.join(" ")} Nothing was changed.`,
          });
        }

        // Nothing is written. The client shows the proposal and applies it only on approval.
        res.set("Deprecation", "true");
        res.json({
          success: true,
          persisted: false,
          message: "AI edit proposed. Nothing was saved. Review the changes, then apply them.",
          document: checked.document,
          changeSet,
          warnings: protection.warnings,
        });
      } catch (error) {
        if (errorCode(error) === "ENOENT") {
          return res.status(404).json({ success: false, message: "Document not found." });
        }
        if (sendGatewayError(res, error, { persisted: false })) return;
        report("AI editing error:", error);
        res.status(500).json({ success: false, persisted: false, message: "Unable to edit document." });
      }
    },
  };
}
