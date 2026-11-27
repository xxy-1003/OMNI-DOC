/**
 * Source matching: where does each origin ref of a derived block point after the source changed?
 *
 * Pure and deterministic. It reads two versions of the document (before and after a change) and
 * reports, per ref, where the ref now points. It never writes derived content or a ref's `text`,
 * never mutates its inputs, and never decides by list position alone: position only separates
 * identical texts (`occurrence`). A ref that cannot be matched with confidence is `unresolved`
 * (with candidates) or `missing`, and is never guessed.
 *
 * Item refs (design §3.4):
 *   1. exact      the ref text occurs in the next items (the `occurrence`th identical copy)
 *   2. anchored   items identical in both versions anchor a gap; the ref's old item and the new
 *                 items in the same gap are compared (1:1 gap: similarity >= ANCHOR_PAIR_MIN;
 *                 larger gap: similarity >= SIMILAR_MIN, margin, mutual best)
 *   3. relocated  the exact text now occurs exactly once in another changed source block
 *   4. similar    one new item in the block is unique, mutual best and clearly better
 *   5. otherwise  `unresolved` (candidates >= CANDIDATE_MIN exist) or `missing`
 * Span refs use exact and relocated only. Title refs always resolve. Block refs resolve by id.
 */
import { isSourceBlock } from "../document/ownership";
import type { ContentBlock } from "../document/types";
import { toPlain } from "../format/inline";
import { sourceItems, sourceText } from "./linkStatus";

/** Similarity needed for the only old and the only new item left in a gap between anchors. */
export const ANCHOR_PAIR_MIN = 0.6;
/** Similarity needed for a match inside a larger gap, and for a block-wide similarity match. */
export const SIMILAR_MIN = 0.75;
/** The best match must beat the runner-up (on both sides) by at least this much. */
export const MATCH_MARGIN = 0.15;
/** Items at least this similar are offered as candidates when nothing resolves. */
export const CANDIDATE_MIN = 0.4;
/** At most this many candidates are returned. */
export const MAX_CANDIDATES = 5;
/** `target.blockId` of a title ref. */
export const TITLE_TARGET_ID = "@title";

type Origin = NonNullable<ContentBlock["origin"]>;
export type MatchRef = Origin["refs"][number];

/** A version of the document: the whole document, or just the changed source blocks plus the title. */
export interface MatchDoc {
  title?: string;
  blocks: readonly ContentBlock[];
}

export type MatchStatus = "exact" | "anchored" | "similar" | "relocated" | "unresolved" | "missing";

export interface MatchTarget {
  blockId: string;
  itemIndex?: number;
  spanStart?: number;
  text: string;
}

export interface MatchCandidate extends MatchTarget {
  similarity: number;
}

export interface RefResolution {
  /** The derived block that holds the ref. */
  blockId: string;
  /** Index in that block's `origin.refs`. */
  refIndex: number;
  status: MatchStatus;
  /** True for exact, anchored, similar and relocated. */
  confident: boolean;
  target?: MatchTarget;
  candidates?: MatchCandidate[];
}

export type RefMatch = Omit<RefResolution, "blockId" | "refIndex">;

// ---------------------------------------------------------------------------
// Similarity
// ---------------------------------------------------------------------------

function words(text: string): string[] {
  return toPlain(text).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w !== "");
}

function editRatio(a: string, b: string): number {
  if (a === b) return 1;
  const max = Math.max(a.length, b.length);
  if (max === 0) return 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = row;
  }
  return 1 - prev[b.length] / max;
}

/** Similarity in [0, 1]: the lower of word-set Jaccard and the edit-distance ratio, markers stripped. */
export function similarity(a: string, b: string): number {
  if (a === b) return a === "" ? 0 : 1;
  const wa = new Set(words(a));
  const wb = new Set(words(b));
  if (wa.size === 0 || wb.size === 0) return 0;
  let shared = 0;
  for (const w of wa) if (wb.has(w)) shared++;
  const jaccard = shared / (wa.size + wb.size - shared);
  const plainA = words(a).join(" ");
  const plainB = words(b).join(" ");
  return Math.min(jaccard, editRatio(plainA, plainB));
}

interface Item {
  index: number;
  text: string;
}

/**
 * Pick the new item for `old` when it is unique, mutual best and clearly better by the margin.
 * `rivals` are the other old items that compete for the same new items.
 */
