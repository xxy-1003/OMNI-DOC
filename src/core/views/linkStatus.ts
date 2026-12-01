/**
 * Link status of derived blocks: is this block still in step with the source it came from?
 *
 * Computed from the document each time and never stored. Pure: no React, no network.
 *
 * Each reference is compared with the source as it is now. A reference that still reads as it did
 * is in step. Otherwise `matching.ts` looks for where it points (the ref's own text is the previous
 * version): found with confidence is "source-changed", candidates without a confident match is
 * "unresolved", nothing is "missing". Nothing is stored or cached, so every edit, Change_Set apply
 * and undo is reflected the next time a view asks.
 */
import { hashValue } from "../document/hash";
import { resolveRef } from "./matching";
import { alignedRowKeys } from "../document/tableUtils";
import type { ContentBlock, OmniDocument } from "../document/types";

export type LinkStatus =
  | "authored" // no origin: the user (or the Text editor) wrote it
  | "detached" // the user cut the link
  | "ai-new" // written by the AI without a source
  | "in-sync"
  | "source-changed" // a source differs from what the block was made from
  | "edited" // the block's content was edited after it was made
  | "edited-and-source-changed"
  | "unresolved" // a source cannot be found with confidence, but there are candidates
  | "missing"; // a source block is gone, or nothing like the source text remains

type Origin = NonNullable<ContentBlock["origin"]>;
type SourceRef = Origin["refs"][number];

/** The hash stored as `origin.generatedHash` for a block's content. */
export function contentHash(content: ContentBlock["content"]): string {
  return hashValue(content);
}

/** The items of a block's content as text: list items, or the lines of a string. */
export function sourceItems(block: Pick<ContentBlock, "content">): string[] {
  const content = block.content;
  if (Array.isArray(content)) return content.filter((x): x is string => typeof x === "string");
  if (typeof content === "string") return content.split("\n");
  return [];
}

/** All the text of a block as one string. */
export function sourceText(block: Pick<ContentBlock, "content">): string {
  return sourceItems(block).join("\n");
}

type RefState = "ok" | "changed" | "unresolved" | "missing";
type StatusDoc = Pick<OmniDocument, "title" | "blocks">;

/** Plain-words labels for the statuses a view shows (badges, chips). Empty for statuses with no badge. */
export const LINK_STATUS_LABELS: Record<LinkStatus, string> = {
  authored: "",
  detached: "",
  "ai-new": "",
  "in-sync": "",
  "source-changed": "source changed",
  edited: "edited",
  "edited-and-source-changed": "edited, source changed",
  unresolved: "source unclear",
  missing: "source missing",
};

export function linkStatusLabel(status: LinkStatus): string {
  return LINK_STATUS_LABELS[status];
}

/**
 * Matching of a ref that no longer reads "ok". The ref's own text is the previous version: a block
 * holding the item texts that its refs remember is the `prev` document. Nothing is stored.
 */
function matchState(ref: SourceRef, siblings: readonly SourceRef[], doc: StatusDoc): RefState {
  if (ref.kind === "title") return "changed";
  const itemTexts = new Map<string, string[]>();
  for (const r of siblings) {
    if (r.kind !== "item") continue;
    const list = itemTexts.get(r.blockId) ?? [];
    if (!list.includes(r.text)) list.push(r.text);
    itemTexts.set(r.blockId, list);
  }
  const prevBlocks: ContentBlock[] = [];
  for (const [blockId, items] of itemTexts) {
    const current = doc.blocks.find((b) => b.id === blockId);
    if (current) prevBlocks.push({ ...current, content: items });
  }
  const m = resolveRef(ref, { title: doc.title, blocks: prevBlocks }, doc);
  if (m.confident) return "changed";
  return m.status === "unresolved" ? "unresolved" : "missing";
}

