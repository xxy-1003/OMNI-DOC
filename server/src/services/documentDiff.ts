/**
 * Turns the documents the legacy AI routes work with into Change_Sets, so that every AI
 * result reaches the user as a reviewable Proposal and is applied by the same code as chat.
 *
 * Pure functions. Nothing here reads or writes storage.
 */
import type { ChangeSet, Operation } from "../../../shared/assistant/changeSet";
import type { ContentBlock, OmniDocument, Relationship } from "../../../shared/document";

type Snapshot = Pick<ContentBlock, "type" | "content" | "level" | "ordered" | "origin">;
type RelSnapshot = Pick<Relationship, "sourceBlockId" | "targetBlockId" | "type" | "label">;

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function snapshot(block: ContentBlock): Snapshot {
  return {
    type: block.type,
    content: block.content,
    ...(block.level !== undefined ? { level: block.level } : {}),
    ...(block.ordered !== undefined ? { ordered: block.ordered } : {}),
    ...(block.origin !== undefined ? { origin: block.origin } : {}),
  };
}

function relSnapshot(rel: Relationship): RelSnapshot {
  return {
    sourceBlockId: rel.sourceBlockId,
    targetBlockId: rel.targetBlockId,
    type: rel.type,
    ...(rel.label !== undefined ? { label: rel.label } : {}),
  };
}

// A block the AI result adds. It never carries provenance: only the app writes that.
function newBlock(block: ContentBlock) {
  return {
    id: block.id,
    type: block.type,
    content: block.content,
    ...(block.level !== undefined ? { level: block.level } : {}),
    ...(block.ordered !== undefined ? { ordered: block.ordered } : {}),
  };
}

/**
 * The operations that turn `original` into `edited`.
 *
 * Order of operations: connection deletes, block deletes, block edits, moves of the blocks
 * that stay, added blocks (at their final position), then connection updates (retypes ordered
 * so none lands on a key still in use; retype cycles become delete + add) and additions.
 * Blocks and connections are matched by id. An id missing from `edited` is a delete, an id
 * only in `edited` is an add. Presentation hints (`level`, `ordered`) that `edited` leaves
 * out are treated as unchanged, because a Change_Set cannot express "remove".
 */
