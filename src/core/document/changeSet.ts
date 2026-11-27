import { ChangeSetSchema } from "@shared/assistant/changeSet";
import type { ChangeSet, Operation } from "@shared/assistant/changeSet";
import type {
  ContentBlock,
  NodePosition,
  OmniDocument,
  Relationship,
} from "./types";
import { describeOriginIssue, findOriginIssues } from "./provenance";
import {
  addRelationship,
  deleteBlock,
  deleteRelationship,
  insertBlockAt,
  moveBlock,
  setViewNodePositions,
  updateBlock,
  updateDocumentTitle,
  updateRelationship,
} from "./operations";

// --- Types ---

export type BlockSnapshot = {
  type: ContentBlock["type"];
  content: ContentBlock["content"];
  level?: ContentBlock["level"];
  ordered?: ContentBlock["ordered"];
  origin?: ContentBlock["origin"];
};

export type RelationshipSnapshot = {
  sourceBlockId: string;
  targetBlockId: string;
  type: Relationship["type"];
  label?: string;
};

export type StaleItem = {
  key: string; // "block:<id>" | "rel:<id>" | "title"
  kind: "block" | "relationship" | "title";
  id?: string;
};

export type ChangeSetError =
  | { kind: "missing-id"; ids: string[] }
  | { kind: "stale"; items: StaleItem[] }
  | {
      kind: "invalid-relationship";
      relationshipIds: string[];
      reason: "missing-endpoint" | "self" | "duplicate" | "cross-owner";
    }
  | { kind: "invalid-operation"; message: string };

export interface ChangeSummary {
  blocksAdded: number;
  blocksUpdated: number;
  blocksDeleted: number;
  relationshipsAdded: number;
  relationshipsRemoved: number;
  deletedBlocks: { id: string; label: string }[];
}

export type InverseOp =
  | { op: "removeRelationship"; id: string }
  | { op: "removeBlock"; id: string }
  | { op: "revertBlock"; id: string; before: BlockSnapshot }
  | { op: "revertRelationship"; id: string; before: RelationshipSnapshot }
  | { op: "restoreBlock"; block: ContentBlock; index: number }
  | { op: "restoreRelationship"; relationship: Relationship }
  | { op: "moveBlock"; id: string; toIndex: number }
  | {
      op: "restorePositions";
      view: "mindMap" | "flowchart";
      positions: Record<string, NodePosition>;
    }
  | { op: "setTitle"; before: string };

export interface TouchedItem {
  key: string; // "block:<id>" | "rel:<id>" | "title"
  kind: "added" | "updated" | "deleted";
  before: unknown | null; // full prior content, null for added
  after: unknown | null; // post-change content, null for deleted
  indexBefore?: number; // block index in the Document before the change
  indexAfter?: number; // block index in the Document after the change
}

export interface UndoRecord {
  id: string;
  documentId: string;
  createdAt: string;
  status: "applied" | "undone";
  summary: ChangeSummary;
  touched: TouchedItem[];
  inverse: InverseOp[]; // ordered, ready to execute
}

export type ApplyChangeSetResult =
  | { ok: true; document: OmniDocument; record: UndoRecord }
  | { ok: false; error: ChangeSetError };

// --- Helpers ---

function canonical(value: unknown): string {
  return JSON.stringify(sortKeys(value)) ?? "null";
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = sortKeys(v);
    }
    return out;
  }
  return value;
}

function blockSnapshot(block: ContentBlock): BlockSnapshot {
  return {
    type: block.type,
    content: block.content,
    ...(block.level !== undefined ? { level: block.level } : {}),
    ...(block.ordered !== undefined ? { ordered: block.ordered } : {}),
    ...(block.origin !== undefined ? { origin: block.origin } : {}),
  };
}

function relationshipSnapshot(rel: Relationship): RelationshipSnapshot {
  return {
    sourceBlockId: rel.sourceBlockId,
    targetBlockId: rel.targetBlockId,
    type: rel.type,
    ...(rel.label !== undefined ? { label: rel.label } : {}),
  };
}

const LABEL_MAX = 60;

