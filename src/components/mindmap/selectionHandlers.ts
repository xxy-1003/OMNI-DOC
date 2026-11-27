import { visibleBlocksForView } from "../../core/document";
import { useDocumentStore } from "../../store/documentStore";
import { useSelectionStore } from "../../store/selectionStore";
import { applySelectionGesture } from "../shared/selectionModel";

// Pointer travel (px) below which a press/release on a node counts as a click, not a drag.
export const DRAG_THRESHOLD = 4;

/** True when pointer travel is below the drag threshold (a click, not a drag). */
export function isNodeClick(moved: number): boolean {
  return moved < DRAG_THRESHOLD;
}

/** Applies a node click gesture to the shared selection store. */
export function selectNodeFromGesture(
  blockId: string,
  modifiers: { shift: boolean; ctrlOrMeta: boolean }
): void {
  const { selectedBlockIds: current, setSelection } = useSelectionStore.getState();
  setSelection(
    applySelectionGesture(
      current,
      blockId,
      visibleBlocksForView(useDocumentStore.getState().document, "mindmap").map((b) => b.id),
      modifiers
    )
  );
}

/** Escape clears the Block selection. Returns true when it handled the key. */
export function clearSelectionOnEscape(key: string): boolean {
  if (key !== "Escape") return false;
  useSelectionStore.getState().clearSelection();
  return true;
}
