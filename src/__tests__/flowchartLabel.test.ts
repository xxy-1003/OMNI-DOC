/**
 * T8.5 regression: a long Flowchart label was drawn on one line (about 310 px) inside a 160 px box or
 * diamond and ran outside it. Labels are now wrapped onto at most two lines and shortened.
 * **Validates: Requirements NR10.1**
 */
import { describe, expect, it } from "vitest";
import { FC_DECISION_CHARS, FC_LABEL_LINES, FC_PROCESS_CHARS, flowchartLabelLines } from "../components/flowchart/flowchartLabel";

const LONG = "Verify the customer's identity against the national register and notify the compliance team";

describe("flowchartLabelLines", () => {
  it("keeps a short label on one line, unchanged", () => {
    expect(flowchartLabelLines("Ship order", false)).toEqual(["Ship order"]);
    expect(flowchartLabelLines("Valid?", true)).toEqual(["Valid?"]);
  });

  it("wraps a long step onto at most two lines that fit the box, ending in an ellipsis", () => {
    const lines = flowchartLabelLines(LONG, false);
    expect(lines.length).toBeLessThanOrEqual(FC_LABEL_LINES);
    expect(lines.every((l) => l.length <= FC_PROCESS_CHARS)).toBe(true);
    expect(lines.at(-1)!.endsWith("…")).toBe(true);
  });

  it("uses shorter lines inside a diamond", () => {
    const lines = flowchartLabelLines(LONG, true);
    expect(lines.length).toBeLessThanOrEqual(FC_LABEL_LINES);
    expect(lines.every((l) => l.length <= FC_DECISION_CHARS)).toBe(true);
  });

  it("splits one very long word instead of overflowing, and returns one empty line for no text", () => {
    expect(flowchartLabelLines("x".repeat(80), false).every((l) => l.length <= FC_PROCESS_CHARS)).toBe(true);
    expect(flowchartLabelLines("", false)).toEqual([""]);
  });
});
