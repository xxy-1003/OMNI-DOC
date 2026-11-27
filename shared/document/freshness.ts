/**
 * Proposal freshness. Pure functions, shared by the browser and the server (no React, no I/O).
 *
 * A snapshot records only what a Proposal depends on. `checkFreshness` compares it with a document.
 * Anything not in the snapshot never makes a Proposal stale: edits elsewhere, node drags, changes of
 * `views.*.nodePositions`, the save timestamp and additions are all ignored. The snapshot holds no
 * timestamps and is deterministic: the same inputs give the same snapshot, item order included.
 */
import type { ChangeSet } from "../assistant/changeSet";
import type { z } from "zod";
import type { SourceRefSchema } from "./schema";
import type { ContentBlock, OmniDocument, Relationship } from "./types";

type Doc = OmniDocument;
type Block = ContentBlock;
type Rel = Relationship;
export type FreshnessSourceRef = z.infer<typeof SourceRefSchema>;

export type FreshnessBlockRole = "source" | "target" | "derived";

export type FreshnessItem =
  | { kind: "title"; hash: string }
  | { kind: "block"; blockId: string; role: FreshnessBlockRole; hash: string }
  | { kind: "item" | "span"; blockId: string; text: string; occurrence?: number }
  | { kind: "ref"; blockId: string; refIndex: number; text: string; aligned: string }
  | { kind: "relationship"; relationshipId: string; hash: string };

export type FreshnessSnapshot = { documentId: string; items: FreshnessItem[] };

export type StaleReasonKind =
  | "other-document"
  | "title-changed"
  | "source-changed"
  | "source-deleted"
  | "ref-unresolved"
  | "target-changed"
  | "target-deleted"
  | "derived-changed"
  | "relationship-changed";

export type StaleReason = { kind: StaleReasonKind; id?: string; message: string };

export type FreshnessResult = { state: "fresh" } | { state: "stale"; reasons: StaleReason[] };

// --- Hashing (same algorithm as src/core/document/hash.ts, kept local so shared has no src import) ---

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

function hash53(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}

function hashValue(value: unknown): string {
  const text = JSON.stringify(sortKeys(value)) ?? "null";
  return `${text.length}-${hash53(text)}`;
}

/** Hash of what a block says. Provenance (`origin`) is not part of it: `ref` items cover that. */
function blockHash(block: Block): string {
  return hashValue({ type: block.type, content: block.content, level: block.level, ordered: block.ordered });
}

function titleHash(title: string): string {
  return hashValue({ title });
}

function relationshipHash(rel: Rel): string {
  return hashValue({
    sourceBlockId: rel.sourceBlockId,
    targetBlockId: rel.targetBlockId,
    type: rel.type,
    label: rel.label,
  });
}

// --- Locating cited text ---

function stringLeaves(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) stringLeaves(v, out);
  else if (value && typeof value === "object") {
    for (const key of Object.keys(value).sort()) stringLeaves((value as Record<string, unknown>)[key], out);
  }
  return out;
}

function blockItems(block: Block): string[] {
  if (typeof block.content === "string") return block.content.split(/\r?\n/);
  return stringLeaves(block.content);
}

function itemOccurs(block: Block, text: string, occurrence: number): boolean {
  const wanted = text.trim();
  let seen = 0;
  for (const entry of blockItems(block)) {
    if (entry.trim() !== wanted) continue;
    if (seen === occurrence) return true;
    seen += 1;
  }
  return false;
}

function spanOccurs(block: Block, text: string, occurrence: number): boolean {
  if (text.length === 0) return true;
  const haystack = blockItems(block).join("\n");
  let from = 0;
  for (let seen = 0; ; seen += 1) {
    const at = haystack.indexOf(text, from);
    if (at < 0) return false;
    if (seen === occurrence) return true;
    from = at + text.length;
  }
}

// --- Capture ---

function itemKey(item: FreshnessItem): string {
  return JSON.stringify(sortKeys(item));
}

/**
 * Builds the snapshot of everything a Proposal depends on, from the document it was generated
 * against. `citedRefs` are the sources the Proposal cites (the added blocks' `origin.refs`, or the
 * server's resolved sources).
 *
 *   cited title ref / setTitle          title
 *   cited block ref                     block, role source
 *   cited item or span ref              item or span (must still occur)
 *   updateBlock on a derived block      block role derived, its ref items, and its sources
 *   other updateBlock, deleteBlock,
 *   moveBlock                           block, role target
 *   updateRelationship, deleteRelationship   relationship
 */
