/**
 * Property 4: Conflicting items are never overwritten without explicit confirmation.
 *
 * **Validates: Requirements 4.19, 4.20, 4.21, 4.22, 4.23, 9.13**
 */
import { describe, it, expect } from "vitest";
import fc from "fast-check";
import type { OmniDocument } from "../core/document/types";
import {
  applyChangeSet,
  detectConflicts,
  undoChangeSet,
  type UndoRecord,
} from "../core/document/changeSet";
import {
  addRelationship,
  deleteBlock,
  deleteRelationship,
  insertBlockAt,
  updateBlock,
  updateDocumentTitle,
  updateRelationship,
} from "../core/document/operations";
import {
  applyManualEdits,
  arbDocument,
  arbManualEdit,
  arbValidChangeSet,
  documentsEqualIgnoringTimestamps,
} from "./helpers/assistantArb";

// --- Scenario: apply a Change_Set, then interfere with some touched items ---

type Scenario = {
  tampered: OmniDocument;
  record: UndoRecord;
  pick: boolean[]; // random subset selector for overwrite keys
};

const stable = (v: unknown): string =>
  JSON.stringify(v, (_k, val) =>
    val && typeof val === "object" && !Array.isArray(val)
      ? Object.fromEntries(Object.entries(val).sort(([a], [b]) => (a < b ? -1 : 1)))
      : val,
  );

/** State of one touched item in a Document: block or relationship content, or the title. */
function stateOf(doc: OmniDocument, key: string): string {
  if (key === "title") return stable(doc.title);
  const id = key.slice(key.indexOf(":") + 1);
  if (key.startsWith("block:")) return stable(doc.blocks.find((b) => b.id === id) ?? null);
  return stable(doc.relationships.find((r) => r.id === id) ?? null);
}

function interfere(
  doc: OmniDocument,
  item: UndoRecord["touched"][number],
  choice: number,
): OmniDocument {
  if (choice === 0) return doc;
  const id = item.key.slice(item.key.indexOf(":") + 1);
  if (item.key === "title") return updateDocumentTitle(doc, "TAMPERED TITLE");
  if (item.key.startsWith("block:")) {
    if (item.kind === "deleted") {
      if (doc.blocks.some((b) => b.id === id)) return doc;
      return insertBlockAt(doc, doc.blocks.length, { id, type: "paragraph", content: "TAMPERED" })
        .document;
    }
    if (!doc.blocks.some((b) => b.id === id)) return doc;
    return choice === 1
      ? updateBlock(doc, id, { type: "paragraph", content: "TAMPERED", level: undefined, ordered: undefined })
      : deleteBlock(doc, id);
  }
  if (item.kind === "deleted") {
    const before = item.before as { sourceBlockId: string; targetBlockId: string; type: never };
    if (doc.relationships.some((r) => r.id === id)) return doc;
    const result = addRelationship(doc, before.sourceBlockId, before.targetBlockId, before.type, "TAMPERED", id);
    return result.ok ? result.document : doc;
  }
  if (!doc.relationships.some((r) => r.id === id)) return doc;
  return choice === 1 ? updateRelationship(doc, id, { label: "TAMPERED" }) : deleteRelationship(doc, id);
}

const arbScenario: fc.Arbitrary<Scenario> = arbDocument
  .chain((doc) => arbValidChangeSet(doc).map((changeSet) => ({ doc, changeSet })))
  .chain(({ doc, changeSet }) => {
    const applied = applyChangeSet(doc, changeSet);
    if (!applied.ok) throw new Error(`generated Change_Set rejected: ${JSON.stringify(applied.error)}`);
    const { document, record } = applied;
    return fc
      .record({
        choices: fc.array(fc.constantFrom(0, 0, 1, 2), {
          minLength: record.touched.length,
          maxLength: record.touched.length,
        }),
        edits: arbManualEdit(
          document,
          record.touched.map((t) => t.key),
        ),
        pick: fc.array(fc.boolean(), { minLength: 24, maxLength: 24 }),
      })
      .map(({ choices, edits, pick }): Scenario => {
        let cur = applyManualEdits(document, edits);
        record.touched.forEach((item, i) => {
          cur = interfere(cur, item, choices[i]);
        });
        return { tampered: cur, record, pick };
      });
  });

const keysOf = (conflicts: { key: string }[]) => conflicts.map((c) => c.key).sort();

