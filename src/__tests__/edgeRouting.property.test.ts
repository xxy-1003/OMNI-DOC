// kiroween-demo-readiness, Requirement 3 (Mind Map readability), design Properties 2 to 6.
// Positions come from the real Mind Map layout (a root with one column of children), as in the
// Midnight Archive "Characters" map. Links between the children are routed by routeEdges.
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { computeMindMapLayout, MM_NODE_H, MM_NODE_W } from "../components/mindmap/mindmapModel";
import { routeEdges, type Box, type RouteEdge, type RouteNode } from "../components/mindmap/edgeRouting";

const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

function column(childCount: number) {
  const ids = ["root", ...Array.from({ length: childCount }, (_, i) => `c${i}`)];
  const tree = ids.slice(1).map((id) => ({ sourceBlockId: "root", targetBlockId: id }));
  const { positions } = computeMindMapLayout(ids, tree, undefined);
  const nodes: RouteNode[] = ids.map((id) => ({ id, x: positions[id].x, y: positions[id].y, width: MM_NODE_W, height: MM_NODE_H }));
  const treeEdges: RouteEdge[] = tree.map((e, i) => ({ id: `t${i}`, sourceId: e.sourceBlockId, targetId: e.targetBlockId }));
  return { nodes, treeEdges, positions };
}

const labelArb = fc.stringMatching(/^[a-z][a-z ]{0,22}[a-z]$/);
const scenario = fc.integer({ min: 2, max: 7 }).chain((n) =>
  fc.record({
    n: fc.constant(n),
    links: fc.uniqueArray(
      fc.record({ a: fc.integer({ min: 0, max: n - 1 }), b: fc.integer({ min: 0, max: n - 1 }), label: fc.option(labelArb, { nil: undefined }) }),
      { maxLength: 8, selector: (l) => `${l.a}>${l.b}` },
    ),
  }),
);

function build(s: { n: number; links: { a: number; b: number; label?: string }[] }) {
  const { nodes, treeEdges, positions } = column(s.n);
  const cross: RouteEdge[] = s.links
    .filter((l) => l.a !== l.b)
    .map((l, i) => ({ id: `x${i}`, sourceId: `c${l.a}`, targetId: `c${l.b}`, ...(l.label ? { label: l.label } : {}) }));
  return { nodes, edges: [...treeEdges, ...cross], cross, positions };
}

