/**
 * Explicit updates of derived blocks (design §8.3; NR4.4, NR4.5, NR4.6).
 *
 * PURE. Nothing here writes: `planUpdate` and `planUpdateAllUnedited` read a document and describe
 * what an update would change. The caller (T6.12 UI, T6.13 AI request) wraps a plan in a Proposal
 * and applies it through the normal path (freshness check, undo record, save).
 *
 * An update changes `content`, `origin.generatedHash`, and the refs' `text` and `aligned` (plus the
 * row refs of a derived table). One more bookkeeping field can move: a ref that was matched to a
 * different source block ("relocated") gets the new `blockId` and `occurrence`, because the ref
 * would otherwise point at the wrong place. Nothing else changes.
 *
 * Rule blocks recompute their content with the extractors' own builders: `deriveLabel` rules for a
 * Mind Map label (`listItemLabelInput`), `flowchartLabel` and `parseDecision` for a Flowchart block,
 * `gridRowCells` for a table row. The result equals what the extractor would produce for the
 * current source. AI blocks are not computed here: the plan (`kind: "ai"`) carries what the AI
 * update request needs (block id, current content, the sources as they are now).
 *
 * Pending drafts: `ctx.hasPendingDraft(blockId)` answers for Mind Map, Flowchart (`node:<doc>:<id>`)
 * and Text (`text:<doc>:<id>`) drafts. Grid drafts are keyed per document (`grid:<doc>`), not per
 * block, so the caller reports them with `ctx.gridDraftPending`, and any pending grid draft of the
 * document counts as a pending draft for every table block of that document.
 */
import { deriveLabel, toPlainText } from "@shared/assistant/extractHelpers";
import { hashValue } from "../document/hash";
import { isVisibleIn, type OwnerView } from "../document/ownership";
import { alignedRowKeys } from "../document/tableUtils";
import type { ContentBlock, OmniDocument } from "../document/types";
import { flowchartLabel, parseDecision } from "./extract/flowchart";
import { GRID_COLUMNS, gridRowCells } from "./extract/grid";
import { isUsableMindMapLabel, listItemLabelInput } from "./extract/mindmap";
import { contentHash, hasUnknownBaseline, isContentEdited, sourceItems, sourceText } from "./linkStatus";
import { carryPassageIntoRow, changedPassage, isAiRowLinked } from "./aiRowLinks";
import { resolveRef, similarity, type MatchRef, type MatchStatus, type RefMatch } from "./matching";

type Doc = Pick<OmniDocument, "title" | "blocks">;
type Origin = NonNullable<ContentBlock["origin"]>;
type RowRefs = NonNullable<Origin["rowRefs"]>;

/** Stable reason codes. */
export type UpdateRefusal =
  | "not-found" // no block with this id
  | "not-derived" // no origin: nothing to update from
  | "detached"
  | "ai-new" // written by the AI without a source
  | "not-visible" // not shown in the current view
  | "pending-draft" // an unsaved edit of this block is open
  | "unresolved" // a source cannot be found with confidence, candidates exist: choose a source
  | "missing" // a source is gone: choose a source
  | "edited" // Update all only: the content (or the row) was edited
  | "baseline-unknown" // Update all only: no generatedHash, so edits cannot be told apart
  | "low-confidence" // Update all only: a ref matched by similarity, not by exact, anchored or relocated
  | "mapping-broken" // the block no longer has the shape the rules assume
  | "invalid-label" // the recomputed label does not fit the limits
  | "needs-ai" // AI table row: the source change cannot be carried into the row without the AI
  | "no-change"; // already in step

export interface SyncContext {
  /** The view the user is in. When set, a block not visible there is refused as "not-visible". */
  view?: OwnerView;
  /** Is there an unsaved edit of this block (node or text draft)? */
  hasPendingDraft?: (blockId: string) => boolean;
  /** Is there an unsaved Grid draft in this document? It counts for every table block. */
  gridDraftPending?: boolean;
  /** Derived tables only: update just this row. Every other row is left as it is ("not-selected"). */
  rowKey?: string;
}

