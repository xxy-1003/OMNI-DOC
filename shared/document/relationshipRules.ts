/**
 * Cross-owner relationship rule (NR3.7 to NR3.9). Pure, shared by the server and the client.
 *
 * A Relationship joins two blocks of the same owner and nothing else. A derived block is linked
 * to its source only through `origin.refs`, never through a Relationship (not even `related`).
 *
 * Only Relationships a Change_Set adds or updates are inspected. Cross-owner Relationships that
 * are already stored are kept and hidden (design §3.1) and are never reported here.
 */
import type { BlockType, OmniDocument } from "./types";
import { ownerOf, relationshipOwner, type OwnerView } from "./ownership";

/** The parts of a Change_Set operation this rule reads. Structurally compatible with `Operation`. */
export type RelationshipRuleOp =
  | { op: "addBlock"; block: { id: string; type: BlockType } }
  | { op: "updateBlock"; id: string; changes: { type?: BlockType } }
  | {
      op: "addRelationship";
      relationship: { id: string; sourceBlockId: string; targetBlockId: string };
    }
  | { op: "updateRelationship"; id: string }
  | { op: string };

export interface CrossOwnerRelationship {
  relationshipId: string;
  sourceBlockId: string;
  targetBlockId: string;
  sourceType: BlockType;
  targetType: BlockType;
  sourceOwner: OwnerView;
  targetOwner: OwnerView;
}

/**
 * Every added or updated Relationship whose endpoints are owned by different views. Endpoint
 * types come from the document, from blocks added in the same Change_Set, and from a type
 * change an `updateBlock` makes. An endpoint that cannot be found is not reported here (the
 * apply step reports it).
 */
export function findCrossOwnerRelationships(
  doc: Pick<OmniDocument, "blocks" | "relationships">,
  ops: readonly RelationshipRuleOp[],
): CrossOwnerRelationship[] {
  const types = new Map<string, BlockType>(doc.blocks.map((b) => [b.id, b.type]));
  for (const op of ops) {
    if (op.op === "addBlock") {
      const { block } = op as Extract<RelationshipRuleOp, { op: "addBlock" }>;
      types.set(block.id, block.type);
    } else if (op.op === "updateBlock") {
      const u = op as Extract<RelationshipRuleOp, { op: "updateBlock" }>;
      if (u.changes?.type) types.set(u.id, u.changes.type);
    }
  }

  const merged = { blocks: [...types].map(([id, type]) => ({ id, type })) } as Pick<OmniDocument, "blocks">;

  const ends = new Map<string, { sourceBlockId: string; targetBlockId: string }>();
  const checked: string[] = [];
  for (const r of doc.relationships) ends.set(r.id, r);
  for (const op of ops) {
    if (op.op === "addRelationship") {
      const { relationship } = op as Extract<RelationshipRuleOp, { op: "addRelationship" }>;
      ends.set(relationship.id, relationship);
      checked.push(relationship.id);
    } else if (op.op === "updateRelationship") {
      checked.push((op as Extract<RelationshipRuleOp, { op: "updateRelationship" }>).id);
    }
  }

  const found: CrossOwnerRelationship[] = [];
  const seen = new Set<string>();
  for (const id of checked) {
    if (seen.has(id)) continue;
    seen.add(id);
    const rel = ends.get(id);
    if (!rel) continue;
    const sourceType = types.get(rel.sourceBlockId);
    const targetType = types.get(rel.targetBlockId);
    if (!sourceType || !targetType) continue;
    // Both endpoints resolve here, so a null owner means the owners differ.
    if (relationshipOwner(merged, rel) !== null) continue;
    const sourceOwner = ownerOf(sourceType);
    const targetOwner = ownerOf(targetType);
    found.push({
      relationshipId: id,
      sourceBlockId: rel.sourceBlockId,
      targetBlockId: rel.targetBlockId,
      sourceType,
      targetType,
      sourceOwner,
      targetOwner,
    });
  }
  return found;
}

/** Plain-language message for one finding. Used by the server retry message and the legacy routes. */
export function describeCrossOwnerRelationship(c: CrossOwnerRelationship): string {
  const link =
    c.sourceOwner === "text" || c.targetOwner === "text"
      ? " A derived block is linked to its source only through its origin refs, never through a relationship."
      : "";
  return (
    `Relationship "${c.relationshipId}" joins a ${c.sourceType} block (${c.sourceOwner}) and a ${c.targetType} block (${c.targetOwner}). ` +
    `A relationship must join two blocks of the same view.${link}`
  );
}
