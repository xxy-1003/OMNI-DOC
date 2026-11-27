// Pure layered layout for the Flowchart view (design §10.4, NR10.1).
//
// Longest-path layering from start nodes. Loops are found by a depth-first search and their closing
// edges are flagged as back edges, so the remaining (forward) edges form a DAG and every forward edge
// points to a strictly later layer. No React, no store, no DOM. Same input gives the same output.

export type LayerNodeKind = "process" | "decision";

export interface LayerNodeInput {
  id: string;
  kind: LayerNodeKind;
  /** Optional size hints in px. */
  width?: number;
  height?: number;
}

export interface LayerEdgeInput {
  id?: string;
  source: string;
  target: string;
  type: "next" | "branch";
  label?: string;
}

export interface LayerOptions {
  layerGap?: number;
  nodeGap?: number;
  componentGap?: number;
  backEdgeMargin?: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface PlacedNode {
  id: string;
  kind: LayerNodeKind;
  layer: number;
  /** Position inside the layer, left to right. */
  order: number;
  component: number;
  /** Top-left corner. */
  x: number;
  y: number;
  width: number;
  height: number;
  isStart: boolean;
  isEnd: boolean;
}

export interface RoutedEdge {
  /** The input edge id, or `edge-<index>` when none was given. */
  id: string;
  source: string;
  target: string;
  type: "next" | "branch";
  label?: string;
  back: boolean;
  /** Position of this edge among the outgoing edges of its source (stable, input order). */
  branchOrder: number;
  points: Point[];
  labelPosition: Point;
}

export interface LayerLayout {
  nodes: PlacedNode[];
  edges: RoutedEdge[];
  startIds: string[];
  endIds: string[];
  layerCount: number;
  componentCount: number;
  width: number;
  height: number;
}

const DEFAULTS = {
  width: 160,
  processHeight: 48,
  decisionHeight: 60,
  layerGap: 70,
  nodeGap: 60,
  componentGap: 80,
  backEdgeMargin: 30,
};

function sizeOf(n: LayerNodeInput): { width: number; height: number } {
  const w = n.width !== undefined && Number.isFinite(n.width) && n.width > 0 ? n.width : DEFAULTS.width;
  const fallback = n.kind === "decision" ? DEFAULTS.decisionHeight : DEFAULTS.processHeight;
  const h = n.height !== undefined && Number.isFinite(n.height) && n.height > 0 ? n.height : fallback;
  return { width: w, height: h };
}

interface Edge {
  index: number;
  id: string;
  s: number;
  t: number;
  type: "next" | "branch";
  label?: string;
  branchOrder: number;
  back: boolean;
}

export function layoutLayers(
  inputNodes: readonly LayerNodeInput[],
  inputEdges: readonly LayerEdgeInput[],
  options: LayerOptions = {}
): LayerLayout {
  const layerGap = options.layerGap ?? DEFAULTS.layerGap;
  const nodeGap = options.nodeGap ?? DEFAULTS.nodeGap;
  const componentGap = options.componentGap ?? DEFAULTS.componentGap;
  const margin = options.backEdgeMargin ?? DEFAULTS.backEdgeMargin;

  // Every node once: a repeated id keeps its first entry.
  const nodes: LayerNodeInput[] = [];
  const indexOf = new Map<string, number>();
  for (const n of inputNodes) {
    if (indexOf.has(n.id)) continue;
    indexOf.set(n.id, nodes.length);
    nodes.push(n);
  }
  const N = nodes.length;

  // Edges with unknown endpoints are dropped.
  const edges: Edge[] = [];
  const outCount: number[] = new Array<number>(N).fill(0);
  inputEdges.forEach((e, i) => {
    const s = indexOf.get(e.source);
    const t = indexOf.get(e.target);
    if (s === undefined || t === undefined) return;
    edges.push({
      index: i,
      id: e.id ?? `edge-${i}`,
      s,
      t,
      type: e.type,
      label: e.label,
      branchOrder: outCount[s]++,
      back: false,
    });
  });

  const out: Edge[][] = nodes.map(() => []);
  const incomingNonSelf: number[] = new Array<number>(N).fill(0);
  for (const e of edges) {
    out[e.s].push(e);
    if (e.s !== e.t) incomingNonSelf[e.t]++;
  }

  // --- Back edges: iterative DFS, roots without incoming edges first, then the rest in input order.
  const color: number[] = new Array<number>(N).fill(0); // 0 new, 1 on stack, 2 done
  const roots: number[] = [];
  for (let i = 0; i < N; i++) if (incomingNonSelf[i] === 0) roots.push(i);
  for (let i = 0; i < N; i++) if (incomingNonSelf[i] !== 0) roots.push(i);
  for (const root of roots) {
    if (color[root] !== 0) continue;
    const stack: { node: number; next: number }[] = [{ node: root, next: 0 }];
    color[root] = 1;
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      if (top.next >= out[top.node].length) {
        color[top.node] = 2;
        stack.pop();
        continue;
      }
      const e = out[top.node][top.next++];
      if (color[e.t] === 1) {
        e.back = true;
      } else if (color[e.t] === 0) {
        color[e.t] = 1;
        stack.push({ node: e.t, next: 0 });
      }
    }
  }

