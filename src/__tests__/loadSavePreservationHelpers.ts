/**
 * Shared helpers for the T4.11 load/save preservation tests (not a test file).
 * Fixtures and temporary directories only. Nothing here reads server/data.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Request, Response } from "express";
import { createDocumentHandlers } from "../../server/src/routes/documents";
import { createDocumentStorage } from "../../server/src/storage/documentStorage";

export type Json = Record<string, unknown>;

export const FIXTURE_DIR = path.resolve(__dirname, "..", "..", "fixtures", "sandbox");
export const SERVER_ID = "33333333-3333-4333-8333-333333333333";

export const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

export function readFixture(name: string): Json {
  return JSON.parse(readFileSync(path.join(FIXTURE_DIR, name), "utf8")) as Json;
}

/** The document without the field the server (and the store) legitimately refresh on every save. */
export const withoutUpdatedAt = (doc: unknown): Json => {
  const copy = clone(doc) as Json;
  delete copy.updatedAt;
  return copy;
};

/** The expected result of editing one block's content: everything else is exactly as it was. */
export function expectedAfterEdit(original: Json, blockId: string, content: unknown): Json {
  const copy = clone(original);
  const block = (copy.blocks as Json[]).find((b) => b.id === blockId);
  if (!block) throw new Error(`no block ${blockId}`);
  block.content = content;
  return withoutUpdatedAt(copy);
}

type FakeRes = Response & { statusCode: number; body: unknown };
function fakeRes(): FakeRes {
  const res = {
    statusCode: 200,
    body: undefined as unknown,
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
  };
  return res as unknown as FakeRes;
}

/** A real storage and the real /api/documents handlers, in a temporary data directory. */
export function createTempServer() {
  const root = mkdtempSync(path.join(tmpdir(), "omni-preserve-test-"));
  const documentsDir = path.join(root, "documents");
  const historyDir = path.join(root, "history");
  mkdirSync(documentsDir, { recursive: true });
  const storage = createDocumentStorage({ documentsDir, historyDir, onWarning: () => undefined });
  const handlers = createDocumentHandlers(storage, { log: () => undefined });
  const file = (id = SERVER_ID) => path.join(documentsDir, `${id}.json`);

  return {
    root,
    /** Put a raw document on disk, as an older version of the app (or another tool) left it. */
    seed(doc: Json) {
      writeFileSync(file(String(doc.id)), JSON.stringify(doc, null, 2), "utf8");
    },
    /** The parsed JSON of the stored file. */
    stored(id = SERVER_ID): Json {
      return JSON.parse(readFileSync(file(id), "utf8")) as Json;
    },
    async get(id = SERVER_ID): Promise<Json> {
      const res = fakeRes();
      await handlers.get({ params: { id } } as unknown as Request, res);
      const body = res.body as { success: boolean; document: Json };
      if (res.statusCode !== 200 || !body.success) throw new Error(`GET failed (${res.statusCode})`);
      return body.document;
    },
    async put(doc: Json): Promise<Json> {
      const res = fakeRes();
      // The wire: the request body is JSON text, so nothing but JSON can arrive.
      await handlers.put({ params: { id: String(doc.id) }, body: clone(doc) } as unknown as Request, res);
      const body = res.body as { success: boolean; document: Json };
      if (res.statusCode !== 200 || !body.success) throw new Error(`PUT failed (${res.statusCode})`);
      return body.document;
    },
    cleanup() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}
