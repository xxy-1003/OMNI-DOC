/**
 * /api/documents routes, on top of the verified-snapshot storage.
 *
 * Paths and response shapes are the same as before this module existed, plus:
 *   GET  /api/documents/:id/history                     list snapshots, newest first
 *   POST /api/documents/:id/history/:versionId/restore  restore a snapshot
 * and a save, delete or restore that cannot first create a verified snapshot
 * fails with HTTP 500 and code SNAPSHOT_FAILED, leaving the stored file unchanged.
 */
import { randomUUID } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { logError } from "../http/logging";
import { OmniDocumentSchema } from "../../../shared/document";
import {
  DOCUMENT_ID_PATTERN,
  VERSION_ID_PATTERN,
  isStorageError,
  isStorageSource,
  type DocumentStorage,
  type StorageError,
  type StorageSource,
} from "../storage/documentStorage";
import {
  WORKSPACE_LIMIT_MESSAGE,
  workspaceLimitStatus,
  type WorkspaceLimitCode,
} from "../storage/workspaceLimits";
import { SIGN_IN_REQUIRED, ownerOf } from "../identity";

export const SNAPSHOT_FAILED_MESSAGE =
  "The document could not be changed because a safety snapshot of the existing version could not be created. Your stored document was not changed.";

export function isValidDocumentId(id: unknown): id is string {
  return typeof id === "string" && DOCUMENT_ID_PATTERN.test(id);
}

class IdMismatchError extends Error {}

/**
 * A refusal by a workspace cap (T13.4). Fixed generic body: no count, limit or byte number, and
 * nothing is logged for it. 413 for a too-large document, 409 for the count and total caps.
 * `code` is always WORKSPACE_LIMIT and `limit` says which cap.
 */
function workspaceLimitReply(res: Response, error: StorageError): void {
  const limit: WorkspaceLimitCode = error.limit ?? "WORKSPACE_SIZE";
  res.status(workspaceLimitStatus(limit)).json({
    success: false,
    error: WORKSPACE_LIMIT_MESSAGE,
    code: "WORKSPACE_LIMIT",
    limit,
    message: WORKSPACE_LIMIT_MESSAGE,
  });
}

const errorCode = (error: unknown): string | undefined => (error as NodeJS.ErrnoException | undefined)?.code;

export interface DocumentHandlerDeps {
  now?: () => string;
  newId?: () => string;
  log?: (message: string, error: unknown) => void;
}

/**
 * The store of the request's owner, or null after answering 401. A StorageSource gives the
 * store of ownerOf(req) and nothing else. A bare DocumentStorage is one fixed store (direct
 * handler tests and single-store callers); createApp never passes one in hosted mode.
 */
export function scopeFor(source: DocumentStorage | StorageSource, req: Request, res: Response): DocumentStorage | null {
  if (!isStorageSource(source)) return source;
  try {
    const owner = ownerOf(req);
    return source.storageFor(owner.ownerId, { verified: owner.verified });
  } catch {
    res.status(401).json(SIGN_IN_REQUIRED);
    return null;
  }
}

