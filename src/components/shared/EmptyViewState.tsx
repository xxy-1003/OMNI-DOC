/**
 * Empty state of the Grid, Mind Map and Flowchart views (design 3.6, 10.5; NR2.7, NR2.8, NR10.5).
 *
 * Display only. Showing it, opening it and leaving it never write to the store or the server. A block
 * is created only when the user presses "Add manually", and then exactly one block of the type the
 * view owns. "Extract" and "Improve with AI" are wired in T5.5: until a handler is passed they are
 * shown disabled with a note, and do nothing.
 */
import { useAiAvailability } from "../../store/aiStatusStore";
import { AI_UNAVAILABLE_MESSAGE } from "../../store/extractActions";
import { hiddenBlockOwners, type OmniDocument } from "../../core/document";
import { joinViewNames, VIEW_LABEL, type EmptyableView } from "./emptyViewActions";


const OWNED_LABEL: Record<EmptyableView, string> = {
  grid: "tables",
  mindmap: "concept nodes",
  flowchart: "steps and decisions",
};

const HEADLINE: Record<EmptyableView, string> = {
  grid: "No tables yet.",
  mindmap: "No Mind Map content yet.",
  flowchart: "No process found yet.",
};

const ADD_LABEL: Record<EmptyableView, string> = {
  grid: "Add manually (table)",
  mindmap: "Add manually (concept)",
  flowchart: "Add manually (process)",
};

export type EmptyViewStateProps = {
  view: EmptyableView;
  document: Pick<OmniDocument, "blocks">;
  onAddManually: () => void;
  /** Rule-based extraction. Wired in T5.5. */
  onExtract?: () => void;
  /** Optional AI improvement. Wired in T5.5. */
  onImproveWithAI?: () => void;
  disabled?: boolean;
  /** Overrides the AI status for "Improve with AI" only. Defaults to the status store. */
  aiAvailable?: boolean;
};

export function EmptyViewState({
  view,
  document,
  onAddManually,
  onExtract,
  onImproveWithAI,
  disabled = false,
  aiAvailable,
}: EmptyViewStateProps) {
  const ai = useAiAvailability();
  const improveAvailable = aiAvailable ?? ai.available;
  const aiMessage = ai.message ?? AI_UNAVAILABLE_MESSAGE;
  const total = document.blocks.length;
  const owners = hiddenBlockOwners(document, view);
  const name = VIEW_LABEL[view];

  return (
    <div className={`view-empty ${view}-empty`} role="region" aria-label={`${name} is empty`}>
      <p>
        <strong>{HEADLINE[view]}</strong>
      </p>
      <p>
        The {name} shows {OWNED_LABEL[view]}. This document has none.
        {view === "flowchart" && " Not every document describes a process, and none will be invented."}
      </p>
      {total > 0 && (
        <p className="view-empty__note">
          {total} other block{total === 1 ? " is" : "s are"} not shown here. {total === 1 ? "It is" : "They are"} kept
          untouched, and shown in the {joinViewNames(owners)} view{owners.length === 1 ? "" : "s"}. Nothing is
          created or changed unless you choose to.
        </p>
      )}
      <div className="view-empty__actions">
        <button
          type="button"
          className="btn btn--sm"
          disabled={!onExtract}
          onClick={onExtract}
          aria-describedby={onExtract ? undefined : `${view}-extract-note`}
        >
          Extract
        </button>
        <button
          type="button"
          className="btn btn--sm"
          disabled={!onImproveWithAI || !improveAvailable}
          onClick={onImproveWithAI}
          aria-describedby={onImproveWithAI && improveAvailable ? undefined : `${view}-ai-note`}
        >
          Improve with AI
        </button>
        <button type="button" className="btn" disabled={disabled} onClick={onAddManually}>
          {ADD_LABEL[view]}
        </button>
      </div>
      {(!onExtract || !onImproveWithAI || !improveAvailable) && (
        <p className="view-empty__note">
          {!onExtract && <span id={`${view}-extract-note`}>Extract is not available yet. </span>}
          {!onImproveWithAI && <span id={`${view}-ai-note`}>Improve with AI is not available yet.</span>}
          {onImproveWithAI && !improveAvailable && <span id={`${view}-ai-note`}>{aiMessage}</span>}
        </p>
      )}
    </div>
  );
}
