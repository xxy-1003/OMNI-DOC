/**
 * Property 21: With no Selected_Context the scope check is a no-op.
 * Also the Requirement 9.20 sequence test (send with a selection, clear it, send again).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import fc from "fast-check";
import type { OmniDocument, ContentBlock } from "@shared/document";
import type {
  AssistantResponse,
  ChangeSet,
  ChatRequest,
  ModelOperation,
  ScopeExpansion,
} from "@shared/assistant";
import { evaluateScope, validateSelectedScope } from "@shared/assistant/scope";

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
import { withApproval } from "./helpers/approval";
import { useSelectionStore } from "../store/selectionStore";
import { createChatStore } from "../store/chatStore";
import { applyChangeSet } from "../core/document/changeSet";
import { runAssistant } from "../../server/src/services/assistantPipeline";
import type { AIProvider } from "../../server/src/services/aiProvider";
import { arbDocument, arbValidChangeSet, documentsEqualIgnoringTimestamps } from "./helpers/assistantArb";

const store = () => withApproval(useDocumentStore.getState());
const arbWord = fc.stringMatching(/^[a-z][a-z0-9]{2,8}$/);
const arbDocWithBlocks = arbDocument.filter((d) => d.blocks.length >= 1);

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

function newContent(block: ContentBlock, word: string): ContentBlock["content"] {
  if (block.type === "list") return [word];
  if (block.type === "table") return { columns: ["c"], rows: [[word]] };
  return word;
}

beforeEach(() => {
  useSelectionStore.setState({ selectedBlockIds: [] });
});

describe("Property 21: validators with an empty selection", () => {
  it("validateSelectedScope and evaluateScope return ok for any Change_Set and any expansion", () => {
    // Feature: omni-ai-assistant, Property 21: With no Selected_Context the scope check is a no-op
    /** **Validates: Requirements 2.8, 9.20** */
    let checked = 0;
    fc.assert(
      fc.property(
        arbDocWithBlocks.chain((doc) =>
          fc.record({
            doc: fc.constant(doc),
            changeSet: arbValidChangeSet(doc),
            message: fc.array(arbWord, { maxLength: 4 }).map((w) => w.join(" ")),
            targets: fc.array(fc.constantFrom(...doc.blocks.map((b) => b.id), "ghost"), { maxLength: 3 }),
            quote: fc.oneof(arbWord, fc.constant("a"), fc.constant("")),
            withExpansion: fc.boolean(),
          }),
        ),
        ({ doc, changeSet, message, targets, quote, withExpansion }) => {
          const applied = applyChangeSet(doc, changeSet);
          fc.pre(applied.ok);
          if (!applied.ok) return;
          checked++;
          const expansion: ScopeExpansion | undefined = withExpansion
            ? { targets, userRequestQuote: quote }
            : undefined;
          for (const view of ["text", "grid", "mindmap", "flowchart"] as const) {
            expect(validateSelectedScope(changeSet, doc, applied.document, [], view)).toEqual({ ok: true });
            expect(
              evaluateScope({
                changeSet,
                document: doc,
                resultingDocument: applied.document,
                selectedIds: [],
                view,
                message,
                expansion,
              }),
            ).toEqual({ ok: true, expansionUsed: null });
          }
        },
      ),
      { numRuns: 200 },
    );
    expect(checked).toBeGreaterThan(0);
  });
});

describe("Property 21: pipeline without selectedContext", () => {
  it("ignores and never returns scopeExpansion, applies no restriction, and calls the provider once", async () => {
    // Feature: omni-ai-assistant, Property 21: With no Selected_Context the scope check is a no-op
    /** **Validates: Requirements 2.8, 9.20** */
    let returned = 0;
    await fc.assert(
      fc.asyncProperty(
        arbDocWithBlocks.chain((doc) =>
          fc.record({
            doc: fc.constant(doc),
            steps: fc.array(
              fc.record({ kind: fc.constantFrom("update", "delete", "move"), a: fc.nat(), word: arbWord }),
              { minLength: 1, maxLength: 3 },
            ),
            message: fc.array(arbWord, { minLength: 2, maxLength: 4 }).map((w) => w.join(" ")),
            targets: fc.array(fc.constantFrom(...doc.blocks.map((b) => b.id), "ghost"), { maxLength: 3 }),
            quote: fc.oneof(arbWord, fc.constant("a")),
            withExpansion: fc.boolean(),
          }),
        ),
        async ({ doc, steps, message, targets, quote, withExpansion }) => {
          const n = doc.blocks.length;
          const used = new Set<string>();
          const operations: ModelOperation[] = [];
          for (const step of steps) {
            const block = doc.blocks[step.a % n];
            if (used.has(block.id)) continue;
            used.add(block.id);
            operations.push(
              step.kind === "update"
                ? { op: "updateBlock", id: block.id, changes: { content: newContent(block, `${step.word}x`) } }
                : step.kind === "delete"
                  ? { op: "deleteBlock", id: block.id }
                  : { op: "moveBlock", id: block.id, toIndex: step.a % (n + 1) },
            );
          }
          const output = {
            reply: "ok",
            operations,
            ...(withExpansion ? { scopeExpansion: { targets, userRequestQuote: quote } } : {}),
          };
          let calls = 0;
          const provider: AIProvider = {
            async generateJson() {
              calls++;
              return JSON.stringify(output);
            },
          };
          const request: ChatRequest = { message, document: doc, view: "text", history: [] };
          const result = await runAssistant({ request, provider });
          if (!result.ok) return; // unrelated validation failure of the generated edit
          returned++;
          expect(calls).toBe(1);
          expect("scopeExpansion" in result).toBe(false);
          expect(result.changeSet.operations).toHaveLength(operations.length);
        },
      ),
      { numRuns: 150 },
    );
    expect(returned).toBeGreaterThan(0);
  });
});

