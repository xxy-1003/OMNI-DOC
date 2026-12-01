import type { Relationship } from "../../core/document";
import type { RoutedEdge } from "./edgeRouting";

/** Only Related links carry a user label in the Mind Map; Parent → Child links stay unlabelled. */
export function isMindMapLabelEditable(rel: Pick<Relationship, "type">): boolean {
  return rel.type === "related";
}

export const LABEL_EDIT_W = 150;
export const LABEL_EDIT_H = 24;

/**
 * Where the label editor of a link goes: on the label if it has one, else beside the bracket lane,
 * else at the midpoint between the two nodes.
 */
export function labelEditorBox(
  route: RoutedEdge | undefined,
  mid: { x: number; y: number }
): { x: number; y: number; width: number; height: number } {
  const anchor = route?.label
    ? route.label
    : route?.laneX !== undefined && route.span
      ? { x: route.laneX + 6, y: (route.span.top + route.span.bottom) / 2, anchor: "start" as const }
      : { x: mid.x, y: mid.y, anchor: "middle" as const };
  const x = anchor.anchor === "start" ? anchor.x : anchor.x - LABEL_EDIT_W / 2;
  return { x, y: anchor.y - LABEL_EDIT_H / 2, width: LABEL_EDIT_W, height: LABEL_EDIT_H };
}
