/**
 * Save-queue regression tests.
 *
 * We test queue behaviour by driving store actions and observing
 * how many times the mock API's saveDocument is called.
 *
 * The module-level saveQueue lives in documentStore.ts; we validate
 * observable effects: call counts, final store state, isSaving flag.
 *
 * The store imports from "../services/api" which we mock at module level.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { OmniDocument } from "@shared/document";

// ---------------------------------------------------------------------------
// Mock the API module before importing the store.
// All functions must be listed; the mock replaces the entire module.
// ---------------------------------------------------------------------------

const mockSave = vi.fn<(doc: OmniDocument) => Promise<OmniDocument>>();
const mockGetDocument = vi.fn<(id: string) => Promise<OmniDocument>>();

vi.mock("../services/api", () => ({
  saveDocument: (doc: OmniDocument) => mockSave(doc),
  getDocument: (id: string) => mockGetDocument(id),
  getAllDocuments: async () => [],
  createDocument: async () => { throw new Error("not mocked"); },
  checkBackendHealth: async () => ({ ok: true }),
  generateAIDocument: async () => { throw new Error("not mocked"); },
  editAIDocument: async () => { throw new Error("not mocked"); },
}));

// Import store AFTER the mock is in place
import { useDocumentStore } from "../store/documentStore";
import { createEmptyDocument } from "../core/document";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Flush the microtask queue several rounds to drain promise chains. */
async function flushMicrotasks(rounds = 15): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
}

function getStore() {
  return useDocumentStore.getState();
}

/** Seed the store with a saved document and reset all mocks. */
function seedDocument(doc: OmniDocument) {
  useDocumentStore.setState({
    document: doc,
    documents: [doc],
    isSaving: false,
    error: null,
  });
  mockSave.mockReset();
  mockGetDocument.mockReset();
}

