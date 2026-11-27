import type { OmniDocument } from "../../core/document";
import { pruneSelection } from "../shared/selectionModel";

export interface SelectionChipModel {
  visible: boolean;
  label: string;
}

/** Pure chip logic: counts selected ids that still exist in the document. */
export function selectionChipModel(
  selectedIds: readonly string[],
  document: Pick<OmniDocument, "blocks">
): SelectionChipModel {
  const count = new Set(
    pruneSelection(
      selectedIds,
      document.blocks.map((b) => b.id)
    )
  ).size;
  if (count === 0) return { visible: false, label: "" };
  return { visible: true, label: `${count} ${count === 1 ? "block" : "blocks"} selected` };
}
