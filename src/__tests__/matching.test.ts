/**
 * T6.1: source matching. Where does each origin ref point after the source changed?
 * Pure; never guesses; position only separates identical texts.
 */
import { describe, expect, it } from "vitest";
import type { ContentBlock } from "@shared/document";
import {
  ANCHOR_PAIR_MIN,
  CANDIDATE_MIN,
  MATCH_MARGIN,
  SIMILAR_MIN,
  TITLE_TARGET_ID,
  resolveRef,
  resolveRefs,
  similarity,
  type MatchDoc,
  type MatchRef,
} from "../core/views/matching";

const list = (id: string, items: string[]): ContentBlock => ({ id, type: "list", content: items });
const para = (id: string, text: string): ContentBlock => ({ id, type: "paragraph", content: text });
const doc = (blocks: ContentBlock[], title = "T"): MatchDoc => ({ title, blocks });
const item = (blockId: string, text: string, occurrence?: number): MatchRef => ({
  kind: "item",
  blockId,
  text,
  aligned: text,
  ...(occurrence === undefined ? {} : { occurrence }),
});
const span = (blockId: string, text: string, occurrence?: number): MatchRef => ({
  kind: "span",
  blockId,
  text,
  aligned: text,
  ...(occurrence === undefined ? {} : { occurrence }),
});
const derived = (id: string, refs: MatchRef[], extra: Partial<NonNullable<ContentBlock["origin"]>> = {}): ContentBlock => ({
  id,
  type: "concept",
  content: "x",
  origin: { method: "rule", refs, ...extra },
});

const MIX = "Mix flour and sugar in a large bowl";
const MIX_EDIT = "Mix flour and sugar in a big bowl";
const WHISK = "Whisk the eggs with milk until smooth";
const WHISK_EDIT = "Whisk the eggs and milk until smooth";

describe("constants", () => {
  it("name the thresholds of the design", () => {
    expect(ANCHOR_PAIR_MIN).toBe(0.6);
    expect(SIMILAR_MIN).toBe(0.75);
    expect(MATCH_MARGIN).toBe(0.15);
    expect(CANDIDATE_MIN).toBe(0.4);
  });
  it("similarity strips markers and is symmetric", () => {
    expect(similarity("**Boil** water", "boil water")).toBe(similarity("boil water", "**Boil** water"));
    expect(similarity("**Boil** water", "boil water")).toBeGreaterThan(0.99);
    expect(similarity("apples", "oranges")).toBe(0);
  });
});

