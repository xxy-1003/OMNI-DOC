/**
 * Phase 2: the API client calls for deleting a document and for history and restore.
 * The real api module runs against a stubbed fetch. No network is used.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Call = { url: string; method: string };
const calls: Call[] = [];

function respond(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => {
      if (body === undefined) throw new Error("no body");
      return body;
    },
  };
}

async function loadApi(handler: (url: string, method: string) => ReturnType<typeof respond>) {
  vi.stubEnv("VITE_API_URL", "http://localhost:3101");
  vi.stubGlobal("fetch", async (url: string, init?: { method?: string }) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method });
    return handler(url, method);
  });
  vi.resetModules();
  return import("../services/api");
}

beforeEach(() => {
  calls.length = 0;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

const ID = "11111111-1111-4111-8111-111111111111";
const VERSION = "1700000000000-0001-aaaaaaaa";

describe("deleteDocument", () => {
  it("sends DELETE to the configured server", async () => {
    const api = await loadApi(() => respond(200, { success: true }));
    await api.deleteDocument(ID);
    expect(calls).toEqual([{ url: `http://localhost:3101/api/documents/${ID}`, method: "DELETE" }]);
  });

  it("surfaces the server's message on failure, with a fallback", async () => {
    const withMessage = await loadApi(() =>
      respond(500, { success: false, code: "SNAPSHOT_FAILED", message: "A safety snapshot could not be created." })
    );
    await expect(withMessage.deleteDocument(ID)).rejects.toThrow("A safety snapshot could not be created.");
    const bare = await loadApi(() => respond(502, undefined));
    await expect(bare.deleteDocument(ID)).rejects.toThrow("Failed to delete document");
  });
});

describe("getDocumentHistory", () => {
  it("returns the versions the server lists, newest first", async () => {
    const versions = [
      { versionId: "b", savedAt: "2026-02-01T00:00:00.000Z", title: "Two", blockCount: 2 },
      { versionId: "a", savedAt: "2026-01-01T00:00:00.000Z", title: "One", blockCount: 1 },
    ];
    const api = await loadApi(() => respond(200, { success: true, versions }));
    await expect(api.getDocumentHistory(ID)).resolves.toEqual(versions);
    expect(calls).toEqual([{ url: `http://localhost:3101/api/documents/${ID}/history`, method: "GET" }]);
  });

  it("fails with the server's message, or a fallback", async () => {
    const api = await loadApi(() => respond(400, { success: false, message: "Invalid document ID." }));
    await expect(api.getDocumentHistory("x")).rejects.toThrow("Invalid document ID.");
    const bare = await loadApi(() => respond(500, undefined));
    await expect(bare.getDocumentHistory(ID)).rejects.toThrow("Failed to load document history");
  });
});

describe("restoreDocumentVersion", () => {
  it("POSTs to the restore endpoint and returns the restored document", async () => {
    const document = { id: ID, title: "Restored" };
    const api = await loadApi(() => respond(200, { success: true, document }));
    await expect(api.restoreDocumentVersion(ID, VERSION)).resolves.toEqual(document);
    expect(calls).toEqual([{ url: `http://localhost:3101/api/documents/${ID}/history/${VERSION}/restore`, method: "POST" }]);
  });

  it("surfaces SNAPSHOT_FAILED and not-found messages from the server", async () => {
    const snap = await loadApi(() =>
      respond(500, { success: false, code: "SNAPSHOT_FAILED", message: "The document could not be changed because a safety snapshot could not be created." })
    );
    await expect(snap.restoreDocumentVersion(ID, VERSION)).rejects.toThrow(/safety snapshot/);
    const missing = await loadApi(() => respond(404, { success: false, message: "Version not found." }));
    await expect(missing.restoreDocumentVersion(ID, VERSION)).rejects.toThrow("Version not found.");
    const bare = await loadApi(() => respond(500, undefined));
    await expect(bare.restoreDocumentVersion(ID, VERSION)).rejects.toThrow("Failed to restore document version");
  });
});
