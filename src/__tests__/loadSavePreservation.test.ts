/**
 * T4.11: load and save preservation (design 3.6, O11). Requirements NR1.4 to NR1.8, NR2.6,
 * NR14.5, NR14.15.
 *
 * Loading never writes. Saving after one edit leaves every unrelated block, relationship,
 * views.*.nodePositions entry and unknown field equal to what was loaded. Checked through both
 * layers: the client store (services/api mocked, the exact object passed to saveDocument) and the
 * server (real storage and /api/documents handlers in a temporary directory).
 * Fixtures and temporary directories only. Never server/data, never an original document.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OmniDocument } from "@shared/document";
import {
  SERVER_ID,
  clone,
  createTempServer,
  expectedAfterEdit,
  readFixture,
  withoutUpdatedAt,
  type Json,
} from "./loadSavePreservationHelpers";

const bridge = vi.hoisted(() => ({
  get: async (...args: [string]): Promise<unknown> => {
    throw new Error(`bridge.get not set (${args[0]})`);
  },
  save: async (doc: unknown): Promise<unknown> => doc,
  saveCalls: [] as unknown[],
}));

vi.mock("../services/api", () => ({
  saveDocument: async (doc: unknown) => {
    bridge.saveCalls.push(doc);
    return bridge.save(doc);
  },
  getDocument: (id: string) => bridge.get(id),
  getAllDocuments: async () => [],
  createDocument: async () => {
    throw new Error("not mocked");
  },
  deleteDocument: async () => undefined,
  getDocumentHistory: async () => [],
  restoreDocumentVersion: async () => {
    throw new Error("not mocked");
  },
  checkBackendHealth: async () => ({ ok: true }),
  generateAIDocument: async () => {
    throw new Error("not mocked");
  },
  editAIDocument: async () => {
    throw new Error("not mocked");
  },
  sendChatMessage: async () => {
    throw new Error("not mocked");
  },
  ChatApiError: class ChatApiError extends Error {},
}));

import { useDocumentStore } from "../store/documentStore";

/** Text-only document: Grid, Mind Map and Flowchart own nothing, but positions and unknown fields exist. */
function textOnly(): Json {
  return {
    id: "fixture-text-only",
    title: "Text only",
    schemaVersion: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    "x-top": { keep: [1, 2, 3] },
    blocks: [
      { id: "a", type: "heading", content: "Title", level: 1, "x-b": "one" },
      { id: "b", type: "paragraph", content: "First paragraph.", "x-b": { n: 1 } },
      { id: "c", type: "list", ordered: true, content: ["one", "two"] },
      { id: "d", type: "paragraph", content: "Last paragraph." },
    ],
    relationships: [
      { id: "r1", sourceBlockId: "a", targetBlockId: "b", type: "parent-child", label: "has", "x-r": true },
      { id: "r2", sourceBlockId: "b", targetBlockId: "d", type: "next" },
    ],
    views: {
      mindMap: { nodePositions: { a: { x: 1, y: 2 }, b: { x: 3, y: 4 } }, "x-v": 1 },
      flowchart: { nodePositions: { d: { x: 5, y: 6 } } },
    },
  };
}

const EDITED = "Edited by the test.";

/** Load through the store (open), edit one string block, return what the store handed to saveDocument. */
async function storeRoundTrip(loaded: Json, blockId: string): Promise<Json> {
  bridge.get = async () => clone(loaded);
  bridge.save = async (doc) => doc;
  bridge.saveCalls.length = 0;
  await useDocumentStore.getState().openDocument(String(loaded.id));
  expect(bridge.saveCalls).toHaveLength(0); // load never writes
  await useDocumentStore.getState().updateContentBlock(blockId, { content: EDITED });
  expect(bridge.saveCalls).toHaveLength(1);
  return clone(bridge.saveCalls[0]) as Json;
}

/** The same through the real server: stored file -> GET -> store edit -> PUT -> stored file. */
async function serverRoundTrip(original: Json, blockId: string): Promise<{ afterGet: Json; stored: Json }> {
  const server = createTempServer();
  try {
    const seeded = { ...clone(original), id: SERVER_ID };
    server.seed(seeded);
    const before = JSON.stringify(server.stored());
    bridge.get = () => server.get();
    bridge.save = (doc) => server.put(doc as Json);
    bridge.saveCalls.length = 0;
    await useDocumentStore.getState().openDocument(SERVER_ID);
    expect(JSON.stringify(server.stored())).toBe(before); // load wrote nothing
    const afterGet = clone(useDocumentStore.getState().document) as unknown as Json;
    await useDocumentStore.getState().updateContentBlock(blockId, { content: EDITED });
    return { afterGet, stored: server.stored() };
  } finally {
    server.cleanup();
  }
}

beforeEach(() => {
  useDocumentStore.setState({ isLoading: false, error: null });
});
afterEach(() => {
  bridge.saveCalls.length = 0;
});

describe("loading makes no write (NR1.6, NR2.6)", () => {
  it("a text-only document is opened with no saveDocument call and is unchanged in the store", async () => {
    const original = textOnly();
    bridge.get = async () => clone(original);
    bridge.saveCalls.length = 0;
    await useDocumentStore.getState().openDocument("fixture-text-only");
    expect(bridge.saveCalls).toHaveLength(0);
    expect(clone(useDocumentStore.getState().document)).toEqual(original);
  });
});

