/**
 * Feature: multi-view-ai-sync-formatting, Property source-preservation
 *
 * T3.9 / NR14.1. Random sequences of additive applies into non-Text views, undo, node edits and
 * deletes in view blocks, and stale refusals never change the source blocks (heading, paragraph,
 * list) or the title. Only a Text target with the user's approval may change them; that path is
 * covered by proposalProtection.property.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import type { ChangeSet } from "@shared/assistant";
import { isSourceBlock } from "@shared/assistant";
import { captureFreshness } from "@shared/document/freshness";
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

import { useDocumentStore } from "../store/documentStore";

const original: OmniDocument = {
  id: "doc-1",
  title: "Tea",
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks: [
    { id: "h1", type: "heading", content: "Tea", level: 1 },
    { id: "p1", type: "paragraph", content: "Tea is a **drink**." },
    { id: "l1", type: "list", content: ["green", "black"], ordered: false },
    { id: "p2", type: "paragraph", content: "It is made from leaves." },
    { id: "c1", type: "concept", content: "Idea" },
    { id: "c2", type: "concept", content: "Leaves" },
    { id: "s1", type: "process", content: "Brew" },
  ],
  relationships: [{ id: "r0", sourceBlockId: "c1", targetBlockId: "c2", type: "parent-child" }],
  views: {},
};

type Step =
  | { kind: "apply"; types: ("concept" | "process" | "decision")[]; at: number; link: boolean }
  | { kind: "undo" }
  | { kind: "edit"; pick: number; text: string }
  | { kind: "delete"; pick: number }
  | { kind: "stale"; text: string };

const arbStep: fc.Arbitrary<Step> = fc.oneof(
  fc.record({
    kind: fc.constant("apply" as const),
    types: fc.array(fc.constantFrom("concept" as const, "process" as const, "decision" as const), { minLength: 1, maxLength: 3 }),
    at: fc.nat(12),
    link: fc.boolean(),
  }),
  fc.constant<Step>({ kind: "undo" }),
  fc.record({ kind: fc.constant("edit" as const), pick: fc.nat(20), text: fc.string({ minLength: 1, maxLength: 10 }) }),
  fc.record({ kind: fc.constant("delete" as const), pick: fc.nat(20) }),
  fc.record({ kind: fc.constant("stale" as const), text: fc.string({ minLength: 1, maxLength: 10 }) }),
);

const store = () => useDocumentStore.getState();
const viewBlocks = () => store().document.blocks.filter((b) => !isSourceBlock(b));

let counter = 0;
const stats = { applied: 0, undone: 0, staleRefused: 0 };

async function perform(step: Step): Promise<void> {
  switch (step.kind) {
    case "apply": {
      const ids = step.types.map(() => `n-${counter++}`);
      const operations: ChangeSet["operations"] = ids.map((id, i) => ({
        op: "addBlock",
        block: { id, type: step.types[i], content: `Node ${id}` },
        index: step.at,
      }));
      if (step.link && ids.length > 1) {
        operations.push({
          op: "addRelationship",
          relationship: { id: `nr-${counter++}`, sourceBlockId: ids[0], targetBlockId: ids[1], type: "related" },
        });
      }
      const result = await store().applyAssistantChangeSet(original.id, { operations }); // no approval
      if (result.ok) stats.applied++;
      return;
    }
    case "undo": {
      const result = await store().undoAssistantChange();
      if (result.ok) stats.undone++;
      return;
    }
    case "edit": {
      const blocks = viewBlocks().filter((b) => typeof b.content === "string");
      if (blocks.length === 0) return;
      await store().updateContentBlock(blocks[step.pick % blocks.length].id, { content: step.text });
      return;
    }
    case "delete": {
      const blocks = viewBlocks();
      if (blocks.length === 0) return;
      await store().deleteContentBlock(blocks[step.pick % blocks.length].id);
      return;
    }
    case "stale": {
      // A Proposal that updates a view block, then the user edits that block before applying.
      const target = viewBlocks().find((b) => b.id === "c1" && typeof b.content === "string");
      if (!target) return;
      const changeSet: ChangeSet = {
        operations: [{ op: "updateBlock", id: "c1", expected: { type: target.type, content: target.content }, changes: { content: "Proposed" } }],
      };
      const freshness = captureFreshness(store().document, changeSet, []);
      const text = step.text === target.content ? `${step.text}!` : step.text;
      await store().updateContentBlock("c1", { content: text });
      const before = store().document;
      const result = await store().applyAssistantChangeSet(original.id, changeSet, { freshness });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.kind).toBe("stale-proposal");
      expect(store().document).toBe(before);
      stats.staleRefused++;
      return;
    }
  }
}

beforeEach(() => {
  counter = 0;
  useDocumentStore.setState({ document: structuredClone(original), documents: [], isLoading: false, isSaving: false, error: null, undoLog: [] });
});

describe("Property source-preservation (NR14.1)", () => {
  it("apply, undo, node edits, deletes and stale refusals never change source blocks or the title", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(arbStep, { minLength: 1, maxLength: 16 }), async (steps) => {
        useDocumentStore.setState({ document: structuredClone(original), undoLog: [] });
        for (const step of steps) {
          await perform(step);
          const doc = store().document;
          expect(doc.title).toBe(original.title);
          expect(doc.blocks.filter(isSourceBlock)).toEqual(original.blocks.filter(isSourceBlock));
        }
      }),
      { numRuns: 150 },
    );
    expect(stats.applied).toBeGreaterThan(10);
    expect(stats.undone).toBeGreaterThan(5);
    expect(stats.staleRefused).toBeGreaterThan(5);
  });
});
