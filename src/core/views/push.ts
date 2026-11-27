/**
 * Push to Text: write a derived block's edited label back to the source it came from (design §8.4).
 *
 * Pure: it reads the document and returns a plan. It never writes. The store action `pushToSource`
 * applies a plan, and only after the user confirmed the before and after text (NR4.3). This is the
 * only way a derived node changes Text.
 *
 * A push is allowed only when the source resolves exactly and the derivation is one to one and
 * reversible:
 *   - a heading label (the whole heading text), and the Mind Map root (the document title)
 *   - the term part of a "Term: description" list item, written back with the same delimiter
 *   - a whole list item whose label is the item text
 *   - a bold span of a paragraph
 *   - one row of a derived table (term and description), written back with `origin.delimiter`
 * It is refused for every lossy mapping: a label that was cut, several sources, AI-new or detached
 * blocks, a source that is missing, unclear or changed, a source with inline markers that the plain
 * label would drop, and a table whose row mapping is broken. Each refusal has a stable code.
 */
import { deriveLabel, hashText, splitTermDescription, toPlainText } from "@shared/assistant/extractHelpers";
import { hashValue } from "../document/hash";
import { isSourceBlock } from "../document/ownership";
import type { ContentBlock, OmniDocument } from "../document/types";
import { alignedRowKeys } from "../document/tableUtils";
import { contentHash, linkStatus, rowLinkStatuses, sourceItems, type LinkStatus } from "./linkStatus";
import { resolveRef } from "./matching";

type Origin = NonNullable<ContentBlock["origin"]>;
type SourceRef = Origin["refs"][number];
type PushDoc = Pick<OmniDocument, "title" | "blocks">;

export type PushRejectReason =
  | "block-not-found"
  | "not-derived"
  | "detached"
  | "ai-new"
  | "no-source"
  | "multiple-sources"
  | "source-missing"
  | "source-unclear"
  | "source-changed"
  | "unsupported-mapping"
  | "label-shortened"
  | "not-reversible"
  | "source-has-markers"
  | "delimiter-changed"
  | "mapping-broken"
  | "row-required"
  | "row-unlinked"
  | "invalid-text"
  | "nothing-to-push";

export interface PushSource {
  kind: "block" | "title";
  /** The source block. Absent for the title. */
  blockId?: string;
  /** Where the text is, in plain words. */
  location: string;
}

export interface PushEdit {
  /** The Text change: new content of one source block, or the new document title. */
  source: { kind: "block"; blockId: string; content: string | string[] } | { kind: "title"; title: string };
  /** Bookkeeping on the derived block: its origin, with the ref aligned to the new source text. */
  derived: { blockId: string; origin: Origin };
}

export type PushPlan =
  | { ok: true; source: PushSource; before: string; after: string; edit: PushEdit }
  | { ok: false; reason: PushRejectReason; message: string };

export type PushPlanOk = Extract<PushPlan, { ok: true }>;

export const PUSH_REJECT_MESSAGES: Record<PushRejectReason, string> = {
  "block-not-found": "This block no longer exists.",
  "not-derived": "This block was not made from the text, so there is nothing to update.",
  detached: "This block was detached from the text, so it cannot update it.",
  "ai-new": "The AI wrote this block without a source, so there is no text to update.",
  "no-source": "This block has no source in the text.",
  "multiple-sources": "This block was made from several parts of the text, so it cannot update one place.",
  "source-missing": "The source text is gone, so there is nothing to update.",
  "source-unclear": "The source text cannot be found with confidence, so nothing was updated.",
  "source-changed": "The source text changed after this block was made. Update the block from the text first.",
  "unsupported-mapping": "This block was not made one to one from a heading, list item or bold term, so it cannot update the text.",
  "label-shortened": "This label was shortened from the text, so putting it back would lose words.",
  "not-reversible": "This label was not made from the whole source text, so it cannot be written back.",
  "source-has-markers": "The source text has bold, italic or other markers that the plain label would drop.",
  "delimiter-changed": "The separator between the term and its description changed, so the row cannot be written back.",
  "mapping-broken": "The table no longer matches the list it was made from.",
  "row-required": "Choose a table row to update the text from.",
  "row-unlinked": "This row is not linked to a list item.",
  "invalid-text": "The new text must be one plain line without markers, extra spaces or the separator.",
  "nothing-to-push": "The text already matches this block.",
};

function reject(reason: PushRejectReason): PushPlan {
  return { ok: false, reason, message: PUSH_REJECT_MESSAGES[reason] };
}

