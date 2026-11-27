import { translateSelection } from "../../core/views";
import { useDocumentStore } from "../../store/documentStore";
import { useSelectionStore } from "../../store/selectionStore";
import type { AppMode } from "../shell/viewMode";

/**
 * Called when the user changes views. Each view shows only some of the blocks, so the selection is
 * mapped to what the new view shows (see translateSelection). Nothing is selected that the new view
 * cannot show, which also means the assistant is never given a selection the user cannot see.
 */
export function translateSelectionForSwitch(from: AppMode, to: AppMode): void {
  const { selectedBlockIds, setSelection } = useSelectionStore.getState();
  if (selectedBlockIds.length === 0) return;
  const next = translateSelection(selectedBlockIds, from, to, useDocumentStore.getState().document);
  if (next.length !== selectedBlockIds.length || next.some((id, i) => id !== selectedBlockIds[i])) setSelection(next);
}
