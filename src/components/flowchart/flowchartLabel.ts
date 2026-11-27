import type { InlineNode } from "../../core/format/inline";
import { wrapFormattedLabel, wrapLabel } from "../mindmap/mindmapModel";

/** Characters per line that fit the 160 px process box and the narrower inside of a 160x60 diamond (12 px text). */
export const FC_PROCESS_CHARS = 24;
export const FC_DECISION_CHARS = 13;
/** Two lines fit both shapes (box height 48, diamond height 60). Longer text ends in an ellipsis. */
export const FC_LABEL_LINES = 2;

/**
 * The lines a Flowchart node shows. A long label is wrapped onto at most two lines and shortened
 * with an ellipsis, so it stays inside its box or diamond. The full text is the node's hover title
 * and is never changed.
 */
export function flowchartFormattedLines(stored: string, decision: boolean): InlineNode[][] {
  const lines = wrapFormattedLabel(stored, decision ? FC_DECISION_CHARS : FC_PROCESS_CHARS, FC_LABEL_LINES);
  return lines.length > 0 ? lines : [[]];
}

export function flowchartLabelLines(label: string, decision: boolean): string[] {
  const lines = wrapLabel(label, decision ? FC_DECISION_CHARS : FC_PROCESS_CHARS, FC_LABEL_LINES);
  return lines.length > 0 ? lines : [""];
}
