import { linkStatusLabel, type LinkStatus } from "../../core/views/linkStatus";

/** Statuses a view badges: the source moved on, is unclear, or is gone. */
const SOURCE_BADGE: ReadonlySet<LinkStatus> = new Set<LinkStatus>(["source-changed", "edited-and-source-changed", "unresolved", "missing"]);

export function hasSourceBadge(status: LinkStatus): boolean {
  return SOURCE_BADGE.has(status);
}

/** The badge text for a node, or "" when the node needs none. Uses `linkStatusLabel`. */
export function sourceBadgeLabel(status: LinkStatus): string {
  return hasSourceBadge(status) ? linkStatusLabel(status) : "";
}
