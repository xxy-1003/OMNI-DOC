import type { OwnerView } from "../core/document";
import { planUpdateAllUnedited, type SyncContext } from "../core/views/sync";
import { useChatStore, type UpdateRequestOutcome } from "./chatStore";
import { useDocumentStore } from "./documentStore";

/**
 * Explicit AI updates of derived blocks (design 6.6, T6.13). The only callers are explicit user
 * actions: the per-block "Update from text" and "Update all unedited". Nothing here runs for a chat
 * message. The result is a normal chat Proposal (intent "update") that the user reviews and applies;
 * `generatedHash` reaches the document only through a successful apply.
 *
 * UI wiring is done by T6.6 and T6.14.
 */
export interface AiUpdateDeps {
  chat: { getState: () => { requestUpdate: (ids: readonly string[], opts?: { rowKey?: string }) => Promise<UpdateRequestOutcome> } };
  documentStore: { getState: () => ReturnType<typeof useDocumentStore.getState> };
}

const defaults = (): AiUpdateDeps => ({ chat: useChatStore, documentStore: useDocumentStore });

/** "Update from text" on the given AI-built blocks. */
export function updateBlocksFromText(blockIds: readonly string[], deps: AiUpdateDeps = defaults()): Promise<UpdateRequestOutcome> {
  return deps.chat.getState().requestUpdate(blockIds);
}

/**
 * "Update row" on one row of an AI table with row links, when the change needs the assistant: the
 * whole table is sent, and only that row is taken from the answer. Every other row, the columns and
 * the row keys stay as they are (kiroween R21).
 */
export function updateTableRowFromText(blockId: string, rowKey: string, deps: AiUpdateDeps = defaults()): Promise<UpdateRequestOutcome> {
  return deps.chat.getState().requestUpdate([blockId], { rowKey });
}

/** "Update all unedited" for the AI-built blocks of `view`: only blocks that pass the strict rules are sent. */
export function updateAllUneditedWithAI(
  view: OwnerView,
  deps: AiUpdateDeps = defaults(),
  ctx: SyncContext = {},
): Promise<UpdateRequestOutcome> {
  const doc = deps.documentStore.getState().document;
  const ids = planUpdateAllUnedited(doc, view, ctx).plans.filter((p) => p.kind === "ai").map((p) => p.blockId);
  return deps.chat.getState().requestUpdate(ids);
}
