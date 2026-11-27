/**
 * Spreadsheet range model (T7.1, design §10.1, NR9.3). Pure: no React, no store.
 *
 * Positions address BODY cells (row 0 is the first data row, not the header). A selection is an
 * anchor (where it started) and a focus (the moving end). Shift+click and shift+arrow keep the
 * anchor and move the focus. A Rect is the normalised, inclusive form of a range.
 */

export type CellPos = { row: number; column: number };

/** A selection: `anchor` stays fixed, `focus` moves. Either may be above/left of the other. */
export type CellRange = { anchor: CellPos; focus: CellPos };

/** Normalised inclusive bounds: top <= bottom, left <= right. */
export type Rect = { top: number; left: number; bottom: number; right: number };

export type GridSize = { rows: number; columns: number };

export type Direction = "up" | "down" | "left" | "right";

/** A selection of a single cell. */
export function cellRange(pos: CellPos): CellRange {
  return { anchor: { ...pos }, focus: { ...pos } };
}

/** Shift+click or shift+arrow: keep the anchor, move the focus. */
export function extendRange(range: CellRange, focus: CellPos): CellRange {
  return { anchor: { ...range.anchor }, focus: { ...focus } };
}

/** Normalise a range to inclusive bounds regardless of the drag direction. */
export function normalizeRange(range: CellRange): Rect {
  return {
    top: Math.min(range.anchor.row, range.focus.row),
    left: Math.min(range.anchor.column, range.focus.column),
    bottom: Math.max(range.anchor.row, range.focus.row),
    right: Math.max(range.anchor.column, range.focus.column),
  };
}

/** The rect covering a single position. */
export function rectOf(pos: CellPos): Rect {
  return { top: pos.row, left: pos.column, bottom: pos.row, right: pos.column };
}

export function rangeSize(rect: Rect): GridSize {
  return { rows: rect.bottom - rect.top + 1, columns: rect.right - rect.left + 1 };
}

export function isSingleCell(range: CellRange): boolean {
  return range.anchor.row === range.focus.row && range.anchor.column === range.focus.column;
}

export function rectContains(rect: Rect, pos: CellPos): boolean {
  return pos.row >= rect.top && pos.row <= rect.bottom && pos.column >= rect.left && pos.column <= rect.right;
}

const clampIndex = (value: number, size: number): number => {
  if (size <= 0) return 0;
  if (!Number.isFinite(value)) return 0;
  return Math.min(Math.max(Math.trunc(value), 0), size - 1);
};

/** Clamp a position into the grid. An empty axis (size 0) clamps to 0. */
export function clampPosition(pos: CellPos, size: GridSize): CellPos {
  return { row: clampIndex(pos.row, size.rows), column: clampIndex(pos.column, size.columns) };
}

/** Clamp both ends of a range into the grid (used after rows or columns are deleted). */
export function clampRange(range: CellRange, size: GridSize): CellRange {
  return { anchor: clampPosition(range.anchor, size), focus: clampPosition(range.focus, size) };
}

/** Clamp a rect into the grid. Returns null when the grid has no cells. */
export function clampRect(rect: Rect, size: GridSize): Rect | null {
  if (size.rows <= 0 || size.columns <= 0) return null;
  return {
    top: clampIndex(rect.top, size.rows),
    left: clampIndex(rect.left, size.columns),
    bottom: clampIndex(rect.bottom, size.rows),
    right: clampIndex(rect.right, size.columns),
  };
}

/** One step in a direction, clamped to the grid. */
export function step(pos: CellPos, direction: Direction, size: GridSize): CellPos {
  const next = { ...pos };
  if (direction === "up") next.row -= 1;
  else if (direction === "down") next.row += 1;
  else if (direction === "left") next.column -= 1;
  else next.column += 1;
  return clampPosition(next, size);
}

/** Shift+arrow: move the focus one step, keeping the anchor. */
export function extendByArrow(range: CellRange, direction: Direction, size: GridSize): CellRange {
  return extendRange(range, step(range.focus, direction, size));
}

/** Ctrl+A: every cell. Null when the grid has no cells. */
export function selectAll(size: GridSize): CellRange | null {
  if (size.rows <= 0 || size.columns <= 0) return null;
  return { anchor: { row: 0, column: 0 }, focus: { row: size.rows - 1, column: size.columns - 1 } };
}

/** Click on a row number: the whole row. */
export function selectRow(row: number, size: GridSize): CellRange | null {
  if (size.rows <= 0 || size.columns <= 0) return null;
  const r = clampIndex(row, size.rows);
  return { anchor: { row: r, column: 0 }, focus: { row: r, column: size.columns - 1 } };
}

/** Click on a column letter: the whole column. */
export function selectColumn(column: number, size: GridSize): CellRange | null {
  if (size.rows <= 0 || size.columns <= 0) return null;
  const c = clampIndex(column, size.columns);
  return { anchor: { row: 0, column: c }, focus: { row: size.rows - 1, column: c } };
}

/** Every position in the rect, row by row, left to right. */
export function* iterateRect(rect: Rect): Generator<CellPos, void, undefined> {
  for (let row = rect.top; row <= rect.bottom; row++) {
    for (let column = rect.left; column <= rect.right; column++) yield { row, column };
  }
}

/** Every position in a range, row by row, left to right. */
export function iterateRange(range: CellRange): Generator<CellPos, void, undefined> {
  return iterateRect(normalizeRange(range));
}

/** Column index to spreadsheet letters: 0 -> A, 25 -> Z, 26 -> AA. */
export function columnLetters(index: number): string {
  let n = Math.max(0, Math.trunc(index)) + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}
