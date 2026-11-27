import { useState } from "react";
import { useStore } from "zustand";

import { blocksOutsideSelection, buildProposalPreview, classifyChangeSet, type OmniDocument } from "../../core/document";
import { useDocumentStore } from "../../store/documentStore";
import { useProposalStore, type Proposal } from "../../store/proposalStore";
import { plural, summarizeChange } from "./summarizeChange";

const SHOWN = 5;

const STATUS_TEXT: Record<Proposal["status"], string> = {
  pending: "Waiting for your review",
  applied: "Applied",
  discarded: "Discarded",
  stale: "Out of date",
  failed: "Could not be applied",
};

const RISK_TEXT = {
  additive: "Only adds new content. Your existing content stays as it is.",
  "modifies-view": "Changes existing content that is not your original text.",
  "modifies-source": "Changes your original text or content you edited or wrote in a view.",
  destructive: "Deletes content.",
} as const;

export interface ProposalCardViewProps {
  proposal: Proposal;
  /** The id of the open document. A proposal made for another document cannot be applied. */
  currentDocumentId?: string;
  busy?: boolean;
  /** True while a request that would replace this proposal is running. */
  chatBusy?: boolean;
  onApply: (confirmed: boolean) => void;
  onDiscard: () => void;
  /**
   * Builds a new proposal from the document as it is now, which supersedes this stale one.
   * Offered only while the proposal is stale, and only when the owner of the proposal supplies it.
   */
  onRegenerate?: () => void;
}

function List({ label, items }: { label: string; items: { key: string; text: string }[] }) {
  if (items.length === 0) return null;
  return (
    <ul className="proposal-card__list" aria-label={label}>
      {items.slice(0, SHOWN).map((item) => (
        <li key={item.key}>{item.text}</li>
      ))}
      {items.length > SHOWN && <li>…and {items.length - SHOWN} more</li>}
    </ul>
  );
}

