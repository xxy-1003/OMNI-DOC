// Concrete undo tests. Requirements 9.12, 9.13.
import { describe, expect, it } from "vitest";
import type { ChangeSet } from "@shared/assistant/changeSet";
import type { OmniDocument } from "@shared/document/types";
import { applyChangeSet, undoChangeSet } from "../core/document/changeSet";
import { updateBlock } from "../core/document/operations";
import { documentsEqualIgnoringTimestamps } from "./helpers/assistantArb";

function baseDocument(): OmniDocument {
  return {
    id: "doc-1",
    title: "Original title",
    schemaVersion: 1,
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
    blocks: [
      { id: "b0", type: "heading", content: "Intro", level: 1 },
      { id: "b1", type: "paragraph", content: "Hello world" },
      { id: "b2", type: "list", content: ["one", "two"], ordered: false },
      { id: "b3", type: "paragraph", content: "Last" },
    ],
    relationships: [
      { id: "r0", sourceBlockId: "b0", targetBlockId: "b1", type: "parent-child" },
      { id: "r1", sourceBlockId: "b1", targetBlockId: "b2", type: "related", label: "see" },
    ],
    views: {
      mindMap: { nodePositions: { b0: { x: 1, y: 2 }, b2: { x: 3, y: 4 } } },
      flowchart: { nodePositions: { b2: { x: 5, y: 6 } } },
    },
  };
}

function applied(doc: OmniDocument, changeSet: ChangeSet) {
  const result = applyChangeSet(doc, changeSet);
  if (!result.ok) throw new Error(`apply failed: ${JSON.stringify(result.error)}`);
  return result;
}

describe("undo of an applied Change_Set", () => {
  it("restores the original Document when there is no manual edit", () => {
    const original = baseDocument();
    const { document, record } = applied(original, {
      operations: [
        {
          op: "updateBlock",
          id: "b1",
          expected: { type: "paragraph", content: "Hello world" },
          changes: { content: "Changed by AI" },
        },
        {
          op: "deleteBlock",
          id: "b2",
          expected: { type: "list", content: ["one", "two"], ordered: false },
        },
        {
          op: "updateRelationship",
          id: "r0",
          expected: { sourceBlockId: "b0", targetBlockId: "b1", type: "parent-child" },
          changes: { label: "child" },
        },
        { op: "addBlock", block: { id: "new-b0", type: "paragraph", content: "Added" }, index: 1 },
        {
          op: "addRelationship",
          relationship: { id: "new-r0", sourceBlockId: "b0", targetBlockId: "new-b0", type: "related" },
        },
        { op: "moveBlock", id: "b3", toIndex: 0 },
        { op: "setTitle", title: "New title", expectedTitle: "Original title" },
      ],
    });

    expect(documentsEqualIgnoringTimestamps(document, original)).toBe(false);

    const outcome = undoChangeSet(document, record, { mode: "auto" });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.skipped).toEqual([]);
    expect(documentsEqualIgnoringTimestamps(outcome.document, original)).toBe(true);
  });

  it("reports a Conflict for a manually edited AI-touched Block and keeps the edit without confirmation", () => {
    const original = baseDocument();
    const { document, record } = applied(original, {
      operations: [
        {
          op: "updateBlock",
          id: "b1",
          expected: { type: "paragraph", content: "Hello world" },
          changes: { content: "Changed by AI" },
        },
        {
          op: "updateBlock",
          id: "b3",
          expected: { type: "paragraph", content: "Last" },
          changes: { content: "Also changed by AI" },
        },
      ],
    });
    const edited = updateBlock(document, "b1", { content: "Edited by the user" });

    // Default undo refuses and reports the Conflict.
    const auto = undoChangeSet(edited, record, { mode: "auto" });
    expect(auto.ok).toBe(false);
    if (auto.ok) return;
    expect(auto.conflicts.map((c) => [c.key, c.kind])).toEqual([["block:b1", "modified"]]);

    // Undoing non-conflicting changes only leaves the manual edit in place.
    const partial = undoChangeSet(edited, record, { mode: "nonConflicting" });
    expect(partial.ok).toBe(true);
    if (!partial.ok) return;
    expect(partial.skipped.map((c) => c.key)).toEqual(["block:b1"]);
    expect(partial.overwritten).toEqual([]);
    expect(partial.document.blocks.find((b) => b.id === "b1")?.content).toBe("Edited by the user");
    expect(partial.document.blocks.find((b) => b.id === "b3")?.content).toBe("Last");
  });
});
