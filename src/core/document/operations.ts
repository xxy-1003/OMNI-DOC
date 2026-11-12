import type {
  OmniDocument,
  ContentBlock,
  BlockType,
} from "./types";

import { OmniDocumentSchema } from "./schema";

// Update the document's last modified timestamp
function updateTimestamp(document: OmniDocument): OmniDocument {
  return {
    ...document,
    updatedAt: new Date().toISOString(),
  };
}

// Add a new content block
export function addBlock(
  document: OmniDocument,
  type: BlockType,
  content: ContentBlock["content"]
): OmniDocument {
  const newBlock: ContentBlock = {
    id: crypto.randomUUID(),
    type,
    content,
  };

  const updatedDocument = updateTimestamp({
    ...document,
    blocks: [...document.blocks, newBlock],
  });

  return OmniDocumentSchema.parse(updatedDocument);
}

// Update an existing content block
export function updateBlock(
  document: OmniDocument,
  blockId: string,
  updates: Partial<Omit<ContentBlock, "id">>
): OmniDocument {
  const updatedDocument = updateTimestamp({
    ...document,
    blocks: document.blocks.map((block) =>
      block.id === blockId
        ? { ...block, ...updates }
        : block
    ),
  });

  return OmniDocumentSchema.parse(updatedDocument);
}

// Delete a content block
export function deleteBlock(
  document: OmniDocument,
  blockId: string
): OmniDocument {
  const updatedDocument = updateTimestamp({
    ...document,

    blocks: document.blocks.filter(
      (block) => block.id !== blockId
    ),

    relationships: document.relationships.filter(
      (relationship) =>
        relationship.sourceBlockId !== blockId &&
        relationship.targetBlockId !== blockId
    ),
  });

  return OmniDocumentSchema.parse(updatedDocument);
}

// Update the document title
export function updateDocumentTitle(
  document: OmniDocument,
  newTitle: string
): OmniDocument {
  const updatedDocument = updateTimestamp({
    ...document,
    title: newTitle,
  });

  return OmniDocumentSchema.parse(updatedDocument);
}