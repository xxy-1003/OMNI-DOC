import {
  discardPendingEdit,
  flushPendingEdits,
  isPreservedPendingEdit,
} from "./pendingEdits";

/**
 * Commit pending editor drafts before switching views.
 *
 * Returns true if the view may switch:
 * - every draft was committed → switch;
 * - a rejected draft is still on screen in the current view → stay, so the
 *   user can retry it (Enter / leaving the cell) or discard it (Escape) where
 *   it is visible; the reason is already shown (store error / Grid banner);
 * - only drafts whose editor is no longer on screen were rejected → ask the
 *   user: discard them explicitly and switch, or stay.
 *
 * A rejected draft is therefore never hidden, replaced or dropped without
 * the user deciding to.
 */
export function prepareViewSwitch(
  confirm: (message: string) => boolean = (message) => window.confirm(message)
): boolean {
  const { failures, failedKeys } = flushPendingEdits();
  if (failedKeys.length === 0) return true;

  const hidden = failedKeys.filter(isPreservedPendingEdit);
  if (hidden.length < failedKeys.length) return false;

  const first = failures[failedKeys.indexOf(hidden[0])];
  const reason = first instanceof Error && first.message ? first.message : "The edit could not be saved.";
  const ok = confirm(
    `${hidden.length} earlier edit(s) could not be saved and are no longer shown on screen.\n\n` +
      `Reason: ${reason}\n\n` +
      "OK: discard these unsaved edits and switch views.\nCancel: stay here (they will be retried on the next save)."
  );
  if (!ok) return false;
  for (const key of hidden) discardPendingEdit(key);
  return true;
}
