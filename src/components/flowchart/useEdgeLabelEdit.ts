import { useCallback, useEffect, useRef, useState } from "react";
import { useDocumentStore } from "../../store/documentStore";
import { rejectDraft } from "../text/draftCommit";
import { clearPendingEdit, setPendingEdit } from "../shared/pendingEdits";

/** Registry key of a Flowchart edge-label draft. */
export function edgeLabelDraftKey(documentId: string, relationshipId: string): string {
  return `edge:${documentId}:${relationshipId}`;
}

/**
 * Commits a relationship label through the normal store action (`updateRelationship`).
 * Returns "skipped" if the document or relationship is gone, "unchanged" if the label is the same.
 * Throws, with the store's `error` set, if the edit could not be applied, so the draft is kept.
 */
export function commitRelationshipLabel(
  documentId: string,
  relationshipId: string,
  label: string
): "committed" | "unchanged" | "skipped" {
  const state = useDocumentStore.getState();
  if (state.document.id !== documentId) return "skipped";
  const rel = state.document.relationships.find((r) => r.id === relationshipId);
  if (!rel) return "skipped";
  const next = label.trim() === "" ? undefined : label.trim();
  if ((rel.label ?? undefined) === next) return "unchanged";
  const fail = rejectDraft;
  if (state.isLoading) {
    fail("Your latest edit could not be saved because a document is loading. It has been kept, please try again.");
  }
  state.updateRelationship(relationshipId, { label: next }).catch(() => {});
  const applied = useDocumentStore.getState().document.relationships.find((r) => r.id === relationshipId);
  if (!applied || (applied.label ?? undefined) !== next) {
    fail("Your latest edit could not be applied to the document. It has been kept, please try again.");
  }
  return "committed";
}

/**
 * Inline editing of a Flowchart edge label. The draft lives in the pending-edit registry from the
 * first keystroke, like node drafts, so view switches and document changes commit it first.
 */
export function useEdgeLabelEdit(documentId: string, report: (message: string) => void) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftText, setDraftText] = useState("");
  const draft = useRef<{ id: string; value: string } | null>(null);
  const registered = useRef<string | null>(null);

  const flush = useCallback(() => {
    const current = draft.current;
    if (!current) return;
    const key = edgeLabelDraftKey(documentId, current.id);
    commitRelationshipLabel(documentId, current.id, current.value);
    clearPendingEdit(key);
    registered.current = null;
    draft.current = null;
    setEditingId(null);
    setDraftText("");
  }, [documentId]);

  const startEdit = useCallback((id: string, label: string | undefined) => {
    draft.current = { id, value: label ?? "" };
    setEditingId(id);
    setDraftText(label ?? "");
  }, []);

  const setEditDraft = useCallback(
    (value: string) => {
      const current = draft.current;
      if (!current) return;
      current.value = value;
      setDraftText(value);
      const key = edgeLabelDraftKey(documentId, current.id);
      setPendingEdit(key, flush);
      registered.current = key;
    },
    [documentId, flush]
  );

  const commitEdit = useCallback((): boolean => {
    try {
      flush();
      return true;
    } catch (error) {
      report(error instanceof Error ? error.message : "Your edit could not be saved. It has been kept.");
      return false;
    }
  }, [flush, report]);

  const cancelEdit = useCallback(() => {
    if (registered.current) clearPendingEdit(registered.current);
    registered.current = null;
    draft.current = null;
    setEditingId(null);
    setDraftText("");
  }, []);

  useEffect(
    () => () => {
      try {
        flush();
      } catch {
        // stays in the registry; the next flush retries it
      }
    },
    [flush]
  );

  return { editingId, draftText, startEdit, setEditDraft, commitEdit, cancelEdit };
}
