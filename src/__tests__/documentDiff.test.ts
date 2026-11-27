/**
 * Phase 3: the legacy AI routes turn a document into a Change_Set. Applying that Change_Set to the
 * stored document must give exactly the document the AI returned.
 */
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import type { OmniDocument } from "@shared/document";
import { ChangeSetSchema } from "@shared/assistant";
import { applyChangeSet } from "../core/document/changeSet";
import { diffDocumentsToChangeSet, newDocumentChangeSet } from "../../server/src/services/documentDiff";

type Block = OmniDocument["blocks"][number];
type Rel = OmniDocument["relationships"][number];

const make = (title: string, blocks: Block[], relationships: Rel[] = []): OmniDocument => ({
  id: "doc",
  title,
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks,
  relationships,
  views: {},
});

const p = (id: string, content = id): Block => ({ id, type: "paragraph", content });

const byId = (rels: Rel[]) => [...rels].sort((a, b) => a.id.localeCompare(b.id));

function expectRoundTrip(original: OmniDocument, edited: OmniDocument) {
  const changeSet = diffDocumentsToChangeSet(original, edited);
  expect(ChangeSetSchema.safeParse(changeSet).success).toBe(true);
  const applied = applyChangeSet(original, changeSet);
  expect(applied.ok).toBe(true);
  if (!applied.ok) return;
  expect(applied.document.title).toBe(edited.title);
  expect(applied.document.blocks).toEqual(edited.blocks);
  expect(byId(applied.document.relationships)).toEqual(byId(edited.relationships));
}

