/**
 * Mind Map editing rules that do not depend on React.
 */
import { isOwnedBy } from "../document/ownership";
import type { OmniDocument } from "../document/types";

export type Reattachment = { parentId: string; childId: string };

/**
 * Deleting a Mind Map node must not cut its children loose from the map. The children are attached
 * to the deleted node's parent instead (to each parent, if it has several). A node with no parent
 * is a root: its children simply become roots. Pairs that are already connected are skipped.
 *
 * Only concept nodes take part: a link to a block that another view owns is not part of the tree.
 */
export function reattachPlan(doc: Pick<OmniDocument, "blocks" | "relationships">, nodeId: string): Reattachment[] {
  const concept = new Set(doc.blocks.filter((b) => isOwnedBy(b, "mindmap")).map((b) => b.id));
  if (!concept.has(nodeId)) return [];
  const tree = doc.relationships.filter(
    (r) => r.type === "parent-child" && concept.has(r.sourceBlockId) && concept.has(r.targetBlockId),
  );
  const parents = tree.filter((r) => r.targetBlockId === nodeId).map((r) => r.sourceBlockId);
  const children = tree.filter((r) => r.sourceBlockId === nodeId).map((r) => r.targetBlockId);
  const existing = new Set(tree.map((r) => `${r.sourceBlockId}>${r.targetBlockId}`));

  const plan: Reattachment[] = [];
  for (const parentId of new Set(parents)) {
    for (const childId of new Set(children)) {
      if (parentId === childId || parentId === nodeId || childId === nodeId) continue;
      if (existing.has(`${parentId}>${childId}`)) continue;
      plan.push({ parentId, childId });
    }
  }
  return plan;
}
