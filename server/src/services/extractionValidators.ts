/**
 * Validators for blocks that an AI response adds to a view other than Text (design §6.3, §6.5).
 *
 *   V4  provenance   `resolveSources`   the model's `sources` become `origin`, filled from the document
 *   V5  support      `validateDerived`  words of a derived block against the sources it cites
 *   V6  structure    `validateDerived`  caps from EXTRACTION_LIMITS.size
 *   Limits           `validateDerived`  checkLabel, checkCell, checkHeader, checkCopy
 *
 * Pure: no I/O. The model never supplies `origin` or any ref text. It names a block and, optionally,
 * an exact list item or text span, and the server reads the text from the request document. V7
 * (cross-owner links) runs in the pipeline.
 *
 * Which blocks: every added block that a view other than Text owns. In an `extract` or `convert`
 * response each one must cite sources (V4). In any other response a block with no sources is written
 * by the AI alone: it gets `method: "ai-new"` and a warning, and skips V4 and V5.
 */
import {
  EXTRACTION_LIMITS,
  appliesTo,
  checkCell,
  checkCopy,
  checkHeader,
  checkLabel,
  type LimitResult,
} from "../../../shared/assistant/limits";
import { checkSupport, SUPPORT_THRESHOLDS } from "../../../shared/assistant/support";
import type { ChangeSet, Intent, ModelOperation, ModelSource } from "../../../shared/assistant/changeSet";
import { MAX_ORIGIN_REFS, type SourceRefSchema } from "../../../shared/document/schema";
import { isSourceBlock, isSourceType } from "../../../shared/document/ownership";
import { toPlain } from "../../../shared/format/inline";
import { hashValue } from "../../../src/core/document/hash";
import type { ContentBlock, OmniDocument } from "../../../src/core/document/types";
import { contentHash } from "../../../src/core/views/linkStatus";
import { planUpdate, type AiUpdatePlan, type UpdateRefusal } from "../../../src/core/views/sync";
import { nameKey, sceneHeadingTexts } from "./sceneScript";
import type { z } from "zod";

type SourceRef = z.infer<typeof SourceRefSchema>;
type Doc = Pick<OmniDocument, "title" | "blocks" | "relationships">;

export const AI_NEW_WARNING = "AI-written, not from your text";
/** Intents in which every added view block must cite its sources. */
const SOURCED_INTENTS: ReadonlySet<Intent | undefined> = new Set<Intent | undefined>(["extract", "convert"]);
const MAX_LISTED = 6;

// ---------------------------------------------------------------------------------------------
// Small private helpers
// ---------------------------------------------------------------------------------------------

function stringLeaves(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) stringLeaves(v, out);
  else if (value && typeof value === "object") {
    for (const key of Object.keys(value).sort()) stringLeaves((value as Record<string, unknown>)[key], out);
  }
  return out;
}

/** The items of a source block: one per line of a string, or every string inside other content. */
function itemsOf(block: Pick<ContentBlock, "content">): string[] {
  return typeof block.content === "string" ? block.content.split(/\r?\n/) : stringLeaves(block.content);
}

function shorten(text: string, max = 60): string {
  const plain = toPlain(text).replace(/\s+/g, " ").trim();
  return plain.length > max ? `${plain.slice(0, max - 3)}...` : plain;
}

function listed(items: readonly string[]): string {
  const shown = items.slice(0, MAX_LISTED).join("; ");
  return items.length > MAX_LISTED ? `${shown}; and ${items.length - MAX_LISTED} more` : shown;
}

function percent(ratio: number): string {
  return `${Math.round(ratio * 100)}%`;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

const cellText = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));

/** Headers and rows of a table block's content, read leniently (the same shapes the table utilities accept). */
function tableParts(content: ContentBlock["content"]): { headers: string[]; rows: string[][] } {
  if (!isRecord(content)) return { headers: [], rows: [] };
  const rawHeaders = content.columns ?? content.headers;
  const rawRows = content.rows ?? content.data;
  const headers = Array.isArray(rawHeaders) ? rawHeaders.map(cellText) : [];
  const rows = Array.isArray(rawRows)
    ? rawRows.map((row) => (Array.isArray(row) ? row.map(cellText) : isRecord(row) ? Object.values(row).map(cellText) : [cellText(row)]))
    : [];
  return { headers, rows };
}

