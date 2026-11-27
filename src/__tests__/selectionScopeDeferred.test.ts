/**
 * T3.4 (verify): selection role is DEFERRED (NR6.9 amended, design §6.3, §16.13, O10).
 * The selection is target scope for the active view only. It is never source scope, so it must
 * not restrict which sources an extraction or conversion may cite.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { OmniDocument } from "@shared/document";
import type { ChatRequest, ChangeSet } from "@shared/assistant/changeSet";
import { evaluateScope, validateSelectedScope } from "@shared/assistant/scope";
import { runAssistant } from "../../server/src/services/assistantPipeline";
import type { AIProvider } from "../../server/src/services/aiProvider";
import { applyChangeSet } from "../core/document/changeSet";

const mockSave = vi.fn<(d: OmniDocument) => Promise<OmniDocument>>();
vi.mock("../services/api", () => ({
  saveDocument: (d: OmniDocument) => mockSave(d),
  getDocument: async () => {
    throw new Error("not mocked");
  },
  getAllDocuments: async () => [],
  createDocument: async () => {
    throw new Error("not mocked");
  },
  checkBackendHealth: async () => ({ ok: true }),
  generateAIDocument: async () => {
    throw new Error("not mocked");
  },
  editAIDocument: async () => {
    throw new Error("not mocked");
  },
}));

import { useDocumentStore } from "../store/documentStore";
import { withApproval } from "./helpers/approval";

const doc = {
  id: "doc-1",
  title: "Title",
  schemaVersion: 1,
  createdAt: "2024-01-01T00:00:00.000Z",
  updatedAt: "2024-01-01T00:00:00.000Z",
  blocks: [
    { id: "s1", type: "heading", content: "Alpha", level: 1 },
    { id: "s2", type: "paragraph", content: "Beta detail" },
    { id: "s3", type: "paragraph", content: "Gamma detail" },
  ],
  relationships: [],
  views: { mindMap: { nodePositions: {} }, flowchart: { nodePositions: {} } },
} as unknown as OmniDocument;

const addConcepts: ChangeSet = {
  operations: [
    { op: "addBlock", block: { id: "n1", type: "concept", content: "Beta" } },
    { op: "addBlock", block: { id: "n2", type: "concept", content: "Gamma" } },
    { op: "addRelationship", relationship: { id: "r1", sourceBlockId: "n1", targetBlockId: "n2", type: "related" } },
  ],
} as unknown as ChangeSet;

describe("T3.4: selection is target scope only, never source scope", () => {
  it("target scope still applies in the active view: an edit of an unselected block is rejected", () => {
    const cs = { operations: [{ op: "deleteBlock", id: "s3", expected: doc.blocks[2] }] } as unknown as ChangeSet;
    const applied = applyChangeSet(doc, cs);
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    const r = validateSelectedScope(cs, doc, applied.document, ["s1"], "text");
    expect(r.ok).toBe(false);
  });

  it("validateSelectedScope never inspects origin refs, so citing unselected sources is not a scope violation", () => {
    const cs = {
      operations: [
        {
          op: "addBlock",
          block: {
            id: "n1",
            type: "concept",
            content: "Beta",
            origin: {
              method: "ai",
              refs: [{ kind: "block", blockId: "s3", text: "Gamma detail", aligned: "Gamma detail" }],
            },
          },
        },
        { op: "addRelationship", relationship: { id: "r1", sourceBlockId: "n1", targetBlockId: "s1", type: "related" } },
      ],
    } as unknown as ChangeSet;
    const applied = applyChangeSet(doc, cs);
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    // The added block is linked to the selection; the cited source s3 is not selected.
    expect(validateSelectedScope(cs, doc, applied.document, ["s1"], "mindmap")).toEqual({ ok: true });
  });

  it("evaluateScope has no source-scope check: with no selection it never restricts", () => {
    const applied = applyChangeSet(doc, addConcepts);
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    const d = evaluateScope({
      changeSet: addConcepts,
      document: doc,
      resultingDocument: applied.document,
      selectedIds: [],
      view: "text",
      message: "Convert this to a mind map",
    });
    expect(d).toEqual({ ok: true, expansionUsed: null });
  });

  it("pipeline: a selection plus a convert into another view is not rejected on account of the selection", async () => {
    const out = JSON.stringify({
      reply: "Converted.",
      intent: "convert",
      targetView: "mindmap",
      operations: [
        // The sources are not selected: a selection never restricts what an extraction may cite.
        { op: "addBlock", block: { id: "n1", type: "concept", content: "Beta", sources: [{ blockId: "s2" }] } },
        { op: "addBlock", block: { id: "n2", type: "concept", content: "Gamma", sources: [{ blockId: "s3" }] } },
        { op: "addRelationship", relationship: { id: "r1", sourceBlockId: "n1", targetBlockId: "n2", type: "related" } },
      ],
    });
    const generateJson = vi.fn(async () => out);
    const request = {
      message: "Convert this to a mind map",
      document: doc,
      view: "text",
      history: [],
      selectedContext: { blockIds: ["s1"] },
    } as ChatRequest;
    const result = await runAssistant({ request, provider: { generateJson } as unknown as AIProvider });
    const callsAfterFirst = generateJson.mock.calls.length;
    const prompts = (generateJson.mock.calls as unknown as Array<[{ prompt: string }]>).map((c) => c[0].prompt);
    const control = await runAssistant({
      request: { ...request, selectedContext: undefined } as ChatRequest,
      provider: { generateJson } as unknown as AIProvider,
    });
    expect(control.ok, "control without selection").toBe(true);
    const why = prompts[1]?.match(/outside the selected[^\n]*/)?.[0] ?? prompts[1]?.slice(-600);
    expect(result.ok, why).toBe(true);
    // No retry was needed, so nothing was rejected because of the selection.
    expect(callsAfterFirst).toBe(1);
  });
});

describe("T3.4: store applyAssistantChangeSet honours the active-view-only selection scope", () => {
  const store = () => withApproval(useDocumentStore.getState());

  beforeEach(() => {
    useDocumentStore.setState({
      document: structuredClone(doc),
      documents: [structuredClone(doc)],
      isLoading: false,
      isSaving: false,
      error: null,
      undoLog: [],
    });
    mockSave.mockReset();
    mockSave.mockImplementation(async (d) => d);
  });

  it("a proposal targeting another view applies despite a selection", async () => {
    const result = await store().applyAssistantChangeSet("doc-1", addConcepts, {
      selectedBlockIds: ["s1"],
      sentMessage: "Convert this to a mind map",
      targetView: "mindmap",
      activeView: "text",
    });
    expect(result.ok).toBe(true);
    expect(useDocumentStore.getState().document.blocks.map((b) => b.id)).toContain("n1");
  });

  it("an out-of-scope addition in the same view is still refused", async () => {
    const result = await store().applyAssistantChangeSet("doc-1", addConcepts, {
      selectedBlockIds: ["s1"],
      sentMessage: "Convert this to a mind map",
      targetView: "text",
      activeView: "text",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("out-of-scope");
  });

  it("without view options the scope check still runs", async () => {
    const result = await store().applyAssistantChangeSet("doc-1", addConcepts, {
      selectedBlockIds: ["s1"],
      sentMessage: "Convert this to a mind map",
    });
    expect(result.ok).toBe(false);
  });
});
