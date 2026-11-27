/**
 * Phase 4: pure helpers behind the views (visible-subset positions, selection across views,
 * linked-block highlighting, Mind Map delete re-attachment) and the V1 ownership validator.
 */
import { describe, expect, it } from "vitest";
import type { ChangeSet } from "@shared/assistant";
import { validateOwnership } from "@shared/assistant";
import type { OmniDocument } from "@shared/document";
import { applyChangeSet } from "../core/document";
import { linkedBlockIds, moveTargetIndex, reattachPlan, translateSelection, visibleNeighbour } from "../core/views";

const ref = (blockId: string) => ({ kind: "block" as const, blockId, text: "x", aligned: "x" });
const derived = (id: string, type: "concept" | "process" | "table", from: string) => ({
  id,
  type,
  content: type === "table" ? { columns: ["A"], rows: [["1"]] } : "node",
  origin: { method: "ai" as const, refs: [ref(from)] },
});

const doc = (blocks: OmniDocument["blocks"], relationships: OmniDocument["relationships"] = []): OmniDocument => ({
  id: "d",
  title: "T",
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks,
  relationships,
  views: {},
});

// Text blocks interleaved with blocks other views own.
const mixed = doc([
  { id: "p1", type: "paragraph", content: "one" },
  { id: "c1", type: "concept", content: "idea" },
  { id: "p2", type: "paragraph", content: "two" },
  { id: "s1", type: "process", content: "step" },
  { id: "p3", type: "paragraph", content: "three" },
]);

describe("positions in a view that shows some of the blocks", () => {
  it("finds the next block the view shows, skipping blocks of other views", () => {
    expect(visibleNeighbour(mixed, "text", "p1", 1)?.id).toBe("p2");
    expect(visibleNeighbour(mixed, "text", "p3", -1)?.id).toBe("p2");
    expect(visibleNeighbour(mixed, "text", "p1", -1)).toBeNull();
    expect(visibleNeighbour(mixed, "text", "p3", 1)).toBeNull();
    expect(visibleNeighbour(mixed, "text", "c1", 1)).toBeNull(); // not shown here
  });

  it("maps a move to the document index, so other views' blocks keep their order", () => {
    expect(moveTargetIndex(mixed, "text", "p1", 1)).toBe(2);
    expect(moveTargetIndex(mixed, "text", "p3", -1)).toBe(2);
    expect(moveTargetIndex(mixed, "text", "p1", -1)).toBeNull();
    expect(moveTargetIndex(mixed, "text", "p3", 1)).toBeNull();
  });

  it("moving a text block down past the next text block leaves every other block's relative order", async () => {
    const { moveBlock } = await import("../core/document/operations");
    const target = moveTargetIndex(mixed, "text", "p1", 1)!;
    const moved = moveBlock(mixed, "p1", target);
    expect(moved.blocks.map((b) => b.id)).toEqual(["c1", "p2", "p1", "s1", "p3"]);
    expect(moved.blocks.filter((b) => b.type !== "paragraph").map((b) => b.id)).toEqual(["c1", "s1"]);
    expect(moved.blocks.filter((b) => b.type === "paragraph").map((b) => b.id)).toEqual(["p2", "p1", "p3"]);
    // And up again returns to the start.
    const back = moveBlock(moved, "p1", moveTargetIndex(moved, "text", "p1", -1)!);
    expect(back.blocks.filter((b) => b.type === "paragraph").map((b) => b.id)).toEqual(["p1", "p2", "p3"]);
  });

  it("the Mind Map and Flowchart are positioned among their own blocks only", () => {
    expect(visibleNeighbour(mixed, "mindmap", "c1", 1)).toBeNull();
    expect(visibleNeighbour(mixed, "flowchart", "s1", -1)).toBeNull();
  });
});

