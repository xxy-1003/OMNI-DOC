/**
 * T3.10 [VERIFY], NR1: the damaged-conversion scenario, on a hand-written fixture only.
 *
 * Model output that adds concepts AND deletes the original text must be:
 *   - rejected by the server pipeline (mock provider, one retry, HTTP 502, no Proposal / Change_Set), and
 *   - refused by the client (applyProposal / applyAssistantChangeSet) leaving the document,
 *     the saved file and the undo log unchanged.
 * No stored document, no server/data, no network, no Gemini.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OmniDocument } from "@shared/document";
import type { AssistantResponse, ChangeSet, ChatRequest } from "@shared/assistant";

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
import { applyProposal } from "../store/proposalActions";
import { createChatHandler } from "../../server/src/routes/chat";
import type { AIProvider } from "../../server/src/services/aiProvider";

/** The hand-written fixture, plus the original text a damaging conversion would have deleted. */
function loadDoc(): OmniDocument {
  const raw = readFileSync(resolve(__dirname, "../../fixtures/sandbox/damaged-conversion.json"), "utf8");
  const fixture = JSON.parse(raw) as OmniDocument;
  return {
    ...fixture,
    blocks: [
      { id: "orig-h", type: "heading", content: "Benefits of AI", level: 1 },
      { id: "orig-p1", type: "paragraph", content: "AI personalizes learning." },
      { id: "orig-p2", type: "paragraph", content: "AI automates grading." },
      ...fixture.blocks,
    ],
  } as OmniDocument;
}

const ORIGINAL_IDS = ["orig-h", "orig-p1", "orig-p2"];
const docStore = () => useDocumentStore.getState();
const proposals = () => useProposalStore.getState();

const newConcepts = [
  { op: "addBlock", block: { id: "n1", type: "concept", content: "AI", sources: [{ blockId: "orig-h" }] } },
  { op: "addBlock", block: { id: "n2", type: "concept", content: "Grading", sources: [{ blockId: "orig-p2" }] } },
  { op: "addRelationship", relationship: { id: "nr1", sourceBlockId: "n1", targetBlockId: "n2", type: "parent-child" } },
];
const deleteOriginals = ORIGINAL_IDS.map((id) => ({ op: "deleteBlock", id }));
const damaging = () =>
  JSON.stringify({ reply: "Converted.", operations: [...newConcepts, ...deleteOriginals], intent: "convert", targetView: "mindmap" });

function makeChat(provider: AIProvider) {
  const statuses: number[] = [];
  const requests: ChatRequest[] = [];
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
  return { chat, statuses, requests };
}

beforeEach(() => {
  const doc = loadDoc();
  useDocumentStore.setState({ document: doc, documents: [doc], isLoading: false, isSaving: false, error: null, undoLog: [] });
  useSelectionStore.setState({ selectedBlockIds: [] });
  proposals().clear();
  mockSave.mockReset();
  mockSave.mockImplementation(async (d) => d);
});

describe("T3.10 damaged-conversion scenario (NR1)", () => {
  it("the fixture is hand-written and has the damaged shape (concepts present, original text absent)", () => {
    const fixture = JSON.parse(readFileSync(resolve(__dirname, "../../fixtures/sandbox/damaged-conversion.json"), "utf8")) as OmniDocument;
    expect(fixture.id).toBe("fixture-damaged-conversion");
    expect(fixture.blocks.filter((b) => b.type === "concept").length).toBeGreaterThan(0);
    expect(fixture.blocks.filter((b) => b.type === "paragraph")).toHaveLength(0);
  });

  it("server: add concepts + delete originals is rejected (retry once, 502, no Change_Set, nothing changed)", async () => {
    const before = docStore().document;
    const generateJson = vi.fn(async () => damaging());
    const { chat, statuses } = makeChat({ generateJson } as unknown as AIProvider);
    chat.getState().setActiveView("mindmap");

    await chat.getState().send("Convert this text into a mind map");

    expect(generateJson).toHaveBeenCalledTimes(2);
    expect(statuses).toEqual([502]);
    expect(proposals().order).toHaveLength(0);
    expect(docStore().document).toBe(before);
    expect(mockSave).not.toHaveBeenCalled();
    expect(docStore().undoLog).toHaveLength(0);
    expect(chat.getState().messages.some((m) => m.proposalId)).toBe(false);
  });

  it("server: the retry that adds only is accepted, and the originals survive applying it", async () => {
    const before = structuredClone(docStore().document);
    const good = JSON.stringify({ reply: "Converted.", operations: newConcepts, intent: "convert", targetView: "mindmap" });
    const generateJson = vi.fn().mockResolvedValueOnce(damaging()).mockResolvedValueOnce(good);
    const { chat, statuses } = makeChat({ generateJson } as unknown as AIProvider);
    chat.getState().setActiveView("mindmap");

    await chat.getState().send("Convert this text into a mind map");
    expect(statuses).toEqual([200]);
    expect(generateJson).toHaveBeenCalledTimes(2);
    const id = [...chat.getState().messages].reverse().find((m) => m.proposalId)!.proposalId!;
    const result = await applyProposal(id);
    expect(result.ok).toBe(true);
    const ids = docStore().document.blocks.map((b) => b.id);
    for (const original of before.blocks.map((b) => b.id)) expect(ids).toContain(original);
  });

  describe("client refuses a damaging Change_Set that bypasses the server", () => {
    const damagingChangeSet = (doc: OmniDocument): ChangeSet => ({
      operations: [
        { op: "addBlock", block: { id: "n1", type: "concept", content: "AI" } },
        ...ORIGINAL_IDS.map((id) => {
          const b = doc.blocks.find((x) => x.id === id)!;
          return { op: "deleteBlock" as const, id, expected: { type: b.type, content: b.content, ...(b.level ? { level: b.level } : {}) } };
        }),
      ],
    });

    it("applyAssistantChangeSet refuses (source-protected), with or without a falsy confirmation", async () => {
      const before = docStore().document;
      const cs = damagingChangeSet(before);
      for (const options of [undefined, {}, { confirmedSourceChange: false }]) {
        const result = await docStore().applyAssistantChangeSet(before.id, cs, options);
        expect(result).toMatchObject({ ok: false, error: { kind: "source-protected" } });
      }
      expect(docStore().document).toBe(before);
      expect(mockSave).not.toHaveBeenCalled();
      expect(docStore().undoLog).toHaveLength(0);
    });

    it("applyProposal refuses an unconfirmed Proposal and leaves document, saved file and undo log unchanged", async () => {
      const before = docStore().document;
      const p = proposals().add({
        kind: "changes",
        source: "assistant",
        documentId: before.id,
        baseDocument: before,
        reply: "Converted.",
        changeSet: damagingChangeSet(before),
        targetView: "mindmap",
        requestView: "mindmap",
      });

      const result = await applyProposal(p.id);
      expect(result).toMatchObject({ ok: false, reason: "needs-confirmation" });
      const again = await applyProposal(p.id, { confirmed: false });
      expect(again).toMatchObject({ ok: false, reason: "needs-confirmation" });

      expect(docStore().document).toBe(before);
      expect(docStore().document.blocks.map((b) => b.id)).toEqual(expect.arrayContaining(ORIGINAL_IDS));
      expect(mockSave).not.toHaveBeenCalled();
      expect(docStore().undoLog).toHaveLength(0);
      expect(proposals().get(p.id)?.status).toBe("pending");
    });
  });
});
