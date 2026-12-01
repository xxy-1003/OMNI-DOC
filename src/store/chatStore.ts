import { create } from "zustand";
import type { StoreApi } from "zustand";

import type { AssistantResponse, ChatRequest, ViewId } from "@shared/assistant";
import { MAX_HISTORY, MAX_MESSAGE_LENGTH, validateMessageText } from "@shared/assistant";
import type { ChangeSummary, Conflict, OmniDocument, UndoResolution } from "../core/document";
import { isVisibleIn } from "../core/document";
import { checkUpdateResponse } from "../core/views/aiUpdate";
import { planUpdate } from "../core/views/sync";
import { sendChatMessage } from "../services/api";
import { ensureAiNotice } from "./aiNoticeStore";
import { friendlyFailureMessage, isAiFailureCode, useAiStatusStore } from "./aiStatusStore";
import { useDocumentStore } from "./documentStore";
import type { ApplyAssistantResult } from "./documentStore";
import { applyProposal as applyProposalAction, discardProposal as discardProposalAction } from "./proposalActions";
import { captureFreshness } from "../core/document";
import "./proposalFreshness";
import { useProposalStore } from "./proposalStore";
import type { ProposalState } from "./proposalStore";
import { belongsToOpenDocument } from "./proposalVisibility";
import { linkAiTableRows, restrictTableUpdateToRow } from "../core/views/aiRowLinks";
import type { ChangeSet } from "@shared/assistant/changeSet";

/** Row links for each AI table an answer adds (kiroween R21). Other operations are left as they are. */
function linkAiTablesInChangeSet(changeSet: ChangeSet, doc: OmniDocument): ChangeSet {
  let changed = false;
  const operations = changeSet.operations.map((op) => {
    if (op.op !== "addBlock" || op.block.type !== "table") return op;
    const linked = linkAiTableRows(op.block, doc);
    if (linked === op.block) return op;
    changed = true;
    return { ...op, block: linked };
  });
  return changed ? { ...changeSet, operations } : changeSet;
}

/** "Update row": the answer's update of the table, reduced to the one row the user chose. */
function restrictRowUpdate(changeSet: ChangeSet, doc: OmniDocument, rowKey: string): { ok: true; changeSet: ChangeSet } | { ok: false; reason: string } {
  if (changeSet.operations.length !== 1) return { ok: false, reason: "the answer did not update exactly one table" };
  const op = changeSet.operations[0];
  if (op.op !== "updateBlock" || op.changes.content === undefined) return { ok: false, reason: "the answer did not update the table" };
  const base = doc.blocks.find((b) => b.id === op.id);
  if (!base) return { ok: false, reason: "the table no longer exists" };
  const r = restrictTableUpdateToRow(base, op.changes.content, rowKey, doc);
  if (!r.ok) return r;
  return { ok: true, changeSet: { ...changeSet, operations: [{ ...op, changes: { ...op.changes, content: r.content, origin: r.origin } }] } };
}
import { useSelectionStore } from "./selectionStore";

export const CHAT_TIMEOUT_MS = 60_000;
export const MAX_SELECTED_BLOCKS = 500;

export type ChatMessage = {
  id: string;
  role: "user" | "assistant" | "error";
  text: string;
  createdAt: string;
  change?: { recordId: string; summary: ChangeSummary; undone?: boolean };
  retryForMessageId?: string; // on error messages: the user message to re-send
  conflict?: { recordId: string; conflicts: Conflict[] };
  expansionNotice?: { quote: string; blockCount: number };
  /** The assistant reply is a Proposal. Nothing in it has been applied until the user applies it. */
  proposalId?: string;
  /** On the user message of an explicit update (not of a chat message): the blocks the user asked to update. */
  updateBlockIds?: string[];
  /** "Update row" on an AI table with row links: only this row is taken from the answer (kiroween R21). */
  updateRowKey?: string;
};

/** What `requestUpdate` did. Nothing is sent when no listed block can be updated by the AI. */
export type UpdateRequestOutcome =
  | { sent: true; skipped: Array<{ blockId: string; reason: string }> }
  | { sent: false; skipped: Array<{ blockId: string; reason: string }> };

export type PendingRequest = {
  requestId: string;
  messageId: string;
  sentMessage: string;
  selectedBlockIds: string[];
  /** The view that was active when the request was sent. */
  requestView?: ViewId;
  /** The document exactly as it was when the request was made. */
  baseDocument: OmniDocument;
  /** Set only for an explicit update request. */
  updateBlockIds?: string[];
  /** Set only for "Update row" on an AI table with row links. */
  updateRowKey?: string;
};

