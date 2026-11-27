/**
 * Rule-based Mind Map extractor (design §7, §3.5, §6.5; NR6.2, NR3.7, NR3.5).
 *
 * Pure: no store, no network, no clock, no randomness. Returns a Change_Set that only adds
 * `concept` blocks (method "rule", provenance in `origin.refs`) and `parent-child` relationships
 * between concept blocks. It never links a derived block to its source by a Relationship, and it
 * never updates or deletes anything.
 *
 * Shape:
 *  - Root: the document title.
 *  - Heading: a branch under the nearest earlier heading of a lower level (else under the root).
 *  - List item: a leaf under the nearest heading. Label is the part before ": ", " - ", " – " or
 *    " — " when it has at most 6 words, otherwise a leading phrase of up to 6 words.
 *  - Bold term (at most 5 words) in a paragraph: a leaf under the nearest heading.
 *  - A heading with nothing under it is dropped, unless the document has no leaves at all.
 *  - Caps from `EXTRACTION_LIMITS.size` (depth, children per node, new nodes). Cut nodes are counted.
 *
 * Re-running with derived blocks already present (same refs and generatedHash) adds only what is
 * missing, attached to the existing blocks where needed.
 */
import type { ChangeSet, Operation } from "@shared/assistant/changeSet";
import { deriveLabel, hashText, splitTermDescription, splitWords } from "@shared/assistant/extractHelpers";
import { EXTRACTION_LIMITS, checkLabel } from "@shared/assistant/limits";
import { astToPlain, parseInline } from "@shared/format/inline";
import type { ContentBlock, OmniDocument } from "@shared/document/types";
import type { ExtractionResult } from "./types";

type Origin = NonNullable<ContentBlock["origin"]>;
type Ref = Origin["refs"][number];

const LEAF_TERM_MAX_WORDS = 6;
const BOLD_MAX_WORDS = 5;

interface PNode {
  kind: "root" | "heading" | "leaf";
  label: string;
  cut: boolean;
  refs: Ref[];
  /** Identity for matching existing blocks: refs plus the derived content hash. */
  key: string;
  parent: PNode | null;
  children: PNode[];
  depth: number;
  existingId?: string;
  id?: string;
  keep?: boolean;
}

function refKey(ref: Ref): string {
  const id = ref.kind === "title" ? "" : ref.blockId;
  const occ = ref.kind === "item" || ref.kind === "span" ? (ref.occurrence ?? 0) : 0;
  return JSON.stringify([ref.kind, id, ref.text, ref.aligned, occ]);
}

function nodeKey(refs: readonly Ref[], generatedHash: string): string {
  return `${refs.map(refKey).join("|")}#${generatedHash}`;
}

/** Can this label be a Mind Map node label? (Shared with the explicit update, sync.ts.) */
export function isUsableMindMapLabel(label: string): boolean {
  if (label.trim() === "" || !/[\p{L}\p{N}]/u.test(label)) return false;
  return checkLabel(label).status !== "reject";
}

/** What the extractor derives a leaf label from, for one list item (shared with sync.ts). */
export function listItemLabelInput(item: string): { text: string; maxWords?: number } {
  const split = splitTermDescription(item);
  if (split && splitWords(split.term).length <= LEAF_TERM_MAX_WORDS) return { text: split.term };
  return { text: item, maxWords: LEAF_TERM_MAX_WORDS };
}

function makeNode(kind: PNode["kind"], text: string, refs: Ref[], parent: PNode | null, opts?: { maxWords?: number; label?: string }): PNode | null {
  const derived = opts?.label !== undefined ? { label: opts.label, cut: false } : deriveLabel(text, { maxWords: opts?.maxWords });
  if (!isUsableMindMapLabel(derived.label)) return null;
  const node: PNode = {
    kind,
    label: derived.label,
    cut: derived.cut,
    refs,
    key: nodeKey(refs, hashText(derived.label)),
    parent,
    children: [],
    depth: parent ? parent.depth + 1 : 0,
  };
  parent?.children.push(node);
  return node;
}

/** Items of a list block: array entries, or the lines of a legacy string. Blank items are skipped. */
function listItems(block: ContentBlock): string[] {
  const c = block.content;
  const raw = Array.isArray(c) ? c.filter((x): x is string => typeof x === "string") : typeof c === "string" ? c.split("\n") : [];
  return raw.map((s) => s.trim()).filter((s) => s !== "");
}

