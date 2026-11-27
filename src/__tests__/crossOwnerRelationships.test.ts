/**
 * T3.16: cross-owner relationship rejection (NR3.7 to NR3.9, design §3.5, V7).
 *
 * Fixtures only. The provider is a mock, storage is a temporary directory, the API module is
 * mocked. No live model, no server data.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Request, Response } from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OmniDocument } from "@shared/document";
import type { ChangeSet, ChatRequest } from "@shared/assistant/changeSet";
import { validateOwnership } from "@shared/assistant/ownershipRules";
import { findCrossOwnerRelationships } from "@shared/document/relationshipRules";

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

function makeDoc(overrides: Partial<OmniDocument> = {}): OmniDocument {
  return {
    id: ID,
    title: "Tea",
    schemaVersion: 1,
    createdAt: T0,
    updatedAt: T0,
    blocks: [
      { id: "p1", type: "paragraph", content: "Tea is a drink." },
      { id: "p2", type: "paragraph", content: "It is made from leaves." },
    ],
    relationships: [],
    views: {},
    ...overrides,
  } as OmniDocument;
}

const addConcept = (id: string, content = "Idea") => ({ op: "addBlock", block: { id, type: "concept", content } }) as const;
const addRel = (id: string, s: string, t: string, type: "related" | "parent-child" = "related") =>
  ({ op: "addRelationship", relationship: { id, sourceBlockId: s, targetBlockId: t, type } }) as const;

// --- pure rule ------------------------------------------------------------------------------

describe("findCrossOwnerRelationships", () => {
  it("reports a related relationship from a derived block to its source", () => {
    const doc = makeDoc({ blocks: [{ id: "p1", type: "paragraph", content: "x" }, { id: "c1", type: "concept", content: "x" }] });
    const found = findCrossOwnerRelationships(doc, [addRel("r1", "c1", "p1")]);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ relationshipId: "r1", sourceOwner: "mindmap", targetOwner: "text" });
  });

  it("accepts same-owner relationships", () => {
    const doc = makeDoc({ blocks: [{ id: "c1", type: "concept", content: "a" }, { id: "c2", type: "concept", content: "b" }] });
    expect(findCrossOwnerRelationships(doc, [addRel("r1", "c1", "c2", "parent-child")])).toEqual([]);
  });

  it("resolves endpoints added in the same Change_Set", () => {
    const doc = makeDoc();
    // concept added in the same set, linked to an existing paragraph: cross-owner
    expect(findCrossOwnerRelationships(doc, [addConcept("c9"), addRel("r1", "p1", "c9")])).toHaveLength(1);
    // two concepts added in the same set: same owner
    expect(findCrossOwnerRelationships(doc, [addConcept("c8"), addConcept("c9"), addRel("r1", "c8", "c9")])).toEqual([]);
    // relationship listed before its endpoints are added
    expect(findCrossOwnerRelationships(doc, [addRel("r1", "p1", "c9"), addConcept("c9")])).toHaveLength(1);
  });

  it("inspects updated relationships but never stored ones that the change set does not touch", () => {
    const doc = makeDoc({
      blocks: [{ id: "p1", type: "paragraph", content: "x" }, { id: "c1", type: "concept", content: "x" }],
      relationships: [{ id: "old", sourceBlockId: "c1", targetBlockId: "p1", type: "related" }],
    });
    expect(findCrossOwnerRelationships(doc, [])).toEqual([]);
    expect(findCrossOwnerRelationships(doc, [{ op: "updateRelationship", id: "old" }])).toHaveLength(1);
  });

  it("validateOwnership reports the cross-owner cause first", () => {
    const before = makeDoc();
    const changeSet: ChangeSet = { operations: [addConcept("c9"), addRel("r1", "p1", "c9")] };
    const after = makeDoc({
      blocks: [...before.blocks, { id: "c9", type: "concept", content: "Idea" }],
      relationships: [{ id: "r1", sourceBlockId: "p1", targetBlockId: "c9", type: "related" }],
    });
    const violations = validateOwnership(changeSet, before, after, "mindmap" as never);
    expect(violations[0]).toMatch(/relationship must join two blocks of the same view/i);
    expect(violations.filter((v) => v.includes('"r1"'))).toHaveLength(1);
  });
});

// --- server pipeline ------------------------------------------------------------------------

function providerOf(output: unknown) {
  const generateJson = vi.fn(async () => JSON.stringify(output));
  return { provider: { generateJson } as unknown as AIProvider, generateJson };
}

function chatRequest(doc = makeDoc()): ChatRequest {
  return { message: "Make a mind map", document: doc, view: "mindmap", history: [] } as ChatRequest;
}

describe("assistant pipeline (V7)", () => {
  it("rejects a cross-owner relationship, retries once with a specific message, and returns the code", async () => {
    const { provider, generateJson } = providerOf({
      reply: "Done.",
      targetView: "mindmap",
      operations: [addConcept("t1"), addRel("tr1", "t1", "p1")],
    });
    const result = await runAssistant({ request: chatRequest(), provider });
    expect(result).toMatchObject({ ok: false, status: 502, code: "cross-owner-relationship" });
    expect(generateJson).toHaveBeenCalledTimes(2);
    const retryPrompt = (generateJson.mock.calls[1] as unknown as [{ prompt: string }])[0].prompt;
    expect(retryPrompt).toMatch(/different views/);
    expect(retryPrompt).toMatch(/origin refs/);
  });

  it("accepts a same-owner relationship between blocks added in the same response", async () => {
    const { provider } = providerOf({
      reply: "Done.",
      targetView: "mindmap",
      operations: [addConcept("t1", "Tea"), addConcept("t2", "Green"), addRel("tr1", "t1", "t2", "parent-child")],
    });
    const result = await runAssistant({ request: chatRequest(), provider });
    expect(result.ok).toBe(true);
  });
});

// --- legacy routes --------------------------------------------------------------------------

describe("legacy AI routes (V7)", () => {
  let root: string;
  let documentsDir: string;
  let historyDir: string;
  let storage: DocumentStorage;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "omni-cross-owner-test-"));
    documentsDir = path.join(root, "documents");
    historyDir = path.join(root, "history");
    mkdirSync(documentsDir, { recursive: true });
    storage = createDocumentStorage({ documentsDir, historyDir, onWarning: () => undefined });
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
  const live = path.join.bind(path);

  it("edit: a cross-owner relationship is refused with 422 and nothing is written", async () => {
    await storage.create(ID, makeDoc());
    const file = live(documentsDir, `${ID}.json`);
    const before = readFileSync(file);
    const edit = vi.fn(async (d: OmniDocument) => ({
      ...d,
      blocks: [...d.blocks, { id: "c1", type: "concept" as const, content: "Idea" }],
      relationships: [{ id: "r1", sourceBlockId: "c1", targetBlockId: "p1", type: "related" as const }],
    }));
    const h = createAiHandlers({ storage, generate: async () => makeDoc(), edit, log: () => undefined });
    const res = fakeRes();
    await h.edit(req({ documentId: ID, instruction: "convert to a mind map" }), res);

    expect(res.statusCode).toBe(422);
    expect(res.body).toMatchObject({ success: false, persisted: false, code: "cross-owner-relationship" });
    expect((res.body as { message: string }).message).toMatch(/Nothing was changed\.$/);
    expect(readFileSync(file).equals(before)).toBe(true);
  });

  it("generate: a cross-owner relationship is refused with 422", async () => {
    const generated = makeDoc({
      id: "33333333-3333-4333-8333-333333333333",
      blocks: [
        { id: "p1", type: "paragraph", content: "x" },
        { id: "c1", type: "concept", content: "y" },
      ],
      relationships: [{ id: "r1", sourceBlockId: "c1", targetBlockId: "p1", type: "related" }],
    });
    const h = createAiHandlers({ storage, generate: async () => generated, edit: async (d) => d, log: () => undefined });
    const res = fakeRes();
    await h.generate(req({ prompt: "tea" }), res);
    expect(res.statusCode).toBe(422);
    expect(res.body).toMatchObject({ success: false, code: "cross-owner-relationship" });
    expect((res.body as { message: string }).message).toMatch(/Nothing was created\.$/);
  });

  it("edit: a stored cross-owner relationship that the result keeps is not an error and is not rewritten", async () => {
    const stored = makeDoc({
      blocks: [
        { id: "p1", type: "paragraph", content: "x" },
        { id: "c1", type: "concept", content: "y" },
      ],
      relationships: [{ id: "old", sourceBlockId: "c1", targetBlockId: "p1", type: "related" }],
    });
    await storage.create(ID, stored);
    const h = createAiHandlers({
      storage,
      generate: async () => stored,
      edit: async (d) => ({ ...d, blocks: [...d.blocks, { id: "c2", type: "concept" as const, content: "z" }] }),
      log: () => undefined,
    });
    const res = fakeRes();
    await h.edit(req({ documentId: ID, instruction: "convert to a mind map" }), res);
    expect(res.statusCode).toBe(200);
    const body = res.body as { changeSet: ChangeSet; document: OmniDocument };
    expect(body.changeSet.operations.map((o) => o.op)).toEqual(["addBlock"]);
    expect(body.document.relationships).toEqual(stored.relationships);
  });
});

// --- client store ---------------------------------------------------------------------------

describe("documentStore.applyAssistantChangeSet", () => {
  const store = () => useDocumentStore.getState();
  beforeEach(() => {
    mockSave.mockReset();
    mockSave.mockImplementation(async (d) => d);
  });

  it("refuses a cross-owner relationship with invalid-relationship and changes nothing", async () => {
    const doc = makeDoc({ id: "doc-1" });
    useDocumentStore.setState({ document: doc, undoLog: [], isLoading: false });
    const result = await store().applyAssistantChangeSet("doc-1", { operations: [addConcept("c9"), addRel("r1", "c9", "p1")] });
    expect(result).toMatchObject({ ok: false, error: { kind: "invalid-relationship", reason: "cross-owner", relationshipIds: ["r1"] } });
    expect(store().document).toBe(doc);
    expect(store().undoLog).toHaveLength(0);
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("applies a same-owner relationship", async () => {
    useDocumentStore.setState({ document: makeDoc({ id: "doc-1" }), undoLog: [], isLoading: false });
    const result = await store().applyAssistantChangeSet("doc-1", {
      operations: [addConcept("c1"), addConcept("c2"), addRel("r1", "c1", "c2", "parent-child")],
    });
    expect(result.ok).toBe(true);
    expect(store().document.relationships.map((r) => r.id)).toEqual(["r1"]);
  });

  it("keeps a stored cross-owner relationship untouched when other content is applied", async () => {
    const stored = makeDoc({
      id: "doc-1",
      blocks: [
        { id: "p1", type: "paragraph", content: "x" },
        { id: "c1", type: "concept", content: "y" },
      ],
      relationships: [{ id: "old", sourceBlockId: "c1", targetBlockId: "p1", type: "related" }],
    });
    useDocumentStore.setState({ document: stored, undoLog: [], isLoading: false });
    const result = await store().applyAssistantChangeSet("doc-1", { operations: [addConcept("c2")] });
    expect(result.ok).toBe(true);
    expect(store().document.relationships).toEqual(stored.relationships);
  });
});