export interface RefChange {
  index: number;
  kind: MatchRef["kind"];
  status: MatchStatus;
  beforeText: string;
  afterText: string;
  /** True when the ref (text, aligned, or a relocated blockId) would change. */
  changed: boolean;
  /** The ref as it will be stored. */
  next: MatchRef;
}

export interface RowChange {
  key: string;
  /** "update": the row will change. "unchanged": already in step. "skipped": left as it is, see `reason`. */
  action: "update" | "unchanged" | "skipped";
  reason?: UpdateRefusal | "unlinked" | "not-selected";
  before: string[];
  after: string[];
  edited: boolean;
}

export interface UpdateChanges {
  content: ContentBlock["content"];
  /** The whole new origin. Equal to the old one except for the fields listed in the file header. */
  origin: Origin;
}

export interface RuleUpdatePlan {
  ok: true;
  kind: "rule";
  blockId: string;
  changes: UpdateChanges;
  before: { content: ContentBlock["content"]; generatedHash?: string };
  after: { content: ContentBlock["content"]; generatedHash: string };
  refs: RefChange[];
  /** Derived tables only. */
  rows?: RowChange[];
  /** The content (or an updated row) was edited by hand: needs the second confirmation (NR5.3). */
  needsConfirmation: boolean;
  /**
   * One row of an AI table with row links (kiroween R21). Only that row changes, so an edit in
   * another row does not count as overwriting edited content.
   */
  rowScoped?: boolean;
}

export interface AiUpdatePlan {
  ok: true;
  kind: "ai";
  blockId: string;
  blockType: ContentBlock["type"];
  before: { content: ContentBlock["content"]; generatedHash?: string };
  /** The sources as they are now, for the AI update request. */
  sources: Array<{ refIndex: number; kind: MatchRef["kind"]; blockId?: string; text: string }>;
  refs: RefChange[];
  needsConfirmation: boolean;
}

export type OkPlan = RuleUpdatePlan | AiUpdatePlan;
export type BlockPlan = OkPlan | { ok: false; blockId: string; reason: UpdateRefusal };

export interface UpdateAllResult {
  plans: OkPlan[];
  skipped: Array<{ blockId: string; reason: UpdateRefusal }>;
}

// ---------------------------------------------------------------------------
// Refs
// ---------------------------------------------------------------------------

/** The list item as the extractor that made the block reads it (Mind Map trims, the others do not). */
function normItem(type: ContentBlock["type"], text: string): string {
  return type === "concept" ? text.trim() : text;
}

function occurrenceAt(items: readonly string[], index: number, norm: (s: string) => string): number {
  const text = norm(items[index] ?? "");
  let n = 0;
  for (let i = 0; i < index; i++) if (norm(items[i]) === text) n++;
  return n;
}

function spanOccurrence(text: string, span: string, start: number): number {
  let n = 0;
  for (let at = text.indexOf(span); at !== -1 && at < start; at = text.indexOf(span, at + span.length)) n++;
  return n;
}

