/**
 * T4.10: EmptyViewState. Design 3.6, 10.5. Requirements NR2.7, NR2.8, NR10.5.
 * Headless render tests (node env, renderToStaticMarkup). The empty state is display only.
 */
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { OmniDocument } from "@shared/document";

const { saveDocument } = vi.hoisted(() => ({ saveDocument: vi.fn(async (d: unknown) => d) }));

vi.mock("../services/api", () => ({
  saveDocument,
  getDocument: async () => {
    throw new Error("not mocked");
  },
  getAllDocuments: async () => [],
  createDocument: async () => {
    throw new Error("not mocked");
  },
  deleteDocument: async () => undefined,
  getDocumentHistory: async () => [],
  restoreDocumentVersion: async () => {
    throw new Error("not mocked");
  },
  checkBackendHealth: async () => ({ ok: true }),
  generateAIDocument: async () => {
    throw new Error("not mocked");
  },
  editAIDocument: async () => {
    throw new Error("not mocked");
  },
  sendChatMessage: async () => {
    throw new Error("not mocked");
  },
  ChatApiError: class ChatApiError extends Error {},
}));

import { blocksForView, hiddenBlockCount, hiddenBlockOwners, isEmptyView } from "../core/document";
import { TextView } from "../components/text/TextView";
import { GridView } from "../components/grid/GridView";
import { MindMapView } from "../components/mindmap/MindMapView";
import { FlowchartView } from "../components/flowchart/FlowchartView";
import { EmptyViewState } from "../components/shared/EmptyViewState";
import { addManually, joinViewNames } from "../components/shared/emptyViewActions";
import { useDocumentStore } from "../store/documentStore";
import { useSelectionStore } from "../store/selectionStore";

// zustand's server snapshot ignores state preset with setState(); use the live snapshot instead.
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

const doc = (blocks: OmniDocument["blocks"]): OmniDocument => ({
  id: "doc-1",
  title: "T",
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks,
  relationships: [],
  views: {},
});

const textOnly = doc([
  { id: "h1", type: "heading", content: "Title", level: 1 },
  { id: "p1", type: "paragraph", content: "Body" },
  { id: "l1", type: "list", content: ["a", "b"] },
]);

const seed = (d: OmniDocument) => {
  useDocumentStore.setState({ document: d, documents: [d], isLoading: false, isSaving: false, error: null, undoLog: [] });
  useSelectionStore.getState().clearSelection();
};
const plain = (markup: string) => markup.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
const render = (view: React.FunctionComponent) => plain(renderToStaticMarkup(createElement(view)));

beforeEach(() => {
  saveDocument.mockClear();
  seed(textOnly);
});

describe("isEmptyView and hidden owners (pure)", () => {
  it("is computed from the blocks the view owns", () => {
    expect(isEmptyView(textOnly, "grid")).toBe(true);
    expect(isEmptyView(textOnly, "mindmap")).toBe(true);
    expect(isEmptyView(textOnly, "flowchart")).toBe(true);
    expect(isEmptyView(textOnly, "text")).toBe(false);
    const withConcept = doc([...textOnly.blocks, { id: "c1", type: "concept", content: "X" }]);
    expect(isEmptyView(withConcept, "mindmap")).toBe(false);
    expect(isEmptyView(withConcept, "mindmap")).toBe(blocksForView(withConcept, "mindmap").length === 0);
  });

  it("names the owners of the hidden blocks", () => {
    const mixed = doc([
      { id: "p1", type: "paragraph", content: "a" },
      { id: "t1", type: "table", content: { columns: ["A"], rows: [["1"]] } },
      { id: "s1", type: "process", content: "step" },
    ]);
    expect(hiddenBlockOwners(mixed, "mindmap")).toEqual(["text", "grid", "flowchart"]);
    expect(hiddenBlockOwners(textOnly, "grid")).toEqual(["text"]);
    expect(joinViewNames(["text", "grid", "flowchart"])).toBe("Text, Grid and Flowchart");
  });
});