describe("item refs", () => {
  it("exact: unchanged text resolves where it is", () => {
    const d = doc([list("l", ["a one", "b two"])]);
    const r = resolveRef(item("l", "b two"), d, d);
    expect(r).toMatchObject({ status: "exact", confident: true, target: { blockId: "l", itemIndex: 1, text: "b two" } });
  });

  it("small edit keeps its slot between unchanged neighbours (anchored)", () => {
    const prev = doc([list("l", ["Intro line", MIX, "Outro line"])]);
    const next = doc([list("l", ["Intro line", MIX_EDIT, "Outro line"])]);
    expect(resolveRef(item("l", MIX), prev, next)).toMatchObject({
      status: "anchored",
      confident: true,
      target: { blockId: "l", itemIndex: 1, text: MIX_EDIT },
    });
  });

  it("reorder: the text is followed, not the position", () => {
    const prev = doc([list("l", ["alpha", "beta", "gamma"])]);
    const next = doc([list("l", ["gamma", "alpha", "beta"])]);
    expect(resolveRef(item("l", "alpha"), prev, next)).toMatchObject({ status: "exact", target: { itemIndex: 1 } });
    expect(resolveRef(item("l", "gamma"), prev, next)).toMatchObject({ status: "exact", target: { itemIndex: 0 } });
  });

  it("delete plus add of an unrelated item at the same slot is missing, not matched by position", () => {
    const prev = doc([list("l", ["Keep first", "Buy milk", "Keep last"])]);
    const next = doc([list("l", ["Keep first", "Call the dentist", "Keep last"])]);
    const r = resolveRef(item("l", "Buy milk"), prev, next);
    expect(r).toEqual({ status: "missing", confident: false });
  });

  it("duplicates: the occurrence picks the copy", () => {
    const prev = doc([list("l", ["same", "other", "same"])]);
    expect(resolveRef(item("l", "same", 0), prev, prev).target?.itemIndex).toBe(0);
    expect(resolveRef(item("l", "same", 1), prev, prev).target?.itemIndex).toBe(2);
    const next = doc([list("l", ["new", "same", "other", "same"])]);
    expect(resolveRef(item("l", "same", 1), prev, next).target?.itemIndex).toBe(3);
    const fewer = doc([list("l", ["other", "same"])]);
    expect(resolveRef(item("l", "same", 1), prev, fewer)).toMatchObject({ status: "exact", target: { itemIndex: 1 } });
  });

  it("split: an item moved to a new block is relocated", () => {
    const prev = doc([list("l", ["First point stays", "Second point moves"])]);
    const next = doc([list("l", ["First point stays"]), list("l2", ["Second point moves"])]);
    expect(resolveRef(item("l", "Second point moves"), prev, next)).toMatchObject({
      status: "relocated",
      confident: true,
      target: { blockId: "l2", itemIndex: 0 },
    });
  });

  it("merge: an item of a removed block is relocated into the merged block", () => {
    const prev = doc([list("l", ["Alpha item"]), list("l2", ["Beta item"])]);
    const next = doc([list("l", ["Alpha item", "Beta item"])]);
    expect(resolveRef(item("l2", "Beta item"), prev, next)).toMatchObject({
      status: "relocated",
      target: { blockId: "l", itemIndex: 1 },
    });
  });

  it("relocation needs a unique exact copy", () => {
    const prev = doc([list("l", ["Moved text"])]);
    const next = doc([list("a", ["Moved text"]), list("b", ["Moved text"])]);
    expect(resolveRef(item("l", "Moved text"), prev, next).status).toBe("missing");
  });

  it("rewrite: an unrelated rewrite is missing; a loose resemblance is unresolved with candidates", () => {
    const prev = doc([list("l", ["Preheat the oven to 200 degrees"])]);
    const gone = doc([list("l", ["Quarterly revenue grew twelve percent"])]);
    expect(resolveRef(item("l", "Preheat the oven to 200 degrees"), prev, gone)).toEqual({ status: "missing", confident: false });
    const loose = doc([list("l", ["Preheat the oven to bake bread"])]);
    const r = resolveRef(item("l", "Preheat the oven to 200 degrees"), prev, loose);
    expect(r.status).toBe("unresolved");
    expect(r.confident).toBe(false);
    expect(r.target).toBeUndefined();
    expect(r.candidates?.[0]).toMatchObject({ blockId: "l", itemIndex: 0 });
    expect(r.candidates?.[0].similarity).toBeGreaterThanOrEqual(CANDIDATE_MIN);
  });

  it("a removed block with no exact copy elsewhere is missing", () => {
    const prev = doc([list("l", ["Gone item"]), list("k", ["Kept"])]);
    const next = doc([list("k", ["Kept"])]);
    expect(resolveRef(item("l", "Gone item"), prev, next)).toEqual({ status: "missing", confident: false });
  });

  it("multi-item gap: each edited item finds its own new text", () => {
    const prev = doc([list("l", ["Start", MIX, WHISK, "End"])]);
    const next = doc([list("l", ["Start", MIX_EDIT, WHISK_EDIT, "End"])]);
    expect(resolveRef(item("l", MIX), prev, next)).toMatchObject({ status: "anchored", target: { itemIndex: 1, text: MIX_EDIT } });
    expect(resolveRef(item("l", WHISK), prev, next)).toMatchObject({ status: "anchored", target: { itemIndex: 2, text: WHISK_EDIT } });
  });

  it("multi-item gap with a reversed order of edited items still follows the text", () => {
    const prev = doc([list("l", ["Start", MIX, WHISK, "End"])]);
    const next = doc([list("l", ["Start", WHISK_EDIT, MIX_EDIT, "End"])]);
    expect(resolveRef(item("l", MIX), prev, next)).toMatchObject({ target: { itemIndex: 2, text: MIX_EDIT } });
  });

  it("similar: used when there is no anchored gap (stale text, no previous version)", () => {
    const next = doc([list("l", [MIX_EDIT, "Stir the soup slowly"])]);
    expect(resolveRef(item("l", MIX), undefined, next)).toMatchObject({
      status: "similar",
      confident: true,
      target: { itemIndex: 0, text: MIX_EDIT },
    });
  });

  it("margin rule: two equally good new items give no match", () => {
    const prev = doc([list("l", [MIX])]);
    const next = doc([list("l", [MIX_EDIT, "Mix flour and sugar in a huge bowl"])]);
    const r = resolveRef(item("l", MIX), prev, next);
    expect(r.status).toBe("unresolved");
    expect(r.candidates?.map((c) => c.itemIndex)).toEqual([0, 1]);
  });

  it("mutual-best rule: a new item that fits another old item as well is not taken", () => {
    const prev = doc([list("l", [MIX, "Mix flour and sugar in a small bowl"])]);
    const next = doc([list("l", ["Mix flour and sugar in a medium bowl"])]);
    expect(resolveRef(item("l", MIX), prev, next).status).toBe("unresolved");
    expect(resolveRef(item("l", "Mix flour and sugar in a small bowl"), prev, next).status).toBe("unresolved");
  });

  it("mutual-best rule: the closer old item wins the new text by a clear margin", () => {
    const prev = doc([list("l", [MIX, "Stir the soup slowly"])]);
    const next = doc([list("l", [MIX_EDIT])]);
    expect(resolveRef(item("l", MIX), prev, next)).toMatchObject({ status: "anchored", target: { text: MIX_EDIT } });
    expect(resolveRef(item("l", "Stir the soup slowly"), prev, next).status).toBe("missing");
  });

  it("does not use a bare 1:1 position when the texts are too different", () => {
    const prev = doc([list("l", ["Start", "Boil the water for five minutes", "End"])]);
    const next = doc([list("l", ["Start", "Water boiling", "End"])]);
    expect(resolveRef(item("l", "Boil the water for five minutes"), prev, next).confident).toBe(false);
  });
});

