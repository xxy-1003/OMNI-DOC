// Pure Mind Map link routing (kiroween-demo-readiness design, "Mind Map sibling-link routing").
//
// The tree layout stacks siblings in one column. A link between two nodes of that column used to
// be drawn between their centres, so the line, its arrowhead and its label ran through the names
// of the nodes in between. Here such a link becomes a bracket on the right of the column: it leaves
// the source's right edge, runs to its own vertical lane, and enters the target's right edge. The
// label sits just right of the lane. Overlapping brackets get separate lanes (shortest span inside),
// so labels never overlap a node or each other.
//
// Only links are routed. Node positions, automatic or saved by the user, are never changed.
// Deterministic: the same input always gives the same output. No DOM, no store, no React.

export interface RouteNode {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RouteEdge {
  id: string;
  sourceId: string;
  targetId: string;
  label?: string;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Segment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface RoutedEdge {
  id: string;
  kind: "bracket" | "curve";
  path: string;
  /** Straight pieces of a bracket. Empty for a curve. */
  segments: Segment[];
  /** Vertical extent of a bracket (centre y of the two endpoints). */
  span?: { top: number; bottom: number };
  laneX?: number;
  label?: {
    x: number;
    y: number;
    anchor: "start" | "middle";
    box: Box;
  };
}

export interface RouteOptions {
  fontPx?: number;
}

export interface RouteResult {
  edges: Map<string, RoutedEdge>;
  /** Right-most and bottom-most coordinate used by any link or label. */
  extentX: number;
  extentY: number;
}

const GAP = 24; // from the right edge of the nodes in the band to the first lane
const LABEL_PAD = 6; // from a lane to its label
const LANE_SEP = 18; // between a label and the next lane out
const BARE_LANE_SEP = 14; // between lanes when the inner bracket has no label
const CORNER = 8;
const STEP = 4;
const PORT_STEP = 8; // between the connection points of brackets that meet the same node
const PORT_MARGIN = 10; // keep connection points this far inside the node's top and bottom

export function labelWidth(text: string, fontPx: number): number {
  return Math.ceil(text.length * 0.62 * fontPx + 8);
}

export function labelHeight(fontPx: number): number {
  return fontPx + 4;
}

function overlaps(a: Box, b: Box): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

function segmentBox(s: Segment): Box {
  const x = Math.min(s.x1, s.x2);
  const y = Math.min(s.y1, s.y2);
  // Give a line a 1 px half-thickness so a label never touches it.
  return { x: x - 1, y: y - 1, width: Math.abs(s.x2 - s.x1) + 2, height: Math.abs(s.y2 - s.y1) + 2 };
}

/** True when the two nodes share a column, so a centre-to-centre line would cross the column. */
export function sharesColumn(a: RouteNode, b: RouteNode): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width;
}

/** The curve used before this module, kept for links that do not share a column. */
function curvePath(src: RouteNode, tgt: RouteNode): string {
  if (tgt.x >= src.x + src.width) {
    const sx = src.x + src.width;
    const sy = src.y + src.height / 2;
    const tx = tgt.x;
    const ty = tgt.y + tgt.height / 2;
    const mx = (sx + tx) / 2;
    return `M ${sx} ${sy} C ${mx} ${sy}, ${mx} ${ty}, ${tx} ${ty}`;
  }
  const sx = src.x + src.width / 2;
  const sy = src.y + src.height / 2;
  const tx = tgt.x + tgt.width / 2;
  const ty = tgt.y + tgt.height / 2;
  const mx = (sx + tx) / 2;
  return `M ${sx} ${sy} Q ${mx} ${sy} ${tx} ${ty}`;
}

function bracketPath(sx: number, sy: number, lane: number, tx: number, ty: number): string {
  const dir = ty >= sy ? 1 : -1;
  const r = Math.max(0, Math.min(CORNER, Math.abs(ty - sy) / 2, lane - Math.max(sx, tx)));
  return [
    `M ${sx} ${sy}`,
    `H ${lane - r}`,
    `Q ${lane} ${sy} ${lane} ${sy + dir * r}`,
    `V ${ty - dir * r}`,
    `Q ${lane} ${ty} ${lane - r} ${ty}`,
    `H ${tx}`,
  ].join(" ");
}

interface Pending {
  edge: RouteEdge;
  src: RouteNode;
  tgt: RouteNode;
  top: number;
  bottom: number;
  labelW: number;
}

export function routeEdges(
  nodes: readonly RouteNode[],
  edges: readonly RouteEdge[],
  options: RouteOptions = {},
): RouteResult {
  const fontPx = options.fontPx ?? 12;
  const labelH = labelHeight(fontPx);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const result = new Map<string, RoutedEdge>();
  const brackets: Pending[] = [];

  for (const edge of edges) {
    const src = byId.get(edge.sourceId);
    const tgt = byId.get(edge.targetId);
    if (!src || !tgt || src.id === tgt.id) continue;
    if (sharesColumn(src, tgt)) {
      const sy = src.y + src.height / 2;
      const ty = tgt.y + tgt.height / 2;
      brackets.push({
        edge,
        src,
        tgt,
        top: Math.min(sy, ty),
        bottom: Math.max(sy, ty),
        labelW: edge.label ? labelWidth(edge.label, fontPx) : 0,
      });
    } else {
      const midX = (src.x + src.width / 2 + tgt.x + tgt.width / 2) / 2;
      const midY = (src.y + src.height / 2 + tgt.y + tgt.height / 2) / 2;
      const w = edge.label ? labelWidth(edge.label, fontPx) : 0;
      result.set(edge.id, {
        id: edge.id,
        kind: "curve",
        path: curvePath(src, tgt),
        segments: [],
        ...(edge.label
          ? { label: { x: midX, y: midY, anchor: "middle" as const, box: { x: midX - w / 2, y: midY - labelH / 2, width: w, height: labelH } } }
          : {}),
      });
    }
  }

  // 1. Lanes. Shortest span first, then id, so nested brackets stay inside outer ones.
  brackets.sort((a, b) => a.bottom - a.top - (b.bottom - b.top) || (a.edge.id < b.edge.id ? -1 : a.edge.id > b.edge.id ? 1 : 0));
  const lanes = new Map<string, number>();
  const placed: Pending[] = [];
  for (const b of brackets) {
    const bandTop = b.top - labelH;
    const bandBottom = b.bottom + labelH;
    let lane = Math.max(b.src.x + b.src.width, b.tgt.x + b.tgt.width);
    for (const n of nodes) {
      if (n.y < bandBottom && n.y + n.height > bandTop) lane = Math.max(lane, n.x + n.width);
    }
    lane += GAP;
    for (const f of placed) {
      if (f.top < b.bottom && b.top < f.bottom) {
        const fl = lanes.get(f.edge.id)!;
        lane = Math.max(lane, fl + (f.labelW > 0 ? LABEL_PAD + f.labelW + LANE_SEP : BARE_LANE_SEP));
      }
    }
    lanes.set(b.edge.id, lane);
    placed.push(b);
  }

  // 2. Connection points. Brackets that meet the same node get separate points on its right
  // edge, so their legs do not lie on top of each other. Ordered so legs do not cross near the
  // node: brackets going up take the upper points with the innermost lane highest; brackets
  // going down take the lower points with the innermost lane lowest.
  const ports = new Map<string, number>(); // key "edgeId:source" or "edgeId:target" -> y
  const ends = new Map<string, { key: string; up: boolean; lane: number; id: string }[]>();
  for (const b of brackets) {
    const lane = lanes.get(b.edge.id)!;
    const sc = b.src.y + b.src.height / 2;
    const tc = b.tgt.y + b.tgt.height / 2;
    const add = (node: RouteNode, key: string, up: boolean) => {
      const list = ends.get(node.id) ?? [];
      list.push({ key, up, lane, id: b.edge.id });
      ends.set(node.id, list);
    };
    add(b.src, `${b.edge.id}:source`, tc < sc);
    add(b.tgt, `${b.edge.id}:target`, sc < tc);
  }
  for (const [nodeId, list] of ends) {
    const node = byId.get(nodeId)!;
    const byLane = (a: { lane: number; id: string }, c: { lane: number; id: string }) => a.lane - c.lane || (a.id < c.id ? -1 : a.id > c.id ? 1 : 0);
    const ordered = [...list.filter((e) => e.up).sort(byLane), ...list.filter((e) => !e.up).sort(byLane).reverse()];
    const centre = node.y + node.height / 2;
    const room = Math.max(0, node.height / 2 - PORT_MARGIN);
    const step = ordered.length > 1 ? Math.min(PORT_STEP, (2 * room) / (ordered.length - 1)) : 0;
    ordered.forEach((e, k) => ports.set(e.key, centre + (k - (ordered.length - 1) / 2) * step));
  }

  // 3. Geometry of every bracket, so labels can avoid all of it.
  const geometry = new Map<string, Segment[]>();
  for (const b of brackets) {
    const lane = lanes.get(b.edge.id)!;
    const sx = b.src.x + b.src.width;
    const sy = ports.get(`${b.edge.id}:source`)!;
    const tx = b.tgt.x + b.tgt.width;
    const ty = ports.get(`${b.edge.id}:target`)!;
    b.top = Math.min(sy, ty);
    b.bottom = Math.max(sy, ty);
    geometry.set(b.edge.id, [
      { x1: sx, y1: sy, x2: lane, y2: sy },
      { x1: lane, y1: sy, x2: lane, y2: ty },
      { x1: lane, y1: ty, x2: tx, y2: ty },
    ]);
    result.set(b.edge.id, {
      id: b.edge.id,
      kind: "bracket",
      path: bracketPath(sx, sy, lane, tx, ty),
      segments: geometry.get(b.edge.id)!,
      span: { top: b.top, bottom: b.bottom },
      laneX: lane,
    });
  }

  // 4. Labels, in the same order. Start at the span midpoint and step outwards until the label
  // box is clear of every node, every other bracket line and every label already placed.
  const nodeBoxes: Box[] = nodes.map((n) => ({ x: n.x, y: n.y, width: n.width, height: n.height }));
  const labelBoxes: Box[] = [];
  for (const b of brackets) {
    if (!b.edge.label) continue;
    const routed = result.get(b.edge.id)!;
    const lane = lanes.get(b.edge.id)!;
    const x = lane + LABEL_PAD;
    const minC = b.top + 2 + labelH / 2;
    const maxC = b.bottom - 2 - labelH / 2;
    const mid = (b.top + b.bottom) / 2;
    const others: Box[] = [];
    for (const [id, segs] of geometry) if (id !== b.edge.id) for (const s of segs) others.push(segmentBox(s));
    const clear = (cy: number) => {
      const box = { x, y: cy - labelH / 2, width: b.labelW, height: labelH };
      return !nodeBoxes.some((n) => overlaps(box, n)) && !others.some((o) => overlaps(box, o)) && !labelBoxes.some((l) => overlaps(box, l));
    };
    let chosen = mid;
    if (minC <= maxC) {
      chosen = Math.min(Math.max(mid, minC), maxC);
      if (!clear(chosen)) {
        for (let k = 1; ; k++) {
          const up = mid - k * STEP;
          const down = mid + k * STEP;
          if (up < minC && down > maxC) break;
          if (up >= minC && clear(up)) { chosen = up; break; }
          if (down <= maxC && clear(down)) { chosen = down; break; }
        }
      }
    }
    const box = { x, y: chosen - labelH / 2, width: b.labelW, height: labelH };
    labelBoxes.push(box);
    routed.label = { x, y: chosen, anchor: "start", box };
  }

  let extentX = 0;
  let extentY = 0;
  for (const r of result.values()) {
    if (r.laneX !== undefined) extentX = Math.max(extentX, r.laneX + 1);
    for (const s of r.segments) extentY = Math.max(extentY, s.y1, s.y2);
    if (r.label) {
      extentX = Math.max(extentX, r.label.box.x + r.label.box.width);
      extentY = Math.max(extentY, r.label.box.y + r.label.box.height);
    }
  }
  return { edges: result, extentX, extentY };
}
