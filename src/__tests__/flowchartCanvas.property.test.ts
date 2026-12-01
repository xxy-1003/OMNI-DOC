// kiroween-demo-readiness, Requirement 2 (Flowchart endings reachable), design Property 1.
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { readFileSync } from "node:fs";
import path from "node:path";
import { layoutLayers } from "../core/layout/layers";
import { flowchartCanvasSize } from "../components/flowchart/flowchartCanvas";

// Values used by FlowchartView.tsx.
const M = { minWidth: 1200, minHeight: 900, pad: 50, terminalGap: 14, terminalHeight: 22 };
const PAD_X = 40;
const PAD_Y = 50;

// A chain of steps; optionally one decision with Yes/No endings, like the Midnight Archive.
const chart = fc.record({
  steps: fc.integer({ min: 1, max: 16 }),
  decision: fc.boolean(),
  drags: fc.array(fc.record({ index: fc.nat(), x: fc.integer({ min: 0, max: 2600 }), y: fc.integer({ min: 0, max: 2600 }) }), { maxLength: 4 }),
});

function build(c: { steps: number; decision: boolean; drags: { index: number; x: number; y: number }[] }) {
  const nodes: { id: string; kind: "process" | "decision" }[] = [];
  const edges: { id: string; source: string; target: string; type: "next" | "branch"; label?: string }[] = [];
  for (let i = 0; i < c.steps; i++) {
    nodes.push({ id: `s${i}`, kind: "process" });
    if (i > 0) edges.push({ id: `n${i}`, source: `s${i - 1}`, target: `s${i}`, type: "next" });
  }
  if (c.decision) {
    nodes.push({ id: "d", kind: "decision" }, { id: "yes", kind: "process" }, { id: "no", kind: "process" });
    edges.push(
      { id: "nd", source: `s${c.steps - 1}`, target: "d", type: "next" },
      { id: "by", source: "d", target: "yes", type: "branch", label: "Yes" },
      { id: "bn", source: "d", target: "no", type: "branch", label: "No" },
    );
  }
  const layout = layoutLayers(nodes, edges);
  const dragged: Record<string, { x: number; y: number }> = {};
  for (const d of c.drags) dragged[layout.nodes[d.index % layout.nodes.length].id] = { x: d.x, y: d.y };
  const placed = layout.nodes.map((n) => {
    const p = dragged[n.id] ?? { x: n.x + PAD_X, y: n.y + PAD_Y };
    return { x: p.x, y: p.y, width: n.width, height: n.height, isEnd: n.isEnd };
  });
  return { layout, placed, dragged };
}

describe("Flowchart canvas contains every node and End pill (design Property 1)", () => {
  it("every node box and End pill lies inside the canvas, including dragged nodes", () => {
    fc.assert(
      fc.property(chart, (c) => {
        const { layout, placed } = build(c);
        const size = flowchartCanvasSize(layout, placed, M);
        for (const n of placed) {
          expect(n.x + n.width).toBeLessThanOrEqual(size.width);
          const bottom = n.y + n.height + (n.isEnd ? M.terminalGap + M.terminalHeight : 0);
          expect(bottom).toBeLessThanOrEqual(size.height);
        }
      }),
      { numRuns: 400 },
    );
  });

  it("before the fix: the old formula left a dragged ending outside the canvas", () => {
    const { layout, placed } = build({ steps: 4, decision: true, drags: [{ index: 5, x: 300, y: 1400 }] });
    const old = { width: Math.max(1200, layout.width + 2 * PAD_X), height: Math.max(900, layout.height + 2 * PAD_Y) };
    const dragged = placed.find((n) => n.y === 1400)!;
    expect(dragged.y + dragged.height).toBeGreaterThan(old.height);
    expect(dragged.y + dragged.height + 36).toBeLessThanOrEqual(flowchartCanvasSize(layout, placed, M).height);
  });

  it("the Midnight Archive shape: Scene 4 branches Yes to Scene 5 and No to Scene 6, both terminal", () => {
    const { layout } = build({ steps: 3, decision: true, drags: [] });
    const yes = layout.nodes.find((n) => n.id === "yes")!;
    const no = layout.nodes.find((n) => n.id === "no")!;
    expect(yes.isEnd && no.isEnd).toBe(true);
    expect(layout.edges.find((e) => e.id === "by")?.target).toBe("yes");
    expect(layout.edges.find((e) => e.id === "bn")?.target).toBe("no");
  });
});

describe("graph views scroll in a wrapper, not on the svg (Requirement 2.1)", () => {
  const root = path.resolve(__dirname, "..");
  const css = readFileSync(path.join(root, "omni.css"), "utf8");
  const rule = (sel: string) => {
    const m = css.match(new RegExp(`(^|\\n)\\${sel}\\s*\\{([^}]*)\\}`));
    return m ? m[2] : "";
  };

  it("the svg is not the scroll container (an svg cannot scroll; this clipped the endings)", () => {
    expect(rule(".graph-canvas")).not.toMatch(/overflow\s*:\s*(auto|scroll)/);
    expect(rule(".graph-canvas")).toMatch(/flex\s*:\s*none/);
  });

  it("the wrapper scrolls and may shrink inside the flex column", () => {
    const r = rule(".graph-scroll");
    expect(r).toMatch(/overflow\s*:\s*auto/);
    expect(r).toMatch(/min-height\s*:\s*0/);
  });

  it.each(["flowchart/FlowchartView.tsx", "mindmap/MindMapView.tsx"])("%s wraps its svg in .graph-scroll", (file) => {
    const src = readFileSync(path.join(root, "components", file), "utf8");
    const wrap = src.indexOf('<div className="graph-scroll"');
    const svg = src.indexOf('className="graph-canvas"');
    expect(wrap).toBeGreaterThan(-1);
    expect(svg).toBeGreaterThan(wrap);
    expect(src.slice(wrap, svg)).toMatch(/<svg\s*$/);
  });
});
