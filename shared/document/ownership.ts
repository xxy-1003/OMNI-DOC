/**
 * Which view owns which blocks. Pure functions, shared by the browser and the server.
 *
 *   Text       heading, paragraph, list      (also shows tables as a read-only preview)
 *   Grid       table
 *   Mind Map   concept
 *   Flowchart  process, decision
 *
 * Blocks of the Text view are the document's original content ("source blocks"). The other views
 * show their own blocks only, and a block is never shown in a view that does not own it. Hiding is
 * a display rule: nothing here deletes, converts or rewrites a block.
 *
 * Do not confuse this with `TEXT_BLOCK_TYPES` in blockConversion.ts, which means "content is a
 * string" and also lists concept, process and decision.
 */
import type { BlockType, ContentBlock, OmniDocument, Relationship } from "./types";

export type OwnerView = "text" | "grid" | "mindmap" | "flowchart";

export const OWNER_VIEWS: readonly OwnerView[] = ["text", "grid", "mindmap", "flowchart"];

export const TEXT_OWNED_TYPES = ["heading", "paragraph", "list"] as const satisfies readonly BlockType[];
export const GRID_OWNED_TYPES = ["table"] as const satisfies readonly BlockType[];
export const MINDMAP_OWNED_TYPES = ["concept"] as const satisfies readonly BlockType[];
export const FLOWCHART_OWNED_TYPES = ["process", "decision"] as const satisfies readonly BlockType[];

export const OWNED_TYPES: Record<OwnerView, readonly BlockType[]> = {
  text: TEXT_OWNED_TYPES,
  grid: GRID_OWNED_TYPES,
  mindmap: MINDMAP_OWNED_TYPES,
  flowchart: FLOWCHART_OWNED_TYPES,
};

/** The view that owns a block type. */
export function ownerOf(type: BlockType): OwnerView {
  switch (type) {
    case "heading":
    case "paragraph":
    case "list":
      return "text";
    case "table":
      return "grid";
    case "concept":
      return "mindmap";
    case "process":
    case "decision":
      return "flowchart";
  }
}

export function isOwnedBy(block: Pick<ContentBlock, "type">, view: OwnerView): boolean {
  return ownerOf(block.type) === view;
}

/** Source blocks are the original content: the blocks the Text view owns. */
export const SOURCE_BLOCK_TYPES = TEXT_OWNED_TYPES;

export function isSourceType(type: BlockType): boolean {
  return ownerOf(type) === "text";
}

export function isSourceBlock(block: Pick<ContentBlock, "type">): boolean {
  return isSourceType(block.type);
}

/** Blocks the view owns, in document order. */
export function blocksForView(doc: Pick<OmniDocument, "blocks">, view: OwnerView): ContentBlock[] {
  return doc.blocks.filter((b) => ownerOf(b.type) === view);
}

/**
 * Blocks the view shows, in document order. This is what the view owns, plus tables in the Text
 * view, which are shown there as a read-only preview.
 */
export function visibleBlocksForView(doc: Pick<OmniDocument, "blocks">, view: OwnerView): ContentBlock[] {
  return doc.blocks.filter((b) => isVisibleIn(b, view));
}

export function isVisibleIn(block: Pick<ContentBlock, "type">, view: OwnerView): boolean {
  return ownerOf(block.type) === view || (view === "text" && block.type === "table");
}

/** Blocks of the document that the view does not show. They are kept, untouched. */
export function hiddenBlockCount(doc: Pick<OmniDocument, "blocks">, view: OwnerView): number {
  return doc.blocks.length - visibleBlocksForView(doc, view).length;
}

/**
 * True when the view owns no block. Computed on demand, never stored, and display only: an empty
 * view never causes a block to be created, retyped, converted or removed.
 */
export function isEmptyView(doc: Pick<OmniDocument, "blocks">, view: OwnerView): boolean {
  return blocksForView(doc, view).length === 0;
}

/**
 * The other views that own the blocks this view does not show, in view order. Derived from
 * `ownerOf` of the hidden blocks. Tables count for Text only when they are in `hiddenBlockCount`'s
 * hidden set, so a block is attributed to its owner (Grid for tables).
 */
