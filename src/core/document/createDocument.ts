import type { OmniDocument } from "./types";
import { StrictOmniDocumentSchema } from "./schema";

export function createEmptyDocument(
  title: string = "Untitled document"
): OmniDocument {
  const now = new Date().toISOString();

  const document = {
    id: crypto.randomUUID(),
    title,
    schemaVersion: 1,

    createdAt: now,
    updatedAt: now,

    blocks: [],
    relationships: [],

    views: {},
  };

  // Validate the document before returning it
  return StrictOmniDocumentSchema.parse(document);
}