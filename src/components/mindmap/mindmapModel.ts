/**
 * Mind Map layout model without React (design 10.3, NR10).
 *
 * Positions come from the tree layout. A saved position wins only for a node the user dragged.
 */
import { layoutTree, type TreeLayoutResult } from "../../core/layout/tree";
import { toPlain, type InlineNode } from "../../core/format/inline";
import { formatLines } from "../../core/format/inlineLines";

export const MM_NODE_W = 150;
export const MM_NODE_H = 60;
export const MM_LABEL_LINES = 3;
export const MM_LABEL_CHARS = 20;

export interface MindMapPos {
  x: number;
  y: number;
}

export interface MindMapLayout {
  /** Position of every visible node (collapsed descendants are absent). */
  positions: Record<string, MindMapPos>;
  hiddenIds: Set<string>;
  hiddenCounts: Map<string, number>;
  /** Ids that have at least one child in the tree. */
  hasChildren: Set<string>;
  tree: TreeLayoutResult;
}

type SavedPositions = Record<string, { x: number; y: number }> | undefined;

export function computeMindMapLayout(
  nodeIds: readonly string[],
  parentChildEdges: ReadonlyArray<{ sourceBlockId: string; targetBlockId: string }>,
  saved: SavedPositions,
  collapsedIds: Iterable<string> = []
): MindMapLayout {
  const tree = layoutTree(
    nodeIds.map((id) => ({ id })),
    parentChildEdges.map((e) => ({ parentId: e.sourceBlockId, childId: e.targetBlockId })),
    {
      nodeWidth: MM_NODE_W,
      nodeHeight: MM_NODE_H,
      horizontalGap: 70,
      verticalGap: 18,
      rootGap: 36,
      collapsedIds,
    },
  );
  const positions: Record<string, MindMapPos> = {};
  for (const [id, p] of tree.positions) {
    const s = saved?.[id];
    positions[id] = s && Number.isFinite(s.x) && Number.isFinite(s.y) ? { x: s.x, y: s.y } : { x: p.x, y: p.y };
  }
  const hasChildren = new Set(tree.parents.values());
  return { positions, hiddenIds: new Set(tree.hiddenIds), hiddenCounts: tree.hiddenCounts, hasChildren, tree };
}

/**
 * Wraps a label to at most `maxLines` lines of about `maxChars` characters. Long words are split.
 * When the text does not fit, the last line ends with an ellipsis (the full text is on hover).
 */
export function wrapLabel(text: string, maxChars = MM_LABEL_CHARS, maxLines = MM_LABEL_LINES): string[] {
  const words = text.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const lines: string[] = [];
  let line = "";
  const flush = () => {
    if (line) lines.push(line);
    line = "";
  };
  for (let word of words) {
    while (word.length > maxChars) {
      flush();
      lines.push(word.slice(0, maxChars));
      word = word.slice(maxChars);
    }
    if (!line) line = word;
    else if (line.length + 1 + word.length <= maxChars) line += ` ${word}`;
    else {
      flush();
      line = word;
    }
  }
  flush();
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  const last = kept[maxLines - 1];
  kept[maxLines - 1] = `${last.length >= maxChars ? last.slice(0, maxChars - 1) : last}…`;
  return kept;
}

/**
 * Like `wrapLabel`, but takes the stored string. Wrapping and the ellipsis work on the plain text
 * (markers removed); each returned line keeps the formatting of the characters it shows.
 */
export function wrapFormattedLabel(stored: string, maxChars = MM_LABEL_CHARS, maxLines = MM_LABEL_LINES): InlineNode[][] {
  return formatLines(stored, wrapLabel(toPlain(stored), maxChars, maxLines));
}

/** Saved positions with the entries of the given nodes removed. Entries of other blocks are kept. */
export function withoutNodePositions<T>(saved: Record<string, T> | undefined, nodeIds: Iterable<string>): Record<string, T> {
  const drop = new Set(nodeIds);
  const out: Record<string, T> = {};
  for (const [id, p] of Object.entries(saved ?? {})) if (!drop.has(id)) out[id] = p;
  return out;
}
