/**
 * T7.8 regression: the sheet bar had no styles, so the sheet name and "click to select" ran together
 * ("Stockclick to select"). The bar is a flex row with a gap and readable text colour.
 * **Validates: Requirements NR9.1**
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("grid sheet bar style", () => {
  it("lays the name and state out in a row with a gap", () => {
    const css = readFileSync("src/components/grid/grid.css", "utf8");
    const bar = /\.grid-sheet__bar\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(bar).toMatch(/display:\s*flex/);
    expect(bar).toMatch(/gap:/);
    expect(bar).toMatch(/color:\s*var\(--color-text\)/);
  });
});
