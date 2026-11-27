/**
 * Request building in the chat store.
 *
 * Property 13 (client half): the request Document has an empty `views`
 * Property 14: Requests carry exactly the current context
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import fc from "fast-check";
import type { OmniDocument } from "@shared/document";
import type { AssistantResponse, ChatRequest } from "@shared/assistant";
import { MAX_HISTORY } from "@shared/assistant";

vi.mock("../services/api", () => ({
  saveDocument: async (doc: OmniDocument) => doc,
  getDocument: async () => { throw new Error("not mocked"); },
  getAllDocuments: async () => [],
  createDocument: async () => { throw new Error("not mocked"); },
  checkBackendHealth: async () => ({ ok: true }),
  generateAIDocument: async () => { throw new Error("not mocked"); },
  editAIDocument: async () => { throw new Error("not mocked"); },
  sendChatMessage: async () => { throw new Error("not mocked"); },
}));

import { useDocumentStore } from "../store/documentStore";
import { createChatStore, type ChatMessage } from "../store/chatStore";
import { isVisibleIn } from "../core/document";
import { arbDocument } from "./helpers/assistantArb";

function seed(doc: OmniDocument) {
  useDocumentStore.setState({
    document: doc,
    documents: [doc],
    isLoading: false,
    isSaving: false,
    error: null,
    undoLog: [],
  });
}

function makeStore(opts: { selection: () => readonly string[]; responses?: AssistantResponse[] }) {
  const requests: ChatRequest[] = [];
  let n = 0;
  const responses = [...(opts.responses ?? [])];
  const store = createChatStore({
    sendChat: async (req) => {
      requests.push(structuredClone(req));
      const next = responses.shift();
      if (!next) throw new Error("no response");
      return next;
    },
    documentStore: useDocumentStore,
    now: () => 1_700_000_000_000,
    timeoutMs: 60_000,
    setTimeout: () => null,
    clearTimeout: () => undefined,
    getSelection: opts.selection,
    newId: () => `id-${++n}`,
  });
  return { store, requests };
}

const arbRole = fc.constantFrom<ChatMessage["role"]>("user", "assistant", "error");

beforeEach(() => {
  seed(arbDocumentFallback());
});

function arbDocumentFallback(): OmniDocument {
  return fc.sample(arbDocument, 1)[0];
}

describe("Property 13 (client half): positions are excluded from requests", () => {
  it("sends the Document with an empty views object", async () => {
    /** **Validates: Requirements 7.1** */
    await fc.assert(
      fc.asyncProperty(arbDocument, async (doc) => {
        seed(doc);
        const { store, requests } = makeStore({ selection: () => [] });
        await store.getState().send("hello");
        expect(requests).toHaveLength(1);
        expect(requests[0].document.views).toEqual({});
        // Everything else is the current Document.
        expect(requests[0].document.blocks).toEqual(doc.blocks);
        expect(requests[0].document.relationships).toEqual(doc.relationships);
      }),
      { numRuns: 50 },
    );
  });
});

