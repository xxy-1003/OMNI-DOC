/**
 * Feature: multi-view-ai-sync-formatting, Property 19
 * Ownership filtering: each view shows exactly the blocks it owns (Text also previews tables),
 * and a stored cross-owner Relationship is preserved in the document but never drawn.
 * **Validates: Requirements NR2.1, NR2.2, NR2.3, NR2.4**
 */
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fc from "fast-check";
import type { OmniDocument } from "@shared/document";

import { FlowchartView } from "../components/flowchart/FlowchartView";
import { GridView } from "../components/grid/GridView";
import { MindMapView } from "../components/mindmap/MindMapView";
import { TextView } from "../components/text/TextView";
import {
  OmniDocumentSchema,
  ownerOf,
  relationshipsForView,
  visibleBlocksForView,
  type OwnerView,
} from "../core/document";
import { useDocumentStore } from "../store/documentStore";
import { useSelectionStore } from "../store/selectionStore";

// zustand reads getInitialState() as the server snapshot; use the live snapshot instead.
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

const BLOCK_TYPES = ["heading", "paragraph", "list", "table", "concept", "process", "decision"] as const;
type T = (typeof BLOCK_TYPES)[number];
const REL_TYPES = ["parent-child", "related", "next", "branch"] as const;
const VIEWS: OwnerView[] = ["text", "grid", "mindmap", "flowchart"];

const blockMarker = (i: number) => `MKB${i}X`;
const relMarker = (i: number) => `MKR${i}X`;

function buildDoc(types: T[], rels: { s: number; t: number; type: (typeof REL_TYPES)[number] }[]): OmniDocument {
  const blocks = types.map((type, i) => {
    const id = `b${i}`;
    const m = blockMarker(i);
    switch (type) {
      case "heading":
        return { id, type, content: m, level: 1 };
      case "list":
        return { id, type, content: [m, "second"] };
      case "table":
        return { id, type, content: { columns: [m], rows: [["cell"]] } };
      default:
        return { id, type, content: m };
    }
  });
  const relationships = rels.map((r, i) => ({
    id: `r${i}`,
    sourceBlockId: `b${r.s % types.length}`,
    targetBlockId: `b${r.t % types.length}`,
    type: r.type,
    label: relMarker(i),
  }));
  return OmniDocumentSchema.parse({
    id: "doc-p19",
    title: "P19",
    schemaVersion: 1,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    blocks,
    relationships,
    views: {},
  });
}

const COMPONENTS = { text: TextView, grid: GridView, mindmap: MindMapView, flowchart: FlowchartView };

function render(view: OwnerView, doc: OmniDocument): string {
  useDocumentStore.setState({ document: doc, documents: [doc] });
  useSelectionStore.getState().clearSelection();
  Object.assign(useDocumentStore.getInitialState(), useDocumentStore.getState());
  Object.assign(useSelectionStore.getInitialState(), useSelectionStore.getState());
  return renderToStaticMarkup(createElement(COMPONENTS[view]));
}

const docArb = fc
  .tuple(
    fc.array(fc.constantFrom(...BLOCK_TYPES), { minLength: 1, maxLength: 12 }),
    fc.array(
      fc.record({
        s: fc.nat(50),
        t: fc.nat(50),
        type: fc.constantFrom(...REL_TYPES),
      }),
      { maxLength: 10 },
    ),
  )
  .map(([types, rels]) => buildDoc(types, rels));

describe("Property 19: ownership filtering", () => {
  it("each view shows exactly the blocks it owns and draws no cross-owner relationship", () => {
    fc.assert(
      fc.property(docArb, (doc) => {
        const before = structuredClone(doc);
        const typeOf = new Map(doc.blocks.map((b) => [b.id, b.type]));

        for (const view of VIEWS) {
          const expectedIds = doc.blocks
            .filter((b) => ownerOf(b.type) === view || (view === "text" && b.type === "table"))
            .map((b) => b.id);

          // Pure functions
          expect(visibleBlocksForView(doc, view).map((b) => b.id)).toEqual(expectedIds);
          const drawn = relationshipsForView(doc, view);
          const expectedRels = doc.relationships
            .filter((r) => {
              if (view !== "mindmap" && view !== "flowchart") return false;
              return ownerOf(typeOf.get(r.sourceBlockId)!) === view && ownerOf(typeOf.get(r.targetBlockId)!) === view;
            })
            .map((r) => r.id);
          expect(drawn.map((r) => r.id)).toEqual(expectedRels);
          for (const r of drawn) {
            expect(ownerOf(typeOf.get(r.sourceBlockId)!)).toBe(view);
            expect(ownerOf(typeOf.get(r.targetBlockId)!)).toBe(view);
          }

          // Rendered markup
          const html = render(view, doc);
          doc.blocks.forEach((b, i) => {
            // The Grid draws one sheet at a time (the first table until another tab is chosen).
            const shown = view === "grid" ? expectedIds[0] === b.id : expectedIds.includes(b.id);
            expect(html.includes(blockMarker(i)), `${view} ${b.type} ${b.id}`).toBe(shown);
          });
          doc.relationships.forEach((r, i) => {
            expect(html.includes(relMarker(i)), `${view} relationship ${r.id}`).toBe(expectedRels.includes(r.id));
          });
          if (view === "grid") expect((html.match(/role="tab"/g) ?? []).length).toBe(expectedIds.length);
          if (view === "mindmap" || view === "flowchart") {
            expect((html.match(/class="graph-edge[" ]/g) ?? []).length).toBe(expectedRels.length);
          }
        }

        // Nothing was dropped or rewritten: every block and relationship is still stored.
        expect(doc).toEqual(before);
        expect(useDocumentStore.getState().document.relationships).toHaveLength(before.relationships.length);
        expect(useDocumentStore.getState().document.blocks).toHaveLength(before.blocks.length);
      }),
      { numRuns: 100 },
    );
  });

  it("a stored cross-owner relationship is preserved and never drawn", () => {
    const doc = buildDoc(["paragraph", "concept", "process"], [
      { s: 0, t: 1, type: "related" },
      { s: 1, t: 2, type: "next" },
    ]);
    expect(doc.relationships).toHaveLength(2);
    for (const view of VIEWS) {
      expect(relationshipsForView(doc, view)).toEqual([]);
      const html = render(view, doc);
      expect(html).not.toContain(relMarker(0));
      expect(html).not.toContain(relMarker(1));
    }
    expect(useDocumentStore.getState().document.relationships).toHaveLength(2);
  });
});