  // --- Longest-path layers over forward edges (a DAG), Kahn order.
  const fwdIn: number[] = new Array<number>(N).fill(0);
  const hasOut: boolean[] = new Array<boolean>(N).fill(false);
  for (const e of edges) {
    hasOut[e.s] = true;
    if (!e.back) fwdIn[e.t]++;
  }
  const isStart = fwdIn.map((c) => c === 0);
  const layer: number[] = new Array<number>(N).fill(0);
  const remaining = fwdIn.slice();
  const queue: number[] = [];
  for (let i = 0; i < N; i++) if (remaining[i] === 0) queue.push(i);
  for (let q = 0; q < queue.length; q++) {
    const u = queue[q];
    for (const e of out[u]) {
      if (e.back) continue;
      if (layer[e.t] < layer[u] + 1) layer[e.t] = layer[u] + 1;
      if (--remaining[e.t] === 0) queue.push(e.t);
    }
  }

  // --- Components (undirected).
  const parent = nodes.map((_, i) => i);
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  for (const e of edges) {
    const a = find(e.s);
    const b = find(e.t);
    if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
  }
  const compIndex = new Map<number, number>();
  const compOf: number[] = new Array<number>(N).fill(0);
  const compMembers: number[][] = [];
  for (let i = 0; i < N; i++) {
    const r = find(i);
    let c = compIndex.get(r);
    if (c === undefined) {
      c = compMembers.length;
      compIndex.set(r, c);
      compMembers.push([]);
    }
    compOf[i] = c;
    compMembers[c].push(i);
  }

  // --- Order inside layers, per component, then coordinates.
  const placed: PlacedNode[] = new Array<PlacedNode>(N);
  const sizes = nodes.map(sizeOf);
  const rank: number[] = new Array<number>(N).fill(0);
  const fwdParents: { parent: number; branchOrder: number }[][] = nodes.map(() => []);
  for (const e of edges) if (!e.back) fwdParents[e.t].push({ parent: e.s, branchOrder: e.branchOrder });

  const compBox: { width: number; height: number }[] = [];
  const compLayout: {
    byLayer: number[][];
    layerY: number[];
    layerH: number[];
    layerW: number[];
    width: number;
    height: number;
  }[] = [];
  let rankCounter = 0;
  let maxLayer = -1;

