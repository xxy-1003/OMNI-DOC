import { useEffect, useRef } from "react";
import type { KeyboardEvent } from "react";
import { useStore } from "zustand";

import { useChatStore } from "../../store/chatStore";
import type { ChatMessage } from "../../store/chatStore";
import { useProposalStore } from "../../store/proposalStore";
import { useDocumentStore } from "../../store/documentStore";
import { belongsToOpenDocument } from "../../store/proposalVisibility";
import { parseInline, renderReact } from "../../core/format/inline";
import { shouldUndoOnShortcut } from "./chatInput";
import { ConflictPrompt } from "./ConflictPrompt";
import { ProposalCard } from "./ProposalCard";
import { plural, summarizeChange } from "./summarizeChange";
import { CHAT_PANEL_ID } from "./InputBar";

function MessageItem({ message }: { message: ChatMessage }) {
  const pending = useStore(useChatStore, (s) => s.pending);
  const undo = useStore(useChatStore, (s) => s.undo);
  const retry = useStore(useChatStore, (s) => s.retry);
  const applyProposal = useStore(useChatStore, (s) => s.applyProposal);
  const discardProposal = useStore(useChatStore, (s) => s.discardProposal);
  const regenerateProposal = useStore(useChatStore, (s) => s.regenerateProposal);
  const requestMessageId = useStore(useProposalStore, (s) =>
    message.proposalId ? s.proposals[message.proposalId]?.requestMessageId : undefined,
  );
  // A proposal for another document is not shown here, and has no controls (kiroween R20.1). Its
  // status stays in the store, so the same card returns when its document is open again (R20.2).
  const openDocumentId = useStore(useDocumentStore, (s) => s.document.id);
  const elsewhere = useStore(useProposalStore, (s) => {
    const p = message.proposalId ? s.proposals[message.proposalId] : undefined;
    return !!p && !belongsToOpenDocument(p, openDocumentId);
  });

  const { change, conflict, expansionNotice, proposalId } = message;

  const cancelConflict = () => {
    useChatStore.setState((s) => ({
      messages: s.messages.map((m) => (m.id === message.id ? { ...m, conflict: undefined } : m)),
    }));
  };

  return (
    <div className={`chat-message chat-message--${message.role}`} data-role={message.role}>
      {/* Inline formatting becomes React nodes; HTML in a reply stays literal text. */}
      <p className="chat-message__text">{renderReact(parseInline(message.text))}</p>

      {proposalId && elsewhere && (
        <p className="chat-message__notice" data-proposal-elsewhere={proposalId}>
          This proposal belongs to another document. Open that document to review it.
        </p>
      )}
      {proposalId && !elsewhere && (
        <ProposalCard
          proposalId={proposalId}
          chatBusy={pending !== null}
          onApply={(confirmed) => applyProposal(proposalId, confirmed)}
          onDiscard={() => discardProposal(proposalId)}
          onRegenerate={requestMessageId ? () => void regenerateProposal(proposalId) : undefined}
        />
      )}

      {expansionNotice && (
        <p className="chat-message__notice">
          Also changed {plural(expansionNotice.blockCount, "block")} outside your selection because you
          asked: “{renderReact(parseInline(expansionNotice.quote))}”
        </p>
      )}

      {change && (
        <div className="chat-message__change">
          <span className="chat-message__summary">{summarizeChange(change.summary)}</span>
          {change.summary.deletedBlocks.length > 0 && (
            <ul className="chat-message__deleted" aria-label="Deleted blocks">
              {change.summary.deletedBlocks.map((b) => (
                <li key={b.id}>{b.label}</li>
              ))}
            </ul>
          )}
          {change.undone ? (
            <span className="chat-message__undone">Undone</span>
          ) : (
            <button
              type="button"
              className="btn btn--sm"
              aria-label="Undo this change"
              onClick={() => void undo(change.recordId)}
            >
              Undo
            </button>
          )}
        </div>
      )}

      {conflict && !change?.undone && (
        <ConflictPrompt
          conflicts={conflict.conflicts}
          onUndoNonConflicting={() => void undo(conflict.recordId, { mode: "nonConflicting" })}
          onOverwrite={(key) => void undo(conflict.recordId, { mode: "overwrite", itemKeys: [key] })}
          onCancel={cancelConflict}
        />
      )}

      {message.role === "error" && message.retryForMessageId && (
        <button
          type="button"
          className="btn btn--sm"
          disabled={pending !== null}
          onClick={() => void retry(message.id)}
        >
          Retry
        </button>
      )}
    </div>
  );
}

export function ChatPanel() {
  const messages = useStore(useChatStore, (s) => s.messages);
  const expanded = useStore(useChatStore, (s) => s.expanded);
  const pending = useStore(useChatStore, (s) => s.pending);
  const setExpanded = useStore(useChatStore, (s) => s.setExpanded);
  const newConversation = useStore(useChatStore, (s) => s.newConversation);
  const undo = useStore(useChatStore, (s) => s.undo);

  const endRef = useRef<HTMLDivElement | null>(null);

  // Keep the newest message in view (also when the panel is reopened).
  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: "end" });
  }, [messages.length, pending, expanded]);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const target = event.target;
    const isTextarea = target instanceof HTMLTextAreaElement;
    const value = isTextarea ? target.value : "";
    if (shouldUndoOnShortcut(event, { isTextarea, value })) {
      event.preventDefault();
      void undo();
    }
  };

  return (
    <section
      id={CHAT_PANEL_ID}
      className="chat-panel"
      aria-label="Chat panel"
      hidden={!expanded}
      data-expanded={expanded}
      onKeyDown={onKeyDown}
    >
      <div className="chat-panel__header">
        <div className="chat-panel__heading">
          <h2>Assistant</h2>
          <button
            type="button"
            className="btn btn--sm btn--ghost"
            aria-expanded={expanded}
            aria-controls={CHAT_PANEL_ID}
            onClick={() => setExpanded(false)}
          >
            Collapse chat
          </button>
        </div>
        <div className="chat-panel__tools">
          <button
            type="button"
            className="btn btn--sm btn--ghost"
            disabled={messages.length === 0 && pending === null}
            onClick={newConversation}
          >
            New conversation
          </button>
          <button type="button" className="btn btn--sm btn--ghost" onClick={() => void undo()}>
            Undo last AI change
          </button>
        </div>
      </div>
      <div className="chat-panel__scroll">
        <div className="chat-log" role="log" aria-live="polite" aria-label="Conversation">
          {messages.length === 0 && pending === null && (
            <p className="chat-empty">No messages yet. Ask the assistant to work on your document.</p>
          )}
          {messages.map((m) => (
            <MessageItem key={m.id} message={m} />
          ))}
        </div>
        {pending !== null && (
          <div className="chat-loading" role="status">
            Assistant is working…
          </div>
        )}
        <div ref={endRef} />
      </div>
    </section>
  );
}