describe.each([
  ["text-only document", () => textOnly(), "b"],
  ["legacy-list-string.json", () => readFixture("legacy-list-string.json"), "legacy-2"],
  ["with-table.json", () => readFixture("with-table.json"), "t-p1"],
  ["unknown-fields.json", () => readFixture("unknown-fields.json"), "u-p1"],
] as const)("%s", (_name, make, blockId) => {
  it("client store: one edit then save leaves everything else equal to the loaded document", async () => {
    const original = make();
    const sent = await storeRoundTrip(original, blockId);
    expect(withoutUpdatedAt(sent)).toEqual(expectedAfterEdit(original, blockId, EDITED));
  });

  it("server: GET then PUT after one edit stores everything else equal to the original", async () => {
    const original = make();
    const { afterGet, stored } = await serverRoundTrip(original, blockId);
    // Load: the GET result already equals the stored document (nothing dropped on read).
    expect(afterGet).toEqual({ ...original, id: SERVER_ID });
    // Save: the stored bytes, parsed, equal the original apart from the edit and updatedAt.
    expect(withoutUpdatedAt(stored)).toEqual(expectedAfterEdit({ ...original, id: SERVER_ID }, blockId, EDITED));
    expect(stored.createdAt).toBe(original.createdAt);
  });
});

describe("unknown-fields.json: a field at each level survives load, edit and save", () => {
  const fixture = () => readFixture("unknown-fields.json");

  it("has unknown fields at the document, block, relationship, views and nested levels", () => {
    const f = fixture() as { blocks: Json[]; relationships: Json[]; views: Json };
    expect(f["x-doc-owner"]).toBeDefined();
    expect(f.blocks.every((b) => Object.keys(b).some((k) => k.startsWith("x-")))).toBe(true);
    expect(f.relationships.every((r) => Object.keys(r).some((k) => k.startsWith("x-")))).toBe(true);
    expect(f.views["x-grid"]).toBeDefined();
    expect((f.views.mindMap as Json)["x-view-zoom"]).toBeDefined();
    expect((f.views.flowchart as Json)["x-view-direction"]).toBeDefined();
  });

  it("client store: every named unknown field is in the object passed to saveDocument", async () => {
    const original = fixture() as { blocks: Json[] };
    const sent = (await storeRoundTrip(original, "u-p1")) as {
      blocks: Json[];
      relationships: Json[];
      views: { mindMap: { nodePositions: Record<string, Json> } } & Json;
    } & Json;
    expect(sent["x-doc-owner"]).toEqual({ team: "fixture", tags: ["a", "b"] });
    expect(sent.blocks.find((b) => b.id === "u-h1")?.["x-block-note"]).toBe("keep me");
    expect(sent.blocks.find((b) => b.id === "u-p1")?.["x-block-meta"]).toEqual({ reviewed: true, score: 3 });
    expect((sent.blocks.find((b) => b.id === "u-table")?.content as Json)["x-content-widths"]).toEqual([120, 80]);
    expect((sent.blocks.find((b) => b.id === "u-concept")?.origin as Json)["x-origin-model"]).toBe("none");
    expect(sent.relationships.find((r) => r.id === "u-r1")?.["x-rel-weight"]).toBe(0.5);
    expect(sent.views["x-grid"]).toEqual({ columnWidths: { "u-table": [120, 80] } });
    expect((sent.views.mindMap as Json)["x-view-zoom"]).toBe(1.5);
    expect(sent.views.mindMap.nodePositions["u-h1"]).toEqual({ x: 10, y: 20, "x-pos-pinned": true });
  });

  it("server: every named unknown field is in the stored file after load, edit and save", async () => {
    const { stored } = await serverRoundTrip(fixture(), "u-p1");
    const s = stored as { blocks: Json[]; relationships: Json[]; views: Json } & Json;
    expect(s["x-doc-owner"]).toEqual({ team: "fixture", tags: ["a", "b"] });
    expect(s.blocks.find((b) => b.id === "u-h1")?.["x-block-note"]).toBe("keep me");
    expect(s.relationships.find((r) => r.id === "u-r2")?.["x-rel-note"]).toEqual({ why: "fixture" });
    expect(s.views["x-grid"]).toEqual({ columnWidths: { "u-table": [120, 80] } });
    expect(((s.views.mindMap as Json).nodePositions as Record<string, Json>)["u-h1"]["x-pos-pinned"]).toBe(true);
    expect(s.schemaVersion).toBe(1);
  });

  it("other edit kinds keep unknown fields too (title, move, relationship edit, node position)", async () => {
    const original = fixture();
    bridge.get = async () => clone(original);
    bridge.save = async (doc) => doc;
    bridge.saveCalls.length = 0;
    const store = useDocumentStore.getState();
    await store.openDocument(String(original.id));
    await store.updateTitle("New title");
    await store.moveContentBlock("u-p2", 1);
    await store.updateRelationship("u-r1", { label: "changed" });
    await store.setNodePosition("mindMap", "u-p1", { x: 99, y: 98 });
    const last = clone(bridge.saveCalls[bridge.saveCalls.length - 1]) as {
      blocks: Json[];
      relationships: Json[];
      views: { mindMap: { nodePositions: Record<string, Json> } } & Json;
    } & Json;
    expect(last["x-doc-owner"]).toBeDefined();
    expect(last.blocks.every((b) => Object.keys(b).some((k) => k.startsWith("x-")))).toBe(true);
    expect(last.relationships.find((r) => r.id === "u-r1")?.["x-rel-weight"]).toBe(0.5);
    expect(last.views["x-grid"]).toBeDefined();
    expect(last.views.mindMap["x-view-zoom"]).toBe(1.5);
    expect(last.views.mindMap.nodePositions["u-h1"]["x-pos-pinned"]).toBe(true);
  });
});

// Type check only: the OmniDocument type is still the plain document type.
const _typeCheck: OmniDocument["blocks"][number]["id"] = "x";
void _typeCheck;