/** Plain text of each top-level bold span in a paragraph, with the position-based occurrence. */
function boldSpans(raw: string): { text: string; occurrence: number }[] {
  const terms: string[] = [];
  for (const line of raw.split("\n")) {
    for (const node of parseInline(line)) {
      if (node.type !== "strong") continue;
      const plain = astToPlain(node.children).replace(/\s+/g, " ").trim();
      if (plain !== "" && raw.includes(plain)) terms.push(plain);
    }
  }
  const seenBold = new Map<string, number>();
  return terms.map((text) => {
    const positions: number[] = [];
    for (let i = raw.indexOf(text); i >= 0; i = raw.indexOf(text, i + text.length)) positions.push(i);
    const boldPositions = positions.filter((p) => {
      const before = raw.slice(Math.max(0, p - 2), p);
      return before === "**" || before === "__";
    });
    const k = seenBold.get(text) ?? 0;
    seenBold.set(text, k + 1);
    const at = boldPositions[k];
    const occurrence = at === undefined ? Math.min(k, positions.length - 1) : positions.indexOf(at);
    return { text, occurrence: Math.max(0, occurrence) };
  });
}

function buildPlan(doc: OmniDocument): PNode | null {
  const title = doc.title;
  const root = makeNode("root", title, [{ kind: "title", text: title, aligned: title }], null);
  if (!root) return null;

  const stack: { level: number; node: PNode }[] = [];
  const current = (): PNode => stack[stack.length - 1]?.node ?? root;

  for (const block of doc.blocks) {
    if (block.type === "heading" && typeof block.content === "string") {
      const level = block.level ?? 1;
      while (stack.length > 0 && stack[stack.length - 1].level >= level) stack.pop();
      const hash = hashText(block.content);
      const node = makeNode("heading", block.content, [{ kind: "block", blockId: block.id, text: hash, aligned: hash }], current());
      if (node) stack.push({ level, node });
    } else if (block.type === "list") {
      const items = listItems(block);
      const seen = new Map<string, number>();
      for (const item of items) {
        const occurrence = seen.get(item) ?? 0;
        seen.set(item, occurrence + 1);
        const refs: Ref[] = [{ kind: "item", blockId: block.id, text: item, aligned: item, occurrence }];
        const input = listItemLabelInput(item);
        makeNode("leaf", input.text, refs, current(), { maxWords: input.maxWords });
      }
    } else if (block.type === "paragraph" && typeof block.content === "string") {
      const parent = current();
      const labels = new Set(parent.children.filter((c) => c.kind === "leaf").map((c) => c.label.toLowerCase()));
      for (const span of boldSpans(block.content)) {
        if (splitWords(span.text).length > BOLD_MAX_WORDS) continue;
        if (labels.has(span.text.toLowerCase())) continue; // the same term again adds nothing
        const node = makeNode(
          "leaf",
          span.text,
          [{ kind: "span", blockId: block.id, text: span.text, aligned: span.text, occurrence: span.occurrence }],
          parent,
        );
        if (node) labels.add(node.label.toLowerCase());
      }
    }
  }
  return root;
}

function hasLeaf(n: PNode): boolean {
  return n.kind === "leaf" || n.children.some(hasLeaf);
}

/** Remove headings that have nothing under them. When the document has no leaf, keep the headings. */
function pruneEmptyBranches(root: PNode): void {
  if (!hasLeaf(root)) return;
  const visit = (n: PNode): void => {
    n.children = n.children.filter((c) => c.kind === "leaf" || hasLeaf(c));
    n.children.forEach(visit);
  };
  visit(root);
}

function allNodes(root: PNode): PNode[] {
  const out: PNode[] = [];
  const walk = (n: PNode) => {
    out.push(n);
    n.children.forEach(walk);
  };
  walk(root);
  return out;
}

function countNew(n: PNode): number {
  return (n.existingId ? 0 : 1) + n.children.reduce((s, c) => s + countNew(c), 0);
}

function sourcesUsed(nodes: PNode[]): number {
  const keys = new Set<string>();
  for (const n of nodes) for (const r of n.refs) keys.add(r.kind === "title" ? "title" : `block:${r.blockId}`);
  return keys.size;
}

function emptyResult(reason: string, warnings: string[] = []): ExtractionResult {
  return {
    view: "mindmap",
    changeSet: { operations: [] },
    stats: { sourcesUsed: 0, blocksAdded: 0, relationshipsAdded: 0, dropped: 0 },
    warnings,
    empty: { reason },
  };
}

