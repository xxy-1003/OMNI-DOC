/**
 * Origin actions on one derived block: "Keep mine", "Detach" and "Choose source" (design §8.2).
 *
 * Pure builders. Each returns the block's new `origin` or an error, and nothing else: block content,
 * type, `generatedHash`, other blocks and Relationships are never touched. The store applies the
 * result through the normal edit path (`updateContentBlock`), so it is saved like any manual edit.
 */
import { isSourceBlock } from "../document/ownership";
import { alignedRowKeys } from "../document/tableUtils";
import type { ContentBlock, OmniDocument } from "../document/types";
import { contentHash, sourceItems, sourceText } from "./linkStatus";
import { CANDIDATE_MIN, MAX_CANDIDATES, resolveRef, similarity } from "./matching";
import type { MatchCandidate } from "./matching";

type Origin = NonNullable<ContentBlock["origin"]>;
type SourceRef = Origin["refs"][number];
type ActionDoc = Pick<OmniDocument, "title" | "blocks">;

export type OriginResult = { ok: true; origin: Origin } | { ok: false; error: string };

/** A source item the user picked for a ref. `MatchCandidate` fits this shape. */
export type SourceCandidate = Pick<MatchCandidate, "blockId" | "text"> & { itemIndex?: number };

export type RefChoiceState = "ok" | "changed" | "unresolved" | "missing";

const fail = (error: string): OriginResult => ({ ok: false, error });

/** Where the ref stands now, with the candidates "Choose source" offers (unresolved or missing only). */
export function refChoices(
  block: Pick<ContentBlock, "origin">,
  refIndex: number,
  doc: ActionDoc,
): { state: RefChoiceState; candidates: SourceCandidate[] } {
  const origin = block.origin;
  const ref = origin?.refs[refIndex];
  if (!origin || !ref) return { state: "missing", candidates: [] };
  if (ref.kind === "title") return { state: doc.title === ref.aligned && ref.text === ref.aligned ? "ok" : "changed", candidates: [] };

  const source = doc.blocks.find((b) => b.id === ref.blockId);
  if (source && ref.text === ref.aligned) {
    if (ref.kind === "block" && (contentHash(source.content) === ref.aligned || sourceText(source) === ref.aligned)) return { state: "ok", candidates: [] };
    if (ref.kind === "item" && sourceItems(source).includes(ref.aligned)) return { state: "ok", candidates: [] };
    if (ref.kind === "span" && sourceText(source).includes(ref.aligned)) return { state: "ok", candidates: [] };
  }

  const m = resolveRef(ref, previousDoc(origin.refs, doc), doc);
  if (m.confident) return { state: "changed", candidates: [] };
  if (m.status === "unresolved") return { state: "unresolved", candidates: m.candidates ?? [] };

  // Missing: nothing similar was found, so offer the most similar source items anyway.
  const all: Array<SourceCandidate & { similarity: number }> = [];
  for (const b of doc.blocks) {
    if (!isSourceBlock(b)) continue;
    sourceItems(b).forEach((text, itemIndex) => {
      if (text !== "") all.push({ blockId: b.id, itemIndex, text, similarity: similarity(ref.text, text) });
    });
  }
  all.sort((x, y) => y.similarity - x.similarity || (x.blockId < y.blockId ? -1 : x.blockId > y.blockId ? 1 : 0) || (x.itemIndex ?? 0) - (y.itemIndex ?? 0));
  const strong = all.filter((c) => c.similarity >= CANDIDATE_MIN);
  const pick = (strong.length > 0 ? strong : all).slice(0, MAX_CANDIDATES);
  return { state: "missing", candidates: pick.map(({ blockId, itemIndex, text }) => ({ blockId, itemIndex, text })) };
}

/** The ref texts of the block's own refs stand for the previous version of the sources. */
function previousDoc(refs: readonly SourceRef[], doc: ActionDoc) {
  const texts = new Map<string, string[]>();
  for (const r of refs) {
    if (r.kind !== "item") continue;
    const list = texts.get(r.blockId) ?? [];
    if (!list.includes(r.text)) list.push(r.text);
    texts.set(r.blockId, list);
  }
  const blocks: ContentBlock[] = [];
  for (const [blockId, items] of texts) {
    const current = doc.blocks.find((b) => b.id === blockId);
    if (current) blocks.push({ ...current, content: items });
  }
  return { title: doc.title, blocks };
}

function occurrenceOf(items: readonly string[], index: number): number | undefined {
  const copies = items.filter((t) => t === items[index]).length;
  if (copies <= 1) return undefined;
  return items.slice(0, index).filter((t) => t === items[index]).length;
}

function withoutOccurrence(ref: SourceRef): SourceRef {
  const { occurrence: _drop, ...rest } = ref as SourceRef & { occurrence?: number };
  void _drop;
  return rest as SourceRef;
}

/**
 * "Keep mine": the user accepts the current state. A ref that still resolves with confidence now
 * remembers the current source text (`text` and `aligned`), so "source changed" clears. A ref that
 * cannot be resolved only gets `aligned = text`, and stays unresolved or missing. Content,
 * `generatedHash` and the edited state are unchanged.
 */