export function captureFreshness(
  doc: Doc,
  changeSet: ChangeSet,
  citedRefs: readonly FreshnessSourceRef[] = [],
): FreshnessSnapshot {
  const items = new Map<string, FreshnessItem>();
  const add = (item: FreshnessItem) => {
    const key = itemKey(item);
    if (!items.has(key)) items.set(key, item);
  };
  const blocks = new Map(doc.blocks.map((b) => [b.id, b]));
  const relationships = new Map(doc.relationships.map((r) => [r.id, r]));

  const addRef = (ref: FreshnessSourceRef) => {
    if (ref.kind === "title") add({ kind: "title", hash: titleHash(doc.title) });
    else if (ref.kind === "block") {
      add({ kind: "block", blockId: ref.blockId, role: "source", hash: blocksHash(blocks.get(ref.blockId)) });
    } else {
      const item: FreshnessItem = { kind: ref.kind, blockId: ref.blockId, text: ref.text };
      if (ref.occurrence !== undefined && ref.occurrence !== 0) item.occurrence = ref.occurrence;
      add(item);
    }
  };
  const addTarget = (id: string, role: FreshnessBlockRole) => {
    add({ kind: "block", blockId: id, role, hash: blocksHash(blocks.get(id)) });
  };

  for (const ref of citedRefs) addRef(ref);

  for (const op of changeSet.operations) {
    switch (op.op) {
      case "setTitle":
        add({ kind: "title", hash: titleHash(doc.title) });
        break;
      case "updateBlock": {
        const block = blocks.get(op.id);
        if (block?.origin) {
          addTarget(op.id, "derived");
          block.origin.refs.forEach((ref, refIndex) => {
            add({ kind: "ref", blockId: op.id, refIndex, text: ref.text, aligned: ref.aligned });
            addRef(ref);
            // Any change to the cited source block makes an update of the derived block stale, not only
            // the loss of the cited item.
            if (ref.kind === "item" || ref.kind === "span") {
              add({ kind: "block", blockId: ref.blockId, role: "source", hash: blocksHash(blocks.get(ref.blockId)) });
            }
          });
        } else addTarget(op.id, "target");
        break;
      }
      case "deleteBlock":
      case "moveBlock":
        addTarget(op.id, "target");
        break;
      case "updateRelationship":
      case "deleteRelationship": {
        const rel = relationships.get(op.id);
        add({ kind: "relationship", relationshipId: op.id, hash: rel ? relationshipHash(rel) : "" });
        break;
      }
      default:
        break; // addBlock and addRelationship depend on nothing that exists yet
    }
  }

  return {
    documentId: doc.id,
    items: [...items.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, item]) => item),
  };
}

function blocksHash(block: Block | undefined): string {
  return block ? blockHash(block) : "";
}

// --- Check ---

const ROLE_REASON: Record<FreshnessBlockRole, { changed: StaleReasonKind; deleted: StaleReasonKind; noun: string }> = {
  source: { changed: "source-changed", deleted: "source-deleted", noun: "source" },
  target: { changed: "target-changed", deleted: "target-deleted", noun: "target" },
  derived: { changed: "derived-changed", deleted: "derived-changed", noun: "derived" },
};

/** Compares a snapshot with a document. Pure: no side effects, the same answer for the same inputs. */
export function checkFreshness(snapshot: FreshnessSnapshot, doc: Doc): FreshnessResult {
  if (doc.id !== snapshot.documentId) {
    return {
      state: "stale",
      reasons: [{ kind: "other-document", id: doc.id, message: "This proposal was made for a different document." }],
    };
  }
  const blocks = new Map(doc.blocks.map((b) => [b.id, b]));
  const relationships = new Map(doc.relationships.map((r) => [r.id, r]));
  const reasons: StaleReason[] = [];

  for (const item of snapshot.items) {
    switch (item.kind) {
      case "title":
        if (titleHash(doc.title) !== item.hash) {
          reasons.push({ kind: "title-changed", message: "The document title changed after this proposal was made." });
        }
        break;
      case "block": {
        const rule = ROLE_REASON[item.role];
        const block = blocks.get(item.blockId);
        if (!block) {
          reasons.push({
            kind: rule.deleted,
            id: item.blockId,
            message: `The ${rule.noun} block "${item.blockId}" was deleted after this proposal was made.`,
          });
        } else if (blockHash(block) !== item.hash) {
          reasons.push({
            kind: rule.changed,
            id: item.blockId,
            message: `The ${rule.noun} block "${item.blockId}" changed after this proposal was made.`,
          });
        }
        break;
      }
      case "item":
      case "span": {
        const block = blocks.get(item.blockId);
        const occurrence = item.occurrence ?? 0;
        const found = block
          ? item.kind === "item"
            ? itemOccurs(block, item.text, occurrence)
            : spanOccurs(block, item.text, occurrence)
          : false;
        if (!found) {
          reasons.push({
            kind: "ref-unresolved",
            id: item.blockId,
            message: `The ${item.kind === "item" ? "list item" : "text"} this proposal cites is no longer in block "${item.blockId}".`,
          });
        }
        break;
      }
      case "ref": {
        const block = blocks.get(item.blockId);
        const ref = block?.origin?.refs[item.refIndex];
        if (!block || !ref) {
          reasons.push({
            kind: "derived-changed",
            id: item.blockId,
            message: `The link of derived block "${item.blockId}" to its source changed after this proposal was made.`,
          });
        } else if (ref.text !== item.text || ref.aligned !== item.aligned) {
          reasons.push({
            kind: "source-changed",
            id: item.blockId,
            message: `The source of derived block "${item.blockId}" changed after this proposal was made.`,
          });
        }
        break;
      }
      case "relationship": {
        const rel = relationships.get(item.relationshipId);
        if (!rel || relationshipHash(rel) !== item.hash) {
          reasons.push({
            kind: "relationship-changed",
            id: item.relationshipId,
            message: `The connection "${item.relationshipId}" ${rel ? "changed" : "was deleted"} after this proposal was made.`,
          });
        }
        break;
      }
    }
  }
  return reasons.length === 0 ? { state: "fresh" } : { state: "stale", reasons };
}
