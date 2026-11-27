// Tree layout (T8.1). Requirement NR10.1; design §10.3.
// **Validates: Requirements NR10.1**
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  layoutTree,
  type TreeLayoutEdge,
  type TreeLayoutNode,
} from "../core/layout/tree";

const W = 100;
const H = 40;
const opts = { nodeWidth: W, nodeHeight: H, horizontalGap: 50, verticalGap: 10 };

const n = (...ids: string[]): TreeLayoutNode[] => ids.map((id) => ({ id }));
const e = (parentId: string, childId: string): TreeLayoutEdge => ({ parentId, childId });
const pos = (r: ReturnType<typeof layoutTree>, id: string) => {
  const p = r.positions.get(id);
  if (!p) throw new Error(`no position for ${id}`);
  return p;
};

describe("layoutTree examples", () => {
  it("places a single node at the origin", () => {
    const r = layoutTree(n("a"), [], opts);
    expect(r.positions.size).toBe(1);
    expect(pos(r, "a")).toEqual({ x: 0, y: 0 });
  });

  it("returns nothing for no nodes", () => {
    const r = layoutTree([], [e("a", "b")], opts);
    expect(r.positions.size).toBe(0);
    expect(r.hiddenIds).toEqual([]);
  });

  it("puts children to the right of the parent, centred on it", () => {
    const r = layoutTree(n("p", "a", "b", "c"), [e("p", "a"), e("p", "b"), e("p", "c")], opts);
    const p = pos(r, "p");
    expect(pos(r, "a").x).toBe(W + 50);
    const ys = ["a", "b", "c"].map((id) => pos(r, id).y);
    expect(ys).toEqual([0, H + 10, 2 * (H + 10)]);
    expect(p.y).toBe(pos(r, "b").y);
  });

  it("handles wide branching in document order", () => {
    const ids = Array.from({ length: 50 }, (_, i) => `c${i}`);
    const r = layoutTree(n("root", ...ids), ids.map((c) => e("root", c)), opts);
    expect(r.positions.size).toBe(51);
    const ys = ids.map((id) => pos(r, id).y);
    expect([...ys].sort((a, b) => a - b)).toEqual(ys);
  });

  it("stacks several roots and keeps document order", () => {
    const r = layoutTree(n("r1", "a", "r2", "b"), [e("r1", "a"), e("r2", "b")], opts);
    expect(pos(r, "r1").y).toBeLessThan(pos(r, "r2").y);
    expect(pos(r, "r1").x).toBe(pos(r, "r2").x);
  });

  it("puts unconnected nodes in a column right of the trees", () => {
    const r = layoutTree(n("lone1", "p", "c", "lone2"), [e("p", "c")], opts);
    const lx = pos(r, "lone1").x;
    expect(pos(r, "lone2").x).toBe(lx);
    expect(lx).toBeGreaterThanOrEqual(pos(r, "c").x + W);
    expect(pos(r, "lone1").y).toBeLessThan(pos(r, "lone2").y);
  });

  it("survives a cycle, a self edge and duplicate parents", () => {
    const r = layoutTree(
      n("a", "b", "c", "d"),
      [e("a", "b"), e("b", "c"), e("c", "a"), e("a", "a"), e("d", "c"), e("zz", "a")],
      opts
    );
    expect(r.positions.size).toBe(4);
    expect(r.parents.get("c")).toBe("b"); // first parent wins
    expect(r.parents.has("a")).toBe(false); // cycle edge dropped
  });

  it("keeps one position for a repeated node id", () => {
    const r = layoutTree(n("a", "a"), [], opts);
    expect(r.positions.size).toBe(1);
  });

  it("omits children of collapsed nodes and reports them", () => {
    const r = layoutTree(
      n("p", "a", "b", "c", "x"),
      [e("p", "a"), e("a", "b"), e("b", "c")],
      { ...opts, collapsedIds: ["a"] }
    );
    expect(r.positions.has("a")).toBe(true);
    expect(r.positions.has("b")).toBe(false);
    expect(r.positions.has("c")).toBe(false);
    expect(r.hiddenIds).toEqual(["b", "c"]);
    expect(r.hiddenCounts.get("a")).toBe(2);
    expect(r.positions.has("x")).toBe(true);
  });

  it("uses per-node size hints", () => {
    const r = layoutTree(
      [{ id: "p", width: 300 }, { id: "c" }],
      [e("p", "c")],
      opts
    );
    expect(pos(r, "c").x).toBe(300 + 50);
  });
});

