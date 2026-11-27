import { useStore } from "zustand";

import { useDocumentStore } from "../../store/documentStore";
import { useSelectionStore } from "../../store/selectionStore";
import { selectionChipModel } from "./selectionChipModel";

export function SelectionChip() {
  const selectedBlockIds = useStore(useSelectionStore, (s) => s.selectedBlockIds);
  const clearSelection = useStore(useSelectionStore, (s) => s.clearSelection);
  const document = useStore(useDocumentStore, (s) => s.document);

  const { visible, label } = selectionChipModel(selectedBlockIds, document);
  if (!visible) return null;

  return (
    <div className="chat-selection-chip" role="status">
      <span className="chat-selection-chip__label">{label}</span>
      <button
        type="button"
        className="chat-selection-chip__clear"
        aria-label="Clear selection"
        onClick={clearSelection}
      >
        ×
      </button>
    </div>
  );
}
