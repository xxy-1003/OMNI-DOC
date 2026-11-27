import { useState } from "react";
import "./grid.css";

import { hiddenBlockCount, visibleBlocksForView } from "../../core/document";
import { useDocumentStore } from "../../store/documentStore";
import { useSelectionStore } from "../../store/selectionStore";
import "../shared/selection.css";
import { WelcomePanel } from "../shell/WelcomePanel";
import { EmptyViewState } from "../shared/EmptyViewState";
import { ExtractButton, ExtractProposalPanel } from "../shared/ExtractProposalPanel";
import { improveWithAI, runExtraction } from "../../store/extractActions";
import { addManually } from "../shared/emptyViewActions";
import { flushPendingEdits } from "../shared/pendingEdits";
import { usePendingEditGuards } from "../shared/usePendingEditGuards";
import { GridSheet } from "./GridSheet";
import { addSheet, listSheets } from "./sheetActions";
import { SheetTabs } from "./SheetTabs";

const errorMessage = (error: unknown, fallback: string) =>
  error instanceof Error && error.message ? error.message : fallback;

/**
 * The Grid: one sheet per table block (tab strip), each shown as a spreadsheet. It owns table blocks
 * only. Text, lists, headings and graph blocks stay in their own views and are never shown, converted
 * or removed here. Rendering and selecting never write. See `grid-preservation-audit.md` for what the
 * old block-list Grid did and where each capability went.
 */
export function GridView() {
  const document = useDocumentStore((s) => s.document);
  const documents = useDocumentStore((s) => s.documents);
  const isLoading = useDocumentStore((s) => s.isLoading);

  const isDocumentSaved = documents.some((d) => d.id === document.id);
  const readOnly = isLoading || !isDocumentSaved;

  const [activeChoice, setActiveChoice] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [notice, setNotice] = useState<string | null>(null);

  usePendingEditGuards();

  // The tables this view shows. Other blocks stay in the document and appear in their own views.
  const blocks = visibleBlocksForView(document, "grid");
  const hiddenBlocks = hiddenBlockCount(document, "grid");
  const sheets = listSheets(document);
  // The chosen sheet, or the first one when it is gone (deleted, other document).
  const activeId = sheets.some((s) => s.id === activeChoice) ? activeChoice : (sheets[0]?.id ?? null);

  /** Commit pending drafts first. A rejected draft keeps the user on its sheet. */
  const prepare = (): boolean => {
    const { failures } = flushPendingEdits();
    if (failures.length === 0) return true;
    setNotice(errorMessage(failures[0], "Your edit could not be saved."));
    return false;
  };

  const selectSheet = (blockId: string) => {
    if (blockId === activeId) return;
    if (!prepare()) return;
    setActiveChoice(blockId);
  };

  const toggleCollapse = (blockId: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(blockId)) next.delete(blockId);
      else next.add(blockId);
      return next;
    });

  if (!isDocumentSaved) {
    return (
      <div className="grid-view">
        <WelcomePanel viewName="Grid" />
      </div>
    );
  }

  const activeIndex = blocks.findIndex((b) => b.id === activeId);
  const activeBlock = activeIndex === -1 ? null : blocks[activeIndex];

  const addFirstSheet = () => {
    const result = addSheet(null);
    if (!result.ok) setNotice(result.reason);
    else {
      setNotice(null);
      setActiveChoice(result.id);
    }
  };

  return (
    <div
      className="grid-view"
      onClick={(e) => {
        if (!(e.target as HTMLElement).closest(".grid-sheet, .sheet-tabs, .grid-toolbar, .graph-error, button")) {
          useSelectionStore.getState().clearSelection();
        }
      }}
    >
      <div className="graph-toolbar grid-toolbar">
        <ExtractButton view="grid" />
        <span className="toolbar-hint grid-toolbar__hint">
          {blocks.length} table(s) · same document as the Text view
        </span>
      </div>

      {isLoading && <div className="graph-hint">Loading document…</div>}
      {notice && (
        <div className="graph-error" role="alert">
          {notice}
          <button className="btn btn--ghost btn--sm" onClick={() => setNotice(null)}>
            Dismiss
          </button>
        </div>
      )}

      <ExtractProposalPanel view="grid" />
      <div className="grid-scroll">
        {blocks.length === 0 && document.blocks.length > 0 ? (
          <EmptyViewState
            view="grid"
            document={document}
            disabled={readOnly}
            onExtract={() => runExtraction("grid")}
            onImproveWithAI={() => void improveWithAI("grid")}
            onAddManually={() => {
              if (!prepare()) return;
              addManually("grid").catch((error) => setNotice(errorMessage(error, "Unable to update the document.")));
            }}
          />
        ) : blocks.length === 0 ? (
          <div className="view-empty grid-empty">
            <p>
              <strong>No tables yet.</strong>
            </p>
            <p>
              The Grid shows tables: information laid out in rows and columns.
              {" "}This document is empty.
              {" "}You can add a table yourself.
            </p>
            <div className="grid-empty__actions">
              <button className="btn btn--sm" disabled={readOnly} onClick={addFirstSheet}>
                + Table
              </button>
            </div>
          </div>
        ) : (
          <>
            <SheetTabs sheets={sheets} activeId={activeId} readOnly={readOnly} onSelect={selectSheet} onNotice={setNotice} />
            {activeBlock && (
              <GridSheet
                key={activeBlock.id}
                block={activeBlock}
                index={activeIndex}
                total={blocks.length}
                readOnly={readOnly}
                collapsed={collapsed.has(activeBlock.id)}
                onToggleCollapse={() => toggleCollapse(activeBlock.id)}
                onNotice={setNotice}
              />
            )}
          </>
        )}
      </div>

      {hiddenBlocks > 0 && blocks.length > 0 && (
        <p className="graph-hint-footer grid-hidden-note">
          {hiddenBlocks} other block{hiddenBlocks === 1 ? "" : "s"} (text, ideas, steps) kept in their own views.
        </p>
      )}
    </div>
  );
}
