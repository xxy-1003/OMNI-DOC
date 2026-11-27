/**
 * Feature: multi-view-ai-sync-formatting, Property node-ops-preservation
 *
 * T4.9 gap coverage (NR14.1). viewPreservation.property.test.ts runs mixed operations over one fixed
 * document. This file adds, per view, generated documents and step-by-step checks: after every node
 * add, insert, edit or delete, the source blocks (heading, paragraph, list), the title and every
 * block the operation did not name are unchanged. A Mind Map delete re-attaches children and never
 * touches sources.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import type { ContentBlock, OmniDocument } from "@shared/document";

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

import { blocksForView, isSourceBlock } from "../core/document";
import { createTable, setCell, isCanonicalTable } from "../core/document/tableUtils";
import { reattachPlan } from "../core/views";
import { useDocumentStore } from "../store/documentStore";

type View = "grid" | "mindmap" | "flowchart";
const store = () => useDocumentStore.getState();

const arbText = fc.string({ minLength: 1, maxLength: 10 }).filter((s) => s.trim().length > 0);

const arbSource = (i: number): fc.Arbitrary<ContentBlock> =>
  fc.oneof(
    arbText.map((t) => ({ id: `h${i}`, type: "heading" as const, content: t, level: 1 })),
    arbText.map((t) => ({ id: `p${i}`, type: "paragraph" as const, content: t })),
    fc.array(arbText, { minLength: 1, maxLength: 3 }).map((items) => ({ id: `l${i}`, type: "list" as const, content: items, ordered: false })),
  );

const nodeType = (view: View, flip: boolean): ContentBlock["type"] =>
  view === "grid" ? "table" : view === "mindmap" ? "concept" : flip ? "decision" : "process";

const arbDoc = (view: View): fc.Arbitrary<OmniDocument> =>
  fc
    .record({
      sources: fc.integer({ min: 1, max: 5 }).chain((n) => fc.tuple(...Array.from({ length: n }, (_, i) => arbSource(i)))),
      nodes: fc.array(fc.tuple(arbText, fc.boolean()), { minLength: 0, maxLength: 5 }),
      title: arbText,
    })
    .map(({ sources, nodes, title }) => {
      const nodeBlocks: ContentBlock[] = nodes.map(([t, flip], i) => {
        const type = nodeType(view, flip);
        return type === "table"
          ? { id: `n${i}`, type, content: { ...createTable(2, 2), rowKeys: ["a", "b"] } }
          : ({ id: `n${i}`, type, content: t } as ContentBlock);
      });
      const relationships: OmniDocument["relationships"] =
        view === "grid"
          ? []
          : nodeBlocks.slice(1).map((b, i) => ({
              id: `rel${i}`,
              sourceBlockId: nodeBlocks[i].id,
              targetBlockId: b.id,
              type: view === "mindmap" ? ("parent-child" as const) : ("next" as const),
            }));
      return {
        id: "doc-1",
        title,
        schemaVersion: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        blocks: [...sources, ...nodeBlocks],
        relationships,
        views: {},
      } as OmniDocument;
    });

type Op =
  | { kind: "add"; flip: boolean }
  | { kind: "insert"; at: number; flip: boolean }
  | { kind: "edit"; pick: number; text: string }
  | { kind: "delete"; pick: number };

const arbOp: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ kind: fc.constant("add" as const), flip: fc.boolean() }),
  fc.record({ kind: fc.constant("insert" as const), at: fc.nat(30), flip: fc.boolean() }),
  fc.record({ kind: fc.constant("edit" as const), pick: fc.nat(30), text: arbText }),
  fc.record({ kind: fc.constant("delete" as const), pick: fc.nat(30) }),
);

/** Runs one operation and returns the ids of the blocks it was allowed to touch. */
async function run(view: View, op: Op): Promise<Set<string>> {
  const doc = store().document;
  const shown = blocksForView(doc, view);
  const touched = new Set<string>();
  const newInput = (flip: boolean) =>
    view === "grid"
      ? { type: "table" as const, content: createTable(2, 1) }
      : { type: nodeType(view, flip) as "concept" | "process" | "decision", content: "New node" };

  if (op.kind === "add") {
    if (view === "grid") await store().insertContentBlock(doc.blocks.length, newInput(false));
    else await store().addContentBlock(nodeType(view, op.flip), "New node");
  } else if (op.kind === "insert") {
    await store().insertContentBlock(op.at % (doc.blocks.length + 1), newInput(op.flip));
  } else if (op.kind === "edit") {
    if (shown.length === 0) return touched;
    const block = shown[op.pick % shown.length];
    touched.add(block.id);
    if (typeof block.content === "string") await store().updateContentBlock(block.id, { content: op.text });
    else if (block.type === "table" && isCanonicalTable(block.content)) {
      await store().updateContentBlock(block.id, { content: setCell(block.content, 0, 0, op.text) });
    }
  } else {
    if (shown.length === 0) return touched;
    const block = shown[op.pick % shown.length];
    touched.add(block.id);
    if (view === "mindmap") {
      for (const { parentId, childId } of reattachPlan(store().document, block.id)) {
        await store().addRelationship(parentId, childId, "parent-child");
      }
    }
    await store().deleteContentBlock(block.id);
  }
  return touched;
}

