/**
 * Document-level checks on provenance (`origin`). Pure, shared by the server and the client.
 * The schema checks one block on its own; these checks need the whole document:
 *
 *   - a reference never points at the block that holds it                ("self")
 *   - a reference points only at original text blocks, never at another
 *     derived block, so there are no chains of derivation                ("chain")
 *
 * A reference to a block that no longer exists is NOT an issue. It is a valid stored state, shown
 * as "source missing", because deleting a source never deletes what was derived from it.
 */
import { isSourceBlock } from "./ownership";
import type { ContentBlock, OmniDocument } from "./types";

export type OriginIssue = { blockId: string; refBlockId: string; reason: "self" | "chain" };

/** The block ids a block's provenance points at (title references have none). */
export function referencedBlockIds(block: Pick<ContentBlock, "origin">): string[] {
  const ids = new Set<string>();
  for (const ref of block.origin?.refs ?? []) {
    if (ref.kind !== "title") ids.add(ref.blockId);
  }
  return [...ids];
}

export function findOriginIssues(doc: Pick<OmniDocument, "blocks">): OriginIssue[] {
  const byId = new Map(doc.blocks.map((b) => [b.id, b]));
  const issues: OriginIssue[] = [];
  for (const block of doc.blocks) {
    for (const refBlockId of referencedBlockIds(block)) {
      if (refBlockId === block.id) {
        issues.push({ blockId: block.id, refBlockId, reason: "self" });
        continue;
      }
      const target = byId.get(refBlockId);
      if (target && !isSourceBlock(target)) issues.push({ blockId: block.id, refBlockId, reason: "chain" });
    }
  }
  return issues;
}

export function describeOriginIssue(issue: OriginIssue): string {
  return issue.reason === "self"
    ? `Block "${issue.blockId}" cannot be derived from itself.`
    : `Block "${issue.blockId}" cannot be derived from "${issue.refBlockId}": only original text can be a source.`;
}

/** The parts of a Change_Set operation the provenance check reads. */
type OriginOp =
  | { op: "addBlock"; block: ContentBlock }
  | { op: "updateBlock"; id: string; changes: Partial<ContentBlock> }
  | { op: "deleteBlock"; id: string }
  | { op: string };

/**
 * Provenance issues on the blocks a Change_Set adds or edits, found on the Document the
 * operations would produce. Issues on blocks the Change_Set does not touch are not reported, so
 * a stored problem never blocks an unrelated change. Needs no apply step, so a validator can run
 * before the operations are applied.
 */
export function findOriginIssuesForOperations(
  doc: Pick<OmniDocument, "blocks">,
  operations: readonly OriginOp[],
): OriginIssue[] {
  const blocks = new Map<string, ContentBlock>(doc.blocks.map((b) => [b.id, b]));
  const touched = new Set<string>();
  for (const op of operations) {
    if (op.op === "addBlock") {
      const add = op as Extract<OriginOp, { op: "addBlock" }>;
      blocks.set(add.block.id, add.block);
      touched.add(add.block.id);
    } else if (op.op === "updateBlock") {
      const upd = op as Extract<OriginOp, { op: "updateBlock" }>;
      const current = blocks.get(upd.id);
      if (current) blocks.set(upd.id, { ...current, ...upd.changes });
      touched.add(upd.id);
    } else if (op.op === "deleteBlock") {
      blocks.delete((op as Extract<OriginOp, { op: "deleteBlock" }>).id);
    }
  }
  return findOriginIssues({ blocks: [...blocks.values()] }).filter((issue) => touched.has(issue.blockId));
}