describe("Property 14: requests carry exactly the current context", () => {
  it("carries the 20 most recent non-error messages, the view, and the visible selection in document order", async () => {
    /** **Validates: Requirements 2.7, 2.8, 2.9, 9.20** */
    await fc.assert(
      fc.asyncProperty(
        arbDocument,
        fc.array(fc.tuple(arbRole, fc.string({ maxLength: 20 })), { maxLength: 45 }),
        fc.constantFrom("text", "grid", "mindmap", "flowchart" as const),
        fc.array(fc.nat(), { maxLength: 10 }),
        fc.array(fc.constantFrom("ghost-1", "ghost-2"), { maxLength: 2 }),
        async (doc, prior, view, picks, ghosts) => {
          seed(doc);
          const ids = doc.blocks.map((b) => b.id);
          const chosen = new Set<string>(ghosts);
          if (ids.length > 0) for (const p of picks) chosen.add(ids[p % ids.length]);
          const { store, requests } = makeStore({ selection: () => [...chosen].reverse() });
          store.setState({
            activeView: view,
            messages: prior.map(([role, text], i) => ({
              id: `m-${i}`,
              role,
              text,
              createdAt: "2026-01-01T00:00:00.000Z",
            })),
          });

          await store.getState().send("current");

          expect(requests).toHaveLength(1);
          const req = requests[0];
          expect(req.message).toBe("current");
          expect(req.view).toBe(view);
          expect(req.document.id).toBe(doc.id);
          const expectedHistory = prior
            .filter(([role]) => role !== "error")
            .slice(-MAX_HISTORY)
            .map(([role, text]) => ({ role, text }));
          expect(req.history).toEqual(expectedHistory);
          expect(req.history.length).toBeLessThanOrEqual(Math.min(prior.length, MAX_HISTORY));

          // Only blocks the active view shows are sent as the selection.
          const expectedSel = doc.blocks.filter((b) => chosen.has(b.id) && isVisibleIn(b, view)).map((b) => b.id);
          if (expectedSel.length === 0) {
            expect("selectedContext" in req).toBe(false);
          } else {
            expect(req.selectedContext).toEqual({ blockIds: expectedSel });
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it("never carries a selection from an earlier send", async () => {
    /** **Validates: Requirements 2.8, 9.20** */
    await fc.assert(
      fc.asyncProperty(
        arbDocument.filter((d) => d.blocks.length > 0),
        fc.array(fc.array(fc.nat(), { maxLength: 5 }), { minLength: 2, maxLength: 5 }),
        async (doc, selections) => {
          seed(doc);
          const ids = doc.blocks.map((b) => b.id);
          let current: string[] = [];
          const empty = (): AssistantResponse => ({ documentId: doc.id, reply: "ok", changeSet: { operations: [] } });
          const { store, requests } = makeStore({
            selection: () => current,
            responses: selections.map(empty),
          });
          const expected: string[][] = [];
          for (const picks of selections) {
            current = [...new Set(picks.map((p) => ids[p % ids.length]))];
            // The chat's active view is "text": only blocks it shows are sent.
            expected.push(doc.blocks.filter((b) => current.includes(b.id) && isVisibleIn(b, "text")).map((b) => b.id));
            await store.getState().send("go");
          }
          expect(requests).toHaveLength(selections.length);
          requests.forEach((req, i) => {
            if (expected[i].length === 0) expect(req.selectedContext).toBeUndefined();
            else expect(req.selectedContext).toEqual({ blockIds: expected[i] });
          });
        },
      ),
      { numRuns: 50 },
    );
  });
});

describe("selection sequence", () => {
  it("drops the selection on the next send and accepts a Change_Set outside the earlier selection", async () => {
    /** **Validates: Requirements 2.8, 9.20** */
    const base = fc.sample(arbDocument, 1)[0];
    const doc: OmniDocument = {
      ...base,
      blocks: [
        { id: "b1", type: "paragraph", content: "one" },
        { id: "b2", type: "paragraph", content: "two" },
      ],
      relationships: [],
      views: {},
    };
    seed(doc);
    let current: string[] = ["b1"];
    const { store, requests } = makeStore({
      selection: () => current,
      responses: [
        { documentId: doc.id, reply: "first", changeSet: { operations: [] } },
        {
          documentId: doc.id,
          reply: "second",
          changeSet: { operations: [{ op: "updateBlock", id: "b2", expected: { type: "paragraph", content: "two" }, changes: { content: "changed" } }] },
        },
      ],
    });

    await store.getState().send("first message");
    current = [];
    await store.getState().send("second message");
    expect(useDocumentStore.getState().document.blocks.find((b) => b.id === "b2")?.content).toBe("two"); // proposed, not applied
    await store.getState().applyProposal(store.getState().messages.find((m) => m.proposalId)!.proposalId!, true);

    expect(requests[0].selectedContext).toEqual({ blockIds: ["b1"] });
    expect(requests[1].selectedContext).toBeUndefined();
    const b2 = useDocumentStore.getState().document.blocks.find((b) => b.id === "b2");
    expect(b2?.content).toBe("changed");
    expect(store.getState().messages.some((m) => m.role === "error")).toBe(false);
  });
});
