/**
 * Phase 3: the shared rules that protect original Text content.
 * Pure functions, no stores, no network.
 */
import { describe, expect, it } from "vitest";
import type { ChangeSet } from "@shared/assistant";
import {
  allowedTargetViews,
  collectSourceTouches,
  isAdditiveOnly,
  namedViews,
  validateSourceProtection,
} from "@shared/assistant";
import type { OmniDocument } from "@shared/document";

const doc = {
  blocks: [
    { id: "h1", type: "heading", content: "Tea", level: 1 },
    { id: "p1", type: "paragraph", content: "Tea is a drink." },
    { id: "p2", type: "paragraph", content: "It is made from leaves." },
    { id: "l1", type: "list", content: ["green", "black"] },
    { id: "c1", type: "concept", content: "Tea" },
  ],
} as Pick<OmniDocument, "blocks">;

const snap = (id: string) => {
  const b = doc.blocks.find((x) => x.id === id)!;
  return { type: b.type, content: b.content, ...(b.level ? { level: b.level } : {}) };
};

const del = (id: string) => ({ op: "deleteBlock", id, expected: snap(id) }) as const;
const upd = (id: string, content: string) => ({ op: "updateBlock", id, expected: snap(id), changes: { content } }) as const;
const add = (id: string, type: "concept" | "paragraph" = "concept") =>
  ({ op: "addBlock", block: { id, type, content: "new" } }) as const;
const cs = (...operations: ChangeSet["operations"]): ChangeSet => ({ operations });

const base = { document: doc, activeView: "text", targetView: "text", message: "tidy this", selectedIds: [] } as const;

describe("which views a request may target", () => {
  it("always allows the active view and adds the views the message names", () => {
    expect([...allowedTargetViews("tidy this up", "text")]).toEqual(["text"]);
    expect([...allowedTargetViews("turn this into a mind map", "text")].sort()).toEqual(["mindmap", "text"]);
    expect([...allowedTargetViews("show it as a flowchart or a table", "text")].sort()).toEqual(["flowchart", "grid", "text"]);
  });

  it("does not list the active view twice and ignores the model's own claim", () => {
    expect(namedViews("make a mind map", "mindmap")).toEqual([]);
    expect(allowedTargetViews("make a mind map", "mindmap").has("grid")).toBe(false);
  });
});

describe("view phrase patterns (T3.2)", () => {
  it.each([
    ["mindmap", ["a mind map", "mind-map", "mindmap", "mind maps", "mind mapping"]],
    ["flowchart", ["a flowchart", "flow chart", "flow-chart", "flow diagram", "process diagram", "process map"]],
    ["grid", ["a grid", "a table", "spreadsheet", "a sheet", "tables"]],
    ["text", ["in text", "to the text view", "into text mode", "text view", "plain text", "as prose"]],
  ] as const)("recognises %s", (view, phrases) => {
    const active = view === "text" ? "grid" : "text";
    for (const p of phrases) expect(namedViews(`please put this ${p}`, active), p).toEqual([view]);
  });

  it("does not match unrelated words", () => {
    expect(namedViews("fix the context and the minded flow of tablets", "text")).toEqual([]);
    expect(namedViews("rewrite the text", "mindmap")).toEqual([]);
  });
});

describe("what a change set does to original content", () => {
  it("reports deletes, rewrites, moves and title changes of original blocks only", () => {
    const touches = collectSourceTouches(
      cs(del("p1"), upd("p2", "different"), { op: "moveBlock", id: "l1", toIndex: 0 }, { op: "setTitle", title: "New", expectedTitle: "Old" }),
      doc,
    );
    expect(touches).toEqual([
      { kind: "deleted", id: "p1" },
      { kind: "updated", id: "p2" },
      { kind: "moved", id: "l1" },
      { kind: "title" },
    ]);
  });

  it("does not count additions, edits of non-original blocks, or updates that change nothing", () => {
    const touches = collectSourceTouches(cs(add("c2"), upd("c1", "Renamed"), upd("p1", "Tea is a drink.")), doc);
    expect(touches).toEqual([]);
  });

  it("recognises an additive-only change set", () => {
    expect(isAdditiveOnly(cs(add("c2"), { op: "addRelationship", relationship: { id: "r", sourceBlockId: "c1", targetBlockId: "c2", type: "related" } }))).toBe(true);
    expect(isAdditiveOnly(cs(add("c2"), upd("c1", "x")))).toBe(false);
  });
});

describe("validateSourceProtection", () => {
  it("rejects the damaged-document scenario: concepts added but every original block deleted", () => {
    const result = validateSourceProtection({
      ...base,
      intent: "convert",
      targetView: "mindmap",
      message: "convert this into a mind map",
      changeSet: cs(add("c2"), add("c3"), del("h1"), del("p1"), del("p2"), del("l1")),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.violations.join(" ")).toMatch(/only add new blocks/);
  });

  it("accepts the same conversion when it only adds, so every original block survives", () => {
    const result = validateSourceProtection({
      ...base,
      intent: "convert",
      targetView: "mindmap",
      message: "convert this into a mind map",
      changeSet: cs(add("c2"), add("c3")),
    });
    expect(result.ok).toBe(true);
  });

  it("rejects edits or deletes of original text when generating for another view", () => {
    for (const intent of ["generate", "extract"] as const) {
      const result = validateSourceProtection({
        ...base,
        intent,
        targetView: "grid",
        message: "make a table of this",
        changeSet: cs(add("t1"), upd("p1", "changed")),
      });
      expect(result.ok, intent).toBe(false);
    }
  });

  it("rejects a response aimed at a view other than the one the user is in", () => {
    const result = validateSourceProtection({
      ...base,
      activeView: "mindmap",
      targetView: "text",
      intent: "edit",
      changeSet: cs(del("p1")),
    });
    expect(result.ok).toBe(false);
  });

  it("allows a plain Text edit to rewrite or delete original text, and says so in the warnings", () => {
    const result = validateSourceProtection({ ...base, intent: "edit", changeSet: cs(upd("p1", "better"), del("p2")) });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.touches).toHaveLength(2);
      expect(result.warnings.join(" ")).toMatch(/Rewrites 1 original text block/);
      expect(result.warnings.join(" ")).toMatch(/Deletes 1 original text block/);
    }
  });

  it("rejects deleting unselected original text when the message is about another view, and allows it when the user selected it", () => {
    const input = { ...base, intent: "edit" as const, message: "tidy this and put it in a mind map", changeSet: cs(del("p1")) };
    expect(validateSourceProtection({ ...input, selectedIds: [] }).ok).toBe(false);
    expect(validateSourceProtection({ ...input, selectedIds: ["p1"] }).ok).toBe(true);
  });

  it("allows a title change only for an edit of the Text itself", () => {
    const rename = cs({ op: "setTitle", title: "New", expectedTitle: "Old" });
    expect(validateSourceProtection({ ...base, intent: "edit", changeSet: rename }).ok).toBe(true);
    expect(validateSourceProtection({ ...base, intent: "edit", message: "also a flowchart please", changeSet: rename }).ok).toBe(false);
  });

  it("does not restrict changes to non-original blocks", () => {
    const result = validateSourceProtection({ ...base, activeView: "mindmap", targetView: "mindmap", intent: "edit", changeSet: cs(upd("c1", "Renamed")) });
    expect(result.ok).toBe(true);
  });
});
