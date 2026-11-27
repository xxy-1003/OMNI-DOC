/** Labels and the "Add manually" action of the empty-view state (T4.10). */
import type { OwnerView } from "../../core/document";
import { createTable } from "../../core/document/tableUtils";
import { useDocumentStore } from "../../store/documentStore";

export type EmptyableView = Exclude<OwnerView, "text">;

export const VIEW_LABEL: Record<OwnerView, string> = {
  text: "Text",
  grid: "Grid",
  mindmap: "Mind Map",
  flowchart: "Flowchart",
};

/** "Text", "Text and Grid", "Text, Grid and Mind Map". */
export function joinViewNames(views: readonly OwnerView[]): string {
  const names = views.map((v) => VIEW_LABEL[v]);
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** Creates exactly one block of the type the view owns, through the existing store add actions. */
export async function addManually(view: EmptyableView): Promise<void> {
  const store = useDocumentStore.getState();
  if (view === "grid") {
    const at = store.document.blocks.length;
    await store.insertContentBlock(at, { id: crypto.randomUUID(), type: "table", content: createTable() });
    return;
  }
  if (view === "mindmap") {
    await store.addContentBlock("concept", "New concept");
    return;
  }
  await store.addContentBlock("process", "New process");
}