/** The refs that sit in the same block, as the previous version for matching (as `linkStatus` does). */
function previousDoc(refs: readonly MatchRef[], doc: Doc): Doc {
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

function refText(ref: MatchRef): string {
  return ref.text;
}

/** The ref as it will be stored once the block is in step with the source `m` points at. */
function nextRef(ref: MatchRef, m: RefMatch, doc: Doc, type: ContentBlock["type"]): MatchRef {
  const target = m.target;
  if (!target) return ref;
  const norm = (s: string) => normItem(type, s);
  let next: MatchRef;
  switch (ref.kind) {
    case "title":
      next = { ...ref, text: doc.title, aligned: doc.title };
      break;
    case "block": {
      const source = doc.blocks.find((b) => b.id === ref.blockId);
      const hash = source ? contentHash(source.content) : ref.text;
      next = { ...ref, text: hash, aligned: hash };
      break;
    }
    case "item": {
      const block = doc.blocks.find((b) => b.id === target.blockId);
      const items = block ? sourceItems(block) : [];
      const text = norm(target.text);
      const occurrence = target.itemIndex === undefined ? 0 : occurrenceAt(items, target.itemIndex, norm);
      // A ref that carried an occurrence keeps one (even 0), as the extractor wrote it.
      next = { ...ref, blockId: target.blockId, text, aligned: text, ...(occurrence > 0 || ref.occurrence !== undefined ? { occurrence } : {}) };
      break;
    }
    case "span": {
      const block = doc.blocks.find((b) => b.id === target.blockId);
      const occurrence = block && target.spanStart !== undefined ? spanOccurrence(sourceText(block), ref.text, target.spanStart) : 0;
      next = { ...ref, blockId: target.blockId, text: ref.text, aligned: ref.text, ...(occurrence > 0 || ref.occurrence !== undefined ? { occurrence } : {}) };
      break;
    }
  }
  return JSON.stringify(next) === JSON.stringify(ref) ? ref : next;
}

function describeRef(index: number, ref: MatchRef, m: RefMatch, doc: Doc, type: ContentBlock["type"]): RefChange {
  const next = nextRef(ref, m, doc, type);
  return {
    index,
    kind: ref.kind,
    status: m.status,
    beforeText: refText(ref),
    afterText: refText(next),
    changed: next !== ref,
    next,
  };
}

function worstRefusal(matches: readonly RefMatch[]): "missing" | "unresolved" | null {
  if (matches.some((m) => m.status === "missing")) return "missing";
  if (matches.some((m) => m.status === "unresolved")) return "unresolved";
  return null;
}

// ---------------------------------------------------------------------------
// Rule labels
// ---------------------------------------------------------------------------

type Label = { ok: true; label: string } | { ok: false; reason: UpdateRefusal };

function ruleLabel(block: ContentBlock, ref: MatchRef, m: RefMatch, doc: Doc): Label {
  const target = m.target;
  if (!target) return { ok: false, reason: "mapping-broken" };

  if (block.type === "concept") {
    let derived: string;
    switch (ref.kind) {
      case "title":
        derived = deriveLabel(doc.title).label;
        break;
      case "block": {
        const source = doc.blocks.find((b) => b.id === ref.blockId);
        if (!source || source.type !== "heading" || typeof source.content !== "string") return { ok: false, reason: "mapping-broken" };
        derived = deriveLabel(source.content).label;
        break;
      }
      case "item": {
        const input = listItemLabelInput(normItem("concept", target.text));
        derived = deriveLabel(input.text, { maxWords: input.maxWords }).label;
        break;
      }
      case "span":
        derived = deriveLabel(ref.text).label;
        break;
    }
    return isUsableMindMapLabel(derived) ? { ok: true, label: derived } : { ok: false, reason: "invalid-label" };
  }

  if (block.type === "process" || block.type === "decision") {
    if (ref.kind !== "item") return { ok: false, reason: "mapping-broken" };
    const item = target.text;
    const decision = parseDecision(toPlainText(item));
    let label: string;
    if (block.type === "decision") {
      if (!decision) return { ok: false, reason: "mapping-broken" };
      label = flowchartLabel(decision.condition, item);
    } else if (!decision) {
      label = flowchartLabel(toPlainText(item), item);
    } else {
      // A process made from an item that states both outcomes is one of its two branches: keep the
      // branch the current content is closer to. A tie is not guessed.
      const yes = flowchartLabel(decision.yes, item);
      const no = flowchartLabel(decision.no, item);
      const current = typeof block.content === "string" ? block.content : "";
      const sy = similarity(current, yes);
      const sn = similarity(current, no);
      if (sy === sn) return { ok: false, reason: "mapping-broken" };
      label = sy > sn ? yes : no;
    }
    return label.trim() === "" ? { ok: false, reason: "invalid-label" } : { ok: true, label };
  }

  return { ok: false, reason: "mapping-broken" };
}

// ---------------------------------------------------------------------------
// One block
// ---------------------------------------------------------------------------

interface Mode {
  /** Update all unedited: edited content and low-confidence matches are refused. */
  strict: boolean;
}

const CONFIDENT_IN_BULK: ReadonlySet<MatchStatus> = new Set<MatchStatus>(["exact", "anchored", "relocated"]);

function fail(blockId: string, reason: UpdateRefusal): BlockPlan {
  return { ok: false, blockId, reason };
}

function planBlock(block: ContentBlock | undefined, blockId: string, doc: Doc, ctx: SyncContext, mode: Mode): BlockPlan {
  if (!block) return fail(blockId, "not-found");
  const origin = block.origin;
  if (!origin) return fail(blockId, "not-derived");
  if (origin.detached) return fail(blockId, "detached");
  if (origin.method === "ai-new") return fail(blockId, "ai-new");
  if (ctx.view && !isVisibleIn(block, ctx.view)) return fail(blockId, "not-visible");
  if (ctx.hasPendingDraft?.(blockId) || (block.type === "table" && ctx.gridDraftPending)) return fail(blockId, "pending-draft");

  // One rule for both methods: no generatedHash means "baseline unknown". It is not treated as edited,
  // but Update all skips it, and a single-block update asks for the second confirmation.
  const unknown = hasUnknownBaseline(block);
  if (mode.strict && unknown) return fail(blockId, "baseline-unknown");

  // One row of an AI table with validated row links (kiroween R21). The whole-table AI update stays
  // the path for the table banner and for tables without row links.
  if (block.type === "table" && origin.method === "ai" && ctx.rowKey !== undefined && isAiRowLinked(block)) {
    const plan = planAiRow(block, doc, ctx.rowKey);
    return plan.ok && unknown ? { ...plan, needsConfirmation: true } : plan;
  }

  if (block.type === "table" && origin.method === "rule") {
    const plan = planTable(block, doc, mode, ctx.rowKey);
    return plan.ok && unknown ? { ...plan, needsConfirmation: true } : plan;
  }

  const edited = isContentEdited(block);
  if (mode.strict && edited) return fail(blockId, "edited");

  const prev = previousDoc(origin.refs, doc);
  const matches = origin.refs.map((ref) => resolveRef(ref, prev, doc));
  const refusal = worstRefusal(matches);
  if (refusal) return fail(blockId, refusal);
  if (mode.strict && matches.some((m) => !CONFIDENT_IN_BULK.has(m.status))) return fail(blockId, "low-confidence");

  const refs = origin.refs.map((ref, i) => describeRef(i, ref, matches[i], doc, block.type));
  const before = { content: block.content, ...(origin.generatedHash ? { generatedHash: origin.generatedHash } : {}) };

  if (origin.method === "ai") {
    if (!edited && refs.every((r) => !r.changed)) return fail(blockId, "no-change");
    return {
      ok: true,
      kind: "ai",
      blockId,
      blockType: block.type,
      before,
      sources: origin.refs.map((ref, i) => ({
        refIndex: i,
        kind: ref.kind,
        ...(ref.kind === "title" ? {} : { blockId: matches[i].target?.blockId ?? ref.blockId }),
        text: sourceTextOf(ref, matches[i], doc),
      })),
      refs,
      needsConfirmation: edited || unknown,
    };
  }

  // method "rule", not a table
  if (origin.refs.length !== 1) return fail(blockId, "mapping-broken");
  const label = ruleLabel(block, origin.refs[0], matches[0], doc);
  if (!label.ok) return fail(blockId, label.reason);
  if (label.label === block.content && refs.every((r) => !r.changed)) return fail(blockId, "no-change");

  const generatedHash = contentHash(label.label);
  const nextOrigin: Origin = { ...structuredClone(origin), refs: refs.map((r) => structuredClone(r.next)), generatedHash };
  return {
    ok: true,
    kind: "rule",
    blockId,
    changes: { content: label.label, origin: nextOrigin },
    before,
    after: { content: label.label, generatedHash },
    refs,
    needsConfirmation: edited || unknown,
  };
}

/** The text of a source as it is now, for an AI update request. */
function sourceTextOf(ref: MatchRef, m: RefMatch, doc: Doc): string {
  const target = m.target;
  if (ref.kind === "title") return doc.title;
  if (!target) return "";
  if (ref.kind === "block") {
    const source = doc.blocks.find((b) => b.id === ref.blockId);
    return source ? sourceText(source) : "";
  }
  return target.text;
}

// ---------------------------------------------------------------------------
// Derived tables
// ---------------------------------------------------------------------------

interface TableContent {
  title?: unknown;
  columns: unknown[];
  rows: unknown[][];
  rowKeys: string[];
}

/** The table content when it still has the shape the mapping assumes (design §8.3), else null. */
function tableShape(block: ContentBlock, origin: Origin): TableContent | null {
  const content = block.content;
  if (typeof content !== "object" || content === null || Array.isArray(content)) return null;
  const t = content as { columns?: unknown; rows?: unknown; rowKeys?: unknown };
  if (!Array.isArray(t.columns) || !Array.isArray(t.rows)) return null;
  const columns = GRID_COLUMNS.length;
  if (origin.shape?.columns !== columns || t.columns.length !== columns) return null;
  if (!origin.rowRefs) return null;
  const keys = alignedRowKeys({ rows: t.rows, rowKeys: t.rowKeys });
  if (!keys) return null;
  if (!t.rows.every((r) => Array.isArray(r) && r.length === columns)) return null;
  return { ...(content as object), columns: t.columns, rows: t.rows as unknown[][], rowKeys: keys };
}

const ROW_PRIORITY: UpdateRefusal[] = ["missing", "unresolved", "low-confidence", "edited", "mapping-broken", "invalid-label"];

function planTable(block: ContentBlock, doc: Doc, mode: Mode, onlyRow?: string): BlockPlan {
  const blockId = block.id;
  const origin = block.origin as Origin;
  const table = tableShape(block, origin);
  const listRef = origin.refs[0];
  if (!table || origin.refs.length !== 1 || listRef.kind !== "block") return fail(blockId, "mapping-broken");
  const list = doc.blocks.find((b) => b.id === listRef.blockId);
  if (!list) return fail(blockId, "missing");

  const rowRefs = origin.rowRefs as RowRefs;
  const items = sourceItems(list);
  const prevList: ContentBlock = {
    ...list,
    content: table.rowKeys.flatMap((k) => (rowRefs[k] ? [rowRefs[k].text] : [])),
  };
  const prev: Doc = { title: doc.title, blocks: [prevList] };

  const nextRows = table.rows.map((r) => [...r]);
  const nextRowRefs: RowRefs = structuredClone(rowRefs);
  const rows: RowChange[] = [];
  const norm = (s: string) => s.trim();

  table.rowKeys.forEach((key, i) => {
    const before = table.rows[i].map(String);
    const ref = rowRefs[key];
    if (onlyRow !== undefined && key !== onlyRow) {
      rows.push({ key, action: "skipped", reason: "not-selected", before, after: before, edited: ref ? hashValue(table.rows[i]) !== ref.generatedHash : false });
      return;
    }
    if (!ref) {
      rows.push({ key, action: "skipped", reason: "unlinked", before, after: before, edited: false });
      return;
    }
    const edited = hashValue(table.rows[i]) !== ref.generatedHash;
    const itemRef: MatchRef = {
      kind: "item",
      blockId: list.id,
      text: ref.text,
      aligned: ref.aligned,
      ...(ref.occurrence ? { occurrence: ref.occurrence } : {}),
    };
    const m = resolveRef(itemRef, prev, doc);
    const skip = (reason: UpdateRefusal) => rows.push({ key, action: "skipped", reason, before, after: before, edited });
    if (!m.confident || !m.target) return skip(m.status === "missing" ? "missing" : "unresolved");

    const entry = m.target.text;
    const cells = gridRowCells(entry);
    if (!cells.ok) return skip("invalid-label");
    // The match can sit in another block than the list (a relocated row): index into that block's items.
    const targetItems = m.target.blockId === list.id ? items : sourceItems(doc.blocks.find((b) => b.id === m.target?.blockId) ?? list);
    const occurrence = m.target.itemIndex === undefined ? 0 : occurrenceAt(targetItems, m.target.itemIndex, norm);
    const same = entry === ref.text && entry === ref.aligned && (ref.occurrence ?? 0) === occurrence;
    const rowSame = JSON.stringify(cells.row) === JSON.stringify(before);
    if (same && rowSame) {
      rows.push({ key, action: "unchanged", before, after: before, edited });
      return;
    }
    if (mode.strict && !CONFIDENT_IN_BULK.has(m.status)) return skip("low-confidence");
    if (mode.strict && edited) return skip("edited");
    nextRows[i] = cells.row;
    nextRowRefs[key] = {
      ...(structuredClone(ref) as typeof ref),
      text: entry,
      aligned: entry,
      generatedHash: hashValue(cells.row),
    };
    if (occurrence > 0 || ref.occurrence !== undefined) nextRowRefs[key].occurrence = occurrence;
    rows.push({ key, action: "update", before, after: cells.row, edited });
  });

  const updated = rows.filter((r) => r.action === "update");
  if (updated.length === 0) {
    const skipped = new Set(rows.flatMap((r) => (r.action === "skipped" && r.reason && r.reason !== "unlinked" && r.reason !== "not-selected" ? [r.reason] : [])));
    const reason = ROW_PRIORITY.find((r) => skipped.has(r));
    return fail(blockId, reason ?? "no-change");
  }

  // The list ref follows the source only when every row is now in step: otherwise a skipped row
  // would lose its "source changed" status without being updated.
  const anySkipped = rows.some((r) => r.action === "skipped");
  const listHash = contentHash(list.content);
  const nextListRef: MatchRef = anySkipped ? listRef : { ...listRef, text: listHash, aligned: listHash };
  const refs: RefChange[] = [
    {
      index: 0,
      kind: "block",
      status: "exact",
      beforeText: listRef.text,
      afterText: nextListRef.text,
      changed: nextListRef !== listRef && JSON.stringify(nextListRef) !== JSON.stringify(listRef),
      next: nextListRef,
    },
  ];

  const content = { ...(structuredClone(block.content) as object), rows: nextRows } as ContentBlock["content"];
  // If a row is still edited after the update, the whole-content hash keeps the old value so the
  // block still reads as edited.
  const stillEdited = table.rowKeys.some((k, i) => {
    const r = nextRowRefs[k];
    return r !== undefined && hashValue(nextRows[i]) !== r.generatedHash;
  });
  const generatedHash = stillEdited && origin.generatedHash ? origin.generatedHash : contentHash(content);
  const nextOrigin: Origin = {
    ...structuredClone(origin),
    refs: [structuredClone(nextListRef)],
    rowRefs: nextRowRefs,
    generatedHash,
  };
  return {
    ok: true,
    kind: "rule",
    blockId,
    changes: { content, origin: nextOrigin },
    before: { content: block.content, ...(origin.generatedHash ? { generatedHash: origin.generatedHash } : {}) },
    after: { content, generatedHash },
    refs,
    rows,
    needsConfirmation: updated.some((r) => r.edited),
  };
}

// ---------------------------------------------------------------------------
// One row of an AI table with row links (kiroween R21)
// ---------------------------------------------------------------------------

/**
 * Updates one linked row of an AI table without the AI, when that is safe: the row's source block
 * changed in one passage (widened to whole words) and that old passage appears, exactly once, in a
 * cell of the row. Only that row changes. Every other row, the columns and the row keys stay as they
 * are. Otherwise the plan is refused with "needs-ai", and the caller asks the AI for the row.
 */
export function planAiRow(block: ContentBlock, doc: Doc, rowKey: string): BlockPlan {
  const blockId = block.id;
  const origin = block.origin as Origin;
  const table = block.content as { rows: string[][]; rowKeys: string[] };
  const keys = alignedRowKeys(table);
  const links = origin.rowSources;
  const index = keys ? keys.indexOf(rowKey) : -1;
  const link = links?.[rowKey];
  if (!keys || !links || index < 0 || !link) return fail(blockId, "mapping-broken");
  const target = doc.blocks.find((b) => b.id === link.blockId);
  if (!target) return fail(blockId, "missing");
  const now = sourceText(target);
  const passage = changedPassage(link.text, now);
  if (!passage) return fail(blockId, "no-change");
  const row = table.rows[index];
  const nextRow = carryPassageIntoRow(row, passage);
  if (!nextRow) return fail(blockId, "needs-ai");

  const edited = hashValue(row) !== link.generatedHash;
  const nextRows = table.rows.map((r, i) => (i === index ? nextRow : r));
  const content = { ...(structuredClone(block.content) as object), rows: nextRows } as ContentBlock["content"];
  const nextLinks = { ...structuredClone(links), [rowKey]: { ...structuredClone(link), text: now, generatedHash: hashValue(nextRow) } };
  // Another row still edited by hand keeps the table "edited": its old baseline stays.
  const otherEdited = keys.some((k, i) => i !== index && links[k] !== undefined && hashValue(table.rows[i]) !== links[k].generatedHash);
  const generatedHash = otherEdited && origin.generatedHash ? origin.generatedHash : contentHash(content);
  // The table-level reference to this block follows the source; references to other blocks stay.
  const refs: RefChange[] = origin.refs.map((ref, i) => {
    const follows = ref.kind === "block" && ref.blockId === link.blockId && (ref.aligned === link.text || ref.aligned === ref.text);
    const next = follows ? { ...ref, text: now, aligned: now } : ref;
    return { index: i, kind: ref.kind, status: "exact", beforeText: ref.text, afterText: next.text, changed: follows && ref.text !== now, next };
  });
  const nextOrigin: Origin = { ...structuredClone(origin), refs: refs.map((r) => structuredClone(r.next)), rowSources: nextLinks, generatedHash };
  const rows: RowChange[] = keys.map((key, i) => {
    const before = table.rows[i].map(String);
    if (i === index) return { key, action: "update", before, after: nextRow, edited };
    const l = links[key];
    return { key, action: "skipped", reason: "not-selected", before, after: before, edited: l ? hashValue(table.rows[i]) !== l.generatedHash : false };
  });
  return {
    ok: true,
    kind: "rule",
    blockId,
    changes: { content, origin: nextOrigin },
    before: { content: block.content, ...(origin.generatedHash ? { generatedHash: origin.generatedHash } : {}) },
    after: { content, generatedHash },
    refs,
    rows,
    needsConfirmation: edited,
    rowScoped: true,
  };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * What an explicit update of each listed block would do. Never writes. One entry per distinct id,
 * in the order given. A single-block update has no eligibility rules beyond the refusals listed in
 * `UpdateRefusal`; an edited block gets `needsConfirmation`.
 */
export function planUpdate(blockIds: readonly string[], doc: Doc, ctx: SyncContext = {}): BlockPlan[] {
  const out: BlockPlan[] = [];
  for (const id of new Set(blockIds)) {
    out.push(planBlock(doc.blocks.find((b) => b.id === id), id, doc, ctx, { strict: false }));
  }
  return out;
}

/**
 * The blocks "Update all unedited" would update in `view`: visible there, content equal to its
 * `generatedHash`, no pending draft, not `ai-new`, not detached, every ref matched by exact,
 * anchored or relocated (a similarity match is not enough). Derived tables are judged by row: edited
 * rows are left out of the plan, and a table with nothing left to update is skipped. Blocks the
 * view does not show are not considered. Blocks without an origin are not listed.
 */
export function planUpdateAllUnedited(doc: Doc, view: OwnerView, ctx: SyncContext = {}): UpdateAllResult {
  const plans: OkPlan[] = [];
  const skipped: UpdateAllResult["skipped"] = [];
  for (const block of doc.blocks) {
    if (!block.origin || !isVisibleIn(block, view)) continue;
    const plan = planBlock(block, block.id, doc, { ...ctx, view }, { strict: true });
    if (plan.ok) plans.push(plan);
    else skipped.push({ blockId: block.id, reason: plan.reason });
  }
  return { plans, skipped };
}
