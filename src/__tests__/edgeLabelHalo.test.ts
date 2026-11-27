/**
 * T8.5 regression: a label on a vertical edge ("Maybe") was struck through by the edge line. Edge
 * labels are painted with a halo in the canvas colour.
 * **Validates: Requirements NR10.1**
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("edge label halo", () => {
  it(".graph-edge-label is painted over a canvas-coloured stroke", () => {
    const css = readFileSync("src/omni.css", "utf8");
    const rule = /\.graph-edge-label\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(rule).toMatch(/paint-order:\s*stroke/);
    expect(rule).toMatch(/stroke:\s*var\(--color-bg\)/);
  });
});
