/**
 * T3.3: V1 (ownership), V2 (additive) and V3 (source diff, title included) run in the chat
 * pipeline (with retry messages) and in the legacy edit route (422 messages).
 * Providers and the edit function are canned. Storage is a temporary directory. No network.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Request, Response } from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatRequest } from "@shared/assistant";
import type { OmniDocument } from "@shared/document";
import { runAssistant } from "../../server/src/services/assistantPipeline";
import { createAiHandlers } from "../../server/src/routes/aiHandlers";
import { createDocumentStorage, type DocumentStorage } from "../../server/src/storage/documentStorage";
import type { AIProvider } from "../../server/src/services/aiProvider";

const doc: OmniDocument = {
  id: "doc-1",
  title: "Tea",
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks: [
    { id: "h1", type: "heading", content: "Tea", level: 1 },
    { id: "p1", type: "paragraph", content: "Tea is a drink." },
    { id: "p2", type: "paragraph", content: "It is made from leaves." },
    { id: "m0", type: "concept", content: "Existing idea" },
    { id: "f0", type: "process", content: "Boil water" },
  ],
  relationships: [],
  views: {},
};

const request = (over: Partial<ChatRequest> = {}): ChatRequest => ({
  message: "Tidy this up",
  document: structuredClone(doc),
  view: "text",
  history: [],
  ...over,
});

const out = (operations: unknown[], extra: Record<string, unknown> = {}) => JSON.stringify({ reply: "Done.", operations, ...extra });
const del = (id: string) => ({ op: "deleteBlock", id });
const retype = (id: string, type: string) => ({ op: "updateBlock", id, changes: { type } });
// A conversion must cite the original text it comes from (V4).
const concept = (id: string, content: string) => ({ op: "addBlock", block: { id, type: "concept", content, sources: [{ blockId: "h1" }, { blockId: "p2" }] } });
const title = (t: string) => ({ op: "setTitle", title: t });
const link = { op: "addRelationship", relationship: { id: "nr1", sourceBlockId: "n1", targetBlockId: "n2", type: "parent-child" } };
const tree = [concept("n1", "Tea"), concept("n2", "Leaves"), link];

function providerOf(...outputs: string[]) {
  const generateJson = vi.fn<(input: { prompt: string }) => Promise<string>>(async () => outputs[Math.min(generateJson.mock.calls.length - 1, outputs.length - 1)]);
  return { provider: { generateJson } as unknown as AIProvider, generateJson, prompt: (n: number) => generateJson.mock.calls[n][0].prompt };
}

describe("pipeline: V1 updateBlock changing a block's type to another owner", () => {
  it("rejects a Mind Map block turned into a paragraph, and the retry prompt says why", async () => {
    const bad = out([retype("m0", "paragraph")], { intent: "edit", targetView: "mindmap" });
    const p = providerOf(bad, bad);
    const result = await runAssistant({ request: request({ view: "mindmap", message: "Make the idea text" }), provider: p.provider });
    expect(result).toMatchObject({ ok: false, status: 502 });
    expect(p.generateJson).toHaveBeenCalledTimes(2);
    expect(p.prompt(1)).toMatch(/does not respect which view owns which content/);
    expect(p.prompt(1)).toMatch(/cannot be turned into a paragraph block/);
  });

  it("rejects a flowchart step turned into a concept", async () => {
    const bad = out([retype("f0", "concept")], { intent: "edit", targetView: "flowchart" });
    const p = providerOf(bad, bad);
    const result = await runAssistant({ request: request({ view: "flowchart", message: "Change the step" }), provider: p.provider });
    expect(result).toMatchObject({ ok: false });
    expect(p.prompt(1)).toMatch(/cannot be turned into a concept block/);
  });

  it("accepts a change of type within the same owner (process to decision)", async () => {
    const p = providerOf(out([retype("f0", "decision")], { intent: "edit", targetView: "flowchart" }));
    const result = await runAssistant({ request: request({ view: "flowchart", message: "Make the step a decision" }), provider: p.provider });
    expect(result.ok).toBe(true);
  });

  it("accepts the corrected retry after a cross-owner retype", async () => {
    const p = providerOf(
      out([retype("m0", "paragraph")], { intent: "edit", targetView: "mindmap" }),
      out([{ op: "updateBlock", id: "m0", changes: { content: "Renamed idea" } }], { intent: "edit", targetView: "mindmap" }),
    );
    const result = await runAssistant({ request: request({ view: "mindmap", message: "Rename the idea" }), provider: p.provider });
    expect(result.ok).toBe(true);
    expect(p.generateJson).toHaveBeenCalledTimes(2);
  });
});

describe("pipeline: V2/V3 data-loss shape (add concepts plus delete originals)", () => {
  const convert = { request: () => request({ view: "mindmap", message: "Convert this text into a mind map" }) };

  it("rejects concepts plus deleting originals, including the title change, with the retry message", async () => {
    const bad = out([...tree, del("p1"), del("p2"), title("Gone")], { intent: "convert", targetView: "mindmap" });
    const p = providerOf(bad, bad);
    const result = await runAssistant({ request: convert.request(), provider: p.provider });
    expect(result).toMatchObject({ ok: false, status: 502 });
    expect(p.prompt(1)).toMatch(/would change original content/);
    expect(p.prompt(1)).toMatch(/deleteBlock/);
    expect(p.prompt(1)).toMatch(/setTitle/);
  });

  it("rejects concepts plus turning originals into concepts (retype), not only deletes", async () => {
    const bad = out([...tree, retype("p1", "concept")], { intent: "convert", targetView: "mindmap" });
    const p = providerOf(bad, bad);
    const result = await runAssistant({ request: convert.request(), provider: p.provider });
    expect(result).toMatchObject({ ok: false });
    expect(p.prompt(1)).toMatch(/only add new blocks and relationships/);
    expect(p.prompt(1)).toMatch(/updateBlock/);
  });

  it("rejects a title change on its own in a conversion", async () => {
    const bad = out([...tree, title("Renamed")], { intent: "convert", targetView: "mindmap" });
    const p = providerOf(bad, bad);
    expect(await runAssistant({ request: convert.request(), provider: p.provider })).toMatchObject({ ok: false });
    expect(p.prompt(1)).toMatch(/setTitle/);
  });

  it("accepts the additive answer with originals and title untouched", async () => {
    const p = providerOf(out(tree, { intent: "convert", targetView: "mindmap" }));
    const result = await runAssistant({ request: convert.request(), provider: p.provider });
    expect(result).toMatchObject({ ok: true, warnings: [] });
    if (result.ok) expect(result.changeSet.operations.every((op) => op.op === "addBlock" || op.op === "addRelationship")).toBe(true);
  });
});

describe("legacy edit route: V1 to V3 return 422 and write nothing", () => {
  const ID = "11111111-1111-4111-8111-111111111111";
  let root: string;
  let storage: DocumentStorage;
  let file: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "omni-v1v3-test-"));
    const documentsDir = path.join(root, "documents");
    mkdirSync(documentsDir, { recursive: true });
    storage = createDocumentStorage({ documentsDir, historyDir: path.join(root, "history"), onWarning: () => undefined });
    file = path.join(documentsDir, `${ID}.json`);
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const stored: OmniDocument = { ...doc, id: ID, blocks: doc.blocks.slice(0, 3) };
  const res = () => {
    const r = {
      statusCode: 200,
      body: undefined as unknown,
      status(c: number) { this.statusCode = c; return this; },
      json(b: unknown) { this.body = b; return this; },
      set() { return this; },
    };
    return r as typeof r & Response;
  };
  async function run(instruction: string, edited: (d: OmniDocument) => OmniDocument) {
    await storage.create(ID, structuredClone(stored));
    const before = readFileSync(file);
    const h = createAiHandlers({ storage, generate: async () => stored, edit: async (d) => edited(structuredClone(d)), log: () => undefined });
    const r = res();
    await h.edit({ body: { documentId: ID, instruction } } as Request, r);
    expect(readFileSync(file).equals(before)).toBe(true);
    return { status: r.statusCode, message: (r.body as { message?: string }).message ?? "", body: r.body };
  }

  it("V1: refuses a paragraph retyped into a concept in a Text edit", async () => {
    const r = await run("tidy the wording", (d) => ({ ...d, blocks: d.blocks.map((b) => (b.id === "p1" ? { ...b, type: "concept" as const } : b)) }));
    expect(r.status).toBe(422);
    expect(r.message).toMatch(/cannot be turned into a concept block/);
    expect(r.message).toMatch(/Nothing was changed/);
  });

  it("V1: accepts a retype inside the same owner (paragraph to list) in a Text edit", async () => {
    const r = await run("make it a list", (d) => ({ ...d, blocks: d.blocks.map((b) => (b.id === "p1" ? { ...b, type: "list" as const } : b)) }));
    expect(r.status).toBe(200);
  });

  it("V2/V3: refuses add concepts plus delete originals and title change for a conversion", async () => {
    const r = await run("convert to a mind map", (d) => ({
      ...d,
      title: "Changed",
      blocks: [{ id: "n1", type: "concept" as const, content: "Tea" }],
    }));
    expect(r.status).toBe(422);
    expect(r.message).toMatch(/only add new blocks and relationships/);
    expect(r.message).toMatch(/Nothing was changed/);
  });

  it("V2/V3: refuses a title change alone for a conversion, accepts the additive result", async () => {
    const renamed = await run("convert to a mind map", (d) => ({ ...d, title: "Changed", blocks: [...d.blocks, { id: "n1", type: "concept" as const, content: "Tea" }] }));
    expect(renamed.status).toBe(422);
    expect(renamed.message).toMatch(/setTitle/);

    rmSync(file);
    const additive = await run("convert to a mind map", (d) => ({ ...d, blocks: [...d.blocks, { id: "n1", type: "concept" as const, content: "Tea" }] }));
    expect(additive.status).toBe(200);
  });
});
