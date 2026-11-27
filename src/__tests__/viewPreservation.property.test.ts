/**
 * Phase 4, T4.9: node operations in the Mind Map, Flowchart and Grid never touch original text.
 *
 * Random sequences of the operations a user can do in those views (add a node, edit it, delete it,
 * connect two nodes, change a table) are run against the document store, choosing only blocks the
 * view shows, as the views do. Afterwards the original text and the title are exactly as they were,
 * every derived block still has its provenance, and every link the tools made joins blocks of one view.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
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

import {
  blocksForView,
  canConnect,
  isSourceBlock,
  relationshipOwner,
  type OwnerView,
  type Relationship,
} from "../core/document";
import { createTable, insertRow, setCell, deleteRow, isCanonicalTable } from "../core/document/tableUtils";
import { reattachPlan } from "../core/views";
import { useDocumentStore } from "../store/documentStore";

const ref = (blockId: string) => ({ kind: "block" as const, blockId, text: "x", aligned: "x" });

const original: OmniDocument = {
  id: "doc-1",
  title: "Security",
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks: [
    { id: "h1", type: "heading", content: "Account security", level: 1 },
    { id: "p1", type: "paragraph", content: "Use a **strong** password." },
    { id: "l1", type: "list", content: ["Reset password", "Enable two-factor"], ordered: false },
    { id: "p2", type: "paragraph", content: "Never share codes." },
    { id: "c1", type: "concept", content: "Passwords", origin: { method: "ai", refs: [ref("p1")] } },
    { id: "c2", type: "concept", content: "Two-factor", origin: { method: "ai", refs: [ref("l1")] } },
    { id: "c3", type: "concept", content: "Codes" },
    { id: "s1", type: "process", content: "Reset", origin: { method: "ai", refs: [ref("l1")] } },
    { id: "s2", type: "decision", content: "Worked?" },
    { id: "t1", type: "table", content: { ...createTable(2, 2), rowKeys: ["r1", "r2"] } },
  ],
  relationships: [
    { id: "r1", sourceBlockId: "c1", targetBlockId: "c2", type: "parent-child" },
    { id: "r2", sourceBlockId: "c2", targetBlockId: "c3", type: "parent-child" },
    { id: "r3", sourceBlockId: "s1", targetBlockId: "s2", type: "next" },
    { id: "r4", sourceBlockId: "p1", targetBlockId: "c1", type: "related" }, // joins two views
  ],
  views: {},
};

type Action =
  | { kind: "add"; view: "mindmap" | "flowchart" | "grid"; decision: boolean }
  | { kind: "edit"; view: "mindmap" | "flowchart" | "grid"; pick: number; text: string }
  | { kind: "delete"; view: "mindmap" | "flowchart" | "grid"; pick: number }
  | { kind: "connect"; view: "mindmap" | "flowchart"; a: number; b: number; type: Relationship["type"]; anyBlock: boolean };

const arbView = fc.constantFrom("mindmap" as const, "flowchart" as const, "grid" as const);
const arbAction: fc.Arbitrary<Action> = fc.oneof(
  fc.record({ kind: fc.constant("add" as const), view: arbView, decision: fc.boolean() }),
  fc.record({ kind: fc.constant("edit" as const), view: arbView, pick: fc.nat(20), text: fc.string({ maxLength: 12 }) }),
  fc.record({ kind: fc.constant("delete" as const), view: arbView, pick: fc.nat(20) }),
  fc.record({
    kind: fc.constant("connect" as const),
    view: fc.constantFrom("mindmap" as const, "flowchart" as const),
    a: fc.nat(30),
    b: fc.nat(30),
    type: fc.constantFrom("parent-child" as const, "related" as const, "next" as const, "branch" as const),
    anyBlock: fc.boolean(),
  }),
);

const store = () => useDocumentStore.getState();

async function perform(action: Action): Promise<void> {
  const doc = store().document;
  const view: OwnerView = action.view;
  const shown = blocksForView(doc, view);

  switch (action.kind) {
    case "add": {
      if (action.view === "grid") {
        await store().insertContentBlock(doc.blocks.length, { type: "table", content: createTable(2, 1) });
      } else if (action.view === "mindmap") {
        await store().addContentBlock("concept", "New concept");
      } else {
        await store().addContentBlock(action.decision ? "decision" : "process", action.decision ? "Decision?" : "New process");
      }
      return;
    }
    case "edit": {
      if (shown.length === 0) return;
      const block = shown[action.pick % shown.length];
      if (typeof block.content === "string") {
        if (action.text.trim()) await store().updateContentBlock(block.id, { content: action.text });
      } else if (block.type === "table" && isCanonicalTable(block.content)) {
        const t = block.content;
        const next = t.rows.length > 0 ? setCell(t, 0, 0, action.text) : insertRow(t, 0);
        await store().updateContentBlock(block.id, { content: action.pick % 3 === 0 && next.rows.length > 1 ? deleteRow(next, 0) : next });
      }
      return;
    }
    case "delete": {
      if (shown.length === 0) return;
      const block = shown[action.pick % shown.length];
      // The Mind Map re-attaches children to the parent first, exactly as the view does.
      if (action.view === "mindmap") {
        for (const { parentId, childId } of reattachPlan(store().document, block.id)) {
          await store().addRelationship(parentId, childId, "parent-child");
        }
      }
      await store().deleteContentBlock(block.id);
      return;
    }
    case "connect": {
      // The connect tool lets the user click any node it draws; ownership and type are checked.
      const pool = action.anyBlock ? doc.blocks : shown;
      if (pool.length < 2) return;
      const a = pool[action.a % pool.length];
      const b = pool[action.b % pool.length];
      const allowed = canConnect(a, b, action.type, action.view);
      if (!allowed.ok) return; // refused: the view reports it and adds nothing
      await store().addRelationship(a.id, b.id, action.type);
      return;
    }
  }
}

beforeEach(() => {
  useDocumentStore.setState({ document: structuredClone(original), documents: [], isLoading: false, isSaving: false, error: null, undoLog: [] });
});

describe("T4.9 node operations never touch original text", () => {
  it("random node operations in every view leave original text, the title and provenance alone", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(arbAction, { minLength: 1, maxLength: 14 }), async (actions) => {
        useDocumentStore.setState({ document: structuredClone(original), undoLog: [] });
        for (const action of actions) await perform(action);

        const after = store().document;
        // Original text is identical, in the same order.
        expect(after.blocks.filter(isSourceBlock)).toEqual(original.blocks.filter(isSourceBlock));
        expect(after.title).toBe(original.title);
        // Derived blocks that are still there keep their provenance.
        for (const b of after.blocks) {
          const was = original.blocks.find((o) => o.id === b.id);
          if (was?.origin) expect(b.origin).toEqual(was.origin);
          if (!was) expect(b.origin).toBeUndefined(); // nodes the user adds are authored
        }
        // Every link the node tools created joins two blocks that one view owns.
        const originalLinks = new Set(original.relationships.map((r) => r.id));
        for (const r of after.relationships) {
          if (originalLinks.has(r.id)) continue;
          expect(relationshipOwner(after, r)).not.toBeNull();
          expect(relationshipOwner(after, r)).not.toBe("text");
        }
        // The legacy link between original text and a concept survives unless its concept was deleted.
        const legacy = after.relationships.find((r) => r.id === "r4");
        if (after.blocks.some((b) => b.id === "c1")) expect(legacy).toEqual(original.relationships[3]);
      }),
      { numRuns: 150 },
    );
  });

  it("deleting a Mind Map node keeps its children connected to the map", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 40 }), async (pick) => {
        useDocumentStore.setState({ document: structuredClone(original), undoLog: [] });
        // c1 -> c2 -> c3: delete the middle node
        await perform({ kind: "delete", view: "mindmap", pick: 1 + pick * 0 });
        const doc = store().document;
        const deleted = !doc.blocks.some((b) => b.id === "c2");
        expect(deleted).toBe(true);
        expect(doc.relationships.some((r) => r.sourceBlockId === "c1" && r.targetBlockId === "c3" && r.type === "parent-child")).toBe(true);
        expect(doc.blocks.filter(isSourceBlock)).toEqual(original.blocks.filter(isSourceBlock));
      }),
      { numRuns: 5 },
    );
  });
});
