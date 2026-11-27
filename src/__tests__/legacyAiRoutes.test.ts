/**
 * Phase 1 (T1.7, T1.8): the legacy /api/ai/generate and /api/ai/edit handlers.
 * The model calls are replaced by functions the test controls. Storage lives in a
 * temporary directory. These routes had no tests before this phase.
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Request, Response } from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OmniDocument } from "@shared/document";
import { createAiHandlers } from "../../server/src/routes/aiHandlers";
import { createDocumentStorage, type DocumentStorage } from "../../server/src/storage/documentStorage";

const ID = "11111111-1111-4111-8111-111111111111";
const NEW_ID = "33333333-3333-4333-8333-333333333333";

let root: string;
let documentsDir: string;
let historyDir: string;
let storage: DocumentStorage;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "omni-ai-routes-test-"));
  documentsDir = path.join(root, "documents");
  historyDir = path.join(root, "history");
  mkdirSync(documentsDir, { recursive: true });
  storage = createDocumentStorage({ documentsDir, historyDir, onWarning: () => undefined });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

type FakeRes = { statusCode: number; body: unknown; headers: Record<string, string> } & Response;
function fakeRes(): FakeRes {
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    headers: {} as Record<string, string>,
    status(code: number) { this.statusCode = code; return this; },
    json(body: unknown) { this.body = body; return this; },
    set(name: string, value: string) { this.headers[name] = value; return this; },
  };
  return res as unknown as FakeRes;
}
const req = (body: unknown) => ({ body }) as unknown as Request;

const doc = (id: string, title: string, blocks = 0): OmniDocument => ({
  id,
  title,
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks: Array.from({ length: blocks }, (_, i) => ({ id: `block-${i}`, type: "paragraph" as const, content: `original paragraph ${i}` })),
  relationships: [],
  views: {},
});
const live = (id = ID) => path.join(documentsDir, `${id}.json`);

function handlers(overrides: { generate?: (p: string) => Promise<OmniDocument>; edit?: (d: OmniDocument, i: string) => Promise<OmniDocument> } = {}) {
  const generate = vi.fn(overrides.generate ?? (async () => doc(NEW_ID, "Generated", 1)));
  const edit = vi.fn(overrides.edit ?? (async (d: OmniDocument) => ({ ...d, title: "Edited" })));
  return { generateMock: generate, editMock: edit, ...createAiHandlers({ storage, generate, edit, log: () => undefined }) };
}

describe("POST /api/ai/edit never writes (T1.7)", () => {
  it("returns the proposed document, marks it as not persisted, and leaves the stored file byte-identical", async () => {
    await storage.create(ID, doc(ID, "Stored", 3));
    const before = readFileSync(live());
    const h = handlers();
    const res = fakeRes();

    await h.edit(req({ documentId: ID, instruction: "  improve it  " }), res);

    expect(res.statusCode).toBe(200);
    expect(res.headers.Deprecation).toBe("true");
    expect(res.body).toMatchObject({ success: true, persisted: false, document: { id: ID, title: "Edited" } });
    expect(h.editMock).toHaveBeenCalledWith(expect.objectContaining({ id: ID, title: "Stored" }), "improve it", expect.anything());
    expect(readFileSync(live()).equals(before)).toBe(true);
    expect(existsSync(path.join(historyDir, ID))).toBe(false); // nothing was overwritten, so nothing to snapshot
  });

  it("returns the change set that turns the stored document into the AI result, and never saves it", async () => {
    await storage.create(ID, doc(ID, "Stored", 2));
    const before = readFileSync(live());
    const h = handlers({
      edit: async (d) => ({
        ...d,
        title: "Renamed",
        blocks: [{ ...d.blocks[0], content: "rewritten" }, d.blocks[1], { id: "new-1", type: "paragraph", content: "added" }],
      }),
    });
    const res = fakeRes();
    await h.edit(req({ documentId: ID, instruction: "tidy it" }), res);

    expect(res.statusCode).toBe(200);
    const body = res.body as { persisted: boolean; changeSet: { operations: { op: string }[] }; warnings: string[]; document: OmniDocument };
    expect(body.persisted).toBe(false);
    expect(body.changeSet.operations.map((o) => o.op)).toEqual(["setTitle", "updateBlock", "addBlock"]);
    expect(body.document.blocks.map((b) => b.id)).toEqual(["block-0", "block-1", "new-1"]);
    // Rewriting original text is flagged so the user can see it before applying.
    expect(body.warnings.join(" ")).toMatch(/original text/);
    expect(readFileSync(live()).equals(before)).toBe(true);
  });

  it("cannot be used to wipe a document: converting that drops the original blocks is refused (422) and nothing is saved", async () => {
    // The data-loss shape: the model "converts" the document and drops the original blocks.
    await storage.create(ID, doc(ID, "Original", 5));
    const before = readFileSync(live());
    const h = handlers({
      edit: async (d) => ({ ...d, blocks: [{ id: "concept-1", type: "concept", content: "Topic" }] }),
    });
    const res = fakeRes();
    await h.edit(req({ documentId: ID, instruction: "convert to a mind map" }), res);

    expect(res.statusCode).toBe(422);
    expect(res.body).toMatchObject({ success: false, persisted: false });
    expect((res.body as { message: string }).message).toMatch(/Nothing was changed/);
    expect(readFileSync(live()).equals(before)).toBe(true);
    expect(JSON.parse(readFileSync(live(), "utf8")).blocks).toHaveLength(5);
  });

  it("an additive result for another view is accepted as a proposal that keeps every original block", async () => {
    await storage.create(ID, doc(ID, "Original", 3));
    const before = readFileSync(live());
    const h = handlers({
      edit: async (d) => ({ ...d, blocks: [...d.blocks, { id: "concept-1", type: "concept", content: "Topic" }] }),
    });
    const res = fakeRes();
    await h.edit(req({ documentId: ID, instruction: "convert to a mind map" }), res);

    expect(res.statusCode).toBe(200);
    const body = res.body as { changeSet: { operations: { op: string }[] } };
    expect(body.changeSet.operations.map((o) => o.op)).toEqual(["addBlock"]);
    expect(readFileSync(live()).equals(before)).toBe(true);
  });

  it("a plain Text edit may not add blocks that another view owns (422), and nothing is saved", async () => {
    await storage.create(ID, doc(ID, "Stored", 2));
    const before = readFileSync(live());
    const h = handlers({
      edit: async (d) => ({ ...d, blocks: [...d.blocks, { id: "concept-9", type: "concept" as const, content: "Idea" }] }),
    });
    const res = fakeRes();
    await h.edit(req({ documentId: ID, instruction: "tidy the wording" }), res);
    expect(res.statusCode).toBe(422);
    expect((res.body as { message: string }).message).toMatch(/concept block belongs to the Mind Map view/);
    expect(readFileSync(live()).equals(before)).toBe(true);
  });

  it("refuses a result that does not fit the document, and a malformed result writes nothing", async () => {
    await storage.create(ID, doc(ID, "Stored", 2));
    const before = readFileSync(live());
    // A connection to a block that does not exist cannot be applied.
    const dangling = handlers({
      edit: async (d) => ({
        ...d,
        relationships: [{ id: "r1", sourceBlockId: "block-0", targetBlockId: "nope", type: "related" as const }],
      }),
    });
    const res = fakeRes();
    await dangling.edit(req({ documentId: ID, instruction: "link" }), res);
    expect(res.statusCode).toBe(422);

    // The model returning something that is not a document is an error, not a write.
    const malformed = handlers({ edit: async () => ({ nonsense: true }) as unknown as OmniDocument });
    const bad = fakeRes();
    await malformed.edit(req({ documentId: ID, instruction: "x" }), bad);
    expect(bad.statusCode).toBe(500);
    expect(readFileSync(live()).equals(before)).toBe(true);
  });

  it("validates input like before, and rejects ids that are not document ids", async () => {
    await storage.create(ID, doc(ID, "Stored"));
    const h = handlers();
    const cases: [unknown, number, string][] = [
      [{ instruction: "x" }, 400, "Please provide a document ID."],
      [{ documentId: "  ", instruction: "x" }, 400, "Please provide a document ID."],
      [{ documentId: ID }, 400, "Please provide an editing instruction."],
      [{ documentId: ID, instruction: "   " }, 400, "Please provide an editing instruction."],
      [{ documentId: ID, instruction: "x".repeat(8001) }, 400, "Instruction cannot exceed 8000 characters."],
      [{ documentId: "../../etc/passwd", instruction: "x" }, 400, "Invalid document ID."],
      [{ documentId: `${ID}/../${ID}`, instruction: "x" }, 400, "Invalid document ID."],
    ];
    for (const [body, status, message] of cases) {
      const res = fakeRes();
      await h.edit(req(body), res);
      expect(res.statusCode).toBe(status);
      expect(res.body).toEqual({ success: false, message });
    }
    expect(h.editMock).not.toHaveBeenCalled();
    const empty = fakeRes();
    await h.edit(req(undefined), empty);
    expect(empty.statusCode).toBe(400);
  });

  it("answers 404 for a missing document and 500 when the model fails, writing nothing in both cases", async () => {
    const h = handlers();
    const missing = fakeRes();
    await h.edit(req({ documentId: ID, instruction: "x" }), missing);
    expect(missing.statusCode).toBe(404);
    expect(h.editMock).not.toHaveBeenCalled();

    await storage.create(ID, doc(ID, "Stored", 2));
    const before = readFileSync(live());
    const failing = handlers({ edit: async () => { throw new Error("model unavailable"); } });
    const res = fakeRes();
    await failing.edit(req({ documentId: ID, instruction: "x" }), res);
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ success: false, persisted: false, message: "Unable to edit document." });
    expect(readFileSync(live()).equals(before)).toBe(true);
  });
});

describe("POST /api/ai/generate never creates a document (Phase 3)", () => {
  it("returns the generated document as an unsaved proposal and writes no file", async () => {
    const h = handlers();
    const res = fakeRes();
    await h.generate(req({ prompt: "  a document about tea  " }), res);
    expect(res.statusCode).toBe(200);
    expect(h.generateMock).toHaveBeenCalledWith("a document about tea", expect.anything());
    expect(res.body).toMatchObject({
      success: true,
      persisted: false,
      document: { id: NEW_ID, title: "Generated" },
      changeSet: { operations: [{ op: "addBlock", block: { id: "block-0" } }] },
    });
    expect(existsSync(live(NEW_ID))).toBe(false);
    expect(readdirSync(documentsDir)).toEqual([]);
  });

  it("cannot overwrite an existing document even when the generated id collides with it", async () => {
    await storage.create(ID, doc(ID, "Precious", 4));
    const before = readFileSync(live());
    const h = handlers({ generate: async () => doc(ID, "Collides with an existing id", 1) });
    const res = fakeRes();
    await h.generate(req({ prompt: "anything" }), res);
    // It is only a proposal; nothing is written, so there is nothing to overwrite.
    expect(res.statusCode).toBe(200);
    expect((res.body as { persisted: boolean }).persisted).toBe(false);
    expect(readFileSync(live()).equals(before)).toBe(true);
    expect(existsSync(path.join(historyDir, ID))).toBe(false);
  });

  it("refuses a result that cannot be turned into a valid change set, and creates nothing", async () => {
    const h = handlers({
      generate: async () => ({
        ...doc(NEW_ID, "Broken", 1),
        relationships: [{ id: "r", sourceBlockId: "block-0", targetBlockId: "ghost", type: "related" as const }],
      }),
    });
    const res = fakeRes();
    await h.generate(req({ prompt: "x" }), res);
    expect(res.statusCode).toBe(422);
    expect(readdirSync(documentsDir)).toEqual([]);
  });

  it("validates the prompt and reports model failures without creating files", async () => {
    const h = handlers();
    for (const [body, message] of [
      [{}, "Please provide a prompt."],
      [{ prompt: "   " }, "Please provide a prompt."],
      [{ prompt: 5 }, "Please provide a prompt."],
      [{ prompt: "x".repeat(8001) }, "Prompt cannot exceed 8000 characters."],
    ] as [unknown, string][]) {
      const res = fakeRes();
      await h.generate(req(body), res);
      expect(res.statusCode).toBe(400);
      expect(res.body).toEqual({ success: false, message });
    }
    const failing = handlers({ generate: async () => { throw new Error("quota"); } });
    const res = fakeRes();
    await failing.generate(req({ prompt: "x" }), res);
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ success: false, persisted: false, message: "Unable to generate document using AI." });
    expect(readdirSync(documentsDir)).toEqual([]);
  });
});