describe("diffDocumentsToChangeSet", () => {
  it("gives an empty change set for identical documents", () => {
    const d = make("T", [p("a"), p("b")]);
    expect(diffDocumentsToChangeSet(d, structuredClone(d)).operations).toEqual([]);
  });

  it("expresses edits, deletes, adds, moves and a rename, and the result matches", () => {
    const original = make("Old", [p("a"), p("b"), p("c"), p("d")]);
    const edited = make("New", [p("d"), p("a", "A edited"), { id: "n", type: "concept", content: "new" }, p("c")]);
    const ops = diffDocumentsToChangeSet(original, edited).operations.map((o) => o.op);
    expect(ops).toContain("setTitle");
    expect(ops).toContain("deleteBlock");
    expect(ops).toContain("updateBlock");
    expect(ops).toContain("addBlock");
    expectRoundTrip(original, edited);
  });

  it("does not move blocks that only shifted because others were added", () => {
    const original = make("T", [p("a"), p("b")]);
    const edited = make("T", [p("n1"), p("a"), p("n2"), p("b")]);
    const ops = diffDocumentsToChangeSet(original, edited).operations.map((o) => o.op);
    expect(ops).toEqual(["addBlock", "addBlock"]);
    expectRoundTrip(original, edited);
  });

  it("handles connections: delete, add, edit, and changed endpoints", () => {
    const original = make("T", [p("a"), p("b"), p("c")], [
      { id: "r1", sourceBlockId: "a", targetBlockId: "b", type: "related", label: "x" },
      { id: "r2", sourceBlockId: "b", targetBlockId: "c", type: "next" },
      { id: "r3", sourceBlockId: "a", targetBlockId: "c", type: "branch" },
    ]);
    const edited = make("T", [p("a"), p("b"), p("c")], [
      { id: "r1", sourceBlockId: "a", targetBlockId: "b", type: "parent-child", label: "y" },
      { id: "r3", sourceBlockId: "c", targetBlockId: "a", type: "branch" },
      { id: "r4", sourceBlockId: "c", targetBlockId: "b", type: "related" },
    ]);
    expectRoundTrip(original, edited);
  });

  it("regression (seed -1133228079): retype frees the key an added connection needs", () => {
    const original = make("T", [{ id: "b", type: "concept", content: "b" }, p("d")], [
      { id: "r3", sourceBlockId: "d", targetBlockId: "b", type: "related", label: "" },
    ]);
    const edited = make("T", [p("c"), p("d"), { id: "b", type: "concept", content: "b" }], [
      { id: "r1", sourceBlockId: "d", targetBlockId: "b", type: "related", label: "" },
      { id: "r2", sourceBlockId: "c", targetBlockId: "b", type: "related", label: "" },
      { id: "r3", sourceBlockId: "d", targetBlockId: "b", type: "branch", label: "" },
    ]);
    expectRoundTrip(original, edited);
  });

  it("retype then add on the same endpoints: update runs before add", () => {
    const original = make("T", [p("a"), p("b")], [{ id: "r1", sourceBlockId: "a", targetBlockId: "b", type: "related" }]);
    const edited = make("T", [p("a"), p("b")], [
      { id: "r0", sourceBlockId: "a", targetBlockId: "b", type: "related" },
      { id: "r1", sourceBlockId: "a", targetBlockId: "b", type: "branch" },
    ]);
    const ops = diffDocumentsToChangeSet(original, edited).operations.map((o) => o.op);
    expect(ops).toEqual(["updateRelationship", "addRelationship"]);
    expectRoundTrip(original, edited);
  });

  it("delete runs before an add that reuses the key", () => {
    const original = make("T", [p("a"), p("b")], [{ id: "r1", sourceBlockId: "a", targetBlockId: "b", type: "related" }]);
    const edited = make("T", [p("a"), p("b")], [{ id: "r2", sourceBlockId: "a", targetBlockId: "b", type: "related" }]);
    const ops = diffDocumentsToChangeSet(original, edited).operations.map((o) => o.op);
    expect(ops).toEqual(["deleteRelationship", "addRelationship"]);
    expectRoundTrip(original, edited);
  });

  it("orders a retype chain and handles a swapped-type cycle by delete and re-add", () => {
    const rels = (t1: Rel["type"], t2: Rel["type"]): Rel[] => [
      { id: "r1", sourceBlockId: "a", targetBlockId: "b", type: t1 },
      { id: "r2", sourceBlockId: "a", targetBlockId: "b", type: t2 },
    ];
    const swapOriginal = make("T", [p("a"), p("b")], rels("related", "branch"));
    const swapEdited = make("T", [p("a"), p("b")], rels("branch", "related"));
    const swapOps = diffDocumentsToChangeSet(swapOriginal, swapEdited).operations.map((o) => o.op);
    expect(swapOps).toEqual(["deleteRelationship", "deleteRelationship", "addRelationship", "addRelationship"]);
    expectRoundTrip(swapOriginal, swapEdited);

    // chain: r2 moves to a free type first, then r1 takes r2's old type
    const chainOriginal = make("T", [p("a"), p("b")], rels("related", "branch"));
    const chainEdited = make("T", [p("a"), p("b")], rels("branch", "next"));
    const chainOps = diffDocumentsToChangeSet(chainOriginal, chainEdited).operations;
    expect(chainOps.map((o) => o.op)).toEqual(["updateRelationship", "updateRelationship"]);
    expect(chainOps.map((o) => (o as { id: string }).id)).toEqual(["r2", "r1"]);
    expectRoundTrip(chainOriginal, chainEdited);
  });

  it("deletes a block together with its connections", () => {
    const original = make("T", [p("a"), p("b")], [{ id: "r1", sourceBlockId: "a", targetBlockId: "b", type: "related" }]);
    expectRoundTrip(original, make("T", [p("a")], []));
  });

  it("round-trips any pair of documents built from the same pool of ids", () => {
    const ids = ["a", "b", "c", "d", "e", "f"];
    const blockList = fc
      .shuffledSubarray(ids)
      .chain((subset) =>
        fc.tuple(...subset.map((id) => fc.record({ type: fc.constantFrom("paragraph", "concept"), text: fc.string({ maxLength: 8 }) }).map((v) => ({ id, type: v.type, content: v.text }) as Block))),
      );
    const docArb = blockList.chain((blocks) => {
      const present = blocks.map((b) => b.id);
      const relArb =
        present.length < 2
          ? fc.constant([] as Rel[])
          : fc.uniqueArray(fc.integer({ min: 1, max: 4 }), { maxLength: 4 }).chain((rids) =>
              fc.tuple(
                ...rids.map((n) =>
                  fc
                    .tuple(fc.constantFrom(...present), fc.constantFrom(...present), fc.constantFrom("related", "next", "branch", "parent-child"), fc.string({ maxLength: 4 }))
                    .map(([s, t, type, label]) => ({ id: `r${n}`, sourceBlockId: s, targetBlockId: t, type, label }) as Rel),
                ),
              ),
            );
      return fc.tuple(fc.constant(blocks), relArb, fc.string({ minLength: 1, maxLength: 6 }));
    });
    // Connections must not connect a block to itself and must not repeat a pair.
    const valid = (rels: Rel[]) => {
      const seen = new Set<string>();
      for (const r of rels) {
        const key = `${r.sourceBlockId}>${r.targetBlockId}>${r.type}`;
        if (r.sourceBlockId === r.targetBlockId || seen.has(key)) return false;
        seen.add(key);
      }
      return true;
    };
    fc.assert(
      fc.property(docArb, docArb, ([ob, or, ot], [eb, er, et]) => {
        fc.pre(valid(or) && valid(er));
        const original = make(ot, ob, or);
        const edited = make(et, eb, er);
        const changeSet = diffDocumentsToChangeSet(original, edited);
        const applied = applyChangeSet(original, changeSet);
        if (!applied.ok) return false;
        return (
          applied.document.title === edited.title &&
          JSON.stringify(applied.document.blocks) === JSON.stringify(edited.blocks) &&
          // The order of connections carries no meaning, so compare them by id.
          JSON.stringify(byId(applied.document.relationships)) === JSON.stringify(byId(edited.relationships))
        );
      }),
      { numRuns: 300 },
    );
  });
});

describe("newDocumentChangeSet", () => {
  it("fills an empty document with the generated blocks and connections", () => {
    const generated = make("Generated", [p("a"), { id: "c", type: "concept", content: "C" }], [
      { id: "r", sourceBlockId: "a", targetBlockId: "c", type: "related" },
    ]);
    const changeSet = newDocumentChangeSet(generated);
    expect(changeSet.operations.map((o) => o.op)).toEqual(["addBlock", "addBlock", "addRelationship"]);
    const applied = applyChangeSet({ ...generated, blocks: [], relationships: [] }, changeSet);
    expect(applied.ok).toBe(true);
    if (applied.ok) {
      expect(applied.document.blocks).toEqual(generated.blocks);
      expect(applied.document.relationships).toEqual(generated.relationships);
    }
  });
});
