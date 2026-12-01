import { useMemo } from "react";
import { useStore } from "zustand";

import { useAiAvailability } from "../../store/aiStatusStore";
import { useDocumentStore } from "../../store/documentStore";
import {
  AI_UNAVAILABLE_MESSAGE,
  EXTRACT_VIEW_NAME,
  improveWithAI,
  regenerateExtraction,
  runExtraction,
  useExtractPanelStore,
  type ExtractView,
} from "../../store/extractActions";
import { applyProposal, discardProposal } from "../../store/proposalActions";
import { useProposalStore } from "../../store/proposalStore";
import { reviewableForDocument } from "../../store/proposalVisibility";
import { ProposalCard } from "../chat/ProposalCard";

/** Toolbar button. Runs the rule extractor when pressed. Nothing runs automatically. */
export function ExtractButton({ view }: { view: ExtractView }) {
  return (
    <button
      type="button"
      className="btn btn--sm"
      title={`Propose ${EXTRACT_VIEW_NAME[view]} content from the document, using rules (no AI)`}
      onClick={() => runExtraction(view)}
    >
      Extract
    </button>
  );
}

/**
 * Where the extractor Proposals of one view wait for review. Nothing is changed until Apply.
 * Shows why an extraction found nothing. "Improve with AI" sends a chat request, only when pressed.
 */
export function ExtractProposalPanel({ view, aiAvailable }: { view: ExtractView; aiAvailable?: boolean }) {
  // The status decides "Improve with AI" only. An explicit prop overrides it (tests, embedding).
  const ai = useAiAvailability();
  const improveAvailable = aiAvailable ?? ai.available;
  const byId = useStore(useProposalStore, (s) => s.proposals);
  const order = useStore(useProposalStore, (s) => s.order);
  const documentId = useStore(useDocumentStore, (s) => s.document.id);
  const loading = useStore(useDocumentStore, (s) => s.isLoading);
  const empty = useStore(useExtractPanelStore, (s) => s.empty[view]);
  // Only this document's Proposals: another document's stay in the store, hidden (R4).
  const proposals = useMemo(
    () => reviewableForDocument(byId, order, documentId, (p) => p.source === "extractor" && p.targetView === view),
    [byId, order, view, documentId],
  );
  const emptyReason = empty && empty.documentId === documentId ? empty.reason : undefined;
  if (proposals.length === 0 && !emptyReason) return null;

  return (
    <div className="extract-panel" aria-label={`${EXTRACT_VIEW_NAME[view]} extraction`}>
      {emptyReason && proposals.length === 0 && (
        <p className="extract-panel__empty" role="status">
          {emptyReason} Nothing was changed.
        </p>
      )}
      {proposals.map((p) => (
        <ProposalCard
          key={p.id}
          proposalId={p.id}
          chatBusy={loading}
          onApply={async (confirmed) => {
            await applyProposal(p.id, { confirmed });
          }}
          onDiscard={() => discardProposal(p.id)}
          onRegenerate={p.documentId === documentId ? () => void regenerateExtraction(p.id) : undefined}
        />
      ))}
      <ImproveButton view={view} aiAvailable={improveAvailable} message={ai.message ?? undefined} />
    </div>
  );
}

export function ImproveButton({
  view,
  aiAvailable = true,
  message = AI_UNAVAILABLE_MESSAGE,
}: {
  view: ExtractView;
  aiAvailable?: boolean;
  /** The friendly note shown when AI is unavailable. */
  message?: string;
}) {
  return (
    <div className="extract-panel__ai">
      <button
        type="button"
        className="btn btn--sm"
        disabled={!aiAvailable}
        onClick={() => void improveWithAI(view, { aiAvailable })}
      >
        Improve with AI
      </button>
      {!aiAvailable && <span className="toolbar-hint">{message}</span>}
    </div>
  );
}
