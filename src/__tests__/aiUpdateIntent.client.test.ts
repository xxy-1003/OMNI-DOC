/**
 * T6.13 (client): the update intent is sent only from an explicit action, the result is a normal chat
 * Proposal with the freshness snapshot, and `generatedHash` is set only by a successful apply.
 * No server, no network. Requirements NR6.16, NR4.4, NR4.6, NR14.13.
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

import { hashValue } from "../core/document/hash";
import { useDocumentStore } from "../store/documentStore";
import { useProposalStore } from "../store/proposalStore";
import { useSelectionStore } from "../store/selectionStore";
import { createChatStore } from "../store/chatStore";
import { updateAllUneditedWithAI, updateBlocksFromText } from "../store/aiUpdateActions";

const T0 = "2026-01-01T00:00:00.000Z";
const ITEM_PM = "Use a password manager to store unique passwords";
const ITEM_MFA = "Enable multi-factor authentication on every account";

const makeDoc = (): OmniDocument =>
  ({
    id: "doc-1",
    title: "Account Security",
    schemaVersion: 1,
    createdAt: T0,
    updatedAt: T0,
    blocks: [
      { id: "l1", type: "list", content: [ITEM_MFA, ITEM_PM], ordered: false },
      {
        id: "c1",
        type: "concept",
        content: "Password manager (my edit)",
        origin: {
          method: "ai",
          refs: [{ kind: "item", blockId: "l1", text: ITEM_PM, aligned: ITEM_PM, occurrence: 0 }],
          generatedHash: hashValue("Password manager"),
        },
      },
      {
        id: "c2",
        type: "concept",
        content: "Multi-factor",
        origin: {
          method: "rule",
          refs: [{ kind: "item", blockId: "l1", text: ITEM_MFA, aligned: ITEM_MFA, occurrence: 0 }],
          generatedHash: hashValue("Multi-factor"),
        },
      },
    ],
    relationships: [],
    views: { mindMap: { nodePositions: {} }, flowchart: { nodePositions: {} } },
  }) as OmniDocument;

const NEW_CONTENT = "Use a password manager";

/** What the server returns for an accepted update: origin bookkeeping computed from the final content. */
const updateResponse = (over: Partial<AssistantResponse> = {}): AssistantResponse =>
  ({
    documentId: "doc-1",
    reply: "Updated.",
    intent: "update",
    updateBlockIds: ["c1"],
    targetView: "mindmap",
    changeSet: {
      operations: [
        {
          op: "updateBlock",
          id: "c1",
          expected: { type: "concept", content: "Password manager (my edit)", origin: makeDoc().blocks[1].origin },
          changes: {
            content: NEW_CONTENT,
            origin: {
              method: "ai",
              refs: [{ kind: "item", blockId: "l1", text: ITEM_PM, aligned: ITEM_PM, occurrence: 0 }],
              generatedHash: hashValue(NEW_CONTENT),
            },
          },
        },
      ],
    },
    ...over,
  }) as unknown as AssistantResponse;

function makeChat(response: AssistantResponse | (() => AssistantResponse)) {
  const requests: ChatRequest[] = [];
  let n = 0;
  const chat = createChatStore({
    sendChat: async (req) => {
      requests.push(structuredClone(req));
      return structuredClone(typeof response === "function" ? response() : response);
    },
    documentStore: useDocumentStore,
    now: () => 1_700_000_000_000,
    timeoutMs: 60_000,
    setTimeout: () => null,
    clearTimeout: () => undefined,
    newId: () => `id-${++n}`,
  });
  return { chat, requests, deps: { chat, documentStore: useDocumentStore } };
}

const proposals = () => useProposalStore.getState();
const block = (id: string) => useDocumentStore.getState().document.blocks.find((b) => b.id === id)!;
const lastProposalId = (chat: ReturnType<typeof makeChat>["chat"]) =>
  [...chat.getState().messages].reverse().find((m) => m.proposalId)!.proposalId!;

beforeEach(() => {
  useDocumentStore.setState({ document: makeDoc(), undoLog: [], isLoading: false });
  useSelectionStore.setState({ selectedBlockIds: [] });
  proposals().clear();
  mockSave.mockReset();
  mockSave.mockImplementation(async (d) => d);
});

describe("NR14.13: a chat message never sends the update intent", () => {
  it("'update the mind map' without a selection sends no update intent and no updateBlockIds", async () => {
    const { chat, requests } = makeChat({ documentId: "doc-1", reply: "Which block?", changeSet: { operations: [] } } as AssistantResponse);
    await chat.getState().send("update the mind map");
    expect(requests).toHaveLength(1);
    expect(requests[0].intent).toBeUndefined();
    expect(requests[0].updateBlockIds).toBeUndefined();
    expect(requests[0].selectedContext).toBeUndefined();
  });

  it("even with a selection of derived blocks, a chat message sends no update intent", async () => {
    useSelectionStore.setState({ selectedBlockIds: ["c1"] });
    const { chat, requests } = makeChat({ documentId: "doc-1", reply: "ok", changeSet: { operations: [] } } as AssistantResponse);
    chat.getState().setActiveView("mindmap");
    await chat.getState().send("update this");
    expect(requests[0].intent).toBeUndefined();
    expect(requests[0].updateBlockIds).toBeUndefined();
  });

  it("an update answer to a chat message is refused: no Proposal is created", async () => {
    const { chat } = makeChat(updateResponse());
    await chat.getState().send("update the mind map");
    expect(proposals().pending()).toHaveLength(0);
    expect(chat.getState().messages.some((m) => m.role === "error")).toBe(true);
    expect(block("c1").content).toBe("Password manager (my edit)");
  });
});