function blockLabel(block: { type: string; content: unknown }, id: string): string {
  let text = "";
  const c = block.content;
  if (typeof c === "string") text = c;
  else if (Array.isArray(c)) text = c.find((x) => typeof x === "string" && x.trim()) ?? "";
  else if (c && typeof c === "object") {
    const record = c as Record<string, unknown>;
    if (Array.isArray(record.columns)) {
      text = record.columns.filter((x) => typeof x === "string").join(", ");
    } else if (typeof record.text === "string") text = record.text;
    else if (typeof record.title === "string") text = record.title;
  }
  text = text.replace(/\s+/g, " ").trim();
  if (!text) return `${block.type} ${id}`;
  return text.length > LABEL_MAX ? `${text.slice(0, LABEL_MAX - 1)}…` : text;
}

// --- Summary ---

export function summarizeChangeSet(
  changeSet: ChangeSet,
  before: OmniDocument,
): ChangeSummary {
  let blocksAdded = 0;
  let blocksUpdated = 0;
  let blocksDeleted = 0;
  let relationshipsAdded = 0;
  const removedRelationships = new Set<string>();
  const deletedBlocks: { id: string; label: string }[] = [];
  const deletedIds = new Set<string>();
  const blocksById = new Map(before.blocks.map((b) => [b.id, b]));

  for (const op of changeSet.operations) {
    switch (op.op) {
      case "addBlock":
        blocksAdded++;
        break;
      case "updateBlock":
        blocksUpdated++;
        break;
      case "deleteBlock": {
        blocksDeleted++;
        deletedIds.add(op.id);
        const existing = blocksById.get(op.id);
        deletedBlocks.push({
          id: op.id,
          label: blockLabel(existing ?? op.expected, op.id),
        });
        break;
      }
      case "addRelationship":
        relationshipsAdded++;
        break;
      case "deleteRelationship":
        removedRelationships.add(op.id);
        break;
      default:
        break;
    }
  }

  // Relationships cascaded away by deleted Blocks count as removed.
  for (const rel of before.relationships) {
    if (deletedIds.has(rel.sourceBlockId) || deletedIds.has(rel.targetBlockId)) {
      removedRelationships.add(rel.id);
    }
  }

  return {
    blocksAdded,
    blocksUpdated,
    blocksDeleted,
    relationshipsAdded,
    relationshipsRemoved: removedRelationships.size,
    deletedBlocks,
  };
}

// --- Apply ---

type Failure = { ok: false; error: ChangeSetError };
const fail = (error: ChangeSetError): Failure => ({ ok: false, error });

function relationshipErrorReason(
  error: "BLOCK_NOT_FOUND" | "SELF_CONNECTION" | "DUPLICATE",
): "missing-endpoint" | "self" | "duplicate" {
  if (error === "SELF_CONNECTION") return "self";
  if (error === "DUPLICATE") return "duplicate";
  return "missing-endpoint";
}

// Pass 1: ids. Simulates which Block and Relationship ids exist after each operation
// (including cascades) and returns missing ids or an id collision.
function checkIds(
  doc: OmniDocument,
  operations: Operation[],
): Failure | null {
  const blockIds = new Set(doc.blocks.map((b) => b.id));
  const rels = new Map(
    doc.relationships.map((r) => [r.id, [r.sourceBlockId, r.targetBlockId] as const]),
  );
  const missing: string[] = [];
  const need = (set: { has(id: string): boolean }, id: string) => {
    if (!set.has(id) && !missing.includes(id)) missing.push(id);
  };

  for (const op of operations) {
    switch (op.op) {
      case "addBlock":
        if (blockIds.has(op.block.id)) {
          return fail({
            kind: "invalid-operation",
            message: `Block id "${op.block.id}" already exists.`,
          });
        }
        blockIds.add(op.block.id);
        break;
      case "updateBlock":
      case "moveBlock":
        need(blockIds, op.id);
        break;
      case "deleteBlock":
        need(blockIds, op.id);
        blockIds.delete(op.id);
        for (const [rid, [s, t]] of [...rels]) {
          if (s === op.id || t === op.id) rels.delete(rid);
        }
        break;
      case "addRelationship":
        if (rels.has(op.relationship.id)) {
          return fail({
            kind: "invalid-operation",
            message: `Relationship id "${op.relationship.id}" already exists.`,
          });
        }
        rels.set(op.relationship.id, [
          op.relationship.sourceBlockId,
          op.relationship.targetBlockId,
        ]);
        break;
      case "updateRelationship":
        need(rels, op.id);
        break;
      case "deleteRelationship":
        need(rels, op.id);
        rels.delete(op.id);
        break;
      case "setTitle":
        break;
    }
  }

  return missing.length > 0 ? fail({ kind: "missing-id", ids: missing }) : null;
}

