/**
 * T5.9: the legacy /api/ai/edit Proposal carries a freshness snapshot of the revision it was
 * generated against, Apply is re-checked by the store, and the server refuses view-owned changes.
 * NR8.1, NR8.2, NR5.5, NR5.14.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Request, Response } from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OmniDocument } from "@shared/document";
import type { ChangeSet } from "@shared/assistant/changeSet";
import type { AIProposalResponse } from "../services/api";

const mockSave = vi.fn<(doc: OmniDocument) => Promise<OmniDocument>>();
const mockEdit = vi.fn<(id: string, instruction: string) => Promise<AIProposalResponse>>();

vi.mock("../services/api", () => ({
  saveDocument: (doc: OmniDocument) => mockSave(doc),
  getDocument: async () => { throw new Error("not mocked"); },
  getAllDocuments: async () => [],
  createDocument: async () => { throw new Error("not mocked"); },
  checkBackendHealth: async () => ({ ok: true }),
  generateAIDocument: async () => { throw new Error("not mocked"); },
  editAIDocument: (id: string, instruction: string) => mockEdit(id, instruction),
}));

import { useDocumentStore } from "../store/documentStore";
import { useProposalStore } from "../store/proposalStore";
import { applyProposal } from "../store/proposalActions";
import { createAiHandlers } from "../../server/src/routes/aiHandlers";
import { createDocumentStorage, type DocumentStorage } from "../../server/src/storage/documentStorage";

function makeDoc(): OmniDocument {
  return {
    id: "doc-1",
    title: "Title",
    schemaVersion: 1,
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
    blocks: [
      { id: "b1", type: "paragraph", content: "Hello" },
      { id: "b2", type: "paragraph", content: "World" },
      { id: "b3", type: "paragraph", content: "Unrelated" },
    ],
    relationships: [],
    views: {},
  } as OmniDocument;
}

const changeSet = {
  operations: [
    { op: "setTitle", expectedTitle: "Title", title: "New title" },
    { op: "updateBlock", id: "b1", expected: { type: "paragraph", content: "Hello" }, changes: { content: "Changed by AI" } },
  ],
} as ChangeSet;

const response = (): AIProposalResponse => ({
  document: makeDoc(),
  changeSet,
  message: "Edited",
  warnings: ["This edit rewrites original text."],
});

const docs = () => useDocumentStore.getState();
const proposals = () => useProposalStore.getState();

function editDocument(mutate: (d: OmniDocument) => OmniDocument) {
  useDocumentStore.setState({ document: mutate(docs().document) });
}

beforeEach(() => {
  const doc = makeDoc();
  useDocumentStore.setState({ document: doc, documents: [doc], isLoading: false, isSaving: false, error: null, undoLog: [] });
  useProposalStore.getState().clear();
  mockSave.mockReset();
  mockSave.mockImplementation(async (d) => d);
  mockEdit.mockReset();
  mockEdit.mockImplementation(async () => response());
});

async function generate() {
  await docs().editAIDocument("improve");
  const [proposal] = proposals().pending();
  expect(proposal).toBeDefined();
  return proposal;
}

async function expectRefused(id: string) {
  const document = structuredClone(docs().document);
  const log = [...docs().undoLog];
  mockSave.mockClear();
  const outcome = await applyProposal(id, { confirmed: true });
  expect(outcome.ok).toBe(false);
  if (!outcome.ok) expect(outcome.reason).toBe("stale");
  expect(docs().document).toEqual(document);
  expect(docs().undoLog).toEqual(log);
  expect(mockSave).not.toHaveBeenCalled();
  // The store itself also refuses, whatever the Proposal's status says.
  const direct = await docs().applyAssistantChangeSet("doc-1", changeSet, {
    freshness: proposals().get(id)?.freshness,
    confirmedSourceChange: true,
  });
  expect(direct.ok).toBe(false);
  if (!direct.ok) expect(direct.error.kind).toBe("stale-proposal");
  expect(docs().document).toEqual(document);
  expect(docs().undoLog).toEqual(log);
  expect(mockSave).not.toHaveBeenCalled();
}

describe("legacy edit Proposal freshness (T5.9)", () => {
  it("carries the warnings and a snapshot of the revision it was generated against", async () => {
    const generatingRevision = structuredClone(docs().document);
    const proposal = await generate();
    expect(proposal.source).toBe("legacy-edit");
    expect(proposal.warnings).toEqual(["This edit rewrites original text."]);
    expect(proposal.baseDocument).toEqual(generatingRevision);
    expect(proposal.freshness).toEqual(proposals().get(proposal.id)?.freshness);
    const items = (proposal.freshness as { items: { kind: string; blockId?: string }[] }).items;
    expect(items.filter((i) => i.kind === "block").map((i) => i.blockId)).toEqual(["b1"]);
    expect(items.some((i) => i.kind === "title")).toBe(true);
  });

  it("an edit to a diffed target block after generation makes Apply refused", async () => {
    const proposal = await generate();
    editDocument((d) => ({ ...d, blocks: d.blocks.map((b) => (b.id === "b1" ? { ...b, content: "Typed by hand" } : b)) }));
    await expectRefused(proposal.id);
  });

  it("an edit to the title after generation makes Apply refused", async () => {
    const proposal = await generate();
    editDocument((d) => ({ ...d, title: "Renamed by hand" }));
    await expectRefused(proposal.id);
  });

  it("an edit made during the request makes the Proposal stale", async () => {
    mockEdit.mockImplementation(async () => {
      editDocument((d) => ({ ...d, blocks: d.blocks.map((b) => (b.id === "b1" ? { ...b, content: "Typed during request" } : b)) }));
      return response();
    });
    const proposal = await generate();
    expect(proposal.baseDocument.blocks[0]).toMatchObject({ content: "Hello" });
    await expectRefused(proposal.id);
  });

  it("an unrelated edit does not make it stale, and Apply succeeds", async () => {
    const proposal = await generate();
    editDocument((d) => ({ ...d, blocks: d.blocks.map((b) => (b.id === "b3" ? { ...b, content: "Edited elsewhere" } : b)) }));
    const outcome = await applyProposal(proposal.id, { confirmed: true });
    expect(outcome).toMatchObject({ ok: true });
    expect(docs().document.title).toBe("New title");
    expect(docs().document.blocks.find((b) => b.id === "b1")).toMatchObject({ content: "Changed by AI" });
    expect(docs().document.blocks.find((b) => b.id === "b3")).toMatchObject({ content: "Edited elsewhere" });
  });
});

describe("POST /api/ai/edit refuses view-owned changes (T5.9)", () => {
  const ID = "11111111-1111-4111-8111-111111111111";
  let root: string;
  let storage: DocumentStorage;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "omni-edit-fresh-test-"));
    const documentsDir = path.join(root, "documents");
    mkdirSync(documentsDir, { recursive: true });
    storage = createDocumentStorage({ documentsDir, historyDir: path.join(root, "history"), onWarning: () => undefined });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function run(edit: (d: OmniDocument) => Promise<OmniDocument>) {
    const handlers = createAiHandlers({ storage, generate: vi.fn(), edit: vi.fn(edit), log: () => undefined });
    const res = {
      statusCode: 200,
      body: undefined as unknown,
      status(code: number) { this.statusCode = code; return this; },
      json(body: unknown) { this.body = body; return this; },
      set() { return this; },
    };
    return handlers.edit({ body: { documentId: ID, instruction: "tidy the wording" } } as unknown as Request, res as unknown as Response).then(() => res);
  }

  it("answers 422 for a new view-owned block and for a relationship across views, with nothing saved", async () => {
    const stored = { ...makeDoc(), id: ID };
    await storage.create(ID, stored);
    const file = path.join(root, "documents", `${ID}.json`);
    const before = readFileSync(file);

    const owned = await run(async (d) => ({ ...d, blocks: [...d.blocks, { id: "c1", type: "concept" as const, content: "Idea" }] }));
    expect(owned.statusCode).toBe(422);
    expect(owned.body).toMatchObject({ success: false, persisted: false });

    const cross = await run(async (d) => ({
      ...d,
      blocks: [...d.blocks, { id: "c2", type: "concept" as const, content: "Idea" }],
      relationships: [{ id: "r1", sourceBlockId: "b1", targetBlockId: "c2", type: "related" as const }],
    }));
    expect(cross.statusCode).toBe(422);
    expect(readFileSync(file).equals(before)).toBe(true);
  });

  it("returns a diff-based Change_Set with warnings, persisted false, for a Text edit", async () => {
    await storage.create(ID, { ...makeDoc(), id: ID });
    const ok = await run(async (d) => ({ ...d, title: "Renamed", blocks: d.blocks.map((b) => (b.id === "b1" ? { ...b, content: "rewritten" } : b)) }));
    expect(ok.statusCode).toBe(200);
    const body = ok.body as { persisted: boolean; warnings: string[]; changeSet: { operations: { op: string }[] } };
    expect(body.persisted).toBe(false);
    expect(body.changeSet.operations.map((o) => o.op)).toEqual(["setTitle", "updateBlock"]);
    expect(body.warnings.length).toBeGreaterThan(0);
  });
});
