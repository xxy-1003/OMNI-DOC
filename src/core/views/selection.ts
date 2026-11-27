/**
 * Selection across views. Pure: no React, no stores.
 *
 * Each view shows only some of the blocks, so a selection made in one view has to be mapped when
 * the user changes views, and blocks that are linked by provenance can be highlighted.
 */
import { isVisibleIn, type OwnerView } from "../document/ownership";
import type { OmniDocument } from "../document/types";
import { derivedBlocksOf, sourcesOf } from "./usage";

/**
 * The selection to use in `toView` for a selection made in `fromView`.
 *
 * A selected block that the new view shows stays selected. One that it does not show is replaced
 * by the blocks it is linked to through `origin` (an original block by the blocks derived from it,
 * a derived block by its sources) that the new view does show. Blocks with no such link are
 * dropped from the selection, never from the document. Order is kept and there are no duplicates.
 */
export function translateSelection(
  ids: readonly string[],
  fromView: OwnerView,
  toView: OwnerView,
  doc: Pick<OmniDocument, "blocks">,
): string[] {
  const byId = new Map(doc.blocks.map((b) => [b.id, b]));
  const out: string[] = [];
  const add = (id: string) => {
    if (!out.includes(id)) out.push(id);
  };
  for (const id of ids) {
    const block = byId.get(id);
    if (!block) continue;
    if (fromView === toView || isVisibleIn(block, toView)) {
      if (isVisibleIn(block, toView)) add(id);
      continue;
    }
    const linked = isVisibleIn(block, "text") ? derivedBlocksOf(id, doc) : sourcesOf(block, doc);
    for (const other of linked) if (isVisibleIn(other, toView)) add(other.id);
  }
  return out;
}

/**
 * Blocks to highlight because they are linked, through provenance, to a selected block. The
 * selected blocks themselves are not included. Linked blocks in views that are not on screen are
 * simply not drawn.
 */
export function linkedBlockIds(selectedIds: readonly string[], doc: Pick<OmniDocument, "blocks">): Set<string> {
  const selected = new Set(selectedIds);
  const linked = new Set<string>();
  for (const id of selectedIds) {
    const block = doc.blocks.find((b) => b.id === id);
    if (!block) continue;
    for (const other of derivedBlocksOf(id, doc)) linked.add(other.id);
    for (const other of sourcesOf(block, doc)) linked.add(other.id);
  }
  for (const id of selected) linked.delete(id);
  return linked;
}