beforeEach(() => {
  useDocumentStore.setState({ isLoading: false, isSaving: false, error: null, undoLog: [] });
});

describe("Feature: multi-view-ai-sync-formatting, Property node-ops-preservation", () => {
  for (const view of ["grid", "mindmap", "flowchart"] as const) {
    it(`${view}: node add, insert, edit and delete leave sources, title and unrelated nodes unchanged`, async () => {
      await fc.assert(
        fc.asyncProperty(arbDoc(view), fc.array(arbOp, { minLength: 1, maxLength: 10 }), async (original, ops) => {
          useDocumentStore.setState({ document: structuredClone(original), undoLog: [] });
          const sources = original.blocks.filter(isSourceBlock);
          for (const op of ops) {
            const before = store().document;
            const touched = await run(view, op);
            const after = store().document;

            expect(after.title).toBe(original.title);
            expect(after.blocks.filter(isSourceBlock)).toEqual(sources);
            // Every block that existed before and was not named by the operation is deep-equal.
            for (const b of before.blocks) {
              if (touched.has(b.id)) continue;
              expect(after.blocks.find((a) => a.id === b.id)).toEqual(b);
            }
            // Relationships that touch a source block are never added, changed or removed.
            const sourceIds = new Set(sources.map((s) => s.id));
            const link = (d: OmniDocument) => d.relationships.filter((r) => sourceIds.has(r.sourceBlockId) || sourceIds.has(r.targetBlockId));
            expect(link(after)).toEqual(link(before));
          }
        }),
        { numRuns: 100 },
      );
    });
  }

  it("mindmap: deleting a node re-attaches its children to its parent and keeps sources", async () => {
    await fc.assert(
      fc.asyncProperty(arbDoc("mindmap").filter((d) => d.blocks.filter((b) => b.type === "concept").length >= 3), fc.nat(20), async (original, pick) => {
        useDocumentStore.setState({ document: structuredClone(original), undoLog: [] });
        const concepts = original.blocks.filter((b) => b.type === "concept");
        const mid = concepts[1 + (pick % (concepts.length - 2))]; // has a parent and a child in the chain
        const plan = reattachPlan(original, mid.id);
        await run("mindmap", { kind: "delete", pick: blocksForView(original, "mindmap").findIndex((b) => b.id === mid.id) });
        const after = store().document;
        expect(after.blocks.some((b) => b.id === mid.id)).toBe(false);
        for (const { parentId, childId } of plan) {
          expect(after.relationships.some((r) => r.sourceBlockId === parentId && r.targetBlockId === childId && r.type === "parent-child")).toBe(true);
        }
        expect(after.blocks.filter(isSourceBlock)).toEqual(original.blocks.filter(isSourceBlock));
      }),
      { numRuns: 100 },
    );
  });
});