export interface ChatState {
  messages: ChatMessage[];
  expanded: boolean;
  draft: string;
  pending: PendingRequest | null;
  activeView: ViewId;
  send: (text: string) => Promise<void>;
  retry: (failedMessageId: string) => Promise<void>;
  /**
   * Explicit user action only ("Update from text", "Update all unedited" on AI-built blocks): asks the
   * server to refresh the listed blocks with the `update` intent. `send` never does this, so a chat
   * message such as "update the mind map" cannot produce update operations (design 6.6, NR14.13).
   * The result is a normal chat Proposal (source "assistant", intent "update").
   */
  requestUpdate: (blockIds: readonly string[], opts?: { rowKey?: string }) => Promise<UpdateRequestOutcome>;
  newConversation: () => void;
  setExpanded: (v: boolean) => void;
  setDraft: (t: string) => void;
  setActiveView: (v: ViewId) => void;
  undo: (recordId?: string, resolution?: UndoResolution) => Promise<void>;
  /** Applies a proposal the user has reviewed. `confirmed` is the explicit approval to change original text. */
  applyProposal: (proposalId: string, confirmed?: boolean) => Promise<void>;
  /** Discards a proposal. The document is not touched. */
  discardProposal: (proposalId: string) => void;
  /**
   * Re-sends the request that produced a proposal. Refused while another document is open, because the
   * request would run against the wrong document (kiroween R20.3).
   */
  regenerateProposal: (proposalId: string) => Promise<void>;
}

type DocumentStoreState = ReturnType<typeof useDocumentStore.getState>;

export interface ChatDeps {
  sendChat: (req: ChatRequest, opts: { signal?: AbortSignal }) => Promise<AssistantResponse>;
  documentStore: { getState: () => DocumentStoreState };
  /** Where proposals are kept. Defaults to the shared proposal store. */
  proposalStore?: { getState: () => ProposalState };
  now: () => number;
  timeoutMs: number;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
  /** Current selection, read at send time only. Defaults to the selection store. */
  getSelection?: () => readonly string[];
  /** Id generator. Defaults to crypto.randomUUID. */
  newId?: () => string;
  /**
   * First-AI-use gate (T13.8). Returns true to go ahead, or a promise that settles true once the
   * privacy notice is acknowledged and false when the user cancels. Defaults to the real gate,
   * which always says true in local mode.
   */
  ensureAiNotice?: () => true | Promise<boolean>;
}

type Outcome =
  | { kind: "response"; response: AssistantResponse }
  | { kind: "failure"; error: unknown }
  | { kind: "timeout" };

