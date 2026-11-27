/**
 * Feature: multi-view-ai-sync-formatting, Property 22
 * P22. Every Proposal pathway is refused through checkFreshness when an item of its snapshot changed,
 * at every apply entry point. The new-document Proposal applies only if the target id does not exist.
 * **Validates: Requirements NR5.14, NR5.15, NR14.14**
 *
 * Proposals are built through the real creation paths: the chat store receive path (mocked sendChat),
 * the rule extractors (runExtraction), and the legacy edit and generate store actions (mocked api).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import type { AssistantResponse } from "@shared/assistant";
import type { ChangeSet } from "@shared/assistant/changeSet";
import type { OmniDocument } from "@shared/document";
import { checkFreshness } from "@shared/document/freshness";
import type { FreshnessItem } from "@shared/document/freshness";
import type { AIProposalResponse } from "../services/api";

const mockSave = vi.fn<(doc: OmniDocument) => Promise<OmniDocument>>();
const mockEdit = vi.fn<(id: string, instruction: string) => Promise<AIProposalResponse>>();
const mockGenerate = vi.fn<(prompt: string) => Promise<AIProposalResponse>>();
const mockCreate = vi.fn<(title?: string) => Promise<OmniDocument>>();

vi.mock("../services/api", () => ({
  saveDocument: (doc: OmniDocument) => mockSave(doc),
  getDocument: async () => { throw new Error("not mocked"); },
  getAllDocuments: async () => [],
  createDocument: (title?: string) => mockCreate(title),
  deleteDocument: async () => undefined,
  getDocumentHistory: async () => [],
  restoreDocumentVersion: async () => { throw new Error("not mocked"); },
  checkBackendHealth: async () => ({ ok: true }),
  generateAIDocument: (prompt: string) => mockGenerate(prompt),
  editAIDocument: (id: string, instruction: string) => mockEdit(id, instruction),
  sendChatMessage: async () => { throw new Error("not mocked"); },
  ChatApiError: class ChatApiError extends Error {},
}));

import { createChatStore } from "../store/chatStore";
import { useDocumentStore } from "../store/documentStore";
import { runExtraction, type ExtractView } from "../store/extractActions";
import { applyProposal } from "../store/proposalActions";
import { useProposalStore, type Proposal } from "../store/proposalStore";

// ---------------------------------------------------------------------------
// Documents and edits
// ---------------------------------------------------------------------------

const word = fc.stringMatching(/^[a-z]{4,9}$/);

/** A document every rule extractor produces a Proposal for: headings, a process list, a term list. */
const docArb: fc.Arbitrary<OmniDocument> = fc
  .tuple(fc.uniqueArray(word, { minLength: 9, maxLength: 9 }), word)
  .map(([w, title]): OmniDocument => ({
    id: "doc-1",
    title: `Doc ${title}`,
    schemaVersion: 1,
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
    blocks: [
      { id: "h1", type: "heading", content: `Process ${w[0]}`, level: 1 },
      { id: "p1", type: "paragraph", content: `Paragraph about ${w[1]} and ${w[2]}.` },
      { id: "l1", type: "list", ordered: true, content: [`Open ${w[3]}`, `Check ${w[4]}`, `Send ${w[5]}`] },
      { id: "l2", type: "list", content: [`${w[6]}: description of ${w[6]}`, `${w[7]}: description of ${w[7]}`, `${w[8]}: other`] },
      { id: "p2", type: "paragraph", content: `Unrelated ${w[1]}.` },
    ],
    relationships: [],
    views: {},
  } as unknown as OmniDocument));

/** Changes the thing a snapshot item depends on so that the item no longer matches. */
function editItem(doc: OmniDocument, item: FreshnessItem): OmniDocument {
  if (item.kind === "title") return { ...doc, title: `${doc.title} EDITED` };
  if (item.kind === "relationship") {
    return { ...doc, relationships: doc.relationships.map((r) => (r.id === item.relationshipId ? { ...r, label: "EDITED" } : r)) };
  }
  return {
    ...doc,
    blocks: doc.blocks.map((b) => {
      if (b.id !== item.blockId) return b;
      const c = (b as { content: unknown }).content;
      const content = Array.isArray(c) ? ["zz EDITED"] : typeof c === "string" ? "zz EDITED" : { ...(c as object), title: "zz EDITED" };
      return { ...b, content } as typeof b;
    }),
  };
}

// ---------------------------------------------------------------------------
// Pathways: each builds a Proposal through the real creation path
// ---------------------------------------------------------------------------

type Pathway = { name: string; build: (doc: OmniDocument, pick: number) => Promise<Proposal> };

const docs = () => useDocumentStore.getState();
const proposals = () => useProposalStore.getState();

