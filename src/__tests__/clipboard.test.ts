import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  applyPastePlan,
  copyRectAsTsv,
  parseTsv,
  pasteIntoTable,
  planPaste,
  serializeTsv,
} from "../components/grid/clipboard";
import { alignedRowKeys, isCanonicalTable, type CanonicalTable } from "../core/document/tableUtils";

// T7.1: TSV clipboard and paste growth. Design §10.1, NR9.3, NR3.5.
const table = (extra: Record<string, unknown> = {}): CanonicalTable => ({
  columns: ["A", "B"],
  rows: [
    ["a0", "b0"],
    ["a1", "b1"],
  ],
  ...extra,
});

describe("parseTsv", () => {
  it("parses Excel text with CRLF and a trailing newline", () => {
    expect(parseTsv("a\tb\r\nc\td\r\n")).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
  });

  it("parses Sheets text with LF and a trailing newline", () => {
    expect(parseTsv("a\tb\nc\td\n")).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
  });

  it("parses without a trailing newline and with lone CR", () => {
    expect(parseTsv("a\tb")).toEqual([["a", "b"]]);
    expect(parseTsv("a\rb")).toEqual([["a"], ["b"]]);
  });

  it("keeps tabs, newlines and doubled quotes inside quoted cells", () => {
    expect(parseTsv('"x\ty"\t"line1\r\nline2"\t"say ""hi"""\r\n')).toEqual([["x\ty", "line1\r\nline2", 'say "hi"']]);
  });

  it("treats a quote inside a cell as literal", () => {
    expect(parseTsv('5" pipe\tb')).toEqual([['5" pipe', "b"]]);
  });

  it("keeps empty cells and empty rows, only dropping one trailing line break", () => {
    expect(parseTsv("\t\tc\n")).toEqual([["", "", "c"]]);
    expect(parseTsv("a\n\nb\n")).toEqual([["a"], [""], ["b"]]);
    expect(parseTsv("a\n\n")).toEqual([["a"], [""]]);
    expect(parseTsv("")).toEqual([[""]]);
    expect(parseTsv("\n")).toEqual([[""]]);
  });

  it("keeps ragged rows ragged", () => {
    expect(parseTsv("a\tb\tc\nd\n")).toEqual([["a", "b", "c"], ["d"]]);
  });

  it("takes the rest of the text for an unterminated quote", () => {
    expect(parseTsv('a\t"b\tc\nd')).toEqual([["a", "b\tc\nd"]]);
  });
});

describe("serializeTsv", () => {
  it("quotes only cells with tab, newline, CR or quote and ends every row", () => {
    expect(serializeTsv([["a", "b c"], ['q"', "t\tx", "n\ny"]])).toBe('a\tb c\n"q"""\t"t\tx"\t"n\ny"\n');
  });

  it("uses the requested line ending", () => {
    expect(serializeTsv([["a"], ["b"]], "\r\n")).toBe("a\r\nb\r\n");
  });

  it("copies a rect", () => {
    expect(copyRectAsTsv(table(), { top: 0, left: 1, bottom: 1, right: 1 })).toBe("b0\nb1\n");
  });
});

describe("TSV round trip", () => {
  const cell = fc.oneof(
    fc.string({ maxLength: 8 }),
    fc.array(fc.constantFrom("a", "\t", "\n", "\r", '"', " "), { maxLength: 8 }).map((p) => p.join(""))
  );
  const matrix = fc.array(fc.array(cell, { minLength: 1, maxLength: 5 }), { minLength: 1, maxLength: 5 });

  it("parse(serialize(x)) equals x", () => {
    fc.assert(
      fc.property(matrix, (x) => {
        expect(parseTsv(serializeTsv(x))).toEqual(x);
        expect(parseTsv(serializeTsv(x, "\r\n"))).toEqual(x);
      })
    );
  });

  it("serialize(parse(t)) is a fixed point after one pass", () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom("a", "b", "\t", "\n", "\r", '"')).map((p) => p.join("")), (t) => {
        const once = serializeTsv(parseTsv(t));
        expect(serializeTsv(parseTsv(once))).toBe(once);
      })
    );
  });
});

describe("planPaste", () => {
  it("needs no growth when the data fits", () => {
    const plan = planPaste({ rows: 2, columns: 2 }, { row: 0, column: 0 }, [["x", "y"]]);
    expect(plan).toMatchObject({ addRows: 0, addColumns: 0, size: { rows: 2, columns: 2 } });
    expect(plan.area).toEqual({ top: 0, left: 0, bottom: 0, right: 1 });
  });

  it("computes extra rows and columns from the anchor", () => {
    const plan = planPaste({ rows: 2, columns: 2 }, { row: 1, column: 1 }, [
      ["a", "b", "c"],
      ["d", "e", "f"],
    ]);
    expect(plan.addRows).toBe(1);
    expect(plan.addColumns).toBe(2);
    expect(plan.size).toEqual({ rows: 3, columns: 4 });
    expect(plan.area).toEqual({ top: 1, left: 1, bottom: 2, right: 3 });
  });

  it("ragged data only writes the cells it has", () => {
    const plan = planPaste({ rows: 3, columns: 3 }, { row: 0, column: 0 }, [["a", "b", "c"], ["d"]]);
    expect(plan.writes).toHaveLength(4);
    expect(plan.writes.some((w) => w.row === 1 && w.column === 1)).toBe(false);
  });

  it("a single value fills a larger selection", () => {
    const plan = planPaste({ rows: 3, columns: 3 }, { row: 0, column: 0 }, [["x"]], {
      selection: { top: 0, left: 0, bottom: 1, right: 2 },
    });
    expect(plan.writes).toHaveLength(6);
    expect(plan.addRows + plan.addColumns).toBe(0);
  });

  it("does nothing for empty data and rejects a bad anchor", () => {
    expect(planPaste({ rows: 1, columns: 1 }, { row: 0, column: 0 }, []).area).toBeNull();
    expect(() => planPaste({ rows: 1, columns: 1 }, { row: 0, column: 5 }, [["x"]])).toThrow();
    expect(() => planPaste({ rows: 1, columns: 1 }, { row: -1, column: 0 }, [["x"]])).toThrow();
    expect(() => planPaste({ rows: 1, columns: 1 }, { row: 3, column: 0 }, [["x"]])).toThrow();
  });
});

