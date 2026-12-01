import { useMemo, useState } from "react";
import { useStore } from "zustand";

import type { OwnerView } from "../../core/document";
import type { SyncContext } from "../../core/views/sync";
import { updateAllUneditedWithAI } from "../../store/aiUpdateActions";
import { useDocumentStore } from "../../store/documentStore";
import { proposeUpdateAllUnedited } from "../../store/updateActions";
import { hasPendingDraft, hasPendingGridDraft } from "./pendingEdits";
import { summarizeUpdateAll, type UpdateAllSummary } from "./updateAllModel";
import { UpdateConfirmPanel } from "./UpdateConfirmPanel";

export interface UpdateAllUneditedViewProps {
  summary: UpdateAllSummary;
  busy?: boolean;
  /** A line about the last click (for example "Nothing to update."). */
  message?: string;
  onUpdateRule: () => void;
  onUpdateAi: () => void;
}

/**
 * The control and the skipped list. Nothing runs from rendering: the Proposal (rule blocks) and the
 * AI request (AI blocks) start only from the buttons.
 */
export function UpdateAllUneditedView({ summary, busy = false, message, onUpdateRule, onUpdateAi }: UpdateAllUneditedViewProps) {
  const nRule = summary.ruleBlockIds.length;
  const nAi = summary.aiBlockIds.length;
  return (
    <section className="update-all" aria-label="Update all unedited">
      <div className="update-all__actions">
        <button
          type="button"
          className="btn btn--sm"
          disabled={busy || nRule === 0}
          onClick={onUpdateRule}
          title="Review a proposal that updates the blocks you have not edited"
        >
          Update all unedited{nRule > 0 ? ` (${nRule})` : ""}
        </button>
        {nAi > 0 && (
          <button type="button" className="btn btn--sm" disabled={busy} onClick={onUpdateAi} title="Ask the AI to update the unedited AI-built blocks">
            Update AI-built blocks with AI ({nAi})
          </button>
        )}
      </div>
      {message && (
        <p className="update-all__message" role="status">
          {message}
        </p>
      )}
      {summary.skipped.length > 0 && (
        <details className="update-all__skipped">
          <summary>Skipped blocks ({summary.skipped.length})</summary>
          <ul aria-label="Skipped blocks">
            {summary.skipped.map((s) => (
              <li key={s.blockId} data-block-id={s.blockId} data-reason={s.reason}>
                <span className="update-all__preview">{s.preview}</span>: <span className="update-all__reason">{s.label}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

/** "Update all unedited" for one view (visible blocks only), with the Proposal confirmation below it. */
export function UpdateAllUneditedButton({ view }: { view: OwnerView }) {
  const document = useStore(useDocumentStore, (s) => s.document);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | undefined>();

  const context = (): SyncContext => ({
    hasPendingDraft: (id) => hasPendingDraft(document.id, id),
    gridDraftPending: hasPendingGridDraft(document.id),
  });
  // Re-read on every document change. Pending drafts are read again at click time.
  const summary = useMemo(
    () =>
      summarizeUpdateAll(document, view, {
        hasPendingDraft: (id) => hasPendingDraft(document.id, id),
        gridDraftPending: hasPendingGridDraft(document.id),
      }),
    [document, view],
  );

  const onUpdateRule = () => {
    const r = proposeUpdateAllUnedited(view, context());
    setMessage(r.ok ? undefined : "Nothing to update.");
  };
  const onUpdateAi = () => {
    setBusy(true);
    setMessage(undefined);
    updateAllUneditedWithAI(view, undefined, context())
      .then((o) => setMessage(o.sent ? "Sent to the AI. Review the proposal in the chat." : "Nothing was sent to the AI."))
      .catch(() => setMessage("The AI update could not be started."))
      .finally(() => setBusy(false));
  };

  return (
    <div className="update-all-wrap">
      {(summary.ruleBlockIds.length > 0 || summary.aiBlockIds.length > 0 || summary.skipped.length > 0 || busy || message) && (
        <UpdateAllUneditedView summary={summary} busy={busy} message={message} onUpdateRule={onUpdateRule} onUpdateAi={onUpdateAi} />
      )}
      <UpdateConfirmPanel />
    </div>
  );
}
