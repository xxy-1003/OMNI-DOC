/**
 * Phase 4: provenance (`origin`) in the document schema, in Change_Sets and in undo.
 */
import { describe, expect, it } from "vitest";
import type { ChangeSet } from "@shared/assistant";
import { ChangeSetSchema, ModelResponseSchema } from "@shared/assistant";
import { OmniDocumentSchema, type OmniDocument } from "@shared/document";
import { applyChangeSet, findOriginIssues, undoChangeSet } from "../core/document";
import { diffDocumentsToChangeSet } from "../../server/src/services/documentDiff";

const base = (over: Partial<OmniDocument> = {}): OmniDocument => ({
  id: "d",
  title: "Tea",
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks: [
    { id: "p1", type: "paragraph", content: "Tea is a drink." },
    { id: "l1", type: "list", content: ["green", "black"] },
    { id: "c1", type: "concept", content: "Tea" },
  ],
  relationships: [],
  views: {},
  ...over,
});

const ref = { kind: "block", blockId: "p1", text: "Tea is a drink.", aligned: "Tea is a drink." } as const;
const ruleOrigin = { method: "rule", refs: [ref], generatedHash: "abc" } as const;

const parseBlock = (block: unknown) => OmniDocumentSchema.safeParse(base({ blocks: [block as never] }));

describe("origin in the document schema", () => {
  it("documents without origin parse exactly as before", () => {
    const doc = base();
    expect(OmniDocumentSchema.parse(doc)).toEqual(doc);
    expect(JSON.stringify(OmniDocumentSchema.parse(doc))).not.toContain("origin");
  });

  it("accepts rule, ai and ai-new origins on blocks another view owns", () => {
    expect(parseBlock({ id: "c", type: "concept", content: "x", origin: ruleOrigin }).success).toBe(true);
    expect(parseBlock({ id: "c", type: "concept", content: "x", origin: { method: "ai", refs: [ref] } }).success).toBe(true);
    expect(parseBlock({ id: "c", type: "process", content: "x", origin: { method: "ai-new", refs: [] } }).success).toBe(true);
    const title = { kind: "title", text: "Tea", aligned: "Tea" };
    expect(parseBlock({ id: "c", type: "decision", content: "x", origin: { method: "rule", refs: [title], generatedHash: "h" } }).success).toBe(true);
  });

  it("accepts item and span references with an occurrence, and derived tables with row references", () => {
    const item = { kind: "item", blockId: "l1", text: "green", aligned: "green", occurrence: 0 };
    const span = { kind: "span", blockId: "p1", text: "Tea", aligned: "Tea" };
    const table = {
      id: "t",
      type: "table",
      content: { columns: ["A", "B"], rows: [["1", "2"]], rowKeys: ["k1"] },
      origin: {
        method: "rule",
        refs: [item, span],
        generatedHash: "h",
        delimiter: ":",
        shape: { columns: 2 },
        rowRefs: { k1: { text: "green", aligned: "green", generatedHash: "r" } },
      },
    };
    expect(parseBlock(table).success).toBe(true);
  });

  it("rejects origin on original text blocks", () => {
    for (const type of ["heading", "paragraph", "list"] as const) {
      const content = type === "list" ? ["a"] : "a";
      expect(parseBlock({ id: "x", type, content, origin: { method: "ai-new", refs: [] } }).success, type).toBe(false);
    }
  });

  it("rejects invalid combinations", () => {
    const bad = (origin: unknown) => parseBlock({ id: "c", type: "concept", content: "x", origin }).success;
    // a stored rule block may lack generatedHash (baseline unknown); new blocks may not (legacyBaseline.test.ts)
    expect(bad({ method: "rule", refs: [ref] })).toBe(true);
    expect(bad({ method: "rule", refs: [], generatedHash: "h" })).toBe(false); // needs a source
    expect(bad({ method: "ai", refs: [] })).toBe(false); // needs a source
    expect(bad({ method: "ai-new", refs: [ref] })).toBe(false); // has no source
    expect(bad({ method: "ai", refs: Array.from({ length: 9 }, () => ref) })).toBe(false); // at most 8
    expect(bad({ method: "magic", refs: [ref] })).toBe(false);
    expect(bad({ method: "ai", refs: [{ kind: "block", text: "x", aligned: "x" }] })).toBe(false); // block ref needs a blockId
    expect(parseBlock({ id: "c", type: "concept", content: "x", origin: { method: "ai", refs: [ref], rowRefs: { k: { text: "a", aligned: "a", generatedHash: "h" } } } }).success).toBe(false); // rowRefs only on tables
  });
});