describe("title, block and span refs", () => {
  it("title always resolves, to the current title", () => {
    const r = resolveRef({ kind: "title", text: "Old", aligned: "Old" }, doc([], "Old"), doc([], "New title"));
    expect(r).toMatchObject({ status: "exact", confident: true, target: { blockId: TITLE_TARGET_ID, text: "New title" } });
  });

  it("block refs resolve by id, and are missing when the block is gone", () => {
    const ref: MatchRef = { kind: "block", blockId: "p", text: "old", aligned: "old" };
    const next = doc([para("p", "rewritten completely")]);
    expect(resolveRef(ref, doc([para("p", "old")]), next)).toMatchObject({ status: "exact", target: { blockId: "p", text: "rewritten completely" } });
    expect(resolveRef(ref, doc([para("p", "old")]), doc([]))).toEqual({ status: "missing", confident: false });
  });

  it("span: exact with occurrence", () => {
    const d = doc([para("p", "red fish, blue fish, red fish")]);
    expect(resolveRef(span("p", "fish", 1), d, d)).toMatchObject({ status: "exact", target: { blockId: "p", spanStart: 15, text: "fish" } });
    expect(resolveRef(span("p", "red fish", 1), d, d).target?.spanStart).toBe(21);
  });

  it("span: relocated when it moved to one other changed block, otherwise missing, never similar", () => {
    const prev = doc([para("p", "The quick brown fox jumps")]);
    const moved = doc([para("p", "The jumps"), para("q", "A quick brown fox")]);
    expect(resolveRef(span("p", "quick brown fox"), prev, moved)).toMatchObject({ status: "relocated", target: { blockId: "q", spanStart: 2 } });
    const edited = doc([para("p", "The quick brown foxes jumps")]);
    expect(resolveRef(span("p", "quick brown fox"), prev, edited).status).toBe("exact");
    const changed = doc([para("p", "The speedy brown fox jumps")]);
    expect(resolveRef(span("p", "quick brown fox"), prev, changed)).toEqual({ status: "missing", confident: false });
  });
});

describe("resolveRefs", () => {
  it("reports each ref of each live derived block, and skips detached and ai-new blocks", () => {
    const prev = doc([list("l", ["Start", MIX, "End"])]);
    const next = doc([
      list("l", ["Start", MIX_EDIT, "End"]),
      derived("n1", [item("l", MIX), { kind: "title", text: "T", aligned: "T" }]),
      derived("n2", [item("l", "End")], { detached: true }),
      { id: "n3", type: "concept", content: "x", origin: { method: "ai-new", refs: [] } },
      derived("n4", [item("gone", "Nothing")]),
    ]);
    const out = resolveRefs(prev, next);
    expect(out.map((r) => [r.blockId, r.refIndex, r.status])).toEqual([
      ["n1", 0, "anchored"],
      ["n1", 1, "exact"],
      ["n4", 0, "missing"],
    ]);
  });

  it("is pure and deterministic: inputs are unchanged and results are equal", () => {
    const prev = doc([list("l", ["Start", MIX, WHISK, "End"]), list("m", ["Moved text"])]);
    const next = doc([
      list("l", ["Start", WHISK_EDIT, MIX_EDIT, "End"]),
      list("m2", ["Moved text"]),
      derived("n1", [item("l", MIX), item("l", WHISK), item("m", "Moved text"), item("l", "nothing like it")]),
    ]);
    const before = JSON.stringify([prev, next]);
    const a = resolveRefs(prev, next);
    const b = resolveRefs(prev, next);
    expect(JSON.stringify([prev, next])).toBe(before);
    expect(b).toEqual(a);
    expect(a.map((r) => r.status)).toEqual(["anchored", "anchored", "relocated", "missing"]);
  });
});