describe("Mind Map link routing (design Properties 2 to 6)", () => {
  it("P2: no relationship label overlaps a node box", () => {
    fc.assert(
      fc.property(scenario, (s) => {
        const { nodes, edges } = build(s);
        const { edges: routed } = routeEdges(nodes, edges);
        for (const r of routed.values()) {
          if (!r.label) continue;
          for (const n of nodes) expect(overlaps(r.label.box, n)).toBe(false);
        }
      }),
      { numRuns: 300 },
    );
  });

  it("P3: no two relationship labels overlap", () => {
    fc.assert(
      fc.property(scenario, (s) => {
        const { nodes, edges } = build(s);
        const labels = [...routeEdges(nodes, edges).edges.values()].flatMap((r) => (r.label ? [r.label.box] : []));
        for (let i = 0; i < labels.length; i++) for (let j = i + 1; j < labels.length; j++) expect(overlaps(labels[i], labels[j])).toBe(false);
      }),
      { numRuns: 300 },
    );
  });

  it("P4: each sibling-link label sits beside its own lane, inside the link's vertical span", () => {
    fc.assert(
      fc.property(scenario, (s) => {
        const { nodes, edges, cross } = build(s);
        const { edges: routed } = routeEdges(nodes, edges);
        for (const e of cross) {
          const r = routed.get(e.id)!;
          expect(r.kind).toBe("bracket");
          if (!r.label) continue;
          expect(r.label.anchor).toBe("start");
          expect(r.label.x - r.laneX!).toBeGreaterThan(0);
          expect(r.label.x - r.laneX!).toBeLessThanOrEqual(8);
          expect(r.label.box.y).toBeGreaterThanOrEqual(r.span!.top);
          expect(r.label.box.y + r.label.box.height).toBeLessThanOrEqual(r.span!.bottom);
        }
      }),
      { numRuns: 300 },
    );
  });

  it("P5: a sibling link never passes through a node other than its two ends", () => {
    fc.assert(
      fc.property(scenario, (s) => {
        const { nodes, edges, cross } = build(s);
        const { edges: routed } = routeEdges(nodes, edges);
        for (const e of cross) {
          for (const seg of routed.get(e.id)!.segments) {
            const box = { x: Math.min(seg.x1, seg.x2), y: Math.min(seg.y1, seg.y2), width: Math.abs(seg.x2 - seg.x1) || 0.5, height: Math.abs(seg.y2 - seg.y1) || 0.5 };
            for (const n of nodes) if (n.id !== e.sourceId && n.id !== e.targetId) expect(overlaps(box, n)).toBe(false);
          }
        }
      }),
      { numRuns: 300 },
    );
  });

  it("P7: brackets whose spans overlap keep separate lanes at least 12 px apart", () => {
    fc.assert(
      fc.property(scenario, (s) => {
        const { nodes, edges, cross } = build(s);
        const { edges: routed } = routeEdges(nodes, edges);
        const bs = cross.map((e) => routed.get(e.id)!);
        for (let i = 0; i < bs.length; i++)
          for (let j = i + 1; j < bs.length; j++) {
            const a = bs[i], b = bs[j];
            if (a.span!.top < b.span!.bottom && b.span!.top < a.span!.bottom) expect(Math.abs(a.laneX! - b.laneX!)).toBeGreaterThanOrEqual(12);
          }
      }),
      { numRuns: 300 },
    );
  });

  it("P8: no other link's line crosses a relationship label", () => {
    fc.assert(
      fc.property(scenario, (s) => {
        const { nodes, edges } = build(s);
        const all = [...routeEdges(nodes, edges).edges.values()];
        for (const r of all) {
          if (!r.label) continue;
          for (const o of all) {
            if (o.id === r.id) continue;
            for (const seg of o.segments) {
              const box = { x: Math.min(seg.x1, seg.x2), y: Math.min(seg.y1, seg.y2), width: Math.abs(seg.x2 - seg.x1) || 0.5, height: Math.abs(seg.y2 - seg.y1) || 0.5 };
              expect(overlaps(box, r.label.box)).toBe(false);
            }
          }
        }
      }),
      { numRuns: 300 },
    );
  });

  it("P6: routing is deterministic and never changes a node position, including saved ones", () => {
    fc.assert(
      fc.property(scenario, fc.integer({ min: -200, max: 900 }), fc.integer({ min: -200, max: 900 }), (s, sx, sy) => {
        const { nodes, edges } = build(s);
        // A node the user dragged: the layout keeps the saved position as given.
        const moved = nodes.map((n, i) => (i === 1 ? { ...n, x: sx, y: sy } : n));
        const before = JSON.stringify(moved);
        const first = routeEdges(moved, edges);
        const second = routeEdges(moved, edges);
        expect(JSON.stringify(moved)).toBe(before);
        expect(JSON.stringify([...second.edges])).toBe(JSON.stringify([...first.edges]));
      }),
      { numRuns: 200 },
    );
  });
});

describe("Mind Map link routing with a second column (grandchildren)", () => {
  // Children may have their own children, which the tree layout puts in a column further right.
  // Known limitation (design): a leg can cross a grandchild drawn on its parent's row. The lane and
  // the label must still clear every node.
  const deep = fc.integer({ min: 2, max: 6 }).chain((n) =>
    fc.record({
      n: fc.constant(n),
      kids: fc.array(fc.integer({ min: 0, max: 3 }), { minLength: n, maxLength: n }),
      links: fc.uniqueArray(
        fc.record({ a: fc.integer({ min: 0, max: n - 1 }), b: fc.integer({ min: 0, max: n - 1 }), label: labelArb }),
        { maxLength: 6, selector: (l) => `${l.a}>${l.b}` },
      ),
    }),
  );
  function buildDeep(s: { n: number; kids: number[]; links: { a: number; b: number; label: string }[] }) {
    const ids = ["root"];
    const tree: { sourceBlockId: string; targetBlockId: string }[] = [];
    for (let i = 0; i < s.n; i++) {
      ids.push(`c${i}`);
      tree.push({ sourceBlockId: "root", targetBlockId: `c${i}` });
      for (let k = 0; k < s.kids[i]; k++) {
        ids.push(`g${i}_${k}`);
        tree.push({ sourceBlockId: `c${i}`, targetBlockId: `g${i}_${k}` });
      }
    }
    const { positions } = computeMindMapLayout(ids, tree, undefined);
    const nodes: RouteNode[] = ids.map((id) => ({ id, x: positions[id].x, y: positions[id].y, width: MM_NODE_W, height: MM_NODE_H }));
    const edges: RouteEdge[] = [
      ...tree.map((e, i) => ({ id: `t${i}`, sourceId: e.sourceBlockId, targetId: e.targetBlockId })),
      ...s.links.filter((l) => l.a !== l.b).map((l, i) => ({ id: `x${i}`, sourceId: `c${l.a}`, targetId: `c${l.b}`, label: l.label })),
    ];
    return { nodes, edges };
  }

  it("labels and vertical lanes clear every node, including a further column", () => {
    fc.assert(
      fc.property(deep, (s) => {
        const { nodes, edges } = buildDeep(s);
        for (const r of routeEdges(nodes, edges).edges.values()) {
          if (r.kind !== "bracket") continue;
          const v = r.segments[1];
          const lane = { x: v.x1 - 0.5, y: Math.min(v.y1, v.y2), width: 1, height: Math.abs(v.y2 - v.y1) || 0.5 };
          for (const n of nodes) {
            expect(overlaps(lane, n)).toBe(false);
            if (r.label) expect(overlaps(r.label.box, n)).toBe(false);
          }
        }
      }),
      { numRuns: 300 },
    );
  });
});

