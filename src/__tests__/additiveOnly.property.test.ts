/**
 * Feature: multi-view-ai-sync-formatting, Property 16
 * AI conversion and generation into another view are additive-only and ownership-valid.
 *
 * Runs through runAssistant with a canned mock provider. No network, no Gemini.
 * `extract` arrives in T5.7, so the property runs over `convert` and `generate` into a
 * non-Text view.
 *
 * **Validates: Requirements NR6.7, NR6.8, NR2.5**
 */
import { describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import type { ChatRequest, ViewId } from "@shared/assistant";
import type { OmniDocument } from "@shared/document";
import { runAssistant } from "../../server/src/services/assistantPipeline";
import type { AIProvider } from "../../server/src/services/aiProvider";

const doc: OmniDocument = {
  id: "doc-1",
  title: "Tea",
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks: [
    { id: "h1", type: "heading", content: "Tea", level: 1 },
    { id: "p1", type: "paragraph", content: "Tea is a drink." },
    { id: "p2", type: "paragraph", content: "It is made from leaves." },
    { id: "m0", type: "concept", content: "Existing idea" },
    { id: "m1", type: "concept", content: "Existing child" },
    { id: "f0", type: "process", content: "Boil water" },
  ],
  relationships: [{ id: "r0", sourceBlockId: "m0", targetBlockId: "m1", type: "parent-child" }],
  views: {},
};

const VIEWS: ViewId[] = ["text", "grid", "mindmap", "flowchart"];
const NAMING: Partial<Record<ViewId, string>> = {
  text: "Put this in the text view",
  grid: "Turn this into a grid",
  mindmap: "Turn this into a mind map",
  flowchart: "Turn this into a flowchart",
};

const request = (view: ViewId, message: string): ChatRequest => ({
  message,
  document: structuredClone(doc),
  view,
  history: [],
});

// Independent oracle for the server-derived set: the active view plus the one view named.
const allowedSet = (active: ViewId, named: ViewId | null): Set<ViewId> => new Set<ViewId>(named ? [active, named] : [active]);

/** Added view blocks of convert and generate must cite original text (V4) and use its words (V5). */
const SRC = [{ blockId: "p1" }, { blockId: "p2" }];

/** Well-formed, purely additive content for `view`. */
function additive(view: ViewId): unknown[] {
  switch (view) {
    case "text":
      return [{ op: "addBlock", block: { id: "t1", type: "paragraph", content: "A new paragraph." } }];
    case "grid":
      return [{ op: "addBlock", block: { id: "g1", type: "table", content: { columns: ["Tea"], rows: [["drink"]] }, sources: SRC } }];
    case "mindmap":
      return [
        { op: "addBlock", block: { id: "n1", type: "concept", content: "Tea", sources: SRC } },
        { op: "addBlock", block: { id: "n2", type: "concept", content: "Drink", sources: SRC } },
        { op: "addRelationship", relationship: { id: "nr1", sourceBlockId: "n1", targetBlockId: "n2", type: "parent-child" } },
      ];
    case "flowchart":
      return [
        { op: "addBlock", block: { id: "s1", type: "process", content: "Tea", sources: SRC } },
        { op: "addBlock", block: { id: "s2", type: "process", content: "Leaves", sources: SRC } },
        { op: "addRelationship", relationship: { id: "sr1", sourceBlockId: "s1", targetBlockId: "s2", type: "next" } },
      ];
  }
}

const existingBlockId = fc.constantFrom(...doc.blocks.map((b) => b.id));
const forbiddenOp = fc.oneof(
  fc.record({ op: fc.constant("updateBlock"), id: existingBlockId, changes: fc.record({ content: fc.constant("Changed content") }) }),
  fc.record({ op: fc.constant("deleteBlock"), id: existingBlockId }),
  fc.record({ op: fc.constant("moveBlock"), id: existingBlockId, toIndex: fc.nat({ max: 5 }) }),
  fc.constant({ op: "deleteRelationship", id: "r0" }),
  fc.record({ op: fc.constant("setTitle"), title: fc.constant("A new title") }),
);

const scenario = fc
  .record({
    active: fc.constantFrom(...VIEWS),
    named: fc.option(fc.constantFrom(...VIEWS), { nil: null }),
    intent: fc.constantFrom("convert", "generate"),
    target: fc.constantFrom(...VIEWS),
  })
  .filter((s) => s.named !== s.active)
  // generate into Text is an ordinary Text edit, not covered by P16.
  .filter((s) => !(s.intent === "generate" && s.target === "text"))
  .map((s) => ({
    ...s,
    message: s.named ? (NAMING[s.named] as string) : "Please reorganize this",
  }));

function providerOf(output: string) {
  const generateJson = vi.fn<(input: { prompt: string }) => Promise<string>>(async () => output);
  return { provider: { generateJson } as unknown as AIProvider, generateJson };
}

const response = (operations: unknown[], intent: string, targetView: ViewId) =>
  JSON.stringify({ reply: "Done.", operations, intent, targetView });

describe("Feature: multi-view-ai-sync-formatting, Property 16", () => {
  it("rejects every update, delete, move, deleteRelationship and setTitle in a convert or generate-to-other-view response", async () => {
    await fc.assert(
      fc.asyncProperty(scenario, fc.array(forbiddenOp, { minLength: 1, maxLength: 3 }), fc.boolean(), async (s, forbidden, withAdds) => {
        const ops = [...(withAdds ? additive(s.target) : []), ...forbidden];
        const p = providerOf(response(ops, s.intent, s.target));
        const result = await runAssistant({ request: request(s.active, s.message), provider: p.provider });
        expect(result).toMatchObject({ ok: false, status: 502 });
        expect(p.generateJson).toHaveBeenCalledTimes(2);
        expect("changeSet" in result).toBe(false);
      }),
      { numRuns: 120 },
    );
  });

  it("rejects any target view outside the server-derived allowed set, even for purely additive output", async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async (s) => {
        fc.pre(!allowedSet(s.active, s.named).has(s.target));
        const p = providerOf(response(additive(s.target), s.intent, s.target));
        const result = await runAssistant({ request: request(s.active, s.message), provider: p.provider });
        expect(result).toMatchObject({ ok: false, status: 502 });
        expect(p.generateJson).toHaveBeenCalledTimes(2);
        expect("changeSet" in result).toBe(false);
      }),
      { numRuns: 120 },
    );
  });

  it("accepts purely additive, well-formed output into an allowed target view", async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async (s) => {
        fc.pre(allowedSet(s.active, s.named).has(s.target));
        const p = providerOf(response(additive(s.target), s.intent, s.target));
        const result = await runAssistant({ request: request(s.active, s.message), provider: p.provider });
        expect(result.ok).toBe(true);
        if (result.ok) {
          expect(result.targetView).toBe(s.target);
          expect(result.changeSet.operations.length).toBeGreaterThan(0);
          expect(result.changeSet.operations.every((op) => op.op === "addBlock" || op.op === "addRelationship")).toBe(true);
        }
        expect(p.generateJson).toHaveBeenCalledTimes(1);
      }),
      { numRuns: 120 },
    );
  });
});
