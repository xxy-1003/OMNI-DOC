/**
 * Pipeline properties (server side): Property 8 (assigned ids), Property 11 (exactly one retry),
 * Property 13 (position operations discarded), plus the double conformance violation unit test.
 */
import { describe, it, expect, vi } from "vitest";
import fc from "fast-check";
import type { OmniDocument } from "@shared/document";
import type { ChatRequest, ModelOperation } from "@shared/assistant/changeSet";
import {
  assignIds,
  discardUnsupportedOps,
  runAssistant,
} from "../../server/src/services/assistantPipeline";
import { ProviderError, type AIProvider } from "../../server/src/services/aiProvider";
import { applyChangeSet } from "../core/document/changeSet";

function makeDoc(blockCount = 2): OmniDocument {
  return {
    id: "doc-1",
    title: "Title",
    schemaVersion: 1,
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
    blocks: Array.from({ length: blockCount }, (_, i) => ({
      id: `e${i + 1}`,
      type: "paragraph",
      content: `Existing ${i + 1}`,
    })),
    relationships: [],
    views: { mindMap: { nodePositions: { e1: { x: 1, y: 2 } } }, flowchart: { nodePositions: {} } },
  } as OmniDocument;
}

function request(doc = makeDoc()): ChatRequest {
  return { message: "Add something", document: doc, view: "text", history: [] } as ChatRequest;
}

function providerOf(...outputs: Array<string | Error>) {
  const generateJson = vi.fn(async () => {
    const out = outputs[Math.min(generateJson.mock.calls.length - 1, outputs.length - 1)];
    if (out instanceof Error) throw out;
    return out;
  });
  return { provider: { generateJson } as unknown as AIProvider, generateJson };
}

const validOut = (id = "tmp-1") =>
  JSON.stringify({
    reply: "Added.",
    operations: [{ op: "addBlock", block: { id, type: "paragraph", content: "New" } }],
  });
const conformanceBad = JSON.stringify({
  reply: "Added.",
  operations: [{ op: "addBlock", block: { id: "tmp-h", type: "heading", content: "H" } }],
});
const invalidJson = "not json {";
const schemaBad = JSON.stringify({ reply: "", operations: "nope" });

type Kind = "valid" | "json" | "schema" | "conformance";
const outputFor: Record<Kind, string> = {
  valid: validOut(),
  json: invalidJson,
  schema: schemaBad,
  conformance: conformanceBad,
};
const arbKind = fc.constantFrom<Kind>("valid", "json", "schema", "conformance");

describe("Property 8: Assigned ids are unique and consistent", () => {
  /** **Validates: Requirements 5.9, 3.18** */
  it("gives added ids that are unique, fresh, and consistently referenced", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 5 }),
        fc.integer({ min: 1, max: 6 }),
        fc.integer({ min: 0, max: 4 }),
        (existingCount, addedBlocks, addedRels) => {
          const doc = makeDoc(existingCount);
          const tmp = (i: number) => `tmp-${i}`;
          const ops: ModelOperation[] = [];
          for (let i = 0; i < addedBlocks; i++) {
            ops.push({ op: "addBlock", block: { id: tmp(i), type: "paragraph", content: `n${i}` } });
          }
          for (let j = 0; j < addedRels; j++) {
            ops.push({
              op: "addRelationship",
              relationship: {
                id: `trel-${j}`,
                sourceBlockId: tmp(j % addedBlocks),
                targetBlockId: tmp((j + 1) % addedBlocks),
                type: "next",
              },
            });
          }
          ops.push({ op: "updateBlock", id: tmp(0), changes: { content: "changed" } });

          // A generator that repeats ids forces the collision loop.
          let n = 0;
          const result = assignIds(ops, doc, () => (n++ < 3 ? "dup" : `uuid-${n}`));
          expect(result.ok).toBe(true);
          if (!result.ok) return;

          const added = result.operations.flatMap((op) =>
            op.op === "addBlock" ? [op.block.id] : op.op === "addRelationship" ? [op.relationship.id] : [],
          );
          expect(new Set(added).size).toBe(added.length);
          const existing = new Set(doc.blocks.map((b) => b.id));
          for (const id of added) expect(existing.has(id)).toBe(false);
          expect(added.some((id) => id.startsWith("tmp-") || id.startsWith("trel-"))).toBe(false);

          const blockIds = new Set(
            result.operations.flatMap((op) => (op.op === "addBlock" ? [op.block.id] : [])),
          );
          for (const op of result.operations) {
            if (op.op === "addRelationship") {
              expect(blockIds.has(op.relationship.sourceBlockId)).toBe(true);
              expect(blockIds.has(op.relationship.targetBlockId)).toBe(true);
            }
            if (op.op === "updateBlock") expect(blockIds.has(op.id)).toBe(true);
          }
        },
      ),
    );
  });

  it("reports an added id equal to an existing id as a failure", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 5 }), (count) => {
        const doc = makeDoc(count);
        const result = assignIds(
          [{ op: "addBlock", block: { id: "e1", type: "paragraph", content: "x" } }],
          doc,
        );
        expect(result.ok).toBe(false);
      }),
    );
  });
});

