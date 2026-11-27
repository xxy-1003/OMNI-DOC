/**
 * Feature: multi-view-ai-sync-formatting, Property 1
 * P1. Stale Proposals are refused for every kind.
 * **Validates: Requirements NR5.5, NR5.8, NR5.10, NR5.11, NR14.10**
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
import { createProposalStore, type ProposalSource } from "../store/proposalStore";
import { applyProposal } from "../store/proposalActions";

type Scenario = {
  doc: OmniDocument;
  changeSet: ChangeSet;
  edit: (d: OmniDocument) => OmniDocument;
};

const docArb = fc
  .record({
    contents: fc.array(fc.string({ minLength: 1, maxLength: 20 }), { minLength: 2, maxLength: 6 }),
    title: fc.string({ minLength: 1, maxLength: 20 }),
    relPairs: fc.array(fc.tuple(fc.nat(5), fc.nat(5)), { maxLength: 4 }),
  })
  .map(({ contents, title, relPairs }): OmniDocument => {
    const blocks = contents.map((content, i) => ({ id: `b${i}`, type: "paragraph", content }));
    const relationships = relPairs
      .map(([a, b], i) => ({ a: a % blocks.length, b: b % blocks.length, i }))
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

const editBlock = (id: string) => (d: OmniDocument): OmniDocument => ({
  ...d,
  blocks: d.blocks.map((b) => (b.id === id ? { ...b, content: `${(b as { content: string }).content} (edited)` } : b)),
});
const editRel = (id: string) => (d: OmniDocument): OmniDocument => ({
  ...d,
  relationships: d.relationships.map((r) => (r.id === id ? { ...r, label: "edited" } : r)),
});

const scenarioArb: fc.Arbitrary<Scenario> = fc
  .tuple(docArb, fc.nat(), fc.nat(), fc.constantFrom("updateBlock", "deleteBlock", "moveBlock", "updateRelationship", "deleteRelationship", "setTitle"))
  .filter(([doc, , , op]) => doc.relationships.length > 0 || !/Relationship/.test(op))
  .map(([doc, bi, ri, op]): Scenario => {
    const b = doc.blocks[bi % doc.blocks.length];
    const content = (b as { content: string }).content;
    const rel = doc.relationships.length ? doc.relationships[ri % doc.relationships.length] : undefined;
    const relExpected = rel && { sourceBlockId: rel.sourceBlockId, targetBlockId: rel.targetBlockId, type: rel.type };
    switch (op) {
      case "updateBlock":
        return { doc, edit: editBlock(b.id), changeSet: { operations: [{ op, id: b.id, expected: { type: "paragraph", content }, changes: { content: "AI" } }] } as ChangeSet };
      case "deleteBlock":
        return { doc, edit: editBlock(b.id), changeSet: { operations: [{ op, id: b.id, expected: { type: "paragraph", content } }] } as ChangeSet };
      case "moveBlock":
        return { doc, edit: editBlock(b.id), changeSet: { operations: [{ op, id: b.id, toIndex: 0 }] } as ChangeSet };
      case "updateRelationship":
        return { doc, edit: editRel(rel!.id), changeSet: { operations: [{ op, id: rel!.id, expected: relExpected, changes: { label: "AI" } }] } as ChangeSet };
      case "deleteRelationship":
        return { doc, edit: editRel(rel!.id), changeSet: { operations: [{ op, id: rel!.id, expected: relExpected }] } as ChangeSet };
      default:
        return { doc, edit: (d) => ({ ...d, title: `${d.title} (renamed)` }), changeSet: { operations: [{ op: "setTitle", title: "New", expectedTitle: doc.title }] } as ChangeSet };
    }
  });

const sourceArb = fc.constantFrom<ProposalSource>("assistant", "extractor", "update", "legacy-edit");

function seed(doc: OmniDocument) {
  useDocumentStore.setState({ document: doc, documents: [doc], isLoading: false, isSaving: false, error: null, undoLog: [] });
  mockSave.mockReset();
  mockSave.mockImplementation(async (d) => d);
}

describe("Feature: multi-view-ai-sync-formatting, Property 1", () => {
  it("a Proposal of any kind is refused after an edit to an item in its snapshot", async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, sourceArb, fc.boolean(), async ({ doc, changeSet, edit }, source, confirmed) => {
        const proposals = createProposalStore();
        const proposal = proposals.getState().add({
          kind: "changes", source, documentId: doc.id, baseDocument: doc, reply: "", changeSet,
        });
        const edited = edit(doc);
        seed(edited);
        const logBefore = useDocumentStore.getState().undoLog;

        // Direct store call.
        const result = await useDocumentStore.getState().applyAssistantChangeSet(doc.id, changeSet, {
          freshness: proposal.freshness,
          confirmedSourceChange: confirmed,
        });
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error.kind).toBe("stale-proposal");

        // UI path.
        const outcome = await applyProposal(proposal.id, { confirmed }, { documentStore: useDocumentStore, proposalStore: proposals });
        expect(outcome.ok).toBe(false);
        if (!outcome.ok) expect(outcome.reason).toBe("stale");

        const after = useDocumentStore.getState();
        expect(after.document).toBe(edited);
        expect(after.undoLog).toBe(logBefore);
        expect(after.undoLog).toHaveLength(0);
        expect(mockSave).not.toHaveBeenCalled();
      }),
      { numRuns: 100 },
    );
  });
});