function seed(doc: OmniDocument) {
  useDocumentStore.setState({ document: doc, documents: [doc], isLoading: false, isSaving: false, error: null, undoLog: [] });
  proposals().clear();
  mockSave.mockReset();
  mockSave.mockImplementation(async (d) => d);
  mockEdit.mockReset();
  mockGenerate.mockReset();
  mockCreate.mockReset();
}

/** A Change_Set that edits an existing block or the title, chosen by `pick`. */
function aiChangeSet(doc: OmniDocument, pick: number): ChangeSet {
  const target = doc.blocks[pick % 2 === 0 ? 1 : 4] as { id: string; content: string };
  switch (pick % 3) {
    case 0:
      return { operations: [{ op: "updateBlock", id: target.id, expected: { type: "paragraph", content: target.content }, changes: { content: "Changed by AI" } }] } as ChangeSet;
    case 1:
      return { operations: [{ op: "setTitle", expectedTitle: doc.title, title: "Title by AI" }] } as ChangeSet;
    default:
      return { operations: [{ op: "deleteBlock", id: target.id, expected: { type: "paragraph", content: target.content } }] } as ChangeSet;
  }
}

const chat: Pathway = {
  name: "chat",
  build: async (doc, pick) => {
    const response = { reply: "Done.", changeSet: aiChangeSet(doc, pick), documentId: doc.id } as unknown as AssistantResponse;
    const store = createChatStore({
      sendChat: async (): Promise<AssistantResponse> => response,
      documentStore: useDocumentStore,
      now: () => 0,
      timeoutMs: 1000,
      setTimeout: () => 0,
      clearTimeout: () => undefined,
      getSelection: () => [],
    });
    await store.getState().send("Please tidy this up");
    return only("assistant");
  },
};

const extractor = (view: ExtractView): Pathway => ({
  name: `rule extractor (${view})`,
  build: async () => {
    const out = runExtraction(view);
    if (out.kind !== "proposal") throw new Error(`extractor ${view} gave no proposal: ${out.reason}`);
    return out.proposal;
  },
});

const legacyEdit: Pathway = {
  name: "legacy /api/ai/edit",
  build: async (doc, pick) => {
    const changeSet = aiChangeSet(doc, pick);
    mockEdit.mockResolvedValue({ document: doc, changeSet, message: "Edited", warnings: ["This edit rewrites original text."] });
    await docs().editAIDocument("improve it");
    return only("legacy-edit");
  },
};

function only(source: Proposal["source"]): Proposal {
  const found = Object.values(proposals().proposals).filter((p) => p.source === source);
  if (found.length !== 1) throw new Error(`expected one ${source} Proposal, found ${found.length}`);
  return found[0];
}

const PATHWAYS: Pathway[] = [chat, extractor("mindmap"), extractor("flowchart"), extractor("grid"), legacyEdit];

// ---------------------------------------------------------------------------
// Property
// ---------------------------------------------------------------------------

beforeEach(() => proposals().clear());

