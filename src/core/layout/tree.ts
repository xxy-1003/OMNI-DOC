// Pure left-to-right tidy tree layout for the Mind Map (design §10.3, NR10.1).
//
// No DOM, no store. Positions are top-left corners. The output depends only on the input, and
// ties are broken by document order (the order of `nodes`).
//
// Rules
// - Node ids are unique; a repeated id keeps its first entry.
// - Edges naming unknown ids and self edges are ignored.
// - A node has at most one parent: the first edge (in `edges` order) that names it as child wins.
//   An edge that would close a cycle is ignored too, so the result is always a forest.
// - Roots (no parent, at least one child) are stacked top to bottom. Nodes with no parent and no
//   child go in a side column to the right of the trees.
// - A collapsed node is laid out as a leaf. Its descendants get no position and are reported.

export interface TreeLayoutNode {
  id: string;
  /** Width hint. Falls back to `options.nodeWidth`. */
  width?: number;
  /** Height hint. Falls back to `options.nodeHeight`. */
  height?: number;
}

export interface TreeLayoutEdge {
  parentId: string;
  childId: string;
}

export interface TreeLayoutOptions {
  nodeWidth?: number;
  nodeHeight?: number;
  /** Horizontal gap between a column and the next one. */
  horizontalGap?: number;
  /** Vertical gap between siblings. */
  verticalGap?: number;
  /** Vertical gap between stacked root trees. Defaults to `verticalGap`. */
  rootGap?: number;
  /** Horizontal gap between the trees and the unconnected column. Defaults to `horizontalGap`. */
  columnGap?: number;
  /** Ids whose descendants are omitted from the output. */
  collapsedIds?: Iterable<string>;
}

export interface TreePosition {
  x: number;
  y: number;
}

export interface TreeLayoutResult {
  /** One entry per visible input node. */
  positions: Map<string, TreePosition>;
  /** Ids omitted because an ancestor is collapsed, in document order. */
  hiddenIds: string[];
  /** For each collapsed node that has children: how many descendants are hidden under it. */
  hiddenCounts: Map<string, number>;
  /** The accepted parent of each node that has one (after duplicate and cycle handling). */
  parents: Map<string, string>;
}

export const DEFAULT_TREE_OPTIONS = {
  nodeWidth: 140,
  nodeHeight: 44,
  horizontalGap: 60,
  verticalGap: 16,
} as const;

