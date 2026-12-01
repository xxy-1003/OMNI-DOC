/**
 * Row statuses of a derived table, for the Grid (design §8.3, T6.7). Pure: computed from the
 * document each time, never stored, and nothing here refreshes a row.
 *
 * A table is "mapping broken" when it no longer has the shape the rules assume: the stored
 * `origin.shape`, the column count, one row key per row, one list source, equal-length rows. A
 * broken table shows no row statuses and offers no row update (nothing is guessed). A row with no
 * `rowRef` (added by the user) is "unlinked" and has no status.
 */
import { alignedRowKeys } from "../document/tableUtils";
import type { ContentBlock, OmniDocument } from "../document/types";
import { GRID_COLUMNS } from "./extract/grid";
import { rowLinkStatuses, type LinkStatus } from "./linkStatus";
import { aiRowStatuses, isAiRowLinked } from "./aiRowLinks";

export interface DerivedRow {
  /** The row key, or null when the keys do not line up with the rows. */
  key: string | null;
  /** Null when the row is not linked to a list item, or the mapping is broken. */
  status: LinkStatus | null;
}

export interface DerivedTableInfo {
  mappingBroken: boolean;
  rows: DerivedRow[];
}

/** Null when the block is not a derived table with a row mapping (or it is detached). */
export function derivedTableInfo(block: ContentBlock, doc: Pick<OmniDocument, "title" | "blocks">): DerivedTableInfo | null {
  const origin = block.origin;
  // An AI table with validated row links (kiroween R21). Without them, or when the row keys no longer
  // line up, there is no row information and the table keeps its table-level behaviour.
  if (isAiRowLinked(block)) {
    const statuses = aiRowStatuses(block, doc) ?? {};
    const keys = alignedRowKeys(block.content as { rows: unknown[]; rowKeys?: unknown }) as string[];
    return { mappingBroken: false, rows: keys.map((key) => ({ key, status: statuses[key] ?? null })) };
  }
  if (block.type !== "table" || !origin || origin.detached || origin.method !== "rule" || !origin.rowRefs) return null;
  const content = block.content;
  if (typeof content !== "object" || content === null || Array.isArray(content)) return null;
  const t = content as { columns?: unknown; rows?: unknown; rowKeys?: unknown };
  if (!Array.isArray(t.rows)) return null;
  const rows = t.rows as unknown[];

  const keys = alignedRowKeys({ rows, rowKeys: t.rowKeys });
  const columns = GRID_COLUMNS.length;
  const broken =
    !keys ||
    !Array.isArray(t.columns) ||
    t.columns.length !== columns ||
    origin.shape?.columns !== columns ||
    origin.refs.length !== 1 ||
    origin.refs[0].kind !== "block" ||
    !rows.every((r) => Array.isArray(r) && r.length === columns);
  if (broken) return { mappingBroken: true, rows: rows.map(() => ({ key: null, status: null })) };

  const statuses = rowLinkStatuses(block, doc) ?? {};
  return { mappingBroken: false, rows: keys.map((key) => ({ key, status: statuses[key] ?? null })) };
}
