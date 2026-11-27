/**
 * Phase 1 (T1.5, T1.7): /api/documents route handlers over the snapshot storage.
 * The handlers are called with fake request and response objects, like the other
 * route tests. Storage lives in a temporary directory. Nothing here touches server/data.
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import * as nodeFs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Request, Response } from "express";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OmniDocument } from "@shared/document";
import {
  SNAPSHOT_FAILED_MESSAGE,
  createDocumentHandlers,
  createDocumentsRouter,
} from "../../server/src/routes/documents";
import { createDocumentStorage, type DocumentStorage, type StorageFs } from "../../server/src/storage/documentStorage";

const ID = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

let root: string;
let documentsDir: string;
let historyDir: string;
let tick: number;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "omni-routes-test-"));
  documentsDir = path.join(root, "documents");
  historyDir = path.join(root, "history");
  mkdirSync(documentsDir, { recursive: true });
  tick = 1_700_000_000_000;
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
const req = (parts: { params?: Record<string, string>; body?: unknown }) => parts as unknown as Request;

const doc = (id: string, title: string, blocks = 0): OmniDocument => ({
  id,
  title,
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks: Array.from({ length: blocks }, (_, i) => ({ id: `b${i}`, type: "paragraph" as const, content: `text ${i}` })),
  relationships: [],
  views: {},
});

function setup(fsOverride: Partial<StorageFs> = {}) {
  const storage: DocumentStorage = createDocumentStorage({
    documentsDir,
    historyDir,
    now: () => tick++,
    onWarning: () => undefined,
    fs: fsOverride,
  });
  const logged: string[] = [];
  const handlers = createDocumentHandlers(storage, {
    now: () => "2026-02-02T00:00:00.000Z",
    newId: () => ID,
    log: (message) => logged.push(message),
  });
  return { storage, handlers, logged };
}
const live = (id = ID) => path.join(documentsDir, `${id}.json`);
const snapshots = (id = ID) => (existsSync(path.join(historyDir, id)) ? readdirSync(path.join(historyDir, id)).sort() : []);
const brokenSnapshots: Partial<StorageFs> = {
  open: (async (file: string, flags?: string) => {
    if (String(file).startsWith(historyDir)) throw Object.assign(new Error("injected"), { code: "EIO" });
    return nodeFs.open(file, flags);
  }) as unknown as StorageFs["open"],
};

describe("create, list and get keep their behaviour", () => {
  it("creates an empty document (201) with the default or a given title", async () => {
    const { handlers } = setup();
    const res = fakeRes();
    await handlers.create(req({ body: { title: "My doc" } }), res);
    expect(res.statusCode).toBe(201);
    expect(res.body).toMatchObject({ success: true, document: { id: ID, title: "My doc", blocks: [] } });
    expect(JSON.parse(readFileSync(live(), "utf8")).title).toBe("My doc");

    const again = fakeRes();
    await handlers.create(req({ body: {} }), again); // same id: refused, not overwritten
    expect(again.statusCode).toBe(500);
    expect(JSON.parse(readFileSync(live(), "utf8")).title).toBe("My doc");
  });

  it("uses the default title when the body has no title", async () => {
    const { handlers } = setup();
    const res = fakeRes();
    await handlers.create(req({ body: {} }), res);
    expect(res.statusCode).toBe(201);
    expect((res.body as { document: OmniDocument }).document.title).toBe("Untitled document");
  });

  // Regression: behaviour from before the storage module existed. With no request body
  // Express leaves req.body undefined; the original handler threw and answered HTTP 500.
  it("POST with NO request body answers 500 and creates nothing (as before)", async () => {
    const { handlers, logged } = setup();
    const res = fakeRes();
    await handlers.create(req({}), res); // req.body is undefined
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ success: false, message: "Unable to create document." });
    expect(readdirSync(documentsDir)).toEqual([]);
    expect(logged).toContain("Create document error:");
  });

  // Regression: same original behaviour when the body is present but is not an object we can read.
  it("POST with a non-string title is still a 500 (as before)", async () => {
    const { handlers } = setup();
    const res = fakeRes();
    await handlers.create(req({ body: { title: 123 } }), res);
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ success: false, message: "Unable to create document." });
    expect(readdirSync(documentsDir)).toEqual([]);
  });

  it("lists and gets documents; 400 for a bad id and 404 for a missing one", async () => {
    const { storage, handlers } = setup();
    await storage.create(ID, doc(ID, "one"));
    const list = fakeRes();
    await handlers.list(req({}), list);
    expect((list.body as { documents: OmniDocument[] }).documents.map((d) => d.title)).toEqual(["one"]);

    const ok = fakeRes();
    await handlers.get(req({ params: { id: ID } }), ok);
    expect(ok.statusCode).toBe(200);
    const missing = fakeRes();
    await handlers.get(req({ params: { id: OTHER } }), missing);
    expect(missing.statusCode).toBe(404);
    const bad = fakeRes();
    await handlers.get(req({ params: { id: "../x" } }), bad);
    expect(bad.statusCode).toBe(400);
    expect(bad.body).toEqual({ success: false, message: "Invalid document ID." });
  });
});

describe("saving (PUT)", () => {
  it("saves, keeps createdAt, stamps updatedAt, and snapshots the replaced version", async () => {
    const { storage, handlers } = setup();
    await storage.create(ID, doc(ID, "before", 2));
    const before = readFileSync(live());

    const res = fakeRes();
    await handlers.put(req({ params: { id: ID }, body: { ...doc(ID, "after", 3), createdAt: "1999-01-01T00:00:00.000Z" } }), res);

    expect(res.statusCode).toBe(200);
    const saved = (res.body as { document: OmniDocument }).document;
    expect(saved.title).toBe("after");
    expect(saved.createdAt).toBe("2026-01-01T00:00:00.000Z"); // from the stored document
    expect(saved.updatedAt).toBe("2026-02-02T00:00:00.000Z");
    const files = snapshots();
    expect(files).toHaveLength(1);
    expect(readFileSync(path.join(historyDir, ID, files[0])).equals(before)).toBe(true);
  });

  it("fails closed: HTTP 500 SNAPSHOT_FAILED and the stored file is unchanged", async () => {
    const { storage, handlers, logged } = setup(brokenSnapshots);
    await storage.create(ID, doc(ID, "precious", 5));
    const before = readFileSync(live());

    const res = fakeRes();
    await handlers.put(req({ params: { id: ID }, body: doc(ID, "must not be saved") }), res);

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ success: false, code: "SNAPSHOT_FAILED", message: SNAPSHOT_FAILED_MESSAGE });
    expect(readFileSync(live()).equals(before)).toBe(true);
    expect(logged.some((m) => m.includes("snapshot failed"))).toBe(true);
  });

  it("keeps the existing error responses and creates no snapshot for them", async () => {
    const { storage, handlers } = setup();
    await storage.create(ID, doc(ID, "keep", 1));
    const before = readFileSync(live());

    const mismatch = fakeRes();
    await handlers.put(req({ params: { id: ID }, body: doc(OTHER, "wrong id") }), mismatch);
    expect(mismatch.statusCode).toBe(400);
    expect(mismatch.body).toEqual({ success: false, message: "Document ID does not match." });

    const invalid = fakeRes();
    await handlers.put(req({ params: { id: ID }, body: { id: ID, title: "" } }), invalid);
    expect(invalid.statusCode).toBe(400);
    expect(invalid.body).toEqual({ success: false, message: "Unable to save document." });

    const missing = fakeRes();
    await handlers.put(req({ params: { id: OTHER }, body: doc(OTHER, "x") }), missing);
    expect(missing.statusCode).toBe(404);

    const badId = fakeRes();
    await handlers.put(req({ params: { id: "nope" }, body: {} }), badId);
    expect(badId.statusCode).toBe(400);

    expect(snapshots()).toEqual([]);
    expect(readFileSync(live()).equals(before)).toBe(true);
  });

  // Regression: with NO request body the original answered 400 "Unable to save document."
  // (reading req.body.id threw), not the "Document ID does not match." message.
  it("PUT with NO request body answers 400 'Unable to save document.' and changes nothing (as before)", async () => {
    const { storage, handlers, logged } = setup();
    await storage.create(ID, doc(ID, "keep", 2));
    const before = readFileSync(live());

    const res = fakeRes();
    await handlers.put(req({ params: { id: ID } }), res); // req.body is undefined

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ success: false, message: "Unable to save document." });
    expect(snapshots()).toEqual([]);
    expect(readFileSync(live()).equals(before)).toBe(true);
    expect(logged).toContain("Save document error:");
  });

  it("PUT with a body whose id differs still says 'Document ID does not match.'", async () => {
    const { storage, handlers } = setup();
    await storage.create(ID, doc(ID, "keep"));
    const res = fakeRes();
    await handlers.put(req({ params: { id: ID }, body: {} }), res);
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ success: false, message: "Document ID does not match." });
  });
});

describe("deleting (DELETE)", () => {
  it("snapshots, then deletes", async () => {
    const { storage, handlers } = setup();
    await storage.create(ID, doc(ID, "bye", 2));
    const before = readFileSync(live());
    const res = fakeRes();
    await handlers.remove(req({ params: { id: ID } }), res);
    expect(res.statusCode).toBe(200);
    expect(existsSync(live())).toBe(false);
    expect(readFileSync(path.join(historyDir, ID, snapshots()[0])).equals(before)).toBe(true);
  });

  it("fails closed when the snapshot cannot be created", async () => {
    const { storage, handlers } = setup(brokenSnapshots);
    await storage.create(ID, doc(ID, "stay"));
    const res = fakeRes();
    await handlers.remove(req({ params: { id: ID } }), res);
    expect(res.statusCode).toBe(500);
    expect((res.body as { code: string }).code).toBe("SNAPSHOT_FAILED");
    expect(existsSync(live())).toBe(true);
  });

  it("answers 404 for a missing document and 400 for a bad id", async () => {
    const { handlers } = setup();
    const missing = fakeRes();
    await handlers.remove(req({ params: { id: OTHER } }), missing);
    expect(missing.statusCode).toBe(404);
    const bad = fakeRes();
    await handlers.remove(req({ params: { id: "x" } }), bad);
    expect(bad.statusCode).toBe(400);
  });
});

describe("history and restore (HTTP layer)", () => {
  it("lists versions and restores the first one exactly", async () => {
    const { storage, handlers } = setup();
    await storage.create(ID, doc(ID, "v0", 1));
    const v0 = readFileSync(live());
    await handlers.put(req({ params: { id: ID }, body: doc(ID, "v1", 2) }), fakeRes());
    await handlers.put(req({ params: { id: ID }, body: doc(ID, "v2", 3) }), fakeRes());

    const history = fakeRes();
    await handlers.history(req({ params: { id: ID } }), history);
    const versions = (history.body as { versions: { versionId: string; title: string; blockCount: number }[] }).versions;
    expect(versions.map((v) => v.title)).toEqual(["v1", "v0"]);

    const restore = fakeRes();
    await handlers.restore(req({ params: { id: ID, versionId: versions[1].versionId } }), restore);
    expect(restore.statusCode).toBe(200);
    expect((restore.body as { document: OmniDocument }).document.title).toBe("v0");
    expect(readFileSync(live()).equals(v0)).toBe(true);
    expect(snapshots()).toHaveLength(3); // the replaced "v2" was kept too
  });

  it("restores a deleted document", async () => {
    const { storage, handlers } = setup();
    await storage.create(ID, doc(ID, "gone", 2));
    const before = readFileSync(live());
    await handlers.remove(req({ params: { id: ID } }), fakeRes());
    const [version] = await storage.listHistory(ID);
    const res = fakeRes();
    await handlers.restore(req({ params: { id: ID, versionId: version.versionId } }), res);
    expect(res.statusCode).toBe(200);
    expect(readFileSync(live()).equals(before)).toBe(true);
  });

  it("validates ids and reports unknown versions", async () => {
    const { storage, handlers } = setup();
    await storage.create(ID, doc(ID, "x"));
    const badId = fakeRes();
    await handlers.restore(req({ params: { id: "x", versionId: "1700000000000-0001-aaaaaaaa" } }), badId);
    expect(badId.statusCode).toBe(400);
    const badVersion = fakeRes();
    await handlers.restore(req({ params: { id: ID, versionId: "../../x" } }), badVersion);
    expect(badVersion.statusCode).toBe(400);
    expect(badVersion.body).toEqual({ success: false, message: "Invalid version ID." });
    const unknown = fakeRes();
    await handlers.restore(req({ params: { id: ID, versionId: "1700000000000-0001-aaaaaaaa" } }), unknown);
    expect(unknown.statusCode).toBe(404);
    const historyBad = fakeRes();
    await handlers.history(req({ params: { id: "x" } }), historyBad);
    expect(historyBad.statusCode).toBe(400);
  });

  it("does not restore when the pre-restore snapshot fails (500, file unchanged)", async () => {
    const good = setup();
    await good.storage.create(ID, doc(ID, "v0"));
    await good.handlers.put(req({ params: { id: ID }, body: doc(ID, "v1") }), fakeRes());
    const [target] = await good.storage.listHistory(ID);
    const current = readFileSync(live());

    const broken = setup(brokenSnapshots);
    const res = fakeRes();
    await broken.handlers.restore(req({ params: { id: ID, versionId: target.versionId } }), res);
    expect(res.statusCode).toBe(500);
    expect((res.body as { code: string }).code).toBe("SNAPSHOT_FAILED");
    expect(readFileSync(live()).equals(current)).toBe(true);
  });

  it("reports an unusable snapshot as RESTORE_FAILED", async () => {
    const { storage, handlers } = setup();
    await storage.create(ID, doc(ID, "x"));
    mkdirSync(path.join(historyDir, ID), { recursive: true });
    writeFileSync(path.join(historyDir, ID, "1700000000000-0001-aaaaaaaa.json"), "{ nope");
    const res = fakeRes();
    await handlers.restore(req({ params: { id: ID, versionId: "1700000000000-0001-aaaaaaaa" } }), res);
    expect(res.statusCode).toBe(500);
    expect((res.body as { code: string }).code).toBe("RESTORE_FAILED");
  });
});

describe("router wiring", () => {
  it("exposes the original routes plus history and restore", () => {
    const { storage } = setup();
    const router = createDocumentsRouter(storage) as unknown as {
      stack: { route?: { path: string; methods: Record<string, boolean> } }[];
    };
    const routes = router.stack
      .filter((layer) => layer.route)
      .map((layer) => `${Object.keys(layer.route!.methods).join(",").toUpperCase()} ${layer.route!.path}`)
      .sort();
    expect(routes).toEqual([
      "DELETE /:id",
      "GET /",
      "GET /:id",
      "GET /:id/history",
      "POST /",
      "POST /:id/history/:versionId/restore",
      "PUT /:id",
    ]);
  });
});
