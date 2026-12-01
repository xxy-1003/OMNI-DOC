import type { ApplyAssistantResult } from "./documentStore";
import { useDocumentStore } from "./documentStore";
import { useProposalStore, type Proposal, type ProposalState } from "./proposalStore";
import type { UndoRecord } from "../core/document";
import { belongsToOpenDocument } from "./proposalVisibility";

/**
 * Apply and discard for Proposals. This is the only way a Proposal reaches a document.
 *
 * Apply goes through documentStore.applyAssistantChangeSet, which, after saving any pending
 * edits into the document, refuses the change when:
 *   - something the proposal depends on changed (its freshness snapshot)    (stale-proposal)
 *   - it edits or deletes original text and the user has not confirmed       (source-protected)
 *   - it reaches outside the user's selection without a valid reason         (out-of-scope)
 *   - it no longer fits the document                                          (stale / missing-id / ...)
 * and otherwise applies it atomically, saves it and records an undo entry.
 *
 * Discard changes only the proposal. The document is never touched.
 */

type DocumentStoreLike = { getState: () => ReturnType<typeof useDocumentStore.getState> };
type ProposalStoreLike = { getState: () => ProposalState };

export interface ProposalDeps {
  documentStore: DocumentStoreLike;
  proposalStore: ProposalStoreLike;
}

const defaultDeps = (): ProposalDeps => ({ documentStore: useDocumentStore, proposalStore: useProposalStore });

type StoreApplyError = Extract<ApplyAssistantResult, { ok: false }>["error"];

/** Plain-language reason an apply was refused. Always ends by saying nothing was changed. */
export function describeApplyError(error: StoreApplyError): string {
  switch (error.kind) {
    case "missing-id":
      return `The proposal refers to blocks that do not exist (${error.ids.join(", ")}). Nothing was changed.`;
    case "invalid-relationship":
      return `The proposal contains invalid connections (${error.reason}). Nothing was changed.`;
    case "stale":
      return `Blocks this proposal changes were edited after it was made (${error.items.map((i) => i.id ?? i.key).join(", ")}). Nothing was changed.`;
    case "out-of-scope":
      return `${error.message} Nothing was changed.`;
    default:
      return error.message.endsWith("Nothing was changed.") || error.message.endsWith("Nothing was applied.")
        ? error.message
        : `${error.message} Nothing was changed.`;
  }
}

export type ApplyProposalOutcome =
  | { ok: true; record: UndoRecord | null; saveError?: string; createdDocumentId?: string }
  | {
      ok: false;
      /**
       * not-pending         already applied, discarded or failed
       * other-document      the proposal is for a document that is not open
       * stale               something the proposal depends on changed (status "stale", or refused at apply time). Never applied.
       * needs-confirmation  original text would change and the user has not confirmed (stays pending)
       * retry-later         the store was busy or could not save pending edits (stays pending)
       * failed              the proposal cannot be applied; it is marked failed
       */
      reason: "not-pending" | "other-document" | "stale" | "needs-confirmation" | "retry-later" | "failed";
      message: string;
      error?: StoreApplyError;
    };

export async function applyProposal(
  proposalId: string,
  options: { confirmed?: boolean } = {},
  deps: ProposalDeps = defaultDeps()
): Promise<ApplyProposalOutcome> {
  const proposals = deps.proposalStore.getState();
  const proposal = proposals.get(proposalId);
  if (proposal?.status === "stale") {
    // Out of date: never applied. The reasons come from the store (design 6.4).
    const reasons = (proposal.staleReasons ?? []).map((r) => r.message).join(" ");
    return { ok: false, reason: "stale", message: `${reasons || "This proposal is out of date."} Nothing was changed.` };
  }
  if (!proposal || proposal.status !== "pending") {
    return { ok: false, reason: "not-pending", message: "This proposal can no longer be applied." };
  }
  return proposal.kind === "new-document"
    ? applyNewDocument(proposal, deps)
    : applyChanges(proposal, options.confirmed === true, deps);
}

