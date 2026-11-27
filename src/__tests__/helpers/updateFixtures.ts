/**
 * Fixtures for the explicit-update tests (T6.7, T6.16, T6.20). Derived blocks come from the real
 * Mind Map and Grid extractors, so the origins, row keys and hashes are the ones the app writes.
 */
import type { OmniDocument } from "@shared/document";
import type { ContentBlock } from "../../core/document/types";
import { derivedTableInfo } from "../../core/views/derivedRows";
import { extractGrid } from "../../core/views/extract/grid";
import { extractMindMap } from "../../core/views/extract/mindmap";
import { linkStatus } from "../../core/views/linkStatus";

type Ops = { changeSet: { operations: Array<{ op: string; block?: ContentBlock }> } };
const added = (r: Ops) => r.changeSet.operations.flatMap((op) => (op.op === "addBlock" && op.block ? [op.block] : []));

export const TERMS = ["Stomata", "Xylem", "Phloem", "Cuticle"];
export const termEntry = (i: number, suffix = "") => `${TERMS[i]}: pores and tubes number ${i + 1}${suffix}`;
export const listItem = (i: number, suffix = "") => `Step ${TERMS[i].toLowerCase()} runs in plants number ${i + 1}${suffix}`;

/** A document with list sources and everything derived from them (Mind Map nodes and one Grid table). */
export function makeDerivedDoc(nItems = 2, nTerms = 3): OmniDocument {
  const src = {
    id: "doc-1",
    title: "Plants",
    schemaVersion: 1,
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
    relationships: [],
    views: {},
    blocks: [
      { id: "h1", type: "heading", level: 1, content: "Photosynthesis" },
      { id: "L1", type: "list", content: Array.from({ length: nItems }, (_, i) => listItem(i)) },
      { id: "h3", type: "heading", level: 2, content: "Glossary" },
      { id: "G1", type: "list", content: Array.from({ length: nTerms }, (_, i) => termEntry(i)) },
    ],
  } as unknown as OmniDocument;
  return { ...src, blocks: [...src.blocks, ...added(extractMindMap(src)), ...added(extractGrid(src))] };
}

export const tableOf = (d: OmniDocument) => d.blocks.find((b) => b.type === "table" && b.origin)!;
export const nodesOf = (d: OmniDocument) => d.blocks.filter((b) => b.type === "concept" && b.origin);
export const rowKeysOf = (d: OmniDocument) => (tableOf(d).content as { rowKeys: string[] }).rowKeys;

export const mapBlock = (d: OmniDocument, id: string, fn: (b: ContentBlock) => ContentBlock): OmniDocument => ({
  ...d,
  blocks: d.blocks.map((b) => (b.id === id ? fn(b) : b)),
});

/** Change a source list item (the whole list is rewritten). */
export const changeSourceItem = (d: OmniDocument, listId: string, index: number, text: string): OmniDocument =>
  mapBlock(d, listId, (b) => ({ ...b, content: (b.content as string[]).map((x, i) => (i === index ? text : x)) }) as ContentBlock);

/** The user types into one row's cell. */
export const editRowCell = (d: OmniDocument, rowIndex: number, cell: number, text: string): OmniDocument =>
  mapBlock(d, tableOf(d).id, (b) => {
    const t = b.content as { rows: string[][] };
    return { ...b, content: { ...t, rows: t.rows.map((r, i) => (i === rowIndex ? r.map((c, j) => (j === cell ? text : c)) : r)) } } as ContentBlock;
  });

/** Every status the views would show, computed from the document alone. */
export function statusesOf(d: OmniDocument) {
  return d.blocks.flatMap((b) => {
    if (!b.origin) return [];
    return [{ id: b.id, status: linkStatus(b, d), rows: derivedTableInfo(b, d) }];
  });
}

/** The document without `updatedAt`, which the store sets on every save (an undo restores content, not the save time). */
export const withoutStamp = (d: OmniDocument): Omit<OmniDocument, "updatedAt"> => {
  const rest: Partial<OmniDocument> = { ...d };
  delete rest.updatedAt;
  return rest as Omit<OmniDocument, "updatedAt">;
};
