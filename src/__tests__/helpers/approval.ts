import type { useDocumentStore } from "../../store/documentStore";

type State = ReturnType<typeof useDocumentStore.getState>;

/**
 * For tests about rules other than original-text protection (scope, staleness, saving, undo).
 * The store refuses changes to original text unless the caller confirms them, as a user does with
 * the approval checkbox. This wrapper confirms every apply, so those tests can use ordinary
 * paragraph edits. Tests of the protection itself call the store directly instead.
 */
export function withApproval(state: State): State {
  return {
    ...state,
    applyAssistantChangeSet: (documentId, changeSet, options) =>
      state.applyAssistantChangeSet(documentId, changeSet, { ...options, confirmedSourceChange: true }),
  };
}
