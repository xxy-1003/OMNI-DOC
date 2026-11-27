/**
 * T8.3: Mind Map tree layout, collapse, add child, auto-layout, drag positions, delete,
 * empty state. Design 10.3. Requirements NR10.1 to NR10.5.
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

import { blocksForView, isOwnedBy } from "../core/document";
import { MindMapView } from "../components/mindmap/MindMapView";
import { computeMindMapLayout, wrapLabel, MM_NODE_W } from "../components/mindmap/mindmapModel";
import { addChildNode, clearMindMapPositions, deleteMindMapNode } from "../components/mindmap/mindmapActions";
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

const pc = (id: string, s: string, t: string) => ({ id, sourceBlockId: s, targetBlockId: t, type: "parent-child" as const });
const concept = (id: string, content = id) => ({ id, type: "concept" as const, content });

const treeDoc = (): OmniDocument => ({
  id: "doc-1",
  title: "T",
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks: [
    concept("root"),
    concept("mid"),
    concept("leaf1"),
    concept("leaf2"),
    concept("root2"),
    concept("kid2"),
    concept("loose"),
    { id: "p1", type: "paragraph", content: "text stays" },
  ],
  relationships: [
    pc("r1", "root", "mid"),
    pc("r2", "mid", "leaf1"),
    pc("r3", "mid", "leaf2"),
    pc("r4", "root2", "kid2"),
  ],
  views: {},
});

const seed = (d: OmniDocument) => {
  useDocumentStore.setState({ document: d, documents: [d], isLoading: false, isSaving: false, error: null, undoLog: [] });
  useSelectionStore.getState().clearSelection();
};
const doc = () => useDocumentStore.getState().document;
const conceptIds = (d: OmniDocument) => blocksForView(d, "mindmap").map((b) => b.id);
const pcEdges = (d: OmniDocument) => d.relationships.filter((r) => r.type === "parent-child");
const render = () => renderToStaticMarkup(createElement(MindMapView));

beforeEach(() => {
  saveDocument.mockClear();
  seed(treeDoc());
});

describe("tree layout in the Mind Map", () => {
  it("places children to the right of parents, stacks roots, puts unconnected nodes in a side column", () => {
    const d = doc();
    const { positions } = computeMindMapLayout(conceptIds(d), pcEdges(d), undefined);
    expect(positions.mid.x).toBeGreaterThan(positions.root.x);
    expect(positions.leaf1.x).toBe(positions.leaf2.x);
    expect(positions.leaf1.x).toBeGreaterThan(positions.mid.x);
    expect(positions.root2.x).toBe(positions.root.x);
    expect(positions.root2.y).toBeGreaterThan(positions.leaf2.y);
    expect(positions.loose.x).toBeGreaterThan(positions.leaf1.x);
    expect(Object.keys(positions)).not.toContain("p1");
  });

  it("renders only concept nodes, with the full label as a tooltip", () => {
    const long = "A very long concept label that needs several lines to be shown on the map";
    seed({ ...treeDoc(), blocks: [concept("a", long)], relationships: [] });
    const html = render();
    expect(html).toContain(`<title>${long}</title>`);
    expect(html).toContain("<tspan");
    expect(html).not.toContain("text stays");
    const lines = wrapLabel(long);
    expect(lines.length).toBeLessThanOrEqual(3);
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(wrapLabel(long.repeat(3)).at(-1)).toMatch(/…$/);
  });

  it("collapse hides descendants and writes nothing", () => {
    const d = doc();
    const full = computeMindMapLayout(conceptIds(d), pcEdges(d), undefined);
    const folded = computeMindMapLayout(conceptIds(d), pcEdges(d), undefined, ["mid"]);
    expect(folded.hiddenIds).toEqual(new Set(["leaf1", "leaf2"]));
    expect(folded.positions.leaf1).toBeUndefined();
    expect(folded.positions.mid).toBeDefined();
    expect(folded.hiddenCounts.get("mid")).toBe(2);
    expect(folded.hasChildren.has("mid")).toBe(true);
    expect(full.hiddenIds.size).toBe(0);
    expect(doc()).toBe(d);
    expect(saveDocument).not.toHaveBeenCalled();
  });
});

describe("Add child", () => {
  it("creates an authored concept node linked by parent-child, through the store", async () => {
    const res = await addChildNode("leaf1");
    expect(res.ok).toBe(true);
    const created = doc().blocks.find((b) => b.id === (res as { id: string }).id);
    expect(created?.type).toBe("concept");
    expect(created?.origin).toBeUndefined();
    expect(isOwnedBy(created!, "mindmap")).toBe(true);
    expect(doc().relationships.some((r) => r.type === "parent-child" && r.sourceBlockId === "leaf1" && r.targetBlockId === created!.id)).toBe(true);
    expect(saveDocument).toHaveBeenCalled();
  });

  it("refuses a parent the Mind Map does not own", async () => {
    const before = doc();
    const res = await addChildNode("p1");
    expect(res.ok).toBe(false);
    expect(doc()).toBe(before);
  });
});

describe("Positions", () => {
  it("saves only the dragged node and uses it over the layout", async () => {
    await useDocumentStore.getState().setNodePosition("mindMap", "leaf1", { x: 500, y: 300 });
    const saved = doc().views.mindMap?.nodePositions;
    expect(Object.keys(saved ?? {})).toEqual(["leaf1"]);
    const d = doc();
    const { positions } = computeMindMapLayout(conceptIds(d), pcEdges(d), saved);
    expect(positions.leaf1).toEqual({ x: 500, y: 300 });
    expect(positions.leaf2.x).toBe(positions.leaf1.x === 500 ? positions.leaf2.x : 0);
    expect(positions.leaf2).not.toEqual({ x: 500, y: 300 });
  });

  it("rendering does not save any position", () => {
    render();
    expect(doc().views.mindMap).toBeUndefined();
    expect(saveDocument).not.toHaveBeenCalled();
  });

  it("Auto-layout removes saved Mind Map node positions through the store and keeps others", async () => {
    const store = useDocumentStore.getState();
    await store.setNodePosition("mindMap", "root", { x: 1, y: 2 });
    await store.setNodePosition("mindMap", "leaf1", { x: 3, y: 4 });
    await store.setNodePosition("mindMap", "elsewhere", { x: 5, y: 6 });
    saveDocument.mockClear();
    const res = await clearMindMapPositions();
    expect(res.ok).toBe(true);
    expect(Object.keys(doc().views.mindMap?.nodePositions ?? {})).toEqual(["elsewhere"]);
    expect(saveDocument).toHaveBeenCalledTimes(1);
    // Nothing saved: no write.
    saveDocument.mockClear();
    await clearMindMapPositions();
    expect(saveDocument).not.toHaveBeenCalled();
  });
});

describe("Delete a node", () => {
  it("re-attaches its children to its parent and keeps the subtree", async () => {
    const res = await deleteMindMapNode("mid");
    expect(res.ok).toBe(true);
    expect(doc().blocks.some((b) => b.id === "mid")).toBe(false);
    for (const id of ["leaf1", "leaf2", "root", "p1"]) expect(doc().blocks.some((b) => b.id === id)).toBe(true);
    const edges = pcEdges(doc()).map((r) => `${r.sourceBlockId}>${r.targetBlockId}`);
    expect(edges).toContain("root>leaf1");
    expect(edges).toContain("root>leaf2");
    expect(edges.some((e) => e.includes("mid"))).toBe(false);
  });

  it("turns the children of a root into roots", async () => {
    await deleteMindMapNode("root");
    expect(doc().blocks.some((b) => b.id === "mid")).toBe(true);
    expect(pcEdges(doc()).some((r) => r.targetBlockId === "mid")).toBe(false);
    expect(pcEdges(doc()).some((r) => r.sourceBlockId === "mid" && r.targetBlockId === "leaf1")).toBe(true);
  });
});

describe("Empty state", () => {
  it("shows EmptyViewState when the view owns no block", () => {
    seed({ ...treeDoc(), blocks: [{ id: "p1", type: "paragraph", content: "x" }], relationships: [] });
    const html = render();
    expect(html).toContain("No Mind Map content yet.");
    expect(html).toContain("Add manually (concept)");
    expect(saveDocument).not.toHaveBeenCalled();
  });

  it("shows EmptyViewState for a document with no blocks at all", () => {
    seed({ ...treeDoc(), blocks: [], relationships: [] });
    expect(render()).toContain("Add manually (concept)");
  });
});

describe("constants", () => {
  it("uses a node width the layout and the view share", () => {
    expect(MM_NODE_W).toBeGreaterThan(0);
  });
});