  for (const members of compMembers) {
    let top = 0;
    for (const m of members) top = Math.max(top, layer[m]);
    maxLayer = Math.max(maxLayer, top);
    const byLayer: number[][] = Array.from({ length: top + 1 }, () => []);
    for (const m of members) byLayer[layer[m]].push(m);
    for (let l = 0; l <= top; l++) {
      const key = (n: number): [number, number] => {
        let best: [number, number] = [Infinity, Infinity];
        for (const p of fwdParents[n]) {
          const k: [number, number] = [rank[p.parent], p.branchOrder];
          if (k[0] < best[0] || (k[0] === best[0] && k[1] < best[1])) best = k;
        }
        return best;
      };
      byLayer[l].sort((a, b) => {
        const ka = key(a);
        const kb = key(b);
        return ka[0] - kb[0] || ka[1] - kb[1] || a - b;
      });
      for (const n of byLayer[l]) rank[n] = rankCounter++;
    }
    const layerH = byLayer.map((ids) => ids.reduce((m, n) => Math.max(m, sizes[n].height), 0));
    const layerW = byLayer.map(
      (ids) => ids.reduce((s, n) => s + sizes[n].width, 0) + Math.max(0, ids.length - 1) * nodeGap
    );
    const layerY: number[] = [];
    let y = 0;
    for (let l = 0; l <= top; l++) {
      layerY.push(y);
      y += layerH[l] + layerGap;
    }
    const height = Math.max(0, y - layerGap);
    const width = layerW.reduce((m, w) => Math.max(m, w), 0);
    compLayout.push({ byLayer, layerY, layerH, layerW, width, height });
    compBox.push({ width, height });
  }

  // Back edges leave on the right, so each component reserves room for them.
  const backCount = compMembers.map(() => 0);
  for (const e of edges) if (e.back) backCount[compOf[e.s]]++;

  let yCursor = 0;
  let totalWidth = 0;
  const compOffsetY: number[] = [];
  const compRight: number[] = [];
  compLayout.forEach((cl, c) => {
    compOffsetY.push(yCursor);
    cl.byLayer.forEach((ids, l) => {
      let x = (cl.width - cl.layerW[l]) / 2;
      ids.forEach((n, order) => {
        const sz = sizes[n];
        placed[n] = {
          id: nodes[n].id,
          kind: nodes[n].kind,
          layer: l,
          order,
          component: c,
          x,
          y: yCursor + cl.layerY[l] + (cl.layerH[l] - sz.height) / 2,
          width: sz.width,
          height: sz.height,
          isStart: isStart[n],
          isEnd: !hasOut[n],
        };
        x += sz.width + nodeGap;
      });
    });
    compRight.push(cl.width);
    totalWidth = Math.max(totalWidth, cl.width + backCount[c] * margin + (backCount[c] > 0 ? margin : 0));
    yCursor += cl.height + componentGap;
  });
  const totalHeight = Math.max(0, yCursor - componentGap);

  // --- Edge routing.
  const backSeen = compMembers.map(() => 0);
  const routed: RoutedEdge[] = edges.map((e) => {
    const a = placed[e.s];
    const b = placed[e.t];
    let points: Point[];
    let labelPosition: Point;
    if (e.back) {
      const k = ++backSeen[compOf[e.s]];
      const rx = compRight[compOf[e.s]] + k * margin;
      const sy = a.y + a.height / 3;
      const ty = b.y + (2 * b.height) / 3;
      points = [
        { x: a.x + a.width, y: sy },
        { x: rx, y: sy },
        { x: rx, y: ty },
        { x: b.x + b.width, y: ty },
      ];
      labelPosition = { x: rx, y: (sy + ty) / 2 };
    } else {
      const sx = a.x + a.width / 2;
      const sy = a.y + a.height;
      const tx = b.x + b.width / 2;
      const ty = b.y;
      const my = (sy + ty) / 2;
      points = [
        { x: sx, y: sy },
        { x: sx, y: my },
        { x: tx, y: my },
        { x: tx, y: ty },
      ];
      labelPosition = { x: (sx + tx) / 2, y: my };
    }
    return {
      id: e.id,
      source: nodes[e.s].id,
      target: nodes[e.t].id,
      type: e.type,
      label: e.label,
      back: e.back,
      branchOrder: e.branchOrder,
      points,
      labelPosition,
    };
  });

  const nodesOut = placed.slice();
  return {
    nodes: nodesOut,
    edges: routed,
    startIds: nodesOut.filter((n) => n.isStart).map((n) => n.id),
    endIds: nodesOut.filter((n) => n.isEnd).map((n) => n.id),
    layerCount: maxLayer + 1,
    componentCount: compMembers.length,
    width: totalWidth,
    height: totalHeight,
  };
}
