/**
 * Feature: multi-view-ai-sync-formatting, Property 3
 * P3. Unrelated edits do not make a Proposal stale: an edit, node drag, `nodePositions` change,
 * block addition or relationship change outside the freshness snapshot leaves the Proposal
 * `pending`, and it can still be applied through the store and through `applyProposal`.
 * **Validates: Requirements NR5.13, NR14.11**
 */
import { describe, it, expect, vi } from "vitest";
import fc from "fast-check";
import type { OmniDocument } from "@shared/document";
import type { ChangeSet } from "@shared/assistant/changeSet";

const mockSave = vi.fn<(doc: OmniDocument) => Promise<OmniDocument>>();

vi.mock("../services/api", () => ({
  saveDocument: (doc: OmniDocument) => mockSave(doc),
  getDocument: async () => { throw new Error("not mocked"); },
  getAllDocuments: async () => [],
  createDocument: async () => { throw new Error("not mocked"); },
  checkBackendHealth: async () => ({ ok: true }),
  generateAIDocument: async () => { throw new Error("not mocked"); },
  editAIDocument: async () => { throw new Error("not mocked"); },
}));

import { useDocumentStore } from "../store/documentStore";
import { useProposalStore } from "../store/proposalStore";
import { applyProposal } from "../store/proposalActions";
import "../store/proposalFreshness"; // the document-change subscription under test

type Edit = (d: OmniDocument) => OmniDocument;
type Block = { id: string; type: "paragraph"; content: string };

/** Block b0 is the Proposal's target. Other blocks and every Relationship stay away from b0. */
const docArb = fc
  .record({
    contents: fc.array(fc.string({ minLength: 1, maxLength: 20 }), { minLength: 3, maxLength: 7 }),
    title: fc.string({ minLength: 1, maxLength: 20 }),
    relPairs: fc.array(fc.tuple(fc.nat(5), fc.nat(5)), { minLength: 1, maxLength: 4 }),
  })
  .map(({ contents, title, relPairs }): OmniDocument => {
    const blocks = contents.map((content, i) => ({ id: `b${i}`, type: "paragraph", content }));
    const others = blocks.length - 1;
    const relationships = relPairs
      .map(([a, b], i) => ({ a: 1 + (a % others), b: 1 + (b % others), i }))
      .filter(({ a, b }) => a !== b)
      .map(({ a, b, i }) => ({ id: `r${i}`, sourceBlockId: `b${a}`, targetBlockId: `b${b}`, type: "related" }));
    return {
      id: "doc-1",
      title,
      schemaVersion: 1,
      createdAt: "2024-01-01T00:00:00.000Z",
      updatedAt: "2024-01-01T00:00:00.000Z",
      blocks,
      relationships,
      views: { mindMap: { nodePositions: {} }, flowchart: { nodePositions: {} } },
    } as unknown as OmniDocument;
  });

const editKindArb = fc.constantFrom("block", "add-block", "drag-mindmap", "drag-flowchart", "positions", "rel-edit", "rel-add");

const makeEdit = (kind: string, n: number, x: number, y: number): Edit => (d) => {
  const others = d.blocks.filter((b) => b.id !== "b0");
  const pick = others[n % others.length];
  switch (kind) {
    case "block":
      return { ...d, blocks: d.blocks.map((b) => (b.id === pick.id ? { ...b, content: `${(b as Block).content} (edited)` } : b)) };
    case "add-block":
      return { ...d, blocks: [...d.blocks, { id: `n${n}-${d.blocks.length}`, type: "paragraph", content: "added" } as never] };
    case "drag-mindmap":
      return { ...d, views: { ...d.views, mindMap: { ...d.views.mindMap, nodePositions: { ...d.views.mindMap?.nodePositions, [pick.id]: { x, y } } } } } as OmniDocument;
    case "drag-flowchart":
      return { ...d, views: { ...d.views, flowchart: { ...d.views.flowchart, nodePositions: { ...d.views.flowchart?.nodePositions, b0: { x, y } } } } } as OmniDocument;
    case "positions":
      return { ...d, views: { ...d.views, mindMap: { nodePositions: { b0: { x, y }, [pick.id]: { x: y, y: x } } }, flowchart: { nodePositions: {} } } } as OmniDocument;
    case "rel-edit":
      return { ...d, relationships: d.relationships.map((r, i) => (i === n % d.relationships.length ? { ...r, label: `edited ${x}` } : r)) };
    default: {
      const other = others[(n + 1) % others.length];
      return { ...d, relationships: [...d.relationships, { id: `rx${n}-${d.relationships.length}`, sourceBlockId: pick.id, targetBlockId: other.id, type: "related" } as never] };
    }
  }
};

