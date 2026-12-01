import { create } from "zustand";
import type { ChangeSet, Intent, ScopeExpansion, ViewId } from "@shared/assistant";
import type { FreshnessSnapshot, FreshnessSourceRef, OmniDocument, StaleReason } from "../core/document";
import { captureFreshness } from "../core/document";

/**
 * Proposals: AI-produced changes that are shown to the user first. A Proposal never changes a
 * document by existing. Only an explicit Apply does, and only if it is still fresh.
 *
 *   assistant         a reply from POST /api/ai/chat
 *   legacy-edit       a result from POST /api/ai/edit
 *   extractor         an extraction into a view (built later)
 *   update            an update of derived blocks (built later)
 *   legacy-generate   a result from POST /api/ai/generate (a NEW document, not yet created)
 */
export type ProposalSource = "assistant" | "extractor" | "update" | "legacy-edit" | "legacy-generate";
export type ProposalStatus = "pending" | "applied" | "discarded" | "stale" | "failed";
/** The server Intent plus "update" (type only for now; the update intent is built later). */
export type ProposalIntent = Intent | "update";

/** One derived block an update Proposal rewrites, as the confirmation shows it. */
export interface UpdateBlockInfo {
  blockId: string;
  blockType: string;
  /** Old and new text (a table lists only the rows that change, one per line). */
  before: string;
  after: string;
  /** The block was edited by hand, or its baseline is unknown: needs the second confirmation. */
  needsConfirmation: boolean;
}

/** What an update Proposal (source "update") knows about itself, for the confirmation and for regenerating it. */
export interface UpdateProposalInfo {
  title: string;
  scope: "block" | "all";
  /** The blocks asked for ("block"), or those planned ("all"). */
  blockIds: string[];
  view?: ViewId;
  /** A per-row table update: the one row it was made for (kept so Regenerate stays per-row). */
  rowKey?: string;
  blocks: UpdateBlockInfo[];
  /** True when any block would overwrite an edited or baseline-unknown block. */
  requiresConfirmation: boolean;
}

export interface Proposal {
  id: string;
  /** "changes": edits to an existing document. "new-document": content for a document that does not exist yet. */
  kind: "changes" | "new-document";
  source: ProposalSource;
  /** The document the proposal is for (for "new-document": the document that was open when it was requested). */
  documentId: string;
  /** The document exactly as it was when the request was made. Immutable. */
  baseDocument: OmniDocument;
  /** What this proposal depends on. Captured by `add` from `baseDocument`; re-checked with checkFreshness. */
  freshness: FreshnessSnapshot;
  reply: string;
  changeSet: ChangeSet;
  /** Notes from the server about original content the change touches. */
  warnings: string[];
  intent?: ProposalIntent;
  targetView?: ViewId;
  /** The view that was active when the request was sent (the selection is target scope for it). */
  requestView?: ViewId;
  selectedBlockIds: string[];
  sentMessage?: string;
  scopeExpansion?: ScopeExpansion;
  /** Source "update" only: the title, the per-block old and new text and the confirmation requirement. */
  update?: UpdateProposalInfo;
  /** For "new-document": the title the new document will get. */
  newDocumentTitle?: string;
  /** The chat message that asked for this, so a stale proposal can be re-requested. */
  requestMessageId?: string;
  createdAt: number;
  status: ProposalStatus;
  /** Set while status is "stale": what changed, in plain words. */
  staleReasons?: StaleReason[];
  /** Why it can no longer be applied (status "failed"), or the reason a pending one was discarded. */
  note?: string;
  /** The last reason an Apply attempt did not go through while the proposal stays pending. */
  lastError?: string;
}

export interface NewProposalInput
  extends Omit<Proposal, "id" | "freshness" | "status" | "createdAt" | "warnings" | "selectedBlockIds"> {
  id?: string;
  /**
   * Replaces the captured snapshot. Used by update Proposals, whose derived blocks cite sources as
   * they are NOW (the refs' old text is what the update replaces, so it must not be required to exist).
   */
  freshness?: FreshnessSnapshot;
  warnings?: string[];
  selectedBlockIds?: string[];
  createdAt?: number;
}

const MAX_KEPT = 40;

/** The sources a Proposal cites: the `origin.refs` of the blocks it adds. */
function citedRefsOf(changeSet: ChangeSet): FreshnessSourceRef[] {
  const refs: FreshnessSourceRef[] = [];
  for (const op of changeSet.operations) {
    if (op.op === "addBlock" && op.block.origin) refs.push(...op.block.origin.refs);
  }
  return refs;
}

/**
 * Which earlier proposals a new one replaces: those of the same group in the same document. The two
 * legacy actions (edit, generate) share one group, as one legacy dock shows them.
 */
