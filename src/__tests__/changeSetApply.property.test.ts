/**
 * Property tests for `applyChangeSet` and `summarizeChangeSet`.
 *
 * Property 1: Applying a Change_Set preserves validity and untouched content
 * Property 6: Change summary matches the operations
 * Property 3: Rejected Change_Sets change nothing (core level)
 * Property 2: Apply then undo restores touched items and keeps manual edits
 */
import { describe, it, expect } from "vitest";
import fc from "fast-check";

import { OmniDocumentSchema } from "@shared/document";
import type { ChangeSet } from "@shared/assistant/changeSet";
import type { OmniDocument } from "@shared/document";

import { applyChangeSet, summarizeChangeSet, undoChangeSet } from "../core/document/changeSet";
import {
  applyManualEdits,
  arbDocument,
  arbManualEdit,
  arbValidChangeSet,
  documentsEqualIgnoringTimestamps,
} from "./helpers/assistantArb";

const arbDocAndChangeSet = arbDocument.chain((doc) =>
  arbValidChangeSet(doc).map((changeSet) => ({ doc, changeSet })),
);

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

describe("applyChangeSet properties", () => {
  // Feature: omni-ai-assistant, Property 1: Applying a Change_Set preserves validity and untouched content
  it("Property 1: result is schema-valid and untouched items are unchanged", () => {
    /** **Validates: Requirements 4.1, 4.2, 4.11, 4.26, 5.26, 9.5** */
    fc.assert(
      fc.property(arbDocAndChangeSet, ({ doc, changeSet }) => {
        const original = clone(doc);
        const result = applyChangeSet(doc, changeSet);
        expect(result.ok).toBe(true);
        if (!result.ok) return;

        // Input is not mutated.
        expect(doc).toEqual(original);
        expect(OmniDocumentSchema.safeParse(result.document).success).toBe(true);

        const targetedBlocks = new Set<string>();
        const targetedRels = new Set<string>();
        const deletedBlocks = new Set<string>();
        for (const op of changeSet.operations) {
          if (op.op === "updateBlock" || op.op === "deleteBlock" || op.op === "moveBlock") {
            targetedBlocks.add(op.id);
          }
          if (op.op === "deleteBlock") deletedBlocks.add(op.id);
          if (op.op === "updateRelationship" || op.op === "deleteRelationship") {
            targetedRels.add(op.id);
          }
        }

        const afterBlocks = new Map(result.document.blocks.map((b) => [b.id, b]));
        const afterRels = new Map(result.document.relationships.map((r) => [r.id, r]));
        for (const block of doc.blocks) {
          if (targetedBlocks.has(block.id)) continue;
          expect(afterBlocks.get(block.id)).toEqual(block);
        }
        for (const rel of doc.relationships) {
          if (targetedRels.has(rel.id)) continue;
          if (deletedBlocks.has(rel.sourceBlockId) || deletedBlocks.has(rel.targetBlockId)) continue;
          expect(afterRels.get(rel.id)).toEqual(rel);
        }
        for (const view of ["mindMap", "flowchart"] as const) {
          const before = doc.views[view]?.nodePositions ?? {};
          const after = result.document.views[view]?.nodePositions ?? {};
          for (const [id, position] of Object.entries(before)) {
            if (targetedBlocks.has(id)) continue;
            expect(after[id]).toEqual(position);
          }
        }
      }),
      { numRuns: 100 },
    );
  });

  it("Property 1: add-only Change_Sets keep every existing Block, Relationship and position", () => {
    /** **Validates: Requirements 4.2, 4.11, 9.5** */
    const arbAddOnly = arbDocAndChangeSet.map(({ doc, changeSet }) => ({
      doc,
      changeSet: {
        operations: changeSet.operations.filter(
          (op) => op.op === "addBlock" || op.op === "addRelationship",
        ),
      } as ChangeSet,
    }));
    fc.assert(
      fc.property(arbAddOnly, ({ doc, changeSet }) => {
        const result = applyChangeSet(doc, changeSet);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        const afterBlocks = new Map(result.document.blocks.map((b) => [b.id, b]));
        const afterRels = new Map(result.document.relationships.map((r) => [r.id, r]));
        for (const block of doc.blocks) expect(afterBlocks.get(block.id)).toEqual(block);
        for (const rel of doc.relationships) expect(afterRels.get(rel.id)).toEqual(rel);
        expect(result.document.views).toEqual(doc.views);
        expect(result.document.title).toBe(doc.title);
        expect(OmniDocumentSchema.safeParse(result.document).success).toBe(true);
      }),
      { numRuns: 100 },
    );
  });

  // Feature: omni-ai-assistant, Property 6: Change summary matches the operations
  it("Property 6: summary counts match the operations", () => {
    /** **Validates: Requirements 4.9, 4.12** */
    fc.assert(
      fc.property(arbDocAndChangeSet, ({ doc, changeSet }) => {
        const count = (name: string) => changeSet.operations.filter((o) => o.op === name).length;
        const deletedIds = changeSet.operations.flatMap((o) => (o.op === "deleteBlock" ? [o.id] : []));
        const removed = new Set<string>(
          changeSet.operations.flatMap((o) => (o.op === "deleteRelationship" ? [o.id] : [])),
        );
        for (const rel of doc.relationships) {
          if (deletedIds.includes(rel.sourceBlockId) || deletedIds.includes(rel.targetBlockId)) {
            removed.add(rel.id);
          }
        }

        const summary = summarizeChangeSet(changeSet, doc);
        expect(summary.blocksAdded).toBe(count("addBlock"));
        expect(summary.blocksUpdated).toBe(count("updateBlock"));
        expect(summary.blocksDeleted).toBe(count("deleteBlock"));
        expect(summary.relationshipsAdded).toBe(count("addRelationship"));
        expect(summary.relationshipsRemoved).toBe(removed.size);
        expect(summary.deletedBlocks.map((d) => d.id).sort()).toEqual([...deletedIds].sort());

        // The record produced by apply carries the same summary.
        const result = applyChangeSet(doc, changeSet);
        expect(result.ok).toBe(true);
        if (result.ok) expect(result.record.summary).toEqual(summary);
      }),
      { numRuns: 100 },
    );
  });

  // Feature: omni-ai-assistant, Property 3: Rejected Change_Sets change nothing (core level)
  describe("Property 3: rejected Change_Sets change nothing", () => {
    const withBlock = arbDocument.filter((d) => d.blocks.length > 0);
    const arbPick = fc.nat();

    const expectUntouched = (doc: OmniDocument, changeSet: ChangeSet) => {
      const original = clone(doc);
      const result = applyChangeSet(doc, changeSet);
      expect(doc).toEqual(original);
      return result;
    };

    it("missing ids are reported as missing-id", () => {
      /** **Validates: Requirements 4.14, 9.7** */
      fc.assert(
        fc.property(arbDocAndChangeSet, fc.constantFrom("updateBlock", "deleteBlock", "moveBlock", "updateRelationship", "deleteRelationship"), ({ doc, changeSet }, kind) => {
          const ghost = kind.includes("Relationship") ? "ghost-r" : "ghost-b";
          const bad =
            kind === "updateBlock"
              ? { op: "updateBlock" as const, id: ghost, expected: { type: "paragraph" as const, content: "x" }, changes: { content: "y" } }
              : kind === "deleteBlock"
                ? { op: "deleteBlock" as const, id: ghost, expected: { type: "paragraph" as const, content: "x" } }
                : kind === "moveBlock"
                  ? { op: "moveBlock" as const, id: ghost, toIndex: 0 }
                  : kind === "updateRelationship"
                    ? {
                        op: "updateRelationship" as const,
                        id: ghost,
                        expected: { sourceBlockId: "a", targetBlockId: "b", type: "related" as const },
                        changes: { label: "z" },
                      }
                    : {
                        op: "deleteRelationship" as const,
                        id: ghost,
                        expected: { sourceBlockId: "a", targetBlockId: "b", type: "related" as const },
                      };
          const result = expectUntouched(doc, { operations: [...changeSet.operations, bad] });
          expect(result.ok).toBe(false);
          if (!result.ok) {
            expect(result.error.kind).toBe("missing-id");
            if (result.error.kind === "missing-id") expect(result.error.ids).toContain(ghost);
          }
        }),
        { numRuns: 100 },
      );
    });

    it("self links and missing endpoints are reported as invalid-relationship", () => {
      /** **Validates: Requirements 4.15, 9.7** */
      fc.assert(
        fc.property(withBlock, arbPick, fc.boolean(), (doc, pick, self) => {
          const block = doc.blocks[pick % doc.blocks.length];
          const relationship = {
            id: "bad-r",
            sourceBlockId: block.id,
            targetBlockId: self ? block.id : "ghost-b",
            type: "related" as const,
          };
          const result = expectUntouched(doc, { operations: [{ op: "addRelationship", relationship }] });
          expect(result.ok).toBe(false);
          if (!result.ok) {
            expect(result.error.kind).toBe("invalid-relationship");
            if (result.error.kind === "invalid-relationship") {
              expect(result.error.relationshipIds).toContain("bad-r");
            }
          }
        }),
        { numRuns: 100 },
      );
    });

    it("differing expected prior content is reported as stale", () => {
      /** **Validates: Requirements 4.17, 9.7** */
      fc.assert(
        fc.property(withBlock, arbPick, fc.boolean(), (doc, pick, update) => {
          const block = doc.blocks[pick % doc.blocks.length];
          const expected = { type: block.type, content: "stale-content-that-never-matches" };
          const op = update
            ? { op: "updateBlock" as const, id: block.id, expected, changes: { content: "new" } }
            : { op: "deleteBlock" as const, id: block.id, expected };
          const result = expectUntouched(doc, { operations: [op] });
          expect(result.ok).toBe(false);
          if (!result.ok) {
            expect(result.error.kind).toBe("stale");
            if (result.error.kind === "stale") {
              expect(result.error.items.map((i) => i.key)).toContain(`block:${block.id}`);
            }
          }
        }),
        { numRuns: 100 },
      );
    });

    it("a stale title is reported as stale", () => {
      /** **Validates: Requirements 4.17** */
      fc.assert(
        fc.property(arbDocument, (doc) => {
          const result = expectUntouched(doc, {
            operations: [{ op: "setTitle", title: "t", expectedTitle: `${doc.title}-other` }],
          });
          expect(result.ok).toBe(false);
          if (!result.ok) expect(result.error.kind).toBe("stale");
        }),
        { numRuns: 50 },
      );
    });
  });
});

