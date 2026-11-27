// T6.24, P21: update Proposals only from an explicit selection or action. Design 17 P21.
// **Validates: Requirements NR6.16, NR4.4, NR14.13**
// A chat message with no selection and no explicit update action, including text such as
// "update the mind map", yields a Proposal (if any) with no updateBlock, deleteBlock or moveBlock on a
// derived block, and no `update` intent is sent. With `updateBlockIds`, only updateBlock on those ids
// is accepted. The provider is a mock: no network, no Gemini, no server data.
import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AssistantResponse, ChatRequest } from "@shared/assistant";
import type { OmniDocument } from "@shared/document";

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

import { hashValue } from "../core/document/hash";
import { useDocumentStore } from "../store/documentStore";
import { useProposalStore } from "../store/proposalStore";
import { useSelectionStore } from "../store/selectionStore";
import { createChatStore } from "../store/chatStore";
import { runAssistant } from "../../server/src/services/assistantPipeline";
import type { AIProvider } from "../../server/src/services/aiProvider";

const T0 = "2026-01-01T00:00:00.000Z";
const ITEM_MFA = "Enable multi-factor authentication on every account";
const ITEM_PM = "Use a password manager to store unique passwords";
const item = (text: string) => ({ kind: "item" as const, blockId: "l1", text, aligned: text, occurrence: 0 });

const makeDoc = (): OmniDocument =>
  ({
    id: "doc-1",
    title: "Account Security",
    schemaVersion: 1,
    createdAt: T0,
    updatedAt: T0,
    blocks: [
      { id: "h1", type: "heading", content: "Account Security", level: 1 },
      { id: "l1", type: "list", content: [ITEM_MFA, ITEM_PM], ordered: false },
      { id: "c1", type: "concept", content: "Password manager (my edit)", origin: { method: "ai", refs: [item(ITEM_PM)], generatedHash: hashValue("Password manager") } },
      { id: "c4", type: "concept", content: "MFA", origin: { method: "ai", refs: [item(ITEM_MFA)], generatedHash: hashValue("MFA") } },
      { id: "c2", type: "concept", content: "Multi-factor", origin: { method: "rule", refs: [item(ITEM_MFA)], generatedHash: hashValue("Multi-factor") } },
      { id: "c3", type: "concept", content: "Free idea", origin: { method: "ai-new", refs: [] } },
      { id: "c5", type: "concept", content: "My own idea" },
    ],
    relationships: [],
    views: {},
  }) as OmniDocument;

/** A derived block: built from a source (method rule or ai) and not detached. */
const isDerived = (doc: OmniDocument, id: string): boolean => {
  const origin = doc.blocks.find((b) => b.id === id)?.origin;
  return !!origin && !origin.detached && (origin.method === "rule" || origin.method === "ai");
};

const IDS = ["c1", "c4", "c2", "c3", "c5", "h1", "l1"];
const op = {
  update: (id: string, content: string) => ({ op: "updateBlock", id, changes: { content } }),
  del: (id: string) => ({ op: "deleteBlock", id }),
  move: (id: string, toIndex: number) => ({ op: "moveBlock", id, toIndex }),
};

const opArb = fc.oneof(
  fc.tuple(fc.constantFrom(...IDS), fc.constantFrom("Password manager", "Free idea 2", "Multi-factor")).map(([id, c]) => op.update(id, c)),
  fc.constantFrom(...IDS).map(op.del),
  fc.tuple(fc.constantFrom(...IDS), fc.integer({ min: 0, max: 5 })).map(([id, i]) => op.move(id, i)),
);
const modelOutput = fc.record({
  intent: fc.constantFrom<"edit" | "update" | undefined>("edit", "edit", undefined, "update"),
  ops: fc.array(opArb, { maxLength: 3 }),
});

const messageArb = fc.oneof(
  fc.constantFrom(
    "update the mind map",
    "Update the flowchart",
    "please update this block from the text",
    "refresh and update all derived blocks",
    "update everything",
  ),
  fc.string({ minLength: 1, maxLength: 60 }).filter((s) => s.trim().length > 0),
);
const viewArb = fc.constantFrom<ChatRequest["view"]>("text", "mindmap", "flowchart", "grid");

function providerOf(intent: string | undefined, operations: unknown[]) {
  const generateJson = vi.fn<(input: { prompt: string }) => Promise<string>>(async () =>
    JSON.stringify({ ...(intent ? { intent } : {}), reply: "Done.", operations }),
  );
  return { provider: { generateJson } as unknown as AIProvider, generateJson };
}

