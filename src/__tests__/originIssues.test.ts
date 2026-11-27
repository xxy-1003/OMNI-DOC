/**
 * T4.2: provenance checks shared with the server, run when Proposals are validated and applied
 * (NR3.4, design §3.2). Fixtures only. Provider is a mock, storage is a temporary directory, the
 * API module is mocked. No live model, no server data.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Request, Response } from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OmniDocument } from "@shared/document";
import type { ChangeSet, ChatRequest } from "@shared/assistant/changeSet";
import * as shared from "@shared/document/provenance";
import * as client from "../core/document/provenance";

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
  checkBackendHealth: async () => ({ ok: true }),
  generateAIDocument: async () => {
    throw new Error("not mocked");
  },
  editAIDocument: async () => {
    throw new Error("not mocked");
  },
}));

import { useDocumentStore } from "../store/documentStore";
import { runAssistant } from "../../server/src/services/assistantPipeline";
import type { AIProvider } from "../../server/src/services/aiProvider";
import { createAiHandlers } from "../../server/src/routes/aiHandlers";
import { createDocumentStorage, type DocumentStorage } from "../../server/src/storage/documentStorage";

const T0 = "2026-01-01T00:00:00.000Z";
const ID = "11111111-1111-4111-8111-111111111111";
const ref = (blockId: string) => ({ kind: "block", blockId, text: "Tea is a drink.", aligned: "Tea is a drink." }) as const;
const origin = (blockId: string) => ({ method: "ai", refs: [ref(blockId)] }) as const;

function makeDoc(overrides: Partial<OmniDocument> = {}): OmniDocument {
  return {
    id: ID,
    title: "Tea",
    schemaVersion: 1,
    createdAt: T0,
    updatedAt: T0,
    blocks: [
      { id: "p1", type: "paragraph", content: "Tea is a drink." },
      { id: "c1", type: "concept", content: "Tea", origin: origin("p1") },
    ],
    relationships: [],
    views: {},
    ...overrides,
  } as OmniDocument;
}

const addConcept = (id: string, refId: string) =>
  ({ op: "addBlock", block: { id, type: "concept", content: "Idea", origin: origin(refId) } }) as const;

// --- shared module -------------------------------------------------------------------------

describe("shared provenance module", () => {
  it("src/core/document/provenance.ts re-exports the shared functions", () => {
    expect(client.findOriginIssues).toBe(shared.findOriginIssues);
    expect(client.describeOriginIssue).toBe(shared.describeOriginIssue);
    expect(client.referencedBlockIds).toBe(shared.referencedBlockIds);
  });

  it("reports self references and chains, accepts original text and missing sources", () => {
    const doc = makeDoc({
      blocks: [
        { id: "p1", type: "paragraph", content: "x" },
        { id: "c1", type: "concept", content: "a", origin: origin("p1") },
        { id: "c2", type: "concept", content: "b", origin: origin("c2") },
        { id: "c3", type: "concept", content: "c", origin: origin("c1") },
        { id: "c4", type: "concept", content: "d", origin: origin("gone") },
      ],
    });
    expect(shared.findOriginIssues(doc)).toEqual([
      { blockId: "c2", refBlockId: "c2", reason: "self" },
      { blockId: "c3", refBlockId: "c1", reason: "chain" },
    ]);
  });

  it("findOriginIssuesForOperations reports only touched blocks, on the resulting document", () => {
    const stored = makeDoc({
      blocks: [
        { id: "p1", type: "paragraph", content: "x" },
        { id: "c1", type: "concept", content: "a", origin: origin("p1") },
        { id: "bad", type: "concept", content: "b", origin: origin("c1") },
      ],
    });
    // The stored chain is not reported when the change set leaves it alone.
    expect(shared.findOriginIssuesForOperations(stored, [addConcept("c9", "p1")])).toEqual([]);
    expect(shared.findOriginIssuesForOperations(stored, [addConcept("c9", "c1")])).toEqual([
      { blockId: "c9", refBlockId: "c1", reason: "chain" },
    ]);
    expect(shared.findOriginIssuesForOperations(stored, [addConcept("c9", "c9")])).toEqual([
      { blockId: "c9", refBlockId: "c9", reason: "self" },
    ]);
    // Editing a block that already holds a bad reference reports it.
    const edit = { op: "updateBlock", id: "bad", changes: { content: "b2" } } as const;
    expect(shared.findOriginIssuesForOperations(stored, [edit])).toHaveLength(1);
  });
});

// --- server pipeline -----------------------------------------------------------------------

function providerOf(output: unknown) {
  const generateJson = vi.fn(async () => JSON.stringify(output));
  return { provider: { generateJson } as unknown as AIProvider, generateJson };
}

const chatRequest = (doc: OmniDocument): ChatRequest =>
  ({ message: "Make a mind map", document: doc, view: "mindmap", history: [] }) as ChatRequest;

describe("assistant pipeline (provenance)", () => {
  const chainedDoc = () =>
    makeDoc({
      blocks: [
        { id: "p1", type: "paragraph", content: "Tea is a drink." },
        { id: "c1", type: "concept", content: "Tea", origin: origin("p1") },
        { id: "c2", type: "concept", content: "Drink", origin: origin("c1") }, // derived from derived
        { id: "c3", type: "concept", content: "Leaf", origin: origin("c3") }, // self reference
      ],
    });

  for (const id of ["c2", "c3"]) {
    it(`rejects an edit of ${id}, which holds an invalid reference, and retries with a specific message`, async () => {
      const doc = chainedDoc();
      const current = doc.blocks.find((b) => b.id === id)!;
      const { provider, generateJson } = providerOf({
        reply: "Done.",
        targetView: "mindmap",
        operations: [{ op: "updateBlock", id, changes: { content: "Changed" } }],
      });
      const result = await runAssistant({ request: chatRequest(doc), provider });
      expect(current).toBeDefined();
      expect(result.ok).toBe(false);
      expect(generateJson).toHaveBeenCalledTimes(2);
      const retryPrompt = (generateJson.mock.calls[1] as unknown as [{ prompt: string }])[0].prompt;
      expect(retryPrompt).toMatch(/invalid provenance/);
      expect(retryPrompt).toMatch(id === "c2" ? /only original text can be a source/ : /cannot be derived from itself/);
    });
  }

  it("accepts a change that does not touch the stored invalid reference", async () => {
    const { provider } = providerOf({
      reply: "Done.",
      targetView: "mindmap",
      operations: [{ op: "addBlock", block: { id: "n1", type: "concept", content: "New" } }],
    });
    const result = await runAssistant({ request: chatRequest(chainedDoc()), provider });
    // Other validators may still have their say; the provenance check must not.
    expect(JSON.stringify(result)).not.toMatch(/provenance|cannot be derived/);
  });
});

// --- legacy routes -------------------------------------------------------------------------

describe("legacy AI routes (provenance)", () => {
  let root: string;
  let documentsDir: string;
  let storage: DocumentStorage;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "omni-origin-test-"));
    documentsDir = path.join(root, "documents");
    mkdirSync(documentsDir, { recursive: true });
    storage = createDocumentStorage({ documentsDir, historyDir: path.join(root, "history"), onWarning: () => undefined });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  type FakeRes = { statusCode: number; body: unknown } & Response;
  const fakeRes = (): FakeRes =>
    ({
      statusCode: 200,
      body: undefined,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      json(body: unknown) {
        this.body = body;
        return this;
      },
      set() {
        return this;
      },
    }) as unknown as FakeRes;
  const req = (body: unknown) => ({ body }) as unknown as Request;

  const storedBad = () =>
    makeDoc({
      blocks: [
        { id: "p1", type: "paragraph", content: "Tea is a drink." },
        { id: "c1", type: "concept", content: "Tea", origin: origin("p1") },
        { id: "c2", type: "concept", content: "Drink", origin: origin("c1") },
        { id: "c3", type: "concept", content: "Leaf", origin: origin("c3") },
      ],
    });
  const editContent = (id: string) => async (d: OmniDocument) => ({
    ...d,
    blocks: d.blocks.map((b) => (b.id === id ? { ...b, content: "Changed" } : b)),
  });

  it("edit: touching a derived-from-derived block is refused with 422 and nothing is written", async () => {
    await storage.create(ID, storedBad());
    const file = path.join(documentsDir, `${ID}.json`);
    const before = readFileSync(file);
    const h = createAiHandlers({ storage, generate: async () => makeDoc(), edit: editContent("c2"), log: () => undefined });
    const res = fakeRes();
    await h.edit(req({ documentId: ID, instruction: "convert to a mind map" }), res);
    expect(res.statusCode).toBe(422);
    expect(res.body).toMatchObject({ success: false, persisted: false, code: "invalid-origin" });
    expect((res.body as { message: string }).message).toMatch(/only original text.*Nothing was changed\.$/);
    expect(readFileSync(file).equals(before)).toBe(true);
  });

  it("edit: touching a block that references itself is refused", async () => {
    await storage.create(ID, storedBad());
    const h = createAiHandlers({ storage, generate: async () => makeDoc(), edit: editContent("c3"), log: () => undefined });
    const res = fakeRes();
    await h.edit(req({ documentId: ID, instruction: "convert to a mind map" }), res);
    expect(res.statusCode).toBe(422);
    expect((res.body as { message: string }).message).toMatch(/cannot be derived from itself/);
  });

  it("edit: a stored invalid reference the edit does not touch is not an error", async () => {
    await storage.create(ID, storedBad());
    const h = createAiHandlers({ storage, generate: async () => makeDoc(), edit: editContent("c1"), log: () => undefined });
    const res = fakeRes();
    await h.edit(req({ documentId: ID, instruction: "convert to a mind map" }), res);
    // Other validators may still have their say; the provenance check must not.
    expect(JSON.stringify(res.body)).not.toMatch(/invalid-origin|cannot be derived/);
  });
});
// --- client apply path ---------------------------------------------------------------------

describe("documentStore.applyAssistantChangeSet (provenance)", () => {
  const store = () => useDocumentStore.getState();
  beforeEach(() => {
    mockSave.mockReset();
    mockSave.mockImplementation(async (d) => d);
  });

  for (const [label, refId] of [["a chain", "c1"], ["a self reference", "c9"]] as const) {
    it(`refuses ${label} with a clear error and changes nothing`, async () => {
      const doc = makeDoc({ id: "doc-1" });
      useDocumentStore.setState({ document: doc, undoLog: [], isLoading: false });
      const changeSet: ChangeSet = { operations: [addConcept("c9", refId)] };
      const result = await store().applyAssistantChangeSet("doc-1", changeSet);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.kind).toBe("invalid-operation");
        expect((result.error as { message: string }).message).toMatch(/cannot be derived from/);
      }
      expect(store().document).toBe(doc);
      expect(store().undoLog).toHaveLength(0);
      expect(mockSave).not.toHaveBeenCalled();
    });
  }

  it("applies a block derived from original text", async () => {
    useDocumentStore.setState({ document: makeDoc({ id: "doc-1" }), undoLog: [], isLoading: false });
    const result = await store().applyAssistantChangeSet("doc-1", { operations: [addConcept("c9", "p1")] });
    expect(result.ok).toBe(true);
  });
});
