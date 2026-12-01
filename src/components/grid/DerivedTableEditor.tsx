import { useState } from "react";

import type { ContentBlock } from "../../core/document/types";
import { useDocumentStore } from "../../store/documentStore";
import { hasPendingGridDraft } from "../shared/pendingEdits";
import { LinkStatusBadge } from "../shared/LinkStatusBadge";
import { runUpdateFromText } from "../shared/nodeInspectorModel";
import "../shared/nodeInspector.css";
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
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const gridDraftPending = () => hasPendingGridDraft(document.id);

  const updateRow = async (rowKey: string) => {
    setBusy(true);
    setMessage(null);
    try {
      const r = await runUpdateFromText(block, { view: "grid", rowKey, gridDraftPending: gridDraftPending() });
      if (r.kind === "refused") setMessage(r.message);
    } finally {
      setBusy(false);
    }
  };

  const bannerAction = async (action: SheetAction) => {
    setBusy(true);
    setMessage(null);
    try {
      const outcome = await runSheetAction(action, block, { gridDraftPending: gridDraftPending() });
      if (outcome.kind !== "proposal") setMessage(outcome.message || null);
    } finally {
      setBusy(false);
    }
  };

  const disabled = busy || readOnly;
  return (
    <>
      {model ? (
        <section className="sheet-banner" aria-label="Sheet source" data-block-id={block.id} data-link-status={model.status}>
          <div className="sheet-banner__info">
            <span className="sheet-banner__status" data-link-status={model.status}>
              Link: {model.detached ? "detached" : model.statusLabel}
            </span>
            {model.sources.length > 0 && (
              <details className="sheet-banner__source">
                <summary>Source text</summary>
                <ul>
                  {model.sources.map((text, i) => <li key={i}>{text || <em>(empty)</em>}</li>)}
                </ul>
              </details>
            )}
          </div>
          <div className="sheet-banner__actions">
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              disabled={disabled || !model.canUpdateFromText}
              title={model.mappingBroken ? "This table no longer matches the list it was made from." : "Build an update from the text. You review it first."}
              onClick={() => void bannerAction("update")}
            >
              Update from text
            </button>
            <button type="button" className="btn btn--ghost btn--sm" disabled={busy || !model.canOpenSource} onClick={() => void bannerAction("open")}>
              Open source
            </button>
            <button type="button" className="btn btn--ghost btn--sm" disabled={disabled || !model.canDetach} onClick={() => void bannerAction("detach")}>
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
    </>
  );
}
