/**
 * Sheet tab actions (T7.2, design §10.1, NR9.1). A sheet is a table block that the Grid owns.
 *
 * Every action first flushes pending drafts, then goes through the normal store paths:
 * add = insertContentBlock, rename = commitBlockContent (updateContentBlock with the latest
 * content), delete = deleteContentBlock. Only blocks the Grid shows (visibleBlocksForView "grid")
 * can be renamed or deleted. A table owned by another view is never touched from here.
 */
import { isVisibleIn, visibleBlocksForView, type ContentBlock, type OmniDocument } from "../../core/document";
import { createTable, isCanonicalTable, tableHasData } from "../../core/document/tableUtils";
import { derivedBlocksOf } from "../../core/views";
import { useDocumentStore } from "../../store/documentStore";
import { flushPendingEdits } from "../shared/pendingEdits";
import { commitBlockContent } from "../text/draftCommit";

export type Sheet = { id: string; name: string; title: string | null };

export type SheetResult<T = object> = ({ ok: true } & T) | { ok: false; reason: string };

const store = () => useDocumentStore.getState();

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The stored title of a table block, or null when it has none (blank counts as none). */
export function sheetTitle(block: ContentBlock): string | null {
  if (!isRecord(block.content)) return null;
  const title = block.content.title;
  return typeof title === "string" && title.trim() !== "" ? title.trim() : null;
}

/** Name shown on the tab: `content.title`, else "Sheet n" (n counts from 1 in tab order). */
export function sheetName(block: ContentBlock, index: number): string {
  return sheetTitle(block) ?? `Sheet ${index + 1}`;
}

/** The tabs of a document: one per table block the Grid shows, in document order. */
export function listSheets(doc: OmniDocument): Sheet[] {
  return visibleBlocksForView(doc, "grid").map((block, index) => ({
    id: block.id,
    name: sheetName(block, index),
    title: sheetTitle(block),
  }));
}

function prepare(): string | null {
  const { failures } = flushPendingEdits();
  if (failures.length === 0) return null;
  const first = failures[0];
  return first instanceof Error && first.message ? first.message : "Your edit could not be saved.";
}

const gridBlock = (blockId: string): ContentBlock | null => {
  const block = store().document.blocks.find((b) => b.id === blockId);
  return block && block.type === "table" && isVisibleIn(block, "grid") ? block : null;
};

/** Add an empty sheet (a new table block the Grid owns), after `afterBlockId` or at the end. */
export function addSheet(afterBlockId?: string | null): SheetResult<{ id: string }> {
  const failed = prepare();
  if (failed) return { ok: false, reason: failed };
  const blocks = store().document.blocks;
  const after = afterBlockId ? blocks.findIndex((b) => b.id === afterBlockId) : -1;
  const index = after === -1 ? blocks.length : after + 1;
  const id = crypto.randomUUID();
  store()
    .insertContentBlock(index, { id, type: "table", content: createTable() })
    .catch(() => {});
  return store().document.blocks.some((b) => b.id === id)
    ? { ok: true, id }
    : { ok: false, reason: store().error ?? "The sheet could not be added." };
}

/** Rename a sheet. A blank name removes the title, so the tab shows "Sheet n" again. */
export function renameSheet(blockId: string, name: string): SheetResult {
  const failed = prepare();
  if (failed) return { ok: false, reason: failed };
  const block = gridBlock(blockId);
  if (!block || !isRecord(block.content)) return { ok: false, reason: "This sheet can't be renamed." };
  const title = name.trim().replace(/\s+/g, " ");
  if ((sheetTitle(block) ?? "") === title) return { ok: true };
  // Keep the key order, so only the title differs.
  const entries = Object.entries(block.content);
  const next =
    title === ""
      ? Object.fromEntries(entries.filter(([key]) => key !== "title"))
      : "title" in block.content
        ? Object.fromEntries(entries.map(([key, value]) => (key === "title" ? [key, title] : [key, value])))
        : { ...block.content, title };
  try {
    commitBlockContent(store().document.id, blockId, next);
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : "The sheet could not be renamed." };
  }
  return { ok: true };
}

/** The warning shown before a sheet is deleted. Always non-empty: deleting always asks. */
export function deleteWarning(doc: OmniDocument, block: ContentBlock, name: string): string {
  const links = doc.relationships.filter((r) => r.sourceBlockId === block.id || r.targetBlockId === block.id).length;
  const derived = derivedBlocksOf(block.id, doc).length;
  const notes: string[] = [];
  if (links > 0) notes.push(`It has ${links} connection(s) in the Mind Map / Flowchart, which will also be removed.`);
  if (derived > 0) {
    notes.push(`${derived} block(s) in other views were made from it. They are kept, and will show that their source is missing.`);
  }
  if (isCanonicalTable(block.content) ? tableHasData(block.content) : true) notes.push("Its table contains data.");
  return `Delete "${name}"?${notes.length > 0 ? `\n\n${notes.join("\n")}` : ""}`;
}

/**
 * Delete a sheet after `confirm` agrees. Returns `{ ok: true, deleted: false }` when the user
 * declines. Only a table the Grid owns can be deleted; anything else is refused.
 */
export function deleteSheet(
  blockId: string,
  confirm: (message: string) => boolean
): SheetResult<{ deleted: boolean }> {
  const failed = prepare();
  if (failed) return { ok: false, reason: failed };
  const doc = store().document;
  const block = gridBlock(blockId);
  if (!block) return { ok: false, reason: "This sheet can't be deleted here." };
  const index = visibleBlocksForView(doc, "grid").findIndex((b) => b.id === blockId);
  if (!confirm(deleteWarning(doc, block, sheetName(block, index)))) return { ok: true, deleted: false };
  store().deleteContentBlock(blockId).catch(() => {});
  return store().document.blocks.some((b) => b.id === blockId)
    ? { ok: false, reason: store().error ?? "The sheet could not be deleted." }
    : { ok: true, deleted: true };
}
