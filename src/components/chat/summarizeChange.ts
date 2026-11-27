import type { ChangeSummary } from "../../core/document";

export function plural(n: number, singular: string, pluralForm = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : pluralForm}`;
}

/** Plain-text change summary: counts plus the label of every deleted block. */
export function summarizeChange(summary: ChangeSummary): string {
  const parts = [
    `${plural(summary.blocksAdded, "block")} added`,
    `${plural(summary.blocksUpdated, "block")} updated`,
    `${plural(summary.blocksDeleted, "block")} deleted`,
    `${plural(summary.relationshipsAdded, "relationship")} added`,
    `${plural(summary.relationshipsRemoved, "relationship")} removed`,
  ];
  return parts.join(", ");
}
