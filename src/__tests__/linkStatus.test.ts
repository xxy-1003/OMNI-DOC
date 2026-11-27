/**
 * Phase 4: row keys in tables, link status of derived blocks, and the source-to-derived index.
 */
import { describe, expect, it } from "vitest";
import type { OmniDocument } from "@shared/document";
import {
  alignedRowKeys,
  deleteRow,
  insertRow,
  newRowKey,
  normalizeTable,
  rowKeyAt,
  setCell,
  type CanonicalTable,
} from "../core/document/tableUtils";
import { contentHash, linkStatus, rowLinkStatuses } from "../core/views/linkStatus";
import { derivedBlocksOf, sourcesOf, usageBySource, usageLabels } from "../core/views/usage";

const table = (rows: string[][], rowKeys?: string[]): CanonicalTable => ({ columns: ["A", "B"], rows, ...(rowKeys ? { rowKeys } : {}) });

describe("rowKeys in tableUtils", () => {
  it("insertRow adds a fresh key at the same position", () => {
    const t = insertRow(table([["1", "x"], ["2", "y"]], ["r1", "r2"]), 1);
    expect(t.rows).toHaveLength(3);
    expect(t.rowKeys?.[0]).toBe("r1");
    expect(t.rowKeys?.[2]).toBe("r2");
    expect(["r1", "r2"]).not.toContain(t.rowKeys?.[1]);
    expect(alignedRowKeys(t)).not.toBeNull();
  });

  it("deleteRow removes that row's key and keeps the others in place", () => {
    const t = deleteRow(table([["1", "x"], ["2", "y"], ["3", "z"]], ["r1", "r2", "r3"]), 1);
    expect(t.rows).toEqual([["1", "x"], ["3", "z"]]);
    expect(t.rowKeys).toEqual(["r1", "r3"]);
    expect(rowKeyAt(t, 1)).toBe("r3");
  });

  it("new keys never reuse a key that is in use or was just removed from the end", () => {
    const fresh = newRowKey(["r1", "r5", "custom"]);
    expect(["r1", "r5", "custom"]).not.toContain(fresh);
    expect(fresh).not.toBe("");
    expect(newRowKey([])).not.toBe("");
    let t = table([["1", "x"]], ["r1"]);
    t = insertRow(t, 1);
    t = insertRow(t, 2);
    expect(new Set(t.rowKeys).size).toBe(3);
  });

  it("tables without keys stay without keys", () => {
    const t = insertRow(table([["1", "x"]]), 0);
    expect("rowKeys" in t).toBe(false);
    expect("rowKeys" in deleteRow(t, 0)).toBe(false);
  });

  it("keys that do not line up with the rows mean every row is unlinked, and are left exactly as they are", () => {
    const broken = table([["1", "x"], ["2", "y"]], ["r1"]);
    expect(alignedRowKeys(broken)).toBeNull();
    expect(rowKeyAt(broken, 0)).toBeNull();
    expect(insertRow(broken, 0).rowKeys).toEqual(["r1"]);
    expect(deleteRow(broken, 0).rowKeys).toEqual(["r1"]);
    expect(alignedRowKeys(table([["1", "x"], ["2", "y"]], ["r1", "r1"]))).toBeNull(); // duplicate
    expect(alignedRowKeys(table([["1", "x"]], [""]))).toBeNull(); // empty key
  });

  it("other table operations keep the keys", () => {
    const t = setCell(table([["1", "x"]], ["r1"]), 0, 1, "changed");
    expect(t.rowKeys).toEqual(["r1"]);
    const normalized = normalizeTable({ columns: ["A", "B"], rows: [["1"], ["2", "y"]], rowKeys: ["r1", "r2"] });
    expect(normalized.ok && normalized.table.rowKeys).toEqual(["r1", "r2"]);
  });
});

// ---------------------------------------------------------------------------

const source = { id: "src", type: "list" as const, content: ["Reset your password", "Enable two-factor"] };
const para = { id: "para", type: "paragraph" as const, content: "Use a **strong** password." };

const doc = (blocks: OmniDocument["blocks"], title = "Security"): OmniDocument => ({
  id: "d",
  title,
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks,
  relationships: [],
  views: {},
});

const node = (over: Record<string, unknown> = {}) => {
  const content = "Reset your password";
  return {
    id: "n",
    type: "concept" as const,
    content,
    origin: {
      method: "rule" as const,
      refs: [{ kind: "item" as const, blockId: "src", text: "Reset your password", aligned: "Reset your password" }],
      generatedHash: contentHash(content),
    },
    ...over,
  };
};