describe("explicit update action", () => {
  it("sends intent update with updateBlockIds and no selection; the result is a chat Proposal with the freshness snapshot", async () => {
    const { chat, requests, deps } = makeChat(updateResponse());
    chat.getState().setActiveView("mindmap");
    const outcome = await updateBlocksFromText(["c1"], deps);
    expect(outcome.sent).toBe(true);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ intent: "update", updateBlockIds: ["c1"], view: "mindmap" });
    expect(requests[0].selectedContext).toBeUndefined();

    const proposal = proposals().get(lastProposalId(chat))!;
    expect(proposal).toMatchObject({ kind: "changes", source: "assistant", intent: "update", status: "pending" });
    expect(proposal.freshness.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "block", blockId: "c1", role: "derived" }),
        expect.objectContaining({ kind: "ref", blockId: "c1" }),
      ]),
    );
    // Nothing is applied by receiving the response.
    expect(block("c1").content).toBe("Password manager (my edit)");
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("applying sets generatedHash from the final content, and the block reads as in sync", async () => {
    const { chat, deps } = makeChat(updateResponse());
    chat.getState().setActiveView("mindmap");
    await updateBlocksFromText(["c1"], deps);
    const id = lastProposalId(chat);
    // The block was edited by hand, so overwriting it needs the second confirmation (NR5.3).
    await chat.getState().applyProposal(id);
    expect(proposals().get(id)?.status).toBe("pending");
    expect(block("c1").origin?.generatedHash).toBe(hashValue("Password manager"));
    await chat.getState().applyProposal(id, true);
    expect(proposals().get(id)?.status).toBe("applied");
    const applied = block("c1");
    expect(applied.content).toBe(NEW_CONTENT);
    expect(applied.origin?.generatedHash).toBe(hashValue(NEW_CONTENT));
    expect(applied.origin?.method).toBe("ai");
  });

  it("a discarded Proposal leaves content and generatedHash as they were", async () => {
    const { chat, deps } = makeChat(updateResponse());
    chat.getState().setActiveView("mindmap");
    await updateBlocksFromText(["c1"], deps);
    chat.getState().discardProposal(lastProposalId(chat));
    expect(block("c1").content).toBe("Password manager (my edit)");
    expect(block("c1").origin?.generatedHash).toBe(hashValue("Password manager"));
  });

  it("a stale Proposal (the derived block was edited) is not applied and generatedHash does not change", async () => {
    const { chat, deps } = makeChat(updateResponse());
    chat.getState().setActiveView("mindmap");
    await updateBlocksFromText(["c1"], deps);
    const id = lastProposalId(chat);
    useDocumentStore.setState((s) => ({
      document: { ...s.document, blocks: s.document.blocks.map((b) => (b.id === "c1" ? { ...b, content: "Edited again" } : b)) },
    }));
    await chat.getState().applyProposal(id, true);
    expect(proposals().get(id)?.status).not.toBe("applied");
    expect(block("c1").content).toBe("Edited again");
    expect(block("c1").origin?.generatedHash).toBe(hashValue("Password manager"));
  });

  it("a stale Proposal (the source changed) is not applied", async () => {
    const { chat, deps } = makeChat(updateResponse());
    chat.getState().setActiveView("mindmap");
    await updateBlocksFromText(["c1"], deps);
    const id = lastProposalId(chat);
    useDocumentStore.setState((s) => ({
      document: { ...s.document, blocks: s.document.blocks.map((b) => (b.id === "l1" ? { ...b, content: [ITEM_MFA, "Use a vault"] } : b)) },
    }));
    await chat.getState().applyProposal(id, true);
    expect(proposals().get(id)?.status).not.toBe("applied");
    expect(block("c1").content).toBe("Password manager (my edit)");
    expect(block("c1").origin?.generatedHash).toBe(hashValue("Password manager"));
  });

  it("sends nothing for a rule-built block, a block without origin, or no ids", async () => {
    const { chat, requests, deps } = makeChat(updateResponse());
    chat.getState().setActiveView("mindmap");
    expect((await updateBlocksFromText(["c2"], deps)).sent).toBe(false);
    expect((await updateBlocksFromText(["l1"], deps)).sent).toBe(false);
    expect((await updateBlocksFromText([], deps)).sent).toBe(false);
    expect(requests).toHaveLength(0);
  });

  it("'Update all unedited' sends no block that was edited", async () => {
    const { chat, requests, deps } = makeChat(updateResponse());
    chat.getState().setActiveView("mindmap");
    // c1 is edited, c2 is rule-built: nothing for the AI.
    const outcome = await updateAllUneditedWithAI("mindmap", deps);
    expect(outcome.sent).toBe(false);
    expect(requests).toHaveLength(0);
  });

  it("refuses a response with any operation other than updateBlock on a chosen block", async () => {
    const bad = updateResponse();
    bad.changeSet.operations.push({ op: "addBlock", block: { id: "x", type: "concept", content: "Extra" } } as never);
    const { chat, deps } = makeChat(bad);
    chat.getState().setActiveView("mindmap");
    await updateBlocksFromText(["c1"], deps);
    expect(proposals().pending()).toHaveLength(0);
    expect(chat.getState().messages.some((m) => m.role === "error")).toBe(true);
  });

  it("refuses a response whose recorded baseline does not match its content", async () => {
    const bad = updateResponse();
    const op = bad.changeSet.operations[0] as unknown as { changes: { origin: { generatedHash: string } } };
    op.changes.origin.generatedHash = "wrong";
    const { chat, deps } = makeChat(bad);
    chat.getState().setActiveView("mindmap");
    await updateBlocksFromText(["c1"], deps);
    expect(proposals().pending()).toHaveLength(0);
  });

  it("retrying a failed update repeats the update request", async () => {
    let calls = 0;
    const { chat, requests, deps } = makeChat(() => {
      calls += 1;
      if (calls === 1) throw new Error("boom");
      return updateResponse();
    });
    chat.getState().setActiveView("mindmap");
    await updateBlocksFromText(["c1"], deps);
    const error = chat.getState().messages.find((m) => m.role === "error")!;
    await chat.getState().retry(error.id);
    expect(requests[1]).toMatchObject({ intent: "update", updateBlockIds: ["c1"] });
    expect(proposals().pending()).toHaveLength(1);
  });
});

