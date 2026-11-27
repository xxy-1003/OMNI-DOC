/**
 * T3.21: property test for cross-owner Relationships (NR3.7 to NR3.9, NR14.7).
 *
 * Feature: multi-view-ai-sync-formatting, Property 12: Cross-owner Relationships are rejected.
 *
 * Fixtures and generated data only. The provider is a mock, the API module is mocked, nothing
 * touches server data, a port or a live model. Examples live in crossOwnerRelationships.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import type { BlockType, OmniDocument } from "@shared/document";
import type { ChatRequest } from "@shared/assistant/changeSet";
import { isSourceType, ownerOf } from "@shared/document/ownership";
import { findCrossOwnerRelationships, type RelationshipRuleOp } from "@shared/document/relationshipRules";
import { applyChangeSet } from "../core/document/changeSet";
import type { ExtractionResult } from "../core/views/extract/types";
import { EXTRACTORS, decisionDocArb, generatedDocArb, loadFixtures } from "./helpers/extractionDocs";

const mockSave = vi.fn<(doc: OmniDocument) => Promise<OmniDocument>>();
vi.mock("../services/api", () => ({
  saveDocument: (doc: OmniDocument) => mockSave(doc),
  getDocument: async () => {
    throw new Error("not mocked");
  },
  getAllDocuments: async () => [],
  createDocument: async () => {
    throw new Error("not mocked");
  },
  checkBackendHealth: async () => ({ ok: true }),
  generateAIDocument: async () => {
    throw new Error("not mocked");
  },
  editAIDocument: async () => {
    throw new Error("not mocked");
  },
}));

import { useDocumentStore } from "../store/documentStore";
import { runAssistant } from "../../server/src/services/assistantPipeline";
import type { AIProvider } from "../../server/src/services/aiProvider";

const T0 = "2026-01-01T00:00:00.000Z";
const RUNS = { numRuns: 100 };
const ALL_TYPES: BlockType[] = ["heading", "paragraph", "list", "table", "concept", "process", "decision"];
const REL_TYPES = ["related", "parent-child", "next", "branch"] as const;

const typeArb = fc.constantFrom(...ALL_TYPES);
const relTypeArb = fc.constantFrom(...REL_TYPES);
const wordArb = fc.constantFrom("Tea", "Green", "Black", "Brew", "Leaves", "Water", "Steep");

function makeDoc(id: string, types: BlockType[], extra: Partial<OmniDocument> = {}): OmniDocument {
  return {
    id,
    title: "Tea",
    schemaVersion: 1,
    createdAt: T0,
    updatedAt: T0,
    blocks: types.map((type, i) => ({ id: `b${i}`, type, content: `Text ${i}` })),
    relationships: [],
    views: {},
    ...extra,
  } as OmniDocument;
}

const addRel = (id: string, s: string, t: string, type: (typeof REL_TYPES)[number]) =>
  ({ op: "addRelationship", relationship: { id, sourceBlockId: s, targetBlockId: t, type } }) as const;
const concept = (id: string, word: string) =>
  ({ op: "addBlock", block: { id, type: "concept", content: word, origin: { method: "ai-new", refs: [] } } }) as const;

/** Existing document blocks that a mind-map block can be linked to only across owners. */
const foreignTypes: BlockType[] = ["heading", "paragraph", "list", "table", "process", "decision"];
const foreignArb = fc.array(fc.constantFrom(...foreignTypes), { minLength: 1, maxLength: 5 });