export function hiddenBlockOwners(doc: Pick<OmniDocument, "blocks">, view: OwnerView): OwnerView[] {
  const owners = new Set<OwnerView>();
  for (const b of doc.blocks) {
    if (!isVisibleIn(b, view)) owners.add(ownerOf(b.type));
  }
  return OWNER_VIEWS.filter((v) => owners.has(v));
}

// ---------------------------------------------------------------------------
// Relationships
// ---------------------------------------------------------------------------

/** Relationship types each view offers when the user connects two nodes. Text and Grid offer none. */
export const CONNECT_TYPES: Record<OwnerView, readonly Relationship["type"][]> = {
  text: [],
  grid: [],
  mindmap: ["parent-child", "related"],
  flowchart: ["next", "branch"],
};

/** Views that draw relationships at all. */
export function viewDrawsRelationships(view: OwnerView): boolean {
  return CONNECT_TYPES[view].length > 0;
}

function typeById(doc: Pick<OmniDocument, "blocks">): Map<string, BlockType> {
  return new Map(doc.blocks.map((b) => [b.id, b.type]));
}

/** The view that owns a relationship: the owner of both endpoints, or null when they differ or are missing. */
export function relationshipOwner(
  doc: Pick<OmniDocument, "blocks">,
  rel: Pick<Relationship, "sourceBlockId" | "targetBlockId">,
): OwnerView | null {
  const types = typeById(doc);
  const a = types.get(rel.sourceBlockId);
  const b = types.get(rel.targetBlockId);
  if (!a || !b) return null;
  const owner = ownerOf(a);
  return owner === ownerOf(b) ? owner : null;
}

/** Relationships the view draws: both endpoints are owned by it. Text and Grid draw none. */
export function relationshipsForView(doc: Pick<OmniDocument, "blocks" | "relationships">, view: OwnerView): Relationship[] {
  if (!viewDrawsRelationships(view)) return [];
  const types = typeById(doc);
  return doc.relationships.filter((r) => {
    const a = types.get(r.sourceBlockId);
    const b = types.get(r.targetBlockId);
    return !!a && !!b && ownerOf(a) === view && ownerOf(b) === view;
  });
}

/**
 * How many relationships touch a block the view shows but are not drawn by it (they join blocks
 * of different views, or the view draws no relationships). They are kept; this is only a count.
 */
export function hiddenLinkCount(doc: Pick<OmniDocument, "blocks" | "relationships">, view: OwnerView): number {
  const shown = new Set(visibleBlocksForView(doc, view).map((b) => b.id));
  const drawn = new Set(relationshipsForView(doc, view).map((r) => r.id));
  return doc.relationships.filter((r) => !drawn.has(r.id) && (shown.has(r.sourceBlockId) || shown.has(r.targetBlockId))).length;
}

/** Relationships drawn by the view whose type the view does not offer. They stay and are shown dimmed. */
export function isOffTypeRelationship(rel: Pick<Relationship, "type">, view: OwnerView): boolean {
  return !CONNECT_TYPES[view].includes(rel.type);
}

export type ConnectCheck = { ok: true } | { ok: false; reason: "not-owned" | "type-not-offered" | "self" };

/** May the user connect these two blocks with this type in this view? */
export function canConnect(
  source: Pick<ContentBlock, "id" | "type">,
  target: Pick<ContentBlock, "id" | "type">,
  type: Relationship["type"],
  view: OwnerView,
): ConnectCheck {
  if (source.id === target.id) return { ok: false, reason: "self" };
  if (!isOwnedBy(source, view) || !isOwnedBy(target, view)) return { ok: false, reason: "not-owned" };
  if (!CONNECT_TYPES[view].includes(type)) return { ok: false, reason: "type-not-offered" };
  return { ok: true };
}

/** The relationship types a view's connect tool offers. */
export function connectTypes(view: OwnerView): readonly Relationship["type"][] {
  return CONNECT_TYPES[view];
}
