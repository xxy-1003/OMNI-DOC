import { useSelectionStore } from "../../store/selectionStore";
import { applySelectionGesture } from "../shared/selectionModel";

/** Applies a node click gesture to the shared Block selection. */
export function selectFlowchartNode(
  blockId: string,
  orderedBlockIds: string[],
  modifiers: { shift: boolean; ctrlOrMeta: boolean }
): void {
  useSelectionStore
    .getState()
    .setSelection(
      applySelectionGesture(
        useSelectionStore.getState().selectedBlockIds,
        blockId,
        orderedBlockIds,
        modifiers
      )
    );
}

/** Edge click toggles the edge selection only; it never touches the Block selection. */
export function toggleFlowchartEdge(current: string | null, edgeId: string): string | null {
  return edgeId === current ? null : edgeId;
}

export type FlowchartKeyAction =
  | { type: "escape" }
  | { type: "delete-edge"; edgeId: string }
  | null;

/** Maps a key press to an action. Delete/Backspace only ever targets the selected edge. */
export function flowchartKeyAction(
  key: string,
  selectedEdgeId: string | null
): FlowchartKeyAction {
  if (key === "Escape") return { type: "escape" };
  if ((key === "Delete" || key === "Backspace") && selectedEdgeId) {
    return { type: "delete-edge", edgeId: selectedEdgeId };
  }
  return null;
}
