/**
 * T7.7: opening the Grid on any stored table changes nothing. Every table in the hand-written sandbox
 * fixtures (fixtures/sandbox), in the derived-document test helper and in a set of non-standard
 * shapes written here is opened in the Grid. No block, table or other document field changes, no
 * store write happens and nothing is saved. The Grid also draws the Spreadsheet for tables and
 * EmptyViewState when there are none. Never reads server/data, never uses the network or Gemini.
 * **Validates: Requirements NR9**
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { OmniDocument } from "@shared/document";

const { saveDocument } = vi.hoisted(() => ({ saveDocument: vi.fn(async (d: unknown) => d) }));
vi.mock("../services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/api")>()),
  saveDocument,
  getDocument: async () => {
    throw new Error("not mocked");
  },
  getAllDocuments: async () => [],
  createDocument: async () => {
    throw new Error("not mocked");
  },
  checkBackendHealth: async () => ({ ok: true }),
  generateAIDocument: async () => {
    throw new Error("not mocked");
  },
  editAIDocument: async () => {
    throw new Error("not mocked");
  },
}));

import { GridSheet } from "../components/grid/GridSheet";
import { GridView } from "../components/grid/GridView";
import { OmniDocumentSchema } from "../core/document";
import { isCanonicalTable } from "../core/document/tableUtils";
import type { ContentBlock } from "../core/document/types";
import { useDocumentStore } from "../store/documentStore";
import { useProposalStore } from "../store/proposalStore";
import { useSelectionStore } from "../store/selectionStore";
import { changeSourceItem, editRowCell, makeDerivedDoc, termEntry } from "./helpers/updateFixtures";

const reactApi = React as unknown as {
  useSyncExternalStore: <T>(sub: (cb: () => void) => () => void, get: () => T, getServer?: () => T) => T;
};
const originalUseSyncExternalStore = reactApi.useSyncExternalStore;
beforeAll(() => {
  reactApi.useSyncExternalStore = (sub, get) => originalUseSyncExternalStore(sub, get, get);
});
afterAll(() => {
  reactApi.useSyncExternalStore = originalUseSyncExternalStore;
});

// --- the stored tables -----------------------------------------------------------------------------

const fixtureDir = path.resolve(__dirname, "..", "..", "fixtures", "sandbox");
const fixtureDocs: OmniDocument[] = readdirSync(fixtureDir)
  .filter((n) => n.endsWith(".json"))
  .sort()
  .map((n) => OmniDocumentSchema.parse(JSON.parse(readFileSync(path.join(fixtureDir, n), "utf8"))));

/** Table shapes the old Grid showed read-only, plus ones it could convert. Hand-written. */
const NON_STANDARD: Array<[string, unknown]> = [
  ["headers and data (convertible)", { headers: ["X", "Y"], data: [[1, "a"], [2, "b"]] }],
  ["numbers in cells (convertible)", { columns: ["N"], rows: [[1], [2.5]] }],
  ["ragged rows", { columns: ["A", "B"], rows: [["1"], ["2", "3", "4"]] }],
  ["unknown object", { anything: true, nested: { a: [1, 2] } }],
  ["plain string", "just some text in a table block"],
  ["array of strings", ["a", "b"]],
  ["empty object", {}],
  ["standard with extra fields", { caption: "keep", columns: ["A"], rows: [["1"]], widths: [120], futureField: { x: 1 } }],
];

function oneTableDoc(id: string, content: unknown): OmniDocument {
  return {
    id,
    title: "Odd tables",
    schemaVersion: 1,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    blocks: [{ id: "odd", type: "table", content }],
    relationships: [],
    views: {},
  } as unknown as OmniDocument;
}

const derivedDocs: OmniDocument[] = [
  makeDerivedDoc(2, 3),
  changeSourceItem(makeDerivedDoc(2, 3), "G1", 1, termEntry(1, " revised")),
  editRowCell(makeDerivedDoc(2, 3), 0, 1, "mine"),
];

const allDocs: Array<[string, OmniDocument]> = [
  ...fixtureDocs.map((d): [string, OmniDocument] => [`fixture ${d.id}`, d]),
  ...derivedDocs.map((d, i): [string, OmniDocument] => [`derived doc ${i + 1}`, d]),
  ...NON_STANDARD.map(([name, content], i): [string, OmniDocument] => [`non-standard: ${name}`, oneTableDoc(`odd-${i}`, content)]),
];

const tablesOf = (d: OmniDocument): ContentBlock[] => d.blocks.filter((b) => b.type === "table");

// --- harness ---------------------------------------------------------------------------------------

const seed = (d: OmniDocument) => {
  useDocumentStore.setState({ document: d, documents: [d], isLoading: false, isSaving: false, error: null, undoLog: [] });
  useSelectionStore.getState().clearSelection();
  useProposalStore.getState().clear();
  saveDocument.mockClear();
};
const cur = () => useDocumentStore.getState().document;
const renderView = () => renderToStaticMarkup(createElement(GridView));
const renderSheet = (block: ContentBlock, total = 1) =>
  renderToStaticMarkup(
    createElement(GridSheet, { block, index: 0, total, readOnly: false, collapsed: false, onToggleCollapse: () => undefined, onNotice: () => undefined })
  );

