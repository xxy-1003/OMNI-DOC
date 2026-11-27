/**
 * T7.8 regression: right-clicking a column letter (or row number) while a different kind of selection
 * is active used to keep that selection, so "Delete column(s)" acted on every column of a selected
 * row. The menu now keeps the selection only when it is the kind the click targets.
 * **Validates: Requirements NR9.3**
 */
import { describe, expect, it } from "vitest";
import { normalizeRange, selectColumn, selectRow } from "../components/grid/rangeModel";
import { menuSelection } from "../components/grid/spreadsheetModel";

const size = { rows: 6, columns: 5 };
const rect = (r: ReturnType<typeof selectRow>) => normalizeRange(r!);

describe("menuSelection", () => {
  it("a column menu on column B replaces a whole-row selection with column B", () => {
    const next = menuSelection("column", { row: 0, column: 1 }, rect(selectRow(3, size)), size);
    expect(next).toEqual(selectColumn(1, size));
  });

  it("a row menu replaces a whole-column selection with the clicked row", () => {
    const next = menuSelection("row", { row: 2, column: 0 }, rect(selectColumn(4, size)), size);
    expect(next).toEqual(selectRow(2, size));
  });

  it("keeps a whole-column selection that includes the clicked column", () => {
    const current = normalizeRange({ anchor: { row: 0, column: 1 }, focus: { row: 5, column: 3 } });
    expect(menuSelection("column", { row: 0, column: 2 }, current, size)).toBeNull();
  });

  it("keeps a whole-row selection that includes the clicked row", () => {
    const current = normalizeRange({ anchor: { row: 1, column: 0 }, focus: { row: 3, column: 4 } });
    expect(menuSelection("row", { row: 2, column: 0 }, current, size)).toBeNull();
  });

  it("a partial range does not count as a column or row selection", () => {
    const current = normalizeRange({ anchor: { row: 1, column: 1 }, focus: { row: 2, column: 2 } });
    expect(menuSelection("column", { row: 0, column: 1 }, current, size)).toEqual(selectColumn(1, size));
    expect(menuSelection("row", { row: 1, column: 0 }, current, size)).toEqual(selectRow(1, size));
  });

  it("a cell menu keeps a range that contains the cell and otherwise selects the cell", () => {
    const current = normalizeRange({ anchor: { row: 1, column: 1 }, focus: { row: 2, column: 2 } });
    expect(menuSelection("cell", { row: 2, column: 1 }, current, size)).toBeNull();
    expect(menuSelection("cell", { row: 4, column: 4 }, current, size)).toEqual({ anchor: { row: 4, column: 4 }, focus: { row: 4, column: 4 } });
    expect(menuSelection("cell", { row: 0, column: 0 }, null, size)).toEqual({ anchor: { row: 0, column: 0 }, focus: { row: 0, column: 0 } });
  });
});