describe("pasteIntoTable", () => {
  it("grows rows and columns, keeps rowKeys aligned and the old keys in place", () => {
    const t = table({ rowKeys: ["r1", "r2"] });
    const { table: out } = pasteIntoTable(t, { row: 1, column: 1 }, [
      ["x", "y"],
      ["z", "w"],
    ]);
    expect(isCanonicalTable(out)).toBe(true);
    expect(out.columns).toHaveLength(3);
    expect(out.rows).toEqual([
      ["a0", "b0", ""],
      ["a1", "x", "y"],
      ["", "z", "w"],
    ]);
    const keys = alignedRowKeys(out)!;
    expect(keys).not.toBeNull();
    expect(keys.slice(0, 2)).toEqual(["r1", "r2"]);
    expect(keys).toHaveLength(3);
  });

  it("preserves unknown fields and does not mutate the input", () => {
    const origin = { rowRefs: { r1: "src1" }, source: "x" };
    const t = table({ rowKeys: ["r1", "r2"], caption: "Cap", origin });
    const snapshot = JSON.stringify(t);
    const { table: out } = pasteIntoTable(t, { row: 0, column: 0 }, [["1"], ["2"], ["3"]]);
    expect(out.caption).toBe("Cap");
    expect(out.origin).toEqual(origin);
    expect(out.rows.map((r) => r[0])).toEqual(["1", "2", "3"]);
    expect(JSON.stringify(t)).toBe(snapshot);
  });

  it("leaves rowKeys alone when they are not aligned", () => {
    const t = table({ rowKeys: ["only-one"] });
    const { table: out } = pasteIntoTable(t, { row: 1, column: 0 }, [["a"], ["b"], ["c"]]);
    expect(out.rowKeys).toEqual(["only-one"]);
  });

  it("refuses a table that is not canonical", () => {
    const bad = { columns: ["A"], rows: [["a", "extra"]] } as CanonicalTable;
    expect(() => applyPastePlan(bad, planPaste({ rows: 1, columns: 1 }, { row: 0, column: 0 }, [["x"]]))).toThrow();
  });

  it("ragged paste leaves cells the data does not cover unchanged", () => {
    const { table: out } = pasteIntoTable(table(), { row: 0, column: 0 }, [["p", "q"], ["r"]]);
    expect(out.rows).toEqual([
      ["p", "q"],
      ["r", "b1"],
    ]);
  });

  it("property: result is canonical, never shrinks, data lands at the anchor, keys stay aligned", () => {
    const data = fc.array(fc.array(fc.string({ maxLength: 4 }), { minLength: 1, maxLength: 4 }), { minLength: 1, maxLength: 4 });
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 4 }),
        fc.integer({ min: 1, max: 4 }),
        fc.boolean(),
        fc.integer({ min: 0, max: 5 }),
        fc.integer({ min: 0, max: 3 }),
        data,
        (rows, columns, keyed, ar, ac, pasted) => {
          const row = Math.min(ar, rows);
          const column = Math.min(ac, columns - 1);
          const t: CanonicalTable = {
            columns: Array.from({ length: columns }, (_, i) => `C${i}`),
            rows: Array.from({ length: rows }, (_, r) => Array.from({ length: columns }, (_, c) => `${r}.${c}`)),
            note: "keep",
            ...(keyed ? { rowKeys: Array.from({ length: rows }, (_, i) => `k${i}`) } : {}),
          };
          const { table: out } = pasteIntoTable(t, { row, column }, pasted);
          expect(isCanonicalTable(out)).toBe(true);
          expect(out.note).toBe("keep");
          expect(out.rows.length).toBeGreaterThanOrEqual(rows);
          expect(out.columns.length).toBeGreaterThanOrEqual(columns);
          pasted.forEach((cells, r) =>
            cells.forEach((value, c) => expect(out.rows[row + r][column + c]).toBe(value))
          );
          if (keyed) {
            const keys = alignedRowKeys(out);
            expect(keys).not.toBeNull();
            expect(keys!.slice(0, rows)).toEqual(Array.from({ length: rows }, (_, i) => `k${i}`));
          } else {
            expect(out.rowKeys).toBeUndefined();
          }
        }
      )
    );
  });
});
