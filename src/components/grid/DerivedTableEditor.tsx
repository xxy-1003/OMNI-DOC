import { useState } from "react";
import { useStore } from "zustand";

import type { ContentBlock } from "../../core/document/types";
import { useDocumentStore } from "../../store/documentStore";
import { applyProposal, discardProposal } from "../../store/proposalActions";
import { useProposalStore } from "../../store/proposalStore";
import { regenerateUpdate } from "../../store/updateActions";
import { hasPendingGridDraft } from "../shared/pendingEdits";
import { LinkStatusBadge } from "../shared/LinkStatusBadge";
import { runUpdateFromText } from "../shared/nodeInspectorModel";
import "../shared/nodeInspector.css";
import { UpdateConfirmView } from "../shared/UpdateConfirmPanel";
import { derivedSheetModel, runSheetAction, type SheetAction } from "./derivedSheetModel";
import { Spreadsheet } from "./Spreadsheet";

/**
 * One sheet, plus what a derived sheet adds (T6.7, T7.6): the banner (source, link status, Update
 * from text, Open source, Detach), a link indicator in each row number, "Update row" for a row whose
 * source changed, and the "mapping broken" state. Every action is a button. A Proposal is built, the
 * user reviews it and applies it (with the second confirmation when the row was edited). Nothing
 * refreshes by itself and rendering never writes.
 */
export function DerivedTableEditor({ block, readOnly = false }: { block: ContentBlock; readOnly?: boolean }) {
  const document = useDocumentStore((s) => s.document);
  const model = derivedSheetModel(block, document);
  const [proposalId, setProposalId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const proposal = useStore(useProposalStore, (s) => (proposalId ? s.proposals[proposalId] : undefined));

  const gridDraftPending = () => hasPendingGridDraft(document.id);

  const updateRow = async (rowKey: string) => {
    setBusy(true);
    setMessage(null);
    try {
      const r = await runUpdateFromText(block, { view: "grid", rowKey, gridDraftPending: gridDraftPending() });
      if (r.kind === "proposal") setProposalId(r.proposalId);
      else if (r.kind === "refused") setMessage(r.message);
    } finally {
      setBusy(false);
    }
  };

  const bannerAction = async (action: SheetAction) => {
    setBusy(true);
    setMessage(null);
    try {
      const outcome = await runSheetAction(action, block, { gridDraftPending: gridDraftPending() });
      if (outcome.kind === "proposal") setProposalId(outcome.proposalId);
      else setMessage(outcome.message || null);
    } finally {
      setBusy(false);
    }
  };

  const open = proposal?.update && (proposal.status === "pending" || proposal.status === "stale");
  const disabled = busy || readOnly;
  return (
    <>
      {model ? (
        <section className="sheet-banner" aria-label="Sheet source" data-block-id={block.id} data-link-status={model.status}>
          <div className="sheet-banner__info">
            <strong>Source</strong>{" "}
            <span className="sheet-banner__source">
              {model.sources.length === 0 ? (
                <em>(none)</em>
              ) : (
                model.sources.map((text, i) => (
                  <span key={i} className="sheet-banner__text">
                    {text === "" ? <em>(empty)</em> : text}
                  </span>
                ))
              )}
            </span>
            <span className="sheet-banner__status" data-link-status={model.status}>
              Link: {model.statusLabel}
            </span>
            {model.detached ? <span className="node-inspector__state">detached</span> : null}
          </div>
          <div className="sheet-banner__actions">
            <button
              type="button"
              className="btn btn--sm"
              disabled={disabled || !model.canUpdateFromText}
              title={model.mappingBroken ? "This table no longer matches the list it was made from." : "Build an update from the text. You review it first."}
              onClick={() => void bannerAction("update")}
            >
              Update from text
            </button>
            <button type="button" className="btn btn--sm" disabled={busy || !model.canOpenSource} onClick={() => void bannerAction("open")}>
              Open source
            </button>
            <button type="button" className="btn btn--sm" disabled={disabled || !model.canDetach} onClick={() => void bannerAction("detach")}>
              Detach
            </button>
          </div>
        </section>
      ) : null}

      {model?.mappingBroken ? (
        <p className="grid-table__mapping-broken" role="alert">
          Mapping broken: this table no longer matches the list it was made from, so its rows cannot be updated from the text.
        </p>
      ) : null}

      <Spreadsheet
        blockId={block.id}
        readOnly={readOnly}
        rowHead={
          model && model.rows.length > 0
            ? (r) => {
                const row = model.rows[r];
                if (!row?.status) return null;
                return (
                  <span className="grid-table__row-status" data-row-status={row.status}>
                    <LinkStatusBadge status={row.status} />
                    {row.status === "edited" && <span className="link-badge">edited</span>}
                    {row.canUpdate && row.key !== null ? (
                      <button
                        type="button"
                        className="btn btn--ghost btn--sm"
                        disabled={disabled}
                        tabIndex={-1}
                        title="Update this row from the text. You review it first."
                        onClick={() => void updateRow(row.key as string)}
                      >
                        Update row
                      </button>
                    ) : null}
                  </span>
                );
              }
            : undefined
        }
      />

      {message && (
        <p className="grid-table__row-message" role="status">
          {message}
        </p>
      )}
      {open && proposal ? (
        <UpdateConfirmView
          proposal={proposal}
          currentDocumentId={document.id}
          busy={busy}
          onApply={(confirmed) => {
            setBusy(true);
            void applyProposal(proposal.id, { confirmed }).finally(() => setBusy(false));
          }}
          onDiscard={() => {
            discardProposal(proposal.id);
            setProposalId(null);
          }}
          onRegenerate={
            proposal.status === "stale"
              ? () => {
                  const r = regenerateUpdate(proposal.id, { gridDraftPending: gridDraftPending() });
                  if (r?.ok) setProposalId(r.proposal.id);
                  else setMessage("Nothing to update any more.");
                }
              : undefined
          }
        />
      ) : null}
    </>
  );
}