describe("translateSelection", () => {
  const linked = doc([
    { id: "p1", type: "paragraph", content: "one" },
    { id: "p2", type: "paragraph", content: "two" },
    derived("n1", "concept", "p1"),
    derived("n2", "concept", "p1"),
    derived("f1", "process", "p2"),
    { id: "t1", type: "table", content: { columns: ["A"], rows: [["1"]] } },
  ]);

  it("keeps blocks the new view shows", () => {
    expect(translateSelection(["n1", "n2"], "mindmap", "mindmap", linked)).toEqual(["n1", "n2"]);
    expect(translateSelection(["p1", "t1"], "text", "grid", linked)).toEqual(["t1"]); // the table is shown in both
    expect(translateSelection(["t1"], "grid", "text", linked)).toEqual(["t1"]);
  });

  it("maps original text to the blocks derived from it in the new view", () => {
    expect(translateSelection(["p1"], "text", "mindmap", linked)).toEqual(["n1", "n2"]);
    expect(translateSelection(["p1", "p2"], "text", "flowchart", linked)).toEqual(["f1"]);
  });

  it("maps derived blocks back to their source", () => {
    expect(translateSelection(["n1", "n2"], "mindmap", "text", linked)).toEqual(["p1"]);
    expect(translateSelection(["f1"], "flowchart", "text", linked)).toEqual(["p2"]);
  });

  it("drops what cannot be mapped, and unknown ids, without touching the document", () => {
    const before = structuredClone(linked);
    expect(translateSelection(["p2"], "text", "mindmap", linked)).toEqual([]);
    expect(translateSelection(["ghost"], "text", "mindmap", linked)).toEqual([]);
    expect(linked).toEqual(before);
  });

  it("keeps order and has no duplicates", () => {
    expect(translateSelection(["n1", "n2", "f1"], "mindmap", "text", linked)).toEqual(["p1", "p2"]);
  });
});

describe("linkedBlockIds (highlighting)", () => {
  const d = doc([
    { id: "p1", type: "paragraph", content: "one" },
    derived("n1", "concept", "p1"),
    derived("n2", "concept", "p1"),
    { id: "p2", type: "paragraph", content: "two" },
  ]);
  it("a selected source highlights its derived blocks, and the reverse", () => {
    expect([...linkedBlockIds(["p1"], d)].sort()).toEqual(["n1", "n2"]);
    expect([...linkedBlockIds(["n1"], d)]).toEqual(["p1"]);
  });
  it("does not highlight blocks that are themselves selected, or unrelated ones", () => {
    expect([...linkedBlockIds(["p1", "n1"], d)]).toEqual(["n2"]);
    expect(linkedBlockIds(["p2"], d).size).toBe(0);
    expect(linkedBlockIds([], d).size).toBe(0);
  });
});

describe("reattachPlan (deleting a Mind Map node)", () => {
  const c = (id: string) => ({ id, type: "concept" as const, content: id });
  const pc = (id: string, a: string, b: string) => ({ id, sourceBlockId: a, targetBlockId: b, type: "parent-child" as const });
  const tree = doc([c("root"), c("mid"), c("a"), c("b"), c("leaf")], [pc("r1", "root", "mid"), pc("r2", "mid", "a"), pc("r3", "mid", "b"), pc("r4", "a", "leaf")]);

  it("attaches the children of the deleted node to its parent", () => {
    expect(reattachPlan(tree, "mid")).toEqual([
      { parentId: "root", childId: "a" },
      { parentId: "root", childId: "b" },
    ]);
  });

  it("a deleted root leaves its children as roots, and a leaf needs nothing", () => {
    expect(reattachPlan(tree, "root")).toEqual([]);
    expect(reattachPlan(tree, "leaf")).toEqual([]);
  });

  it("attaches to each parent when there are several, and skips pairs already connected", () => {
    const d = doc([c("p"), c("q"), c("m"), c("k")], [pc("1", "p", "m"), pc("2", "q", "m"), pc("3", "m", "k"), pc("4", "p", "k")]);
    expect(reattachPlan(d, "m")).toEqual([{ parentId: "q", childId: "k" }]);
  });

  it("ignores links to blocks other views own, and unknown ids", () => {
    const d = doc(
      [c("m"), c("k"), { id: "p", type: "paragraph", content: "text" }],
      [pc("1", "p", "m"), pc("2", "m", "k")],
    );
    expect(reattachPlan(d, "m")).toEqual([]);
    expect(reattachPlan(d, "p")).toEqual([]);
    expect(reattachPlan(d, "ghost")).toEqual([]);
  });

  it("is a plan only: the document is not changed", () => {
    const before = structuredClone(tree);
    reattachPlan(tree, "mid");
    expect(tree).toEqual(before);
  });
});

