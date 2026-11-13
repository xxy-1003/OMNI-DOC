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
 *   view switches / page unload can flush it.
 * - `reset` discards the draft without committing — used right before a
 *   structural action (split, merge, exit list…) that writes the block's new
 *   content to the store itself, so the view shows the canonical result.
 * - `release` commits any dirty draft and ends editing (on blur).
 *
 * Only dirty drafts are ever committed: a draft that has been superseded by
 * a structural action must never overwrite the canonical content.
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

  const commit = useCallback(() => {
    window.clearTimeout(timerRef.current);
    clearPendingEdit(key);
    if (dirtyRef.current && draftRef.current !== null) {
      dirtyRef.current = false;
      commitBlockContent(documentId, blockId, draftRef.current);
    }
  }, [documentId, blockId, key]);

  const update = useCallback(
    (value: T, immediate = false) => {
      draftRef.current = value;
      dirtyRef.current = true;
      setDraft(value);
      window.clearTimeout(timerRef.current);
      if (immediate) {
        commit();
      } else {
        setPendingEdit(key, commit);
        timerRef.current = window.setTimeout(commit, IDLE_COMMIT_MS);
      }
    },
    [commit, key]
  );

  const reset = useCallback(() => {
    window.clearTimeout(timerRef.current);
    clearPendingEdit(key);
    dirtyRef.current = false;
    draftRef.current = null;
    setDraft(null);
  }, [key]);

  const release = useCallback(() => {
    commit();
    draftRef.current = null;
    setDraft(null);
  }, [commit]);

  // Safety net only: drafts are normally committed on blur, on idle, or by
  // flushPendingEdits() before a view switch. Committing writes straight into
  // the store, so persistence does not depend on this component staying alive.
  useEffect(() => commit, [commit]);

  return { value: draft ?? canonical, update, reset, release, commit };
}