function refState(ref: SourceRef, siblings: readonly SourceRef[], doc: StatusDoc): RefState {
  if (ref.kind === "title") return doc.title === ref.aligned && ref.text === ref.aligned ? "ok" : "changed";
  const source = doc.blocks.find((b) => b.id === ref.blockId);
  if (source && ref.text === ref.aligned) {
    switch (ref.kind) {
      case "block":
        // Rule refs store the content hash; AI refs (server) store the block's full text.
        if (contentHash(source.content) === ref.aligned || sourceText(source) === ref.aligned) return "ok";
        break;
      case "item":
        if (sourceItems(source).includes(ref.aligned)) return "ok";
        break;
      case "span":
        if (sourceText(source).includes(ref.aligned)) return "ok";
        break;
    }
  }
  return matchState(ref, siblings, doc);
}

function combine(states: RefState[], edited: boolean): LinkStatus {
  if (states.includes("missing")) return "missing";
  if (states.includes("unresolved")) return "unresolved";
  const changed = states.includes("changed");
  if (changed && edited) return "edited-and-source-changed";
  if (changed) return "source-changed";
  return edited ? "edited" : "in-sync";
}

/**
 * "Baseline unknown": a rule or ai block with no `generatedHash` (older data). It is reported as not
 * edited, but it is not eligible for Update all, and a single-block update needs a second confirmation.
 */
export function hasUnknownBaseline(block: Pick<ContentBlock, "origin">): boolean {
  const origin = block.origin;
  return !!origin && (origin.method === "rule" || origin.method === "ai") && !origin.generatedHash;
}

/** Has the block's own content been edited since it was generated? False when the baseline is unknown. */
export function isContentEdited(block: Pick<ContentBlock, "content" | "origin">): boolean {
  const generated = block.origin?.generatedHash;
  return !!generated && contentHash(block.content) !== generated;
}

export function linkStatus(block: ContentBlock, doc: Pick<OmniDocument, "title" | "blocks">): LinkStatus {
  const origin = block.origin;
  if (!origin) return "authored";
  if (origin.detached) return "detached";
  if (origin.method === "ai-new") return "ai-new";
  return combine(origin.refs.map((ref) => refState(ref, origin.refs, doc)), isContentEdited(block));
}

/**
 * Status of each row of a derived table, by row key. Null when the table has no row mapping or its
 * keys do not line up with its rows: then no row is linked, and nothing is guessed.
 */
export function rowLinkStatuses(block: ContentBlock, doc: Pick<OmniDocument, "title" | "blocks">): Record<string, LinkStatus> | null {
  const origin = block.origin;
  if (block.type !== "table" || !origin?.rowRefs || origin.detached) return null;
  const content = block.content;
  if (typeof content !== "object" || content === null || Array.isArray(content)) return null;
  const table = content as { rows?: unknown; rowKeys?: unknown };
  if (!Array.isArray(table.rows)) return null;
  const keys = alignedRowKeys({ rows: table.rows, rowKeys: table.rowKeys });
  if (!keys) return null;

  const sourceBlocks = origin.refs.flatMap((r) => (r.kind === "title" ? [] : [doc.blocks.find((b) => b.id === r.blockId)]));
  const available = sourceBlocks.filter((b): b is ContentBlock => !!b);
  const out: Record<string, LinkStatus> = {};
  keys.forEach((key, index) => {
    const rowRef = origin.rowRefs?.[key];
    if (!rowRef) return;
    let state: RefState;
    if (available.length === 0) state = "missing";
    else if (rowRef.text === rowRef.aligned && available.some((b) => sourceItems(b).includes(rowRef.aligned))) state = "ok";
    else {
      const states = available.map((b) => matchState({ kind: "item", blockId: b.id, text: rowRef.text, aligned: rowRef.aligned }, [], doc));
      state = states.includes("changed") ? "changed" : states.includes("unresolved") ? "unresolved" : "missing";
    }
    const row = (table.rows as unknown[])[index];
    out[key] = combine([state], hashValue(row) !== rowRef.generatedHash);
  });
  return out;
}
