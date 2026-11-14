import { useCallback, useEffect, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";
import "./grid.css";

import type { ContentBlock, NewBlockInput } from "../../core/document";
import {
  TEXT_BLOCK_KINDS,
  blockKind,
  convertBlock,
  isTextBlockType,
  listItemsToText,
  textToListItems,
  type TextBlockKind,
} from "../../core/document/blockConversion";
import {
  TableOperationError,
  columnHasData,
  createTable,
  deleteColumn,
  deleteRow,
  insertColumn,
  insertRow,
  isCanonicalTable,
  normalizeTable,
  rowHasData,
  tableHasData,
  type CanonicalTable,
} from "../../core/document/tableUtils";
import { useDocumentStore } from "../../store/documentStore";
import { DocumentControls } from "../shell/DocumentControls";
import { blockTypeLabel } from "../shared/blockUtils";
import { clearPendingEdit, flushPendingEdits, setPendingEdit } from "../shared/pendingEdits";
import { usePendingEditGuards } from "../shared/usePendingEditGuards";
import { renderInline } from "../text/inlineFormat";
import { CellEditor, type CommitMove } from "./CellEditor";
import { GridIcon } from "./GridIcon";
import { commitGridEdit, readTargetValue, type EditTarget } from "./gridCommit";
import { gridContentKind, isSingleLine, shortId } from "./gridModel";
import { TableEditor } from "./TableEditor";
import {
  moveInTable,
  tableCellSelector,
  type TableOperation,
  type TablePosition,
} from "./tableNavigation";

const store = () => useDocumentStore.getState();

type GridColumn = "type" | "content";
type Selection = { blockId: string; column: GridColumn };
type ActiveEdit = { documentId: string; target: EditTarget; original: string; value: string };

const errorMessage = (error: unknown, fallback: string) =>
  error instanceof Error && error.message ? error.message : fallback;

function newBlockInput(kind: TextBlockKind | "table"): NewBlockInput {
  const id = crypto.randomUUID();
  switch (kind) {
    case "table":
      return { id, type: "table", content: createTable() };
    case "heading-1":
    case "heading-2":
    case "heading-3":
      return { id, type: "heading", content: "", level: Number(kind.slice(-1)) as 1 | 2 | 3 };
    case "bulleted-list":
      return { id, type: "list", content: [""], ordered: false };
    case "numbered-list":
      return { id, type: "list", content: [""], ordered: true };
    default:
      return { id, type: kind, content: "" };
  }
}

const QUICK_ADD: { kind: TextBlockKind | "table"; label: string }[] = [
  { kind: "paragraph", label: "Paragraph" },
  { kind: "heading-2", label: "Heading" },
  { kind: "bulleted-list", label: "List" },
  { kind: "table", label: "Table" },
];

const cellSelector = (blockId: string, column: GridColumn) =>
  `[data-grid-cell="${CSS.escape(`${blockId}:${column}`)}"]`;

export function GridView() {
  const document = useDocumentStore((s) => s.document);
  const documents = useDocumentStore((s) => s.documents);
  const isLoading = useDocumentStore((s) => s.isLoading);

  const isDocumentSaved = documents.some((d) => d.id === document.id);
  const readOnly = isLoading || !isDocumentSaved;

  const [edit, setEdit] = useState<ActiveEdit | null>(null);
  const editRef = useRef<ActiveEdit | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [tableSelection, setTableSelection] = useState<{ blockId: string; pos: TablePosition } | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const [focusRequest, setFocusRequest] = useState<{ selector: string; nonce: number } | null>(null);
  const nonce = useRef(0);

  usePendingEditGuards();

  // An edit only applies to the document it was started in.
  const activeEdit = edit && edit.documentId === document.id ? edit : null;

  const relationshipCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of document.relationships) {
      counts.set(r.sourceBlockId, (counts.get(r.sourceBlockId) ?? 0) + 1);
      counts.set(r.targetBlockId, (counts.get(r.targetBlockId) ?? 0) + 1);
    }
    return counts;
  }, [document.relationships]);

  const requestFocus = useCallback((selector: string) => {
    nonce.current += 1;
    setFocusRequest({ selector, nonce: nonce.current });
  }, []);

  useEffect(() => {
    if (!focusRequest) return;
    const el = window.document.querySelector<HTMLElement>(focusRequest.selector);
    el?.focus({ preventScroll: false });
  }, [focusRequest]);

  // ---------------------------------------------------------------------------
  // Editing (one active cell; the draft lives here, canonical data in the store)
  // ---------------------------------------------------------------------------

  const pendingKey = (documentId: string) => `grid:${documentId}`;

  /** Commit the active edit; throws (draft kept) if it was rejected. */
  const commitOrThrow = useCallback(() => {
    const current = editRef.current;
    if (!current) return;
    commitGridEdit(current.documentId, current.target, current.original, current.value);
    if (editRef.current === current) {
      editRef.current = null;
      setEdit(null);
    }
    clearPendingEdit(pendingKey(current.documentId));
  }, []);

  /** Commit the active edit; returns false (and shows why) if rejected. */
  const commitEdit = useCallback((): boolean => {
    try {
      commitOrThrow();
      return true;
    } catch (error) {
      setNotice(errorMessage(error, "Your edit could not be saved."));
      return false;
    }
  }, [commitOrThrow]);

  // Registered in the shared pending-edit registry. Flushes started outside
  // the Grid (view switch, document lifecycle, tab hide) also show why the
  // draft was rejected here, next to the draft that is still on screen.
  const flushForRegistry = useCallback(() => {
    try {
      commitOrThrow();
    } catch (error) {
      setNotice(errorMessage(error, "Your edit could not be saved."));
      throw error;
    }
  }, [commitOrThrow]);

  const cancelEdit = useCallback(() => {
    const current = editRef.current;
    if (current) clearPendingEdit(pendingKey(current.documentId));
    editRef.current = null;
    setEdit(null);
  }, []);

  const startEdit = useCallback(
    (target: EditTarget): boolean => {
      if (readOnly) return false;
      const current = editRef.current;
      if (current && JSON.stringify(current.target) === JSON.stringify(target)) return true;
      if (current && !commitEdit()) return false;

      const original = readTargetValue(document.id, target);
      if (original === null) {
        setNotice("This content can't be edited here.");
        return false;
      }
      const next: ActiveEdit = { documentId: document.id, target, original, value: original };
      editRef.current = next;
      setEdit(next);
      setPendingEdit(pendingKey(document.id), flushForRegistry);
      setNotice(null);
      return true;
    },
    [commitEdit, flushForRegistry, document.id, readOnly]
  );

  const changeEdit = useCallback((value: string) => {
    const current = editRef.current;
    if (!current) return;
    const next = { ...current, value };
    editRef.current = next;
    setEdit(next);
  }, []);

  // ---------------------------------------------------------------------------
  // Structural actions — flush first, then read the latest canonical state
  // ---------------------------------------------------------------------------

  const report = useCallback((error: unknown) => {
    setNotice(errorMessage(error, "Unable to update the document."));
  }, []);

  /** Commit every pending draft (Grid and Text); abort if any is rejected. */
  const prepare = useCallback((): boolean => {
    const { failures } = flushPendingEdits();
    if (failures.length === 0) return true;
    report(failures[0]);
    return false;
  }, [report]);

  const latest = (blockId: string) => store().document.blocks.find((b) => b.id === blockId) ?? null;
  const indexOf = (blockId: string) => store().document.blocks.findIndex((b) => b.id === blockId);
  const linkCount = (blockId: string) =>
    store().document.relationships.filter((r) => r.sourceBlockId === blockId || r.targetBlockId === blockId)
      .length;

  const selectBlockCell = useCallback(
    (blockId: string, column: GridColumn, focus = true) => {
      setSelection({ blockId, column });
      if (focus) requestFocus(cellSelector(blockId, column));
    },
    [requestFocus]
  );

  const addBlock = (kind: TextBlockKind | "table", index?: number) => {
    if (!prepare()) return;
    const blocks = store().document.blocks;
    const selectedIndex = selection ? blocks.findIndex((b) => b.id === selection.blockId) : -1;
    const at = index ?? (selectedIndex === -1 ? blocks.length : selectedIndex + 1);
    const input = newBlockInput(kind);
    store().insertContentBlock(at, input).catch(report);
    selectBlockCell(input.id!, "content");
  };

  const moveBlock = (blockId: string, delta: -1 | 1) => {
    if (!prepare()) return;
    const index = indexOf(blockId);
    const target = index + delta;
    if (index === -1 || target < 0 || target >= store().document.blocks.length) return;
    store().moveContentBlock(blockId, target).catch(report);
    selectBlockCell(blockId, selection?.blockId === blockId ? selection.column : "content");
  };

  const removeBlock = (blockId: string) => {
    if (!prepare()) return;
    const block = latest(blockId);
    if (!block) return;
    const links = linkCount(blockId);
    const reasons: string[] = [];
    if (links > 0) reasons.push(`it has ${links} connection(s) in the Mind Map / Flowchart, which will also be removed`);
    if (block.type === "table" && isCanonicalTable(block.content) && tableHasData(block.content)) {
      reasons.push("its table contains data");
    } else if (block.type === "table" && !isCanonicalTable(block.content)) {
      reasons.push("it contains table data");
    }
    if (reasons.length > 0 && !window.confirm(`Delete this ${blockTypeLabel(block.type).toLowerCase()} block? Note: ${reasons.join("; ")}.`)) {
      return;
    }
    const blocks = store().document.blocks;
    const index = blocks.findIndex((b) => b.id === blockId);
    const neighbor = blocks[index + 1] ?? blocks[index - 1] ?? null;
    store().deleteContentBlock(blockId).catch(report);
    if (neighbor) selectBlockCell(neighbor.id, selection?.column ?? "content");
    else setSelection(null);
  };

  const convert = (blockId: string, kind: TextBlockKind) => {
    if (!prepare()) return;
    const block = latest(blockId);
    if (!block) return;
    const result = convertBlock(block, kind);
    if (!result.ok) {
      setNotice(result.reason);
      return;
    }
    setNotice(null);
    store().updateContentBlock(blockId, result.updates).catch(report);
  };

  const repairShape = (blockId: string) => {
    if (!prepare()) return;
    const block = latest(blockId);
    if (!block) return;
    const { content } = block;
    if (block.type === "list" && typeof content === "string") {
      const items = textToListItems(content);
      if (window.confirm(`Convert this text into ${items.length} list item(s), one per line?`)) {
        store().updateContentBlock(blockId, { content: items }).catch(report);
      }
    } else if (isTextBlockType(block.type) && Array.isArray(content)) {
      if (window.confirm("Join these items into a single text block, one item per line?")) {
        store().updateContentBlock(blockId, { content: listItemsToText(content) }).catch(report);
      }
    }
  };

  const convertTable = (blockId: string) => {
    if (!prepare()) return;
    const block = latest(blockId);
    if (!block || block.type !== "table") return;
    const result = normalizeTable(block.content);
    if (!result.ok) {
      setNotice(`This table can't be converted: ${result.reason}`);
      return;
    }
    const details = result.changes.length > 0 ? `\n\n• ${result.changes.join("\n• ")}` : "";
    if (window.confirm(`Convert this table to the standard editable format?${details}`)) {
      store().updateContentBlock(blockId, { content: result.table }).catch(report);
    }
  };

  const applyTableOperation = (blockId: string, operation: TableOperation) => {
    if (!prepare()) return;
    const block = latest(blockId);
    if (!block || !isCanonicalTable(block.content)) {
      setNotice("This table is no longer in the standard format.");
      return;
    }
    const table: CanonicalTable = block.content;
    let next: CanonicalTable;
    let focus: TablePosition | null = null;
    try {
      switch (operation.op) {
        case "insertRow":
          next = insertRow(table, operation.index);
          focus = { row: operation.index, column: tableSelection?.blockId === blockId ? tableSelection.pos.column : 0 };
          break;
        case "deleteRow":
          if (rowHasData(table, operation.index) && !window.confirm(`Delete row ${operation.index + 1}? It contains data.`)) return;
          next = deleteRow(table, operation.index);
          focus = next.rows.length > 0 ? { row: Math.min(operation.index, next.rows.length - 1), column: 0 } : { row: -1, column: 0 };
          break;
        case "insertColumn":
          next = insertColumn(table, operation.index);
          focus = { row: -1, column: operation.index };
          break;
        case "deleteColumn": {
          const name = table.columns[operation.index] || `column ${operation.index + 1}`;
          if (
            columnHasData(table, operation.index) &&
            !window.confirm(`Delete column "${name}"? It contains data in one or more rows.`)
          ) {
            return;
          }
          next = deleteColumn(table, operation.index);
          focus = { row: -1, column: Math.min(operation.index, next.columns.length - 1) };
          break;
        }
      }
    } catch (error) {
      setNotice(error instanceof TableOperationError ? error.message : errorMessage(error, "Invalid table operation."));
      return;
    }
    setNotice(null);
    store().updateContentBlock(blockId, { content: next }).catch(report);
    if (focus) {
      setTableSelection({ blockId, pos: focus });
      requestFocus(tableCellSelector(blockId, focus));
    }
  };

  // ---------------------------------------------------------------------------
  // Keyboard navigation (block grid)
  // ---------------------------------------------------------------------------

  const blocks = document.blocks;

  const neighborBlock = (blockId: string, delta: -1 | 1) => {
    const index = blocks.findIndex((b) => b.id === blockId);
    return blocks[index + delta] ?? null;
  };

  const openTypePicker = (blockId: string) => {
    const select = window.document.querySelector<HTMLSelectElement>(
      `${cellSelector(blockId, "type")} select`
    );
    if (!select || select.disabled) return;
    select.focus();
    try {
      select.showPicker();
    } catch {
      // showPicker is unavailable in some browsers; the select stays focused.
    }
  };

  const enterContent = (block: ContentBlock) => {
    const kind = gridContentKind(block);
    if (kind === "text" || kind === "list") {
      startEdit({ kind: "block", blockId: block.id });
    } else if (kind === "table" && isCanonicalTable(block.content)) {
      setCollapsed((prev) => {
        if (!prev.has(block.id)) return prev;
        const next = new Set(prev);
        next.delete(block.id);
        return next;
      });
      const pos = tableSelection?.blockId === block.id ? tableSelection.pos : { row: -1, column: 0 };
      setTableSelection({ blockId: block.id, pos });
      requestFocus(tableCellSelector(block.id, pos));
    }
  };

  const onBlockCellKeyDown = (e: KeyboardEvent<HTMLElement>, block: ContentBlock, column: GridColumn) => {
    if (e.target !== e.currentTarget) return; // inner editor / table / controls handle their own keys
    if (e.altKey && e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      if (!readOnly) moveBlock(block.id, e.key === "ArrowUp" ? -1 : 1);
      return;
    }
    switch (e.key) {
      case "ArrowUp":
      case "ArrowDown": {
        e.preventDefault();
        const next = neighborBlock(block.id, e.key === "ArrowUp" ? -1 : 1);
        if (next) selectBlockCell(next.id, column);
        break;
      }
      case "ArrowLeft":
      case "ArrowRight":
        e.preventDefault();
        selectBlockCell(block.id, e.key === "ArrowLeft" ? "type" : "content");
        break;
      case "Enter":
      case "F2":
        e.preventDefault();
        if (readOnly) return;
        if (column === "type") openTypePicker(block.id);
        else enterContent(block);
        break;
    }
  };

  const afterBlockCommit = (blockId: string, move: CommitMove) => {
    if (move === "stay") return;
    if (move === "down") {
      const next = neighborBlock(blockId, 1);
      selectBlockCell(next ? next.id : blockId, "content");
    } else if (move === "next") {
      const next = neighborBlock(blockId, 1);
      if (next) selectBlockCell(next.id, "type");
      else selectBlockCell(blockId, "content");
    } else {
      selectBlockCell(blockId, "type");
    }
  };

  const onBlockEditorKey = (e: KeyboardEvent<HTMLTextAreaElement>, blockId: string) => {
    if (e.altKey && e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      moveBlock(blockId, e.key === "ArrowUp" ? -1 : 1); // prepare() commits the draft first
      return true;
    }
    return false;
  };

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  if (!isDocumentSaved) {
    return (
      <div className="grid-view">
        <div className="graph-hint">
          Create, generate or open a saved document to start editing in the Grid view.
        </div>
        <DocumentControls />
      </div>
    );
  }

  const renderContent = (block: ContentBlock) => {
    const kind = gridContentKind(block);
    const editing = activeEdit?.target.kind === "block" && activeEdit.target.blockId === block.id ? activeEdit : null;

    if ((kind === "text" || kind === "list") && editing) {
      return (
        <CellEditor
          value={editing.value}
          label={`${blockTypeLabel(block.type)} content${kind === "list" ? " (one item per line)" : ""}`}
          singleLine={isSingleLine(block)}
          readOnly={readOnly}
          onChange={changeEdit}
          onCommit={(move) => {
            if (commitEdit()) afterBlockCommit(block.id, move);
          }}
          onCancel={() => {
            cancelEdit();
            selectBlockCell(block.id, "content");
          }}
          onExtraKey={(e) => onBlockEditorKey(e, block.id)}
        />
      );
    }

    if (kind === "text") {
      const text = block.content as string;
      return (
        <div className={`grid-text grid-text--${block.type}${block.type === "heading" ? ` grid-text--h${block.level ?? 1}` : ""}`}>
          {text ? renderInline(text) : <span className="grid-placeholder">Empty — press Enter to edit</span>}
        </div>
      );
    }

    if (kind === "list") {
      const items = block.content as string[];
      const ListTag = block.ordered ? "ol" : "ul";
      return items.every((item) => item === "") ? (
        <span className="grid-placeholder">Empty list — press Enter to edit (one item per line)</span>
      ) : (
        <ListTag className="grid-list">
          {items.map((item, i) => (
            <li key={i}>{item ? renderInline(item) : <span className="grid-placeholder">(empty item)</span>}</li>
          ))}
        </ListTag>
      );
    }

    if (kind === "table" && isCanonicalTable(block.content)) {
      const table = block.content;
      if (collapsed.has(block.id)) {
        return (
          <span className="grid-muted">
            Table · {table.rows.length} row(s) × {table.columns.length} column(s) (collapsed)
          </span>
        );
      }
      const tableEdit =
        activeEdit && activeEdit.target.kind !== "block" && activeEdit.target.blockId === block.id ? activeEdit : null;
      return (
        <TableEditor
          blockId={block.id}
          table={table}
          readOnly={readOnly}
          editing={tableEdit}
          selected={tableSelection?.blockId === block.id ? tableSelection.pos : null}
          onSelect={(pos) => {
            setTableSelection({ blockId: block.id, pos });
            requestFocus(tableCellSelector(block.id, pos));
          }}
          onStartEdit={(pos) => {
            setTableSelection({ blockId: block.id, pos });
            const dims = { rows: table.rows.length, columns: table.columns.length };
            startEdit(
              pos.row === -1
                ? { kind: "header", blockId: block.id, column: pos.column, ...dims }
                : { kind: "cell", blockId: block.id, row: pos.row, column: pos.column, ...dims }
            );
          }}
          onEditChange={changeEdit}
          onCommit={(move, from) => {
            if (!commitEdit() || move === "stay") return;
            const latestBlock = latest(block.id);
            const latestTable = latestBlock && isCanonicalTable(latestBlock.content) ? latestBlock.content : table;
            const next = moveInTable(latestTable, from, move === "down" ? "down" : move) ?? from;
            setTableSelection({ blockId: block.id, pos: next });
            requestFocus(tableCellSelector(block.id, next));
          }}
          onCancel={(pos) => {
            cancelEdit();
            requestFocus(tableCellSelector(block.id, pos));
          }}
          onOperation={(operation) => applyTableOperation(block.id, operation)}
          onExit={() => selectBlockCell(block.id, "content")}
        />
      );
    }

    // Not editable in the Grid: shown read-only, never altered implicitly.
    const isTable = block.type === "table";
    const canRepair =
      (block.type === "list" && typeof block.content === "string") ||
      (isTextBlockType(block.type) && Array.isArray(block.content));
    const reason = isTable
      ? kind === "table-convertible"
        ? "Table data in a non-standard format. It is shown read-only until you convert it."
        : `Table data in a format the Grid can't convert safely (${(normalizeTable(block.content) as { reason: string }).reason}). Shown read-only.`
      : block.type === "list" && Array.isArray(block.content)
        ? "A list item contains a line break, so this list can't be edited one item per line here. Edit it in the Text view."
        : `This ${blockTypeLabel(block.type).toLowerCase()} block has content in an unexpected format. Shown read-only so nothing is lost.`;
    return (
      <div className="grid-readonly">
        <div className="grid-readonly__reason">{reason}</div>
        <pre className="grid-readonly__raw">
          {typeof block.content === "string" ? block.content : JSON.stringify(block.content, null, 2)}
        </pre>
        {kind === "table-convertible" && (
          <button className="btn btn--ghost btn--sm" disabled={readOnly} onClick={() => convertTable(block.id)}>
            Convert to editable table…
          </button>
        )}
        {canRepair && (
          <button className="btn btn--ghost btn--sm" disabled={readOnly} onClick={() => repairShape(block.id)}>
            {block.type === "list" ? "Convert text to list items…" : "Join items into text…"}
          </button>
        )}
      </div>
    );
  };

  const isSelected = (blockId: string, column: GridColumn) =>
    selection?.blockId === blockId && selection.column === column;
  const firstCell = blocks.length > 0 ? { blockId: blocks[0].id, column: "content" as GridColumn } : null;
  const tabStop = selection && blocks.some((b) => b.id === selection.blockId) ? selection : firstCell;

  const blockCellProps = (block: ContentBlock, column: GridColumn) => ({
    "data-grid-cell": `${block.id}:${column}`,
    role: "gridcell",
    tabIndex: tabStop?.blockId === block.id && tabStop.column === column ? 0 : -1,
    "aria-selected": isSelected(block.id, column),
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => onBlockCellKeyDown(e, block, column),
    onFocus: (e: FocusEvent<HTMLElement>) => {
      if (e.target === e.currentTarget && !isSelected(block.id, column)) setSelection({ blockId: block.id, column });
    },
  });

  return (
    <div className="grid-view">
      <div className="graph-toolbar grid-toolbar">
        <span className="toolbar-label">Add</span>
        {QUICK_ADD.map(({ kind, label }) => (
          <button key={kind} className="btn btn--ghost btn--sm" disabled={readOnly} onClick={() => addBlock(kind)}>
            + {label}
          </button>
        ))}
        <span className="toolbar-divider" />
        <span className="toolbar-hint grid-toolbar__hint">
          {blocks.length} block(s) · same document as the Text view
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

      <div className="grid-scroll">
        {blocks.length === 0 ? (
          <div className="view-empty grid-empty">
            <p>This document has no blocks yet.</p>
            <div className="grid-empty__actions">
              {QUICK_ADD.map(({ kind, label }) => (
                <button key={kind} className="btn btn--sm" disabled={readOnly} onClick={() => addBlock(kind, 0)}>
                  + {label}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <table className="grid-blocks" role="grid" aria-label="Document blocks" aria-readonly={readOnly}>
            <colgroup>
              <col className="grid-col--index" />
              <col className="grid-col--type" />
              <col className="grid-col--content" />
              <col className="grid-col--links" />
              <col className="grid-col--id" />
              <col className="grid-col--actions" />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">#</th>
                <th scope="col">Type</th>
                <th scope="col">Content</th>
                <th scope="col" className="grid-col--links">Links</th>
                <th scope="col" className="grid-col--id">ID</th>
                <th scope="col"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {blocks.map((block, index) => {
                const kind = blockKind(block);
                const links = relationshipCounts.get(block.id) ?? 0;
                const isTable = block.type === "table";
                const canonicalTable = isTable && isCanonicalTable(block.content);
                return (
                  <tr key={block.id} data-block-id={block.id} className={`grid-row grid-row--${block.type}`}>
                    <td className="grid-index">{index + 1}</td>
                    <td
                      {...blockCellProps(block, "type")}
                      className={`grid-cell grid-cell--type${isSelected(block.id, "type") ? " grid-cell--selected" : ""}`}
                    >
                      {kind ? (
                        <select
                          className="toolbar-select grid-type-select"
                          value={kind}
                          disabled={readOnly}
                          tabIndex={-1}
                          aria-label="Block type"
                          onKeyDown={(e) => {
                            // Arrow keys on a closed select would convert the
                            // block on every keypress; navigate the grid instead.
                            if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key) && !e.altKey) {
                              e.preventDefault();
                              const cell = e.currentTarget.closest("td");
                              cell?.focus();
                            } else if (e.key === "Escape") {
                              e.currentTarget.closest("td")?.focus();
                            }
                          }}
                          onChange={(e) => {
                            convert(block.id, e.target.value as TextBlockKind);
                            selectBlockCell(block.id, "type");
                          }}
                        >
                          {TEXT_BLOCK_KINDS.map((option) => (
                            <option key={option.kind} value={option.kind}>{option.label}</option>
                          ))}
                        </select>
                      ) : (
                        <span className={`grid-type-badge grid-type-badge--${block.type}`}
                          title={isTable ? "Tables can't be converted to other block types" : "Content doesn't match this block type"}>
                          {blockTypeLabel(block.type)}
                        </span>
                      )}
                      {canonicalTable && (
                        <button
                          className="grid-icon-btn grid-collapse"
                          tabIndex={-1}
                          aria-expanded={!collapsed.has(block.id)}
                          aria-label={collapsed.has(block.id) ? "Expand table" : "Collapse table"}
                          onClick={() =>
                            setCollapsed((prev) => {
                              const next = new Set(prev);
                              if (next.has(block.id)) next.delete(block.id);
                              else next.add(block.id);
                              return next;
                            })
                          }
                        >
                          <GridIcon name={collapsed.has(block.id) ? "collapsed" : "expanded"} />
                        </button>
                      )}
                    </td>
                    <td
                      {...blockCellProps(block, "content")}
                      className={`grid-cell grid-cell--content${isSelected(block.id, "content") ? " grid-cell--selected" : ""}${
                        activeEdit?.target.kind === "block" && activeEdit.target.blockId === block.id ? " grid-cell--editing" : ""
                      }${gridContentKind(block) === "text" || gridContentKind(block) === "list" ? " grid-cell--editable" : ""}`}
                      onClick={(e) => {
                        if ((e.target as HTMLElement).closest("button, textarea, .grid-table")) return;
                        setSelection({ blockId: block.id, column: "content" });
                        const k = gridContentKind(block);
                        if (k === "text" || k === "list") startEdit({ kind: "block", blockId: block.id });
                      }}
                    >
                      {renderContent(block)}
                    </td>
                    <td className="grid-col--links grid-links" title={`${links} connection(s) in Mind Map / Flowchart`}>
                      {links > 0 ? links : <span className="grid-muted">–</span>}
                    </td>
                    <td className="grid-col--id grid-id" title={block.id}>
                      <code>{shortId(block.id)}</code>
                    </td>
                    <td className="grid-actions">
                      <span className="grid-actions__moves">
                        <button className="grid-icon-btn" disabled={readOnly || index === 0} tabIndex={-1}
                          aria-label="Move block up" title="Move up (Alt+Shift+Up)" onClick={() => moveBlock(block.id, -1)}><GridIcon name="up" /></button>
                        <button className="grid-icon-btn" disabled={readOnly || index === blocks.length - 1} tabIndex={-1}
                          aria-label="Move block down" title="Move down (Alt+Shift+Down)" onClick={() => moveBlock(block.id, 1)}><GridIcon name="down" /></button>
                      </span>{" "}
                      <button className="grid-icon-btn" disabled={readOnly} tabIndex={-1}
                        aria-label="Insert paragraph below" title="Insert paragraph below"
                        onClick={() => addBlock("paragraph", index + 1)}><GridIcon name="plus" /></button>
                      <button className="grid-icon-btn grid-icon-btn--danger" disabled={readOnly} tabIndex={-1}
                        aria-label="Delete block" title="Delete block" onClick={() => removeBlock(block.id)}><GridIcon name="close" /></button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      <p className="graph-hint-footer grid-footer">
        Arrows: move · Enter / F2 / click: edit · Enter: save &amp; next row · Shift+Enter: line break ·
        Tab / Shift+Tab: save &amp; move · Esc: cancel · Alt+Shift+Up/Down: move block · In tables: Enter on a table opens it, Esc returns
      </p>
    </div>
  );
}