export function createDocumentHandlers(source: DocumentStorage | StorageSource, deps: DocumentHandlerDeps = {}) {
  const now = deps.now ?? (() => new Date().toISOString());
  const newId = deps.newId ?? randomUUID;
  const log = deps.log ?? logError;

  const invalidId = (res: Response) =>
    res.status(400).json({ success: false, message: "Invalid document ID." });
  const snapshotFailed = (res: Response) =>
    res.status(500).json({ success: false, code: "SNAPSHOT_FAILED", message: SNAPSHOT_FAILED_MESSAGE });

  return {
    async create(req: Request, res: Response) {
      const storage = scopeFor(source, req, res);
      if (!storage) return;
      try {
        const stamp = now();
        // No optional chaining on purpose: with no request body Express 5 leaves req.body
        // undefined, and reading .title then throws. That is caught below and answered with
        // HTTP 500, exactly as the server behaved before this module existed.
        const title = (req.body as { title?: unknown }).title || "Untitled document";
        const document = OmniDocumentSchema.parse({
          id: newId(),
          title,
          schemaVersion: 1,
          createdAt: stamp,
          updatedAt: stamp,
          blocks: [],
          relationships: [],
          views: {},
        });
        await storage.create(document.id, document);
        res.status(201).json({ success: true, document });
      } catch (error) {
        if (isStorageError(error, "WORKSPACE_LIMIT")) return workspaceLimitReply(res, error);
        log("Create document error:", error);
        res.status(500).json({ success: false, message: "Unable to create document." });
      }
    },

    async list(req: Request, res: Response) {
      const storage = scopeFor(source, req, res);
      if (!storage) return;
      try {
        res.json({ success: true, documents: await storage.list() });
      } catch (error) {
        log("List documents error:", error);
        res.status(500).json({ success: false, message: "Unable to retrieve documents." });
      }
    },

    async get(req: Request, res: Response) {
      const storage = scopeFor(source, req, res);
      if (!storage) return;
      const id = String(req.params.id);
      if (!isValidDocumentId(id)) return invalidId(res);
      try {
        res.json({ success: true, document: await storage.read(id) });
      } catch (error) {
        if (errorCode(error) === "ENOENT") {
          return res.status(404).json({ success: false, message: "Document not found." });
        }
        log("Retrieve document error:", error);
        res.status(500).json({ success: false, message: "Unable to retrieve document." });
      }
    },

    async put(req: Request, res: Response) {
      const storage = scopeFor(source, req, res);
      if (!storage) return;
      const id = String(req.params.id);
      if (!isValidDocumentId(id)) return invalidId(res);
      try {
        const saved = await storage.update(id, (existing) => {
          // No optional chaining on purpose: with no request body req.body is undefined, reading
          // .id throws, and the save is answered with the generic HTTP 400 "Unable to save
          // document." exactly as before (not the "ID does not match" message).
          const body = req.body as { id?: unknown };
          if (body.id !== id) throw new IdMismatchError();
          return OmniDocumentSchema.parse({
            ...(req.body as object),
            createdAt: existing.createdAt,
            updatedAt: now(),
          });
        });
        res.json({ success: true, message: "Document saved successfully.", document: saved });
      } catch (error) {
        if (errorCode(error) === "ENOENT") {
          return res.status(404).json({ success: false, message: "Document not found." });
        }
        if (error instanceof IdMismatchError) {
          return res.status(400).json({ success: false, message: "Document ID does not match." });
        }
        if (isStorageError(error, "WORKSPACE_LIMIT")) return workspaceLimitReply(res, error);
        if (isStorageError(error, "SNAPSHOT_FAILED")) {
          log("Save blocked: snapshot failed:", error.cause ?? error);
          return snapshotFailed(res);
        }
        log("Save document error:", error);
        res.status(400).json({ success: false, message: "Unable to save document." });
      }
    },

    async remove(req: Request, res: Response) {
      const storage = scopeFor(source, req, res);
      if (!storage) return;
      const id = String(req.params.id);
      if (!isValidDocumentId(id)) return invalidId(res);
      try {
        await storage.remove(id);
        res.json({ success: true, message: "Document deleted successfully." });
      } catch (error) {
        if (errorCode(error) === "ENOENT") {
          return res.status(404).json({ success: false, message: "Document not found." });
        }
        if (isStorageError(error, "SNAPSHOT_FAILED")) {
          log("Delete blocked: snapshot failed:", error.cause ?? error);
          return snapshotFailed(res);
        }
        log("Delete document error:", error);
        res.status(500).json({ success: false, message: "Unable to delete document." });
      }
    },

    async history(req: Request, res: Response) {
      const storage = scopeFor(source, req, res);
      if (!storage) return;
      const id = String(req.params.id);
      if (!isValidDocumentId(id)) return invalidId(res);
      try {
        res.json({ success: true, versions: await storage.listHistory(id) });
      } catch (error) {
        log("History error:", error);
        res.status(500).json({ success: false, message: "Unable to read document history." });
      }
    },

    async restore(req: Request, res: Response) {
      const storage = scopeFor(source, req, res);
      if (!storage) return;
      const id = String(req.params.id);
      const versionId = String(req.params.versionId);
      if (!isValidDocumentId(id)) return invalidId(res);
      if (!VERSION_ID_PATTERN.test(versionId)) {
        return res.status(400).json({ success: false, message: "Invalid version ID." });
      }
      try {
        const document = await storage.restore(id, versionId);
        res.json({ success: true, message: "Document restored successfully.", document });
      } catch (error) {
        if (isStorageError(error, "VERSION_NOT_FOUND")) {
          return res.status(404).json({ success: false, message: "Version not found." });
        }
        if (isStorageError(error, "WORKSPACE_LIMIT")) return workspaceLimitReply(res, error);
        if (isStorageError(error, "SNAPSHOT_FAILED")) {
          log("Restore blocked: snapshot failed:", error.cause ?? error);
          return snapshotFailed(res);
        }
        if (isStorageError(error, "RESTORE_FAILED")) {
          return res.status(500).json({ success: false, code: "RESTORE_FAILED", message: error.message });
        }
        log("Restore error:", error);
        res.status(500).json({ success: false, message: "Unable to restore document." });
      }
    },
  };
}

export function createDocumentsRouter(source: DocumentStorage | StorageSource, deps: DocumentHandlerDeps = {}): Router {
  const handlers = createDocumentHandlers(source, deps);
  const router = Router();
  router.post("/", handlers.create);
  router.get("/", handlers.list);
  router.get("/:id", handlers.get);
  router.put("/:id", handlers.put);
  router.delete("/:id", handlers.remove);
  router.get("/:id/history", handlers.history);
  router.post("/:id/history/:versionId/restore", handlers.restore);
  return router;
}
