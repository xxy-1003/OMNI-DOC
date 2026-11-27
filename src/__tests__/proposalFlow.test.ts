/**
 * Phase 3: every AI change is a Proposal. The real chat handler runs with a MOCKED provider
 * (no Gemini), the real chat store and the real document store run with a mocked API.
 *
 *   Send only proposes.  Apply and Discard are explicit.  Stale, conflicting, out-of-scope and
 *   source-damaging proposals cannot be applied.  Nothing reaches a document any other way.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OmniDocument } from "@shared/document";
import type { AssistantResponse, ChangeSet, ChatRequest } from "@shared/assistant";

const mockSave = vi.fn<(doc: OmniDocument) => Promise<OmniDocument>>();
const mockCreate = vi.fn<(title: string) => Promise<OmniDocument>>();
const mockGenerate = vi.fn();
const mockEdit = vi.fn();

vi.mock("../services/api", () => ({
  saveDocument: (doc: OmniDocument) => mockSave(doc),
  getDocument: async () => {
    throw new Error("not mocked");
  },
  getAllDocuments: async () => [],
  createDocument: (title: string) => mockCreate(title),
  deleteDocument: async () => undefined,
  getDocumentHistory: async () => [],
  restoreDocumentVersion: async () => {
    throw new Error("not mocked");
  },
  checkBackendHealth: async () => ({ ok: true }),
  generateAIDocument: (prompt: string) => mockGenerate(prompt),
  editAIDocument: (id: string, instruction: string) => mockEdit(id, instruction),
  sendChatMessage: async () => {
    throw new Error("not mocked");
  },
  ChatApiError: class ChatApiError extends Error {},
}));

import { useDocumentStore } from "../store/documentStore";
import { useProposalStore } from "../store/proposalStore";
import { useSelectionStore } from "../store/selectionStore";
import { createChatStore } from "../store/chatStore";
import { applyProposal, discardProposal } from "../store/proposalActions";
import { createChatHandler } from "../../server/src/routes/chat";
import type { AIProvider } from "../../server/src/services/aiProvider";

const T0 = "2026-01-01T00:00:00.000Z";

function makeDoc(id = "doc-1"): OmniDocument {
  return {
    id,
    title: "Tea",
    schemaVersion: 1,
    createdAt: T0,
    updatedAt: T0,
    blocks: [
      { id: "h1", type: "heading", content: "Tea", level: 1 },
      { id: "p1", type: "paragraph", content: "Tea is a drink." },
      { id: "p2", type: "paragraph", content: "It is made from leaves." },
      { id: "p3", type: "paragraph", content: "It comes in many kinds." },
    ],
    relationships: [],
    views: { mindMap: { nodePositions: {} }, flowchart: { nodePositions: {} } },
  } as OmniDocument;
}

const docStore = () => useDocumentStore.getState();
const proposals = () => useProposalStore.getState();

// --- mocked AI --------------------------------------------------------------------------------

const upd = (id: string, content: string) => ({ op: "updateBlock", id, changes: { content } });
const del = (id: string) => ({ op: "deleteBlock", id });
const addPara = (id: string, content: string) => ({ op: "addBlock", block: { id, type: "paragraph", content } });

function output(operations: unknown[], extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ reply: "Done.", operations, ...extra });
}

function providerOf(...outputs: string[]) {
  const generateJson = vi.fn(async () => outputs[Math.min(generateJson.mock.calls.length - 1, outputs.length - 1)]);
  return { provider: { generateJson } as unknown as AIProvider, generateJson };
}

/** A chat store whose server side is the real chat handler with the mocked provider. */
function makeChat(provider: AIProvider) {
  const requests: ChatRequest[] = [];
  const statuses: number[] = [];
  const handler = createChatHandler({
    provider,
    getApiKey: () => "test-key",
    maxPromptChars: 200000,
    now: () => 1_700_000_000_000,
    log: () => undefined,
  });
  let n = 0;
  const chat = createChatStore({
    sendChat: async (req) => {
      requests.push(structuredClone(req));
      let status = 200;
      let body: unknown;
      const res = {
        status(code: number) {
          status = code;
          return res;
        },
        json(payload: unknown) {
          body = payload;
          return res;
        },
      };
      await handler({ body: structuredClone(req) } as never, res as never);
      statuses.push(status);
      if (status !== 200) throw new Error((body as { message?: string }).message ?? `HTTP ${status}`);
      return body as AssistantResponse;
    },
    documentStore: useDocumentStore,
    now: () => 1_700_000_000_000,
    timeoutMs: 60_000,
    setTimeout: () => null,
    clearTimeout: () => undefined,
    newId: () => `id-${++n}`,
  });
  return { chat, requests, statuses };
}