function pickMatch(old: string, rivals: readonly string[], news: readonly Item[], min: number): Item | null {
  if (news.length === 0) return null;
  const scored = news.map((n) => ({ n, s: similarity(old, n.text) }));
  scored.sort((x, y) => y.s - x.s || x.n.index - y.n.index);
  const best = scored[0];
  if (best.s < min) return null;
  if (scored.length > 1 && best.s - scored[1].s < MATCH_MARGIN) return null;
  const rivalBest = rivals.reduce((m, r) => Math.max(m, similarity(r, best.n.text)), 0);
  if (best.s - rivalBest < MATCH_MARGIN) return null;
  return best.n;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function findBlock(doc: MatchDoc | undefined, id: string): ContentBlock | undefined {
  return doc?.blocks.find((b) => b.id === id);
}

/** Indexes of the items that equal `text`. */
function copiesOf(items: readonly string[], text: string): number[] {
  const out: number[] = [];
  items.forEach((t, i) => {
    if (t === text) out.push(i);
  });
  return out;
}

function pickCopy(copies: readonly number[], occurrence: number | undefined): number {
  return copies[Math.min(occurrence ?? 0, copies.length - 1)];
}

/** Longest common subsequence of identical items, as [prevIndex, nextIndex] pairs. */
function anchors(prev: readonly string[], next: readonly string[]): Array<[number, number]> {
  const n = prev.length;
  const m = next.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = prev[i] === next[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (prev[i] === next[j]) {
      out.push([i, j]);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }
  return out;
}

/** Items of `a` that have no identical partner in `b` (multiset difference, order ignored). */
function unmatched(a: readonly string[], b: readonly string[]): Item[] {
  const left = new Map<string, number>();
  for (const t of b) left.set(t, (left.get(t) ?? 0) + 1);
  const out: Item[] = [];
  a.forEach((text, index) => {
    const n = left.get(text) ?? 0;
    if (n > 0) left.set(text, n - 1);
    else out.push({ index, text });
  });
  return out;
}

function sameContent(a: ContentBlock | undefined, b: ContentBlock): boolean {
  return !!a && JSON.stringify(a.content) === JSON.stringify(b.content);
}

/** Source blocks other than `exceptId` that are new or changed in this transaction. */
function changedSources(prev: MatchDoc | undefined, next: MatchDoc, exceptId: string): ContentBlock[] {
  return next.blocks.filter((b) => b.id !== exceptId && isSourceBlock(b) && !sameContent(findBlock(prev, b.id), b));
}

function nearTarget(blockId: string, itemIndex: number, items: readonly string[]): MatchTarget {
  return { blockId, itemIndex, text: items[itemIndex] };
}

function confident(status: MatchStatus, target: MatchTarget): RefMatch {
  return { status, confident: true, target };
}

function noMatch(candidates: MatchCandidate[]): RefMatch {
  if (candidates.length === 0) return { status: "missing", confident: false };
  return { status: "unresolved", confident: false, candidates };
}

// ---------------------------------------------------------------------------
// Per kind
// ---------------------------------------------------------------------------

function resolveItem(ref: Extract<MatchRef, { kind: "item" }>, prev: MatchDoc | undefined, next: MatchDoc): RefMatch {
  const nextBlock = findBlock(next, ref.blockId);
  const nextItems = nextBlock ? sourceItems(nextBlock) : [];

  // 1. exact
  if (nextBlock) {
    const copies = copiesOf(nextItems, ref.text);
    if (copies.length > 0) return confident("exact", nearTarget(nextBlock.id, pickCopy(copies, ref.occurrence), nextItems));
  }

  const prevBlock = findBlock(prev, ref.blockId);
  const prevItems = prevBlock ? sourceItems(prevBlock) : [];

  // 2. anchored gap (needs the old item in the previous version)
  if (nextBlock) {
    const oldCopies = copiesOf(prevItems, ref.text);
    if (oldCopies.length > 0) {
      const p = pickCopy(oldCopies, ref.occurrence);
      const pairs = anchors(prevItems, nextItems);
      let loPrev = -1;
      let loNext = -1;
      let hiPrev = prevItems.length;
      let hiNext = nextItems.length;
      for (const [a, b] of pairs) {
        if (a < p) {
          loPrev = a;
          loNext = b;
        } else if (a > p && hiPrev === prevItems.length) {
          hiPrev = a;
          hiNext = b;
        }
      }
      const oldGap: Item[] = [];
      for (let i = loPrev + 1; i < hiPrev; i++) oldGap.push({ index: i, text: prevItems[i] });
      const newGap: Item[] = [];
      for (let j = loNext + 1; j < hiNext; j++) newGap.push({ index: j, text: nextItems[j] });
      if (newGap.length > 0) {
        if (oldGap.length === 1 && newGap.length === 1) {
          if (similarity(ref.text, newGap[0].text) >= ANCHOR_PAIR_MIN) {
            return confident("anchored", nearTarget(nextBlock.id, newGap[0].index, nextItems));
          }
        } else {
          const rivals = oldGap.filter((o) => o.index !== p).map((o) => o.text);
          const hit = pickMatch(ref.text, rivals, newGap, SIMILAR_MIN);
          if (hit) return confident("anchored", nearTarget(nextBlock.id, hit.index, nextItems));
        }
      }
    }
  }

  // 3. relocated: the exact text now occurs exactly once in another changed source block
  if (ref.text !== "") {
    const hits: Array<{ block: ContentBlock; items: string[]; index: number }> = [];
    for (const b of changedSources(prev, next, ref.blockId)) {
      const items = sourceItems(b);
      for (const index of copiesOf(items, ref.text)) hits.push({ block: b, items, index });
    }
    if (hits.length === 1) return confident("relocated", nearTarget(hits[0].block.id, hits[0].index, hits[0].items));
  }

  // 4. similar: unique, mutual best, clearly better
  if (nextBlock) {
    const added = unmatched(nextItems, prevItems);
    const rivals = unmatched(prevItems, nextItems).map((o) => o.text).filter((t) => t !== ref.text);
    const hit = pickMatch(ref.text, rivals, added, SIMILAR_MIN);
    if (hit) return confident("similar", nearTarget(nextBlock.id, hit.index, nextItems));
  }

  // 5. unresolved or missing
  if (!nextBlock) return { status: "missing", confident: false };
  const pool: Array<{ block: ContentBlock; items: string[] }> = [
    { block: nextBlock, items: nextItems },
    ...changedSources(prev, next, ref.blockId).map((b) => ({ block: b, items: sourceItems(b) })),
  ];
  const candidates: MatchCandidate[] = [];
  for (const { block, items } of pool) {
    items.forEach((text, itemIndex) => {
      const s = similarity(ref.text, text);
      if (s >= CANDIDATE_MIN) candidates.push({ blockId: block.id, itemIndex, text, similarity: s });
    });
  }
  candidates.sort((x, y) => y.similarity - x.similarity || (x.blockId < y.blockId ? -1 : x.blockId > y.blockId ? 1 : 0) || (x.itemIndex ?? 0) - (y.itemIndex ?? 0));
  return noMatch(candidates.slice(0, MAX_CANDIDATES));
}

function spanStarts(text: string, span: string): number[] {
  const out: number[] = [];
  if (span === "") return out;
  for (let at = text.indexOf(span); at !== -1; at = text.indexOf(span, at + span.length)) out.push(at);
  return out;
}

function resolveSpan(ref: Extract<MatchRef, { kind: "span" }>, prev: MatchDoc | undefined, next: MatchDoc): RefMatch {
  const nextBlock = findBlock(next, ref.blockId);
  if (nextBlock) {
    const text = sourceText(nextBlock);
    const starts = spanStarts(text, ref.text);
    if (starts.length > 0) {
      const spanStart = pickCopy(starts, ref.occurrence);
      return confident("exact", { blockId: nextBlock.id, spanStart, text: ref.text });
    }
  }
  const hits: Array<{ blockId: string; spanStart: number }> = [];
  for (const b of changedSources(prev, next, ref.blockId)) {
    for (const spanStart of spanStarts(sourceText(b), ref.text)) hits.push({ blockId: b.id, spanStart });
  }
  if (hits.length === 1) return confident("relocated", { ...hits[0], text: ref.text });
  return { status: "missing", confident: false };
}

/** Where one ref points now. `prev` may be omitted (then there is no diff step). */
export function resolveRef(ref: MatchRef, prev: MatchDoc | undefined, next: MatchDoc): RefMatch {
  switch (ref.kind) {
    case "title":
      return confident("exact", { blockId: TITLE_TARGET_ID, text: next.title ?? "" });
    case "block": {
      const block = findBlock(next, ref.blockId);
      if (!block) return { status: "missing", confident: false };
      return confident("exact", { blockId: block.id, text: sourceText(block) });
    }
    case "item":
      return resolveItem(ref, prev, next);
    case "span":
      return resolveSpan(ref, prev, next);
  }
}

/**
 * Resolve every origin ref of every derived block in `next`, in document and ref order. Derived
 * blocks that are detached or have no source refs (ai-new) are skipped. Read-only.
 */
export function resolveRefs(prev: MatchDoc | undefined, next: MatchDoc): RefResolution[] {
  const out: RefResolution[] = [];
  for (const block of next.blocks) {
    const origin = block.origin;
    if (!origin || origin.detached || origin.method === "ai-new") continue;
    origin.refs.forEach((ref, refIndex) => {
      out.push({ blockId: block.id, refIndex, ...resolveRef(ref, prev, next) });
    });
  }
  return out;
}
