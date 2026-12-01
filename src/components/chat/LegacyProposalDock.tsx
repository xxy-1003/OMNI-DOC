import { useMemo } from "react";
import { useStore } from "zustand";

import { useDocumentStore } from "../../store/documentStore";
import { applyProposal, discardProposal } from "../../store/proposalActions";
import { useProposalStore, type Proposal } from "../../store/proposalStore";
import { reviewableForDocument } from "../../store/proposalVisibility";
import { ProposalCard } from "./ProposalCard";

/**
 * Proposals that did not come from the chat (the older AI edit and AI generate actions).
 * They wait here for review. Nothing is created or changed until the user applies one.
 * A stale one stays here, with its reasons, until it is regenerated or discarded.
 * Update Proposals (source "update") are not shown here: they have their own before and after
 * confirmation (UpdateConfirmPanel, the node inspector and the derived sheet).
 */
export function LegacyProposalDock() {
  // Select the stored objects (stable references) and derive the list afterwards. A selector that
  // builds a new array on every call makes React re-render forever.
  const byId = useStore(useProposalStore, (s) => s.proposals);
  const order = useStore(useProposalStore, (s) => s.order);
  const openDocumentId = useStore(useDocumentStore, (s) => s.document.id);
  const loading = useStore(useDocumentStore, (s) => s.isLoading);
  // Only this document's Proposals: another document's stay in the store, hidden (R4).
  const proposals = useMemo(
    () =>
      reviewableForDocument(byId, order, openDocumentId, (p) => p.source !== "assistant" && p.source !== "extractor" && p.source !== "update"),
    [byId, order, openDocumentId],
  );
  if (proposals.length === 0) return null;

  // Regenerate runs the same request again against the document as it is now. `add` then supersedes
  // the stale proposal. Extractor proposals are shown in their view panel; update proposals get their hook when built.
  const regenerate = (p: Proposal): (() => void) | undefined => {
    if (p.documentId !== openDocumentId) return undefined;
    if (p.source === "legacy-edit" && p.sentMessage) {
      const instruction = p.sentMessage;
      return () => void useDocumentStore.getState().editAIDocument(instruction);
    }
    return undefined;
  };

  return (
    <div className="legacy-proposals" aria-label="AI proposals">
      {proposals.map((p) => (
        <ProposalCard
          key={p.id}
          proposalId={p.id}
          chatBusy={loading}
          onApply={async (confirmed) => {
            await applyProposal(p.id, { confirmed });
          }}
          onDiscard={() => discardProposal(p.id)}
          onRegenerate={regenerate(p)}
        />
      ))}
    </div>
  );
}