// ---------------------------------------------------------------------------

describe("V1: AI output respects which view owns which content", () => {
  const base = doc([
    { id: "p1", type: "paragraph", content: "one" },
    { id: "c1", type: "concept", content: "idea" },
    { id: "c2", type: "concept", content: "idea two" },
    { id: "s1", type: "process", content: "step" },
  ]);
  const check = (changeSet: ChangeSet, view: "text" | "grid" | "mindmap" | "flowchart") => {
    const applied = applyChangeSet(base, changeSet);
    expect(applied.ok).toBe(true);
    if (!applied.ok) return ["did not apply"];
    return validateOwnership(changeSet, base, applied.document, view);
  };
  const add = (id: string, type: "paragraph" | "concept" | "process" | "table") => ({
    op: "addBlock" as const,
    block: { id, type, content: type === "table" ? { columns: ["A"], rows: [["1"]] } : "x" },
  });

  it("accepts blocks of the target view's kind", () => {
    expect(check({ operations: [add("n", "paragraph")] }, "text")).toEqual([]);
    expect(check({ operations: [add("n", "concept")] }, "mindmap")).toEqual([]);
    expect(check({ operations: [add("n", "process")] }, "flowchart")).toEqual([]);
    expect(check({ operations: [add("n", "table")] }, "grid")).toEqual([]);
  });

  it("rejects a block of another view's kind", () => {
    expect(check({ operations: [add("n", "concept")] }, "text")[0]).toMatch(/belongs to the Mind Map view/);
    expect(check({ operations: [add("n", "paragraph")] }, "mindmap")[0]).toMatch(/belongs to the Text view/);
    expect(check({ operations: [add("n", "paragraph")] }, "grid")[0]).toMatch(/belongs to the Text view/);
    expect(check({ operations: [add("n", "process")] }, "mindmap")[0]).toMatch(/belongs to the Flowchart view/);
  });

  it("rejects turning an existing block into another view's kind", () => {
    const retype: ChangeSet = { operations: [{ op: "updateBlock", id: "p1", expected: { type: "paragraph", content: "one" }, changes: { type: "concept" } }] };
    expect(check(retype, "text")[0]).toMatch(/cannot be turned into a concept block/);
    const sameOwner: ChangeSet = { operations: [{ op: "updateBlock", id: "c1", expected: { type: "concept", content: "idea" }, changes: { content: "renamed" } }] };
    expect(check(sameOwner, "mindmap")).toEqual([]);
  });

  it("accepts relationships between blocks of the target view with a type it uses", () => {
    const link: ChangeSet = { operations: [{ op: "addRelationship", relationship: { id: "r", sourceBlockId: "c1", targetBlockId: "c2", type: "parent-child" } }] };
    expect(check(link, "mindmap")).toEqual([]);
    const flow: ChangeSet = { operations: [{ op: "addBlock", block: { id: "s2", type: "process", content: "x" } }, { op: "addRelationship", relationship: { id: "r", sourceBlockId: "s1", targetBlockId: "s2", type: "next" } }] };
    expect(check(flow, "flowchart")).toEqual([]);
  });

  it("rejects relationships across views, or of a type the view does not use", () => {
    const across: ChangeSet = { operations: [{ op: "addRelationship", relationship: { id: "r", sourceBlockId: "p1", targetBlockId: "c1", type: "related" } }] };
    expect(check(across, "mindmap")[0]).toMatch(/must join two Mind Map blocks/);
    const wrongType: ChangeSet = { operations: [{ op: "addRelationship", relationship: { id: "r", sourceBlockId: "c1", targetBlockId: "c2", type: "next" } }] };
    expect(check(wrongType, "mindmap")[0]).toMatch(/does not use "next"/);
    const textLink: ChangeSet = { operations: [{ op: "addRelationship", relationship: { id: "r", sourceBlockId: "p1", targetBlockId: "p1", type: "related" } }] };
    expect(applyChangeSet(base, textLink).ok).toBe(false); // self links never apply at all
  });
});
