/**
 * T3.17: edited and authored view content needs the second confirmation (design §6.1, NR5.3).
 */
import { describe, expect, it } from "vitest";
import type { ChangeSet } from "@shared/assistant";
import type { ContentBlock, OmniDocument } from "@shared/document";
import { classifyChangeSet } from "../core/document";
import { contentHash } from "../core/views/linkStatus";

const SRC = { id: "src", type: "list", content: ["Alpha", "Beta"] } as ContentBlock;
const ref = (aligned = "Alpha") => ({ kind: "item" as const, blockId: "src", text: aligned, aligned });
const derived = (id: string, content: string, over: Partial<NonNullable<ContentBlock["origin"]>> = {}): ContentBlock => ({
  id,
  type: "concept",
  content,
  origin: { method: "ai", refs: [ref()], generatedHash: contentHash(content), ...over },
});

const doc: OmniDocument = {
  id: "d1",
  title: "Title",
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks: [
    SRC,
    derived("untouched", "Alpha"),
    // content differs from the hash it was generated with
    { ...derived("edited", "Alpha"), content: "Alpha, reworded" },
    // edited, and its source text has since changed
    { ...derived("both", "Gamma", { refs: [ref("Gamma")] }), content: "Gamma, reworded" },
    { id: "authored", type: "concept", content: "Mine" },
    { id: "authoredStep", type: "process", content: "Do it" },
  ],
  relationships: [],
  views: {},
};
const cs = (...operations: ChangeSet["operations"]): ChangeSet => ({ operations });
const snap = (id: string) => {
  const b = doc.blocks.find((x) => x.id === id)!;
  return { type: b.type, content: b.content };
};
const update = (id: string, content = "New") => ({ op: "updateBlock" as const, id, expected: snap(id), changes: { content } });

describe("classifyChangeSet: edited and authored view content", () => {
  it("is modifies-source with a note for an edited derived block", () => {
    const a = classifyChangeSet(cs(update("edited")), doc);
    expect(a).toMatchObject({ risk: "modifies-source", needsConfirmation: true, sourceTouches: [] });
    expect(a.viewContentTouches).toEqual([{ id: "edited", kind: "edited", view: "mindmap" }]);
    expect(a.notes.join(" ")).toMatch(/changes content you edited in the Mind Map view/);
  });

  it("is modifies-source for an edited-and-source-changed derived block", () => {
    const a = classifyChangeSet(cs(update("both")), doc);
    expect(a).toMatchObject({ risk: "modifies-source", needsConfirmation: true });
    expect(a.viewContentTouches[0]).toMatchObject({ id: "both", kind: "edited" });
  });

  it("is modifies-source for an authored view block, naming its view", () => {
    const a = classifyChangeSet(cs(update("authored"), update("authoredStep")), doc);
    expect(a).toMatchObject({ risk: "modifies-source", needsConfirmation: true });
    const notes = a.notes.join(" ");
    expect(notes).toMatch(/content you wrote in the Mind Map view/);
    expect(notes).toMatch(/content you wrote in the Flowchart view/);
  });

  it("covers move and retype of edited or authored blocks", () => {
    expect(classifyChangeSet(cs({ op: "moveBlock", id: "edited", toIndex: 0 }), doc).risk).toBe("modifies-source");
    expect(classifyChangeSet(cs({ op: "moveBlock", id: "authored", toIndex: 0 }), doc).risk).toBe("modifies-source");
    const retype = { op: "updateBlock" as const, id: "authored", expected: snap("authored"), changes: { type: "process" as const } };
    expect(classifyChangeSet(cs(retype), doc).risk).toBe("modifies-source");
  });

  it("keeps deleting edited or authored blocks destructive (also confirmed)", () => {
    const a = classifyChangeSet(cs({ op: "deleteBlock", id: "authored", expected: snap("authored") }), doc);
    expect(a).toMatchObject({ risk: "destructive", needsConfirmation: true });
    expect(a.notes.join(" ")).toMatch(/content you wrote/);
  });

  it("keeps changes to an untouched derived block modifies-view", () => {
    for (const op of [update("untouched"), { op: "moveBlock" as const, id: "untouched", toIndex: 0 }]) {
      expect(classifyChangeSet(cs(op), doc)).toMatchObject({ risk: "modifies-view", needsConfirmation: false, viewContentTouches: [] });
    }
  });

  it("does not count an update that leaves the content or type unchanged", () => {
    const a = classifyChangeSet(cs({ ...update("authored", "Mine") }), doc);
    expect(a.risk).toBe("modifies-view");
  });

  it("stays additive for pure additions, even next to edited content", () => {
    const add = { op: "addBlock" as const, block: { id: "n", type: "concept" as const, content: "x" } };
    expect(classifyChangeSet(cs(add), doc)).toMatchObject({ risk: "additive", needsConfirmation: false });
  });

  it("treats a title change as modifies-source", () => {
    expect(classifyChangeSet(cs({ op: "setTitle", title: "New", expectedTitle: "Title" }), doc)).toMatchObject({
      risk: "modifies-source",
      needsConfirmation: true,
    });
  });

  it("lets the highest class win in a mixed change set", () => {
    const add = { op: "addBlock" as const, block: { id: "n", type: "concept" as const, content: "x" } };
    expect(classifyChangeSet(cs(add, update("untouched")), doc).risk).toBe("modifies-view");
    expect(classifyChangeSet(cs(add, update("untouched"), update("edited")), doc).risk).toBe("modifies-source");
    const del = { op: "deleteBlock" as const, id: "untouched", expected: snap("untouched") };
    expect(classifyChangeSet(cs(update("edited"), del), doc).risk).toBe("destructive");
  });

  it("ignores blocks that are not in the document", () => {
    const ghost = { op: "updateBlock" as const, id: "ghost", expected: { type: "concept" as const, content: "x" }, changes: { content: "y" } };
    expect(classifyChangeSet(cs(ghost), doc).viewContentTouches).toEqual([]);
  });
});