/** Run `fn` while counting every store notification (document, selection, proposals). */
function countWrites(fn: () => void): number {
  let n = 0;
  const unsubscribes = [
    useDocumentStore.subscribe(() => void n++),
    useSelectionStore.subscribe(() => void n++),
    useProposalStore.subscribe(() => void n++),
  ];
  try {
    fn();
  } finally {
    unsubscribes.forEach((u) => u());
  }
  return n;
}

beforeEach(() => saveDocument.mockClear());

// --- tests -----------------------------------------------------------------------------------------

describe("opening a stored table in the Grid changes nothing (T7.7, NR9)", () => {
  it("covers real data: the fixtures, derived documents and every non-standard shape", () => {
    expect(fixtureDocs.length).toBeGreaterThan(0);
    expect(fixtureDocs.flatMap(tablesOf).length).toBeGreaterThan(0);
    expect(allDocs.flatMap(([, d]) => tablesOf(d)).some((b) => !isCanonicalTable(b.content))).toBe(true);
  });

  it.each(allDocs)("%s: the Grid and each of its sheets leave the document, stores and storage alone", (_name, doc) => {
    seed(doc);
    const snapshot = structuredClone(doc);
    const writes = countWrites(() => {
      renderView();
      renderView();
      for (const t of tablesOf(doc)) renderSheet(t, tablesOf(doc).length);
    });
    expect(writes).toBe(0);
    expect(cur()).toBe(doc);
    expect(cur()).toEqual(snapshot);
    for (const t of tablesOf(doc)) expect(cur().blocks.find((b) => b.id === t.id)!.content).toEqual(snapshot.blocks.find((b) => b.id === t.id)!.content);
    expect(useDocumentStore.getState().undoLog).toEqual([]);
    expect(saveDocument).not.toHaveBeenCalled();
  });

  it.each(allDocs.filter(([, d]) => tablesOf(d).length > 0))("%s: every table is drawn as a spreadsheet or, if non-standard, read-only", (_name, doc) => {
    seed(doc);
    for (const t of tablesOf(doc)) {
      const html = renderSheet(t, tablesOf(doc).length);
      if (isCanonicalTable(t.content)) {
        expect(html).toContain('class="sheet__table"');
        expect(html).not.toContain("grid-readonly");
      } else {
        expect(html).toContain("grid-readonly");
        expect(html).not.toContain('class="sheet__table"');
        expect(html).not.toContain("<textarea");
        expect(html).not.toContain("<input");
      }
    }
  });

  it("converting is offered only for tables that can be converted, and only as a button (it asks first)", () => {
    const html = (content: unknown) => renderSheet(oneTableDoc("c", content).blocks[0]);
    expect(html({ headers: ["X"], data: [[1]] })).toContain("Convert to editable table");
    expect(html({ columns: ["N"], rows: [[1]] })).toContain("Convert to editable table");
    expect(html({ anything: true })).not.toContain("Convert to editable table");
    expect(html("text")).not.toContain("Convert to editable table");
  });

  it("a canonical table keeps its unknown fields untouched when drawn", () => {
    const content = { caption: "keep", columns: ["A"], rows: [["1"]], widths: [120], futureField: { x: 1 } };
    const d = oneTableDoc("keep", content);
    seed(d);
    renderView();
    expect(cur().blocks[0].content).toEqual(content);
  });
});

describe("the Grid draws the Spreadsheet, and EmptyViewState when there are no tables", () => {
  it("tables are drawn with the Spreadsheet and the sheet tabs, not the old block list", () => {
    const d = fixtureDocs.find((x) => tablesOf(x).length > 0)!;
    seed(d);
    const html = renderView();
    expect(html).toContain('class="sheet__table"');
    expect(html).toContain('role="tablist"');
    expect(html).toContain('class="sheet"');
    for (const old of ["grid-row", "grid-type-select", "grid-gutter"]) expect(html).not.toContain(old);
  });

  it("a document with blocks but no tables shows EmptyViewState (no Spreadsheet, no tabs)", () => {
    const d = fixtureDocs.find((x) => x.blocks.length > 0 && tablesOf(x).length === 0)!;
    seed(d);
    const html = renderView();
    expect(html).toContain("No tables yet.");
    expect(html).toContain("Add manually (table)");
    expect(html).not.toContain('class="sheet__table"');
    expect(html).not.toContain('role="tablist"');
  });

  it("a document with no blocks says so", () => {
    const d = fixtureDocs.find((x) => x.blocks.length === 0);
    if (!d) return;
    seed(d);
    expect(renderView()).toContain("This document is empty.");
  });
});
