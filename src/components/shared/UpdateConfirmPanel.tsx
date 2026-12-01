import { useMemo, useState } from "react";
import { useStore } from "zustand";

import { useDocumentStore } from "../../store/documentStore";
import { applyProposal, discardProposal } from "../../store/proposalActions";
import { useProposalStore, type Proposal } from "../../store/proposalStore";
import { regenerateUpdate } from "../../store/updateActions";
import { hasPendingDraft, hasPendingGridDraft } from "./pendingEdits";

export interface UpdateConfirmViewProps {
  proposal: Proposal;
  currentDocumentId?: string;
  busy?: boolean;
  onApply: (confirmed: boolean) => void;
  onDiscard: () => void;
  onRegenerate?: () => void;
}

/**
 * Compact before and after confirmation for an update Proposal (design 8.3). Nothing is changed
 * until Apply. While the Proposal is stale, Apply and the checkbox are disabled and Regenerate is offered.
 * Not wired into any view control here (T6.6, T6.14 do that).
 */
export function UpdateConfirmView({ proposal, currentDocumentId, busy = false, onApply, onDiscard, onRegenerate }: UpdateConfirmViewProps) {
  const [confirmed, setConfirmed] = useState(false);
  const info = proposal.update;
  if (!info) return null;
  const stale = proposal.status === "stale";
  const pending = proposal.status === "pending";
  const open = pending || stale;
  const otherDocument = currentDocumentId !== undefined && currentDocumentId !== proposal.documentId;
  const needsConfirm = info.requiresConfirmation;
  const canApply = pending && !busy && !otherDocument && (!needsConfirm || confirmed);

  return (
    <div
      className={`proposal-card proposal-card--${proposal.status} update-confirm`}
      role="group"
      aria-label={info.title}
      data-proposal-id={proposal.id}
      data-status={proposal.status}
    >
      <div className="proposal-card__header">
        <strong className="proposal-card__title">{info.title}</strong>
      </div>
      {pending && <p className="proposal-card__lead">Nothing has been changed yet. Review the new text, then apply or discard.</p>}
      <ul className="proposal-card__list" aria-label="Blocks to update">
        {info.blocks.map((b) => (
          <li key={b.blockId} data-block-id={b.blockId}>
            <span className="update-confirm__before">{b.before}</span> → <span className="update-confirm__after">{b.after}</span>
            {b.needsConfirmation && <em> (edited or unknown: your changes would be overwritten)</em>}
          </li>
        ))}
      </ul>

      {stale && (
        <div className="proposal-card__stale" role="alert">
          <p>This update is out of date. Nothing was applied.</p>
          <ul aria-label="What changed">
            {(proposal.staleReasons ?? []).map((r) => (
              <li key={r.message}>{r.message}</li>
            ))}
          </ul>
        </div>
      )}
      {pending && otherDocument && (
        <p className="proposal-card__stale" role="alert">
          This update was made for a different document. Open that document to apply it.
        </p>
      )}
      {pending && proposal.lastError && !otherDocument && (
        <p className="proposal-card__error" role="alert">
          {proposal.lastError}
        </p>
      )}
      {proposal.status === "applied" && <p className="proposal-card__line">Updated. You can undo this.</p>}
      {proposal.status === "failed" && proposal.note && <p className="proposal-card__error">{proposal.note}</p>}
      {proposal.status === "discarded" && <p className="proposal-card__line">{proposal.note ?? "Discarded. Your document was not changed."}</p>}

      {open && needsConfirm && (
        <label className="proposal-card__confirm">
          <input type="checkbox" checked={confirmed && !stale} disabled={stale} onChange={(e) => setConfirmed(e.target.checked)} /> I approve
          overwriting content I edited
        </label>
      )}
      {open && (
        <div className="proposal-card__actions">
          <button type="button" className="btn btn--sm" disabled={!canApply} onClick={() => onApply(confirmed)}>
            Apply
          </button>
          <button type="button" className="btn btn--sm" disabled={busy} onClick={onDiscard}>
            Discard
          </button>
          {stale && onRegenerate && (
            <button type="button" className="btn btn--sm" disabled={busy} onClick={onRegenerate}>
              Regenerate
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** Shows a single review for each open update proposal, regardless of where it was created. */
export function UpdateConfirmPanel() {
  const byId = useStore(useProposalStore, (s) => s.proposals);
  const order = useStore(useProposalStore, (s) => s.order);
  const documentId = useStore(useDocumentStore, (s) => s.document.id);
  const [busy, setBusy] = useState(false);
  const [regenerateFailure, setRegenerateFailure] = useState<string | null>(null);
  const proposals = useMemo(
    () => order.map((id) => byId[id]).filter((p) => p?.documentId === documentId && p.source === "update" && p.update && (p.status === "pending" || p.status === "stale")),
    [byId, order, documentId],
  );
  if (proposals.length === 0) return null;
  return (
    <div className="update-confirm-panel">
      {proposals.map((p) => (
        <UpdateConfirmView
          key={p.id}
          proposal={p}
          currentDocumentId={documentId}
          busy={busy}
          onApply={(confirmed) => {
            setBusy(true);
            void applyProposal(p.id, { confirmed }).finally(() => setBusy(false));
          }}
          onDiscard={() => discardProposal(p.id)}
          onRegenerate={() => {
            const result = regenerateUpdate(p.id, {
              hasPendingDraft: (id) => hasPendingDraft(documentId, id),
              gridDraftPending: hasPendingGridDraft(documentId),
            });
            setRegenerateFailure(result?.ok ? null : p.id);
          }}
        />
      ))}
      {proposals.some((p) => p.id === regenerateFailure) && (
        <p className="proposal-card__line" role="status">This update could not be regenerated.</p>
      )}
    </div>
  );
}