function size(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

function gap(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
}

export function layoutTree(
  nodes: readonly TreeLayoutNode[],
  edges: readonly TreeLayoutEdge[],
  options: TreeLayoutOptions = {}
): TreeLayoutResult {
  const defW = size(options.nodeWidth, DEFAULT_TREE_OPTIONS.nodeWidth);
  const defH = size(options.nodeHeight, DEFAULT_TREE_OPTIONS.nodeHeight);
  const hGap = gap(options.horizontalGap, DEFAULT_TREE_OPTIONS.horizontalGap);
  const vGap = gap(options.verticalGap, DEFAULT_TREE_OPTIONS.verticalGap);
  const rootGap = gap(options.rootGap, vGap);
  const colGap = gap(options.columnGap, hGap);
  const collapsed = new Set(options.collapsedIds ?? []);

  // Unique nodes in document order.
  const order = new Map<string, number>();
  const ids: string[] = [];
  const dims = new Map<string, { w: number; h: number }>();
  for (const n of nodes) {
    if (order.has(n.id)) continue;
    order.set(n.id, ids.length);
    ids.push(n.id);
    dims.set(n.id, { w: size(n.width, defW), h: size(n.height, defH) });
  }

  // Accepted parents: first edge wins, cycle-closing edges dropped.
  const parents = new Map<string, string>();
  for (const e of edges) {
    if (!order.has(e.parentId) || !order.has(e.childId)) continue;
    if (e.parentId === e.childId || parents.has(e.childId)) continue;
    let cursor: string | undefined = e.parentId;
    let closesCycle = false;
    // The accepted parents form a forest, so this walk is finite.
    while (cursor !== undefined) {
      if (cursor === e.childId) {
        closesCycle = true;
        break;
      }
      cursor = parents.get(cursor);
    }
    if (!closesCycle) parents.set(e.childId, e.parentId);
  }

  // Children lists in document order.
  const children = new Map<string, string[]>();
  for (const id of ids) {
    const p = parents.get(id);
    if (p === undefined) continue;
    const list = children.get(p);
    if (list) list.push(id);
    else children.set(p, [id]);
  }

  const roots: string[] = [];
  const loose: string[] = [];
  for (const id of ids) {
    if (parents.has(id)) continue;
    (children.has(id) ? roots : loose).push(id);
  }

  // Visible traversal (pre-order, iterative). Collapsed nodes are leaves.
  const hidden = new Set<string>();
  const hiddenCounts = new Map<string, number>();
  const visibleKids = new Map<string, string[]>();
  const depth = new Map<string, number>();
  const preorder: string[] = [];
  const stack: string[] = [];
  for (let i = roots.length - 1; i >= 0; i--) {
    depth.set(roots[i], 0);
    stack.push(roots[i]);
  }
  while (stack.length > 0) {
    const id = stack.pop() as string;
    preorder.push(id);
    const kids = children.get(id) ?? [];
    if (kids.length === 0) continue;
    if (collapsed.has(id)) {
      let count = 0;
      const sub = [...kids];
      while (sub.length > 0) {
        const d = sub.pop() as string;
        hidden.add(d);
        count++;
        for (const k of children.get(d) ?? []) sub.push(k);
      }
      hiddenCounts.set(id, count);
      continue;
    }
    visibleKids.set(id, kids);
    const d = (depth.get(id) ?? 0) + 1;
    for (let i = kids.length - 1; i >= 0; i--) {
      depth.set(kids[i], d);
      stack.push(kids[i]);
    }
  }

  // Column x per depth, from the widest node in each column.
  const colWidth: number[] = [];
  for (const id of preorder) {
    const d = depth.get(id) ?? 0;
    const w = dims.get(id)?.w ?? defW;
    colWidth[d] = Math.max(colWidth[d] ?? 0, w);
  }
  const colX: number[] = [];
  let right = 0;
  for (let d = 0; d < colWidth.length; d++) {
    colX[d] = right;
    right += colWidth[d] + hGap;
  }
  const treeRight = colWidth.length > 0 ? right - hGap : 0;

  // Subtree span heights (children before parents: reverse pre-order).
  const span = new Map<string, number>();
  const childrenTotal = new Map<string, number>();
  for (let i = preorder.length - 1; i >= 0; i--) {
    const id = preorder[i];
    const h = dims.get(id)?.h ?? defH;
    const kids = visibleKids.get(id);
    if (!kids) {
      span.set(id, h);
      continue;
    }
    let total = (kids.length - 1) * vGap;
    for (const k of kids) total += span.get(k) ?? 0;
    childrenTotal.set(id, total);
    span.set(id, Math.max(h, total));
  }

  // Assign positions. Each node is centred in its span; its children are centred on the node.
  const positions = new Map<string, TreePosition>();
  const top = new Map<string, number>();
  let cursor = 0;
  for (const r of roots) {
    top.set(r, cursor);
    cursor += (span.get(r) ?? 0) + rootGap;
  }
  for (const id of preorder) {
    const spanTop = top.get(id) ?? 0;
    const s = span.get(id) ?? 0;
    const h = dims.get(id)?.h ?? defH;
    positions.set(id, { x: colX[depth.get(id) ?? 0], y: spanTop + (s - h) / 2 });
    const kids = visibleKids.get(id);
    if (!kids) continue;
    let y = spanTop + (s - (childrenTotal.get(id) ?? 0)) / 2;
    for (const k of kids) {
      top.set(k, y);
      y += (span.get(k) ?? 0) + vGap;
    }
  }

  // Unconnected nodes: one column to the right of the trees.
  const looseX = roots.length > 0 ? treeRight + colGap : 0;
  let looseY = 0;
  for (const id of loose) {
    positions.set(id, { x: looseX, y: looseY });
    looseY += (dims.get(id)?.h ?? defH) + vGap;
  }

  return {
    positions,
    hiddenIds: ids.filter((id) => hidden.has(id)),
    hiddenCounts,
    parents,
  };
}
