import type { FocusEvent, KeyboardEvent, MouseEvent } from "react";
import type { CanonicalTable } from "../../core/document/tableUtils";
import { CellEditor, type CommitMove } from "./CellEditor";
import { GridIcon } from "./GridIcon";
import type { EditTarget } from "./gridCommit";
import { moveInTable, type TableOperation, type TablePosition } from "./tableNavigation";

interface TableEditorProps {
  blockId: string;
  table: CanonicalTable;
  readOnly: boolean;
  /** The active edit, if it targets a cell or header of this table. */
  editing: { target: EditTarget; value: string } | null;
  selected: TablePosition | null;
  onSelect: (pos: TablePosition) => void;
  onStartEdit: (pos: TablePosition) => void;
  onEditChange: (value: string) => void;
  onCommit: (move: CommitMove, from: TablePosition) => void;
  onCancel: (pos: TablePosition) => void;
  onOperation: (operation: TableOperation) => void;
  /** Escape from the table: return focus to the block row. */
  onExit: () => void;
}

const ARROWS: Record<string, "up" | "down" | "left" | "right"> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
};

export function TableEditor({
  blockId,
  table,
  readOnly,
  editing,
  selected,
  onSelect,
  onStartEdit,
  onEditChange,
  onCommit,
  onCancel,
  onOperation,
  onExit,
}: TableEditorProps) {
  const isEditing = (pos: TablePosition) =>
    editing !== null &&
    (pos.row === -1
      ? editing.target.kind === "header" && editing.target.column === pos.column
      : editing.target.kind === "cell" &&
        editing.target.row === pos.row &&
        editing.target.column === pos.column);

  const isSelected = (pos: TablePosition) =>
    selected !== null && selected.row === pos.row && selected.column === pos.column;

  const onCellKeyDown = (e: KeyboardEvent<HTMLElement>, pos: TablePosition) => {
    // Only when the cell itself has focus (not its editor or buttons).
    if (e.target !== e.currentTarget) return;
    const arrow = ARROWS[e.key];
    if (arrow) {
      e.preventDefault();
      const next = moveInTable(table, pos, arrow);
      if (next) onSelect(next);
    } else if (e.key === "Tab") {
      const next = moveInTable(table, pos, e.shiftKey ? "prev" : "next");
      // At the first / last cell, let Tab leave the table (no keyboard trap).
      if (next) {
        e.preventDefault();
        onSelect(next);
      }
    } else if ((e.key === "Enter" || e.key === "F2") && !readOnly) {
      e.preventDefault();
      onStartEdit(pos);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onExit();
    }
  };

  const cellProps = (pos: TablePosition) => ({
    "data-table-cell": `${blockId}:${pos.row}:${pos.column}`,
    tabIndex: isSelected(pos) || (selected === null && pos.row === -1 && pos.column === 0) ? 0 : -1,
    "aria-selected": isSelected(pos),
    className: `grid-table__cell${pos.row === -1 ? " grid-table__cell--header" : ""}${
      isSelected(pos) ? " grid-table__cell--selected" : ""
    }${isEditing(pos) ? " grid-table__cell--editing" : ""}`,
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => onCellKeyDown(e, pos),
    onFocus: (e: FocusEvent<HTMLElement>) => {
      if (e.target === e.currentTarget && !isSelected(pos)) onSelect(pos);
    },
    onClick: (e: MouseEvent<HTMLElement>) => {
      if (readOnly || (e.target as HTMLElement).closest("button, textarea")) return;
      onStartEdit(pos);
    },
  });

  const renderCell = (pos: TablePosition, value: string) =>
    isEditing(pos) && editing ? (
      <CellEditor
        value={editing.value}
        label={pos.row === -1 ? `Column ${pos.column + 1} header` : `Row ${pos.row + 1}, ${table.columns[pos.column] || `column ${pos.column + 1}`}`}
        singleLine={pos.row === -1}
        readOnly={readOnly}
        onChange={onEditChange}
        onCommit={(move) => onCommit(move, pos)}
        onCancel={() => onCancel(pos)}
      />
    ) : (
      <span className={`grid-table__value${value === "" ? " grid-table__value--empty" : ""}`}>
        {value === "" ? (pos.row === -1 ? "(no header)" : "") : value}
      </span>
    );

  const focusedRow = selected && selected.row >= 0 ? selected.row : table.rows.length;
  const focusedColumn = selected ? selected.column : table.columns.length - 1;

  return (
    <div className="grid-table">
      <div className="grid-table__toolbar" role="toolbar" aria-label="Table actions">
        <button
          className="btn btn--ghost btn--sm"
          disabled={readOnly}
          onClick={() => onOperation({ op: "insertRow", index: Math.min(focusedRow + 1, table.rows.length) })}
          title="Add a row below the selected cell (or at the end)"
        >
          + Row
        </button>
        <button
          className="btn btn--ghost btn--sm"
          disabled={readOnly}
          onClick={() => onOperation({ op: "insertColumn", index: focusedColumn + 1 })}
          title="Add a column right of the selected cell (or at the end)"
        >
          + Column
        </button>
        <span className="grid-table__dims">
          {table.rows.length} row(s) × {table.columns.length} column(s)
        </span>
      </div>

      <div className="grid-table__scroll">
        <table className="grid-table__table" role="grid" aria-label="Table data" aria-readonly={readOnly}>
          <thead>
            <tr>
              <th className="grid-table__corner" aria-hidden="true" />
              {table.columns.map((name, c) => (
                <th key={c} scope="col" role="columnheader" {...cellProps({ row: -1, column: c })}>
                  <div className="grid-table__cell-inner">
                    {renderCell({ row: -1, column: c }, name)}
                    <button
                      className="grid-table__remove"
                      disabled={readOnly || table.columns.length === 1}
                      tabIndex={-1}
                      title={table.columns.length === 1 ? "A table needs at least one column" : `Delete column "${name || c + 1}"`}
                      aria-label={`Delete column ${c + 1}`}
                      onClick={() => onOperation({ op: "deleteColumn", index: c })}
                    >
                      <GridIcon name="close" />
                    </button>
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.length === 0 && (
              <tr>
                <td className="grid-table__empty" colSpan={table.columns.length + 1}>
                  No rows yet — use “+ Row”.
                </td>
              </tr>
            )}
            {table.rows.map((cells, r) => (
              <tr key={r}>
                <th scope="row" className="grid-table__row-head">
                  <span>{r + 1}</span>
                  <button
                    className="grid-table__remove"
                    disabled={readOnly}
                    tabIndex={-1}
                    title={`Delete row ${r + 1}`}
                    aria-label={`Delete row ${r + 1}`}
                    onClick={() => onOperation({ op: "deleteRow", index: r })}
                  >
                    <GridIcon name="close" />
                  </button>
                </th>
                {cells.map((cell, c) => (
                  <td key={c} role="gridcell" {...cellProps({ row: r, column: c })}>
                    {renderCell({ row: r, column: c }, cell)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
