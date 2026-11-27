/**
 * T3.6 (verify-only): gaps in classifyChangeSet risk-class coverage (design §6.1, NR5.3).
 * The four basic classes are already covered in proposalCore.test.ts; this adds moves,
 * title, relationships, no-op edits, empty sets and precedence. Edited/authored view
 * content is T3.17 and is not tested here.
 */
import { describe, expect, it } from "vitest";
import type { ChangeSet } from "@shared/assistant";
import type { OmniDocument } from "@shared/document";
import { classifyChangeSet } from "../core/document";

const doc: OmniDocument = {
  id: "d1",
  title: "Title",
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks: [
    { id: "p1", type: "paragraph", content: "one" },
    { id: "p2", type: "paragraph", content: "two" },
    { id: "c1", type: "concept", content: "Idea", origin: { method: "ai-new", refs: [] } },
  ],
  relationships: [{ id: "r1", sourceBlockId: "p1", targetBlockId: "c1", type: "related" }],
  views: {},
};
const cs = (...operations: ChangeSet["operations"]): ChangeSet => ({ operations });
const rel = { sourceBlockId: "p1", targetBlockId: "c1", type: "related" as const };

describe("classifyChangeSet risk classes", () => {
  it("treats an empty change set and added relationships as additive", () => {
    expect(classifyChangeSet(cs(), doc)).toMatchObject({ risk: "additive", needsConfirmation: false });
    const a = classifyChangeSet(cs({ op: "addRelationship", relationship: { id: "r2", ...rel } }), doc);
    expect(a).toMatchObject({ risk: "additive", needsConfirmation: false });
  });

  it("treats moving a non-original block and relationship edits/deletes as modifies-view", () => {
    for (const op of [
      { op: "moveBlock", id: "c1", toIndex: 0 },
      { op: "updateRelationship", id: "r1", expected: rel, changes: { label: "x" } },
      { op: "deleteRelationship", id: "r1", expected: rel },
    ] as ChangeSet["operations"]) {
      expect(classifyChangeSet(cs(op), doc)).toMatchObject({ risk: "modifies-view", needsConfirmation: false });
    }
  });

  it("treats moving original text as modifies-source", () => {
    const a = classifyChangeSet(cs({ op: "moveBlock", id: "p1", toIndex: 2 }), doc);
    expect(a).toMatchObject({ risk: "modifies-source", needsConfirmation: true });
    expect(a.notes.join(" ")).toMatch(/Reorders 1 original text block/);
  });

  it("treats a title change as modifies-source", () => {
    const a = classifyChangeSet(cs({ op: "setTitle", title: "New", expectedTitle: "Title" }), doc);
    expect(a).toMatchObject({ risk: "modifies-source", needsConfirmation: true });
    expect(a.notes).toContain("Changes the document title.");
  });

  it("does not count an original-text update that leaves the content unchanged", () => {
    const a = classifyChangeSet(
      cs({ op: "updateBlock", id: "p1", expected: { type: "paragraph", content: "one" }, changes: { content: "one" } }),
      doc,
    );
    expect(a).toMatchObject({ risk: "modifies-view", needsConfirmation: false, sourceTouches: [] });
  });

  it("ranks destructive above modifies-source, and counts non-original deletions", () => {
    const a = classifyChangeSet(
      cs(
        { op: "setTitle", title: "New", expectedTitle: "Title" },
        { op: "deleteBlock", id: "c1", expected: { type: "concept", content: "Idea" } },
      ),
      doc,
    );
    expect(a).toMatchObject({ risk: "destructive", needsConfirmation: true, deletedBlockCount: 1 });
    expect(a.notes.join(" ")).toMatch(/Deletes 1 other block\./);
  });
});
