/**
 * Regression tests over real HTTP: the documents router behind the real Express
 * body parser, as mounted in server/src/index.ts.
 *
 * These pin two behaviours that the server had before the storage module existed
 * and that must not change:
 *   - POST /api/documents with no request body  ->  HTTP 500 "Unable to create document."
 *   - PUT  /api/documents/:id with no request body -> HTTP 400 "Unable to save document."
 *
 * The server listens on a random free port on 127.0.0.1 and uses a temporary data
 * folder. Nothing here touches server/data or port 3001.
 */
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, readdirSync, rmSync, existsSync } from "node:fs";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { OmniDocument } from "@shared/document";
import { createDocumentsRouter } from "../../server/src/routes/documents";
import { createDocumentStorage, type DocumentStorage } from "../../server/src/storage/documentStorage";

// express is a dependency of the server package, not of the frontend package.
const serverRequire = createRequire(path.resolve(__dirname, "..", "..", "server", "package.json"));
const express = serverRequire("express") as typeof import("express");

const ID = "11111111-1111-4111-8111-111111111111";

let root: string;
let storage: DocumentStorage;
let server: Server;
let base: string;
let seenBody: { value: unknown; set: boolean } = { value: undefined, set: false };

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), "omni-http-test-"));
  storage = createDocumentStorage({
    documentsDir: path.join(root, "documents"),
    historyDir: path.join(root, "history"),
    onWarning: () => undefined,
  });
  const app = express();
  app.use(express.json()); // same global parser as index.ts
  // A probe to record what Express hands to a handler when the request has no body.
  app.post("/probe", (req, res) => {
    seenBody = { value: req.body, set: true };
    res.json({ ok: true });
  });
  app.use("/api/documents", createDocumentsRouter(storage, { log: () => undefined }));
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
  rmSync(path.join(root, "documents"), { recursive: true, force: true });
  rmSync(path.join(root, "history"), { recursive: true, force: true });
  seenBody = { value: undefined, set: false };
});

const doc = (id: string, title: string): OmniDocument => ({
  id,
  title,
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks: [],
  relationships: [],
  views: {},
});
const documentsDir = () => path.join(root, "documents");
const files = () => (existsSync(documentsDir()) ? readdirSync(documentsDir()).filter((n) => n.endsWith(".json")) : []);

describe("assumption these regression tests rely on", () => {
  it("Express leaves req.body undefined when the request has no body", async () => {
    const res = await fetch(`${base}/probe`, { method: "POST" });
    expect(res.status).toBe(200);
    expect(seenBody.set).toBe(true);
    expect(seenBody.value).toBeUndefined();
  });
});

describe("POST /api/documents with no request body (original behaviour: HTTP 500)", () => {
  it("answers 500 'Unable to create document.' and creates no file", async () => {
    const res = await fetch(`${base}/api/documents`, { method: "POST" });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ success: false, message: "Unable to create document." });
    expect(files()).toEqual([]);
  });

  it("still creates a document when the body is {} (default title) or has a title", async () => {
    const empty = await fetch(`${base}/api/documents`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(empty.status).toBe(201);
    expect(((await empty.json()) as { document: OmniDocument }).document.title).toBe("Untitled document");

    const titled = await fetch(`${base}/api/documents`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Alpha" }),
    });
    expect(titled.status).toBe(201);
    expect(((await titled.json()) as { document: OmniDocument }).document.title).toBe("Alpha");
    expect(files()).toHaveLength(2);
  });
});

describe("PUT /api/documents/:id with no request body (original behaviour: HTTP 400 'Unable to save document.')", () => {
  it("answers 400 'Unable to save document.' and leaves the stored file and history untouched", async () => {
    await storage.create(ID, doc(ID, "keep me"));
    const file = path.join(documentsDir(), `${ID}.json`);
    const before = readFileSync(file);

    const res = await fetch(`${base}/api/documents/${ID}`, { method: "PUT" });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ success: false, message: "Unable to save document." });
    expect(readFileSync(file).equals(before)).toBe(true);
    expect(existsSync(path.join(root, "history", ID))).toBe(false);
  });

  it("still reports a mismatched id with its own message, and still saves a valid body", async () => {
    await storage.create(ID, doc(ID, "before"));
    const mismatch = await fetch(`${base}/api/documents/${ID}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(doc("22222222-2222-4222-8222-222222222222", "other")),
    });
    expect(mismatch.status).toBe(400);
    expect(await mismatch.json()).toEqual({ success: false, message: "Document ID does not match." });

    const saved = await fetch(`${base}/api/documents/${ID}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(doc(ID, "after")),
    });
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as { document: OmniDocument }).document.title).toBe("after");
  });
});
