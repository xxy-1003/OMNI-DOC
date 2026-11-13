import type { ContentBlock } from "../../core/document";
import { useDocumentStore } from "../../store/documentStore";

export type CommitResult = "committed" | "unchanged" | "skipped";

export function sameContent(
  a: ContentBlock["content"],
  b: ContentBlock["content"]
): boolean {
  if (typeof a === "string" || typeof b === "string") return a === b;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => item === b[i]);
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Commit an editor draft into the canonical document store.
 *
 * The store applies the change synchronously (before its first `await`), so
 * when this returns "committed" the draft is already part of the canonical
 * document; persistence is then owned by the store's save queue.
 *
 * Returns "skipped" if the draft no longer applies (another document was
 * opened, or the block was deleted) so that stale drafts never overwrite
 * unrelated content.
 */
export function commitBlockContent(
  documentId: string,
  blockId: string,
  content: ContentBlock["content"]
): CommitResult {
  const state = useDocumentStore.getState();

  if (state.document.id !== documentId) return "skipped";

  const block = state.document.blocks.find((b) => b.id === blockId);
  if (!block) return "skipped";

  if (sameContent(block.content, content)) return "unchanged";

  if (state.isLoading) {
    useDocumentStore.setState({
      error: "An edit could not be applied because the document was loading.",
    });
    return "skipped";
  }

  // Save failures are surfaced by the store (error + SaveStatus retry); the
  // edit itself is already in the canonical document, so nothing is lost.
  state.updateContentBlock(blockId, { content }).catch(() => {});
  return "committed";
}