/** What the AI proposes. Nothing in it has been applied until the user chooses Apply. */
export function ProposalCardView({ proposal, currentDocumentId, busy = false, chatBusy = false, onApply, onDiscard, onRegenerate }: ProposalCardViewProps) {
  const [confirmed, setConfirmed] = useState(false);
  const isNew = proposal.kind === "new-document";
  const pending = proposal.status === "pending";
  // Staleness is decided by the store (status and staleReasons). The card only shows it.
  const stale = proposal.status === "stale";
  const open = pending || stale;

  const base: OmniDocument = isNew
    ? { ...proposal.baseDocument, blocks: [], relationships: [] }
    : proposal.baseDocument;
  const preview = buildProposalPreview(base, proposal.changeSet);
  const assessment = classifyChangeSet(proposal.changeSet, base);
  const outside = blocksOutsideSelection(proposal.changeSet, proposal.selectedBlockIds);
  const otherDocument = !isNew && currentDocumentId !== undefined && currentDocumentId !== proposal.documentId;
  const canApply = pending && !busy && !otherDocument && (!assessment.needsConfirmation || confirmed);
  const staleMessages = (proposal.staleReasons ?? []).map((r) => r.message);

  return (
    <div
      className={`proposal-card proposal-card--${proposal.status}`}
      role="group"
      aria-label={isNew ? "Proposed new document" : "Proposed changes"}
      data-proposal-id={proposal.id}
      data-status={proposal.status}
      data-risk={assessment.risk}
    >
      <div className="proposal-card__header">
        <strong className="proposal-card__title">
          {isNew ? `Proposed new document: ${proposal.newDocumentTitle ?? "Untitled document"}` : "Proposed changes"}
        </strong>
        <span className={`proposal-card__status proposal-card__status--${proposal.status}`}>{STATUS_TEXT[proposal.status]}</span>
      </div>

      {pending && <p className="proposal-card__lead">Nothing has been changed yet. Review this, then apply or discard it.</p>}

      <p className="proposal-card__counts">{summarizeChange(preview.summary)}</p>

      {preview.title && (
        <p className="proposal-card__line">
          Title: “{preview.title.before}” → “{preview.title.after}”
        </p>
      )}
      {preview.moved > 0 && <p className="proposal-card__line">{plural(preview.moved, "block")} moved</p>}

      <List label="Blocks to add" items={preview.added.map((b) => ({ key: b.id, text: `+ ${b.type}: ${b.text}` }))} />
      <List label="Blocks to update" items={preview.updated.map((b) => ({ key: b.id, text: `~ ${b.type}: ${b.before} → ${b.text}` }))} />
      <List label="Blocks to delete" items={preview.deleted.map((b) => ({ key: b.id, text: `- ${b.type}: ${b.text}` }))} />

      {open && (
        <p className={`proposal-card__risk proposal-card__risk--${assessment.risk}`} data-risk-text={assessment.risk}>
          {RISK_TEXT[assessment.risk]}
        </p>
      )}
      {open && assessment.notes.length > 0 && (
        <ul className="proposal-card__warnings" aria-label="Original content affected">
          {assessment.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
      {open && proposal.warnings.length > 0 && (
        <ul className="proposal-card__warnings" aria-label="Warnings">
          {proposal.warnings.filter((w) => !assessment.notes.includes(w)).map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}

      {proposal.selectedBlockIds.length > 0 && (
        <p className="proposal-card__scope">
          You selected {plural(proposal.selectedBlockIds.length, "block")}.
          {outside.length > 0 && proposal.scopeExpansion
            ? ` This also changes ${plural(outside.length, "block")} outside your selection because you asked: “${proposal.scopeExpansion.userRequestQuote}”`
            : ""}
        </p>
      )}

      {stale && (
        <div className="proposal-card__stale" role="alert">
          <p>This proposal is out of date. Nothing was applied.</p>
          {staleMessages.length > 0 && (
            <ul aria-label="What changed">
              {staleMessages.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {pending && otherDocument && (
        <p className="proposal-card__stale" role="alert">
          This proposal was made for a different document. Open that document to apply it.
        </p>
      )}
      {pending && proposal.lastError && !otherDocument && (
        <p className="proposal-card__error" role="alert">
          {proposal.lastError}
        </p>
      )}
      {proposal.status === "failed" && proposal.note && <p className="proposal-card__error">{proposal.note}</p>}
      {proposal.status === "discarded" && (
        <p className="proposal-card__line">{proposal.note ?? "Discarded. Your document was not changed."}</p>
      )}

      {open && assessment.needsConfirmation && (
        <label className="proposal-card__confirm">
          <input
            type="checkbox"
            checked={confirmed && !stale}
            disabled={stale}
            onChange={(event) => setConfirmed(event.target.checked)}
          />{" "}
          {assessment.sourceTouches.length === 0 && assessment.viewContentTouches.length > 0
            ? "I approve changing or deleting content I edited or wrote"
            : "I approve changing or deleting my original text"}
        </label>
      )}

      {open && (
        <div className="proposal-card__actions">
          <button type="button" className="btn btn--sm" disabled={!canApply} onClick={() => onApply(confirmed)}>
            {isNew ? "Create document" : "Apply"}
          </button>
          <button type="button" className="btn btn--sm" disabled={busy} onClick={onDiscard}>
            Discard
          </button>
          {stale && onRegenerate && (
            <button type="button" className="btn btn--sm" disabled={chatBusy || busy} onClick={onRegenerate}>
              Regenerate
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** Connects a proposal to the stores. `onApply` and `onDiscard` decide how it is applied. */
export function ProposalCard({
  proposalId,
  onApply,
  onDiscard,
  onRegenerate,
  chatBusy,
}: {
  proposalId: string;
  onApply: (confirmed: boolean) => Promise<void>;
  onDiscard: () => void;
  /** How to regenerate this proposal. Leave it out when the kind of proposal cannot be regenerated yet. */
  onRegenerate?: () => void;
  chatBusy?: boolean;
}) {
  const proposal = useStore(useProposalStore, (s) => s.proposals[proposalId]);
  const currentDocumentId = useStore(useDocumentStore, (s) => s.document.id);
  const [busy, setBusy] = useState(false);
  if (!proposal) return null;
  return (
    <ProposalCardView
      proposal={proposal}
      currentDocumentId={currentDocumentId}
      busy={busy}
      chatBusy={chatBusy}
      onApply={(confirmed) => {
        setBusy(true);
        void onApply(confirmed).finally(() => setBusy(false));
      }}
      onDiscard={onDiscard}
      onRegenerate={onRegenerate}
    />
  );
}
