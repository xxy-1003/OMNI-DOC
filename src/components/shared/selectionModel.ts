/**
 * Pure helpers for block selection gestures, shared by the four Views.
 *
 * Element ids that map to Block ids (all four Views use the Block id):
 * - Text:      `.text-block[data-block-id]` (TextBlock.tsx)
 * - Grid:      `tr.grid-row[data-block-id]` (GridView.tsx)
 * - Mind Map:  `g.graph-node`, keyed by `block.id` (MindMapView.tsx)
 * - Flowchart: `g.graph-node`, keyed by `block.id` (FlowchartView.tsx)
 */

export interface SelectionGestureModifiers {
  shift: boolean;
  ctrlOrMeta: boolean;
}

/**
 * Returns the next selection for a click on `id`.
 * - Shift: range from the anchor (last selected id) to `id` in `orderedIds`.
 *   Falls back to selecting only `id` when there is no usable anchor.
 * - Ctrl/Cmd: toggles `id`.
 * - Plain: selects only `id`.
 */
export function applySelectionGesture(
  current: readonly string[],
  id: string,
  orderedIds: readonly string[],
  { shift, ctrlOrMeta }: SelectionGestureModifiers
): string[] {
  if (shift) {
    const anchor = current.length > 0 ? current[current.length - 1] : undefined;
    const from = anchor === undefined ? -1 : orderedIds.indexOf(anchor);
    const to = orderedIds.indexOf(id);
    if (from === -1 || to === -1) return [id];
    const [start, end] = from <= to ? [from, to] : [to, from];
    const range = orderedIds.slice(start, end + 1);
    // Keep the anchor last so repeated shift-clicks extend from the same anchor.
    return anchor === undefined ? range : [...range.filter((x) => x !== anchor), anchor];
  }
  if (ctrlOrMeta) {
    return current.includes(id) ? current.filter((x) => x !== id) : [...current, id];
  }
  return [id];
}

/** Drops ids that no longer exist, preserving order. */
export function pruneSelection(
  selected: readonly string[],
  existingIds: Iterable<string>
): string[] {
  const existing = new Set(existingIds);
  return selected.filter((id) => existing.has(id));
}

export function isSelected(selected: readonly string[], id: string): boolean {
  return selected.includes(id);
}