describe("P21: server pipeline, plain chat message with no selection", () => {
  it("never returns updateBlock, deleteBlock or moveBlock on a derived block, and never an update intent", async () => {
    await fc.assert(
      fc.asyncProperty(messageArb, viewArb, modelOutput, async (message, view, out) => {
        const doc = makeDoc();
        const p = providerOf(out.intent, out.ops);
        const request: ChatRequest = { message, document: doc, view, history: [] };
        const result = await runAssistant({ request, provider: p.provider });

        expect(p.generateJson.mock.calls.length).toBeLessThanOrEqual(2);
        for (const call of p.generateJson.mock.calls) expect(call[0].prompt).not.toContain("UPDATE REQUEST (explicit action by the user)");
        if (!result.ok) return;

        expect(result.intent).not.toBe("update");
        for (const o of result.changeSet.operations) {
          if (o.op === "updateBlock" || o.op === "deleteBlock" || o.op === "moveBlock") {
            expect(isDerived(doc, o.id)).toBe(false);
          }
        }
      }),
      { numRuns: 150 },
    );
  });

  it("the same operations on a derived block the user selected are not blocked by this rule", async () => {
    const doc = makeDoc();
    const p = providerOf("edit", [op.update("c1", "Password manager")]);
    const result = await runAssistant({
      request: { message: "update the mind map", document: doc, view: "mindmap", history: [], selectedContext: { blockIds: ["c1"] } },
      provider: p.provider,
    });
    expect(result.ok).toBe(true);
  });
});

describe("P21: server pipeline, explicit update request", () => {
  it("accepts only updateBlock on the listed ids", async () => {
    await fc.assert(
      fc.asyncProperty(fc.subarray(["c1", "c4"], { minLength: 1 }), fc.array(opArb, { maxLength: 3 }), async (ids, ops) => {
        const doc = makeDoc();
        const p = providerOf("update", ops);
        const result = await runAssistant({
          request: { message: "Update from the text.", document: doc, view: "mindmap", history: [], intent: "update", updateBlockIds: ids },
          provider: p.provider,
        });
        if (!result.ok) return;
        expect(result.intent).toBe("update");
        for (const o of result.changeSet.operations) {
          expect(o.op).toBe("updateBlock");
          if (o.op === "updateBlock") expect(ids).toContain(o.id);
        }
      }),
      { numRuns: 100 },
    );
  });
});

// ---------------------------------------------------------------------------------------------
// Client store with the real server pipeline behind a mock provider
// ---------------------------------------------------------------------------------------------

describe("P21: chat store, no selection and no explicit update action", () => {
  beforeEach(() => {
    useDocumentStore.setState({ document: makeDoc(), undoLog: [], isLoading: false });
    useSelectionStore.setState({ selectedBlockIds: [] });
    useProposalStore.getState().clear();
  });

  it("sends no update intent and no updateBlockIds; any Proposal has no operation on a derived block", async () => {
    await fc.assert(
      fc.asyncProperty(messageArb, viewArb, modelOutput, async (message, view, out) => {
        useDocumentStore.setState({ document: makeDoc(), undoLog: [], isLoading: false });
        useSelectionStore.setState({ selectedBlockIds: [] });
        useProposalStore.getState().clear();

        const requests: ChatRequest[] = [];
        let n = 0;
        const p = providerOf(out.intent, out.ops);
        const chat = createChatStore({
          sendChat: async (req) => {
            requests.push(structuredClone(req));
            const result = await runAssistant({ request: req, provider: p.provider });
            if (!result.ok) throw new Error(result.message);
            return result as unknown as AssistantResponse;
          },
          documentStore: useDocumentStore,
          now: () => 1_700_000_000_000,
          timeoutMs: 60_000,
          setTimeout: () => null,
          clearTimeout: () => undefined,
          newId: () => `id-${++n}`,
        });
        chat.getState().setActiveView(view);
        await chat.getState().send(message);

        expect(requests).toHaveLength(1);
        expect(requests[0].intent).toBeUndefined();
        expect(requests[0].updateBlockIds).toBeUndefined();
        expect(requests[0].selectedContext).toBeUndefined();

        const doc = useDocumentStore.getState().document;
        for (const proposal of useProposalStore.getState().pending()) {
          expect(proposal.intent).not.toBe("update");
          for (const o of proposal.changeSet.operations) {
            if (o.op === "updateBlock" || o.op === "deleteBlock" || o.op === "moveBlock") expect(isDerived(doc, o.id)).toBe(false);
          }
        }
        // Receiving a response never changes the document.
        expect(doc).toEqual(makeDoc());
      }),
      { numRuns: 60 },
    );
  });
});
