/**
 * Mind Map store actions that are not React (design 10.3, NR10.2, NR10.3). Every write goes
 * through the existing document store actions, so validation, saving and undo bookkeeping are
 * the same as for any other edit.
 */
import { blocksForView } from "../../core/document";
import { reattachPlan } from "../../core/views";
import { useDocumentStore } from "../../store/documentStore";
import { withoutNodePositions } from "./mindmapModel";

export type ActionResult = { ok: true; id?: string } | { ok: false; error: string };

const message = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

/** Adds an authored concept node (no origin, so the Mind Map owns it) as a child of `parentId`. */
export async function addChildNode(parentId: string, content = "New concept"): Promise<ActionResult> {
  const store = useDocumentStore.getState();
  const parent = blocksForView(store.document, "mindmap").find((b) => b.id === parentId);
  if (!parent) return { ok: false, error: "Select a Mind Map node first." };
  try {
    const id = await store.insertContentBlock(store.document.blocks.length, {
      id: crypto.randomUUID(),
      type: "concept",
      content,
    });
    const result = await useDocumentStore.getState().addRelationship(parentId, id, "parent-child");
    if (!result.ok) return { ok: false, error: result.error };
    return { ok: true, id };
  } catch (e) {
    return { ok: false, error: message(e, "Failed to save node.") };
  }
}

/** Removes the saved positions of the Mind Map nodes. Entries for other blocks are kept. */
export async function clearMindMapPositions(): Promise<ActionResult> {
  const store = useDocumentStore.getState();
  const saved = store.document.views.mindMap?.nodePositions;
  const nodeIds = blocksForView(store.document, "mindmap").map((b) => b.id);
  const remaining = withoutNodePositions(saved, nodeIds);
  if (Object.keys(remaining).length === Object.keys(saved ?? {}).length) return { ok: true };
  try {
    await store.setViewNodePositions("mindMap", remaining);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: message(e, "Failed to save layout.") };
  }
}

/**
 * Deletes a node after attaching its children to its parent. The node is deleted only if every
 * re-attachment succeeded. The subtree is never deleted.
 */
export async function deleteMindMapNode(blockId: string): Promise<ActionResult> {
  const store = useDocumentStore.getState();
  try {
    for (const { parentId, childId } of reattachPlan(store.document, blockId)) {
      const result = await useDocumentStore.getState().addRelationship(parentId, childId, "parent-child");
      if (!result.ok) return { ok: false, error: `${result.error} The node was not deleted.` };
    }
    await useDocumentStore.getState().deleteContentBlock(blockId);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: message(e, "Failed to delete node.") };
  }
}