describe("linkStatus", () => {
  it("authored: no origin", () => {
    expect(linkStatus(source, doc([source]))).toBe("authored");
  });

  it("in-sync: content and source are as they were", () => {
    expect(linkStatus(node(), doc([source, node()]))).toBe("in-sync");
  });

  it("ai-new and detached are reported as such", () => {
    const aiNew = node({ origin: { method: "ai-new", refs: [] } });
    expect(linkStatus(aiNew, doc([source, aiNew]))).toBe("ai-new");
    const detached = node({ origin: { ...node().origin, detached: true } });
    expect(linkStatus(detached, doc([source, detached]))).toBe("detached");
  });

  it("edited: the node's own content changed, the source did not", () => {
    const edited = node({ content: "Change your password" });
    expect(linkStatus(edited, doc([source, edited]))).toBe("edited");
  });

  it("source-changed: the source no longer has the text the node was made from", () => {
    const changedSource = { ...source, content: ["Reset your password now", "Enable two-factor"] };
    expect(linkStatus(node(), doc([changedSource, node()]))).toBe("source-changed");
  });

  it("edited-and-source-changed: both", () => {
    const changedSource = { ...source, content: ["Reset your password now"] };
    const edited = node({ content: "Mine" });
    expect(linkStatus(edited, doc([changedSource, edited]))).toBe("edited-and-source-changed");
  });

  it("missing: the source block was deleted (the node itself is kept)", () => {
    expect(linkStatus(node(), doc([node()]))).toBe("missing");
  });

  it("block, span and title references are compared with the current source", () => {
    const blockRef = node({ origin: { method: "ai", refs: [{ kind: "block", blockId: "para", text: contentHash(para.content), aligned: contentHash(para.content) }] } });
    expect(linkStatus(blockRef, doc([para, blockRef]))).toBe("in-sync");
    expect(linkStatus(blockRef, doc([{ ...para, content: "Different" }, blockRef]))).toBe("source-changed");

    const span = node({ origin: { method: "ai", refs: [{ kind: "span", blockId: "para", text: "**strong**", aligned: "**strong**" }] } });
    expect(linkStatus(span, doc([para, span]))).toBe("in-sync");
    expect(linkStatus(span, doc([{ ...para, content: "Use a long password." }, span]))).toBe("missing"); // span gone: nothing to match (design §3.4)

    const title = node({ origin: { method: "ai", refs: [{ kind: "title", text: "Security", aligned: "Security" }] } });
    expect(linkStatus(title, doc([title], "Security"))).toBe("in-sync");
    expect(linkStatus(title, doc([title], "Renamed"))).toBe("source-changed");
  });

  it("a reference whose text no longer equals what it was aligned to counts as a changed source", () => {
    const stale = node({ origin: { ...node().origin, refs: [{ kind: "item", blockId: "src", text: "Reset your password now", aligned: "Reset your password" }] } });
    expect(linkStatus(stale, doc([source, stale]))).toBe("source-changed");
  });

  it("does not modify the document", () => {
    const d = doc([source, node()]);
    const before = structuredClone(d);
    linkStatus(node(), d);
    expect(d).toEqual(before);
  });
});

describe("rowLinkStatuses", () => {
  const rowText = (a: string) => [a, "x"];
  const derivedTable = (rows: string[][], rowKeys: string[], rowRefs: Record<string, unknown>) => ({
    id: "t",
    type: "table" as const,
    content: { columns: ["Step", "Detail"], rows, rowKeys },
    origin: {
      method: "rule" as const,
      refs: [{ kind: "block" as const, blockId: "src", text: contentHash(source.content), aligned: contentHash(source.content) }],
      generatedHash: "ignored-for-rows",
      rowRefs,
    },
  });
  const refFor = (text: string, row: string[]) => ({ text, aligned: text, generatedHash: contentHash(row) });

  it("reports each row from its own reference", () => {
    const rows = [rowText("Reset your password"), rowText("Enable two-factor")];
    const t = derivedTable(rows, ["r1", "r2"], { r1: refFor("Reset your password", rows[0]), r2: refFor("Enable two-factor", rows[1]) });
    expect(rowLinkStatuses(t as never, doc([source, t as never]))).toEqual({ r1: "in-sync", r2: "in-sync" });
  });

  it("flags an edited row and a row whose source text is gone, independently", () => {
    const rows = [["Reset your password", "mine"], rowText("Gone text")];
    const t = derivedTable(rows, ["r1", "r2"], { r1: refFor("Reset your password", rowText("Reset your password")), r2: refFor("Gone text", rows[1]) });
    expect(rowLinkStatuses(t as never, doc([source, t as never]))).toEqual({ r1: "edited", r2: "missing" });
  });

  it("is null (no row is linked) when the keys do not line up or there is no mapping", () => {
    const rows = [rowText("a"), rowText("b")];
    const misaligned = derivedTable(rows, ["r1"], { r1: refFor("a", rows[0]) });
    expect(rowLinkStatuses(misaligned as never, doc([source, misaligned as never]))).toBeNull();
    const plain = { id: "t2", type: "table" as const, content: { columns: ["A"], rows: [["1"]], rowKeys: ["r1"] } };
    expect(rowLinkStatuses(plain as never, doc([plain as never]))).toBeNull();
  });
});

describe("usage index", () => {
  const n1 = node({ id: "n1" });
  const n2 = node({ id: "n2" });
  const step = { id: "s1", type: "process" as const, content: "Reset", origin: { method: "ai" as const, refs: [{ kind: "item" as const, blockId: "src", text: "Reset your password", aligned: "Reset your password" }] } };
  const d = doc([source, para, n1, n2, step]);

  it("lists the blocks derived from a source and the sources of a derived block", () => {
    expect(derivedBlocksOf("src", d).map((b) => b.id)).toEqual(["n1", "n2", "s1"]);
    expect(derivedBlocksOf("para", d)).toEqual([]);
    expect(sourcesOf(n1 as never, d).map((b) => b.id)).toEqual(["src"]);
  });

  it("counts derived blocks per view for the used-in chips", () => {
    const usage = usageBySource(d);
    expect(usage.get("src")).toEqual({ mindmap: 2, flowchart: 1 });
    expect(usage.has("para")).toBe(false);
    expect(usageLabels(usage.get("src")!)).toEqual(["Mind Map (2)", "Flowchart (1)"]);
  });
});
