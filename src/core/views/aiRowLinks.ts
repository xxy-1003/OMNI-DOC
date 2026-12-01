/**
 * Row links for AI-built tables (kiroween-demo-readiness Requirement 21). Pure: no React, no store,
 * no network.
 *
 * A Gemini-built table is linked to the document as a whole (origin.refs). Here each row can also
 * get a link to the ONE source block it describes, for example the Scene 4 paragraph for the Scene 4
 * row. A link is made only when a deterministic check is sure: every row must match exactly one
 * section of the document, more strongly than any other, and no two rows may share a section.
 * Otherwise no row is linked and the table keeps its table-level behaviour.
 *
 * Links live in origin.rowSources, keyed by the row keys in content.rowKeys, so they follow their
 * rows through saving, reopening and reordering. Nothing here guesses a link afterwards.
 */
import { hashValue } from "../document/hash";
import { isSourceBlock } from "../document/ownership";
import { alignedRowKeys, isCanonicalTable, newRowKey, type CanonicalTable } from "../document/tableUtils";
import type { ContentBlock, OmniDocument } from "../document/types";
import { contentHash, sourceText, type LinkStatus } from "./linkStatus";

type Doc = Pick<OmniDocument, "title" | "blocks">;
type Origin = NonNullable<ContentBlock["origin"]>;
export type RowSources = NonNullable<Origin["rowSources"]>;

/** Least evidence (matched cells, plus the scene-number bonus) for a row to be linked. */
export const MIN_ROW_EVIDENCE = 2;
const MIN_CELL_LENGTH = 3;

const normalize = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\s+/g, " ")
    .trim();

interface Section {
  heading?: ContentBlock;
  /** Non-heading source blocks of the section, in document order. */
  blocks: ContentBlock[];
  text: string;
}

/** Each heading starts a section; following paragraphs and lists belong to it. Original text only. */
export function documentSections(doc: Doc): Section[] {
  const out: Section[] = [];
  let current: Section | null = null;
  for (const b of doc.blocks) {
    if (!isSourceBlock(b)) continue;
    if (b.type === "heading") {
      current = { heading: b, blocks: [], text: "" };
      out.push(current);
    } else {
      if (!current) {
        current = { blocks: [], text: "" };
        out.push(current);
      }
      current.blocks.push(b);
    }
  }
  for (const s of out) s.text = normalize([s.heading, ...s.blocks].filter(Boolean).map((b) => sourceText(b as ContentBlock)).join(" "));
  return out;
}

function cellsOf(row: readonly string[]): string[] {
  return [...new Set(row.map(normalize).filter((c) => c.length >= MIN_CELL_LENGTH))];
}

/** Evidence that `row` describes `section`: cells found in its text, plus 1 for a matching scene number. */
export function rowEvidence(row: readonly string[], section: Section): number {
  let n = cellsOf(row).filter((c) => section.text.includes(c)).length;
  const heading = section.heading ? normalize(sourceText(section.heading)) : "";
  const numbers = row.map((c) => normalize(c).match(/^(?:scene\s+)?(\d+)$/)?.[1]).filter((x): x is string => !!x);
  if (heading && numbers.some((num) => new RegExp(`^scene\\s+${num}\\b`).test(heading))) n += 1;
  return n;
}

/** The block of a section a row's link points at: the non-heading block with most matched cells. */
function targetOf(row: readonly string[], section: Section): ContentBlock | undefined {
  const cells = cellsOf(row);
  let best: ContentBlock | undefined;
  let bestScore = 0;
  for (const b of section.blocks) {
    const text = normalize(sourceText(b));
    const score = cells.filter((c) => text.includes(c)).length;
    if (score > bestScore) {
      best = b;
      bestScore = score;
    }
  }
  return best ?? section.heading;
}