const opArb = fc.constantFrom("updateBlock", "deleteBlock", "setTitle");

function changeSetFor(doc: OmniDocument, op: string): ChangeSet {
  const content = (doc.blocks[0] as Block).content;
  if (op === "updateBlock") return { operations: [{ op, id: "b0", expected: { type: "paragraph", content }, changes: { content: "AI" } }] } as ChangeSet;
  if (op === "deleteBlock") return { operations: [{ op, id: "b0", expected: { type: "paragraph", content } }] } as ChangeSet;
  return { operations: [{ op: "setTitle", title: "New", expectedTitle: doc.title }] } as ChangeSet;
}

function expectedAfter(doc: OmniDocument, op: string): Pick<OmniDocument, "title" | "blocks" | "relationships"> {
  if (op === "updateBlock") return { title: doc.title, blocks: doc.blocks.map((b) => (b.id === "b0" ? { ...b, content: "AI" } : b)), relationships: doc.relationships };
  if (op === "deleteBlock") return { title: doc.title, blocks: doc.blocks.filter((b) => b.id !== "b0"), relationships: doc.relationships };
  return { title: "New", blocks: doc.blocks, relationships: doc.relationships };
}

function seed(doc: OmniDocument) {
  useDocumentStore.setState({ document: doc, documents: [doc], isLoading: false, isSaving: false, error: null, undoLog: [] });
  mockSave.mockReset();
  mockSave.mockImplementation(async (d) => d);
}

const editsArb = fc.array(fc.tuple(editKindArb, fc.nat(20), fc.integer({ min: -500, max: 500 }), fc.integer({ min: -500, max: 500 })), { minLength: 1, maxLength: 4 });

describe("Feature: multi-view-ai-sync-formatting, Property 3", () => {
  it("an edit outside the snapshot keeps the Proposal pending and it still applies", async () => {
    await fc.assert(
      fc.asyncProperty(docArb, opArb, editsArb, fc.boolean(), async (doc, op, edits, viaStore) => {
        useProposalStore.getState().clear();
        seed(doc);
        const changeSet = changeSetFor(doc, op);
        const proposal = useProposalStore.getState().add({
          kind: "changes", source: "assistant", documentId: doc.id, baseDocument: doc, reply: "", changeSet,
        });

        let edited = doc;
        for (const [kind, n, x, y] of edits) {
          edited = makeEdit(kind, n, x, y)(edited);
          useDocumentStore.setState({ document: edited });
          expect(useProposalStore.getState().get(proposal.id)!.status).toBe("pending");
        }
        const current = useProposalStore.getState().get(proposal.id)!;
        expect(current.staleReasons ?? []).toEqual([]);

        const expected = expectedAfter(edited, op);
        if (viaStore) {
          const result = await useDocumentStore.getState().applyAssistantChangeSet(doc.id, changeSet, {
            freshness: current.freshness,
            confirmedSourceChange: true,
          });
          expect(result.ok).toBe(true);
        } else {
          const outcome = await applyProposal(proposal.id, { confirmed: true });
          expect(outcome.ok).toBe(true);
        }

        const after = useDocumentStore.getState().document;
        expect(after.title).toBe(expected.title);
        expect(after.blocks).toEqual(expected.blocks);
        expect(after.relationships).toEqual(expected.relationships);
        // Deleting a block also drops its own node positions, nothing else.
        const strip = (p?: { nodePositions?: Record<string, unknown> }) =>
          Object.fromEntries(Object.entries(p?.nodePositions ?? {}).filter(([id]) => op !== "deleteBlock" || id !== "b0"));
        expect(strip(after.views.mindMap)).toEqual(strip(edited.views.mindMap));
        expect(strip(after.views.flowchart)).toEqual(strip(edited.views.flowchart));
        expect(mockSave).toHaveBeenCalled();
      }),
      { numRuns: 100 },
    );
  });
});