describe("origin through Change_Set operations and undo", () => {
  const derived = { id: "n1", type: "concept" as const, content: "Tea", origin: ruleOrigin };

  it("addBlock keeps origin, and undo removes the block", () => {
    const doc = base();
    const result = applyChangeSet(doc, { operations: [{ op: "addBlock", block: derived }] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.document.blocks.find((b) => b.id === "n1")?.origin).toEqual(ruleOrigin);
    const undone = undoChangeSet(result.document, result.record, { mode: "auto" });
    expect(undone.ok).toBe(true);
    if (undone.ok) expect(undone.document.blocks.map((b) => b.id)).toEqual(["p1", "l1", "c1"]);
  });

  it("updateBlock can change origin, and undo restores the old one (or none)", () => {
    const doc = base({ blocks: [...base().blocks, derived] });
    const next = { method: "ai", refs: [ref] } as const;
    const changed = applyChangeSet(doc, {
      operations: [{ op: "updateBlock", id: "n1", expected: { type: "concept", content: "Tea", origin: ruleOrigin }, changes: { origin: next } }],
    });
    expect(changed.ok).toBe(true);
    if (!changed.ok) return;
    expect(changed.document.blocks.find((b) => b.id === "n1")?.origin).toEqual(next);
    const undone = undoChangeSet(changed.document, changed.record, { mode: "auto" });
    expect(undone.ok).toBe(true);
    if (undone.ok) expect(undone.document.blocks.find((b) => b.id === "n1")?.origin).toEqual(ruleOrigin);

    const plain = applyChangeSet(base(), {
      operations: [{ op: "updateBlock", id: "c1", expected: { type: "concept", content: "Tea" }, changes: { origin: next } }],
    });
    expect(plain.ok).toBe(true);
    if (!plain.ok) return;
    const back = undoChangeSet(plain.document, plain.record, { mode: "auto" });
    expect(back.ok).toBe(true);
    if (back.ok) expect(back.document.blocks.find((b) => b.id === "c1")?.origin).toBeUndefined();
  });

  it("deleteBlock then undo restores the block with its origin", () => {
    const doc = base({ blocks: [...base().blocks, derived] });
    const deleted = applyChangeSet(doc, {
      operations: [{ op: "deleteBlock", id: "n1", expected: { type: "concept", content: "Tea", origin: ruleOrigin } }],
    });
    expect(deleted.ok).toBe(true);
    if (!deleted.ok) return;
    const undone = undoChangeSet(deleted.document, deleted.record, { mode: "auto" });
    expect(undone.ok).toBe(true);
    if (undone.ok) expect(undone.document.blocks.find((b) => b.id === "n1")).toEqual(derived);
  });

  it("an expected snapshot that omits the block's origin is stale", () => {
    const doc = base({ blocks: [...base().blocks, derived] });
    const result = applyChangeSet(doc, {
      operations: [{ op: "deleteBlock", id: "n1", expected: { type: "concept", content: "Tea" } }],
    });
    expect(result).toMatchObject({ ok: false, error: { kind: "stale" } });
  });

  it("an operation that puts origin on original text is refused", () => {
    const result = applyChangeSet(base(), {
      operations: [{ op: "updateBlock", id: "p1", expected: { type: "paragraph", content: "Tea is a drink." }, changes: { origin: { method: "ai-new", refs: [] } } }],
    });
    expect(result.ok).toBe(false);
  });
});

describe("document-level provenance checks", () => {
  it("accepts references to original text, and to a source that no longer exists", () => {
    const doc = base({ blocks: [...base().blocks, { id: "n1", type: "concept", content: "x", origin: ruleOrigin }, { id: "n2", type: "concept", content: "y", origin: { method: "rule", refs: [{ ...ref, blockId: "deleted-long-ago" }], generatedHash: "h" } }] });
    expect(findOriginIssues(doc)).toEqual([]);
  });

  it("rejects a block derived from itself, and a chain through another derived block", () => {
    const self: ChangeSet = { operations: [{ op: "addBlock", block: { id: "n1", type: "concept", content: "x", origin: { method: "ai", refs: [{ ...ref, blockId: "n1" }] } } }] };
    expect(applyChangeSet(base(), self)).toMatchObject({ ok: false, error: { kind: "invalid-operation" } });

    const chain: ChangeSet = { operations: [{ op: "addBlock", block: { id: "n2", type: "concept", content: "x", origin: { method: "ai", refs: [{ ...ref, blockId: "c1" }] } } }] };
    const result = applyChangeSet(base(), chain);
    expect(result).toMatchObject({ ok: false, error: { kind: "invalid-operation" } });
    if (!result.ok && result.error.kind === "invalid-operation") expect(result.error.message).toMatch(/only original text/);
  });

  it("reports issues without touching the document", () => {
    const doc = base({ blocks: [...base().blocks, { id: "n1", type: "concept", content: "x", origin: { method: "ai", refs: [{ ...ref, blockId: "c1" }] } }] });
    expect(findOriginIssues(doc)).toEqual([{ blockId: "n1", refBlockId: "c1", reason: "chain" }]);
  });
});

describe("only the app writes provenance", () => {
  it("origin in a model response is dropped when the response is parsed", () => {
    const parsed = ModelResponseSchema.parse({
      reply: "ok",
      operations: [
        { op: "addBlock", block: { id: "n", type: "concept", content: "x", origin: ruleOrigin } },
        { op: "updateBlock", id: "c1", changes: { content: "y", origin: ruleOrigin } },
      ],
    });
    expect(JSON.stringify(parsed)).not.toContain("origin");
  });

  it("the legacy edit diff never copies provenance from the AI result, and keeps it in expected snapshots", () => {
    const original = base({ blocks: [...base().blocks, { id: "n1", type: "concept", content: "x", origin: ruleOrigin }] });
    const edited = base({
      blocks: [...original.blocks.filter((b) => b.id !== "n1"), { id: "n2", type: "concept", content: "new", origin: { method: "ai-new", refs: [] } }],
    });
    const changeSet = diffDocumentsToChangeSet(original, edited);
    const added = changeSet.operations.find((o) => o.op === "addBlock");
    const deleted = changeSet.operations.find((o) => o.op === "deleteBlock");
    expect(added && added.op === "addBlock" && "origin" in added.block).toBe(false);
    expect(deleted && deleted.op === "deleteBlock" && deleted.expected.origin).toEqual(ruleOrigin);
    expect(applyChangeSet(original, changeSet).ok).toBe(true);
  });
});

describe("origin survives Change_Set parsing (T4.1)", () => {
  const withOrigin = { type: "concept" as const, content: "Tea", origin: ruleOrigin };
  const next = { method: "ai", refs: [ref] } as const;

  it("round-trips through addBlock, updateBlock expected and changes, and deleteBlock expected", () => {
    const changeSet: ChangeSet = {
      operations: [
        { op: "addBlock", block: { id: "n1", ...withOrigin } },
        { op: "updateBlock", id: "n2", expected: withOrigin, changes: { origin: next } },
        { op: "deleteBlock", id: "n3", expected: withOrigin },
      ],
    };
    const parsed = ChangeSetSchema.parse(JSON.parse(JSON.stringify(changeSet)));
    expect(parsed).toEqual(changeSet);
    const [add, update, del] = parsed.operations;
    expect(add.op === "addBlock" && add.block.origin).toEqual(ruleOrigin);
    expect(update.op === "updateBlock" && update.expected.origin).toEqual(ruleOrigin);
    expect(update.op === "updateBlock" && update.changes.origin).toEqual(next);
    expect(del.op === "deleteBlock" && del.expected.origin).toEqual(ruleOrigin);
  });

  it("applies and undoes a Change_Set whose snapshots carry origin, ending at the original document", () => {
    const doc = base({ blocks: [...base().blocks, { id: "n1", ...withOrigin }] });
    const applied = applyChangeSet(doc, {
      operations: [
        { op: "updateBlock", id: "n1", expected: withOrigin, changes: { origin: next } },
        { op: "deleteBlock", id: "n1", expected: { type: "concept", content: "Tea", origin: next } },
      ],
    });
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    const undone = undoChangeSet(applied.document, applied.record, { mode: "auto" });
    expect(undone.ok).toBe(true);
    if (undone.ok) expect(undone.document.blocks.find((b) => b.id === "n1")).toEqual({ id: "n1", ...withOrigin });
  });

  it("rejects an invalid origin in any block-carrying operation", () => {
    const bad = { method: "rule", refs: [ref] }; // rule needs generatedHash
    const ops = [
      { op: "addBlock", block: { id: "n", type: "concept", content: "x", origin: bad } },
      { op: "updateBlock", id: "n", expected: { type: "concept", content: "x" }, changes: { origin: bad } },
      { op: "deleteBlock", id: "n", expected: { type: "concept", content: "x", origin: bad } },
    ];
    for (const op of ops) expect(ChangeSetSchema.safeParse({ operations: [op] }).success).toBe(false);
  });

  it("updateBlock.expected alone accepts a rule origin without generatedHash (baseline unknown), but nothing else loosens", () => {
    const parse = (origin: unknown) =>
      ChangeSetSchema.safeParse({
        operations: [{ op: "updateBlock", id: "n", expected: { type: "concept", content: "x", origin }, changes: {} }],
      }).success;
    expect(parse({ method: "rule", refs: [ref] })).toBe(true);
    expect(parse({ method: "rule", refs: [] })).toBe(false); // still needs a source
    expect(parse({ method: "ai-new", refs: [ref] })).toBe(false);
    expect(parse({ method: "rule", refs: [{ kind: "block" }] })).toBe(false); // malformed ref
  });

  it("operations without origin parse unchanged", () => {
    const changeSet: ChangeSet = {
      operations: [
        { op: "addBlock", block: { id: "n", type: "concept", content: "x" } },
        { op: "updateBlock", id: "c1", expected: { type: "concept", content: "Tea" }, changes: { content: "y" } },
        { op: "deleteBlock", id: "c1", expected: { type: "concept", content: "Tea" } },
      ],
    };
    const parsed = ChangeSetSchema.parse(changeSet);
    expect(parsed).toEqual(changeSet);
    expect(JSON.stringify(parsed)).not.toContain("origin");
  });
});
