/**
 * Positions in a view that shows only some of the blocks. The document keeps one list of every
 * block, so an index in what the user sees is not an index in the document. Pure.
 */
import { visibleBlocksForView, type OwnerView } from "../document/ownership";
import type { OmniDocument } from "../document/types";

/** The block next to this one among the blocks the view shows, or null at either end. */
export function visibleNeighbour(
  doc: Pick<OmniDocument, "blocks">,
  view: OwnerView,
  blockId: string,
  delta: -1 | 1,
) {
  const shown = visibleBlocksForView(doc, view);
  const at = shown.findIndex((b) => b.id === blockId);
  return at === -1 ? null : (shown[at + delta] ?? null);
}

/**
 * The document index to move a block to so that it passes the next block the view shows. Blocks
 * the view does not show keep their order. Null when the block is already first or last in the view.
 */
export function moveTargetIndex(
  doc: Pick<OmniDocument, "blocks">,
  view: OwnerView,
  blockId: string,
  delta: -1 | 1,
): number | null {
  const neighbour = visibleNeighbour(doc, view, blockId, delta);
  if (!neighbour) return null;
  const target = doc.blocks.findIndex((b) => b.id === neighbour.id);
  return target === -1 ? null : target;
}
