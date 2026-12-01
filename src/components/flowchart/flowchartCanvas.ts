// Flowchart canvas size (kiroween-demo-readiness R2, design Property 1).
//
// The canvas must contain every node where it is actually drawn, including a node the user
// dragged and saved outside the automatic layout, plus the "End" pill drawn under each ending.
// Otherwise that part of the chart lies outside the svg and cannot be scrolled to.
// Pure: no DOM, no store, no React.

export interface CanvasNode {
  x: number;
  y: number;
  width: number;
  height: number;
  /** True when the node has no outgoing step, so an "End" pill is drawn under it. */
  isEnd: boolean;
}

export interface CanvasMetrics {
  minWidth: number;
  minHeight: number;
  /** Space kept right of and below the right-most and lowest drawing. */
  pad: number;
  terminalGap: number;
  terminalHeight: number;
}

export function flowchartCanvasSize(
  layoutSize: { width: number; height: number },
  nodes: readonly CanvasNode[],
  m: CanvasMetrics
): { width: number; height: number } {
  let width = Math.max(m.minWidth, layoutSize.width + 2 * m.pad);
  let height = Math.max(m.minHeight, layoutSize.height + 2 * m.pad);
  for (const n of nodes) {
    const bottom = n.y + n.height + (n.isEnd ? m.terminalGap + m.terminalHeight : 0);
    width = Math.max(width, n.x + n.width + m.pad);
    height = Math.max(height, bottom + m.pad);
  }
  return { width: Math.ceil(width), height: Math.ceil(height) };
}