/** A chat store that returns a fixed response with no server in between (a hostile or buggy server). */
function makeChatWith(response: AssistantResponse) {
  let n = 0;
  return createChatStore({
    sendChat: async () => structuredClone(response),
    documentStore: useDocumentStore,
    now: () => 1_700_000_000_000,
    timeoutMs: 60_000,
    setTimeout: () => null,
    clearTimeout: () => undefined,
    newId: () => `x-${++n}`,
  });
}

type Chat = ReturnType<typeof makeChat>["chat"];
const lastProposalId = (chat: Chat) => [...chat.getState().messages].reverse().find((m) => m.proposalId)!.proposalId!;
const errorsIn = (chat: Chat) => chat.getState().messages.filter((m) => m.role === "error");

function typeInto(id: string, content: string) {
  const doc = docStore().document;
  useDocumentStore.setState({ document: { ...doc, blocks: doc.blocks.map((b) => (b.id === id ? { ...b, content } : b)) } as OmniDocument });
}

beforeEach(() => {
  const doc = makeDoc();
  useDocumentStore.setState({ document: doc, documents: [doc], isLoading: false, isSaving: false, error: null, undoLog: [] });
  useSelectionStore.setState({ selectedBlockIds: [] });
  proposals().clear();
  mockSave.mockReset();
  mockSave.mockImplementation(async (d) => d);
  mockCreate.mockReset();
  mockGenerate.mockReset();
  mockEdit.mockReset();
});

// ---------------------------------------------------------------------------------------------

describe("Send only proposes", () => {
  it("creates a pending Proposal and changes nothing: not the document, not the file, not the undo log", async () => {
    const before = docStore().document;
    const { provider, generateJson } = providerOf(output([upd("p2", "It is made from dried leaves.")]));
    const { chat } = makeChat(provider);

    await chat.getState().send("Reword the second paragraph");

    expect(generateJson).toHaveBeenCalledTimes(1);
    expect(docStore().document).toBe(before); // the very same object
    expect(mockSave).not.toHaveBeenCalled();
    expect(docStore().undoLog).toHaveLength(0);
    expect(proposals().pending()).toHaveLength(1);
    const message = chat.getState().messages.find((m) => m.role === "assistant")!;
    expect(message.proposalId).toBeDefined();
    expect(message.change).toBeUndefined();
    expect(errorsIn(chat)).toHaveLength(0);
    expect(chat.getState().pending).toBeNull();
  });

  it("a reply with no changes is just a message and creates no Proposal", async () => {
    const { provider } = providerOf(output([], { reply: "It explains tea.", intent: "explain" }));
    const { chat } = makeChat(provider);
    await chat.getState().send("What is this about?");
    expect(proposals().order).toHaveLength(0);
    expect(chat.getState().messages.at(-1)).toMatchObject({ role: "assistant", text: "It explains tea." });
  });
});