export function createChatStore(deps: ChatDeps): StoreApi<ChatState> {
  const newId = deps.newId ?? (() => crypto.randomUUID());
  const getSelection = deps.getSelection ?? (() => useSelectionStore.getState().selectedBlockIds);
  const timestamp = () => new Date(deps.now()).toISOString();
  const noticeGate = deps.ensureAiNotice ?? ensureAiNotice;

  // Per-request resources and a conversation epoch (bumped by newConversation)
  // so that work finishing after a reset never touches the new conversation.
  let timer: unknown = null;
  let controller: AbortController | null = null;
  let epoch = 0;

  return create<ChatState>((set, get) => {
    const append = (message: Omit<ChatMessage, "id" | "createdAt">): ChatMessage => {
      const full: ChatMessage = { id: newId(), createdAt: timestamp(), ...message };
      set((s) => ({ messages: [...s.messages, full] }));
      return full;
    };

    const errorMessage = (text: string, retryForMessageId?: string) =>
      append({ role: "error", text, ...(retryForMessageId ? { retryForMessageId } : {}) });

    const releaseRequest = () => {
      if (timer !== null) deps.clearTimeout(timer);
      timer = null;
      controller = null;
    };

    const failureText = (error: unknown): string => {
      if (error instanceof Error && error.message) return error.message;
      return "The assistant request failed.";
    };

    const proposals = () => (deps.proposalStore ?? useProposalStore).getState();

    /** Plain-language text for a refused apply, with whether a fresh request could fix it. */
    const applyFailure = (error: Extract<ApplyAssistantResult, { ok: false }>["error"]) => {
      let text: string;
      let retryable = false;
      switch (error.kind) {
        case "missing-id":
          text = `The assistant referred to blocks that do not exist: ${error.ids.join(", ")}. Nothing was changed.`;
          break;
        case "invalid-relationship":
          text = `The assistant proposed invalid connections (${error.reason}): ${error.relationshipIds.join(", ")}. Nothing was changed.`;
          break;
        case "stale":
          text = `The document changed while the assistant was working (${error.items
            .map((i) => i.id ?? i.key)
            .join(", ")}). Nothing was changed.`;
          retryable = true;
          break;
        case "stale-proposal":
          text = `${error.message} Nothing was changed.`;
          retryable = true;
          break;
        case "document-changed":
          text = "The document changed, so the assistant's response was discarded. Nothing was changed.";
          break;
        case "out-of-scope": {
          const ids = [
            ...new Set(error.violations.map((v) => v.id).filter((id): id is string => !!id)),
          ];
          const condition: Record<string, string> = {
            "expansion-missing": "the assistant did not give a scope expansion for blocks outside your selection",
            "targets-invalid": "the scope expansion named blocks that do not exist or are invalid",
            "quote-invalid": "the scope expansion did not quote your request",
            "quote-not-in-message": "the quoted text is not in your message",
            "not-covered": "your message does not cover these blocks",
          };
          text = `The assistant tried to change blocks outside your selection${
            ids.length ? ` (${ids.join(", ")})` : ""
          }: ${condition[error.reason] ?? error.reason}. Nothing was changed.`;
          retryable = true;
          break;
        }
        case "busy":
        case "pending-edits":
          text = `${error.message} Nothing was changed.`;
          retryable = true;
          break;
        default:
          text = `${error.message} Nothing was changed.`;
      }
      return { text, retryable };
    };

    // A response never changes the document. It becomes a Proposal the user reviews, and only
    // an explicit Apply (applyProposal below) reaches the document.
    const receiveResponse = (response: AssistantResponse, request: PendingRequest): void => {
      // The answer belongs to the document the request was sent from, even if the user has switched
      // documents since. An answer naming another document is refused (kiroween R20.5).
      if (response.documentId !== request.baseDocument.id) {
        errorMessage("The assistant answered for a different document. Nothing was changed.", request.messageId);
        return;
      }
      if (request.updateBlockIds) {
        const check = checkUpdateResponse(response.changeSet, request.updateBlockIds, request.baseDocument);
        if (!check.ok || (response.intent !== undefined && response.intent !== "update")) {
          errorMessage(`The update was refused: ${check.ok ? "the answer was not an update" : check.reason}. Nothing was changed.`, request.messageId);
          return;
        }
      } else if (response.intent === "update") {
        // A chat message never asks for an update, so an update answer cannot belong to it.
        errorMessage("The assistant answered with an update that was not requested. Nothing was changed.", request.messageId);
        return;
      }
      if (response.changeSet.operations.length === 0) {
        append({ role: "assistant", text: response.reply });
        return;
      }
      // "Update row": keep only the target row of the answer (kiroween R21).
      let changeSet = response.changeSet;
      if (request.updateBlockIds && request.updateRowKey !== undefined) {
        const restricted = restrictRowUpdate(changeSet, request.baseDocument, request.updateRowKey);
        if (!restricted.ok) {
          errorMessage(`The row update was refused: ${restricted.reason}. Nothing was changed.`, request.messageId);
          return;
        }
        changeSet = restricted.changeSet;
      } else if (!request.updateBlockIds) {
        // A table the assistant adds gets row links when every row matches one source block.
        changeSet = linkAiTablesInChangeSet(changeSet, request.baseDocument);
      }
      // An update replaces content whose cited source text may have changed already (that is why it is
      // updated). `captureFreshness` would require the old cited item or span to still exist, so the
      // snapshot would be stale from the start. The source block's hash (role "source") and the
      // derived block's hash and refs stay in the snapshot and still catch any later change.
      const updateFreshness = request.updateBlockIds
        ? (() => {
            const captured = captureFreshness(request.baseDocument, changeSet);
            return { documentId: captured.documentId, items: captured.items.filter((i) => i.kind !== "item" && i.kind !== "span") };
          })()
        : undefined;
      const proposal = proposals().add({
        kind: "changes",
        source: "assistant",
        ...(updateFreshness ? { freshness: updateFreshness } : {}),
        documentId: request.baseDocument.id,
        baseDocument: request.baseDocument,
        reply: response.reply,
        changeSet,
        warnings: response.warnings ?? [],
        ...(response.intent ? { intent: response.intent } : {}),
        ...(response.targetView ? { targetView: response.targetView } : {}),
        ...(request.requestView ? { requestView: request.requestView } : {}),
        selectedBlockIds: request.selectedBlockIds,
        sentMessage: request.sentMessage,
        ...(request.updateBlockIds ? { intent: "update" as const } : {}),
        ...(response.scopeExpansion ? { scopeExpansion: response.scopeExpansion } : {}),
        requestMessageId: request.messageId,
      });
      append({ role: "assistant", text: response.reply, proposalId: proposal.id });
    };

    // The only place a request ends. The first outcome for a requestId wins;
    // later events find no matching pending request and are ignored.
    const settle = async (requestId: string, outcome: Outcome): Promise<void> => {
      const request = get().pending;
      if (!request || request.requestId !== requestId) return;
      const activeController = controller;
      releaseRequest();
      set({ pending: null });

      if (outcome.kind === "timeout") {
        activeController?.abort();
        errorMessage("The assistant took too long to respond (60 seconds).", request.messageId);
      } else if (outcome.kind === "failure") {
        const code = (outcome.error as { code?: unknown } | null)?.code;
        if (isAiFailureCode(code)) {
          // A friendly notice, with no numbers. Retry is offered only when the server was just busy.
          useAiStatusStore.getState().noteFailure(code);
          errorMessage(
            friendlyFailureMessage(code, (outcome.error as { message?: unknown }).message),
            code === "ai-busy" ? request.messageId : undefined,
          );
        } else {
          errorMessage(failureText(outcome.error), request.messageId);
        }
      } else {
        receiveResponse(outcome.response, request);
      }
    };

    // Read the selection now, never from an earlier send. Document order.
    // Only blocks the active view shows count: the assistant is never given a selection the user
    // cannot see.
    const takeSelection = (): string[] => {
      const doc = deps.documentStore.getState().document;
      const selected = new Set(getSelection());
      const view = get().activeView;
      return doc.blocks.filter((b) => selected.has(b.id) && isVisibleIn(b, view)).map((b) => b.id);
    };

    // What the model is told an earlier assistant message did. A proposal that was not applied
    // changed nothing, and the model must not assume otherwise.
    const historyText = (m: ChatMessage): string => {
      if (!m.proposalId) return m.text;
      const status = proposals().get(m.proposalId)?.status;
      if (status === "applied") return m.text;
      const suffix = `\n[Proposal ${status === "pending" || !status ? "not applied yet" : status}: the document was not changed by this message.]`;
      return m.text.slice(0, MAX_MESSAGE_LENGTH - suffix.length) + suffix;
    };

    const startRequest = async (
      userMessage: ChatMessage,
      selectedBlockIds: string[],
      updateBlockIds?: readonly string[],
      updateRowKey?: string,
    ): Promise<void> => {
      const doc = deps.documentStore.getState().document;
      const messages = get().messages;
      const index = messages.findIndex((m) => m.id === userMessage.id);
      const history = messages
        .slice(0, index < 0 ? messages.length : index)
        .filter((m): m is ChatMessage & { role: "user" | "assistant" } => m.role !== "error")
        .slice(-MAX_HISTORY)
        .map((m) => ({ role: m.role, text: historyText(m) }));

      const requestId = newId();
      const request: ChatRequest = {
        message: userMessage.text,
        document: { ...doc, views: {} },
        view: get().activeView,
        history,
        ...(selectedBlockIds.length > 0 ? { selectedContext: { blockIds: selectedBlockIds } } : {}),
        // Only an explicit update action passes ids here. A chat message never does.
        ...(updateBlockIds && updateBlockIds.length > 0 ? { intent: "update" as const, updateBlockIds: [...updateBlockIds] } : {}),
      };

      // A new request replaces the assistant proposals of THIS document still waiting for review.
      // Another document's proposals stay (kiroween R20.4).
      proposals().discardPending("Replaced by a newer request.", (p) => p.source === "assistant" && p.documentId === doc.id);

      const abort = new AbortController();
      controller = abort;
      set({
        pending: {
          requestId,
          messageId: userMessage.id,
          sentMessage: userMessage.text,
          selectedBlockIds,
          requestView: get().activeView,
          baseDocument: doc,
          ...(request.updateBlockIds ? { updateBlockIds: request.updateBlockIds } : {}),
          ...(request.updateBlockIds && updateRowKey !== undefined ? { updateRowKey } : {}),
        },
      });
      timer = deps.setTimeout(() => {
        void settle(requestId, { kind: "timeout" });
      }, deps.timeoutMs);

      try {
        const response = await deps.sendChat(request, { signal: abort.signal });
        await settle(requestId, { kind: "response", response });
      } catch (error) {
        await settle(requestId, { kind: "failure", error });
      }
    };

    return {
      messages: [],
      expanded: false,
      draft: "",
      pending: null,
      activeView: "text",

      send: async (text) => {
        if (get().pending) return;
        const check = validateMessageText(text);
        if (!check.ok) {
          // Keep the draft so the user can fix it.
          errorMessage(`Message must be 1 to ${MAX_MESSAGE_LENGTH} characters.`);
          set({ expanded: true });
          return;
        }
        // Hosted: the privacy notice comes first. Cancelling keeps the draft and sends nothing.
        const gate = noticeGate();
        if (gate !== true && !(await gate)) return;
        if (get().pending) return;
        const selectedBlockIds = takeSelection();
        if (selectedBlockIds.length > MAX_SELECTED_BLOCKS) {
          // Keep the draft; nothing is sent.
          errorMessage("Select at most 500 blocks");
          set({ expanded: true });
          return;
        }
        const userMessage = append({ role: "user", text });
        set({ draft: "", expanded: true });
        await startRequest(userMessage, selectedBlockIds);
      },

      retry: async (failedMessageId) => {
        if (get().pending) return;
        const retryGate = noticeGate();
        if (retryGate !== true && !(await retryGate)) return;
        if (get().pending) return;
        const failed = get().messages.find((m) => m.id === failedMessageId);
        if (!failed) return;
        const userId = failed.role === "error" ? failed.retryForMessageId : failed.id;
        const userMessage = get().messages.find((m) => m.id === userId && m.role === "user");
        if (!userMessage) return;
        // Drop the error message; the user message is reused, never duplicated.
        set((s) => ({ messages: s.messages.filter((m) => m.id !== failed.id || m.role === "user") }));
        // Retrying an explicit update repeats that explicit action (same blocks, no selection).
        if (userMessage.updateBlockIds) {
          await startRequest(userMessage, [], userMessage.updateBlockIds, userMessage.updateRowKey);
          return;
        }
        // New selection snapshot; the message text is the same.
        const selectedBlockIds = takeSelection();
        if (selectedBlockIds.length > MAX_SELECTED_BLOCKS) {
          errorMessage("Select at most 500 blocks", userMessage.id);
          return;
        }
        await startRequest(userMessage, selectedBlockIds);
      },

      requestUpdate: async (blockIds, opts = {}) => {
        const skipped: Array<{ blockId: string; reason: string }> = [];
        if (get().pending) return { sent: false, skipped };
        // Only AI-built blocks whose sources resolve are sent. Rule-built blocks update without AI.
        const doc = deps.documentStore.getState().document;
        const ids: string[] = [];
        for (const plan of planUpdate(blockIds, doc, { view: get().activeView })) {
          if (plan.ok && plan.kind === "ai") ids.push(plan.blockId);
          else skipped.push({ blockId: plan.blockId, reason: plan.ok ? "rule-built" : plan.reason });
        }
        if (ids.length === 0 || ids.length > MAX_SELECTED_BLOCKS) return { sent: false, skipped };
        const updateGate = noticeGate();
        if (updateGate !== true && !(await updateGate)) return { sent: false, skipped };
        if (get().pending) return { sent: false, skipped };
        const rowKey = opts.rowKey !== undefined && ids.length === 1 ? opts.rowKey : undefined;
        const text =
          rowKey !== undefined
            ? "Update this table row from the text it came from."
            : `Update ${ids.length === 1 ? "this block" : `these ${ids.length} blocks`} from the text they came from.`;
        const userMessage = append({ role: "user", text, updateBlockIds: ids, ...(rowKey !== undefined ? { updateRowKey: rowKey } : {}) });
        set({ expanded: true });
        await startRequest(userMessage, [], ids, rowKey);
        return { sent: true, skipped };
      },

      newConversation: () => {
        epoch += 1;
        const request = get().pending;
        const activeController = controller;
        releaseRequest();
        set({ messages: [], pending: null });
        proposals().discardPending("The conversation was cleared.", (p) => p.source === "assistant");
        // Any later response finds no pending request and is dropped.
        if (request) activeController?.abort();
      },

      setExpanded: (v) => set({ expanded: v }),
      setDraft: (t) => set({ draft: t }),
      setActiveView: (v) => set({ activeView: v }),

      applyProposal: async (proposalId, confirmed = false) => {
        const forEpoch = epoch;
        const proposal = proposals().get(proposalId);
        if (!proposal) return;
        // A stale card of another document must never act on it (kiroween R20.3).
        if (!belongsToOpenDocument(proposal, deps.documentStore.getState().document.id)) return;
        const outcome = await applyProposalAction(
          proposalId,
          { confirmed },
          { documentStore: deps.documentStore, proposalStore: deps.proposalStore ?? useProposalStore },
        );
        if (forEpoch !== epoch) return;

        if (outcome.ok) {
          set((s) => ({
            messages: s.messages.map((m) =>
              m.proposalId === proposalId
                ? {
                    ...m,
                    ...(outcome.record ? { change: { recordId: outcome.record.id, summary: outcome.record.summary } } : {}),
                    ...(proposal.scopeExpansion
                      ? {
                          expansionNotice: {
                            quote: proposal.scopeExpansion.userRequestQuote,
                            blockCount: proposal.scopeExpansion.targets.length,
                          },
                        }
                      : {}),
                  }
                : m,
            ),
          }));
          if (outcome.saveError) {
            errorMessage(`The change was applied but could not be saved: ${outcome.saveError}`);
          }
          return;
        }

        // Refusals that leave the proposal pending are shown on the proposal card itself.
        if (outcome.reason === "failed" && outcome.error) {
          const { text, retryable } = applyFailure(outcome.error);
          errorMessage(text, retryable ? proposal.requestMessageId : undefined);
        }
      },

      discardProposal: (proposalId) => {
        // discardProposalAction refuses a proposal of another document (kiroween R20.3).
        discardProposalAction(proposalId, undefined, {
          documentStore: deps.documentStore,
          proposalStore: deps.proposalStore ?? useProposalStore,
        });
      },

      regenerateProposal: async (proposalId) => {
        const proposal = proposals().get(proposalId);
        if (!proposal?.requestMessageId) return;
        if (!belongsToOpenDocument(proposal, deps.documentStore.getState().document.id)) return;
        await get().retry(proposal.requestMessageId);
      },

      undo: async (recordId, resolution = { mode: "auto" }) => {
        const docStore = deps.documentStore.getState();
        const targetId =
          recordId ?? [...docStore.undoLog].reverse().find((r) => r.status === "applied")?.id;
        const result = await docStore.undoAssistantChange(recordId, resolution);

        if (result.ok) {
          set((s) => ({
            messages: s.messages.map((m) =>
              m.change?.recordId === result.recordId
                ? { ...m, change: { ...m.change, undone: true }, conflict: undefined }
                : m,
            ),
          }));
          const skipped = result.skipped.length
            ? ` Left ${result.skipped.length} changed item(s) as they are: ${result.skipped
                .map((c) => c.label)
                .join(", ")}.`
            : "";
          append({ role: "assistant", text: `Undid the assistant's change.${skipped}` });
          if (result.saveError) {
            errorMessage(`The undo was applied but could not be saved: ${result.saveError}`);
          }
          return;
        }

        if (result.reason === "conflicts" && targetId) {
          const conflicts = result.conflicts;
          set((s) => ({
            messages: s.messages.map((m) =>
              m.change?.recordId === targetId ? { ...m, conflict: { recordId: targetId, conflicts } } : m,
            ),
          }));
          return;
        }

        const reasons: Record<string, string> = {
          "nothing-to-undo": "There is no assistant change to undo.",
          "not-found": "That assistant change can no longer be undone.",
          busy: "Wait for the document to finish loading, then try again.",
          "pending-edits": "Unable to save pending edits, so nothing was undone.",
        };
        errorMessage(reasons[result.reason] ?? "Unable to undo the assistant's change.");
      },
    };
  });
}

export const useChatStore = createChatStore({
  sendChat: sendChatMessage,
  documentStore: useDocumentStore,
  now: () => Date.now(),
  timeoutMs: CHAT_TIMEOUT_MS,
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
});
