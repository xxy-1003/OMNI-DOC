/**
 * T4.11, Property 13: load and save preservation.
 * Feature: multi-view-ai-sync-formatting, Property 13
 * **Validates: Requirements NR1.4, NR1.6, NR1.7, NR1.8, NR2.6, NR14.5, NR14.15**
 *
 * For generated text-only documents carrying generated unknown fields at every level: load,
 * edit one block, save. Loading writes nothing. Everything not edited, including every unknown
 * field, relationship and nodePositions entry, is equal afterwards, in the object the store
 * saves and in the file the server stores. Generated data only. Temporary directory only.
 */
import fc from "fast-check";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  SERVER_ID,
  clone,
  createTempServer,
  expectedAfterEdit,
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

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

const word = fc.stringMatching(/^[a-z]{1,8}$/);
const unknownValue: fc.Arbitrary<unknown> = fc.oneof(
  word,
  fc.integer({ min: -1000, max: 1000 }),
  fc.boolean(),
  fc.array(fc.integer({ min: 0, max: 99 }), { maxLength: 3 }),
  fc.dictionary(word, fc.integer({ min: 0, max: 99 }), { maxKeys: 3 }),
);
/** Unknown fields only: the "x-" prefix can never collide with a known field. */
const unknownFields = fc
  .dictionary(word.map((w) => `x-${w}`), unknownValue, { maxKeys: 3 })
  .map((d) => d as Json);

const text = fc.stringMatching(/^[A-Za-z0-9 .,]{1,30}$/);

const blockArb = (id: string): fc.Arbitrary<Json> =>
  fc.oneof(
    fc.tuple(text, fc.constantFrom(1, 2, 3), unknownFields).map(([content, level, extra]) => ({ ...extra, id, type: "heading", content, level })),
    fc.tuple(text, unknownFields).map(([content, extra]) => ({ ...extra, id, type: "paragraph", content })),
    fc
      .tuple(fc.array(text, { minLength: 1, maxLength: 4 }), fc.boolean(), unknownFields)
      .map(([content, ordered, extra]) => ({ ...extra, id, type: "list", content, ordered })),
  );

const textOnlyDoc: fc.Arbitrary<{ doc: Json; editId: string }> = fc
  .integer({ min: 2, max: 7 })
  .chain((n) => {
    const ids = Array.from({ length: n }, (_, i) => `blk-${i}`);
    return fc.record({
      blocks: fc.tuple(...ids.map(blockArb)),
      rels: fc.array(
        fc.record({
          s: fc.integer({ min: 0, max: n - 1 }),
          t: fc.integer({ min: 0, max: n - 1 }),
          type: fc.constantFrom("parent-child", "related", "next", "branch"),
          label: fc.option(text, { nil: undefined }),
          extra: unknownFields,
        }),
        { maxLength: 4 },
      ),
      positions: fc.record({
        mind: fc.option(fc.dictionary(fc.constantFrom(...ids), fc.record({ x: fc.integer(), y: fc.integer(), extra: unknownFields }), { maxKeys: 4 }), { nil: undefined }),
        flow: fc.option(fc.dictionary(fc.constantFrom(...ids), fc.record({ x: fc.integer(), y: fc.integer() }), { maxKeys: 4 }), { nil: undefined }),
      }),
      viewExtra: fc.tuple(unknownFields, unknownFields, unknownFields),
      docExtra: unknownFields,
      editIndex: fc.integer({ min: 0, max: n - 1 }),
    }).map(({ blocks, rels, positions, viewExtra, docExtra, editIndex }) => {
      const stringBlocks = (blocks as Json[]).filter((b) => typeof b.content === "string");
      const target = (blocks as Json[])[editIndex];
      const editBlock = typeof target.content === "string" ? target : stringBlocks[0] ?? target;
      const views: Json = { ...viewExtra[2] };
      if (positions.mind) {
        views.mindMap = {
          ...viewExtra[0],
          nodePositions: Object.fromEntries(Object.entries(positions.mind).map(([k, v]) => [k, { ...v.extra, x: v.x, y: v.y }])),
        };
      }
      if (positions.flow) views.flowchart = { ...viewExtra[1], nodePositions: positions.flow };
      const doc: Json = {
        ...docExtra,
        id: SERVER_ID,
        title: "Generated",
        schemaVersion: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        blocks,
        relationships: rels.map((r, i) => ({
          ...r.extra,
          id: `rel-${i}`,
          sourceBlockId: ids[r.s],
          targetBlockId: ids[r.t],
          type: r.type,
          ...(r.label === undefined ? {} : { label: r.label }),
        })),
        views,
      };
      return { doc: clone(doc), editId: String(editBlock.id) };
    });
  });

// ---------------------------------------------------------------------------

const server = createTempServer();
afterAll(() => server.cleanup());

describe("Property 13: load and save preservation", () => {
  it("Feature: multi-view-ai-sync-formatting, Property 13: load, edit one block, save keeps everything else", async () => {
    await fc.assert(
      fc.asyncProperty(textOnlyDoc, text, async ({ doc, editId }, newText) => {
        const target = (doc.blocks as Json[]).find((b) => b.id === editId)!;
        // Only string blocks are edited inline. A list-only document edits nothing.
        fc.pre(typeof target.content === "string");
        const expected = expectedAfterEdit(doc, editId, newText);

        // Client layer: store open, edit, save.
        bridge.get = async () => clone(doc);
        bridge.save = async (d) => d;
        bridge.saveCalls.length = 0;
        useDocumentStore.setState({ isLoading: false, error: null });
        await useDocumentStore.getState().openDocument(SERVER_ID);
        expect(bridge.saveCalls).toHaveLength(0);
        await useDocumentStore.getState().updateContentBlock(editId, { content: newText });
        expect(bridge.saveCalls).toHaveLength(1);
        expect(withoutUpdatedAt(bridge.saveCalls[0])).toEqual(expected);

        // Server layer: stored file -> GET -> store edit -> PUT -> stored file.
        server.seed(doc);
        const before = JSON.stringify(server.stored());
        bridge.get = () => server.get();
        bridge.save = (d) => server.put(d as Json);
        bridge.saveCalls.length = 0;
        await useDocumentStore.getState().openDocument(SERVER_ID);
        expect(JSON.stringify(server.stored())).toBe(before);
        expect(clone(useDocumentStore.getState().document)).toEqual(doc);
        await useDocumentStore.getState().updateContentBlock(editId, { content: newText });
        expect(withoutUpdatedAt(server.stored())).toEqual(expected);
      }),
      { numRuns: 100 },
    );
  }, 120_000);
});
