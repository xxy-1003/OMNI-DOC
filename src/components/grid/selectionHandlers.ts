import type { KeyboardEvent, MouseEvent } from "react";

import { visibleBlocksForView } from "../../core/document";
import { useDocumentStore } from "../../store/documentStore";
import { useSelectionStore } from "../../store/selectionStore";
import { applySelectionGesture } from "../shared/selectionModel";

/** Select a sheet (table block) as one block. A range runs over the tables the Grid shows. Writes no document. */
export function selectGridBlock(blockId: string, modifiers: { shift: boolean; ctrlOrMeta: boolean }) {
  const { selectedBlockIds: current, setSelection: setBlockSelection } = useSelectionStore.getState();
  setBlockSelection(
    applySelectionGesture(
      current,
      blockId,
      visibleBlocksForView(useDocumentStore.getState().document, "grid").map((b) => b.id),
      modifiers
    )
  );
}

/** Block selection gesture on a sheet's bar (the gutter). Clicks on inner controls are ignored. */
export function handleGridGutterClick(e: MouseEvent<HTMLElement>, blockId: string) {
  if ((e.target as HTMLElement).closest("button, select, textarea, input, .sheet")) return;
  selectGridBlock(blockId, { shift: e.shiftKey, ctrlOrMeta: e.ctrlKey || e.metaKey });
}

/** Escape on a focused sheet bar clears the block selection. Returns true when handled. */
export function handleGridCellEscape(e: KeyboardEvent<HTMLElement>): boolean {
  if (e.key !== "Escape") return false;
  useSelectionStore.getState().clearSelection();
  return true;
}
