import { create } from "zustand";

import { pruneSelection } from "../components/shared/selectionModel";
import { useDocumentStore } from "./documentStore";

export interface SelectionState {
  selectedBlockIds: string[];
  setSelection: (ids: string[]) => void;
  clearSelection: () => void;
}

export const useSelectionStore = create<SelectionState>((set) => ({
  selectedBlockIds: [],
  // Drop duplicates, keep first-occurrence order.
  setSelection: (ids) => set({ selectedBlockIds: [...new Set(ids)] }),
  clearSelection: () => set({ selectedBlockIds: [] }),
}));

// Subscribe once: keep the selection consistent with the current Document.
useDocumentStore.subscribe((state, prev) => {
  const doc = state.document;
  const selection = useSelectionStore.getState().selectedBlockIds;
  if (selection.length === 0) return;

  if (doc.id !== prev.document.id) {
    useSelectionStore.getState().clearSelection();
    return;
  }
  if (doc.blocks === prev.document.blocks) return;

  const pruned = pruneSelection(
    selection,
    doc.blocks.map((b) => b.id)
  );
  if (pruned.length !== selection.length) {
    useSelectionStore.setState({ selectedBlockIds: pruned });
  }
});