describe("rendered empty state per view", () => {
  it.each([
    ["Grid", GridView, "No tables yet.", "Add manually (table)"],
    ["Mind Map", MindMapView, "No Mind Map content yet.", "Add manually (concept)"],
    ["Flowchart", FlowchartView, "No process found yet.", "Add manually (process)"],
  ] as const)("%s states the hidden count and the view that shows the blocks", (_name, view, headline, add) => {
    const out = render(view);
    expect(out).toContain(headline);
    expect(out).toContain(`${hiddenBlockCount(textOnly, "grid")} other blocks are not shown here.`);
    expect(out).toContain("shown in the Text view");
    expect(out).toContain("Extract");
    expect(out).toContain("Improve with AI");
    expect(out).toContain(add);
  });

  it("names every view that shows hidden blocks, with the right count", () => {
    seed(
      doc([
        { id: "p1", type: "paragraph", content: "a" },
        { id: "t1", type: "table", content: { columns: ["A"], rows: [["1"]] } },
        { id: "s1", type: "process", content: "step" },
      ]),
    );
    const out = render(MindMapView);
    expect(out).toContain("3 other blocks are not shown here.");
    expect(out).toContain("Text, Grid and Flowchart views");
  });

  it("uses singular wording for one hidden block", () => {
    seed(doc([{ id: "p1", type: "paragraph", content: "a" }]));
    expect(render(FlowchartView)).toContain("1 other block is not shown here.");
  });

  it("keeps the existing 'no blocks' state when the document has no block", () => {
    seed(doc([]));
    expect(render(GridView)).toContain("This document is empty.");
    expect(render(MindMapView)).toContain("This document has none.");
    expect(render(MindMapView)).not.toContain("not shown here");
    expect(render(FlowchartView)).not.toContain("not shown here");
  });

  it("does not show the empty state when the view owns a block", () => {
    seed(doc([...textOnly.blocks, { id: "c1", type: "concept", content: "Idea" }]));
    const out = render(MindMapView);
    expect(out).not.toContain("not shown here");
    expect(out).toContain("Idea");
  });

  it("disables Extract and Improve with AI without a handler, and keeps accessible names", () => {
    const markup = renderToStaticMarkup(createElement(EmptyViewState, { view: "grid", document: textOnly, onAddManually: () => undefined }));
    expect(markup).toContain('role="region"');
    expect(markup).toContain('aria-label="Grid is empty"');
    expect(markup).toMatch(/<button[^>]*disabled=""[^>]*>Extract<\/button>/);
    expect(markup).toMatch(/<button[^>]*disabled=""[^>]*>Improve with AI<\/button>/);
    expect(markup).not.toMatch(/<button[^>]*disabled=""[^>]*>Add manually/);
    const wired = renderToStaticMarkup(
      createElement(EmptyViewState, {
        view: "grid",
        document: textOnly,
        onAddManually: () => undefined,
        onExtract: () => undefined,
        onImproveWithAI: () => undefined,
      }),
    );
    expect(wired).not.toContain('disabled=""');
  });
});

describe("Add manually", () => {
  it.each([
    ["grid", "table"],
    ["mindmap", "concept"],
    ["flowchart", "process"],
  ] as const)("%s creates exactly one %s block and leaves the rest alone", async (view, type) => {
    const before = useDocumentStore.getState().document.blocks;
    await addManually(view);
    const after = useDocumentStore.getState().document.blocks;
    expect(after).toHaveLength(before.length + 1);
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after[after.length - 1].type).toBe(type);
    expect(isEmptyView(useDocumentStore.getState().document, view)).toBe(false);
    expect(saveDocument).toHaveBeenCalledTimes(1);
  });
});

describe("display only", () => {
  it("opening and leaving an empty view makes no store write and no save request", () => {
    const before = useDocumentStore.getState();
    let writes = 0;
    const unsubscribe = useDocumentStore.subscribe(() => {
      writes += 1;
    });
    for (const view of [GridView, MindMapView, FlowchartView, TextView, GridView]) render(view);
    unsubscribe();
    expect(writes).toBe(0);
    expect(useDocumentStore.getState().document).toBe(before.document);
    expect(useDocumentStore.getState().document.blocks).toEqual(textOnly.blocks);
    expect(saveDocument).not.toHaveBeenCalled();
  });
});