export function extractMindMap(doc: OmniDocument): ExtractionResult {
  const root = buildPlan(doc);
  if (!root || root.children.length === 0) {
    return emptyResult("This document has no headings, list items or bold terms to build a mind map from.");
  }
  pruneEmptyBranches(root);

  // Match blocks that already exist (same refs and generatedHash).
  const existing = new Map<string, string>();
  for (const b of doc.blocks) {
    const o = b.origin;
    if (b.type !== "concept" || !o || o.method !== "rule" || !o.generatedHash) continue;
    const k = nodeKey(o.refs, o.generatedHash);
    if (!existing.has(k)) existing.set(k, b.id);
  }
  const everyNode = allNodes(root);
  for (const n of everyNode) {
    const id = existing.get(n.key);
    if (id !== undefined) n.existingId = id;
  }

  const S = EXTRACTION_LIMITS.size;
  const docChildCount = (id: string) =>
    doc.relationships.filter((r) => r.type === "parent-child" && r.sourceBlockId === id).length;

  // Caps, breadth first so the main structure wins over deep detail.
  let newCount = 0;
  let dropped = 0;
  let capped = false;
  root.keep = true;
  const rootNew = !root.existingId;
  if (rootNew) newCount++;
  const queue: PNode[] = [root];
  while (queue.length > 0) {
    const parent = queue.shift() as PNode;
    let used = parent.existingId ? docChildCount(parent.existingId) : 0;
    for (const child of parent.children) {
      if (child.existingId) {
        child.keep = true;
        queue.push(child);
        continue;
      }
      if (child.depth > S.mindMapDepth || used >= S.mindMapChildren || newCount >= S.mindMapNodes) {
        dropped += countNew(child);
        capped = true;
        continue;
      }
      child.keep = true;
      used++;
      newCount++;
      queue.push(child);
    }
  }

  // Omit a new branch that adds nothing below it (all its children exist or were cut).
  const hasKeptNew = (n: PNode): boolean => n.children.some((c) => c.keep && (!c.existingId || hasKeptNew(c)));
  const omit = (n: PNode): void => {
    n.children.forEach(omit);
    if (n.keep && !n.existingId && n.kind !== "leaf" && !hasKeptNew(n) && (n.kind === "root" || n.children.length > 0)) {
      n.keep = false;
      // A branch left empty because its children were cut by a cap is itself part of what was cut.
      if (n.kind === "heading" && n.children.some((c) => !c.keep && !c.existingId)) dropped++;
    }
  };
  omit(root);

  // Ids, deterministic and collision-free against the document and this change set.
  const usedBlockIds = new Set(doc.blocks.map((b) => b.id));
  const usedRelIds = new Set(doc.relationships.map((r) => r.id));
  const fresh = (prefix: string, seed: string, used: Set<string>): string => {
    const base = `${prefix}-${hashText(seed)}`;
    let id = base;
    for (let i = 2; used.has(id); i++) id = `${base}-${i}`;
    used.add(id);
    return id;
  };

  const operations: Operation[] = [];
  const added: PNode[] = [];
  const relOps: Operation[] = [];
  const visit = (n: PNode): void => {
    if (!n.keep) return;
    if (!n.existingId) {
      n.id = fresh("mm", n.key, usedBlockIds);
      added.push(n);
      operations.push({
        op: "addBlock",
        block: {
          id: n.id,
          type: "concept",
          content: n.label,
          origin: { method: "rule", refs: n.refs, generatedHash: hashText(n.label) },
        },
      });
      if (n.parent) {
        const parentId = n.parent.existingId ?? n.parent.id;
        if (parentId) {
          relOps.push({
            op: "addRelationship",
            relationship: {
              id: fresh("mm-rel", `${parentId}>${n.id}`, usedRelIds),
              sourceBlockId: parentId,
              targetBlockId: n.id,
              type: "parent-child",
            },
          });
        }
      }
    }
    n.children.forEach(visit);
  };
  visit(root);

  const warnings: string[] = [];
  if (capped) {
    warnings.push(
      `The mind map was limited (at most ${S.mindMapNodes} new nodes, ${S.mindMapChildren} children per node, ${S.mindMapDepth} levels). ${dropped} item${dropped === 1 ? " was" : "s were"} left out.`,
    );
  }
  const cutCount = added.filter((n) => n.cut).length;
  if (cutCount > 0) {
    warnings.push(`${cutCount} label${cutCount === 1 ? " was" : "s were"} shortened. The full text stays in the source.`);
  }

  if (added.length === 0) {
    return {
      ...emptyResult("Everything that can be extracted is already in the mind map.", warnings),
      stats: { sourcesUsed: 0, blocksAdded: 0, relationshipsAdded: 0, dropped },
    };
  }

  const changeSet: ChangeSet = { operations: [...operations, ...relOps] };
  return {
    view: "mindmap",
    changeSet,
    stats: { sourcesUsed: sourcesUsed(added), blocksAdded: added.length, relationshipsAdded: relOps.length, dropped },
    warnings,
  };
}