// Feature: omni-ai-assistant, Property 2: Apply then undo restores touched items and keeps manual edits
describe("Property 2: apply then undo", () => {
  const arbScenario = arbDocAndChangeSet.chain(({ doc, changeSet }) => {
    const applied = applyChangeSet(doc, changeSet);
    if (!applied.ok) throw new Error("generated Change_Set was rejected");
    const keys = applied.record.touched.map((t) => t.key);
    return arbManualEdit(applied.document, keys).map((edits) => ({
      doc,
      applied,
      keys: new Set(keys),
      edits,
    }));
  });

  it("restores touched items, keeps manual edits, and equals the original when there are none", () => {
    /** **Validates: Requirements 4.3, 4.6, 4.7, 4.12, 4.18, 4.23, 9.6, 9.12** */
    fc.assert(
      fc.property(arbScenario, ({ doc, applied, keys, edits }) => {
        if (!applied.ok) return;
        const edited = applyManualEdits(applied.document, edits);
        const out = undoChangeSet(edited, applied.record, { mode: "auto" });
        expect(out.ok).toBe(true);
        if (!out.ok) return;
        const result = out.document;
        expect(out.skipped).toEqual([]);
        expect(OmniDocumentSchema.safeParse(result).success).toBe(true);

        const resBlocks = new Map(result.blocks.map((b) => [b.id, b]));
        const resRels = new Map(result.relationships.map((r) => [r.id, r]));
        const editedBlocks = new Map(edited.blocks.map((b) => [b.id, b]));
        const editedRels = new Map(edited.relationships.map((r) => [r.id, r]));

        // Touched items equal their original state.
        for (const block of doc.blocks) {
          if (keys.has(`block:${block.id}`)) expect(resBlocks.get(block.id)).toEqual(block);
        }
        for (const rel of doc.relationships) {
          if (keys.has(`rel:${rel.id}`)) expect(resRels.get(rel.id)).toEqual(rel);
        }
        for (const key of keys) {
          const id = key.slice(key.indexOf(":") + 1);
          if (key.startsWith("block:") && !doc.blocks.some((b) => b.id === id)) {
            expect(resBlocks.has(id)).toBe(false);
          }
          if (key.startsWith("rel:") && !doc.relationships.some((r) => r.id === id)) {
            expect(resRels.has(id)).toBe(false);
          }
        }
        if (keys.has("title")) expect(result.title).toBe(doc.title);

        // Untouched items equal their post-manual-edit state.
        for (const [id, block] of editedBlocks) {
          if (!keys.has(`block:${id}`)) expect(resBlocks.get(id)).toEqual(block);
        }
        for (const [id, rel] of editedRels) {
          if (!keys.has(`rel:${id}`)) expect(resRels.get(id)).toEqual(rel);
        }
        for (const view of ["mindMap", "flowchart"] as const) {
          const before = edited.views[view]?.nodePositions ?? {};
          const after = result.views[view]?.nodePositions ?? {};
          for (const [id, position] of Object.entries(before)) {
            if (!keys.has(`block:${id}`)) expect(after[id]).toEqual(position);
          }
          // Deleted Blocks get their original positions back.
          for (const [id, position] of Object.entries(doc.views[view]?.nodePositions ?? {})) {
            if (keys.has(`block:${id}`) && !editedBlocks.has(id)) expect(after[id]).toEqual(position);
          }
        }

        // Original Blocks keep their original relative order.
        const origIds = doc.blocks.map((b) => b.id);
        expect(result.blocks.map((b) => b.id).filter((id) => origIds.includes(id))).toEqual(origIds);

        if (edits.length === 0) {
          // Relationships are an unordered set (restored ones are appended), so compare by id.
          const byId = (d: OmniDocument): OmniDocument => ({
            ...d,
            relationships: [...d.relationships].sort((a, b) => a.id.localeCompare(b.id)),
          });
          expect(documentsEqualIgnoringTimestamps(byId(result), byId(doc))).toBe(true);
        }
      }),
      { numRuns: 100 },
    );
  });
});
