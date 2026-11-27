import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { layoutLayers, type LayerEdgeInput, type LayerNodeInput } from "../core/layout/layers";

const P = (id: string): LayerNodeInput => ({ id, kind: "process" });
const D = (id: string): LayerNodeInput => ({ id, kind: "decision" });
const next = (source: string, target: string): LayerEdgeInput => ({ source, target, type: "next" });
const branch = (source: string, target: string, label: string): LayerEdgeInput => ({
  source,
  target,
  type: "branch",
  label,
});

const byId = (l: ReturnType<typeof layoutLayers>) => new Map(l.nodes.map((n) => [n.id, n]));

describe("layoutLayers", () => {
  it("handles empty input and a single unconnected node", () => {
    expect(layoutLayers([], []).nodes).toEqual([]);
    const l = layoutLayers([P("a")], []);
    expect(l.nodes).toHaveLength(1);
    expect(l.startIds).toEqual(["a"]);
    expect(l.endIds).toEqual(["a"]);
    expect(l.nodes[0].layer).toBe(0);
  });

  it("uses longest-path layers and computes start and end nodes", () => {
    // a -> b -> c, and a -> c: c sits at layer 2.
    const l = layoutLayers([P("a"), P("b"), P("c")], [next("a", "b"), next("b", "c"), next("a", "c")]);
    const m = byId(l);
    expect([m.get("a")!.layer, m.get("b")!.layer, m.get("c")!.layer]).toEqual([0, 1, 2]);
    expect(l.startIds).toEqual(["a"]);
    expect(l.endIds).toEqual(["c"]);
    expect(m.get("b")!.y).toBeGreaterThan(m.get("a")!.y);
  });

  it("flags a loop as a back edge and still layers the rest", () => {
    const l = layoutLayers(
      [P("a"), D("d"), P("b"), P("end")],
      [next("a", "d"), branch("d", "b", "No"), next("b", "a"), branch("d", "end", "Yes")]
    );
    const back = l.edges.filter((e) => e.back);
    expect(back.map((e) => `${e.source}>${e.target}`)).toEqual(["b>a"]);
    expect(back[0].points.length).toBeGreaterThan(2);
    const m = byId(l);
    expect(m.get("a")!.layer).toBe(0);
    expect(m.get("b")!.layer).toBe(2);
    expect(l.startIds).toEqual(["a"]);
    expect(l.endIds).toEqual(["end"]);
  });

  it("treats a self loop and a pure cycle as back edges without hanging", () => {
    const self = layoutLayers([P("a")], [next("a", "a")]);
    expect(self.edges[0].back).toBe(true);
    expect(self.endIds).toEqual([]);
    const cyc = layoutLayers([P("a"), P("b")], [next("a", "b"), next("b", "a")]);
    expect(cyc.edges.filter((e) => e.back)).toHaveLength(1);
    expect(cyc.startIds).toEqual(["a"]);
  });

  it("places several starts on layer 0 and orders decision branches by branch order", () => {
    const l = layoutLayers(
      [P("s1"), P("s2"), D("d"), P("yes"), P("no")],
      [next("s1", "d"), next("s2", "d"), branch("d", "no", "No"), branch("d", "yes", "Yes")]
    );
    const m = byId(l);
    expect(l.startIds).toEqual(["s1", "s2"]);
    expect(m.get("s1")!.layer).toBe(0);
    expect(m.get("s2")!.layer).toBe(0);
    expect(m.get("no")!.x).toBeLessThan(m.get("yes")!.x);
    expect(l.edges.filter((e) => e.source === "d").map((e) => e.branchOrder)).toEqual([0, 1]);
  });

  it("stacks disconnected components without overlap", () => {
    const l = layoutLayers([P("a"), P("b"), P("x"), P("lone")], [next("a", "b"), next("x", "x")]);
    expect(l.componentCount).toBe(3);
    const m = byId(l);
    const ys = ["a", "b", "x", "lone"].map((id) => m.get(id)!);
    expect(ys[2].y).toBeGreaterThanOrEqual(ys[1].y + ys[1].height);
    expect(ys[3].y).toBeGreaterThanOrEqual(ys[2].y + ys[2].height);
  });

  it("ignores edges to unknown nodes and duplicate node ids", () => {
    const l = layoutLayers([P("a"), P("a"), P("b")], [next("a", "ghost"), next("a", "b")]);
    expect(l.nodes.map((n) => n.id)).toEqual(["a", "b"]);
    expect(l.edges).toHaveLength(1);
  });

  it("honours size hints", () => {
    const l = layoutLayers([{ id: "a", kind: "process", width: 300, height: 90 }], []);
    expect(l.nodes[0]).toMatchObject({ width: 300, height: 90 });
  });
});

describe("layoutLayers properties", () => {
  const graph = fc
    .integer({ min: 0, max: 12 })
    .chain((n) =>
      fc.record({
        kinds: fc.array(fc.constantFrom<"process" | "decision">("process", "decision"), {
          minLength: n,
          maxLength: n,
        }),
        edges: fc.array(
          fc.record({
            s: fc.nat(Math.max(0, n - 1)),
            t: fc.nat(Math.max(0, n - 1)),
            type: fc.constantFrom<"next" | "branch">("next", "branch"),
          }),
          { maxLength: n === 0 ? 0 : 30 }
        ),
      })
    )
    .map(({ kinds, edges }) => ({
      nodes: kinds.map((kind, i) => ({ id: `n${i}`, kind }) as LayerNodeInput),
      edges: edges.map((e) => ({ source: `n${e.s}`, target: `n${e.t}`, type: e.type }) as LayerEdgeInput),
    }));

  it("places every node once, sends forward edges to later layers, terminates on cycles", () => {
    fc.assert(
      fc.property(graph, ({ nodes, edges }) => {
        const l = layoutLayers(nodes, edges);
        expect(l.nodes.map((n) => n.id).sort()).toEqual(nodes.map((n) => n.id).sort());
        const m = byId(l);
        expect(l.edges).toHaveLength(edges.length);
        for (const e of l.edges) {
          if (!e.back) expect(m.get(e.target)!.layer).toBeGreaterThan(m.get(e.source)!.layer);
        }
        // Start nodes have no incoming forward edge; end nodes have no outgoing edge.
        for (const n of l.nodes) {
          expect(n.isStart).toBe(!l.edges.some((e) => !e.back && e.target === n.id));
          expect(n.isEnd).toBe(!l.edges.some((e) => e.source === n.id));
        }
        // No two nodes in one layer overlap.
        for (const a of l.nodes)
          for (const b of l.nodes)
            if (a !== b && a.component === b.component && a.layer === b.layer && a.order < b.order)
              expect(a.x + a.width).toBeLessThanOrEqual(b.x);
      }),
      { numRuns: 200 }
    );
  });

  it("is deterministic", () => {
    fc.assert(
      fc.property(graph, ({ nodes, edges }) => {
        expect(layoutLayers(nodes, edges)).toEqual(layoutLayers(nodes, edges));
      }),
      { numRuns: 100 }
    );
  });
});
