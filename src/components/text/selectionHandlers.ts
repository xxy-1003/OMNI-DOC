import { visibleBlocksForView } from "../../core/document";
import { useDocumentStore } from "../../store/documentStore";
import { useSelectionStore } from "../../store/selectionStore";
import { applySelectionGesture } from "../shared/selectionModel";

/** Applies a click gesture on a Block to the shared selection. */
export function selectTextBlock(
  blockId: string,
  modifiers: { shift: boolean; ctrlOrMeta: boolean }
): void {
  const { selectedBlockIds: current, setSelection } = useSelectionStore.getState();
  // A range runs over the blocks this view shows, never over blocks that belong to other views.
  const ordered = visibleBlocksForView(useDocumentStore.getState().document, "text").map((b) => b.id);
  setSelection(applySelectionGesture(current, blockId, ordered, modifiers));
}

/** Escape while no draft is being edited clears the selection. */
export function handleTextViewKeyDown(
  key: string,
  target: { closest: (selector: string) => unknown }
): void {
  if (key === "Escape" && !target.closest("textarea, input, select")) {
    useSelectionStore.getState().clearSelection();
  }
}