const collapse = (s: string): string => s.replace(/\s+/g, " ").trim();
/** True when plain-text normalisation would drop something from the text (markers). */
const hasMarkers = (s: string): boolean => toPlainText(s) !== collapse(s);
const excerpt = (s: string, max = 50): string => {
  const t = collapse(s);
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/** The label a user typed must be one plain line that is already tidy. */
function newTextProblem(text: string, forbidden?: string): boolean {
  if (text === "" || text !== collapse(text) || hasMarkers(text)) return true;
  return forbidden !== undefined && text.includes(forbidden);
}

function statusReason(status: LinkStatus): PushRejectReason | null {
  switch (status) {
    case "in-sync":
    case "edited":
      return null;
    case "authored":
      return "not-derived";
    case "detached":
      return "detached";
    case "ai-new":
      return "ai-new";
    case "unresolved":
      return "source-unclear";
    case "missing":
      return "source-missing";
    default:
      return "source-changed";
  }
}

function replaceItem(block: ContentBlock, index: number, text: string): string | string[] {
  const content = block.content;
  if (Array.isArray(content)) return content.map((x, i) => (i === index ? text : x));
  return sourceItems(block).map((x, i) => (i === index ? text : x)).join("\n");
}

function withRef(origin: Origin, refIndex: number, text: string, generatedHash: string | undefined): Origin {
  const refs = origin.refs.map((r, i) => (i === refIndex ? ({ ...r, text, aligned: text } as SourceRef) : r));
  return { ...origin, refs, ...(generatedHash !== undefined && origin.generatedHash !== undefined ? { generatedHash } : {}) };
}

/**
 * Plan a push for derived block `blockId`. `opts.rowKey` names the row of a derived table.
 * Never writes and never mutates `doc`.
 */
export function pushPlan(blockId: string, doc: PushDoc, opts?: { rowKey?: string }): PushPlan {
  const block = doc.blocks.find((b) => b.id === blockId);
  if (!block) return reject("block-not-found");
  const origin = block.origin;
  if (!origin || isSourceBlock(block)) return reject("not-derived");
  if (origin.detached) return reject("detached");
  if (origin.method === "ai-new") return reject("ai-new");
  if (origin.refs.length === 0) return reject("no-source");
  if (block.type === "table") return planRow(block, origin, doc, opts?.rowKey);
  if (origin.refs.length > 1) return reject("multiple-sources");
  if (typeof block.content !== "string") return reject("unsupported-mapping");

  const bad = statusReason(linkStatus(block, doc));
  if (bad) return reject(bad);
  const generated = origin.generatedHash;
  if (!generated) return reject("not-reversible");

  const ref = origin.refs[0];
  const label = block.content;
  const match = resolveRef(ref, undefined, doc);
  if (!match.confident || match.status !== "exact" || !match.target) return reject("source-changed");
  const target = match.target;

  /** Whole-text mappings (heading, title): the label is the source text. */
  const whole = (sourceText: string): PushPlan | null => {
    const expected = deriveLabel(sourceText);
    if (expected.cut) return reject("label-shortened");
    if (hasMarkers(sourceText)) return reject("source-has-markers");
    if (expected.label !== collapse(sourceText) || hashText(expected.label) !== generated) return reject("not-reversible");
    return null;
  };

  if (ref.kind === "title") {
    const problem = whole(doc.title);
    if (problem) return problem;
    if (newTextProblem(label)) return reject("invalid-text");
    if (label === doc.title) return reject("nothing-to-push");
    return {
      ok: true,
      source: { kind: "title", location: "Document title" },
      before: doc.title,
      after: label,
      edit: {
        source: { kind: "title", title: label },
        derived: { blockId, origin: withRef(origin, 0, label, hashText(label)) },
      },
    };
  }

  const source = doc.blocks.find((b) => b.id === target.blockId);
  if (!source) return reject("source-missing");

  if (ref.kind === "block") {
    if (source.type !== "heading" || typeof source.content !== "string") return reject("unsupported-mapping");
    const problem = whole(source.content);
    if (problem) return problem;
    if (newTextProblem(label)) return reject("invalid-text");
    if (label === source.content) return reject("nothing-to-push");
    return {
      ok: true,
      source: { kind: "block", blockId: source.id, location: `Heading "${excerpt(source.content)}"` },
      before: source.content,
      after: label,
      edit: {
        source: { kind: "block", blockId: source.id, content: label },
        derived: { blockId, origin: withRef(origin, 0, hashText(label), hashText(label)) },
      },
    };
  }

  if (ref.kind === "span") {
    if (source.type !== "paragraph" || typeof source.content !== "string" || target.spanStart === undefined) {
      return reject("unsupported-mapping");
    }
    const span = target.text;
    if (hashText(span) !== generated) return reject(deriveLabel(span).cut ? "label-shortened" : "not-reversible");
    if (newTextProblem(label)) return reject("invalid-text");
    if (label === span) return reject("nothing-to-push");
    const start = target.spanStart;
    const content = source.content.slice(0, start) + label + source.content.slice(start + span.length);
    return {
      ok: true,
      source: { kind: "block", blockId: source.id, location: `Bold term in the paragraph "${excerpt(source.content)}"` },
      before: span,
      after: label,
      edit: {
        source: { kind: "block", blockId: source.id, content },
        derived: { blockId, origin: withRef(origin, 0, label, hashText(label)) },
      },
    };
  }

  // item
  if (source.type !== "list" || target.itemIndex === undefined) return reject("unsupported-mapping");
  const item = target.text;
  if (hasMarkers(item)) return reject("source-has-markers");
  const whole1 = collapse(item);
  const split = splitTermDescription(item);
  let after: string;
  if (hashText(whole1) === generated && deriveLabel(item).label === whole1) {
    if (newTextProblem(label)) return reject("invalid-text");
    after = label;
  } else if (split && hashText(split.term) === generated) {
    const delimiter = origin.delimiter ?? split.delimiter;
    if (delimiter !== split.delimiter) return reject("delimiter-changed");
    const head = split.term + delimiter;
    if (!item.startsWith(head)) return reject("not-reversible");
    if (newTextProblem(label, delimiter)) return reject("invalid-text");
    after = label + delimiter + item.slice(head.length);
  } else {
    return reject(deriveLabel(item).cut ? "label-shortened" : "not-reversible");
  }
  if (after === item) return reject("nothing-to-push");
  return {
    ok: true,
    source: { kind: "block", blockId: source.id, location: `List item ${target.itemIndex + 1}: "${excerpt(item)}"` },
    before: item,
    after,
    edit: {
      source: { kind: "block", blockId: source.id, content: replaceItem(source, target.itemIndex, after) },
      derived: { blockId, origin: withRef(origin, 0, after, hashText(label)) },
    },
  };
}

/** One row of a derived table: term and description cells back to one list item. */
function planRow(block: ContentBlock, origin: Origin, doc: PushDoc, rowKey: string | undefined): PushPlan {
  const content = block.content;
  if (typeof content !== "object" || content === null || Array.isArray(content)) return reject("mapping-broken");
  const table = content as { columns?: unknown; rows?: unknown; rowKeys?: unknown };
  if (!origin.rowRefs || !Array.isArray(table.rows) || !Array.isArray(table.columns)) return reject("mapping-broken");
  const keys = alignedRowKeys({ rows: table.rows, rowKeys: table.rowKeys });
  if (!keys || origin.shape?.columns !== table.columns.length || table.columns.length !== 2) return reject("mapping-broken");
  if (origin.refs.length !== 1 || origin.refs[0].kind !== "block") return reject("multiple-sources");
  if (rowKey === undefined) return reject("row-required");
  const index = keys.indexOf(rowKey);
  const rowRef = origin.rowRefs[rowKey];
  if (index < 0) return reject("mapping-broken");
  if (!rowRef) return reject("row-unlinked");

  const rowStatus = rowLinkStatuses(block, doc)?.[rowKey];
  if (!rowStatus) return reject("mapping-broken");
  const bad = statusReason(rowStatus);
  if (bad) return reject(bad);

  const listRef = origin.refs[0];
  const list = doc.blocks.find((b) => b.id === listRef.blockId);
  if (!list) return reject("source-missing");
  if (list.type !== "list") return reject("unsupported-mapping");
  const match = resolveRef(
    { kind: "item", blockId: list.id, text: rowRef.text, aligned: rowRef.aligned, occurrence: rowRef.occurrence },
    undefined,
    doc,
  );
  if (!match.confident || match.status !== "exact" || !match.target || match.target.itemIndex === undefined) {
    return reject("source-changed");
  }
  const item = match.target.text;
  const itemIndex = match.target.itemIndex;
  if (hasMarkers(item)) return reject("source-has-markers");

  const split = splitTermDescription(item);
  const expectedRow = split ? [split.term, split.description] : [collapse(item), ""];
  if (hashValue(expectedRow) !== rowRef.generatedHash) return reject("label-shortened");

  const row = (table.rows as unknown[])[index];
  if (!Array.isArray(row) || row.length !== 2 || !row.every((c) => typeof c === "string")) return reject("mapping-broken");
  const [term, description] = row as [string, string];

  let after: string;
  if (split) {
    if (origin.delimiter !== split.delimiter) return reject("delimiter-changed");
    if (newTextProblem(term, split.delimiter) || newTextProblem(description)) return reject("invalid-text");
    after = term + split.delimiter + description;
  } else {
    if (description !== "" || newTextProblem(term)) return reject("invalid-text");
    after = term;
  }
  if (after === collapse(item)) return reject("nothing-to-push");

  const newContent = replaceItem(list, itemIndex, after);
  const refreshBlockRef = listRef.text === listRef.aligned && listRef.aligned === contentHash(list.content);
  const refs = refreshBlockRef
    ? origin.refs.map((r, i) => (i === 0 ? ({ ...r, text: contentHash(newContent), aligned: contentHash(newContent) } as SourceRef) : r))
    : origin.refs;
  const newOrigin: Origin = {
    ...origin,
    refs,
    rowRefs: { ...origin.rowRefs, [rowKey]: { ...rowRef, text: after, aligned: after, generatedHash: hashValue(row) } },
  };
  return {
    ok: true,
    source: { kind: "block", blockId: list.id, location: `List item ${itemIndex + 1}: "${excerpt(item)}"` },
    before: item,
    after,
    edit: {
      source: { kind: "block", blockId: list.id, content: newContent },
      derived: { blockId: block.id, origin: newOrigin },
    },
  };
}
