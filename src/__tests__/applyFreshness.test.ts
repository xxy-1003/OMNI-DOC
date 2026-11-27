/**
 * Apply-time freshness enforcement in documentStore.applyAssistantChangeSet (T3.14).
 * Requirements NR5.4, NR5.8 to NR5.15.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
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

function makeDoc(): OmniDocument {
  return {
    id: "doc-1",
    title: "Title",
    schemaVersion: 1,
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
    blocks: [
      { id: "b1", type: "paragraph", content: "One" },
      { id: "b2", type: "paragraph", content: "Two" },
      { id: "b3", type: "paragraph", content: "Three" },
      { id: "b4", type: "paragraph", content: "Four" },
    ],
    relationships: [
      { id: "r1", sourceBlockId: "b1", targetBlockId: "b2", type: "related" },
      { id: "r2", sourceBlockId: "b3", targetBlockId: "b4", type: "related" },
    ],
    views: { mindMap: { nodePositions: {} }, flowchart: { nodePositions: {} } },
  } as OmniDocument;
}

type Case = { name: string; changeSet: ChangeSet; edit: (d: OmniDocument) => OmniDocument };

const editBlock = (id: string) => (d: OmniDocument): OmniDocument => ({
  ...d,
  blocks: d.blocks.map((b) => (b.id === id ? { ...b, content: "typed by hand" } : b)),
});
const editRel = (id: string) => (d: OmniDocument): OmniDocument => ({
  ...d,
  relationships: d.relationships.map((r) => (r.id === id ? { ...r, label: "edited" } : r)),
});

const cases: Case[] = [
  {
    name: "updateBlock",
    changeSet: { operations: [{ op: "updateBlock", id: "b1", expected: { type: "paragraph", content: "One" }, changes: { content: "AI" } }] } as ChangeSet,
    edit: editBlock("b1"),
  },
  {
    name: "deleteBlock",
    changeSet: { operations: [{ op: "deleteBlock", id: "b2", expected: { type: "paragraph", content: "Two" } }] } as ChangeSet,
    edit: editBlock("b2"),
  },
  {
    name: "moveBlock",
    changeSet: { operations: [{ op: "moveBlock", id: "b3", toIndex: 0 }] } as ChangeSet,
    edit: editBlock("b3"),
  },
  {
    name: "updateRelationship",
    changeSet: { operations: [{ op: "updateRelationship", id: "r1", expected: { sourceBlockId: "b1", targetBlockId: "b2", type: "related" }, changes: { label: "AI" } }] } as ChangeSet,
    edit: editRel("r1"),
  },
  {
    name: "deleteRelationship",
    changeSet: { operations: [{ op: "deleteRelationship", id: "r1", expected: { sourceBlockId: "b1", targetBlockId: "b2", type: "related" } }] } as ChangeSet,
    edit: editRel("r1"),
  },
  {
    name: "setTitle",
    changeSet: { operations: [{ op: "setTitle", title: "New", expectedTitle: "Title" }] } as ChangeSet,
    edit: (d) => ({ ...d, title: "Renamed by hand" }),
  },
];

const sources: ProposalSource[] = ["assistant", "extractor", "update", "legacy-edit"];

function seed(doc: OmniDocument) {
  useDocumentStore.setState({ document: doc, documents: [doc], isLoading: false, isSaving: false, error: null, undoLog: [] });
  mockSave.mockReset();
  mockSave.mockImplementation(async (d) => d);
}

function propose(source: ProposalSource, changeSet: ChangeSet, base: OmniDocument) {
  return createProposalStore().getState().add({
    kind: "changes",
    source,
    documentId: base.id,
    baseDocument: base,
    reply: "",
    changeSet,
  });
}

const apply = (changeSet: ChangeSet, freshness: ReturnType<typeof propose>["freshness"], confirmed = false) =>
  useDocumentStore.getState().applyAssistantChangeSet("doc-1", changeSet, { freshness, confirmedSourceChange: confirmed });

beforeEach(() => seed(makeDoc()));

describe("stale snapshot is refused in the store", () => {
  for (const source of sources) {
    for (const c of cases) {
      it(`${source} / ${c.name}: refused, nothing changed, nothing saved`, async () => {
        const base = makeDoc();
        const proposal = propose(source, c.changeSet, base);
        const edited = c.edit(base);
        seed(edited);
        const logBefore = useDocumentStore.getState().undoLog;

        // The second confirmation must not bypass staleness either.
        for (const confirmed of [false, true]) {
          const result = await apply(c.changeSet, proposal.freshness, confirmed);
          expect(result.ok).toBe(false);
          if (!result.ok) {
            expect(result.error.kind).toBe("stale-proposal");
            if (result.error.kind === "stale-proposal") expect(result.error.reasons.length).toBeGreaterThan(0);
          }
          const after = useDocumentStore.getState();
          expect(after.document).toBe(edited);
          expect(after.undoLog).toBe(logBefore);
          expect(after.undoLog).toHaveLength(0);
          expect(mockSave).not.toHaveBeenCalled();
        }
      });
    }
  }
});

describe("fresh snapshots", () => {
  it("still applies after an edit of an unrelated block, and saves once", async () => {
    const base = makeDoc();
    const c = cases[0];
    const proposal = propose("assistant", c.changeSet, base);
    seed(editBlock("b4")(base));
    const result = await apply(c.changeSet, proposal.freshness, true);
    expect(result.ok).toBe(true);
    const after = useDocumentStore.getState();
    expect(after.document.blocks.find((b) => b.id === "b1")?.content).toBe("AI");
    expect(after.document.blocks.find((b) => b.id === "b4")?.content).toBe("typed by hand");
    expect(after.undoLog).toHaveLength(1);
    expect(mockSave).toHaveBeenCalledTimes(1);
  });

  it("checks freshness before the confirmation check: a stale proposal reports stale, not source-protected", async () => {
    const base = makeDoc();
    const c = cases[1];
    const proposal = propose("assistant", c.changeSet, base);
    seed(c.edit(base));
    const result = await apply(c.changeSet, proposal.freshness, false);
    expect(result.ok === false && result.error.kind).toBe("stale-proposal");
  });

  it("a new-document Proposal (empty snapshot) applies to the new document", async () => {
    const added = { op: "addBlock", block: { id: "n1", type: "paragraph", content: "Hello" } } as ChangeSet["operations"][number];
    const proposal = propose("legacy-edit", { operations: [added] }, makeDoc());
    expect(proposal.freshness.items).toEqual([]);
    // Same document id as the snapshot: an empty snapshot never goes stale.
    const result = await apply({ operations: [added] }, proposal.freshness);
    expect(result).toMatchObject({ ok: true });
    expect(mockSave).toHaveBeenCalledTimes(1);
  });
});

describe("proposalActions.applyProposal passes the snapshot", () => {
  it("maps a stale snapshot to reason 'stale' and keeps the proposal pending", async () => {
    const base = makeDoc();
    const c = cases[0];
    const proposals = createProposalStore();
    const proposal = proposals.getState().add({
      kind: "changes", source: "assistant", documentId: base.id, baseDocument: base, reply: "", changeSet: c.changeSet,
    });
    seed(c.edit(base));
    const outcome = await applyProposal(proposal.id, { confirmed: true }, { documentStore: useDocumentStore, proposalStore: proposals });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toBe("stale");
    expect(proposals.getState().get(proposal.id)?.status).toBe("pending");
    expect(mockSave).not.toHaveBeenCalled();
  });
});