// Pass 2: expected prior content, compared against the input Document. Items created
// or changed earlier in the same Change_Set are skipped: their state is set by the Change_Set.
function checkStale(doc: OmniDocument, operations: Operation[]): Failure | null {
  const blocks = new Map(doc.blocks.map((b) => [b.id, b]));
  const rels = new Map(doc.relationships.map((r) => [r.id, r]));
  const touched = new Set<string>();
  const stale: StaleItem[] = [];

  for (const op of operations) {
    switch (op.op) {
      case "addBlock":
        touched.add(`block:${op.block.id}`);
        break;
      case "addRelationship":
        touched.add(`rel:${op.relationship.id}`);
        break;
      case "updateBlock":
      case "deleteBlock": {
        const key = `block:${op.id}`;
        const current = blocks.get(op.id);
        if (
          !touched.has(key) &&
          current &&
          canonical(blockSnapshot(current)) !== canonical(op.expected)
        ) {
          stale.push({ key, kind: "block", id: op.id });
        }
        touched.add(key);
        break;
      }
      case "updateRelationship":
      case "deleteRelationship": {
        const key = `rel:${op.id}`;
        const current = rels.get(op.id);
        if (
          !touched.has(key) &&
          current &&
          canonical(relationshipSnapshot(current)) !== canonical(op.expected)
        ) {
          stale.push({ key, kind: "relationship", id: op.id });
        }
        touched.add(key);
        break;
      }
      case "setTitle":
        if (!touched.has("title") && doc.title !== op.expectedTitle) {
          stale.push({ key: "title", kind: "title" });
        }
        touched.add("title");
        break;
      case "moveBlock":
        break;
    }
  }

  return stale.length > 0 ? fail({ kind: "stale", items: stale }) : null;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function applyChangeSet(
  doc: OmniDocument,
  changeSet: ChangeSet,
): ApplyChangeSetResult {
  const parsed = ChangeSetSchema.safeParse(changeSet);
  if (!parsed.success) {
    return fail({ kind: "invalid-operation", message: parsed.error.message });
  }
  const operations = parsed.data.operations;

  const idFailure = checkIds(doc, operations);
  if (idFailure) return idFailure;
  const staleFailure = checkStale(doc, operations);
  if (staleFailure) return staleFailure;

  // Work on a local copy: the input Document is never mutated.
  let cur = doc;
  const deferred: Operation[] = [];
  const deferredRelIds = new Set<string>();
  const explicitlyDeleted = new Set<string>();
  const addedRelationshipIds: string[] = [];

  const run = (op: Operation): Failure | null => {
    try {
      switch (op.op) {
        case "addBlock":
          cur = insertBlockAt(cur, op.index ?? cur.blocks.length, {
            id: op.block.id,
            type: op.block.type,
            content: op.block.content,
            level: op.block.level,
            ordered: op.block.ordered,
            origin: op.block.origin,
          }).document;
          break;
        case "updateBlock":
          cur = updateBlock(cur, op.id, op.changes);
          break;
        case "deleteBlock":
          cur = deleteBlock(cur, op.id);
          break;
        case "moveBlock":
          cur = moveBlock(cur, op.id, op.toIndex);
          break;
        case "addRelationship": {
          const r = op.relationship;
          const result = addRelationship(
            cur,
            r.sourceBlockId,
            r.targetBlockId,
            r.type,
            r.label,
            r.id,
          );
          if (!result.ok) {
            return fail({
              kind: "invalid-relationship",
              relationshipIds: [r.id],
              reason: relationshipErrorReason(result.error),
            });
          }
          cur = result.document;
          break;
        }
        case "updateRelationship":
          cur = updateRelationship(cur, op.id, op.changes);
          break;
        case "deleteRelationship":
          explicitlyDeleted.add(op.id);
          cur = deleteRelationship(cur, op.id);
          break;
        case "setTitle":
          cur = updateDocumentTitle(cur, op.title);
          break;
      }
    } catch (error) {
      return fail({ kind: "invalid-operation", message: describeError(error) });
    }
    return null;
  };

  const hasBlock = (id: string) => cur.blocks.some((b) => b.id === id);

  for (const op of operations) {
    if (op.op === "addRelationship") {
      addedRelationshipIds.push(op.relationship.id);
      // An endpoint may be added later in the same Change_Set; check the final Document.
      if (
        op.relationship.sourceBlockId !== op.relationship.targetBlockId &&
        (!hasBlock(op.relationship.sourceBlockId) ||
          !hasBlock(op.relationship.targetBlockId))
      ) {
        deferred.push(op);
        deferredRelIds.add(op.relationship.id);
        continue;
      }
    } else if (
      (op.op === "updateRelationship" || op.op === "deleteRelationship") &&
      deferredRelIds.has(op.id)
    ) {
      deferred.push(op);
      continue;
    }
    const failure = run(op);
    if (failure) return failure;
  }
  for (const op of deferred) {
    const failure = run(op);
    if (failure) return failure;
  }

  // Added relationships must still exist (with both endpoints) in the final Document.
  const finalRelIds = new Set(cur.relationships.map((r) => r.id));
  const lost = addedRelationshipIds.filter(
    (id) => !finalRelIds.has(id) && !explicitlyDeleted.has(id),
  );
  if (lost.length > 0) {
    return fail({
      kind: "invalid-relationship",
      relationshipIds: lost,
      reason: "missing-endpoint",
    });
  }

  // Provenance of the blocks this Change_Set added or edited must point at original text only.
  const touchedIds = new Set(
    operations.flatMap((op) => (op.op === "addBlock" ? [op.block.id] : op.op === "updateBlock" ? [op.id] : [])),
  );
  const originIssue = findOriginIssues(cur).find((issue) => touchedIds.has(issue.blockId));
  if (originIssue) return fail({ kind: "invalid-operation", message: describeOriginIssue(originIssue) });

  return { ok: true, document: cur, record: buildRecord(doc, cur, changeSet) };
}

// --- Undo record ---

function buildRecord(
  before: OmniDocument,
  after: OmniDocument,
  changeSet: ChangeSet,
): UndoRecord {
  const touched: TouchedItem[] = [];
  const inverse: InverseOp[] = [];

  const beforeBlocks = new Map(before.blocks.map((b, i) => [b.id, { block: b, index: i }]));
  const afterBlocks = new Map(after.blocks.map((b, i) => [b.id, { block: b, index: i }]));
  const beforeRels = new Map(before.relationships.map((r) => [r.id, r]));
  const afterRels = new Map(after.relationships.map((r) => [r.id, r]));

  const addedBlocks: string[] = [];
  const updatedBlocks: { id: string; before: BlockSnapshot }[] = [];
  const deletedBlocks: { block: ContentBlock; index: number }[] = [];

  for (const [id, b] of beforeBlocks) {
    const a = afterBlocks.get(id);
    if (!a) {
      deletedBlocks.push({ block: b.block, index: b.index });
      touched.push({
        key: `block:${id}`,
        kind: "deleted",
        before: blockSnapshot(b.block),
        after: null,
        indexBefore: b.index,
      });
    } else if (canonical(blockSnapshot(b.block)) !== canonical(blockSnapshot(a.block))) {
      const snapshot = blockSnapshot(b.block);
      updatedBlocks.push({ id, before: snapshot });
      touched.push({
        key: `block:${id}`,
        kind: "updated",
        before: snapshot,
        after: blockSnapshot(a.block),
        indexBefore: b.index,
        indexAfter: a.index,
      });
    }
  }
  for (const [id, a] of afterBlocks) {
    if (beforeBlocks.has(id)) continue;
    addedBlocks.push(id);
    touched.push({
      key: `block:${id}`,
      kind: "added",
      before: null,
      after: blockSnapshot(a.block),
      indexAfter: a.index,
    });
  }

  const addedRels: string[] = [];
  const updatedRels: { id: string; before: RelationshipSnapshot }[] = [];
  const deletedRels: Relationship[] = [];

  for (const [id, r] of beforeRels) {
    const a = afterRels.get(id);
    if (!a) {
      deletedRels.push(r);
      touched.push({
        key: `rel:${id}`,
        kind: "deleted",
        before: relationshipSnapshot(r),
        after: null,
      });
    } else if (canonical(relationshipSnapshot(r)) !== canonical(relationshipSnapshot(a))) {
      const snapshot = relationshipSnapshot(r);
      updatedRels.push({ id, before: snapshot });
      touched.push({
        key: `rel:${id}`,
        kind: "updated",
        before: snapshot,
        after: relationshipSnapshot(a),
      });
    }
  }
  for (const [id, a] of afterRels) {
    if (beforeRels.has(id)) continue;
    addedRels.push(id);
    touched.push({
      key: `rel:${id}`,
      kind: "added",
      before: null,
      after: relationshipSnapshot(a),
    });
  }

  if (before.title !== after.title) {
    touched.push({ key: "title", kind: "updated", before: before.title, after: after.title });
  }

  // Inverse operations, in the documented execution order.
  for (const id of addedRels) inverse.push({ op: "removeRelationship", id });
  for (const id of addedBlocks) inverse.push({ op: "removeBlock", id });
  for (const u of updatedBlocks) inverse.push({ op: "revertBlock", id: u.id, before: u.before });
  for (const u of updatedRels) {
    inverse.push({ op: "revertRelationship", id: u.id, before: u.before });
  }
  for (const d of [...deletedBlocks].sort((x, y) => x.index - y.index)) {
    inverse.push({ op: "restoreBlock", block: d.block, index: d.index });
  }
  for (const r of deletedRels) inverse.push({ op: "restoreRelationship", relationship: r });

  // Moves: only when the relative order of surviving Blocks changed. Restoring every
  // original Block to its original index, ascending, reproduces the original order.
  const survivorsBefore = before.blocks.filter((b) => afterBlocks.has(b.id)).map((b) => b.id);
  const survivorsAfter = after.blocks.filter((b) => beforeBlocks.has(b.id)).map((b) => b.id);
  if (survivorsBefore.some((id, i) => id !== survivorsAfter[i])) {
    before.blocks.forEach((b, index) => {
      inverse.push({ op: "moveBlock", id: b.id, toIndex: index });
    });
  }

  for (const view of ["mindMap", "flowchart"] as const) {
    const prior = before.views[view]?.nodePositions;
    if (!prior) continue;
    const positions: Record<string, NodePosition> = {};
    for (const d of deletedBlocks) {
      const p = prior[d.block.id];
      if (p) positions[d.block.id] = p;
    }
    if (Object.keys(positions).length > 0) {
      inverse.push({ op: "restorePositions", view, positions });
    }
  }

  if (before.title !== after.title) inverse.push({ op: "setTitle", before: before.title });

  return {
    id: crypto.randomUUID(),
    documentId: before.id,
    createdAt: new Date().toISOString(),
    status: "applied",
    summary: summarizeChangeSet(changeSet, before),
    touched,
    inverse,
  };
}

// --- Undo and conflict detection ---

export type UndoResolution =
  | { mode: "auto" } // fail with conflicts if any
  | { mode: "nonConflicting" } // "Undo non-conflicting changes only"
  | { mode: "overwrite"; itemKeys: string[] }; // explicit per-item confirmation

export type Conflict = {
  key: string;
  kind: "modified" | "deleted" | "occupied" | "referenced";
  label: string;
};

export type UndoOutcome =
  | { ok: true; document: OmniDocument; skipped: Conflict[]; overwritten: string[] }
  | { ok: false; reason: "conflicts"; conflicts: Conflict[] };

function touchedLabel(item: TouchedItem): string {
  const snapshot = (item.after ?? item.before) as unknown;
  if (item.key === "title") return "Document title";
  const id = item.key.slice(item.key.indexOf(":") + 1);
  if (item.key.startsWith("block:")) {
    const s = (snapshot ?? { type: "block", content: "" }) as {
      type: string;
      content: unknown;
    };
    return blockLabel(s, id);
  }
  const r = snapshot as RelationshipSnapshot | null;
  if (r?.label) return r.label;
  return r ? `${r.type}: ${r.sourceBlockId} → ${r.targetBlockId}` : `Relationship ${id}`;
}

function computeConflicts(
  doc: OmniDocument,
  record: UndoRecord,
  confirmed: ReadonlySet<string>,
): Conflict[] {
  const blocks = new Map(doc.blocks.map((b) => [b.id, b]));
  const rels = new Map(doc.relationships.map((r) => [r.id, r]));
  const conflicts = new Map<string, Conflict>();
  const add = (item: TouchedItem, kind: Conflict["kind"]) => {
    conflicts.set(item.key, { key: item.key, kind, label: touchedLabel(item) });
  };

  const recordAddedRels = new Set(
    record.touched.filter((t) => t.kind === "added" && t.key.startsWith("rel:")).map((t) => t.key),
  );
  const deletedBlockIds = new Set(
    record.touched
      .filter((t) => t.kind === "deleted" && t.key.startsWith("block:"))
      .map((t) => t.key.slice("block:".length)),
  );
  // Deleted blocks whose id is taken again cannot be restored.
  const occupiedBlockIds = new Set([...deletedBlockIds].filter((id) => blocks.has(id)));
  const endpointOk = (id: string) =>
    deletedBlockIds.has(id) ? !occupiedBlockIds.has(id) : blocks.has(id);

  const modified = (item: TouchedItem, current: unknown) => {
    if (canonical(current) !== canonical(item.after) && !confirmed.has(item.key)) {
      add(item, "modified");
    }
  };

  for (const item of record.touched) {
    const isBlock = item.key.startsWith("block:");
    const isRel = item.key.startsWith("rel:");
    const id = item.key.slice(item.key.indexOf(":") + 1);

    if (item.key === "title") {
      if (doc.title !== item.after) modified(item, doc.title);
      continue;
    }

    if (item.kind === "added" || item.kind === "updated") {
      if (isBlock) {
        const current = blocks.get(id);
        if (!current) add(item, "deleted");
        else {
          modified(item, blockSnapshot(current));
          if (
            item.kind === "added" &&
            !conflicts.has(item.key) &&
            !confirmed.has(item.key) &&
            doc.relationships.some(
              (r) =>
                (r.sourceBlockId === id || r.targetBlockId === id) &&
                !recordAddedRels.has(`rel:${r.id}`),
            )
          ) {
            add(item, "referenced");
          }
        }
      } else if (isRel) {
        const current = rels.get(id);
        if (!current) add(item, "deleted");
        else modified(item, relationshipSnapshot(current));
      }
      continue;
    }

    // deleted
    if (isBlock) {
      if (blocks.has(id)) add(item, "occupied");
    } else if (isRel) {
      const before = item.before as RelationshipSnapshot;
      if (!endpointOk(before.sourceBlockId) || !endpointOk(before.targetBlockId)) {
        add(item, "deleted");
      } else if (rels.has(id)) {
        add(item, "occupied");
      } else if (
        doc.relationships.some(
          (r) =>
            r.sourceBlockId === before.sourceBlockId &&
            r.targetBlockId === before.targetBlockId &&
            r.type === before.type,
        )
      ) {
        add(item, "occupied");
      }
    }
  }

  // Dependency closure: removing an added block cascades onto every attached
  // relationship, so a block with a conflicting relationship attached is kept.
  let changed = true;
  while (changed) {
    changed = false;
    for (const item of record.touched) {
      if (item.kind !== "added" || !item.key.startsWith("block:")) continue;
      if (conflicts.has(item.key)) continue;
      const id = item.key.slice("block:".length);
      if (!blocks.has(id)) continue;
      const attached = doc.relationships.some(
        (r) =>
          (r.sourceBlockId === id || r.targetBlockId === id) &&
          conflicts.has(`rel:${r.id}`),
      );
      if (attached) {
        add(item, "referenced");
        changed = true;
      }
    }
  }

  return [...conflicts.values()];
}

export function detectConflicts(doc: OmniDocument, record: UndoRecord): Conflict[] {
  return computeConflicts(doc, record, new Set());
}

export function undoChangeSet(
  doc: OmniDocument,
  record: UndoRecord,
  resolution: UndoResolution,
): UndoOutcome {
  const all = detectConflicts(doc, record);
  if (resolution.mode === "auto" && all.length > 0) {
    return { ok: false, reason: "conflicts", conflicts: all };
  }

  // Only modified/referenced items can be overwritten, and only when listed explicitly.
  const confirmed = new Set<string>();
  if (resolution.mode === "overwrite") {
    for (const key of resolution.itemKeys) {
      const c = all.find((x) => x.key === key);
      if (c && (c.kind === "modified" || c.kind === "referenced")) confirmed.add(key);
    }
  }
  // A conflict stays skipped unless its own key was confirmed, even when confirming
  // another item resolved the dependency that made it a conflict.
  const skipped =
    confirmed.size > 0
      ? [
          ...all.filter((c) => !confirmed.has(c.key)),
          ...computeConflicts(doc, record, confirmed).filter(
            (c) => !all.some((a) => a.key === c.key && !confirmed.has(a.key)),
          ),
        ]
      : all;
  const skippedKeys = new Set(skipped.map((c) => c.key));
  const overwritten = [...confirmed].filter((k) => !skippedKeys.has(k));
  const skip = (key: string) => skippedKeys.has(key);

  // Everything below works on a local copy, so the undo is atomic.
  let cur = doc;
  const restoredBlocks = new Set<string>();

  for (const inv of record.inverse) {
    switch (inv.op) {
      case "removeRelationship":
        if (!skip(`rel:${inv.id}`) && cur.relationships.some((r) => r.id === inv.id)) {
          cur = deleteRelationship(cur, inv.id);
        }
        break;
      case "removeBlock":
        if (!skip(`block:${inv.id}`) && cur.blocks.some((b) => b.id === inv.id)) {
          cur = deleteBlock(cur, inv.id);
        }
        break;
      case "revertBlock":
        if (!skip(`block:${inv.id}`) && cur.blocks.some((b) => b.id === inv.id)) {
          cur = updateBlock(cur, inv.id, {
            type: inv.before.type,
            content: inv.before.content,
            level: inv.before.level,
            ordered: inv.before.ordered,
            origin: inv.before.origin,
          });
        }
        break;
      case "revertRelationship":
        if (!skip(`rel:${inv.id}`) && cur.relationships.some((r) => r.id === inv.id)) {
          cur = updateRelationship(cur, inv.id, {
            type: inv.before.type,
            label: inv.before.label,
          });
        }
        break;
      case "restoreBlock":
        if (!skip(`block:${inv.block.id}`) && !cur.blocks.some((b) => b.id === inv.block.id)) {
          cur = insertBlockAt(cur, inv.index, {
            id: inv.block.id,
            type: inv.block.type,
            content: inv.block.content,
            level: inv.block.level,
            ordered: inv.block.ordered,
            origin: inv.block.origin,
          }).document;
          restoredBlocks.add(inv.block.id);
        }
        break;
      case "restoreRelationship": {
        const r = inv.relationship;
        if (skip(`rel:${r.id}`) || cur.relationships.some((x) => x.id === r.id)) break;
        const result = addRelationship(
          cur,
          r.sourceBlockId,
          r.targetBlockId,
          r.type,
          r.label,
          r.id,
        );
        if (result.ok) cur = result.document;
        break;
      }
      case "moveBlock":
        // Order, not content: never a conflict. Missing blocks are ignored and
        // moveBlock clamps the index.
        if (cur.blocks.some((b) => b.id === inv.id)) {
          cur = moveBlock(cur, inv.id, inv.toIndex);
        }
        break;
      case "restorePositions": {
        const existing = cur.views[inv.view]?.nodePositions ?? {};
        const merged: Record<string, NodePosition> = { ...existing };
        let any = false;
        for (const [id, p] of Object.entries(inv.positions)) {
          if (restoredBlocks.has(id) && !merged[id]) {
            merged[id] = p;
            any = true;
          }
        }
        if (any) cur = setViewNodePositions(cur, inv.view, merged);
        break;
      }
      case "setTitle":
        if (!skip("title")) cur = updateDocumentTitle(cur, inv.before);
        break;
    }
  }

  return { ok: true, document: cur, skipped, overwritten };
}