export function replacementGroup(source: ProposalSource): string {
  return source === "legacy-edit" || source === "legacy-generate" ? "legacy" : source;
}

export interface ProposalState {
  proposals: Record<string, Proposal>;
  /** Oldest first. */
  order: string[];
  /**
   * Adds a pending proposal. A pending or stale proposal of the SAME document and the same kind of
   * request (see `replacementGroup`) is discarded: a newer request of that kind replaces it. A new
   * Extract therefore replaces only earlier Extract proposals; chat, update and legacy proposals, and
   * every proposal of another document, are left alone (kiroween R19.1, R20.4).
   */
  add: (input: NewProposalInput) => Proposal;
  get: (id: string) => Proposal | undefined;
  pending: () => Proposal[];
  markApplied: (id: string) => void;
  markFailed: (id: string, reason: string) => void;
  setLastError: (id: string, message: string | undefined) => void;
  /** pending or stale -> stale, with the reasons. Applied, discarded and failed proposals are left alone. */
  markStale: (id: string, reasons: StaleReason[]) => void;
  /** stale -> pending again (the document is back to what the proposal depends on). */
  markFresh: (id: string) => void;
  /** Leaves the document untouched. Only the proposal's own status changes. */
  discard: (id: string, note?: string) => void;
  discardPending: (note: string, filter?: (p: Proposal) => boolean) => void;
  clear: () => void;
}

export function createProposalStore() {
  let counter = 0;
  return create<ProposalState>((set, get) => {
    const update = (id: string, patch: Partial<Proposal>) =>
      set((s) => (s.proposals[id] ? { proposals: { ...s.proposals, [id]: { ...s.proposals[id], ...patch } } } : s));

    return {
      proposals: {},
      order: [],

      add: (input) => {
        const id = input.id ?? `proposal-${Date.now().toString(36)}-${++counter}`;
        const proposal: Proposal = {
          ...input,
          id,
          warnings: input.warnings ?? [],
          selectedBlockIds: input.selectedBlockIds ?? [],
          freshness: input.freshness ?? captureFreshness(input.baseDocument, input.changeSet, citedRefsOf(input.changeSet)),
          createdAt: input.createdAt ?? Date.now(),
          status: "pending",
        };
        set((s) => {
          const proposals = { ...s.proposals };
          for (const p of Object.values(proposals)) {
            if (
              (p.status === "pending" || p.status === "stale") &&
              p.documentId === proposal.documentId &&
              replacementGroup(p.source) === replacementGroup(proposal.source)
            ) {
              proposals[p.id] = { ...p, status: "discarded", staleReasons: undefined, note: "Replaced by a newer request." };
            }
          }
          proposals[id] = proposal;
          let order = [...s.order, id];
          // Keep the list bounded; never drop a pending or stale proposal.
          while (order.length > MAX_KEPT) {
            const drop = order.find((x) => proposals[x].status !== "pending" && proposals[x].status !== "stale");
            if (!drop) break;
            delete proposals[drop];
            order = order.filter((x) => x !== drop);
          }
          return { proposals, order };
        });
        return proposal;
      },

      get: (id) => get().proposals[id],
      pending: () => get().order.map((id) => get().proposals[id]).filter((p) => p && p.status === "pending"),

      markApplied: (id) => update(id, { status: "applied", lastError: undefined }),
      markFailed: (id, reason) => update(id, { status: "failed", note: reason }),
      setLastError: (id, message) => update(id, { lastError: message }),

      markStale: (id, reasons) => {
        const p = get().proposals[id];
        if (p && (p.status === "pending" || p.status === "stale")) update(id, { status: "stale", staleReasons: reasons });
      },
      markFresh: (id) => {
        const p = get().proposals[id];
        if (p && p.status === "stale") update(id, { status: "pending", staleReasons: undefined });
      },

      discard: (id, note) => {
        const p = get().proposals[id];
        if (p && (p.status === "pending" || p.status === "stale")) {
          update(id, { status: "discarded", staleReasons: undefined, ...(note ? { note } : {}) });
        }
      },

      /** Discards the pending and the stale proposals that match. A stale one is still waiting for a decision. */
      discardPending: (note, filter) =>
        set((s) => {
          const proposals = { ...s.proposals };
          for (const p of Object.values(proposals)) {
            if ((p.status === "pending" || p.status === "stale") && (!filter || filter(p))) {
              proposals[p.id] = { ...p, status: "discarded", staleReasons: undefined, note };
            }
          }
          return { proposals };
        }),

      clear: () => set({ proposals: {}, order: [] }),
    };
  });
}

export const useProposalStore = createProposalStore();