export function keepMineOrigin(block: KeepMineBlock, doc: ActionDoc): OriginResult {
  const origin = block.origin;
  if (!origin) return fail("This block has no source.");
  if (origin.detached) return fail("This block is detached.");
  if (origin.refs.length === 0) return fail("This block has no source to keep.");

  const refs = origin.refs.map((ref): SourceRef => {
    if (ref.kind === "title") return { ...ref, text: doc.title, aligned: doc.title };
    const source = doc.blocks.find((b) => b.id === ref.blockId);
    if (ref.kind === "block") {
      if (!source) return { ...ref, aligned: ref.text };
      const hash = contentHash(source.content);
      return { ...ref, text: hash, aligned: hash };
    }
    const m = resolveRef(ref, previousDoc(origin.refs, doc), doc);
    if (m.confident && m.target) {
      if (m.status === "exact") return { ...ref, aligned: ref.text };
      const target = doc.blocks.find((b) => b.id === m.target?.blockId);
      const next: SourceRef = { ...withoutOccurrence(ref), blockId: m.target.blockId, text: m.target.text, aligned: m.target.text } as SourceRef;
      if (ref.kind === "item" && target && m.target.itemIndex !== undefined) {
        const occurrence = occurrenceOf(sourceItems(target), m.target.itemIndex);
        if (occurrence !== undefined) (next as { occurrence?: number }).occurrence = occurrence;
      }
      return next;
    }
    return { ...ref, aligned: ref.text };
  });
  const rowRefs = keepMineRowRefs(block, doc);
  return { ok: true, origin: { ...origin, refs, ...(rowRefs ? { rowRefs } : {}) } };
}

type KeepMineBlock = Pick<ContentBlock, "origin"> & Partial<Pick<ContentBlock, "type" | "content">>;

/**
 * Derived table rows: a row whose `rowRef` now resolves with confidence against the one source list
 * remembers the matched item (`text`, `aligned`, `occurrence`). Its `generatedHash` stays, so an edited
 * row stays edited. Other rows, and a table whose mapping is broken, are left as they are.
 */
function keepMineRowRefs(block: KeepMineBlock, doc: ActionDoc): Origin["rowRefs"] | undefined {
  const origin = block.origin;
  const rowRefs = origin?.rowRefs;
  const listRef = origin?.refs[0];
  if (!origin || !rowRefs || block.type !== "table" || origin.refs.length !== 1 || listRef?.kind !== "block") return undefined;
  const content = block.content;
  if (typeof content !== "object" || content === null || Array.isArray(content)) return undefined;
  const table = content as { rows?: unknown; rowKeys?: unknown };
  if (!Array.isArray(table.rows)) return undefined;
  const keys = alignedRowKeys({ rows: table.rows, rowKeys: table.rowKeys });
  const list = doc.blocks.find((b) => b.id === listRef.blockId);
  if (!keys || !list) return undefined;
  const items = sourceItems(list);
  const prev = {
    title: doc.title,
    blocks: [{ ...list, content: keys.flatMap((k) => (rowRefs[k] ? [rowRefs[k].text] : [])) } as ContentBlock],
  };
  const next: NonNullable<Origin["rowRefs"]> = structuredClone(rowRefs);
  for (const key of keys) {
    const ref = rowRefs[key];
    if (!ref) continue;
    const itemRef: SourceRef = { kind: "item", blockId: list.id, text: ref.text, aligned: ref.aligned };
    if (ref.occurrence) itemRef.occurrence = ref.occurrence;
    const m = resolveRef(itemRef, prev, doc);
    if (!m.confident || !m.target || m.target.blockId !== list.id) continue;
    const { occurrence: _drop, ...rest } = ref;
    void _drop;
    const refreshed: typeof ref = { ...rest, text: m.target.text, aligned: m.target.text };
    const occurrence = m.target.itemIndex === undefined ? undefined : occurrenceOf(items, m.target.itemIndex);
    if (occurrence !== undefined) refreshed.occurrence = occurrence;
    next[key] = refreshed;
  }
  return next;
}

/** "Detach": the user cuts the link. The block is never updated from a source again. */
export function detachOrigin(block: Pick<ContentBlock, "origin">): OriginResult {
  const origin = block.origin;
  if (!origin) return fail("This block has no source.");
  if (origin.detached) return fail("This block is already detached.");
  return { ok: true, origin: { ...origin, detached: true } };
}

/**
 * "Choose source": replace one ref whose source is unresolved or missing with a picked source item.
 * The item must exist now in a source block. Only that ref changes.
 */
export function chooseSourceOrigin(
  block: Pick<ContentBlock, "origin">,
  refIndex: number,
  candidate: SourceCandidate,
  doc: ActionDoc,
): OriginResult {
  const origin = block.origin;
  if (!origin) return fail("This block has no source.");
  if (origin.detached) return fail("This block is detached.");
  if (!Number.isInteger(refIndex) || refIndex < 0 || refIndex >= origin.refs.length) return fail("There is no such source.");
  const { state } = refChoices(block, refIndex, doc);
  if (state !== "unresolved" && state !== "missing") return fail("Only a source that is unclear or missing can be replaced.");

  const target = doc.blocks.find((b) => b.id === candidate?.blockId);
  if (!target || !isSourceBlock(target)) return fail("The chosen source is not a text block.");
  const items = sourceItems(target);
  const index = candidate.itemIndex;
  if (index === undefined || !Number.isInteger(index) || index < 0 || index >= items.length || items[index] !== candidate.text) {
    return fail("The chosen source text is not in the document.");
  }

  const replacement: SourceRef = { kind: "item", blockId: target.id, text: items[index], aligned: items[index] };
  const occurrence = occurrenceOf(items, index);
  if (occurrence !== undefined) replacement.occurrence = occurrence;
  const refs = origin.refs.map((r, i) => (i === refIndex ? replacement : r));
  return { ok: true, origin: { ...origin, refs } };
}
