import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  alignedRowKeys,
  deleteColumn,
  deleteRow,
  insertColumn,
  insertRow,
  newRowKey,
  type CanonicalTable,
} from "../core/document/tableUtils";

// T4.3 verify-only: gaps not covered by linkStatus.test.ts. Design §3.2, NR3.5.
const mk = (n: number, rowKeys?: unknown): CanonicalTable => ({
  columns: ["A", "B"],
  rows: Array.from({ length: n }, (_, i) => [`a${i}`, `b${i}`]),
  ...(rowKeys !== undefined ? { rowKeys: rowKeys as string[] } : {}),
});

describe("tableUtils rowKeys (T4.3)", () => {
  it("insertRow at start and end keeps keys aligned and unique", () => {
    const t = mk(2, ["r1", "r2"]);
    const first = insertRow(t, 0);
    const last = insertRow(t, 2);
    expect(first.rowKeys?.slice(1)).toEqual(["r1", "r2"]);
    expect(last.rowKeys?.slice(0, 2)).toEqual(["r1", "r2"]);
    expect(alignedRowKeys(first)).not.toBeNull();
    expect(alignedRowKeys(last)).not.toBeNull();
  });

  it("a key freed by deleteRow is not reused for a different row after later keys exist", () => {
    const t = deleteRow(mk(3, ["r1", "r2", "r3"]), 0);
    const inserted = insertRow(t, 0);
    expect(inserted.rowKeys?.slice(1)).toEqual(["r2", "r3"]);
    expect(["r1", "r2", "r3"]).not.toContain(inserted.rowKeys?.[0]);
    expect(["r2", "x"]).not.toContain(newRowKey(["r2", "x"]));
  });

  it("deleting the highest key then inserting never reuses the deleted key", () => {
    const t = insertRow(deleteRow(mk(2, ["r1", "r2"]), 1), 1);
    expect(t.rowKeys?.[0]).toBe("r1");
    expect(t.rowKeys).not.toContain("r2");
    expect(alignedRowKeys(t)).not.toBeNull();
  });

  it("property: a key that was ever issued is never issued again to a different row", () => {
    // Feature: multi-view-ai-sync-formatting, T4.3 NR3.5 no key reuse
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.boolean(), fc.nat(10)), { maxLength: 40 }),
        (ops) => {
          let t = mk(2, ["r1", "r2"]);
          const everSeen = new Set(["r1", "r2"]);
          for (const [insert, n] of ops) {
            if (insert) {
              const before = new Set(t.rowKeys);
              t = insertRow(t, n % (t.rows.length + 1));
              const added = t.rowKeys!.filter((k) => !before.has(k));
              expect(added).toHaveLength(1);
              expect(everSeen.has(added[0])).toBe(false);
              everSeen.add(added[0]);
            } else if (t.rows.length > 0) {
              t = deleteRow(t, n % t.rows.length);
            }
          }
        }
      ),
      { numRuns: 200 }
    );
  });

  it("does not mutate the input table", () => {
    const t = mk(2, ["r1", "r2"]);
    const snapshot = JSON.stringify(t);
    insertRow(t, 1);
    deleteRow(t, 0);
    expect(JSON.stringify(t)).toBe(snapshot);
  });

  it("mismatched keys (too many, non-string, empty, duplicate) are left untouched and rows stay unlinked", () => {
    for (const bad of [["r1", "r2", "r3"], ["r1", 2], ["r1", ""], ["r1", "r1"]]) {
      const t = mk(2, bad);
      expect(alignedRowKeys(t)).toBeNull();
      expect(insertRow(t, 1).rowKeys).toEqual(bad);
      expect(deleteRow(t, 1).rowKeys).toEqual(bad);
    }
  });

  it("non-array rowKeys are ignored and kept as they are", () => {
    const t = { ...mk(1), rowKeys: "r1" as unknown as string[] };
    expect(alignedRowKeys(t)).toBeNull();
    expect(insertRow(t, 0).rowKeys).toBe("r1");
  });

  it("column operations keep rowKeys", () => {
    const t = mk(2, ["r1", "r2"]);
    expect(insertColumn(t, 1).rowKeys).toEqual(["r1", "r2"]);
    expect(deleteColumn(t, 0).rowKeys).toEqual(["r1", "r2"]);
  });

  it("property: random insert/delete sequences keep keys aligned, unique and rows paired with their keys", () => {
    // Feature: multi-view-ai-sync-formatting, T4.3 rowKeys stability
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.boolean(), fc.nat(10)), { maxLength: 20 }),
        (ops) => {
          let t = mk(3, ["r1", "r2", "r3"]);
          const keyToCell = new Map<string, string>([["r1", "a0"], ["r2", "a1"], ["r3", "a2"]]);
          const deleted = new Set<string>();
          for (const [insert, n] of ops) {
            if (insert) t = insertRow(t, n % (t.rows.length + 1));
            else if (t.rows.length > 0) {
              deleted.add(t.rowKeys![n % t.rows.length]);
              t = deleteRow(t, n % t.rows.length);
            }
            const keys = alignedRowKeys(t);
            expect(keys).not.toBeNull();
            keys!.forEach((k, i) => {
              // original rows whose key was never deleted keep their own content
              if (keyToCell.has(k) && !deleted.has(k)) expect(t.rows[i][0]).toBe(keyToCell.get(k));
            });
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});
