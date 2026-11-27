/**
 * T3.8 [VERIFY]: chat creates a Proposal and never applies a response; Apply goes through
 * applyAssistantChangeSet; Discard, supersede (including a stale Proposal) and the history marks work.
 * Only gaps not covered by proposalFlow.test.ts are tested here. No server, no Gemini.
 * Requirements NR5, design 6.2.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OmniDocument } from "@shared/document";
import type { AssistantResponse, ChatRequest } from "@shared/assistant";

const mockSave = vi.fn<(doc: OmniDocument) => Promise<OmniDocument>>();

vi.mock("../services/api", () => ({
  saveDocument: (doc: OmniDocument) => mockSave(doc),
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
import { useProposalStore } from "../store/proposalStore";
import { useSelectionStore } from "../store/selectionStore";
import { createChatStore } from "../store/chatStore";

const T0 = "2026-01-01T00:00:00.000Z";

const makeDoc = (): OmniDocument =>
  ({
    id: "doc-1",
    title: "Tea",
    schemaVersion: 1,
    createdAt: T0,
    updatedAt: T0,
    blocks: [
      { id: "p1", type: "paragraph", content: "Tea is a drink." },
      { id: "p2", type: "paragraph", content: "It is made from leaves." },
    ],
    relationships: [],
    views: { mindMap: { nodePositions: {} }, flowchart: { nodePositions: {} } },
  }) as OmniDocument;

const addPara = (id: string, content: string): AssistantResponse =>
  ({
    documentId: "doc-1",
    reply: `Added ${id}.`,
    intent: "edit",
    changeSet: { operations: [{ op: "addBlock", block: { id, type: "paragraph", content } }] },
  }) as unknown as AssistantResponse;

const rewrite = (id: string, content: string): AssistantResponse =>
  ({
    documentId: "doc-1",
    reply: `Rewrote ${id}.`,
    intent: "edit",
    changeSet: { operations: [{ op: "updateBlock", id, changes: { content } }] },
  }) as unknown as AssistantResponse;

function makeChat(responses: AssistantResponse[], documentStore: Parameters<typeof createChatStore>[0]["documentStore"] = useDocumentStore) {
  const requests: ChatRequest[] = [];
  let n = 0;
  const chat = createChatStore({
    sendChat: async (req) => {
      requests.push(structuredClone(req));
      return structuredClone(responses[Math.min(requests.length - 1, responses.length - 1)]);
    },
    documentStore,
    now: () => 1_700_000_000_000,
    timeoutMs: 60_000,
    setTimeout: () => null,
    clearTimeout: () => undefined,
    newId: () => `id-${++n}`,
  });
  return { chat, requests };
}

const proposals = () => useProposalStore.getState();
const lastProposalId = (chat: ReturnType<typeof makeChat>["chat"]) =>
  [...chat.getState().messages].reverse().find((m) => m.proposalId)!.proposalId!;

beforeEach(() => {
  useDocumentStore.setState({ document: makeDoc(), undoLog: [], isLoading: false });
  useSelectionStore.setState({ selectedBlockIds: [] });
  proposals().clear();
  mockSave.mockReset();
  mockSave.mockImplementation(async (d) => d);
});

describe("T3.8 chat proposes; Apply goes through applyAssistantChangeSet", () => {
  it("send never calls applyAssistantChangeSet; Apply calls it once with the Proposal's change set and freshness", async () => {
    const spy = vi.fn(useDocumentStore.getState().applyAssistantChangeSet);
    const wrapped = { getState: () => ({ ...useDocumentStore.getState(), applyAssistantChangeSet: spy }) };
    const { chat } = makeChat([addPara("p3", "More.")], wrapped);

    await chat.getState().send("Add a paragraph");
    expect(spy).not.toHaveBeenCalled();
    expect(mockSave).not.toHaveBeenCalled();

    const id = lastProposalId(chat);
    const proposal = proposals().get(id)!;
    expect(proposal.status).toBe("pending");

    await chat.getState().applyProposal(id);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toBe("doc-1");
    expect(spy.mock.calls[0][1]).toEqual(proposal.changeSet);
    expect(spy.mock.calls[0][2]).toMatchObject({ freshness: proposal.freshness });
    expect(proposals().get(id)?.status).toBe("applied");
    expect(useDocumentStore.getState().document.blocks.map((b) => b.id)).toEqual(["p1", "p2", "p3"]);
  });

  it("Discard never calls applyAssistantChangeSet and leaves the document as it was", async () => {
    const spy = vi.fn(useDocumentStore.getState().applyAssistantChangeSet);
    const wrapped = { getState: () => ({ ...useDocumentStore.getState(), applyAssistantChangeSet: spy }) };
    const { chat } = makeChat([addPara("p3", "More.")], wrapped);
    const before = useDocumentStore.getState().document;

    await chat.getState().send("Add a paragraph");
    const id = lastProposalId(chat);
    chat.getState().discardProposal(id);
    await chat.getState().applyProposal(id);

    expect(proposals().get(id)?.status).toBe("discarded");
    expect(spy).not.toHaveBeenCalled();
    expect(useDocumentStore.getState().document).toBe(before);
  });
});

describe("T3.8 supersede on a new message, including a stale Proposal", () => {
  it("a new message discards a stale Proposal, and the history marks it as stale", async () => {
    const { chat, requests } = makeChat([rewrite("p2", "AI text"), addPara("p3", "More.")]);

    await chat.getState().send("Rewrite p2");
    const first = lastProposalId(chat);

    // A manual edit of the block the Proposal targets makes it stale.
    const doc = useDocumentStore.getState().document;
    useDocumentStore.setState({
      document: { ...doc, blocks: doc.blocks.map((b) => (b.id === "p2" ? { ...b, content: "Typed by hand." } : b)) },
    });
    expect(proposals().get(first)?.status).toBe("stale");

    await chat.getState().send("Add a paragraph instead");
    expect(proposals().get(first)).toMatchObject({ status: "discarded", note: "Replaced by a newer request." });
    expect(proposals().get(lastProposalId(chat))?.status).toBe("pending");
    expect(proposals().pending()).toHaveLength(1);

    // The history is built before the old Proposal is replaced, so the request carried its status
    // at that moment (stale), and the document is stated as not changed.
    const mark = requests[1].history.find((h) => h.role === "assistant")!.text;
    expect(mark).toMatch(/\[Proposal stale: the document was not changed by this message\.\]$/);
  });

  it("a stale Proposal is marked as stale in the history, and Apply on it changes nothing", async () => {
    const { chat, requests } = makeChat([rewrite("p2", "AI text"), { ...addPara("p3", "x"), changeSet: { operations: [] } }]);

    await chat.getState().send("Rewrite p2");
    const id = lastProposalId(chat);
    const doc = useDocumentStore.getState().document;
    useDocumentStore.setState({
      document: { ...doc, blocks: doc.blocks.map((b) => (b.id === "p2" ? { ...b, content: "Typed by hand." } : b)) },
    });
    const edited = useDocumentStore.getState().document;

    await chat.getState().applyProposal(id, true);
    expect(useDocumentStore.getState().document).toBe(edited);
    expect(useDocumentStore.getState().undoLog).toHaveLength(0);
    expect(mockSave).not.toHaveBeenCalled();
    expect(proposals().get(id)?.status).toBe("stale");

    // An empty-change reply creates no Proposal, so the stale one is not superseded by it; the
    // history still carries a "not applied" mark for it.
    await chat.getState().send("What now?");
    const mark = requests[1].history.find((h) => h.role === "assistant")!.text;
    expect(mark).toMatch(/\[Proposal (stale|discarded): the document was not changed by this message\.\]$/);
  });

  it("Apply on a superseded Proposal is refused and changes nothing", async () => {
    const { chat } = makeChat([addPara("p3", "One."), addPara("p4", "Two.")]);
    await chat.getState().send("first");
    const first = lastProposalId(chat);
    await chat.getState().send("second");
    const before = useDocumentStore.getState().document;

    await chat.getState().applyProposal(first);

    expect(useDocumentStore.getState().document).toBe(before);
    expect(mockSave).not.toHaveBeenCalled();
    expect(proposals().get(first)?.status).toBe("discarded");
  });
});