describe("Property 11: Output validation retries the provider exactly once", () => {
  /** **Validates: Requirements 5.6, 5.7, 5.10** */
  it("calls the provider once when the first output is valid, otherwise twice", async () => {
    await fc.assert(
      fc.asyncProperty(arbKind, arbKind, async (first, second) => {
        const { provider, generateJson } = providerOf(outputFor[first], outputFor[second]);
        const result = await runAssistant({ request: request(), provider });
        const expectedCalls = first === "valid" ? 1 : 2;
        expect(generateJson).toHaveBeenCalledTimes(expectedCalls);
        if (first === "valid" || second === "valid") {
          expect(result.ok).toBe(true);
          if (result.ok) expect(result.changeSet.operations).toHaveLength(1);
        } else {
          expect(result).toMatchObject({ ok: false, status: 502 });
          expect("changeSet" in result).toBe(false);
        }
      }),
      { numRuns: 50 },
    );
  });

  it("never retries a provider error", async () => {
    const cases: Array<[ConstructorParameters<typeof ProviderError>[0], number]> = [
      ["quota", 429],
      ["timeout", 504],
      ["other", 502],
    ];
    for (const [kind, status] of cases) {
      const { provider, generateJson } = providerOf(new ProviderError(kind), validOut());
      const result = await runAssistant({ request: request(), provider });
      expect(generateJson).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({ ok: false, status });
    }
  });
});

describe("Property 13: Node positions are excluded (server half)", () => {
  const positionOp = fc.record({
    op: fc.constantFrom("setNodePosition", "moveNode", "setPosition", "updatePosition"),
    id: fc.constant("e1"),
    x: fc.integer(),
    y: fc.integer(),
  });

  /** **Validates: Requirements 3.18, 7.2** */
  it("discards position operations and leaves node positions unchanged", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(positionOp, { minLength: 1, maxLength: 4 }), async (positions) => {
        const supported = JSON.parse(validOut()).operations[0];
        const raw = { reply: "Done.", operations: [positions[0], supported, ...positions.slice(1)] };

        const discarded = discardUnsupportedOps(raw) as { operations: Array<{ op: string }> };
        expect(discarded.operations).toEqual([supported]);

        const doc = makeDoc();
        const { provider } = providerOf(JSON.stringify(raw));
        const result = await runAssistant({ request: request(doc), provider });
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.changeSet.operations.map((o) => o.op)).toEqual(["addBlock"]);
        const applied = applyChangeSet(doc, result.changeSet);
        expect(applied.ok).toBe(true);
        if (applied.ok) expect(applied.document.views).toEqual(doc.views);
      }),
      { numRuns: 30 },
    );
  });
});

describe("pipeline unit tests", () => {
  /** **Validates: Requirements 9.16, 5.7** */
  it("returns 502 with no Change_Set after two conformance violations and exactly two calls", async () => {
    const { provider, generateJson } = providerOf(conformanceBad, conformanceBad);
    const result = await runAssistant({ request: request(), provider });
    expect(generateJson).toHaveBeenCalledTimes(2);
    expect(result.ok).toBe(false);
    expect(result).toMatchObject({ status: 502 });
    expect("changeSet" in result).toBe(false);
  });
});