describe("Feature: multi-view-ai-sync-formatting, Property 22: every pathway is refused when its snapshot is stale", () => {
  for (const pathway of PATHWAYS) {
    it(`${pathway.name}: both apply entry points refuse through checkFreshness and change nothing`, async () => {
      await fc.assert(
        fc.asyncProperty(docArb, fc.nat(), fc.nat(), async (doc, pick, itemPick) => {
          seed(doc);
          const proposal = await pathway.build(doc, pick);
          const snapshot = proposal.freshness;
          expect(snapshot.items.length).toBeGreaterThan(0);
          expect(checkFreshness(snapshot, doc).state).toBe("fresh");

          const item = snapshot.items[itemPick % snapshot.items.length];
          const edited = editItem(docs().document, item);
          expect(checkFreshness(snapshot, edited).state).toBe("stale");
          useDocumentStore.setState({ document: edited, documents: [edited] });

          const docBefore = docs().document;
          const logBefore = docs().undoLog;
          mockSave.mockClear();
          const unchanged = () => {
            expect(docs().document).toBe(docBefore);
            expect(docs().undoLog).toBe(logBefore);
            expect(docs().undoLog).toEqual([]);
            expect(mockSave).not.toHaveBeenCalled();
          };

          // Entry point 1: the store action, directly. A second confirmation must not bypass staleness.
          const direct = await docs().applyAssistantChangeSet(proposal.documentId, proposal.changeSet, {
            freshness: snapshot,
            confirmedSourceChange: true,
            ...(proposal.targetView ? { targetView: proposal.targetView } : {}),
            ...(proposal.requestView ? { activeView: proposal.requestView } : {}),
          });
          expect(direct.ok).toBe(false);
          if (!direct.ok) expect(direct.error.kind).toBe("stale-proposal");
          unchanged();

          // Entry point 2: applyProposal.
          const outcome = await applyProposal(proposal.id, { confirmed: true });
          expect(outcome).toMatchObject({ ok: false, reason: "stale" });
          expect(proposals().get(proposal.id)?.status).not.toBe("applied");
          unchanged();
        }),
        { numRuns: 100 },
      );
    });
  }

  it("applyProposal reaches the store's own freshness check when the Proposal still says pending", async () => {
    await fc.assert(
      fc.asyncProperty(docArb, fc.nat(), async (doc, pick) => {
        seed(doc);
        const proposal = await legacyEdit.build(doc, pick);
        const item = proposal.freshness.items[0];
        const edited = editItem(docs().document, item);
        useDocumentStore.setState({ document: edited, documents: [edited] });
        // Force the status back to pending so only the store's check can refuse.
        useProposalStore.setState((s) => ({ proposals: { ...s.proposals, [proposal.id]: { ...s.proposals[proposal.id], status: "pending" } } }));
        const outcome = await applyProposal(proposal.id, { confirmed: true });
        expect(outcome).toMatchObject({ ok: false, reason: "stale", error: { kind: "stale-proposal" } });
        expect(docs().document).toBe(edited);
        expect(docs().undoLog).toEqual([]);
        expect(mockSave).not.toHaveBeenCalled();
      }),
      { numRuns: 100 },
    );
  });

  it("the legacy-edit Proposal carries a snapshot of the revision it was generated against", async () => {
    await fc.assert(
      fc.asyncProperty(docArb, fc.nat(), async (doc, pick) => {
        seed(doc);
        const proposal = await legacyEdit.build(doc, pick);
        expect(proposal.baseDocument).toEqual(doc);
        expect(proposal.freshness.documentId).toBe(doc.id);
        expect(proposal.freshness.items.length).toBeGreaterThan(0);
        expect(checkFreshness(proposal.freshness, doc).state).toBe("fresh");
      }),
      { numRuns: 100 },
    );
  });

  it("an unrelated edit does not stop a Proposal from applying (the refusals are caused by the snapshot)", async () => {
    await fc.assert(
      fc.asyncProperty(docArb, async (doc) => {
        seed(doc);
        const proposal = await legacyEdit.build(doc, 0); // updateBlock p1
        const edited = editItem(docs().document, { kind: "block", blockId: "p2", role: "source", hash: "" });
        useDocumentStore.setState({ document: edited, documents: [edited] });
        expect(proposals().get(proposal.id)?.status).toBe("pending");
        const outcome = await applyProposal(proposal.id, { confirmed: true });
        expect(outcome.ok).toBe(true);
      }),
      { numRuns: 100 },
    );
  });

  it("new-document /api/ai/generate Proposal: apply succeeds only if the target id does not exist", async () => {
    await fc.assert(
      fc.asyncProperty(
        docArb,
        fc.uniqueArray(fc.stringMatching(/^doc-[a-z0-9]{1,4}$/), { minLength: 1, maxLength: 4 }),
        fc.boolean(),
        fc.nat(),
        async (doc, otherIds, collide, which) => {
          const stored = [doc, ...otherIds.filter((i) => i !== doc.id).map((id) => ({ ...doc, id }))];
          seed(doc);
          useDocumentStore.setState({ documents: stored });
          const targetId = collide ? stored[which % stored.length].id : "doc-brand-new";
          mockGenerate.mockResolvedValue({
            document: { ...doc, title: "Generated" },
            changeSet: { operations: [{ op: "addBlock", block: { id: "n1", type: "paragraph", content: "Generated." } }] } as ChangeSet,
            message: "Generated",
            warnings: [],
          });
          await docs().generateAIDocument("make a doc");
          const proposal = only("legacy-generate");
          expect(proposal.kind).toBe("new-document");
          mockCreate.mockResolvedValue({ ...doc, id: targetId, title: "Generated", blocks: [] });
          const docBefore = docs().document;
          const listBefore = docs().documents;

          const outcome = await applyProposal(proposal.id);

          if (collide) {
            expect(outcome.ok).toBe(false);
            expect(docs().document).toBe(docBefore);
            expect(docs().documents).toBe(listBefore);
            expect(docs().undoLog).toEqual([]);
            expect(mockSave).not.toHaveBeenCalled();
            expect(proposals().get(proposal.id)?.status).not.toBe("applied");
          } else {
            expect(outcome).toMatchObject({ ok: true, createdDocumentId: targetId });
            expect(docs().document.id).toBe(targetId);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  // Pathways that do not exist yet. Add them to PATHWAYS above when the tasks land.
  it.todo("sync and update Proposal pathway (T6.12 / T6.13): refused when a snapshot item changed, at both entry points");
  it.todo("explicit rule update Proposal pathway (T6.12): refused when a snapshot item changed, at both entry points");
});
