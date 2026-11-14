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

export class DraftCommitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DraftCommitError";
  }
}

/**
 * Reject a draft commit: surface the message through the store's existing
 * error mechanism, then throw so the caller keeps the draft and any lifecycle
 * action is aborted. Shared by the Text and Grid editors.
 */
export function rejectDraft(message: string): never {
  useDocumentStore.setState({ error: message });
  throw new DraftCommitError(message);
}

const fail = rejectDraft;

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
 *
 * Throws DraftCommitError (after setting the store's `error`) if the draft
 * could not be applied — e.g. while a document is loading. Callers must keep
 * the draft in that case.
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
    fail("Your latest edit could not be saved because a document is loading. It has been kept — please try again.");
  }

  // Asynchronous save failures are handled by the store: it sets `error`
  // (SaveStatus offers Retry) and keeps the unsaved copy, and any lifecycle
  // action aborts in drainQueue. Synchronous failures (e.g. validation) are
  // detected by the post-condition below, so nothing is silently dropped.
  state.updateContentBlock(blockId, { content }).catch(() => {});

  const applied = useDocumentStore
    .getState()
    .document.blocks.find((b) => b.id === blockId);
  if (!applied || !sameContent(applied.content, content)) {
    fail("Your latest edit could not be applied to the document. It has been kept — please try again.");
  }

  return "committed";
}
