/**
 * T4.7 verify: the Grid view shows only table blocks until Phase 7 (design Â§10.1),
 * and never offers other owners' blocks as editable items. Requirement NR2.2.
 *
 * Headless render with the zustand server-snapshot workaround used in
 * selectionGridView.test.ts. Fixtures are hand-written.
 */
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fc from "fast-check";
import { describe, it, expect, beforeEach, beforeAll, afterAll } from "vitest";
import type { OmniDocument } from "@shared/document";

import { GridView } from "../components/grid/GridView";
import { OmniDocumentSchema } from "../core/document";
import { createTable } from "../core/document/tableUtils";
import { useDocumentStore } from "../store/documentStore";
import { useSelectionStore } from "../store/selectionStore";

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

type Raw = Record<string, unknown>;

function makeDoc(blocks: Raw[], relationships: Raw[] = []): OmniDocument {
  return OmniDocumentSchema.parse({
    id: "doc-1",
    title: "T",
    schemaVersion: 1,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    blocks,
    relationships,
    views: {},
  });
}

const seed = (doc: OmniDocument) => {
  useDocumentStore.setState({ document: doc, documents: [doc], isLoading: false });
  useSelectionStore.getState().clearSelection();
};
const render = () => renderToStaticMarkup(createElement(GridView));
/** Sheets drawn as a body. The Grid draws one sheet at a time (the active tab). */
const rowIds = (html: string) => [...html.matchAll(/<div class="grid-sheet[^"]*" data-block-id="([^"]+)"/g)].map((m) => m[1]);
const tabCount = (html: string) => (html.match(/role="tab"/g) ?? []).length;
const anyIds = (html: string) => [...html.matchAll(/data-block-id="([^"]+)"/g)].map((m) => m[1]);

const OTHER = [
  { id: "h1", type: "heading", content: "HEADING-SENTINEL", level: 1 },
  { id: "p1", type: "paragraph", content: "PARAGRAPH-SENTINEL" },
  { id: "l1", type: "list", content: ["LIST-SENTINEL-A", "LIST-SENTINEL-B"], ordered: false },
  { id: "c1", type: "concept", content: "CONCEPT-SENTINEL" },
  { id: "pr1", type: "process", content: "PROCESS-SENTINEL" },
  { id: "d1", type: "decision", content: "DECISION-SENTINEL" },
];
const SENTINELS = ["HEADING-", "PARAGRAPH-", "LIST-SENTINEL", "CONCEPT-", "PROCESS-", "DECISION-"];
const TABLE = { id: "t1", type: "table", content: createTable(2, 2) };

describe("Grid ownership (T4.7, NR2.2)", () => {
  beforeEach(() => seed(makeDoc([])));

  it("shows one sheet tab per table for a document with every block type", () => {
    seed(makeDoc([OTHER[0], OTHER[1], TABLE, OTHER[2], OTHER[3], OTHER[4], OTHER[5]]));
    const html = render();
    expect(tabCount(html)).toBe(1);
    expect(rowIds(html)).toEqual(["t1"]);
    expect(anyIds(html)).toEqual(["t1"]);
    for (const s of SENTINELS) expect(html).not.toContain(s);
  });

  it("never renders other owners' blocks as rows or editable items, even with no table", () => {
    seed(makeDoc(OTHER));
    const html = render();
    expect(anyIds(html)).toEqual([]);
    expect(html).not.toMatch(/<tr [^>]*grid-row/);
    for (const s of SENTINELS) expect(html).not.toContain(s);
    expect(html).not.toContain("<textarea");
    expect(html).not.toContain("contenteditable");
  });

  it("offers no control that inserts or converts to a non-table block", () => {
    seed(makeDoc([TABLE, ...OTHER]));
    const html = render();
    expect(html).not.toMatch(/\+ (Paragraph|Heading|List|Concept|Process|Decision)/);
    expect(html).not.toMatch(/Insert (paragraph|heading|list|concept|process|decision)/i);
    // A table has no type selector, so it cannot be converted to a text kind.
    expect(html).not.toContain('<select class="toolbar-select grid-type-select"');
  });

  it("does not show a stored cross-owner relationship's other endpoint as an item", () => {
    seed(
      makeDoc(
        [TABLE, OTHER[3]],
        [{ id: "r1", type: "related", sourceBlockId: "c1", targetBlockId: "t1" }]
      )
    );
    const html = render();
    expect(anyIds(html)).toEqual(["t1"]);
    expect(html).not.toContain("CONCEPT-SENTINEL");
  });

  it("rendering does not change or save the document", () => {
    seed(makeDoc([TABLE, ...OTHER]));
    const before = useDocumentStore.getState().document;
    const snapshot = structuredClone(before);
    render();
    expect(useDocumentStore.getState().document).toBe(before);
    expect(useDocumentStore.getState().document).toEqual(snapshot);
  });

  it("property: one tab per table block; the first table is the sheet shown", () => {
    const types = ["heading", "paragraph", "list", "table", "concept", "process", "decision"] as const;
    fc.assert(
      fc.property(fc.array(fc.constantFrom(...types), { maxLength: 12 }), (kinds) => {
        const blocks: Raw[] = kinds.map((type, i) => {
          const id = `b${i}`;
          switch (type) {
            case "heading":
              return { id, type, content: `HEADING-${i}`, level: 1 };
            case "list":
              return { id, type, content: [`LIST-SENTINEL-${i}`], ordered: false };
            case "table":
              return { id, type, content: createTable(2, 2) };
            default:
              return { id, type, content: `${type.toUpperCase()}-${i}` };
          }
        });
        seed(makeDoc(blocks));
        const html = render();
        const expected = blocks.filter((b) => b.type === "table").map((b) => b.id);
        expect(tabCount(html)).toBe(expected.length);
        expect(rowIds(html)).toEqual(expected.slice(0, 1));
        expect(anyIds(html)).toEqual(expected.slice(0, 1));
        for (const b of blocks) {
          if (b.type !== "table") expect(html).not.toContain(String(b.content).replace(/^\[|\]$/g, ""));
        }
      }),
      { numRuns: 100 }
    );
  });
});
