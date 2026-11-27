/**
 * Grid extractor (design section 7, NR6.4, NR3.5).
 *
 * A list becomes a table when it has at least 2 items and at least 60 percent of them split into a
 * term and a description. Columns are Term and Description. The nearest earlier heading is the
 * table title. `rowKeys` and `origin.rowRefs` link each row to its list item; the table cites its
 * list through one `block` ref. Items without a delimiter keep the whole text as the term and
 * leave the description empty. At most 100 rows.
 *
 * Pure: it reads the document and returns a Change_Set that only adds table blocks. It adds no
 * relationship, never touches a source block, and skips a list that already has a derived table, so
 * running it again gives additions only. Every cell passes `checkCell`; a cell that does not fit is
 * shortened with `deriveLabel` (never adding a word) or its row is dropped and counted.
 */
import type { ChangeSet, Operation } from "@shared/assistant/changeSet";
import { deriveLabel, splitTermDescription, toPlainText } from "@shared/assistant/extractHelpers";
import { EXTRACTION_LIMITS, checkCell, checkCopy, checkHeader } from "@shared/assistant/limits";
import { hashValue } from "../../document/hash";
import { newRowKey } from "../../document/tableUtils";
import type { ContentBlock, OmniDocument } from "../../document/types";
import { contentHash, sourceItems } from "../linkStatus";
import type { ExtractionResult } from "./types";

export const GRID_COLUMNS = ["Term", "Description"] as const;
/** At least this share (in percent) of the items must split into term and description. */
export const MIN_SPLIT_PERCENT = 60;
export const MIN_LIST_ITEMS = 2;

type Origin = NonNullable<ContentBlock["origin"]>;
type RowRefs = NonNullable<Origin["rowRefs"]>;

type Doc = Pick<OmniDocument, "title" | "blocks">;

/** Does a derived table (any method, detached or not) already cite this list? */
function hasDerivedTable(doc: Doc, listId: string): boolean {
  return doc.blocks.some(
    (b) =>
      b.type === "table" &&
      b.origin?.refs.some((r) => r.kind !== "title" && r.blockId === listId) === true,
  );
}

/** The nearest heading before block `index`, as plain text, when it fits a table header. */
function headingBefore(doc: Doc, index: number): string | undefined {
  for (let i = index - 1; i >= 0; i--) {
    const b = doc.blocks[i];
    if (b.type !== "heading" || typeof b.content !== "string") continue;
    const text = toPlainText(b.content);
    if (text === "") continue;
    if (checkHeader(text).status !== "reject") return text;
    const cut = deriveLabel(text, { maxChars: EXTRACTION_LIMITS.header.hardChars }).label;
    return cut !== "" && checkHeader(cut).status !== "reject" ? cut : undefined;
  }
  return undefined;
}

/** A cell that passes `checkCell`, shortened with deriveLabel when needed. Null when impossible. */
function fitCell(text: string, source: string): { value: string; cut: boolean } | null {
  const passes = (t: string) => checkCell(t).status !== "reject" && checkCopy(t, [source]).status !== "reject";
  if (passes(text)) return { value: text, cut: false };
  // A cell that copies a long list item is shortened below the copy-prefix length (NR6.13).
  for (const maxWords of [EXTRACTION_LIMITS.label.hardWords, EXTRACTION_LIMITS.copy.minPrefixWords - 1]) {
    const { label } = deriveLabel(text, { maxWords, maxChars: EXTRACTION_LIMITS.cell.hardChars });
    if (label !== "" && passes(label)) return { value: label, cut: true };
  }
  return null;
}

export type GridRowCells =
  | { ok: true; row: string[]; cut: boolean }
  | { ok: false; failed: "term" | "description" };

/** The two cells the extractor builds for one list item. Shared with the explicit update (sync.ts). */
export function gridRowCells(entry: string): GridRowCells {
  const split = splitTermDescription(entry);
  const term = split ? split.term : toPlainText(entry);
  const description = split ? split.description : "";
  const fitTerm = fitCell(term, entry);
  const fitDescription = fitCell(description, entry);
  if (!fitTerm || !fitDescription) return { ok: false, failed: !fitTerm ? "term" : "description" };
  return { ok: true, row: [fitTerm.value, fitDescription.value], cut: fitTerm.cut || fitDescription.cut };
}