/** The validated link of every row, or null when any row is unsure or two rows share a section. */
export function matchRowsToSources(rows: readonly (readonly string[])[], doc: Doc): ContentBlock[] | null {
  const sections = documentSections(doc);
  if (rows.length === 0 || sections.length === 0) return null;
  const chosen: number[] = [];
  for (const row of rows) {
    const scores = sections.map((s) => rowEvidence(row, s));
    const best = Math.max(...scores);
    const at = scores.indexOf(best);
    if (best < MIN_ROW_EVIDENCE || scores.filter((x) => x === best).length !== 1) return null;
    chosen.push(at);
  }
  if (new Set(chosen).size !== chosen.length) return null;
  const targets = rows.map((row, i) => targetOf(row, sections[chosen[i]]));
  if (targets.some((t) => !t) || new Set(targets.map((t) => t!.id)).size !== targets.length) return null;
  return targets as ContentBlock[];
}

/** Is this an AI table whose rows are linked, with one link per row key? */
export function isAiRowLinked(block: Pick<ContentBlock, "type" | "content" | "origin">): boolean {
  const origin = block.origin;
  if (block.type !== "table" || !origin || origin.method !== "ai" || origin.detached || !origin.rowSources) return false;
  if (!isCanonicalTable(block.content)) return false;
  const keys = alignedRowKeys(block.content as CanonicalTable);
  return !!keys && keys.some((k) => origin.rowSources?.[k]);
}

/**
 * Adds row links to an AI table that has none, when every row matches one distinct source block.
 * Returns the block unchanged otherwise. Cell text is never changed. Adds row keys when missing and
 * resets origin.generatedHash to the new content so the table does not read as edited.
 */
export function linkAiTableRows<B extends Pick<ContentBlock, "type" | "content" | "origin">>(block: B, doc: Doc): B {
  const origin = block.origin;
  if (block.type !== "table" || !origin || origin.method !== "ai" || origin.detached || origin.rowSources || origin.rowRefs) return block;
  if (!isCanonicalTable(block.content)) return block;
  const table = block.content as CanonicalTable;
  if (origin.generatedHash && origin.generatedHash !== contentHash(block.content)) return block; // edited: do not link
  const targets = matchRowsToSources(table.rows, doc);
  if (!targets) return block;
  const keys: string[] = alignedRowKeys(table) ? [...(table.rowKeys as string[])] : [];
  if (keys.length === 0) for (let i = 0; i < table.rows.length; i++) keys.push(newRowKey(keys));
  const rowSources: RowSources = {};
  table.rows.forEach((row, i) => {
    rowSources[keys[i]] = { blockId: targets[i].id, text: sourceText(targets[i]), generatedHash: hashValue(row) };
  });
  const content = { ...table, rowKeys: keys } as ContentBlock["content"];
  return { ...block, content, origin: { ...origin, rowSources, generatedHash: contentHash(content) } };
}

/** Status of each linked row, by row key. Null when the table is not an AI table with row links. */
export function aiRowStatuses(block: ContentBlock, doc: Doc): Record<string, LinkStatus> | null {
  if (!isAiRowLinked(block)) return null;
  const table = block.content as CanonicalTable;
  const keys = alignedRowKeys(table) as string[];
  const links = block.origin!.rowSources as RowSources;
  const out: Record<string, LinkStatus> = {};
  keys.forEach((key, i) => {
    const link = links[key];
    if (!link) return; // a row the user added: unlinked
    const target = doc.blocks.find((b) => b.id === link.blockId);
    const edited = hashValue(table.rows[i]) !== link.generatedHash;
    if (!target) out[key] = "missing";
    else if (sourceText(target) !== link.text) out[key] = edited ? "edited-and-source-changed" : "source-changed";
    else out[key] = edited ? "edited" : "in-sync";
  });
  return out;
}

/**
 * The one changed passage between two versions of a text, widened to whole words. Null when the
 * texts are equal. The common start and end of the two texts are left out.
 */
export function changedPassage(before: string, after: string): { before: string; after: string } | null {
  if (before === after) return null;
  let p = 0;
  while (p < before.length && p < after.length && before[p] === after[p]) p++;
  let s = 0;
  while (s < before.length - p && s < after.length - p && before[before.length - 1 - s] === after[after.length - 1 - s]) s++;
  let start = p;
  while (start > 0 && !/\s/.test(before[start - 1])) start--;
  let endBefore = before.length - s;
  while (endBefore < before.length && !/\s/.test(before[endBefore])) endBefore++;
  const endAfter = after.length - (before.length - endBefore);
  return { before: before.slice(start, endBefore), after: after.slice(start, endAfter) };
}