/** Create a deferred promise that can be resolved or rejected externally. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { resolve, reject, promise };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("save queue", () => {
  beforeEach(() => {
    const doc = createEmptyDocument("Test doc");
    seedDocument(doc);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("rapid edits: only 1st and coalesced last snapshot reach the server", async () => {
    const doc = getStore().document;
    seedDocument(doc);

    // Two deferred saves: one for the in-flight, one for the coalesced pending
    const d1 = deferred<OmniDocument>();
    const d2 = deferred<OmniDocument>();
    let saveCallCount = 0;

    mockSave.mockImplementation((d: OmniDocument) => {
      saveCallCount++;
      if (saveCallCount === 1) return d1.promise.then(() => ({ ...d }));
      return d2.promise.then(() => ({ ...d }));
    });

    // Fire 3 title updates without awaiting — simulates rapid edits
    const p1 = getStore().updateTitle("Title-1");
    const p2 = getStore().updateTitle("Title-2");
    const p3 = getStore().updateTitle("Title-3");

    // Let the first save start (but not resolve)
    await flushMicrotasks();
    expect(saveCallCount).toBe(1); // only the in-flight save

    // Resolve the first save
    d1.resolve({ ...doc });
    await flushMicrotasks();

    // The pending coalesced save should now be in flight
    expect(saveCallCount).toBe(2); // coalesced last fired

    // Resolve the second save
    d2.resolve({ ...doc });
    await Promise.allSettled([p1, p2, p3]);
    await flushMicrotasks();

    // Server was called exactly twice — 2nd save was coalesced (Title-2 discarded)
    expect(saveCallCount).toBe(2);
  });

  it("failed save sets error and does not revert in-memory document", async () => {
    const doc = getStore().document;
    const docWithEdit = { ...doc, title: "My important edit" };
    seedDocument(doc);

    mockSave.mockRejectedValueOnce(new Error("Network failure"));

    // Apply the edit to store in-memory (as block operations do)
    useDocumentStore.setState({ document: docWithEdit });

    // Trigger save through the store action
    await getStore().saveCurrentDocument().catch(() => {});
    await flushMicrotasks();

    const state = getStore();
    // Error must be set
    expect(state.error).not.toBeNull();
    expect(state.error).toContain("Network failure");
    // In-memory document must NOT be reverted — the edit survives
    expect(state.document.title).toBe("My important edit");
    // isSaving must be cleared
    expect(state.isSaving).toBe(false);
  });

  it("isSaving is true while a save is in flight", async () => {
    const doc = getStore().document;
    seedDocument(doc);

    const d = deferred<OmniDocument>();
    mockSave.mockImplementationOnce(() => d.promise);

    // Start a save (don't await — it's in flight)
    getStore().saveCurrentDocument();
    await flushMicrotasks();

    expect(getStore().isSaving).toBe(true);

    // Resolve the in-flight save
    d.resolve({ ...doc });
    await flushMicrotasks();

    expect(getStore().isSaving).toBe(false);
  });

  it("document switch: drains in-flight save for old doc before switching", async () => {
    const oldDoc = createEmptyDocument("Old doc");
    const newDoc = createEmptyDocument("New doc");
    seedDocument(oldDoc);

    // Slow save for oldDoc
    const saveD = deferred<OmniDocument>();
    let saveResolved = false;
    mockSave.mockImplementationOnce((d: OmniDocument) =>
      saveD.promise.then(() => {
        saveResolved = true;
        return { ...d };
      })
    );

    // getDocument returns newDoc immediately
    mockGetDocument.mockResolvedValueOnce(newDoc);

    // Trigger an in-flight save for the old doc
    getStore().saveCurrentDocument();
    await flushMicrotasks();
    expect(saveResolved).toBe(false); // save not yet resolved

    // openDocument should await the in-flight save before switching
    // We resolve the save mid-flight to simulate the drain happening
    const openPromise = getStore().openDocument(newDoc.id);

    // Resolve the pending save so the drain can complete
    saveD.resolve({ ...oldDoc });
    await openPromise;
    await flushMicrotasks();

    // The in-flight save should have resolved (drained)
    expect(saveResolved).toBe(true);
    // The store should now hold the new document
    expect(getStore().document.id).toBe(newDoc.id);
  });
});


describe("save queue regressions", () => {
  beforeEach(() => seedDocument(createEmptyDocument("Queue regression")));

  it("continues saving edits arriving during the second and third requests", async () => {
    const requests: { document: OmniDocument; completion: ReturnType<typeof deferred<OmniDocument>> }[] = [];
    mockSave.mockImplementation((document) => {
      const completion = deferred<OmniDocument>();
      requests.push({ document, completion });
      return completion.promise;
    });
    const first = getStore().updateTitle("First");
    const second = getStore().updateTitle("Second");
    requests[0].completion.resolve(requests[0].document);
    await first;
    await flushMicrotasks();
    const third = getStore().updateTitle("Third");
    requests[1].completion.resolve(requests[1].document);
    await second;
    await flushMicrotasks();
    expect(requests).toHaveLength(3);
    expect(getStore().document.title).toBe("Third");
    expect(getStore().isSaving).toBe(true);
    const fourth = getStore().updateTitle("Fourth");
    requests[2].completion.resolve(requests[2].document);
    await third;
    await flushMicrotasks();
    expect(requests).toHaveLength(4);
    requests[3].completion.resolve(requests[3].document);
    await fourth;
    expect(requests.map((r) => r.document.title)).toEqual(["First", "Second", "Third", "Fourth"]);
    expect(getStore().document.title).toBe("Fourth");
    expect(getStore().isSaving).toBe(false);
  });

  it("keeps mutation promises pending until persistence and rejects on failure", async () => {
    const request = deferred<OmniDocument>();
    mockSave.mockReturnValueOnce(request.promise);
    let settled = false;
    const mutation = getStore().addContentBlock("concept", "Keep this edit");
    const checked = expect(mutation).rejects.toThrow("Offline");
    void mutation.then(() => { settled = true; }, () => { settled = true; });
    await flushMicrotasks();
    expect(settled).toBe(false);
    request.reject(new Error("Offline"));
    await checked;
    expect(getStore().document.blocks[0].content).toBe("Keep this edit");
    expect(getStore().error).toBe("Offline");
    expect(getStore().isSaving).toBe(false);

    mockSave.mockImplementationOnce(async (document) => document);
    await getStore().saveCurrentDocument();
    expect(getStore().error).toBeNull();
    expect(getStore().isSaving).toBe(false);
    expect(mockSave.mock.calls[1][0].blocks[0].content).toBe("Keep this edit");
  });

  it("waits for the coalesced snapshot rather than only the initial request", async () => {
    const firstRequest = deferred<OmniDocument>();
    const lastRequest = deferred<OmniDocument>();
    mockSave.mockReturnValueOnce(firstRequest.promise).mockReturnValueOnce(lastRequest.promise);
    const first = getStore().updateTitle("First");
    const second = getStore().updateTitle("Second");
    let lastSettled = false;
    const last = getStore().updateTitle("Last");
    void last.then(() => { lastSettled = true; });
    firstRequest.resolve(mockSave.mock.calls[0][0]);
    await first;
    await flushMicrotasks();
    expect(lastSettled).toBe(false);
    expect(mockSave.mock.calls[1][0].title).toBe("Last");
    lastRequest.resolve(mockSave.mock.calls[1][0]);
    await Promise.all([second, last]);
    expect(lastSettled).toBe(true);
  });

  it("does not replace newer edits sharing the same timestamp", async () => {
    const clock = vi.spyOn(Date.prototype, "toISOString").mockReturnValue("2026-11-13T00:00:00.000Z");
    try {
      const firstRequest = deferred<OmniDocument>();
      const lastRequest = deferred<OmniDocument>();
      mockSave.mockReturnValueOnce(firstRequest.promise).mockReturnValueOnce(lastRequest.promise);
      const first = getStore().updateTitle("Old");
      const last = getStore().updateTitle("New");
      firstRequest.resolve(mockSave.mock.calls[0][0]);
      await first;
      expect(getStore().document.title).toBe("New");
      lastRequest.resolve(mockSave.mock.calls[1][0]);
      await last;
      expect(getStore().document.title).toBe("New");
    } finally { clock.mockRestore(); }
  });

  it("drains all pending snapshots before reopening even the same document", async () => {
    const id = getStore().document.id;
    const firstRequest = deferred<OmniDocument>();
    const secondRequest = deferred<OmniDocument>();
    mockSave.mockReturnValueOnce(firstRequest.promise).mockReturnValueOnce(secondRequest.promise);
    const first = getStore().updateTitle("First");
    const second = getStore().updateTitle("Latest");
    mockGetDocument.mockImplementation(async () => mockSave.mock.calls[1][0]);
    const opened = getStore().openDocument(id);
    firstRequest.resolve(mockSave.mock.calls[0][0]);
    await first;
    await flushMicrotasks();
    expect(mockGetDocument).not.toHaveBeenCalled();
    secondRequest.resolve(mockSave.mock.calls[1][0]);
    await Promise.all([second, opened]);
    expect(getStore().document.title).toBe("Latest");
  });

  it("preserves failed edits when navigation is requested", async () => {
    const oldId = getStore().document.id;
    mockSave.mockRejectedValueOnce(new Error("Save failed"));
    await expect(getStore().updateTitle("Unsaved work")).rejects.toThrow("Save failed");
    await getStore().openDocument("another-document");
    expect(mockGetDocument).not.toHaveBeenCalled();
    expect(getStore().document.id).toBe(oldId);
    expect(getStore().document.title).toBe("Unsaved work");
    expect(getStore().error).toBe("Save failed");
  });
});
