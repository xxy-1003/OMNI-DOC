/**
 * Phase 4: each view shows only the blocks it owns, keeps the rest safe, and says so.
 * Headless render tests (node env, renderToStaticMarkup).
 */
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { OmniDocument } from "@shared/document";

vi.mock("../services/api", () => ({
  saveDocument: async (doc: OmniDocument) => doc,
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

import { TextView } from "../components/text/TextView";
import { GridView } from "../components/grid/GridView";
import { MindMapView } from "../components/mindmap/MindMapView";
import { FlowchartView } from "../components/flowchart/FlowchartView";
import { useDocumentStore } from "../store/documentStore";
import { useSelectionStore } from "../store/selectionStore";

// Use the live snapshot as the server snapshot so renders reflect preset store state.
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

const doc = (blocks: OmniDocument["blocks"], relationships: OmniDocument["relationships"] = []): OmniDocument => ({
  id: "doc-1",
  title: "Security",
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks,
  relationships,
  views: {},
});

const mixed = doc(
  [
    { id: "h1", type: "heading", content: "Account security", level: 1 },
    { id: "p1", type: "paragraph", content: "Always use a unique password." },
    { id: "l1", type: "list", content: ["Reset password", "Enable two-factor"] },
    { id: "t1", type: "table", content: { columns: ["Step", "Owner"], rows: [["Reset", "User"]] } },
    { id: "c1", type: "concept", content: "Passwords" },
    { id: "c2", type: "concept", content: "Two-factor" },
    {
      id: "c3",
      type: "concept",
      content: "Unique passwords",
      origin: { method: "ai", refs: [{ kind: "block", blockId: "p1", text: "x", aligned: "x" }] },
    },
    { id: "s1", type: "process", content: "Reset the password" },
    { id: "s2", type: "decision", content: "Did it work?" },
  ],
  [
    { id: "r1", sourceBlockId: "c1", targetBlockId: "c2", type: "parent-child" },
    { id: "r2", sourceBlockId: "c1", targetBlockId: "c3", type: "next" }, // off-type for the Mind Map: kept, dimmed
    { id: "r3", sourceBlockId: "s1", targetBlockId: "s2", type: "next" },
    { id: "r4", sourceBlockId: "p1", targetBlockId: "c1", type: "related" }, // joins two views
  ],
);

const seed = (d: OmniDocument) => {
  useDocumentStore.setState({ document: d, documents: [d], isLoading: false, isSaving: false, error: null, undoLog: [] });
  useSelectionStore.getState().clearSelection();
};
const html = (view: React.FunctionComponent) => renderToStaticMarkup(createElement(view));
const plain = (markup: string) => markup.replace(/<[^>]*>/g, "\u0000");
const blockIds = (markup: string) => [...markup.matchAll(/data-block-id="([^"]+)"/g)].map((m) => m[1]);

beforeEach(() => seed(mixed));

describe("Text view", () => {
  it("shows original text and the table preview, and not the other views' blocks", () => {
    const out = html(TextView);
    expect(blockIds(out)).toEqual(["h1", "p1", "l1", "t1"]);
    expect(out).toContain("text-table-preview");
    expect(plain(out)).not.toContain("Passwords");
    expect(plain(out)).not.toContain("Reset the password");
    expect(plain(out)).not.toContain("Did it work?");
  });

  it("does not offer Concept, Process or Decision as a block type", () => {
    const out = html(TextView);
    expect(out).toContain(">Paragraph<");
    expect(out).toContain(">Heading 1<");
    expect(out).not.toContain(">Concept<");
    expect(out).not.toContain(">Process<");
    expect(out).not.toContain(">Decision<");
  });

  it("shows where an original block is used in other views", () => {
    const out = plain(html(TextView));
    expect(out).toContain("Used in Mind Map (1)");
    // only p1 has a derived block
    expect(out.match(/Used in/g)).toHaveLength(1);
  });

  it("leaves the stored document untouched", () => {
    const before = useDocumentStore.getState().document;
    html(TextView);
    expect(useDocumentStore.getState().document).toBe(before);
    expect(before.blocks).toHaveLength(9);
  });

  it("when the document has no text, says what is kept and where", () => {
    seed(doc([{ id: "c1", type: "concept", content: "Idea" }, { id: "s1", type: "process", content: "Step" }]));
    const out = plain(html(TextView));
    expect(out).toContain("This document has no text yet.");
    expect(out).toContain("2 blocks that belong to the Grid, Mind Map or Flowchart view are kept and shown there.");
  });
});

describe("Mind Map view", () => {
  it("shows concept nodes only", () => {
    const out = plain(html(MindMapView));
    for (const label of ["Passwords", "Two-factor", "Unique passwords"]) expect(out).toContain(label);
    for (const other of ["Always use a unique password", "Account security", "Reset the password", "Did it work?"]) {
      expect(out).not.toContain(other);
    }
    expect((html(MindMapView).match(/graph-node /g) ?? []).length).toBe(3);
  });

  it("draws links between concepts, keeps off-type ones dimmed, and hides links to other views", () => {
    const out = html(MindMapView);
    expect((out.match(/class="graph-edge/g) ?? []).length).toBe(2); // r1 and r2, not r4
    expect((out.match(/graph-edge--dim/g) ?? []).length).toBe(1); // r2 (type "next")
    expect(plain(out)).toContain("1 link to other views hidden here.");
    expect(plain(out)).toContain("6 other blocks (text, tables, steps) kept in their own views.");
  });

  it("offers only the Mind Map's relationship types", () => {
    const out = html(MindMapView);
    expect(out).toContain('value="parent-child"');
    expect(out).toContain('value="related"');
    expect(out).not.toContain('value="next"');
    expect(out).not.toContain('value="branch"');
  });

  it("with no concepts, explains why it is empty and that nothing was lost", () => {
    seed(doc([{ id: "p1", type: "paragraph", content: "Only text here." }]));
    const out = plain(html(MindMapView));
    expect(out).toContain("No Mind Map content yet.");
    expect(out).toContain("1 other block is not shown here.");
    expect(out).toContain("shown in the Text view");
    expect(out).toContain("Add manually (concept)");
    expect(out).not.toContain("Only text here.");
  });
});

describe("Flowchart view", () => {
  it("shows steps and decisions only, with their link", () => {
    const out = html(FlowchartView);
    const text = plain(out);
    expect(text).toContain("Reset the password");
    expect(text).toContain("Did it work?");
    for (const other of ["Passwords", "Always use a unique password", "Account security"]) expect(text).not.toContain(other);
    expect((out.match(/graph-node /g) ?? []).length).toBe(2);
    expect((out.match(/class="graph-edge/g) ?? []).length).toBe(1);
  });

  it("offers only the Flowchart's relationship types", () => {
    const out = html(FlowchartView);
    expect(out).toContain('value="next"');
    expect(out).toContain('value="branch"');
    expect(out).not.toContain('value="parent-child"');
    expect(out).not.toContain('value="related"');
  });

  it("with no process, says none was found, and that none is invented", () => {
    seed(doc([{ id: "p1", type: "paragraph", content: "A description, not a procedure." }]));
    const out = plain(html(FlowchartView));
    expect(out).toContain("No process found yet.");
    expect(out).toContain("none will be invented");
    expect(out).toContain("Add manually (process)");
    expect(out).not.toContain("A description, not a procedure.");
  });
});

describe("Grid view", () => {
  it("shows tables only", () => {
    const out = html(GridView);
    expect(blockIds(out)).toEqual(["t1"]);
    expect(plain(out)).toContain("1 table(s)");
    expect(plain(out)).toContain("8 other blocks (text, ideas, steps) kept in their own views.");
    expect(plain(out)).not.toContain("Always use a unique password");
  });

  it("only offers to add a table", () => {
    const raw = html(GridView);
    expect(raw).toContain('aria-label="Add sheet"'); // adds a table block, nothing else
    const out = plain(raw);
    expect(out).not.toContain("+ Paragraph");
    expect(out).not.toContain("+ Heading");
  });

  it("with no tables, explains the empty state", () => {
    seed(doc([{ id: "p1", type: "paragraph", content: "Just text." }]));
    const out = plain(html(GridView));
    expect(out).toContain("No tables yet.");
    expect(out).toContain("shown in the Text view");
    expect(out).not.toContain("Just text.");
  });

  it("an empty document says so", () => {
    seed(doc([]));
    expect(plain(html(GridView))).toContain("This document is empty.");
  });
});

describe("every block stays in the document whichever view is shown", () => {
  it("rendering all four views changes nothing", () => {
    const before = structuredClone(useDocumentStore.getState().document);
    for (const view of [TextView, GridView, MindMapView, FlowchartView]) html(view);
    expect(useDocumentStore.getState().document).toEqual(before);
  });
});