// ---------------------------------------------------------------------------------------------
// V4: provenance
// ---------------------------------------------------------------------------------------------

/** What a block cites, kept beside the block id for the support and copy checks. */
export type CitedTexts = { support: string[]; copy: string[] };

export type SourceResolution = {
  /** The operations with `sources` replaced by `origin` on every added view block. */
  operations: ModelOperation[];
  /** V4 failures, in plain language. Empty when provenance is acceptable. */
  errors: string[];
  warnings: string[];
  /** Added block id to the texts it cites. Blocks written by the AI alone (ai-new) have no entry. */
  cited: Map<string, CitedTexts>;
};

/**
 * The model's block type has no `origin` (the model never writes it), but the operations that
 * follow carry it into the Change_Set, so the server sets it here.
 */
function withOrigin(
  op: Extract<ModelOperation, { op: "addBlock" }>,
  block: Omit<Extract<ModelOperation, { op: "addBlock" }>["block"], "sources">,
  origin: { method: "ai" | "ai-new"; refs: SourceRef[] },
): ModelOperation {
  // The generated-content baseline of an AI block is set here, on the server, from the content as added.
  const stored = origin.method === "ai" ? { ...origin, generatedHash: hashValue(block.content) } : origin;
  return { ...op, block: { ...block, origin: stored } } as ModelOperation;
}

function describeSource(s: ModelSource): string {
  return s.title ? "the document title" : `block "${s.blockId ?? ""}"`;
}

/**
 * V4. Converts the model's `sources` of each added view block into `origin` (method `ai`), with
 * `text` and `aligned` read from the document. A source must name an existing original text block
 * (or the title), may not name a block added by the same response, and its `itemText` or `spanText`
 * must occur exactly in that block. At most MAX_ORIGIN_REFS sources are allowed.
 */
/**
 * For a table: drops duplicate sources, and a source that names a heading block (no itemText or
 * spanText) when another source names a non-heading block of that heading's section. Returns the
 * dropped headings' text so it still counts as cited text. Other sources are kept, in order.
 */
export { nameKey };