const MAX_PASSAGE = 200;

/**
 * Carries one changed source passage into a row: each cell that contains the old passage exactly
 * once gets the new one. Null when the passage is empty, too long, or in no cell (then the row needs
 * the AI). Other cells are never changed.
 */
export function carryPassageIntoRow(row: readonly string[], passage: { before: string; after: string }): string[] | null {
  if (passage.before.trim() === "" || passage.before.length > MAX_PASSAGE) return null;
  let changed = false;
  const next = row.map((cell) => {
    if (cell.split(passage.before).length - 1 !== 1) return cell;
    changed = true;
    return cell.replace(passage.before, () => passage.after);
  });
  return changed ? next : null;
}
/**
 * The AI fallback of "Update row" (kiroween R21): the assistant answers with the whole table; only the
 * target row is taken from that answer. Every other row, the columns, the row keys and any other
 * table field come from the table as it was, byte for byte. The target row is found in the answer by
 * its row key, never by position, so an answer that reorders, adds or drops other rows still yields
 * the right row. Refused, with nothing changed, when the answer has other columns, has no row keys
 * that line up with its rows, has no row with the target key or more than one, or leaves the row as
 * it is.
 */
export function restrictTableUpdateToRow(
  base: ContentBlock,
  answer: ContentBlock["content"],
  rowKey: string,
  doc: Doc,
): { ok: true; content: ContentBlock["content"]; origin: Origin } | { ok: false; reason: string } {
  if (!isAiRowLinked(base)) return { ok: false, reason: "the table has no row links" };
  const table = base.content as CanonicalTable;
  const keys = alignedRowKeys(table) as string[];
  const index = keys.indexOf(rowKey);
  const origin = base.origin as Origin;
  const links = origin.rowSources as RowSources;
  const link = links[rowKey];
  if (index < 0 || !link) return { ok: false, reason: "that row is not linked" };
  if (!isCanonicalTable(answer)) return { ok: false, reason: "the answer is not a table" };
  const next = answer as CanonicalTable;
  if (JSON.stringify(next.columns) !== JSON.stringify(table.columns)) {
    return { ok: false, reason: "the answer changed the table's columns, so the row could not be told apart" };
  }
  const answerKeys = (next as { rowKeys?: unknown }).rowKeys;
  if (!Array.isArray(answerKeys) || answerKeys.length !== next.rows.length || !answerKeys.every((k) => typeof k === "string")) {
    return { ok: false, reason: "the answer did not keep the row keys, so the row could not be identified" };
  }
  const at = answerKeys.flatMap((k, i) => (k === rowKey ? [i] : []));
  if (at.length === 0) return { ok: false, reason: "the answer has no row with this row's key" };
  if (at.length > 1) return { ok: false, reason: "the answer has more than one row with this row's key" };
  const row = next.rows[at[0]];
  if (JSON.stringify(row) === JSON.stringify(table.rows[index])) return { ok: false, reason: "the answer left this row as it was" };
  const target = doc.blocks.find((b) => b.id === link.blockId);
  if (!target) return { ok: false, reason: "the row's source is gone" };
  const now = sourceText(target);
  const rows = table.rows.map((r, i) => (i === index ? [...row] : r));
  const content = { ...(structuredClone(table) as object), rows } as ContentBlock["content"];
  const otherEdited = keys.some((k, i) => i !== index && links[k] !== undefined && hashValue(table.rows[i]) !== links[k].generatedHash);
  const generatedHash = otherEdited && origin.generatedHash ? origin.generatedHash : contentHash(content);
  const refs = origin.refs.map((ref) =>
    ref.kind === "block" && ref.blockId === link.blockId && (ref.aligned === link.text || ref.aligned === ref.text) ? { ...ref, text: now, aligned: now } : ref,
  );
  return {
    ok: true,
    content,
    origin: { ...structuredClone(origin), refs, rowSources: { ...structuredClone(links), [rowKey]: { ...link, text: now, generatedHash: hashValue(row) } }, generatedHash },
  };
}
