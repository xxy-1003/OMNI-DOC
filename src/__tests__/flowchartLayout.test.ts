/**
 * T8.4: Flowchart uses the layered layout (design 10.4, NR10): diamonds for decisions, labelled and
 * editable branch edges, back edges for loops, computed start/end terminals, empty state, and node
 * positions saved only for dragged nodes.
 */
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect, beforeEach, beforeAll, afterAll, vi } from "vitest";
import type { OmniDocument } from "@shared/document";

vi.mock("../services/api", () => ({
  saveDocument: async (d: OmniDocument) => d,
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

import { OmniDocumentSchema } from "../core/document";
import { layoutLayers } from "../core/layout/layers";
import { useDocumentStore } from "../store/documentStore";
import { useSelectionStore } from "../store/selectionStore";
import { FlowchartView } from "../components/flowchart/FlowchartView";
import { useEdgeLabelEdit } from "../components/flowchart/useEdgeLabelEdit";
import { flushPendingEdits, hasPendingEdits } from "../components/shared/pendingEdits";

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

function makeDoc(views: Record<string, unknown> = {}, blocks?: unknown[], relationships?: unknown[]): OmniDocument {
  return OmniDocumentSchema.parse({
    id: "doc-1",
    title: "T",
    schemaVersion: 1,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    blocks: blocks ?? [
      { id: "a", type: "process", content: "Begin" },
      { id: "d", type: "decision", content: "Ok?" },
      { id: "b", type: "process", content: "Finish" },
      { id: "c", type: "process", content: "Retry" },
      { id: "p", type: "paragraph", content: "Prose" },
    ],
    relationships: relationships ?? [
      { id: "r1", sourceBlockId: "a", targetBlockId: "d", type: "next" },
      { id: "r2", sourceBlockId: "d", targetBlockId: "b", type: "branch", label: "Yes" },
      { id: "r3", sourceBlockId: "d", targetBlockId: "c", type: "branch", label: "No" },
      { id: "r4", sourceBlockId: "c", targetBlockId: "a", type: "next" }, // loop
    ],
    views,
  });
}

const setDoc = (doc: OmniDocument) => {
  useDocumentStore.setState({ document: doc, documents: [doc], isLoading: false, error: null });
  useSelectionStore.getState().clearSelection();
};
const render = () => renderToStaticMarkup(createElement(FlowchartView));
const flowLayout = () => {
  const doc = useDocumentStore.getState().document;
  const nodes = doc.blocks.filter((b) => b.type === "process" || b.type === "decision");
  return layoutLayers(
    nodes.map((b) => ({ id: b.id, kind: b.type === "decision" ? ("decision" as const) : ("process" as const) })),
    doc.relationships.map((r) => ({
      id: r.id,
      source: r.sourceBlockId,
      target: r.targetBlockId,
      type: r.type as "next" | "branch",
      label: r.label,
    }))
  );
};
const nodeTransform = (html: string, text: string) => {
  const re = new RegExp(`<g class="graph-node [^>]*transform="translate\\(([-\\d.]+), ([-\\d.]+)\\)"[^>]*>(?:(?!</g></g>).)*?${text}`);
  const m = re.exec(html);
  if (!m) throw new Error(`node ${text} not found`);
  return { x: Number(m[1]), y: Number(m[2]) };
};

describe("Flowchart layered layout", () => {
  beforeEach(() => {
    setDoc(makeDoc());
    flushPendingEdits();
  });

  it("places nodes where the layered layout puts them (offset by the canvas padding)", () => {
    const html = render();
    const layout = flowLayout();
    for (const n of layout.nodes) {
      const text = useDocumentStore.getState().document.blocks.find((b) => b.id === n.id)!.content as string;
      const t = nodeTransform(html, text);
      // Same offset for every node: the canvas padding.
      expect(t.x - n.x).toBe(40);
      expect(t.y - n.y).toBe(50);
    }
    const a = nodeTransform(html, "Begin");
    const d = nodeTransform(html, "Ok\\?");
    const b = nodeTransform(html, "Finish");
    expect(d.y).toBeGreaterThan(a.y);
    expect(b.y).toBeGreaterThan(d.y);
    expect(a.x - layout.nodes.find((n) => n.id === "a")!.x).toBe(d.x - layout.nodes.find((n) => n.id === "d")!.x);
  });

  it("draws a diamond for a decision and a rectangle for a process", () => {
    const html = render();
    const decisionG = /<g class="graph-node [^"]*block-type-decision[^>]*>(.*?)<text/.exec(html)!;
    expect(decisionG[1]).toContain("<path");
    const processG = /<g class="graph-node [^"]*block-type-process[^>]*>(.*?)<text/.exec(html)!;
    expect(processG[1]).toContain("<rect");
  });

  it("shows labelled branch edges", () => {
    const html = render();
    expect(html).toMatch(/data-edge-type="branch"/);
    expect(html).toContain(">Yes</text>");
    expect(html).toContain(">No</text>");
  });

  it("draws the loop as a dashed back edge", () => {
    const layout = flowLayout();
    expect(layout.edges.find((e) => e.id === "r4")!.back).toBe(true);
    const html = render();
    const backs = html.match(/graph-edge--back/g) ?? [];
    expect(backs).toHaveLength(1);
    expect(html).toContain('stroke-dasharray="6 4"');
  });

  it("computes start and end terminals from the layout and stores nothing for them", () => {
    setDoc(
      makeDoc(
        {},
        [
          { id: "a", type: "process", content: "One" },
          { id: "b", type: "process", content: "Two" },
        ],
        [{ id: "r1", sourceBlockId: "a", targetBlockId: "b", type: "next" }]
      )
    );
    const layout = flowLayout();
    expect(layout.startIds).toEqual(["a"]);
    expect(layout.endIds).toEqual(["b"]);
    const html = render();
    expect(html).toContain('data-terminal="start"');
    expect(html).toContain('data-terminal="end"');
    const doc = useDocumentStore.getState().document;
    expect(doc.blocks.map((b) => b.id)).toEqual(["a", "b"]);
    expect(JSON.stringify(doc)).not.toMatch(/isStart|isEnd|terminal/);
  });

  it("shows an end terminal only under nodes with no outgoing edge", () => {
    const layout = flowLayout();
    expect(layout.endIds).toEqual(["b"]);
    expect((render().match(/data-terminal="end"/g) ?? []).length).toBe(1);
  });
});

describe("edge label edit", () => {
  beforeEach(() => {
    setDoc(makeDoc());
    flushPendingEdits();
  });

  it("holds the draft in the registry, then commits to the relationship through the store", () => {
    let api!: ReturnType<typeof useEdgeLabelEdit>;
    const Probe = () => {
      api = useEdgeLabelEdit("doc-1", () => undefined);
      return null;
    };
    renderToStaticMarkup(createElement(Probe));
    api.startEdit("r2", "Yes");
    api.setEditDraft("Approved");
    expect(hasPendingEdits()).toBe(true);
    const label = () => useDocumentStore.getState().document.relationships.find((r) => r.id === "r2")!.label;
    expect(label()).toBe("Yes");

    const { failures } = flushPendingEdits();
    expect(failures).toEqual([]);
    expect(hasPendingEdits()).toBe(false);
    expect(label()).toBe("Approved");
    expect(render()).toContain(">Approved</text>");
  });

  it("an empty draft clears the label, and a failed commit keeps the draft", () => {
    let api!: ReturnType<typeof useEdgeLabelEdit>;
    const Probe = () => {
      api = useEdgeLabelEdit("doc-1", () => undefined);
      return null;
    };
    renderToStaticMarkup(createElement(Probe));
    api.startEdit("r3", "No");
    api.setEditDraft("  ");
    flushPendingEdits();
    expect(useDocumentStore.getState().document.relationships.find((r) => r.id === "r3")!.label).toBeUndefined();

    api.startEdit("r2", "Yes");
    api.setEditDraft("Changed");
    useDocumentStore.setState({ isLoading: true });
    const { failures } = flushPendingEdits();
    expect(failures).toHaveLength(1);
    expect(hasPendingEdits()).toBe(true);
    useDocumentStore.setState({ isLoading: false });
    expect(flushPendingEdits().failures).toEqual([]);
    expect(useDocumentStore.getState().document.relationships.find((r) => r.id === "r2")!.label).toBe("Changed");
  });
});

describe("empty state", () => {
  it("shows No process found with extract and manual add", () => {
    setDoc(makeDoc({}, [{ id: "p", type: "paragraph", content: "Prose" }], []));
    const html = render();
    expect(html).toContain("No process found yet.");
    expect(html).toContain("Extract");
    expect(html).toContain("Add manually (process)");
  });

  it("shows the same state for an empty document", () => {
    setDoc(makeDoc({}, [], []));
    const html = render();
    expect(html).toContain("No process found yet.");
    expect(html).toContain("Add manually (process)");
  });
});

describe("positions are saved only for dragged nodes", () => {
  it("rendering saves nothing", () => {
    setDoc(makeDoc());
    const before = useDocumentStore.getState().document;
    render();
    expect(useDocumentStore.getState().document).toBe(before);
    expect(before.views.flowchart?.nodePositions).toBeUndefined();
  });

  it("a dragged node uses its saved position and the others stay on the layout", async () => {
    setDoc(makeDoc());
    const plain = render();
    const baseB = nodeTransform(plain, "Finish");
    const baseA = nodeTransform(plain, "Begin");

    await useDocumentStore.getState().setNodePosition("flowchart", "a", { x: 500, y: 400 });
    const positions = useDocumentStore.getState().document.views.flowchart?.nodePositions;
    expect(Object.keys(positions ?? {})).toEqual(["a"]);

    const html = render();
    expect(nodeTransform(html, "Begin")).toEqual({ x: 500, y: 400 });
    expect(nodeTransform(html, "Finish")).toEqual(baseB);
    expect(baseA).not.toEqual({ x: 500, y: 400 });
  });
});