describe("update of a source-drifted block: server-written refs", () => {
  const DRIFTED_PM = "Use a password manager to store unique passwords safely";
  const drift = () =>
    useDocumentStore.setState((s) => ({
      document: { ...s.document, blocks: s.document.blocks.map((b) => (b.id === "l1" ? { ...b, content: [ITEM_MFA, DRIFTED_PM] } : b)) },
    }));
  const refreshed = () => {
    const r = updateResponse();
    const op = r.changeSet.operations[0] as unknown as { changes: { origin: { refs: unknown[] } } };
    op.changes.origin.refs = [{ kind: "item", blockId: "l1", text: DRIFTED_PM, aligned: DRIFTED_PM, occurrence: 0 }];
    return r;
  };

  it("accepts refreshed refs, applies them with generatedHash, and undo restores the old block", async () => {
    drift();
    const { chat, deps } = makeChat(refreshed());
    chat.getState().setActiveView("mindmap");
    await updateBlocksFromText(["c1"], deps);
    const id = lastProposalId(chat);
    expect(proposals().get(id)?.status).toBe("pending");
    // The snapshot still guards the source block and the derived block.
    expect(proposals().get(id)!.freshness.items).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "block", role: "source" }), expect.objectContaining({ kind: "block", blockId: "c1" })]),
    );
    await chat.getState().applyProposal(id, true);
    expect(proposals().get(id)?.status).toBe("applied");
    expect(block("c1").origin?.refs[0]).toMatchObject({ text: DRIFTED_PM, aligned: DRIFTED_PM });
    expect(block("c1").origin?.generatedHash).toBe(hashValue(NEW_CONTENT));
    await chat.getState().undo();
    expect(block("c1").content).toBe("Password manager (my edit)");
    expect(block("c1").origin?.refs[0]).toMatchObject({ text: ITEM_PM });
  });

  it("refuses a response that kept the old refs for a drifted block", async () => {
    drift();
    const { chat, deps } = makeChat(updateResponse());
    chat.getState().setActiveView("mindmap");
    await updateBlocksFromText(["c1"], deps);
    expect(proposals().pending()).toHaveLength(0);
    expect(chat.getState().messages.some((m) => m.role === "error")).toBe(true);
  });

  it("a later source change makes the Proposal stale", async () => {
    drift();
    const { chat, deps } = makeChat(refreshed());
    chat.getState().setActiveView("mindmap");
    await updateBlocksFromText(["c1"], deps);
    const id = lastProposalId(chat);
    useDocumentStore.setState((s) => ({
      document: { ...s.document, blocks: s.document.blocks.map((b) => (b.id === "l1" ? { ...b, content: [ITEM_MFA, "Something else"] } : b)) },
    }));
    await chat.getState().applyProposal(id, true);
    expect(proposals().get(id)?.status).not.toBe("applied");
    expect(block("c1").origin?.generatedHash).toBe(hashValue("Password manager"));
  });
});