describe("Mind Map link routing: connection points", () => {
  it("P9: brackets meeting the same node use connection points at least 4 px apart, inside the node", () => {
    fc.assert(
      fc.property(scenario, (s) => {
        const { nodes, edges, cross } = build(s);
        const { edges: routed } = routeEdges(nodes, edges);
        const at = new Map<string, number[]>();
        for (const e of cross) {
          const segs = routed.get(e.id)!.segments;
          (at.get(e.sourceId) ?? at.set(e.sourceId, []).get(e.sourceId)!).push(segs[0].y1);
          (at.get(e.targetId) ?? at.set(e.targetId, []).get(e.targetId)!).push(segs[2].y1);
        }
        for (const [id, ys] of at) {
          const n = nodes.find((x) => x.id === id)!;
          const sorted = [...ys].sort((a, b) => a - b);
          for (const y of sorted) {
            expect(y).toBeGreaterThan(n.y);
            expect(y).toBeLessThan(n.y + n.height);
          }
          for (let i = 1; i < sorted.length; i++) expect(sorted[i] - sorted[i - 1]).toBeGreaterThanOrEqual(4);
        }
      }),
      { numRuns: 300 },
    );
  });
});

describe("Midnight Archive Characters map (Requirement 3 regression)", () => {
  // The reference document's four characters under "Characters" and its five relationships.
  const names = ["Maya Chen", "Nora Chen", "Leo Tan", "Dr. Vale"];
  const ids = ["characters", "maya", "nora", "leo", "vale"];
  const tree = ids.slice(1).map((id) => ({ sourceBlockId: "characters", targetBlockId: id }));
  const { positions } = computeMindMapLayout(ids, tree, undefined);
  const nodes: RouteNode[] = ids.map((id) => ({ id, x: positions[id].x, y: positions[id].y, width: MM_NODE_W, height: MM_NODE_H }));
  const links: RouteEdge[] = [
    { id: "r1", sourceId: "maya", targetId: "nora", label: "older sister of" },
    { id: "r2", sourceId: "maya", targetId: "leo", label: "close friends" },
    { id: "r3", sourceId: "vale", targetId: "maya", label: "former lecturer of" },
    { id: "r4", sourceId: "vale", targetId: "nora", label: "imprisons" },
    { id: "r5", sourceId: "leo", targetId: "vale", label: "discovers his crimes" },
  ];

  it("the four characters share one column, the layout this fix targets", () => {
    expect(names).toHaveLength(4);
    const xs = new Set(ids.slice(1).map((id) => positions[id].x));
    expect(xs.size).toBe(1);
  });

  it("before the fix: centre-line midpoint labels overlap a character box (the reproduced bug)", () => {
    // The old renderer put each label at the midpoint of the centre-to-centre line.
    const hits = links.filter((l) => {
      const a = positions[l.sourceId];
      const b = positions[l.targetId];
      const cx = (a.x + b.x) / 2 + MM_NODE_W / 2;
      const cy = (a.y + b.y) / 2 + MM_NODE_H / 2;
      const w = l.label!.length * 6;
      const box = { x: cx - w / 2, y: cy - 7, width: w, height: 14 };
      return nodes.some((n) => overlaps(box, n));
    });
    expect(hits.map((h) => h.label)).toEqual(expect.arrayContaining(["close friends", "imprisons"]));
  });

  it("after the fix: all five labels clear every node and each other, at 12 px", () => {
    const { edges: routed, extentX } = routeEdges(nodes, links, { fontPx: 12 });
    const boxes = links.map((l) => routed.get(l.id)!.label!.box);
    for (const b of boxes) for (const n of nodes) expect(overlaps(b, n)).toBe(false);
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) expect(overlaps(boxes[i], boxes[j])).toBe(false);
    // Fits the 1200 px minimum canvas used at 1280 x 720.
    expect(extentX).toBeLessThan(1200 - 48);
  });
});