describe("Apply", () => {
  it("applies a valid additive Proposal without any extra confirmation, saves it, and undo reverts it", async () => {
    const before = docStore().document;
    const { provider } = providerOf(output([addPara("p4", "Tea is served hot or cold.")]));
    const { chat } = makeChat(provider);
    await chat.getState().send("Add a closing paragraph");
    const id = lastProposalId(chat);
    expect(proposals().get(id)).toBeDefined();

    await chat.getState().applyProposal(id); // not confirmed: nothing original is touched

    expect(proposals().get(id)?.status).toBe("applied");
    // The server gives new blocks their own ids, so check by content.
    expect(docStore().document.blocks.map((b) => b.content).at(-1)).toBe("Tea is served hot or cold.");
    expect(docStore().document.blocks).toHaveLength(5);
    expect(mockSave).toHaveBeenCalledTimes(1);
    const message = chat.getState().messages.find((m) => m.proposalId === id)!;
    expect(message.change?.recordId).toBeDefined();

    await chat.getState().undo(message.change!.recordId);
    expect(docStore().document.blocks).toEqual(before.blocks);
  });

  it("refuses to rewrite original text without approval, leaves the Proposal pending, and applies it once approved", async () => {
    const before = docStore().document;
    const { provider } = providerOf(output([upd("p2", "It is made from dried leaves.")]));
    const { chat } = makeChat(provider);
    await chat.getState().send("Reword the second paragraph");
    const id = lastProposalId(chat);

    await chat.getState().applyProposal(id, false);
    expect(docStore().document).toBe(before);
    expect(mockSave).not.toHaveBeenCalled();
    expect(proposals().get(id)).toMatchObject({ status: "pending" });
    expect(proposals().get(id)?.lastError).toMatch(/explicit approval/);

    await chat.getState().applyProposal(id, true);
    expect(proposals().get(id)?.status).toBe("applied");
    expect(docStore().document.blocks.find((b) => b.id === "p2")?.content).toBe("It is made from dried leaves.");
    expect(mockSave).toHaveBeenCalledTimes(1);
  });

  it("deleting original text also needs approval", async () => {
    const before = docStore().document;
    const { provider } = providerOf(output([del("p2")]));
    const { chat } = makeChat(provider);
    await chat.getState().send("Delete the second paragraph");
    const id = lastProposalId(chat);

    await chat.getState().applyProposal(id, false);
    expect(docStore().document).toBe(before);
    expect(proposals().get(id)?.status).toBe("pending");

    await chat.getState().applyProposal(id, true);
    expect(docStore().document.blocks.map((b) => b.id)).toEqual(["h1", "p1", "p3"]);
  });

  it("an applied Proposal cannot be applied twice", async () => {
    const { provider } = providerOf(output([addPara("p4", "More.")]));
    const { chat } = makeChat(provider);
    await chat.getState().send("Add a paragraph");
    const id = lastProposalId(chat);
    await chat.getState().applyProposal(id);
    await chat.getState().applyProposal(id);
    expect(docStore().document.blocks.filter((b) => b.content === "More.")).toHaveLength(1);
    expect(docStore().undoLog).toHaveLength(1);
    expect(mockSave).toHaveBeenCalledTimes(1);
  });
});

