import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  cellRange,
  clampPosition,
  clampRange,
  clampRect,
  columnLetters,
  extendByArrow,
  extendRange,
  isSingleCell,
  iterateRange,
  normalizeRange,
  rangeSize,
  rectContains,
  selectAll,
  selectColumn,
  selectRow,
  step,
  type CellRange,
} from "../components/grid/rangeModel";

// T7.1: pure range model. Design §10.1, NR9.3.
const size = { rows: 4, columns: 3 };

describe("rangeModel (T7.1)", () => {
  it("normalizes a range dragged up and left", () => {
    const range: CellRange = { anchor: { row: 3, column: 2 }, focus: { row: 1, column: 0 } };
    expect(normalizeRange(range)).toEqual({ top: 1, left: 0, bottom: 3, right: 2 });
    expect(rangeSize(normalizeRange(range))).toEqual({ rows: 3, columns: 3 });
  });

  it("shift-extension keeps the anchor and moves the focus", () => {
    const start = cellRange({ row: 1, column: 1 });
    expect(isSingleCell(start)).toBe(true);
    const next = extendRange(start, { row: 3, column: 0 });
    expect(next.anchor).toEqual({ row: 1, column: 1 });
    expect(normalizeRange(next)).toEqual({ top: 1, left: 0, bottom: 3, right: 1 });
  });

  it("shift+arrow stops at the edges", () => {
    let r = cellRange({ row: 0, column: 0 });
    r = extendByArrow(r, "up", size);
    r = extendByArrow(r, "left", size);
    expect(r.focus).toEqual({ row: 0, column: 0 });
    for (let i = 0; i < 10; i++) r = extendByArrow(extendByArrow(r, "down", size), "right", size);
    expect(r.focus).toEqual({ row: 3, column: 2 });
    expect(r.anchor).toEqual({ row: 0, column: 0 });
  });

  it("clamps positions, ranges and rects, including an empty grid", () => {
    expect(clampPosition({ row: 9, column: -2 }, size)).toEqual({ row: 3, column: 0 });
    expect(clampPosition({ row: 5, column: 5 }, { rows: 0, columns: 0 })).toEqual({ row: 0, column: 0 });
    expect(clampRange({ anchor: { row: 8, column: 8 }, focus: { row: 0, column: 0 } }, size).anchor).toEqual({
      row: 3,
      column: 2,
    });
    expect(clampRect({ top: 2, left: 1, bottom: 9, right: 9 }, size)).toEqual({ top: 2, left: 1, bottom: 3, right: 2 });
    expect(clampRect({ top: 0, left: 0, bottom: 0, right: 0 }, { rows: 0, columns: 3 })).toBeNull();
  });

  it("iterates row by row, left to right", () => {
    const cells = [...iterateRange({ anchor: { row: 1, column: 2 }, focus: { row: 0, column: 1 } })];
    expect(cells).toEqual([
      { row: 0, column: 1 },
      { row: 0, column: 2 },
      { row: 1, column: 1 },
      { row: 1, column: 2 },
    ]);
  });

  it("selects all, a row and a column", () => {
    expect(normalizeRange(selectAll(size)!)).toEqual({ top: 0, left: 0, bottom: 3, right: 2 });
    expect(normalizeRange(selectRow(2, size)!)).toEqual({ top: 2, left: 0, bottom: 2, right: 2 });
    expect(normalizeRange(selectColumn(1, size)!)).toEqual({ top: 0, left: 1, bottom: 3, right: 1 });
    expect(selectAll({ rows: 0, columns: 2 })).toBeNull();
  });

  it("names columns like a spreadsheet", () => {
    expect([0, 1, 25, 26, 27, 51, 52, 701, 702].map(columnLetters)).toEqual(["A", "B", "Z", "AA", "AB", "AZ", "BA", "ZZ", "AAA"]);
  });

  it("step moves one cell and clamps", () => {
    expect(step({ row: 0, column: 0 }, "down", size)).toEqual({ row: 1, column: 0 });
    expect(step({ row: 3, column: 2 }, "right", size)).toEqual({ row: 3, column: 2 });
  });
});

const pos = fc.record({ row: fc.integer({ min: 0, max: 30 }), column: fc.integer({ min: 0, max: 30 }) });

describe("rangeModel properties (T7.1)", () => {
  it("normalized rect is ordered, contains both ends, and iterates exactly its area", () => {
    fc.assert(
      fc.property(pos, pos, (anchor, focus) => {
        const range = { anchor, focus };
        const rect = normalizeRange(range);
        expect(rect.top).toBeLessThanOrEqual(rect.bottom);
        expect(rect.left).toBeLessThanOrEqual(rect.right);
        expect(rectContains(rect, anchor)).toBe(true);
        expect(rectContains(rect, focus)).toBe(true);
        const cells = [...iterateRange(range)];
        const s = rangeSize(rect);
        expect(cells).toHaveLength(s.rows * s.columns);
        expect(new Set(cells.map((c) => `${c.row}:${c.column}`)).size).toBe(cells.length);
        expect(cells.every((c) => rectContains(rect, c))).toBe(true);
      })
    );
  });

  it("clamped ranges always lie inside a non-empty grid", () => {
    fc.assert(
      fc.property(pos, pos, fc.integer({ min: 1, max: 10 }), fc.integer({ min: 1, max: 10 }), (anchor, focus, rows, columns) => {
        const rect = normalizeRange(clampRange({ anchor, focus }, { rows, columns }));
        expect(rect.top).toBeGreaterThanOrEqual(0);
        expect(rect.left).toBeGreaterThanOrEqual(0);
        expect(rect.bottom).toBeLessThan(rows);
        expect(rect.right).toBeLessThan(columns);
      })
    );
  });
});