describe("Property 21: applyAssistantChangeSet without selectedBlockIds", () => {
  it("applies exactly as the core apply, whatever options or expansion are supplied", async () => {
    // Feature: omni-ai-assistant, Property 21: With no Selected_Context the scope check is a no-op
    /** **Validates: Requirements 2.8, 9.20** */
    let nonEmpty = 0;
    await fc.assert(
      fc.asyncProperty(
        arbDocWithBlocks.chain((doc) =>
          fc.record({
            doc: fc.constant(doc),
            changeSet: arbValidChangeSet(doc),
            variant: fc.constantFrom("undefined", "empty", "message", "expansion", "empty-selection"),
            targets: fc.array(fc.constantFrom(...doc.blocks.map((b) => b.id), "ghost"), { maxLength: 3 }),
            quote: fc.oneof(arbWord, fc.constant("a")),
          }),
        ),
        async ({ doc, changeSet, variant, targets, quote }) => {
          const reference = applyChangeSet(doc, changeSet);
          seed(doc);
          const expansion: ScopeExpansion = { targets, userRequestQuote: quote };
          const options =
            variant === "undefined"
              ? undefined
              : variant === "empty"
                ? {}
                : variant === "message"
                  ? { sentMessage: "anything" }
                  : variant === "expansion"
                    ? { sentMessage: quote, scopeExpansion: expansion }
                    : { selectedBlockIds: [], sentMessage: quote, scopeExpansion: expansion };
          const result = await store().applyAssistantChangeSet(doc.id, changeSet, options);

          if (reference.ok) {
            expect(result.ok).toBe(true);
            if (!result.ok) return;
            if (changeSet.operations.length > 0) nonEmpty++;
            expect(documentsEqualIgnoringTimestamps(store().document, reference.document)).toBe(true);
            expect(store().undoLog).toHaveLength(changeSet.operations.length > 0 ? 1 : 0);
          } else {
            expect(result.ok).toBe(false);
            if (!result.ok) expect(result.error.kind).not.toBe("out-of-scope");
          }
        },
      ),
      { numRuns: 200 },
    );
    expect(nonEmpty).toBeGreaterThan(0);
  });
});

describe("Requirement 9.20 sequence: send with a selection, clear it, send again", () => {
  function makeDoc(): OmniDocument {
    return {
      id: "doc-1",
      schemaVersion: 1,
      createdAt: "2024-01-01T00:00:00.000Z",
      updatedAt: "2024-01-01T00:00:00.000Z",
      title: "T",
      blocks: [1, 2, 3].map((i) => ({ id: `b${i}`, type: "paragraph" as const, content: `c${i}` })),
      relationships: [],
      views: {},
    } as unknown as OmniDocument;
  }

  it("the second request has no selectedContext and a change outside the earlier selection is applied", async () => {
    seed(makeDoc());
    useSelectionStore.getState().setSelection(["b1"]);

    const requests: ChatRequest[] = [];
    const responses: AssistantResponse[] = [
      { documentId: "doc-1", reply: "first", changeSet: { operations: [] } },
      {
        documentId: "doc-1",
        reply: "second",
        changeSet: {
          operations: [
            {
              op: "updateBlock",
              id: "b3",
              expected: { type: "paragraph", content: "c3" },
              changes: { content: "changed" },
            },
          ],
        } as ChangeSet,
        // Ignored without a selection.
        scopeExpansion: { targets: ["ghost"], userRequestQuote: "zz" },
      },
    ];
    let n = 0;
    const chat = createChatStore({
      sendChat: async (req) => {
        requests.push(structuredClone(req));
        return responses[requests.length - 1];
      },
      documentStore: useDocumentStore,
      now: () => 1_700_000_000_000,
      timeoutMs: 60_000,
      setTimeout: () => null,
      clearTimeout: () => undefined,
      newId: () => `id-${++n}`,
    });

    await chat.getState().send("first");
    useSelectionStore.getState().clearSelection();
    await chat.getState().send("second");
    expect(store().document.blocks.find((b) => b.id === "b3")?.content).toBe("c3"); // proposed, not applied
    const proposalId = chat.getState().messages.find((m) => m.proposalId)!.proposalId!;
    await chat.getState().applyProposal(proposalId, true);

    expect(requests[0].selectedContext).toEqual({ blockIds: ["b1"] });
    expect("selectedContext" in requests[1]).toBe(false);
    expect(store().document.blocks.find((b) => b.id === "b3")?.content).toBe("changed");
    expect(chat.getState().messages.some((m) => m.role === "error")).toBe(false);
    expect(store().undoLog).toHaveLength(1);
  });
});
