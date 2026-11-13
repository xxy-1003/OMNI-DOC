import { useCallback, useEffect, useRef, useState } from "react";
import type { ContentBlock } from "../../core/document";
import { clearPendingEdit, setPendingEdit } from "../shared/pendingEdits";
import { commitBlockContent } from "./draftCommit";

const IDLE_COMMIT_MS = 600;

/**
 * Temporary editing draft for one block.
 *
 * - `value` is the draft while editing, otherwise the canonical content.
 * - `update` changes the draft and marks it dirty; it is committed after a
 *   short idle delay (or immediately) and registered as a pending edit so
 *   view switches, page unload and document lifecycle actions can flush it.
 * - `commit` commits a dirty draft now (used synchronously on blur).
 * - `reset` discards the draft without committing — used right after a
 *   structural action (split, merge, exit list…) has written the block's new
 *   content to the store, so the view shows the canonical result.
 * - `release` commits any dirty draft and ends editing (deferred blur).
 *
 * Only dirty drafts are ever committed, and a committed draft is dropped
 * immediately, so a draft never outlives its unsaved typing: it can't
 * overwrite a later structural change or document replacement.
 *
 * If a commit fails, the draft stays dirty, visible and registered as a
 * pending edit (the error is surfaced through the store's `error` field by
 * commitBlockContent), so it can be retried and lifecycle actions abort.
 */
export function useBlockDraft<T extends ContentBlock["content"]>(
  documentId: string,
  blockId: string,
  canonical: T
) {
  const [draft, setDraft] = useState<T | null>(null);
  const draftRef = useRef<T | null>(null);
  const dirtyRef = useRef(false);
  const timerRef = useRef<number | undefined>(undefined);
  const key = `text:${documentId}:${blockId}`;

  // Registry flush callback: throws if the draft could not be committed.
  const commitOrThrow = useCallback(() => {
    window.clearTimeout(timerRef.current);
    if (!dirtyRef.current || draftRef.current === null) {
      clearPendingEdit(key);
      return;
    }
    commitBlockContent(documentId, blockId, draftRef.current); // may throw
    dirtyRef.current = false;
    clearPendingEdit(key);
    // Once committed, show the canonical content again (identical text, so
    // the caret doesn't move). A draft is therefore only ever displayed while
    // it has unsaved typing, and later document replacements (e.g. an AI
    // edit) can never be hidden — or overwritten — by a stale draft.
    draftRef.current = null;
    setDraft(null);
  }, [documentId, blockId, key]);

  // For blur / idle / unmount: the error has already been surfaced via the
  // store, and the draft stays registered, so callers only need the outcome.
  const commit = useCallback((): boolean => {
    try {
      commitOrThrow();
      return true;
    } catch {
      return false;
    }
  }, [commitOrThrow]);

  const update = useCallback(
    (value: T, immediate = false) => {
      draftRef.current = value;
      dirtyRef.current = true;
      setDraft(value);
      window.clearTimeout(timerRef.current);
      setPendingEdit(key, commitOrThrow);
      if (immediate) {
        commit();
      } else {
        timerRef.current = window.setTimeout(commit, IDLE_COMMIT_MS);
      }
    },
    [commit, commitOrThrow, key]
  );

  const reset = useCallback(() => {
    window.clearTimeout(timerRef.current);
    clearPendingEdit(key);
    dirtyRef.current = false;
    draftRef.current = null;
    setDraft(null);
  }, [key]);

  const release = useCallback(() => {
    // Keep the draft visible if it could not be committed.
    if (!commit()) return;
    draftRef.current = null;
    setDraft(null);
  }, [commit]);

  // Safety net only: drafts are normally committed on blur, on idle, or by a
  // flush. If this final commit fails, the callback stays in the registry and
  // is retried by the next flush (lifecycle actions abort until it succeeds).
  useEffect(() => () => void commit(), [commit]);

  return { value: draft ?? canonical, update, reset, release, commit };
}