describe("Property 4: conflicting items are never overwritten without confirmation", () => {
  it("auto fails with exactly the detected conflicts and changes nothing", () => {
    fc.assert(
      fc.property(arbScenario, ({ tampered, record }) => {
        const snapshot = stable(tampered);
        const conflicts = detectConflicts(tampered, record);
        const outcome = undoChangeSet(tampered, record, { mode: "auto" });
        expect(stable(tampered)).toBe(snapshot);
        if (conflicts.length > 0) {
          expect(outcome.ok).toBe(false);
          if (!outcome.ok) expect(keysOf(outcome.conflicts)).toEqual(keysOf(conflicts));
        } else {
          expect(outcome.ok).toBe(true);
        }
      }),
      { numRuns: 100 },
    );
  });

  it("nonConflicting leaves every conflicting item and untouched item exactly as it was", () => {
    fc.assert(
      fc.property(arbScenario, ({ tampered, record }) => {
        const conflicts = detectConflicts(tampered, record);
        const outcome = undoChangeSet(tampered, record, { mode: "nonConflicting" });
        expect(outcome.ok).toBe(true);
        if (!outcome.ok) return;
        expect(keysOf(outcome.skipped)).toEqual(keysOf(conflicts));
        expect(outcome.overwritten).toEqual([]);
        for (const c of conflicts) {
          expect(stateOf(outcome.document, c.key)).toBe(stateOf(tampered, c.key));
        }
        // Items outside the record are untouched by the undo.
        const touchedKeys = new Set(record.touched.map((t) => t.key));
        for (const b of tampered.blocks) {
          if (!touchedKeys.has(`block:${b.id}`)) {
            expect(stateOf(outcome.document, `block:${b.id}`)).toBe(stateOf(tampered, `block:${b.id}`));
          }
        }
        for (const r of tampered.relationships) {
          if (!touchedKeys.has(`rel:${r.id}`)) {
            expect(stateOf(outcome.document, `rel:${r.id}`)).toBe(stateOf(tampered, `rel:${r.id}`));
          }
        }
      }),
      { numRuns: 100 },
    );
  });

  it("overwrite changes a conflicting item only when it is listed and is modified or referenced", () => {
    fc.assert(
      fc.property(arbScenario, ({ tampered, record, pick }) => {
        const conflicts = detectConflicts(tampered, record);
        const itemKeys = conflicts.filter((_, i) => pick[i % pick.length]).map((c) => c.key);
        const outcome = undoChangeSet(tampered, record, { mode: "overwrite", itemKeys });
        expect(outcome.ok).toBe(true);
        if (!outcome.ok) return;

        for (const key of outcome.overwritten) expect(itemKeys).toContain(key);
        for (const c of conflicts) {
          const confirmable = c.kind === "modified" || c.kind === "referenced";
          const overwritten = outcome.overwritten.includes(c.key);
          if (!itemKeys.includes(c.key) || !confirmable) {
            expect(overwritten).toBe(false);
            expect(stateOf(outcome.document, c.key)).toBe(stateOf(tampered, c.key));
          }
        }
        // Skipped items are exactly the conflicts that were not overwritten.
        const skippedKeys = new Set(outcome.skipped.map((s) => s.key));
        for (const c of conflicts) {
          if (!outcome.overwritten.includes(c.key)) expect(skippedKeys.has(c.key)).toBe(true);
          if (skippedKeys.has(c.key)) {
            expect(stateOf(outcome.document, c.key)).toBe(stateOf(tampered, c.key));
          }
        }
      }),
      { numRuns: 100 },
    );
  });

  it("overwrite with no keys behaves like nonConflicting, and deleted/occupied keys are ignored", () => {
    fc.assert(
      fc.property(arbScenario, ({ tampered, record }) => {
        const conflicts = detectConflicts(tampered, record);
        const base = undoChangeSet(tampered, record, { mode: "nonConflicting" });
        const none = undoChangeSet(tampered, record, { mode: "overwrite", itemKeys: [] });
        const fixed = undoChangeSet(tampered, record, {
          mode: "overwrite",
          itemKeys: conflicts.filter((c) => c.kind === "deleted" || c.kind === "occupied").map((c) => c.key),
        });
        expect(base.ok && none.ok && fixed.ok).toBe(true);
        if (base.ok && none.ok && fixed.ok) {
          expect(documentsEqualIgnoringTimestamps(none.document, base.document)).toBe(true);
          expect(documentsEqualIgnoringTimestamps(fixed.document, base.document)).toBe(true);
          expect(fixed.overwritten).toEqual([]);
        }
      }),
      { numRuns: 100 },
    );
  });
});
