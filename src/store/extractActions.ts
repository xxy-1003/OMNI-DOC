import { create } from "zustand";
import type { ViewId } from "@shared/assistant";
import type { ExtractionResult } from "../core/views/extract/types";
import { extractFlowchart } from "../core/views/extract/flowchart";
import { extractGrid } from "../core/views/extract/grid";
import { extractMindMap } from "../core/views/extract/mindmap";
import type { OmniDocument } from "../core/document";
import { useAiStatusStore } from "./aiStatusStore";
import { useChatStore, type ChatState } from "./chatStore";
import { useDocumentStore } from "./documentStore";
import { useProposalStore, type Proposal, type ProposalState } from "./proposalStore";

/**
 * Rule-based extraction into a view (design 12, 6.4; NR10.5, NR5.1, NR5.5).
 *
 * `runExtraction` runs a rule extractor (no AI) on the open document when the user asks, and makes a
 * Proposal of source "extractor". It never writes to the document: only applyProposal does.
 * `improveWithAI` only sends a chat message through the existing chat flow.
 */
export type ExtractView = "grid" | "mindmap" | "flowchart";

const EXTRACTORS: Record<ExtractView, (doc: OmniDocument) => ExtractionResult> = {
  grid: extractGrid,
  mindmap: extractMindMap,
  flowchart: extractFlowchart,
};

export const EXTRACT_VIEW_NAME: Record<ExtractView, string> = {
  grid: "Grid",
  mindmap: "Mind Map",
  flowchart: "Flowchart",
};

const IMPROVE_MESSAGE: Record<ExtractView, string> = {
  grid: "Extract a table from this document",
  mindmap: "Extract a mind map from this document",
  flowchart: "Extract a flowchart from this document",
};

/** Fallback shown instead of a button action when the AI is not available. The status store gives the real wording. */
export const AI_UNAVAILABLE_MESSAGE = "AI is not available right now. You can still extract with rules and edit by hand.";

/** The reason the last extraction of a view found nothing. Display only. */
interface ExtractPanelState {
  empty: Partial<Record<ExtractView, { reason: string; documentId: string }>>;
  setEmpty: (view: ExtractView, value: { reason: string; documentId: string } | undefined) => void;
}

export const useExtractPanelStore = create<ExtractPanelState>((set) => ({
  empty: {},
  setEmpty: (view, value) =>
    set((s) => {
      const empty = { ...s.empty };
      if (value) empty[view] = value;
      else delete empty[view];
      return { empty };
    }),
}));

export interface ExtractDeps {
  documentStore: { getState: () => { document: OmniDocument } };
  proposalStore: { getState: () => ProposalState };
}

const defaultDeps = (): ExtractDeps => ({ documentStore: useDocumentStore, proposalStore: useProposalStore });

export type ExtractOutcome = { kind: "proposal"; proposal: Proposal } | { kind: "empty"; reason: string };

const isExtractor = (view: ExtractView) => (p: Proposal) => p.source === "extractor" && p.targetView === view;

/** Runs the rule extractor of `view` on the document as it is now. Writes nothing to the document. */
export function runExtraction(view: ExtractView, deps: ExtractDeps = defaultDeps()): ExtractOutcome {
  const document = deps.documentStore.getState().document;
  const proposals = deps.proposalStore.getState();
  const result = EXTRACTORS[view](document);

  if (result.empty || result.changeSet.operations.length === 0) {
    const reason = result.empty?.reason ?? "Nothing to extract.";
    // The earlier proposal of this view IN THIS DOCUMENT is out of date by this run: drop it, create
    // no new one. Another document's proposals are never touched (kiroween R19.2).
    proposals.discardPending("Replaced by a newer extraction.", (p) => isExtractor(view)(p) && p.documentId === document.id);
    useExtractPanelStore.getState().setEmpty(view, { reason, documentId: document.id });
    return { kind: "empty", reason };
  }

  useExtractPanelStore.getState().setEmpty(view, undefined);
  const { blocksAdded, relationshipsAdded } = result.stats;
  const proposal = proposals.add({
    kind: "changes",
    source: "extractor",
    documentId: document.id,
    baseDocument: document,
    reply: `Extracted ${blocksAdded} item${blocksAdded === 1 ? "" : "s"} and ${relationshipsAdded} connection${relationshipsAdded === 1 ? "" : "s"} for the ${EXTRACT_VIEW_NAME[view]}, using rules (no AI).`,
    changeSet: result.changeSet,
    warnings: result.warnings,
    intent: "extract",
    targetView: view,
    requestView: view,
  });
  return { kind: "proposal", proposal };
}

/**
 * Regenerate: re-runs the extractor against the current document. `add` supersedes the stale proposal.
 * Refused (undefined) while another document is open: it would run on the wrong document (R19.4).
 */
export function regenerateExtraction(proposalId: string, deps: ExtractDeps = defaultDeps()): ExtractOutcome | undefined {
  const p = deps.proposalStore.getState().get(proposalId);
  if (!p || p.source !== "extractor" || !p.targetView || p.targetView === "text") return undefined;
  if (deps.documentStore.getState().document.id !== p.documentId) return undefined;
  return runExtraction(p.targetView as ExtractView, deps);
}

export interface ImproveDeps {
  chat: { getState: () => Pick<ChatState, "send" | "setActiveView" | "setExpanded" | "pending"> };
}

/**
 * "Improve with AI": asks the assistant, through the chat, to extract into this view. It creates no
 * Proposal itself; the reply becomes an assistant Proposal in the chat. Does nothing if unavailable.
 */
export async function improveWithAI(
  view: ExtractView,
  options: { aiAvailable?: boolean } = {},
  deps: ImproveDeps = { chat: useChatStore },
): Promise<boolean> {
  const available = options.aiAvailable ?? useAiStatusStore.getState().status !== "unavailable";
  if (!available) return false;
  const chat = deps.chat.getState();
  if (chat.pending) return false;
  chat.setActiveView(view as ViewId);
  chat.setExpanded(true);
  await chat.send(IMPROVE_MESSAGE[view]);
  return true;
}