export function diffDocumentsToChangeSet(original: OmniDocument, edited: OmniDocument): ChangeSet {
  const ops: Operation[] = [];

  const originalBlocks = new Map(original.blocks.map((b) => [b.id, b]));
  const editedBlocks = new Map(edited.blocks.map((b) => [b.id, b]));
  const originalRels = new Map(original.relationships.map((r) => [r.id, r]));
  const editedRels = new Map(edited.relationships.map((r) => [r.id, r]));

  if (edited.title !== original.title) {
    ops.push({ op: "setTitle", title: edited.title, expectedTitle: original.title });
  }

  // Connections that disappear, or whose endpoints changed (re-added below).
  const rebuilt = new Set<string>();
  const removed = new Set<string>();
  for (const rel of original.relationships) {
    const next = editedRels.get(rel.id);
    const endpointsChanged =
      next && (next.sourceBlockId !== rel.sourceBlockId || next.targetBlockId !== rel.targetBlockId);
    if (!next || endpointsChanged) {
      removed.add(rel.id);
      if (endpointsChanged) rebuilt.add(rel.id);
    }
  }

  // Retypes must not run into a (source, target, type) key that another connection still holds.
  // Order them so each one lands on a free key. A cycle (types swapped between the same
  // endpoints) cannot be ordered, so its members are deleted and re-added instead.
  const keyOf = (r: RelSnapshot) => `${r.sourceBlockId}\u0000${r.targetBlockId}\u0000${r.type}`;
  const newKey = (r: Relationship) => keyOf({ ...r, type: (editedRels.get(r.id) as Relationship).type });
  const held = new Set<string>();
  for (const rel of original.relationships) if (!removed.has(rel.id)) held.add(keyOf(rel));
  let pending = original.relationships.filter((rel) => {
    const next = editedRels.get(rel.id);
    return !removed.has(rel.id) && next !== undefined && next.type !== rel.type;
  });
  const orderedRetypes: string[] = [];
  for (;;) {
    const rel = pending.find((r) => !held.has(newKey(r)));
    if (!rel) break;
    held.delete(keyOf(rel));
    held.add(newKey(rel));
    orderedRetypes.push(rel.id);
    pending = pending.filter((r) => r.id !== rel.id);
  }
  // Whatever is still pending is blocked by a cycle: delete and re-add it.
  for (const rel of pending) {
    removed.add(rel.id);
    rebuilt.add(rel.id);
  }

  // 1. All connection deletions (in original order).
  for (const rel of original.relationships) {
    if (removed.has(rel.id)) ops.push({ op: "deleteRelationship", id: rel.id, expected: relSnapshot(rel) });
  }

  for (const block of original.blocks) {
    if (!editedBlocks.has(block.id)) ops.push({ op: "deleteBlock", id: block.id, expected: snapshot(block) });
  }

  for (const block of original.blocks) {
    const next = editedBlocks.get(block.id);
    if (!next) continue;
    const changes: Partial<Omit<Snapshot, "origin">> = {};
    if (!same(next.type, block.type)) changes.type = next.type;
    if (!same(next.content, block.content)) changes.content = next.content;
    if (next.level !== undefined && next.level !== block.level) changes.level = next.level;
    if (next.ordered !== undefined && next.ordered !== block.ordered) changes.ordered = next.ordered;
    if (Object.keys(changes).length > 0) {
      ops.push({ op: "updateBlock", id: block.id, expected: snapshot(block), changes });
    }
  }

  // Blocks that stay: bring them into the edited order with as few moves as possible.
  const current = original.blocks.filter((b) => editedBlocks.has(b.id)).map((b) => b.id);
  const target = edited.blocks.filter((b) => originalBlocks.has(b.id)).map((b) => b.id);
  for (let i = 0; i < target.length; i++) {
    if (current[i] === target[i]) continue;
    ops.push({ op: "moveBlock", id: target[i], toIndex: i });
    current.splice(current.indexOf(target[i]), 1);
    current.splice(i, 0, target[i]);
  }

  // New blocks go to their final index. Everything before it is already in place.
  edited.blocks.forEach((block, index) => {
    if (!originalBlocks.has(block.id)) ops.push({ op: "addBlock", block: newBlock(block), index });
  });

  // 2. Connection updates: retypes in a safe order first, then label-only edits.
  const retypeRank = new Map(orderedRetypes.map((id, i) => [id, i]));
  const updates: Operation[] = [];
  const kept = edited.relationships.filter((r) => originalRels.has(r.id) && !rebuilt.has(r.id));
  kept.sort((a, b) => (retypeRank.get(a.id) ?? Infinity) - (retypeRank.get(b.id) ?? Infinity));
  for (const rel of kept) {
    const before = originalRels.get(rel.id) as Relationship;
    const changes: { type?: Relationship["type"]; label?: string } = {};
    if (rel.type !== before.type) changes.type = rel.type;
    if (rel.label !== undefined && rel.label !== before.label) changes.label = rel.label;
    if (Object.keys(changes).length > 0) {
      updates.push({ op: "updateRelationship", id: rel.id, expected: relSnapshot(before), changes });
    }
  }
  ops.push(...updates);

  // 3. Connection additions, including rebuilt ones.
  for (const rel of edited.relationships) {
    if (!originalRels.has(rel.id) || rebuilt.has(rel.id)) {
      ops.push({ op: "addRelationship", relationship: { id: rel.id, ...relSnapshot(rel) } });
    }
  }

  return { operations: ops };
}

/** The operations that fill an empty document with the blocks and connections of `generated`. */
export function newDocumentChangeSet(generated: OmniDocument): ChangeSet {
  const ops: Operation[] = generated.blocks.map((block, index) => ({
    op: "addBlock" as const,
    block: newBlock(block),
    index,
  }));
  for (const rel of generated.relationships) {
    ops.push({ op: "addRelationship", relationship: { id: rel.id, ...relSnapshot(rel) } });
  }
  return { operations: ops };
}