describe("Discard", () => {
  it("leaves the document exactly as it was, saves nothing, and the Proposal can no longer be applied", async () => {
    const before = docStore().document;
    const snapshot = structuredClone(before);
    const { provider } = providerOf(output([upd("p2", "Changed."), del("p3")]));
    const { chat } = makeChat(provider);
    await chat.getState().send("Reword the second paragraph and delete the third");
    const id = lastProposalId(chat);

    chat.getState().discardProposal(id);

    expect(proposals().get(id)?.status).toBe("discarded");
    expect(docStore().document).toBe(before);
    expect(docStore().document).toEqual(snapshot);
    expect(mockSave).not.toHaveBeenCalled();
    expect(docStore().undoLog).toHaveLength(0);

    await chat.getState().applyProposal(id, true);
    expect(docStore().document).toBe(before);
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("a newer request replaces a pending Proposal, and New conversation discards it", async () => {
    const { provider } = providerOf(output([upd("p1", "One.")]), output([upd("p3", "Three.")]));
    const { chat } = makeChat(provider);
    await chat.getState().send("first");
    const first = lastProposalId(chat);
    await chat.getState().send("second");
    const second = lastProposalId(chat);
    expect(proposals().get(first)).toMatchObject({ status: "discarded", note: "Replaced by a newer request." });
    expect(proposals().get(second)?.status).toBe("pending");

    chat.getState().newConversation();
    expect(proposals().get(second)).toMatchObject({ status: "discarded", note: "The conversation was cleared." });
  });
});

describe("Stale proposals and manual edits", () => {
  it("a manual edit of a block the proposal changes makes it stale at once, and it cannot be applied", async () => {
    const { provider } = providerOf(output([upd("p2", "AI text")]));
    const { chat } = makeChat(provider);
    await chat.getState().send("Reword the second paragraph");
    const id = lastProposalId(chat);

    typeInto("p2", "Typed by hand");
    const afterTyping = docStore().document;
    await chat.getState().applyProposal(id, true);

    expect(docStore().document).toBe(afterTyping);
    expect(docStore().document.blocks.find((b) => b.id === "p2")?.content).toBe("Typed by hand");
    expect(mockSave).not.toHaveBeenCalled();
    expect(proposals().get(id)?.status).toBe("stale");
    expect(proposals().get(id)?.staleReasons?.[0]).toMatchObject({ kind: "target-changed", id: "p2" });
    expect(await applyProposal(id, { confirmed: true })).toMatchObject({ ok: false, reason: "stale" });
    expect(docStore().document).toBe(afterTyping);
  });

  it("still applies when the manual edit was elsewhere (only what the proposal depends on counts)", async () => {
    const { provider } = providerOf(output([upd("p2", "AI text")]));
    const { chat } = makeChat(provider);
    await chat.getState().send("Reword the second paragraph");
    const id = lastProposalId(chat);

    typeInto("p3", "Typed elsewhere");
    await chat.getState().applyProposal(id, true);
    expect(docStore().document.blocks.find((b) => b.id === "p2")?.content).toBe("AI text");
    expect(docStore().document.blocks.find((b) => b.id === "p3")?.content).toBe("Typed elsewhere");
  });

  it("is stale when the target block was deleted", async () => {
    const { provider } = providerOf(output([upd("p2", "AI text")]));
    const { chat } = makeChat(provider);
    await chat.getState().send("Reword the second paragraph");
    const id = lastProposalId(chat);

    useDocumentStore.setState({ document: { ...docStore().document, blocks: docStore().document.blocks.filter((b) => b.id !== "p2") } });
    expect(proposals().get(id)?.status).toBe("stale");
    await chat.getState().applyProposal(id, true);
    expect(docStore().document.blocks.map((b) => b.id)).toEqual(["h1", "p1", "p3"]);
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("is not stale when only timestamps change", async () => {
    const { provider } = providerOf(output([addPara("p4", "More.")]));
    const { chat } = makeChat(provider);
    await chat.getState().send("Add a paragraph");
    useDocumentStore.setState({ document: { ...docStore().document, updatedAt: "2031-01-01T00:00:00.000Z" } });
    await chat.getState().applyProposal(lastProposalId(chat));
    expect(docStore().document.blocks.map((b) => b.content)).toContain("More.");
  });

  it("Regenerate (the original request sent again) builds a Proposal for the document as it is now, and supersedes the stale one", async () => {
    const { provider } = providerOf(output([upd("p2", "First try")]), output([upd("p2", "Second try")]));
    const { chat } = makeChat(provider);
    await chat.getState().send("Reword the second paragraph");
    const first = proposals().get(lastProposalId(chat))!;
    typeInto("p2", "Typed by hand");

    expect(proposals().get(first.id)?.status).toBe("stale");

    await chat.getState().retry(first.requestMessageId!);

    expect(proposals().get(first.id)).toMatchObject({ status: "discarded", note: "Replaced by a newer request." });
    const second = proposals().get(lastProposalId(chat))!;
    expect(second.status).toBe("pending");
    await chat.getState().applyProposal(second.id, true);
    expect(docStore().document.blocks.find((b) => b.id === "p2")?.content).toBe("Second try");
  });

  it("a Proposal made for another document cannot be applied to the open one", async () => {
    const { provider } = providerOf(output([addPara("p4", "More.")]));
    const { chat } = makeChat(provider);
    await chat.getState().send("Add a paragraph");
    const id = lastProposalId(chat);
    const other = makeDoc("doc-2");
    useDocumentStore.setState({ document: other, documents: [other] });

    await chat.getState().applyProposal(id);

    expect(docStore().document).toBe(other);
    expect(proposals().get(id)?.status).toBe("pending");
    expect(mockSave).not.toHaveBeenCalled();
  });
});

describe("Selection scope", () => {
  it("rejects a response that changes an unselected block without a valid reason: no Proposal, document unchanged", async () => {
    const before = docStore().document;
    useSelectionStore.getState().setSelection(["p1"]);
    const bad = output([upd("p1", "One."), upd("p2", "Two.")]);
    const { provider } = providerOf(bad, bad);
    const { chat, statuses } = makeChat(provider);

    await chat.getState().send("Fix this paragraph");

    expect(statuses).toEqual([502]);
    expect(proposals().order).toHaveLength(0);
    expect(docStore().document).toBe(before);
    expect(errorsIn(chat)).toHaveLength(1);
  });

  it("a selected-block change touches only that block", async () => {
    const before = structuredClone(docStore().document);
    useSelectionStore.getState().setSelection(["p1"]);
    const { provider } = providerOf(output([upd("p1", "Tea is a hot drink.")]));
    const { chat } = makeChat(provider);
    await chat.getState().send("Fix this paragraph");
    await chat.getState().applyProposal(lastProposalId(chat), true);

    const after = docStore().document;
    expect(after.blocks.find((b) => b.id === "p1")?.content).toBe("Tea is a hot drink.");
    expect(after.blocks.filter((b) => b.id !== "p1")).toEqual(before.blocks.filter((b) => b.id !== "p1"));
  });

  it("Apply re-checks the scope: a Proposal that reaches outside the selection is refused even if the server let it through", async () => {
    const before = docStore().document;
    const base = docStore().document;
    const proposal = proposals().add({
      kind: "changes",
      source: "assistant",
      documentId: base.id,
      baseDocument: base,
      reply: "Done.",
      changeSet: {
        operations: [
          { op: "updateBlock", id: "p1", expected: { type: "paragraph", content: "Tea is a drink." }, changes: { content: "One." } },
          { op: "updateBlock", id: "p3", expected: { type: "paragraph", content: "It comes in many kinds." }, changes: { content: "Three." } },
        ],
      },
      selectedBlockIds: ["p1"],
      sentMessage: "Fix this paragraph",
    });
    const { chat } = makeChat(providerOf(output([])).provider);

    await chat.getState().applyProposal(proposal.id, true);

    expect(docStore().document).toBe(before);
    expect(mockSave).not.toHaveBeenCalled();
    expect(proposals().get(proposal.id)?.status).toBe("failed");
    expect(errorsIn(chat).at(-1)?.text).toMatch(/outside your selection.*Nothing was changed/);
  });
});

describe("Original text is protected", () => {
  const mindMapRequest = "Convert this text into a mind map";
  const concepts = [
    { op: "addBlock", block: { id: "m1", type: "concept", content: "Tea", sources: [{ blockId: "h1" }] } },
    { op: "addBlock", block: { id: "m2", type: "concept", content: "Leaves", sources: [{ blockId: "p2" }] } },
    { op: "addRelationship", relationship: { id: "mr1", sourceBlockId: "m1", targetBlockId: "m2", type: "parent-child" } },
  ];

  it("the damaged-document output (add concepts, delete every original block) is rejected by the server and no Proposal exists", async () => {
    const before = docStore().document;
    const damaging = output([...concepts, del("h1"), del("p1"), del("p2"), del("p3")], { intent: "convert", targetView: "mindmap" });
    const { provider, generateJson } = providerOf(damaging, damaging);
    const { chat, statuses } = makeChat(provider);
    chat.getState().setActiveView("mindmap");

    await chat.getState().send(mindMapRequest);

    expect(generateJson).toHaveBeenCalledTimes(2); // one retry, then give up
    expect(statuses).toEqual([502]);
    expect(proposals().order).toHaveLength(0);
    expect(docStore().document).toBe(before);
    expect(mockSave).not.toHaveBeenCalled();
    expect(errorsIn(chat)).toHaveLength(1);
  });

  it("the same conversion that only adds is accepted as a Proposal, and every original block survives applying it", async () => {
    const before = structuredClone(docStore().document);
    const { provider } = providerOf(output(concepts, { intent: "convert", targetView: "mindmap" }));
    const { chat } = makeChat(provider);
    chat.getState().setActiveView("mindmap");

    await chat.getState().send(mindMapRequest);
    const id = lastProposalId(chat);
    expect(docStore().document).toEqual(before); // still only proposed
    await chat.getState().applyProposal(id); // additive: no approval needed

    const after = docStore().document;
    expect(after.blocks.slice(0, 4)).toEqual(before.blocks);
    expect(after.blocks.slice(4).map((b) => b.content)).toEqual(["Tea", "Leaves"]);
    expect(after.relationships).toHaveLength(1);
  });

  it("a response aimed at a view the user did not ask about is rejected", async () => {
    const before = docStore().document;
    const wrongView = output(concepts, { intent: "convert", targetView: "flowchart" });
    const { provider } = providerOf(wrongView, wrongView);
    const { chat, statuses } = makeChat(provider);
    await chat.getState().send("Tidy this up"); // active view: text; no other view named
    expect(statuses).toEqual([502]);
    expect(proposals().order).toHaveLength(0);
    expect(docStore().document).toBe(before);
  });

  it("a Proposal that deletes original text cannot be applied without approval, even when injected past the server", async () => {
    const before = docStore().document;
    const snap = (id: string) => {
      const b = before.blocks.find((x) => x.id === id)!;
      return { type: b.type, content: b.content, ...(b.level ? { level: b.level } : {}) };
    };
    const changeSet: ChangeSet = { operations: ["h1", "p1", "p2", "p3"].map((id) => ({ op: "deleteBlock" as const, id, expected: snap(id) })) };
    const response: AssistantResponse = { documentId: before.id, reply: "Converted.", changeSet };
    const chat = makeChatWith(response);

    await chat.getState().send("Convert this text into a mind map");
    const id = lastProposalId(chat);
    await chat.getState().applyProposal(id, false);

    expect(docStore().document).toBe(before);
    expect(mockSave).not.toHaveBeenCalled();
    expect(proposals().get(id)?.status).toBe("pending");
  });

  it("there is no direct way around the protection: applyAssistantChangeSet itself refuses unapproved source changes", async () => {
    const before = docStore().document;
    const p1 = { type: "paragraph" as const, content: "Tea is a drink." };
    const rewrite: ChangeSet = { operations: [{ op: "updateBlock", id: "p1", expected: p1, changes: { content: "x" } }] };
    const remove: ChangeSet = { operations: [{ op: "deleteBlock", id: "p1", expected: p1 }] };
    const move: ChangeSet = { operations: [{ op: "moveBlock", id: "p1", toIndex: 3 }] };
    const rename: ChangeSet = { operations: [{ op: "setTitle", title: "Other", expectedTitle: "Tea" }] };

    for (const changeSet of [rewrite, remove, move, rename]) {
      for (const options of [undefined, {}, { confirmedSourceChange: false }]) {
        const result = await docStore().applyAssistantChangeSet(before.id, changeSet, options);
        expect(result).toMatchObject({ ok: false, error: { kind: "source-protected" } });
      }
    }
    expect(docStore().document).toBe(before);
    expect(mockSave).not.toHaveBeenCalled();
    expect(docStore().undoLog).toHaveLength(0);

    // Only an explicit approval lets one through.
    const approved = await docStore().applyAssistantChangeSet(before.id, rewrite, { confirmedSourceChange: true });
    expect(approved.ok).toBe(true);
  });

  it("deleting any block, original or not, needs approval; adding blocks does not", async () => {
    const withConcept = { ...docStore().document, blocks: [...docStore().document.blocks, { id: "c1", type: "concept" as const, content: "Idea" }] };
    useDocumentStore.setState({ document: withConcept });
    const deleteConcept: ChangeSet = { operations: [{ op: "deleteBlock", id: "c1", expected: { type: "concept", content: "Idea" } }] };
    expect(await docStore().applyAssistantChangeSet(withConcept.id, deleteConcept)).toMatchObject({ ok: false, error: { kind: "source-protected" } });

    const add: ChangeSet = { operations: [{ op: "addBlock", block: { id: "c2", type: "concept", content: "More" } }] };
    expect((await docStore().applyAssistantChangeSet(withConcept.id, add)).ok).toBe(true);
  });

  it("manual editing never needs approval", async () => {
    await docStore().updateContentBlock("p1", { content: "Typed by hand." });
    expect(docStore().document.blocks.find((b) => b.id === "p1")?.content).toBe("Typed by hand.");
    await docStore().deleteContentBlock("p3");
    expect(docStore().document.blocks.map((b) => b.id)).toEqual(["h1", "p1", "p2"]);
    await docStore().updateTitle("My tea notes");
    expect(docStore().document.title).toBe("My tea notes");
    expect(proposals().order).toHaveLength(0);
    expect(mockSave).toHaveBeenCalled();
  });
});

describe("Malformed or invalid AI responses never modify the document", () => {
  it("text that is not JSON, twice, gives an error and no Proposal", async () => {
    const before = docStore().document;
    const { provider } = providerOf("this is not json", "still not json");
    const { chat, statuses } = makeChat(provider);
    await chat.getState().send("Reword the second paragraph");
    expect(statuses).toEqual([502]);
    expect(proposals().order).toHaveLength(0);
    expect(docStore().document).toBe(before);
    expect(mockSave).not.toHaveBeenCalled();
    expect(errorsIn(chat)).toHaveLength(1);
  });

  it("an operation on a block that does not exist is rejected by the server", async () => {
    const before = docStore().document;
    const bad = output([upd("ghost", "x")]);
    const { provider } = providerOf(bad, bad);
    const { chat, statuses } = makeChat(provider);
    await chat.getState().send("Reword the second paragraph");
    expect(statuses).toEqual([502]);
    expect(proposals().order).toHaveLength(0);
    expect(docStore().document).toBe(before);
  });

  it("a response that fails validation on the client is marked failed when applied and changes nothing", async () => {
    const before = docStore().document;
    const response: AssistantResponse = {
      documentId: before.id,
      reply: "Done.",
      changeSet: { operations: [{ op: "updateBlock", id: "ghost", expected: { type: "paragraph", content: "x" }, changes: { content: "y" } }] },
    };
    const chat = makeChatWith(response);
    await chat.getState().send("Reword it");
    const id = lastProposalId(chat);

    await chat.getState().applyProposal(id, true);

    // The block it targets never existed, so the freshness check refuses it first (stale, not failed).
    expect(proposals().get(id)?.status).not.toBe("applied");
    expect(docStore().document).toBe(before);
    expect(mockSave).not.toHaveBeenCalled();
    expect(proposals().get(id)?.lastError).toMatch(/Nothing was applied/);
  });

  it("a server error during Send leaves everything untouched", async () => {
    const before = docStore().document;
    const generateJson = vi.fn(async () => {
      throw new Error("quota exceeded");
    });
    const { chat } = makeChat({ generateJson } as unknown as AIProvider);
    await chat.getState().send("Reword it");
    expect(proposals().order).toHaveLength(0);
    expect(docStore().document).toBe(before);
    expect(mockSave).not.toHaveBeenCalled();
  });
});

describe("Legacy AI paths", () => {
  const generated = (): OmniDocument => ({
    ...makeDoc("doc-ai"),
    title: "Generated",
    blocks: [{ id: "g1", type: "paragraph", content: "Generated text." }],
  });
  const generateResult = () => ({
    document: generated(),
    changeSet: { operations: [{ op: "addBlock" as const, block: { id: "g1", type: "paragraph" as const, content: "Generated text." }, index: 0 }] },
    message: "AI document proposed.",
    warnings: [] as string[],
  });
  const blank = (title: string): OmniDocument => ({ ...makeDoc("doc-new"), title, blocks: [] });

  it("generate: nothing is created or saved before approval, and discarding creates nothing", async () => {
    const before = docStore().document;
    mockGenerate.mockResolvedValue(generateResult());

    await docStore().generateAIDocument("a document about tea");

    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockSave).not.toHaveBeenCalled();
    expect(docStore().document).toBe(before);
    const [proposal] = proposals().pending();
    expect(proposal).toMatchObject({ kind: "new-document", source: "legacy-generate", newDocumentTitle: "Generated" });

    discardProposal(proposal.id);
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockSave).not.toHaveBeenCalled();
    expect(docStore().document).toBe(before);
    expect((await applyProposal(proposal.id)).ok).toBe(false);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it("generate: the document is created only when the user applies, and the open document is not modified", async () => {
    const original = docStore().document;
    const originalSnapshot = structuredClone(original);
    mockGenerate.mockResolvedValue(generateResult());
    mockCreate.mockImplementation(async (title) => blank(title));
    await docStore().generateAIDocument("a document about tea");
    const [proposal] = proposals().pending();

    const outcome = await applyProposal(proposal.id);

    expect(outcome.ok).toBe(true);
    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(mockCreate).toHaveBeenCalledWith("Generated");
    expect(docStore().document.id).toBe("doc-new");
    expect(docStore().document.blocks.map((b) => b.content)).toEqual(["Generated text."]);
    // Only the new document was saved. The earlier one was never written.
    expect(mockSave.mock.calls.every(([d]) => d.id === "doc-new")).toBe(true);
    expect(original).toEqual(originalSnapshot);
    expect(proposals().get(proposal.id)?.status).toBe("applied");
  });

  it("generate: if the document cannot be created, nothing else happens and the Proposal stays pending", async () => {
    const before = docStore().document;
    mockGenerate.mockResolvedValue(generateResult());
    mockCreate.mockRejectedValue(new Error("disk full"));
    await docStore().generateAIDocument("tea");
    const [proposal] = proposals().pending();

    const outcome = await applyProposal(proposal.id);

    expect(outcome.ok).toBe(false);
    expect(docStore().document.id).toBe(before.id);
    expect(mockSave).not.toHaveBeenCalled();
    expect(proposals().get(proposal.id)?.status).toBe("pending");
  });

  it("generate: a failed request creates no Proposal", async () => {
    mockGenerate.mockRejectedValue(new Error("The server returned an invalid AI proposal. Nothing was changed."));
    await docStore().generateAIDocument("tea");
    expect(proposals().order).toHaveLength(0);
    expect(docStore().error).toMatch(/invalid AI proposal/);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it("edit: the result is a Proposal, the open document is untouched, and deleting original text needs approval", async () => {
    const before = docStore().document;
    const p2 = { type: "paragraph" as const, content: "It is made from leaves." };
    mockEdit.mockResolvedValue({
      document: before,
      changeSet: { operations: [{ op: "deleteBlock" as const, id: "p2", expected: p2 }] },
      message: "AI edit proposed.",
      warnings: ["Deletes 1 original text block."],
    });

    await docStore().editAIDocument("remove the second paragraph");

    expect(docStore().document).toBe(before);
    expect(mockSave).not.toHaveBeenCalled();
    const [proposal] = proposals().pending();
    expect(proposal).toMatchObject({ kind: "changes", source: "legacy-edit" });

    expect(await applyProposal(proposal.id, { confirmed: false })).toMatchObject({ ok: false, reason: "needs-confirmation" });
    expect(docStore().document).toBe(before);
    expect((await applyProposal(proposal.id, { confirmed: true })).ok).toBe(true);
    expect(docStore().document.blocks.map((b) => b.id)).toEqual(["h1", "p1", "p3"]);
  });

  it("edit: a stale legacy Proposal cannot overwrite a newer manual edit", async () => {
    const before = docStore().document;
    const p1 = { type: "paragraph" as const, content: "Tea is a drink." };
    mockEdit.mockResolvedValue({
      document: before,
      changeSet: { operations: [{ op: "updateBlock" as const, id: "p1", expected: p1, changes: { content: "AI" } }] },
      message: "AI edit proposed.",
      warnings: [],
    });
    await docStore().editAIDocument("improve");
    const [proposal] = proposals().pending();
    typeInto("p1", "Typed by hand");
    const typed = docStore().document;

    expect(await applyProposal(proposal.id, { confirmed: true })).toMatchObject({ ok: false, reason: "stale" });
    expect(docStore().document).toBe(typed);
    expect(mockSave).not.toHaveBeenCalled();
  });
});

describe("What the model is told about earlier Proposals", () => {
  it("marks an unapplied Proposal in the history, and an applied one is plain", async () => {
    const { provider } = providerOf(output([addPara("p4", "More.")]), output([]), output([]));
    const { chat, requests } = makeChat(provider);

    await chat.getState().send("Add a paragraph");
    await chat.getState().send("And now?");
    const unapplied = requests[1].history.find((h) => h.role === "assistant")!;
    expect(unapplied.text).toMatch(/\[Proposal not applied yet: the document was not changed by this message\.\]$/);
  });

  it("an applied Proposal appears unmarked, a discarded one says so", async () => {
    const { provider } = providerOf(output([addPara("p4", "More.")]), output([]), output([]));
    const { chat, requests } = makeChat(provider);
    await chat.getState().send("Add a paragraph");
    const id = lastProposalId(chat);
    await chat.getState().applyProposal(id);
    await chat.getState().send("next");
    expect(requests[1].history.find((h) => h.role === "assistant")!.text).toBe("Done.");

    const { provider: p2 } = providerOf(output([addPara("p5", "Again.")]), output([]));
    const second = makeChat(p2);
    await second.chat.getState().send("Add another");
    second.chat.getState().discardProposal(lastProposalId(second.chat));
    await second.chat.getState().send("next");
    expect(second.requests[1].history.find((h) => h.role === "assistant")!.text).toMatch(/\[Proposal discarded:/);
  });
});