// Feature: multi-view-ai-sync-formatting, Property 12
describe("Property 12: findCrossOwnerRelationships (pure rule)", () => {
  it("reports exactly the added or updated relationships whose endpoints have different owners", () => {
    /** **Validates: Requirements 3.7, 3.8, 3.9, 14.7** */
    fc.assert(
      fc.property(
        fc.array(typeArb, { minLength: 2, maxLength: 7 }),
        fc.array(fc.tuple(fc.nat(), fc.nat(), relTypeArb), { maxLength: 6 }),
        fc.array(fc.tuple(fc.nat(), fc.nat(), relTypeArb), { maxLength: 4 }),
        fc.array(fc.nat(), { maxLength: 4 }),
        (types, addPairs, storedPairs, updatePicks) => {
          const n = types.length;
          const id = (k: number) => `b${k % n}`;
          const stored = storedPairs.map(([s, t, type], i) => ({
            id: `s${i}`,
            sourceBlockId: id(s),
            targetBlockId: id(t),
            type,
          }));
          const doc = makeDoc("d", types, { relationships: stored });
          const ops: RelationshipRuleOp[] = [
            ...addPairs.map(([s, t, type], i) => addRel(`a${i}`, id(s), id(t), type)),
            ...(stored.length > 0
              ? updatePicks.map((p) => ({ op: "updateRelationship", id: `s${p % stored.length}` }) as const)
              : []),
          ];

          const differs = (s: string, t: string) => ownerOf(types[Number(s.slice(1))]) !== ownerOf(types[Number(t.slice(1))]);
          const expected = new Set<string>();
          addPairs.forEach(([s, t], i) => differs(id(s), id(t)) && expected.add(`a${i}`));
          stored.forEach((r) => {
            if (ops.some((o) => o.op === "updateRelationship" && (o as { id: string }).id === r.id) && differs(r.sourceBlockId, r.targetBlockId)) {
              expected.add(r.id);
            }
          });

          const found = findCrossOwnerRelationships(doc, ops).map((c) => c.relationshipId);
          expect(new Set(found)).toEqual(expected);
          expect(found).toHaveLength(expected.size);
          // Untouched stored relationships are never reported.
          expect(findCrossOwnerRelationships(doc, [])).toEqual([]);
        },
      ),
      RUNS,
    );
  });
});

function providerOf(output: unknown) {
  const generateJson = vi.fn(async () => JSON.stringify(output));
  return { provider: { generateJson } as unknown as AIProvider, generateJson };
}
const chatRequest = (doc: OmniDocument): ChatRequest =>
  ({ message: "Make a mind map", document: doc, view: "mindmap", history: [] }) as ChatRequest;

describe("Property 12: assistant pipeline (mock provider)", () => {
  it("rejects a Change_Set with a cross-owner Relationship as cross-owner-relationship after one retry", async () => {
    /** **Validates: Requirements 3.8, 3.9, 14.7** */
    await fc.assert(
      fc.asyncProperty(foreignArb, fc.nat(), relTypeArb, fc.boolean(), wordArb, async (types, pick, relType, concept1Source, word) => {
        const doc = makeDoc("11111111-1111-4111-8111-111111111111", types);
        const foreign = `b${pick % types.length}`;
        const rel = concept1Source ? addRel("tr1", "t1", foreign, relType) : addRel("tr1", foreign, "t1", relType);
        const { provider, generateJson } = providerOf({
          reply: "Done.",
          targetView: "mindmap",
          operations: [concept("t1", word), rel],
        });
        const result = await runAssistant({ request: chatRequest(doc), provider });
        expect(result).toMatchObject({ ok: false, code: "cross-owner-relationship" });
        expect(generateJson).toHaveBeenCalledTimes(2);
      }),
      RUNS,
    );
  });

  it("accepts same-owner Change_Sets, and the accepted result joins no derived block to a source block", async () => {
    /** **Validates: Requirements 3.7, 3.8, 14.7** */
    await fc.assert(
      fc.asyncProperty(
        fc.array(typeArb, { minLength: 1, maxLength: 5 }),
        fc.uniqueArray(wordArb, { minLength: 2, maxLength: 2 }),
        fc.constantFrom("parent-child", "related"), // the types the Mind Map offers
        async (types, [w1, w2], relType) => {
          const doc = makeDoc("11111111-1111-4111-8111-111111111111", types);
          const operations = [concept("t1", w1), concept("t2", w2), addRel("tr1", "t1", "t2", relType)];
          const { provider, generateJson } = providerOf({ reply: "Done.", targetView: "mindmap", operations });
          const result = await runAssistant({ request: chatRequest(doc), provider });
          expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
          expect(generateJson).toHaveBeenCalledTimes(1);
          if (!result.ok) return;
          expect(findCrossOwnerRelationships(doc, result.changeSet.operations)).toEqual([]);
          const applied = applyChangeSet(doc, result.changeSet);
          expect(applied.ok).toBe(true);
          if (!applied.ok) return;
          const byId = new Map(applied.document.blocks.map((b) => [b.id, b]));
          for (const r of applied.document.relationships) {
            const a = byId.get(r.sourceBlockId)!;
            const b = byId.get(r.targetBlockId)!;
            const joinsDerivedAndSource =
              (a.origin !== undefined && isSourceType(b.type)) || (b.origin !== undefined && isSourceType(a.type));
            expect(joinsDerivedAndSource).toBe(false);
          }
        },
      ),
      RUNS,
    );
  });
});

