import type {
  OmniDocument,
  ContentBlock,
  BlockType,
  Relationship,
  NodePosition,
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
// Only string content is editable inline; structured content (arrays/objects)
// must be edited through dedicated operations to preserve structure.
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

// Delete a content block, cascade-removing all its relationships and
// removing its saved positions from both visual views.
export function deleteBlock(
  document: OmniDocument,
  blockId: string
): OmniDocument {
  // Remove positions from both views
  const mindMapPositions = { ...document.views.mindMap?.nodePositions };
  delete mindMapPositions[blockId];

  const flowchartPositions = { ...document.views.flowchart?.nodePositions };
  delete flowchartPositions[blockId];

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

    views: {
      ...document.views,
      ...(document.views.mindMap
        ? { mindMap: { ...document.views.mindMap, nodePositions: mindMapPositions } }
        : {}),
      ...(document.views.flowchart
        ? { flowchart: { ...document.views.flowchart, nodePositions: flowchartPositions } }
        : {}),
    },
  });

  return OmniDocumentSchema.parse(updatedDocument);
}

// --- Ordered block operations (Person 2 — Text / Grid editors) ---

export type NewBlockInput = {
  // Callers may pre-generate the ID so the UI can focus the new block
  // immediately; it must not collide with an existing block ID.
  id?: string;
  type: BlockType;
  content: ContentBlock["content"];
  level?: ContentBlock["level"];
  ordered?: ContentBlock["ordered"];
  origin?: ContentBlock["origin"];
};

// Insert a new block at a specific position (index is clamped to the valid
// range). Returns the new block ID alongside the updated document.
export function insertBlockAt(
  document: OmniDocument,
  index: number,
  input: NewBlockInput
): { document: OmniDocument; blockId: string } {
  const id = input.id ?? crypto.randomUUID();

  if (document.blocks.some((block) => block.id === id)) {
    throw new Error(`A block with ID "${id}" already exists.`);
  }

  const newBlock: ContentBlock = {
    id,
    type: input.type,
    content: input.content,
    ...(input.level !== undefined ? { level: input.level } : {}),
    ...(input.ordered !== undefined ? { ordered: input.ordered } : {}),
    ...(input.origin !== undefined ? { origin: input.origin } : {}),
  };

  const position = clampIndex(index, document.blocks.length);
  const blocks = [...document.blocks];
  blocks.splice(position, 0, newBlock);

  const updatedDocument = OmniDocumentSchema.parse(
    updateTimestamp({ ...document, blocks })
  );

  return { document: updatedDocument, blockId: id };
}

// Move an existing block to a new position. The block object (ID, content,
// relationships, view positions) is untouched; only the order changes.
export function moveBlock(
  document: OmniDocument,
  blockId: string,
  toIndex: number
): OmniDocument {
  const fromIndex = document.blocks.findIndex((block) => block.id === blockId);

  if (fromIndex === -1) {
    throw new Error(`Block "${blockId}" was not found.`);
  }

  const target = clampIndex(toIndex, document.blocks.length - 1);
  if (target === fromIndex) return document;

  const blocks = [...document.blocks];
  const [moved] = blocks.splice(fromIndex, 1);
  blocks.splice(target, 0, moved);

  return OmniDocumentSchema.parse(updateTimestamp({ ...document, blocks }));
}

function clampIndex(index: number, max: number): number {
  if (!Number.isFinite(index)) return max;
  return Math.min(Math.max(Math.trunc(index), 0), Math.max(max, 0));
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

// --- Relationship operations ---

export type AddRelationshipResult =
  | { ok: true; document: OmniDocument; relationshipId: string }
  | { ok: false; error: "BLOCK_NOT_FOUND" | "SELF_CONNECTION" | "DUPLICATE" };

// Add a relationship between two existing blocks.
// Rejects: self-connections, duplicate (same source+target+type), missing blocks.
export function addRelationship(
  document: OmniDocument,
  sourceBlockId: string,
  targetBlockId: string,
  type: Relationship["type"],
  label?: string,
  id?: string
): AddRelationshipResult {
  if (sourceBlockId === targetBlockId) {
    return { ok: false, error: "SELF_CONNECTION" };
  }

  const blockIds = new Set(document.blocks.map((b) => b.id));
  if (!blockIds.has(sourceBlockId) || !blockIds.has(targetBlockId)) {
    return { ok: false, error: "BLOCK_NOT_FOUND" };
  }

  const duplicate = document.relationships.some(
    (r) =>
      r.sourceBlockId === sourceBlockId &&
      r.targetBlockId === targetBlockId &&
      r.type === type
  );
  if (duplicate) {
    return { ok: false, error: "DUPLICATE" };
  }

  const newRelationship: Relationship = {
    id: id ?? crypto.randomUUID(),
    sourceBlockId,
    targetBlockId,
    type,
    ...(label !== undefined ? { label } : {}),
  };

  const updatedDocument = OmniDocumentSchema.parse(
    updateTimestamp({
      ...document,
      relationships: [...document.relationships, newRelationship],
    })
  );

  return { ok: true, document: updatedDocument, relationshipId: newRelationship.id };
}

// Update a relationship's type or label
export function updateRelationship(
  document: OmniDocument,
  relationshipId: string,
  updates: Partial<Pick<Relationship, "type" | "label">>
): OmniDocument {
  const updatedDocument = updateTimestamp({
    ...document,
    relationships: document.relationships.map((r) =>
      r.id === relationshipId ? { ...r, ...updates } : r
    ),
  });

  return OmniDocumentSchema.parse(updatedDocument);
}

// Delete a relationship by ID
export function deleteRelationship(
  document: OmniDocument,
  relationshipId: string
): OmniDocument {
  const updatedDocument = updateTimestamp({
    ...document,
    relationships: document.relationships.filter(
      (r) => r.id !== relationshipId
    ),
  });

  return OmniDocumentSchema.parse(updatedDocument);
}

// --- Node position operations ---

// Set the position of a single block node in a specific view
export function setNodePosition(
  document: OmniDocument,
  view: "mindMap" | "flowchart",
  blockId: string,
  position: NodePosition
): OmniDocument {
  const currentPositions = document.views[view]?.nodePositions ?? {};

  const updatedDocument = updateTimestamp({
    ...document,
    views: {
      ...document.views,
      // Spread the existing view entry and position so unknown fields on them are kept (O11).
      [view]: {
        ...document.views[view],
        nodePositions: {
          ...currentPositions,
          [blockId]: { ...currentPositions[blockId], ...position },
        },
      },
    },
  });

  return OmniDocumentSchema.parse(updatedDocument);
}

// Bulk-replace all node positions for a view (used after auto-layout)
export function setViewNodePositions(
  document: OmniDocument,
  view: "mindMap" | "flowchart",
  positions: Record<string, NodePosition>
): OmniDocument {
  const updatedDocument = updateTimestamp({
    ...document,
    views: {
      ...document.views,
      // Only the positions are replaced; unknown fields on the view entry are kept (O11).
      [view]: { ...document.views[view], nodePositions: positions },
    },
  });

  return OmniDocumentSchema.parse(updatedDocument);
}
