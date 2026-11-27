/**
 * Phase 3, T3.9: preservation of original text.
 *
 * For random AI-style Change_Sets (any mix of adds, edits, deletes, moves, connection changes and
 * renames, valid or not):
 *   P1. Without the user's approval, a change set that is accepted never alters, removes, retypes,
 *       reorders or renames original text. A rejected one leaves the very same document object.
 *   P2. With approval, applying and then undoing returns the document to what it was.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import type { ChangeSet } from "@shared/assistant";
import { isSourceBlock } from "@shared/assistant";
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
    { id: "p1", type: "paragraph", content: "Tea is a drink." },
    { id: "l1", type: "list", content: ["green", "black"], ordered: false },
    { id: "p2", type: "paragraph", content: "It is made from leaves." },
    { id: "c1", type: "concept", content: "Idea" },
    { id: "c2", type: "concept", content: "Leaves" },
  ],
  relationships: [{ id: "r0", sourceBlockId: "c1", targetBlockId: "c2", type: "parent-child" }],
  views: {},
};

const snapshot = (id: string) => {
  const b = original.blocks.find((x) => x.id === id)!;
  return { type: b.type, content: b.content, ...(b.level ? { level: b.level } : {}), ...(b.ordered !== undefined ? { ordered: b.ordered } : {}) };
};
const ids = original.blocks.map((b) => b.id);
const text = fc.string({ minLength: 0, maxLength: 12 });

type Op = ChangeSet["operations"][number];

/** One random operation. Position `i` in the change set gives new items unique ids. */
const opArb = (i: number): fc.Arbitrary<Op> =>
  fc.oneof(
    fc.record({ type: fc.constantFrom("paragraph", "concept", "heading"), content: text, at: fc.nat(8) }).map(
      ({ type, content, at }): Op => ({ op: "addBlock", block: { id: `new-${i}`, type, content }, index: at }),
    ),
    fc.tuple(fc.constantFrom(...ids), text).map(([id, content]): Op => ({ op: "updateBlock", id, expected: snapshot(id), changes: { content } })),
    fc.constantFrom(...ids).map((id): Op => ({ op: "deleteBlock", id, expected: snapshot(id) })),
    fc.tuple(fc.constantFrom(...ids), fc.nat(8)).map(([id, toIndex]): Op => ({ op: "moveBlock", id, toIndex })),
    text.filter((t) => t.length > 0).map((title): Op => ({ op: "setTitle", title, expectedTitle: original.title })),
    fc.tuple(fc.constantFrom("c1", "c2", "p1", "p2"), fc.constantFrom("c1", "c2", "p1", "p2")).map(
      ([a, b]): Op => ({ op: "addRelationship", relationship: { id: `nr-${i}`, sourceBlockId: a, targetBlockId: b, type: "related" } }),
    ),
    fc.constant<Op>({ op: "deleteRelationship", id: "r0", expected: { sourceBlockId: "c1", targetBlockId: "c2", type: "parent-child" } }),
  );

const changeSetArb: fc.Arbitrary<ChangeSet> = fc
  .integer({ min: 1, max: 6 })
  .chain((n) => fc.tuple(...Array.from({ length: n }, (_, i) => opArb(i))))
  .map((operations) => ({ operations }));

const sourceBlocks = (doc: OmniDocument) => doc.blocks.filter(isSourceBlock);
const store = () => useDocumentStore.getState();

beforeEach(() => {
  useDocumentStore.setState({ document: structuredClone(original), documents: [], isLoading: false, isSaving: false, error: null, undoLog: [] });
});

describe("T3.9 preservation of original text", () => {
  it("P1: without approval an accepted change never alters original text; a rejected one leaves the same document object", async () => {
    let accepted = 0;
    let refused = 0;
    await fc.assert(
      fc.asyncProperty(changeSetArb, async (changeSet) => {
        useDocumentStore.setState({ document: structuredClone(original), undoLog: [] });
        const before = store().document;

        const result = await store().applyAssistantChangeSet(before.id, changeSet); // no approval

        if (!result.ok) {
          refused++;
          return store().document === before && store().undoLog.length === 0;
        }
        accepted++;
        const after = store().document;
        const keptSource = after.blocks.filter((b) => original.blocks.some((o) => o.id === b.id && isSourceBlock(o)));
        return (
          after.title === original.title &&
          JSON.stringify(keptSource) === JSON.stringify(sourceBlocks(original)) &&
          // nothing was deleted, original or not
          original.blocks.every((o) => after.blocks.some((b) => b.id === o.id))
        );
      }),
      { numRuns: 400 },
    );
    // The generator must exercise both outcomes.
    expect(accepted).toBeGreaterThan(10);
    expect(refused).toBeGreaterThan(10);
  });

  it("P2: with approval, apply followed by undo restores the document", async () => {
    let applied = 0;
    await fc.assert(
      fc.asyncProperty(changeSetArb, async (changeSet) => {
        useDocumentStore.setState({ document: structuredClone(original), undoLog: [] });
        const result = await store().applyAssistantChangeSet(original.id, changeSet, { confirmedSourceChange: true });
        if (!result.ok || !result.record) return true;
        applied++;
        const undone = await store().undoAssistantChange(result.record.id);
        if (!undone.ok) return false;
        const after = store().document;
        return (
          after.title === original.title &&
          JSON.stringify(after.blocks) === JSON.stringify(original.blocks) &&
          JSON.stringify([...after.relationships].sort((a, b) => a.id.localeCompare(b.id))) === JSON.stringify(original.relationships)
        );
      }),
      { numRuns: 300 },
    );
    expect(applied).toBeGreaterThan(20);
  });
});