describe("Property 12: client store", () => {
  const store = () => useDocumentStore.getState();
  beforeEach(() => {
    mockSave.mockReset();
    mockSave.mockImplementation(async (d) => d);
  });

  it("refuses a cross-owner Relationship with invalid-relationship and leaves document, undo log and save untouched", async () => {
    /** **Validates: Requirements 3.8, 14.7** */
    await fc.assert(
      fc.asyncProperty(foreignArb, fc.nat(), relTypeArb, wordArb, async (types, pick, relType, word) => {
        mockSave.mockClear();
        const doc = makeDoc("doc-1", types);
        useDocumentStore.setState({ document: doc, undoLog: [], isLoading: false });
        const foreign = `b${pick % types.length}`;
        const result = await store().applyAssistantChangeSet("doc-1", {
          operations: [concept("t1", word), addRel("tr1", "t1", foreign, relType)],
        });
        expect(result).toMatchObject({ ok: false, error: { kind: "invalid-relationship", reason: "cross-owner", relationshipIds: ["tr1"] } });
        expect(store().document).toBe(doc);
        expect(store().undoLog).toHaveLength(0);
        expect(mockSave).not.toHaveBeenCalled();
      }),
      RUNS,
    );
  });

  it("applies a same-owner Change_Set and reports no cross-owner Relationship", async () => {
    /** **Validates: Requirements 3.7, 14.7** */
    await fc.assert(
      fc.asyncProperty(fc.array(typeArb, { minLength: 1, maxLength: 5 }), relTypeArb, async (types, relType) => {
        const doc = makeDoc("doc-1", types);
        useDocumentStore.setState({ document: doc, undoLog: [], isLoading: false });
        const ops = [concept("t1", "Tea"), concept("t2", "Green"), addRel("tr1", "t1", "t2", relType)];
        expect(findCrossOwnerRelationships(doc, ops)).toEqual([]);
        const result = await store().applyAssistantChangeSet("doc-1", { operations: ops });
        expect(result.ok).toBe(true);
        expect(store().document.relationships.map((r) => r.id)).toEqual(["tr1"]);
      }),
      RUNS,
    );
  });
});

describe("Property 12: rule extractors", () => {
  const joinsDerivedAndSource = (doc: OmniDocument): boolean => {
    const byId = new Map(doc.blocks.map((b) => [b.id, b]));
    return doc.relationships.some((r) => {
      const a = byId.get(r.sourceBlockId);
      const b = byId.get(r.targetBlockId);
      if (!a || !b) return false;
      return (a.origin !== undefined && isSourceType(b.type)) || (b.origin !== undefined && isSourceType(a.type));
    });
  };

  const check = (doc: OmniDocument, run: (d: OmniDocument) => ExtractionResult) => {
    const ops = run(doc).changeSet.operations;
    expect(findCrossOwnerRelationships(doc, ops)).toEqual([]);
    const applied = applyChangeSet(doc, { operations: ops });
    expect(applied.ok).toBe(true);
    if (applied.ok) expect(joinsDerivedAndSource(applied.document)).toBe(false);
  };

  for (const { name, run } of EXTRACTORS) {
    it(`${name} output joins no derived block and source block (generated documents)`, () => {
      /** **Validates: Requirements 3.7, 3.8, 14.7** */
      fc.assert(fc.property(fc.oneof(generatedDocArb, decisionDocArb), (doc) => check(doc, run)), RUNS);
    });
    it(`${name} output joins no derived block and source block (sandbox fixtures)`, () => {
      /** **Validates: Requirements 3.7, 3.8, 14.7** */
      for (const { doc } of loadFixtures()) check(doc, run);
    });
  }
});
