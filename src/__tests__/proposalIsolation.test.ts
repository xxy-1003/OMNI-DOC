/**
 * kiroween-demo-readiness Requirements 19 and 20: proposals stay with their own document.
 * Properties P10 to P12 and the regression cases: two pending proposals in different documents, an
 * empty Extract in the second document, a switch during an in-flight request, wrong-document chat
 * actions, and proposals that create a new document. No server, no Gemini.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import type { OmniDocument } from "@shared/document";
import type { AssistantResponse, ChatRequest } from "@shared/assistant";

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

import { useDocumentStore } from "../store/documentStore";
import { createProposalStore, useProposalStore, type NewProposalInput, type Proposal } from "../store/proposalStore";
import { useSelectionStore } from "../store/selectionStore";
import { createChatStore } from "../store/chatStore";
import { regenerateExtraction, runExtraction } from "../store/extractActions";
import { regenerateUpdate } from "../store/updateActions";
import { discardProposal } from "../store/proposalActions";
import { reviewableForDocument } from "../store/proposalVisibility";

const T0 = "2026-01-01T00:00:00.000Z";
const doc = (id: string, blocks: OmniDocument["blocks"]): OmniDocument =>
  ({ id, title: id, schemaVersion: 1, createdAt: T0, updatedAt: T0, blocks, relationships: [], views: {} }) as OmniDocument;
const docA = () => doc("doc-a", [{ id: "a1", type: "heading", content: "Characters" }, { id: "a2", type: "heading", content: "Scenes" }]);
const docB = () => doc("doc-b", [{ id: "b1", type: "heading", content: "Places" }, { id: "b2", type: "heading", content: "Times" }]);
const docEmpty = () => doc("doc-c", []);

const input = (documentId: string, over: Partial<NewProposalInput> = {}): NewProposalInput =>
  ({
    kind: "changes",
    source: "extractor",
    documentId,
    baseDocument: doc(documentId, []),
    reply: "r",
    changeSet: { operations: [] },
    warnings: [],
    targetView: "mindmap",
    ...over,
  }) as NewProposalInput;

const open = (d: OmniDocument) => useDocumentStore.setState({ document: d, undoLog: [], isLoading: false });
const deps = () => ({ documentStore: useDocumentStore, proposalStore: useProposalStore });
const status = (id: string) => useProposalStore.getState().get(id)?.status;

beforeEach(() => {
  open(docA());
  useSelectionStore.setState({ selectedBlockIds: [] });
  useProposalStore.getState().clear();
});

describe("P10: a new proposal never changes a proposal of another document", () => {
  it("holds for any sequence of additions across documents", () => {
    const step = fc.record({ doc: fc.constantFrom("d1", "d2", "d3"), source: fc.constantFrom("extractor", "assistant", "update", "legacy-edit") });
    fc.assert(
      fc.property(fc.array(step, { minLength: 1, maxLength: 12 }), (steps) => {
        const store = createProposalStore();
        const added: Proposal[] = [];
        for (const s of steps) {
          const before = new Map(added.map((p) => [p.id, store.getState().get(p.id)!.status]));
          const p = store.getState().add(input(s.doc, { source: s.source as Proposal["source"] }));
          for (const q of added) if (q.documentId !== s.doc) expect(store.getState().get(q.id)!.status).toBe(before.get(q.id));
          added.push(p);
        }
        // The newest proposal of each document is still pending.
        for (const d of new Set(steps.map((s) => s.doc))) {
          const last = [...added].reverse().find((p) => p.documentId === d)!;
          expect(store.getState().get(last.id)!.status).toBe("pending");
        }
      }),
      { numRuns: 300 },
    );
  });

  it("same-document replacement is unchanged: a newer request discards the older one", () => {
    const first = useProposalStore.getState().add(input("doc-a"));
    const second = useProposalStore.getState().add(input("doc-a"));
    expect(status(first.id)).toBe("discarded");
    expect(status(second.id)).toBe("pending");
  });

  it("P10b: a new proposal replaces only proposals of the same document and the same kind of request", () => {
    const step = fc.record({
      doc: fc.constantFrom("d1", "d2"),
      source: fc.constantFrom("extractor", "assistant", "update", "legacy-edit", "legacy-generate"),
    });
    const group = (s: string) => (s.startsWith("legacy") ? "legacy" : s);
    fc.assert(
      fc.property(fc.array(step, { minLength: 1, maxLength: 14 }), (steps) => {
        const store = createProposalStore();
        const added: Proposal[] = [];
        for (const s of steps) {
          const before = new Map(added.map((p) => [p.id, store.getState().get(p.id)!.status]));
          store.getState().add(input(s.doc, { source: s.source as Proposal["source"] }));
          for (const q of added) {
            const expected = q.documentId === s.doc && group(q.source) === group(s.source) ? "discarded" : before.get(q.id);
            expect(store.getState().get(q.id)!.status).toBe(expected);
          }
          added.push(store.getState().get(store.getState().order.at(-1)!)!);
        }
      }),
      { numRuns: 300 },
    );
  });
});

describe("R19.1: a new Extract replaces only earlier Extract proposals of the same document", () => {
  it("a pending chat proposal in A survives a new Extract in A; the earlier Extract in A is replaced; B's Extract survives", () => {
    const store = useProposalStore.getState();
    const chatA = store.add(input("doc-a", { source: "assistant", targetView: "grid" }));
    const updateA = store.add(input("doc-a", { source: "update", update: { title: "t", scope: "block", blockIds: [], blocks: [], requiresConfirmation: false } }));
    const extractB = store.add(input("doc-b", { source: "extractor", targetView: "mindmap" }));
    const first = runExtraction("mindmap", deps());
    if (first.kind !== "proposal") throw new Error("expected a proposal");
    const second = runExtraction("mindmap", deps());
    if (second.kind !== "proposal") throw new Error("expected a proposal");
    expect(status(first.proposal.id)).toBe("discarded");
    expect(status(second.proposal.id)).toBe("pending");
    expect(status(chatA.id)).toBe("pending");
    expect(status(updateA.id)).toBe("pending");
    expect(status(extractB.id)).toBe("pending");
  });

  it("a new Extract of another view in the same document also replaces the earlier Extract (unchanged behaviour)", () => {
    const store = useProposalStore.getState();
    const grid = store.add(input("doc-a", { source: "extractor", targetView: "grid" }));
    const mm = runExtraction("mindmap", deps());
    if (mm.kind !== "proposal") throw new Error("expected a proposal");
    expect(status(grid.id)).toBe("discarded");
    expect(status(mm.proposal.id)).toBe("pending");
  });

  it("a new chat answer in A leaves A's pending Extract proposal alone", async () => {
    const a = runExtraction("mindmap", deps());
    if (a.kind !== "proposal") throw new Error("expected a proposal");
    const { chat } = makeChat(async (req) => addConcept(req.document.id, "c-a"));
    await chat.getState().send("Add a concept");
    const c = proposalOf(chat)!;
    expect(status(a.proposal.id)).toBe("pending");
    expect(status(c)).toBe("pending");
  });
});

describe("R19: Extract proposals stay with the document that started them", () => {
  it("two pending Extract proposals in different documents both survive", () => {
    const a = runExtraction("mindmap", deps());
    expect(a.kind).toBe("proposal");
    open(docB());
    const b = runExtraction("mindmap", deps());
    expect(b.kind).toBe("proposal");
    if (a.kind !== "proposal" || b.kind !== "proposal") return;
    expect(status(a.proposal.id)).toBe("pending");
    expect(status(b.proposal.id)).toBe("pending");
    expect(a.proposal.documentId).toBe("doc-a");
    expect(b.proposal.documentId).toBe("doc-b");
    open(docA());
    expect(reviewableForDocument(useProposalStore.getState().proposals, useProposalStore.getState().order, "doc-a", () => true).map((p) => p.id)).toEqual([a.proposal.id]);
  });

  it("an empty Extract in the second document, same view, leaves the first document's proposal pending", () => {
    const a = runExtraction("mindmap", deps());
    open(docEmpty());
    const c = runExtraction("mindmap", deps());
    expect(c.kind).toBe("empty");
    if (a.kind === "proposal") expect(status(a.proposal.id)).toBe("pending");
  });

  it("an empty Extract still discards the earlier proposal of the same view in the same document", () => {
    const store = useProposalStore.getState();
    const mine = store.add(input("doc-c", { source: "extractor", targetView: "mindmap" }));
    const otherView = store.add({ ...input("doc-x", { targetView: "grid" }) });
    open(docEmpty());
    runExtraction("mindmap", deps());
    expect(status(mine.id)).toBe("discarded");
    expect(status(otherView.id)).toBe("pending");
  });

  it("P11: an empty Extract never discards a proposal of another document or another view", () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ doc: fc.constantFrom("doc-a", "doc-b", "doc-c"), view: fc.constantFrom("grid", "mindmap", "flowchart") }), { maxLength: 8 }),
        fc.constantFrom("grid", "mindmap", "flowchart"),
        (existing, view) => {
          useProposalStore.getState().clear();
          // add() replaces within a document, so seed through setState to hold several at once.
          const seeded = existing.map((e, i) => ({ ...useProposalStore.getState().add(input(e.doc, { targetView: e.view as Proposal["targetView"] })), id: `seed-${i}` }));
          useProposalStore.setState({ proposals: Object.fromEntries(seeded.map((p) => [p.id, { ...p, status: "pending" as const }])), order: seeded.map((p) => p.id) });
          open(docEmpty());
          runExtraction(view as "grid" | "mindmap" | "flowchart", deps());
          for (const p of seeded) {
            const expected = p.documentId === "doc-c" && p.targetView === view ? "discarded" : "pending";
            expect(status(p.id)).toBe(expected);
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it("regenerate is refused while another document is open", () => {
    const a = runExtraction("mindmap", deps());
    if (a.kind !== "proposal") throw new Error("expected a proposal");
    open(docB());
    expect(regenerateExtraction(a.proposal.id, deps())).toBeUndefined();
    expect(status(a.proposal.id)).toBe("pending");
    const u = useProposalStore.getState().add(input("doc-a", { source: "update", update: { title: "t", scope: "block", blockIds: [], blocks: [], requiresConfirmation: false } }));
    expect(regenerateUpdate(u.id, {}, deps())).toBeUndefined();
    expect(status(u.id)).toBe("pending");
  });
});

// ---------------------------------------------------------------------------------------------
// Chat
// ---------------------------------------------------------------------------------------------

const addConcept = (documentId: string, id: string): AssistantResponse =>
  ({
    documentId,
    reply: `Added ${id}.`,
    intent: "edit",
    changeSet: { operations: [{ op: "addBlock", block: { id, type: "concept", content: id, origin: { method: "ai-new", refs: [] } } }] },
  }) as unknown as AssistantResponse;

function makeChat(answer: (req: ChatRequest) => Promise<AssistantResponse>) {
  const requests: ChatRequest[] = [];
  let n = 0;
  const chat = createChatStore({
    sendChat: async (req) => {
      requests.push(structuredClone(req));
      return answer(req);
    },
    documentStore: useDocumentStore,
    now: () => 1_700_000_000_000,
    timeoutMs: 60_000,
    setTimeout: () => null,
    clearTimeout: () => undefined,
    newId: () => `id-${++n}`,
    ensureAiNotice: () => true,
  });
  return { chat, requests };
}
const proposalOf = (chat: ReturnType<typeof makeChat>["chat"]) => [...chat.getState().messages].reverse().find((m) => m.proposalId)?.proposalId;

describe("R20: AI chat proposals stay with their document", () => {
  it("a new chat request in B leaves A's pending chat proposal intact", async () => {
    const { chat } = makeChat(async (req) => addConcept(req.document.id, `c-${req.document.id}`));
    await chat.getState().send("Add a concept");
    const a = proposalOf(chat)!;
    open(docB());
    await chat.getState().send("Add a concept");
    const b = proposalOf(chat)!;
    expect(a).not.toBe(b);
    expect(status(a)).toBe("pending");
    expect(status(b)).toBe("pending");
    expect(useProposalStore.getState().get(a)!.documentId).toBe("doc-a");
    expect(useProposalStore.getState().get(b)!.documentId).toBe("doc-b");
  });

  it("a switch during an in-flight request keeps the answer with the original document", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { chat } = makeChat(async (req) => {
      await gate;
      return addConcept(req.document.id, "late");
    });
    const inB = useProposalStore.getState().add(input("doc-b", { source: "assistant" }));
    const sending = chat.getState().send("Add a concept");
    await Promise.resolve();
    open(docB()); // the user switches while the request is in flight
    release();
    await sending;
    const late = proposalOf(chat)!;
    expect(useProposalStore.getState().get(late)!.documentId).toBe("doc-a");
    expect(useProposalStore.getState().get(late)!.baseDocument.id).toBe("doc-a");
    expect(status(late)).toBe("pending");
    expect(status(inB.id)).toBe("pending");
    // Back in A it is actionable.
    open(docA());
    await chat.getState().applyProposal(late);
    expect(status(late)).toBe("applied");
  });

  it("an answer that names a different document is refused and creates no proposal", async () => {
    const { chat } = makeChat(async () => addConcept("doc-b", "wrong"));
    await chat.getState().send("Add a concept");
    expect(proposalOf(chat)).toBeUndefined();
    expect(chat.getState().messages.at(-1)?.text).toMatch(/different document/);
  });

  it("P12: apply, discard and regenerate of A's proposal while B is open change nothing", async () => {
    const { chat, requests } = makeChat(async (req) => addConcept(req.document.id, "c1"));
    await chat.getState().send("Add a concept");
    const a = proposalOf(chat)!;
    open(docB());
    const before = JSON.stringify(useProposalStore.getState().proposals);
    const docBefore = JSON.stringify(useDocumentStore.getState().document);
    const sent = requests.length;
    await chat.getState().applyProposal(a);
    chat.getState().discardProposal(a);
    await chat.getState().regenerateProposal(a);
    expect(discardProposal(a)).toBe(false);
    expect(JSON.stringify(useProposalStore.getState().proposals)).toBe(before);
    expect(JSON.stringify(useDocumentStore.getState().document)).toBe(docBefore);
    expect(requests.length).toBe(sent);
    open(docA());
    chat.getState().discardProposal(a);
    expect(status(a)).toBe("discarded");
  });

  it("chat history is kept when documents are switched", async () => {
    const { chat } = makeChat(async (req) => addConcept(req.document.id, "c1"));
    await chat.getState().send("Add a concept");
    const messages = chat.getState().messages.length;
    open(docB());
    open(docA());
    expect(chat.getState().messages.length).toBe(messages);
  });
});

describe("R20.8: proposals that create a new document are usable from any document", () => {
  it("they stay visible and can be discarded while another document is open", () => {
    const p = useProposalStore.getState().add(input("doc-a", { kind: "new-document", source: "legacy-generate", newDocumentTitle: "New" }));
    open(docB());
    const s = useProposalStore.getState();
    expect(reviewableForDocument(s.proposals, s.order, "doc-b", () => true).map((x) => x.id)).toEqual([p.id]);
    expect(discardProposal(p.id)).toBe(true);
    expect(status(p.id)).toBe("discarded");
  });
});
