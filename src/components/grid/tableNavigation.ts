import type { CanonicalTable } from "../../core/document/tableUtils";

/** Header row is row -1. */
export type TablePosition = { row: number; column: number };

export type TableOperation =
  | { op: "insertRow"; index: number }
  | { op: "deleteRow"; index: number }
  | { op: "insertColumn"; index: number }
  | { op: "deleteColumn"; index: number };

export function tableCellSelector(blockId: string, { row, column }: TablePosition): string {
  return `[data-table-cell="${CSS.escape(`${blockId}:${row}:${column}`)}"]`;
}

/** Position after moving in a direction; null = would leave the table. */
export function moveInTable(
  table: CanonicalTable,
  { row, column }: TablePosition,
  move: "up" | "down" | "left" | "right" | "next" | "prev"
): TablePosition | null {
  const lastRow = table.rows.length - 1;
  const lastColumn = table.columns.length - 1;
  switch (move) {
    case "up":
      return row > -1 ? { row: row - 1, column } : null;
    case "down":
      return row < lastRow ? { row: row + 1, column } : null;
    case "left":
      return column > 0 ? { row, column: column - 1 } : null;
    case "right":
      return column < lastColumn ? { row, column: column + 1 } : null;
    case "next":
      if (column < lastColumn) return { row, column: column + 1 };
      return row < lastRow ? { row: row + 1, column: 0 } : null;
    case "prev":
      if (column > 0) return { row, column: column - 1 };
      return row > -1 ? { row: row - 1, column: lastColumn } : null;
  }
}