async function applyChanges(proposal: Proposal, confirmed: boolean, deps: ProposalDeps): Promise<ApplyProposalOutcome> {
  const documents = deps.documentStore.getState();
  const proposals = deps.proposalStore.getState();

  if (documents.document.id !== proposal.documentId) {
    const message = "This proposal was made for a different document. Open that document to apply it.";
    proposals.setLastError(proposal.id, message);
    return { ok: false, reason: "other-document", message };
  }

  // An update that would overwrite an edited block, or one whose baseline is unknown (so edits cannot
  // be told apart), needs the second confirmation even where the change-set classifier cannot see it.
  if (proposal.update?.requiresConfirmation && !confirmed) {
    const message = "This update overwrites content that may have been edited and needs your explicit approval. Nothing was changed.";
    proposals.setLastError(proposal.id, message);
    return { ok: false, reason: "needs-confirmation", message };
  }

  const result = await documents.applyAssistantChangeSet(proposal.documentId, proposal.changeSet, {
    selectedBlockIds: proposal.selectedBlockIds,
    // The selection is target scope for the view the request was sent from only.
    ...(proposal.targetView ? { targetView: proposal.targetView } : {}),
    ...(proposal.requestView ? { activeView: proposal.requestView } : {}),
    sentMessage: proposal.sentMessage,
    scopeExpansion: proposal.scopeExpansion,
    freshness: proposal.freshness,
    // Original text is changed only if the user explicitly confirmed.
    confirmedSourceChange: confirmed,
  });

  if (result.ok) {
    proposals.markApplied(proposal.id);
    return { ok: true, record: result.record, ...(result.saveError ? { saveError: result.saveError } : {}) };
  }

  const { error } = result;
  switch (error.kind) {
    case "stale-proposal":
      proposals.setLastError(proposal.id, error.message);
      return { ok: false, reason: "stale", message: error.message, error };
    case "source-protected":
      proposals.setLastError(proposal.id, error.message);
      return { ok: false, reason: "needs-confirmation", message: error.message, error };
    case "busy":
    case "pending-edits":
      proposals.setLastError(proposal.id, error.message);
      return { ok: false, reason: "retry-later", message: error.message, error };
    case "document-changed":
      proposals.setLastError(proposal.id, error.message);
      return { ok: false, reason: "other-document", message: error.message, error };
    default: {
      // Out of scope, or it no longer fits the document: it can never be applied as it is.
      const message = describeApplyError(error);
      proposals.markFailed(proposal.id, message);
      return { ok: false, reason: "failed", message, error };
    }
  }
}

async function applyNewDocument(proposal: Proposal, deps: ProposalDeps): Promise<ApplyProposalOutcome> {
  const documents = deps.documentStore.getState();
  const proposals = deps.proposalStore.getState();
  const title = proposal.newDocumentTitle?.trim() || "Untitled document";
  const before = documents.document.id;

  // The user approved: only now is the document created on the server.
  await documents.createDocument(title);
  const created = deps.documentStore.getState();
  const exists = created.document.id !== before && created.documents.some((d) => d.id === created.document.id);
  if (!exists) {
    const message = created.error ?? "The new document could not be created. Nothing was changed.";
    proposals.setLastError(proposal.id, message);
    return { ok: false, reason: "retry-later", message };
  }

  const newId = created.document.id;
  const result = await created.applyAssistantChangeSet(newId, proposal.changeSet, {});
  if (result.ok) {
    proposals.markApplied(proposal.id);
    return { ok: true, record: result.record, createdDocumentId: newId, ...(result.saveError ? { saveError: result.saveError } : {}) };
  }
  const message = `The document "${title}" was created, but its content could not be added: ${describeApplyError(result.error)}`;
  proposals.markFailed(proposal.id, message);
  return { ok: false, reason: "failed", message, error: result.error };
}

/**
 * Marks the proposal discarded. The document is not read, changed or saved. Refused (false) for a
 * Proposal of another document while that document is not open: a stale card must never discard it
 * (kiroween R20.3).
 */
export function discardProposal(proposalId: string, note?: string, deps: ProposalDeps = defaultDeps()): boolean {
  const proposal = deps.proposalStore.getState().get(proposalId);
  if (!proposal) return false;
  if (!belongsToOpenDocument(proposal, deps.documentStore.getState().document.id)) return false;
  deps.proposalStore.getState().discard(proposalId, note);
  return true;
}
