import { Router } from "express";
import { generateDocumentFromPrompt, editDocument } from "../services/ai";
import { getGateway, ownerFor } from "../gateway";
import type { Request } from "express";
import { getStorageManager, type StorageSource } from "../storage";
import { createAiHandlers } from "./aiHandlers";
import { createStatusHandler } from "./aiStatus";

// Legacy AI routes. The logic lives in ./aiHandlers (testable without a model):
//   /generate  returns a proposed new document. It creates nothing.
//   /edit      returns a proposed change set. It never saves anything.
const router = Router();

// createApp puts its storage source in app.locals. The process-wide manager is the fallback.
const sourceOf = (req: Request): StorageSource =>
  (req.app.locals.storageSource as StorageSource | undefined) ?? getStorageManager();

const handlers = (req: Request) =>
  createAiHandlers({
    storage: sourceOf(req),
    generate: (prompt, req) => generateDocumentFromPrompt(prompt, getGateway().asProvider(ownerFor(req))),
    edit: (document, instruction, req) => editDocument(document, instruction, getGateway().asProvider(ownerFor(req))),
  });

router.get("/status", createStatusHandler(getGateway));
router.post("/generate", (req, res) => handlers(req).generate(req, res));
router.post("/edit", (req, res) => handlers(req).edit(req, res));

export default router;
