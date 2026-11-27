import { create } from "zustand";

import type { ContentBlock } from "../core/document/types";

/**
 * "Open source": a request to show a derived block's source in Text. The store only holds the
 * request. App switches the view (through the normal, draft-safe view switch) and selects the
 * source block, then clears the request. Nothing is written to a document.
 */
export interface OpenSourceRequest {
  /** The source block to select, or null when the source is the document title. */
  blockId: string | null;
  nonce: number;
}

interface NavigationState {
  openSourceRequest: OpenSourceRequest | null;
  requestOpenSource: (blockId: string | null) => void;
  clearOpenSource: () => void;
}

let nonce = 0;

export const useNavigationStore = create<NavigationState>((set) => ({
  openSourceRequest: null,
  requestOpenSource: (blockId) => set({ openSourceRequest: { blockId, nonce: ++nonce } }),
  clearOpenSource: () => set({ openSourceRequest: null }),
}));

/**
 * The first source of a derived block that exists in the document: a block id, "title", or null
 * when no source can be shown (no origin, or the source block is gone).
 */
export function firstSourceOf(
  block: Pick<ContentBlock, "origin">,
  blocks: ReadonlyArray<Pick<ContentBlock, "id">>,
): { kind: "block"; blockId: string } | { kind: "title" } | null {
  for (const ref of block.origin?.refs ?? []) {
    if (ref.kind === "title") return { kind: "title" };
    if (blocks.some((b) => b.id === ref.blockId)) return { kind: "block", blockId: ref.blockId };
  }
  return null;
}

/** Explicit "Open source". Returns false when there is no source to show. */
export function openSource(
  block: Pick<ContentBlock, "origin">,
  blocks: ReadonlyArray<Pick<ContentBlock, "id">>,
  store: Pick<NavigationState, "requestOpenSource"> = useNavigationStore.getState(),
): boolean {
  const source = firstSourceOf(block, blocks);
  if (!source) return false;
  store.requestOpenSource(source.kind === "title" ? null : source.blockId);
  return true;
}