export function collapseHeadingSources(sources: readonly ModelSource[], document: Doc): { kept: ModelSource[]; headingTexts: string[] } {
  const sectionOf = new Map<string, string>();
  let heading: string | undefined;
  for (const b of document.blocks) {
    if (!isSourceBlock(b)) continue;
    if (b.type === "heading") heading = b.id;
    else if (heading) sectionOf.set(b.id, heading);
  }
  const byId = new Map(document.blocks.map((b) => [b.id, b]));
  const seen = new Set<string>();
  const unique = sources.filter((s) => {
    const key = JSON.stringify(s);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const bodyHeadings = new Set(unique.flatMap((s) => (s.blockId && byId.get(s.blockId)?.type !== "heading" && sectionOf.has(s.blockId) ? [sectionOf.get(s.blockId)!] : [])));
  const headingTexts: string[] = [];
  const kept = unique.filter((s) => {
    const b = s.blockId ? byId.get(s.blockId) : undefined;
    const whole = s.itemText === undefined && s.spanText === undefined && !s.title;
    if (b?.type === "heading" && whole && bodyHeadings.has(b.id)) {
      headingTexts.push(itemsOf(b).join("\n"));
      return false;
    }
    return true;
  });
  return { kept, headingTexts };
}

export function resolveSources(
  operations: readonly ModelOperation[],
  document: Doc,
  intent: Intent | undefined,
): SourceResolution {
  const blocks = new Map(document.blocks.map((b) => [b.id, b]));
  const added = new Set<string>();
  for (const op of operations) if (op.op === "addBlock") added.add(op.block.id);
  const sourced = SOURCED_INTENTS.has(intent);

  const errors: string[] = [];
  const cited = new Map<string, CitedTexts>();
  let usedAiNew = false;

  const out = operations.map((op): ModelOperation => {
    if (op.op !== "addBlock") return op;
    const { sources, ...block } = op.block;
    if (isSourceType(block.type)) return { ...op, block };
    const name = `"${shorten(typeof block.content === "string" ? block.content : stringLeaves(block.content).join(" "), 40)}"`;

    if (!sources || sources.length === 0) {
      if (sourced) {
        errors.push(`The ${block.type} block ${name} has no "sources". Every block added in this answer must cite the original text it comes from.`);
        return { ...op, block };
      }
      usedAiNew = true;
      return withOrigin(op, block, { method: "ai-new", refs: [] });
    }

    // A table that cites a section heading together with a body block of the same section (the
    // heading and the paragraph of one scene) keeps only the body block as a source; the heading's
    // text still counts as cited text for the support checks. The limit below is unchanged.
    const collapsed = block.type === "table" ? collapseHeadingSources(sources, document) : { kept: sources, headingTexts: [] as string[] };
    if (collapsed.kept.length > MAX_ORIGIN_REFS) {
      errors.push(`The ${block.type} block ${name} cites ${collapsed.kept.length} sources; the limit is ${MAX_ORIGIN_REFS}. Cite the few blocks it really comes from.`);
      return { ...op, block };
    }

    const refs: SourceRef[] = [];
    const support: string[] = [];
    const copy: string[] = [];
    const seen = new Set<string>();
    const push = (ref: SourceRef) => {
      const key = JSON.stringify(ref);
      if (!seen.has(key)) {
        seen.add(key);
        refs.push(ref);
      }
    };
    let bad = false;
    const fail = (source: ModelSource, why: string) => {
      bad = true;
      errors.push(`The ${block.type} block ${name} cites ${describeSource(source)}, but ${why}`);
    };

    for (const source of collapsed.kept) {
      if (source.itemText !== undefined && source.spanText !== undefined) {
        fail(source, "it gives both itemText and spanText. Give only one.");
        continue;
      }
      if (source.title) {
        if (source.blockId) {
          fail(source, "it names both a block and the title. Give only one.");
          continue;
        }
        if (source.itemText !== undefined || source.spanText !== undefined) {
          fail(source, "itemText and spanText apply to blocks, not to the title.");
          continue;
        }
        push({ kind: "title", text: document.title, aligned: document.title });
        support.push(document.title);
        copy.push(document.title);
        continue;
      }
      const id = source.blockId;
      if (!id) {
        fail(source, "it names no block. Give a blockId of an original text block, or title: true.");
        continue;
      }
      if (added.has(id)) {
        fail(source, "that block is added by this same answer. Cite only original text blocks that already exist.");
        continue;
      }
      const target = blocks.get(id);
      if (!target) {
        fail(source, "no block with that id exists in the document.");
        continue;
      }
      if (!isSourceType(target.type)) {
        fail(source, `it is a ${target.type} block. Only original text (headings, paragraphs and lists) can be a source.`);
        continue;
      }
      const items = itemsOf(target);
      const whole = items.join("\n");
      if (source.itemText !== undefined) {
        const wanted = source.itemText.trim();
        const wantedPlain = toPlain(wanted);
        const index = wanted === "" ? -1 : items.findIndex((i) => i.trim() === wanted || toPlain(i.trim()) === wantedPlain);
        if (index < 0) {
          fail(source, `the itemText "${shorten(source.itemText)}" is not one of its items. Quote an item exactly.`);
          continue;
        }
        const text = items[index].trim();
        const occurrence = items.slice(0, index).filter((i) => i.trim() === text).length;
        push({ kind: "item", blockId: id, text, aligned: text, occurrence });
        support.push(text);
      } else if (source.spanText !== undefined) {
        if (source.spanText === "" || !whole.includes(source.spanText)) {
          fail(source, `the spanText "${shorten(source.spanText)}" does not occur in it. Quote the text exactly.`);
          continue;
        }
        push({ kind: "span", blockId: id, text: source.spanText, aligned: source.spanText, occurrence: 0 });
        support.push(whole);
      } else {
        push({ kind: "block", blockId: id, text: whole, aligned: whole });
        support.push(whole);
      }
      copy.push(...items.filter((i) => i.trim() !== ""));
    }

    if (bad) return { ...op, block };
    for (const text of collapsed.headingTexts) support.push(text);
    // A scene table: a Next Scene cell may name another scene, so every scene heading counts as cited text.
    if (block.type === "table") for (const text of sceneHeadingTexts(document)) support.push(text);
    cited.set(block.id, { support, copy });
    return withOrigin(op, block, { method: "ai", refs });
  });

  return { operations: out, errors, warnings: usedAiNew ? [AI_NEW_WARNING] : [], cited };
}

// ---------------------------------------------------------------------------------------------
// V5, V6 and the Limits checks
// ---------------------------------------------------------------------------------------------

export type DerivedValidation = { errors: string[]; warnings: string[] };

type AddedBlock = ContentBlock;

function addedViewBlocks(changeSet: ChangeSet): AddedBlock[] {
  const out: AddedBlock[] = [];
  for (const op of changeSet.operations) if (op.op === "addBlock" && appliesTo(op.block)) out.push(op.block as AddedBlock);
  return out;
}

/** V6. Structure caps from EXTRACTION_LIMITS.size. Mind Map depth counts links from a root (a root has depth 0). */
function structureIssues(changeSet: ChangeSet, document: Doc, blocks: readonly AddedBlock[]): string[] {
  const S = EXTRACTION_LIMITS.size;
  const issues: string[] = [];

  const concepts = blocks.filter((b) => b.type === "concept");
  if (concepts.length > S.mindMapNodes) {
    issues.push(`The Mind Map has ${concepts.length} new nodes; the limit is ${S.mindMapNodes}. Keep only the main ideas.`);
  }

  const parentOf = new Map<string, string>();
  const childCount = new Map<string, number>();
  const addedParents = new Set<string>();
  const link = (source: string, target: string) => {
    parentOf.set(target, source);
    childCount.set(source, (childCount.get(source) ?? 0) + 1);
  };
  for (const r of document.relationships) if (r.type === "parent-child") link(r.sourceBlockId, r.targetBlockId);
  for (const op of changeSet.operations) {
    if (op.op === "addRelationship" && op.relationship.type === "parent-child") {
      link(op.relationship.sourceBlockId, op.relationship.targetBlockId);
      addedParents.add(op.relationship.sourceBlockId);
    }
  }
  for (const parent of addedParents) {
    const n = childCount.get(parent) ?? 0;
    if (n > S.mindMapChildren) {
      issues.push(`A Mind Map node has ${n} children; the limit is ${S.mindMapChildren}. Group them under fewer branches.`);
      break;
    }
  }
  let deepest = 0;
  for (const c of concepts) {
    let depth = 0;
    const visited = new Set<string>([c.id]);
    for (let cur = parentOf.get(c.id); cur !== undefined && !visited.has(cur); cur = parentOf.get(cur)) {
      visited.add(cur);
      depth += 1;
    }
    deepest = Math.max(deepest, depth);
  }
  if (deepest > S.mindMapDepth) {
    issues.push(`The Mind Map is ${deepest} levels deep below its root; the limit is ${S.mindMapDepth}. Flatten the branches.`);
  }

  for (const t of blocks.filter((b) => b.type === "table")) {
    const { headers, rows } = tableParts(t.content);
    const columns = Math.max(headers.length, ...rows.map((r) => r.length), 0);
    if (rows.length > S.tableRows) issues.push(`The table has ${rows.length} rows; the limit is ${S.tableRows}.`);
    if (columns > S.tableColumns) issues.push(`The table has ${columns} columns; the limit is ${S.tableColumns}.`);
  }
  return issues;
}

/**
 * V5 support, V6 structure caps and the Limits checks, applied to the view blocks a Change_Set adds.
 * Run after `resolveSources` has put `origin` on them. A reject becomes an entry in `errors` (the
 * pipeline fails validation and retries with the message). A warn becomes an entry in `warnings`.
 */
export function validateDerived(input: {
  changeSet: ChangeSet;
  document: Doc;
  cited: ReadonlyMap<string, CitedTexts>;
}): DerivedValidation {
  const { changeSet, document, cited } = input;
  const blocks = addedViewBlocks(changeSet);
  const errors: string[] = [];
  const warnings: string[] = [];
  const warn = (label: string, message: string) => warnings.push(`${label}: ${message}`);

  // V5 support
  const lowSupport: string[] = [];
  for (const block of blocks) {
    const sources = cited.get(block.id);
    if (!sources) continue; // ai-new: nothing to compare with
    const candidates =
      block.type === "table" ? tableParts(block.content).rows.flat() : [stringLeaves(block.content).join(" ")];
    for (const candidate of candidates) {
      const result = checkSupport(candidate, sources.support);
      if (result.band === "pass") continue;
      const detail = `${percent(result.ratio)} of its words are in the cited text; not found: ${result.missing.slice(0, 5).join(", ")}`;
      if (result.band === "reject") {
        lowSupport.push(`"${shorten(candidate)}" (${detail})`);
      } else {
        warn(`"${shorten(candidate)}"`, `Paraphrased, check it against your text (${detail}).`);
      }
    }
  }
  if (lowSupport.length > 0) {
    errors.push(
      `Source support (fewer than ${percent(SUPPORT_THRESHOLDS.warn)} of the words are in the cited sources): ${listed(lowSupport)}. ` +
        `Use only wording and facts from the cited text, or cite the right source.`,
    );
  }

  // Character links (kiroween R8): a labelled "related" link between two new Mind Map nodes should be
  // stated by the text. A warning, shown on the proposal, when no paragraph mentions both names.
  const added = new Map(blocks.map((b) => [b.id, b]));
  const sourceTexts = document.blocks.filter((b) => isSourceBlock(b)).map((b) => itemsOf(b).join("\n").toLowerCase());
  for (const op of changeSet.operations) {
    if (op.op !== "addRelationship" || op.relationship.type !== "related" || !op.relationship.label) continue;
    const a = added.get(op.relationship.sourceBlockId);
    const b = added.get(op.relationship.targetBlockId);
    if (a?.type !== "concept" || b?.type !== "concept" || typeof a.content !== "string" || typeof b.content !== "string") continue;
    const nameA = nameKey(a.content);
    const nameB = nameKey(b.content);
    if (!nameA || !nameB || nameA === nameB) continue;
    if (!sourceTexts.some((t) => t.includes(nameA) && t.includes(nameB))) {
      warn(`"${shorten(a.content)}" ${op.relationship.label} "${shorten(b.content)}"`, "No paragraph of the text mentions both. Check this link before you apply it.");
    }
  }

  // V6 structure
  errors.push(...structureIssues(changeSet, document, blocks));

  // Limits (conciseness and copying)
  const limitErrors: string[] = [];
  for (const block of blocks) {
    const sources = cited.get(block.id)?.copy ?? [];
    // A reject (length or copy) wins over a warning. Copy is checked only against cited sources.
    const consider = (text: string, own: LimitResult, withCopy: boolean) => {
      const copy = withCopy ? checkCopy(text, sources) : own;
      const result = own.status === "reject" ? own : copy.status === "reject" ? copy : own;
      const label = shorten(text);
      if (result.status === "reject") limitErrors.push(`"${label}" ${result.reason}`);
      else if (result.status === "warn") warn(`"${label}"`, result.message);
    };
    if (block.type === "table") {
      const { headers, rows } = tableParts(block.content);
      for (const h of headers) consider(h, checkHeader(h), false);
      for (const cell of rows.flat()) consider(cell, checkCell(cell), true);
    } else {
      const text = stringLeaves(block.content).join(" ");
      consider(text, checkLabel(text), true);
    }
  }
  if (limitErrors.length > 0) {
    errors.push(`Too long or copied from the text: ${listed(limitErrors)}. Use short labels and cells in your own words.`);
  }

  return { errors, warnings };
}

// ---------------------------------------------------------------------------------------------
// Update intent (design §6.6, NR6.16)
// ---------------------------------------------------------------------------------------------

const REFUSAL_TEXT: Record<UpdateRefusal, string> = {
  "not-found": "no block with that id exists.",
  "not-derived": "it is not a derived block, so there is no source to update it from.",
  detached: "it is detached from its source.",
  "ai-new": "the AI wrote it without a source, so there is nothing to update it from.",
  "not-visible": "it is not shown in this view.",
  "pending-draft": "it has an unsaved edit. Finish or cancel the edit first.",
  unresolved: "its source cannot be found with confidence. Choose a source first.",
  missing: "its source is gone. Choose a source first.",
  edited: "it was edited.",
  "baseline-unknown": "it has no generated baseline.",
  "low-confidence": "its source was matched with low confidence.",
  "mapping-broken": "it no longer has the shape that updates assume.",
  "invalid-label": "the text it would get does not fit the limits.",
  "needs-ai": "the change cannot be carried into the row without the assistant.",
  "no-change": "it already matches its source text.",
};

export type UpdatePreparation = { ok: true; plans: AiUpdatePlan[] } | { ok: false; message: string };

/**
 * Checks the blocks the user asked to update BEFORE the model is called, with the same `planUpdate`
 * the client uses. Only blocks built by the AI (method `ai`) with sources that resolve are accepted.
 * Rule-built blocks are updated on the client, never by the model.
 */
export function prepareUpdate(document: Doc, updateBlockIds: readonly string[] | undefined): UpdatePreparation {
  if (!updateBlockIds || updateBlockIds.length === 0) {
    return { ok: false, message: "An update needs at least one block chosen by the user (updateBlockIds)." };
  }
  const problems: string[] = [];
  const plans: AiUpdatePlan[] = [];
  for (const plan of planUpdate(updateBlockIds, document)) {
    if (!plan.ok) problems.push(`Block "${plan.blockId}" cannot be updated: ${REFUSAL_TEXT[plan.reason]}`);
    else if (plan.kind !== "ai") problems.push(`Block "${plan.blockId}" was built by rules, so it is updated without AI.`);
    else plans.push(plan);
  }
  return problems.length > 0 ? { ok: false, message: problems.join(" ") } : { ok: true, plans };
}

export type UpdateValidation =
  | { ok: true; operations: ModelOperation[]; warnings: string[] }
  | { ok: false; errors: string[] };

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Same kind of content as before: a string stays a string, a table stays a table object. */
function sameShape(before: unknown, after: unknown): boolean {
  if (typeof before === "string") return typeof after === "string";
  if (Array.isArray(before)) return Array.isArray(after);
  return isRecord(before) && isRecord(after);
}

/**
 * Validates an `update` response. It accepts only `updateBlock` on a listed id that changes only
 * `content`, and never a source block. It then fills in the origin bookkeeping itself (refs read
 * from the document, method `ai`, `generatedHash` of the final content) and runs V5 and the Limits
 * checks on the new content. The model never writes `origin`. The stored `generatedHash` is only
 * ever applied when the Proposal is applied: a failed, stale or discarded Proposal changes nothing.
 */
export function validateUpdateResponse(input: {
  operations: readonly ModelOperation[];
  document: Doc;
  plans: readonly AiUpdatePlan[];
}): UpdateValidation {
  const { document, plans } = input;
  const byId = new Map(plans.map((p) => [p.blockId, p]));
  const blocks = new Map(document.blocks.map((b) => [b.id, b]));
  const errors: string[] = [];
  const seen = new Set<string>();
  const out: ModelOperation[] = [];
  const pseudo: ChangeSet["operations"] = [];
  const cited = new Map<string, CitedTexts>();
  const allowed = [...byId.keys()].join(", ");

  input.operations.forEach((op, i) => {
    if (op.op !== "updateBlock") {
      errors.push(`Operation ${i + 1} is "${op.op}". An update may only use updateBlock on the blocks the user chose (${allowed}).`);
      return;
    }
    const plan = byId.get(op.id);
    const block = blocks.get(op.id);
    if (!plan || !block) {
      errors.push(`Operation ${i + 1} changes block "${op.id}", which the user did not choose to update. Only these may change: ${allowed}.`);
      return;
    }
    if (isSourceBlock(block)) {
      errors.push(`Block "${op.id}" is original text. An update never changes original text.`);
      return;
    }
    if (seen.has(op.id)) {
      errors.push(`Block "${op.id}" is updated more than once. Give one updateBlock per block.`);
      return;
    }
    seen.add(op.id);

    const changes = op.changes as Record<string, unknown>;
    const other = Object.keys(changes).filter(
      // `origin` is ignored: the server writes it from the plan below, whatever the model sent.
      (k) => k !== "content" && k !== "origin" && changes[k] !== undefined && !sameJson(changes[k], (block as Record<string, unknown>)[k]),
    );
    if (other.length > 0) {
      errors.push(`Block "${op.id}": an update may change only "content", but the output also changes ${other.join(", ")}.`);
      return;
    }
    const content = changes.content as ContentBlock["content"] | undefined;
    if (content === undefined) {
      errors.push(`Block "${op.id}": the update has no new "content".`);
      return;
    }
    if (!sameShape(block.content, content)) {
      errors.push(`Block "${op.id}": the new content must have the same kind as the old content (${Array.isArray(block.content) ? "a list" : typeof block.content === "string" ? "text" : "a table"}).`);
      return;
    }

    const origin = block.origin;
    if (!origin) return; // not reachable: prepareUpdate accepts only derived blocks
    const nextOrigin = {
      ...structuredClone(origin),
      method: "ai" as const,
      refs: plan.refs.map((r) => structuredClone(r.next)) as SourceRef[],
      generatedHash: contentHash(content),
    };
    out.push({ ...op, changes: { content, origin: nextOrigin } } as unknown as ModelOperation);
    pseudo.push({ op: "addBlock", block: { id: block.id, type: block.type, content, origin: nextOrigin } } as ChangeSet["operations"][number]);
    const support = plan.sources.map((s) => s.text);
    cited.set(block.id, { support, copy: support.flatMap((t) => t.split(/\r?\n/)).filter((t) => t.trim() !== "") });
  });

  if (errors.length > 0) return { ok: false, errors };

  // V5 and the Limits checks on the new content. Structure (V6) is not touched by an update, so the
  // relationships are left out of the check.
  const quality = validateDerived({ changeSet: { operations: pseudo }, document: { ...document, relationships: [] }, cited });
  if (quality.errors.length > 0) return { ok: false, errors: quality.errors };
  return { ok: true, operations: out, warnings: quality.warnings };
}

/**
 * For a request that is not an update (plain chat, extract, convert): an `updateBlock` on a derived
 * block (built from a source, not detached), and likewise a `deleteBlock` or `moveBlock` on one, is
 * refused unless the user selected that block. A chat message such as "update the mind map" must
 * never rewrite, delete or move derived blocks (NR14.13, P21).
 */
export function findUnrequestedDerivedUpdates(
  operations: readonly ModelOperation[],
  document: Doc,
  selectedIds: readonly string[],
): string[] {
  const blocks = new Map(document.blocks.map((b) => [b.id, b]));
  const selected = new Set(selectedIds);
  const ids = new Set<string>();
  for (const op of operations) {
    if ((op.op !== "updateBlock" && op.op !== "deleteBlock" && op.op !== "moveBlock") || selected.has(op.id)) continue;
    const origin = blocks.get(op.id)?.origin;
    if (origin && !origin.detached && (origin.method === "rule" || origin.method === "ai")) ids.add(op.id);
  }
  return [...ids];
}
