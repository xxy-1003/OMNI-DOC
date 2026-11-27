import { useCallback, useEffect, useRef, useState } from "react";
import type { ContentBlock } from "../../core/document";
import { commitBlockContent } from "../text/draftCommit";
import { isInlineEditable } from "./blockUtils";
import { clearPendingEdit, nodeDraftKey, setPendingEdit } from "./pendingEdits";

/** What the node edit input shows: the stored string with its markers (NR11.8). */
export function nodeEditValue(block: ContentBlock): string {
  return block.content as string;
}

/**
 * Inline editing of a Mind Map or Flowchart node's text.
 *
 * The draft is kept in the pending-edit registry as soon as it changes, exactly like a Text block's
 * draft. Switching views, switching documents and page unload therefore commit it first, and a draft
 * that cannot be committed is kept and shown, never dropped.
 */
export function useNodeEdit(_view: "mindmap" | "flowchart", documentId: string, report: (message: string) => void) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraftState] = useState("");
  const draft = useRef<{ id: string; value: string } | null>(null);
  const registered = useRef<string | null>(null);

  // Commits the draft. Throws if it cannot be committed; the draft then stays registered and visible.
  const flush = useCallback(() => {
    const current = draft.current;
    if (!current) return;
    const key = nodeDraftKey(documentId, current.id);
    // An empty node is not saved: the text was cleared, so the old text stays.
    if (current.value.trim()) commitBlockContent(documentId, current.id, current.value);
    clearPendingEdit(key);
    registered.current = null;
    draft.current = null;
    setEditingId(null);
    setEditDraftState("");
  }, [documentId]);

  const startEdit = useCallback(
    (block: ContentBlock) => {
      if (!isInlineEditable(block)) return;
      const stored = nodeEditValue(block);
      draft.current = { id: block.id, value: stored };
      setEditingId(block.id);
      setEditDraftState(stored);
    },
    [],
  );

  const setEditDraft = useCallback(
    (value: string) => {
      const current = draft.current;
      if (!current) return;
      current.value = value;
      setEditDraftState(value);
      const key = nodeDraftKey(documentId, current.id);
      setPendingEdit(key, flush);
      registered.current = key;
    },
    [documentId, flush],
  );

  /** Commit now (blur or Enter). Returns false, with the draft kept, if it could not be saved. */
  const commitEdit = useCallback((): boolean => {
    try {
      flush();
      return true;
    } catch (error) {
      report(error instanceof Error ? error.message : "Your edit could not be saved. It has been kept.");
      return false;
    }
  }, [flush, report]);

  /** Escape: drop the draft. The node keeps its saved text. */
  const cancelEdit = useCallback(() => {
    if (registered.current) clearPendingEdit(registered.current);
    registered.current = null;
    draft.current = null;
    setEditingId(null);
    setEditDraftState("");
  }, []);

  // Safety net, as for Text blocks: a draft is committed when the editor goes away.
  useEffect(
    () => () => {
      try {
        flush();
      } catch {
        // stays in the registry; the next flush retries it
      }
    },
    [flush],
  );

  return { editingId, editDraft, startEdit, setEditDraft, commitEdit, cancelEdit };
}