// ---------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------

const graphArb = fc
  .integer({ min: 0, max: 14 })
  .chain((count) => {
    const ids = Array.from({ length: count }, (_, i) => `n${i}`);
    const nodeArb = fc.tuple(fc.integer({ min: 20, max: 200 }), fc.integer({ min: 10, max: 80 }));
    const idArb = fc.integer({ min: 0, max: Math.max(count, 1) + 1 }).map((i) => `n${i}`); // may be unknown
    return fc.record({
      nodes: fc.tuple(...ids.map(() => nodeArb)).map((dims) =>
        ids.map((id, i) => ({ id, width: dims[i][0], height: dims[i][1] }))
      ),
      edges: fc.array(fc.record({ parentId: idArb, childId: idArb }), { maxLength: 30 }),
      collapsed: fc.array(idArb, { maxLength: 4 }),
    });
  });

describe("layoutTree properties", () => {
  it("places every node once, or reports it hidden", () => {
    fc.assert(
      fc.property(graphArb, ({ nodes, edges, collapsed }) => {
        const r = layoutTree(nodes, edges, { ...opts, collapsedIds: collapsed });
        for (const node of nodes) {
          expect(r.positions.has(node.id) !== r.hiddenIds.includes(node.id)).toBe(true);
        }
        expect(r.positions.size + r.hiddenIds.length).toBe(nodes.length);
      })
    );
  });

  it("places every node when nothing is collapsed", () => {
    fc.assert(
      fc.property(graphArb, ({ nodes, edges }) => {
        const r = layoutTree(nodes, edges, opts);
        expect(r.positions.size).toBe(nodes.length);
        expect(r.hiddenIds).toEqual([]);
      })
    );
  });

  it("never overlaps two nodes", () => {
    fc.assert(
      fc.property(graphArb, ({ nodes, edges, collapsed }) => {
        const r = layoutTree(nodes, edges, { ...opts, collapsedIds: collapsed });
        const boxes = nodes
          .filter((x) => r.positions.has(x.id))
          .map((x) => ({ ...pos(r, x.id), w: x.width, h: x.height }));
        for (let i = 0; i < boxes.length; i++) {
          for (let j = i + 1; j < boxes.length; j++) {
            const a = boxes[i];
            const b = boxes[j];
            const apart =
              a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
            expect(apart).toBe(true);
          }
        }
      })
    );
  });

  it("is deterministic", () => {
    fc.assert(
      fc.property(graphArb, ({ nodes, edges, collapsed }) => {
        const o = { ...opts, collapsedIds: collapsed };
        const a = layoutTree(nodes, edges, o);
        const b = layoutTree(nodes, edges, o);
        expect([...a.positions]).toEqual([...b.positions]);
        expect(a.hiddenIds).toEqual(b.hiddenIds);
      })
    );
  });

  it("terminates on arbitrary, cyclic input and keeps parent x left of child x", () => {
    fc.assert(
      fc.property(graphArb, ({ nodes, edges }) => {
        const r = layoutTree(nodes, edges, opts);
        for (const [child, parent] of r.parents) {
          if (!r.positions.has(child) || !r.positions.has(parent)) continue;
          expect(pos(r, parent).x).toBeLessThan(pos(r, child).x);
        }
      })
    );
  });

  it("terminates on a dense cycle", () => {
    const ids = Array.from({ length: 200 }, (_, i) => `n${i}`);
    const edges = ids.map((id, i) => e(id, ids[(i + 1) % ids.length]));
    const r = layoutTree(n(...ids), edges, opts);
    expect(r.positions.size).toBe(200);
  });
});