function uniqueId(base: string, used: Set<string>): string {
  let id = base;
  for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
  used.add(id);
  return id;
}

export function extractGrid(doc: OmniDocument): ExtractionResult {
  const warnings: string[] = [];
  const operations: Operation[] = [];
  const usedIds = new Set(doc.blocks.map((b) => b.id));
  let dropped = 0;
  let listsSeen = 0;
  let alreadyDerived = 0;
  let sourcesUsed = 0;

  doc.blocks.forEach((list, position) => {
    if (list.type !== "list") return;
    const items = sourceItems(list);
    if (items.every((i) => i.trim() === "")) return;
    listsSeen += 1;

    if (hasDerivedTable(doc, list.id)) {
      alreadyDerived += 1;
      return;
    }
    const entries = items.filter((i) => i.trim() !== "");
    const splits = entries.map((i) => splitTermDescription(i));
    const splitCount = splits.filter((s) => s !== null).length;
    if (entries.length < MIN_LIST_ITEMS || splitCount * 100 < MIN_SPLIT_PERCENT * entries.length) {
      return;
    }

    const seen = new Map<string, number>();
    const rows: string[][] = [];
    const rowKeys: string[] = [];
    const rowRefs: RowRefs = {};
    let listDropped = 0;
    let rowsOverCap = 0;
    entries.forEach((entry) => {
      const trimmed = entry.trim();
      const occurrence = seen.get(trimmed) ?? 0;
      seen.set(trimmed, occurrence + 1);

      const cells = gridRowCells(entry);
      if (!cells.ok) {
        listDropped += 1;
        warnings.push(`A list item was left out because its ${cells.failed} is too long for a table cell: "${trimmed.slice(0, 40)}".`);
        return;
      }
      if (rows.length >= EXTRACTION_LIMITS.size.tableRows) {
        rowsOverCap += 1;
        return;
      }
      if (cells.cut) {
        warnings.push(`A table cell was shortened to fit the limit: "${trimmed.slice(0, 40)}".`);
      }
      const row = cells.row;
      const key = newRowKey(rowKeys);
      rows.push(row);
      rowKeys.push(key);
      rowRefs[key] = { text: entry, aligned: entry, occurrence, generatedHash: hashValue(row) };
    });
    if (rowsOverCap > 0) {
      listDropped += rowsOverCap;
      warnings.push(`Only the first ${EXTRACTION_LIMITS.size.tableRows} list items were used; ${rowsOverCap} more were left out.`);
    }
    dropped += listDropped;
    if (rows.length < MIN_LIST_ITEMS) {
      warnings.push("A list was skipped because fewer than 2 rows fit the table limits.");
      return;
    }

    const title = headingBefore(doc, position);
    const content = { ...(title ? { title } : {}), columns: [...GRID_COLUMNS], rows, rowKeys };
    const listHash = contentHash(list.content);
    const delimiters = new Set(splits.flatMap((s) => (s ? [s.delimiter] : [])));
    const origin: Origin = {
      method: "rule",
      refs: [{ kind: "block", blockId: list.id, text: listHash, aligned: listHash }],
      generatedHash: contentHash(content),
      ...(delimiters.size === 1 ? { delimiter: [...delimiters][0] } : {}),
      shape: { columns: GRID_COLUMNS.length },
      rowRefs,
    };
    // Keep the new table right after its list (earlier additions shift the index).
    const index = position + 1 + operations.length;
    operations.push({
      op: "addBlock",
      block: { id: uniqueId(`grid-${list.id}`, usedIds), type: "table", content, origin },
      index,
    });
    sourcesUsed += 1;
  });

  const changeSet: ChangeSet = { operations };
  const stats = { sourcesUsed, blocksAdded: operations.length, relationshipsAdded: 0, dropped };
  if (operations.length > 0) return { view: "grid", changeSet, stats, warnings };

  let reason: string;
  if (listsSeen === 0) reason = "There are no lists in the text to turn into a table.";
  else if (alreadyDerived > 0) reason = "Every list that can become a table already has a table made from it.";
  else reason = "No list has items written as a term and a description (for example \"Term: description\"), so no table was made.";
  return { view: "grid", changeSet, stats, warnings, empty: { reason } };
}
