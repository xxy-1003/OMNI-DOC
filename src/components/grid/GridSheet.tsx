import type { KeyboardEvent } from "react";

import type { ContentBlock } from "../../core/document";
import { isCanonicalTable, normalizeTable } from "../../core/document/tableUtils";
import { moveTargetIndex } from "../../core/views";
import { useDocumentStore } from "../../store/documentStore";
import { useSelectionStore } from "../../store/selectionStore";
import { flushPendingEdits } from "../shared/pendingEdits";
import { DerivedTableEditor } from "./DerivedTableEditor";
import { GridIcon } from "./GridIcon";
import { handleGridCellEscape, handleGridGutterClick, selectGridBlock } from "./selectionHandlers";
import { sheetName } from "./sheetActions";

const store = () => useDocumentStore.getState();

const errorMessage = (error: unknown, fallback: string) =>
  error instanceof Error && error.message ? error.message : fallback;

interface GridSheetProps {
  block: ContentBlock;
  /** Position among the sheets the Grid shows (0-based). */
  index: number;
  total: number;
  readOnly: boolean;
  collapsed: boolean;
  onToggleCollapse: () => void;
  /** Called with the reason when an action is refused. Null clears it. */
  onNotice: (message: string | null) => void;
}

/**
 * One sheet of the Grid: the bar (select, collapse, move), then the spreadsheet, or, for a table in a
 * non-standard format, a read-only view with an explicit "Convert" (asks first). Every structural
 * action first commits pending drafts. Rendering and selecting never write.
 */
export function GridSheet({ block, index, total, readOnly, collapsed, onToggleCollapse, onNotice }: GridSheetProps) {
  const selected = useSelectionStore((s) => s.selectedBlockIds.includes(block.id));
  const name = sheetName(block, index);
  const canonical = isCanonicalTable(block.content);

  /** Commit every pending draft; abort when one is rejected. */
  const prepare = (): boolean => {
    const { failures } = flushPendingEdits();
    if (failures.length === 0) return true;
    onNotice(errorMessage(failures[0], "Your edit could not be saved."));
    return false;
  };

  const move = (delta: -1 | 1) => {
    if (readOnly || !prepare()) return;
    // Move past the next table this view shows. Blocks of other views keep their order.
    const target = moveTargetIndex(store().document, "grid", block.id, delta);
    if (target === null) return;
    onNotice(null);
    store()
      .moveContentBlock(block.id, target)
      .catch((error) => onNotice(errorMessage(error, "Unable to move the sheet.")));
  };

  const convert = () => {
    if (!prepare()) return;
    const latest = store().document.blocks.find((b) => b.id === block.id);
    if (!latest || latest.type !== "table") return;
    const result = normalizeTable(latest.content);
    if (!result.ok) {
      onNotice(`This table can't be converted: ${result.reason}`);
      return;
    }
    const details = result.changes.length > 0 ? `\n\n• ${result.changes.join("\n• ")}` : "";
    if (window.confirm(`Convert this table to the standard editable format?${details}`)) {
      onNotice(null);
      store()
        .updateContentBlock(block.id, { content: result.table })
        .catch((error) => onNotice(errorMessage(error, "Unable to convert the table.")));
    }
  };

  const onBarKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.target !== e.currentTarget) return;
    if (handleGridCellEscape(e)) return;
    if (e.altKey && e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      e.preventDefault();
      move(e.key === "ArrowLeft" ? -1 : 1);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      selectGridBlock(block.id, { shift: e.shiftKey, ctrlOrMeta: e.ctrlKey || e.metaKey });
    }
  };

  const renderBody = () => {
    if (canonical) {
      if (collapsed) {
        const t = block.content as { rows: unknown[]; columns: unknown[] };
        return (
          <span className="grid-muted">
            Table · {t.rows.length} row(s) × {t.columns.length} column(s) (collapsed)
          </span>
        );
      }
      return <DerivedTableEditor block={block} readOnly={readOnly} />;
    }
    // Not editable in the Grid: shown read-only, never altered implicitly.
    const normalized = normalizeTable(block.content);
    const reason = normalized.ok
      ? "Table data in a non-standard format. It is shown read-only until you convert it."
      : `Table data in a format the Grid can't convert safely (${normalized.reason}). Shown read-only.`;
    return (
      <div className="grid-readonly">
        <div className="grid-readonly__reason">{reason}</div>
        <pre className="grid-readonly__raw">
          {typeof block.content === "string" ? block.content : JSON.stringify(block.content, null, 2)}
        </pre>
        {normalized.ok && (
          <button type="button" className="btn btn--ghost btn--sm" disabled={readOnly} onClick={convert}>
            Convert to editable table…
          </button>
        )}
      </div>
    );
  };

  return (
    <div
      className={`grid-sheet${selected ? " is-block-selected" : ""}`}
      data-block-id={block.id}
      role="tabpanel"
      aria-label={name}
    >
      <div
        className="grid-sheet__bar"
        tabIndex={0}
        aria-label={`${name}: Enter selects this sheet for the chat`}
        data-selected={selected}
        onClick={(e) => handleGridGutterClick(e, block.id)}
        onKeyDown={onBarKeyDown}
      >
        <span className="grid-sheet__name">{name}</span>
        <span className="grid-sheet__state">{selected ? "selected" : "click to select"}</span>
        {canonical && (
          <button
            type="button"
            className="grid-icon-btn grid-collapse"
            tabIndex={-1}
            aria-expanded={!collapsed}
            aria-label={collapsed ? "Expand sheet" : "Collapse sheet"}
            onClick={onToggleCollapse}
          >
            <GridIcon name={collapsed ? "collapsed" : "expanded"} />
          </button>
        )}
        <button
          type="button"
          className="grid-icon-btn"
          disabled={readOnly || index === 0}
          tabIndex={-1}
          aria-label="Move sheet left"
          title="Move sheet left (Alt+Shift+Left)"
          onClick={() => move(-1)}
        >
          <GridIcon name="up" />
        </button>
        <button
          type="button"
          className="grid-icon-btn"
          disabled={readOnly || index === total - 1}
          tabIndex={-1}
          aria-label="Move sheet right"
          title="Move sheet right (Alt+Shift+Right)"
          onClick={() => move(1)}
        >
          <GridIcon name="down" />
        </button>
      </div>
      {renderBody()}
    </div>
  );
}
