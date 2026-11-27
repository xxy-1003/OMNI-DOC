import type { KeyboardEvent } from "react";
import { useStore } from "zustand";

import { PRIVACY_NOTICE_LINK_LABEL } from "../auth/privacyNotice";
import { useAiNoticeStore } from "../../store/aiNoticeStore";
import { useAiAvailability } from "../../store/aiStatusStore";
import { useAuthStore } from "../../store/authStore";
import { useChatStore } from "../../store/chatStore";
import { useDocumentStore } from "../../store/documentStore";
import { isSavedDocument } from "../shell/documentList";
import { handleInputKeyDown, shouldUndoOnShortcut } from "./chatInput";
import { SelectionChip } from "./SelectionChip";

export const CHAT_PANEL_ID = "chat-panel";
export const CHAT_INPUT_ID = "chat-input";
export const CHAT_NO_DOCUMENT_HINT_ID = "chat-no-document-hint";
export const CHAT_AI_UNAVAILABLE_HINT_ID = "chat-ai-unavailable-hint";

export function InputBar() {
  const draft = useStore(useChatStore, (s) => s.draft);
  const pending = useStore(useChatStore, (s) => s.pending);
  const expanded = useStore(useChatStore, (s) => s.expanded);
  const setDraft = useStore(useChatStore, (s) => s.setDraft);
  const setExpanded = useStore(useChatStore, (s) => s.setExpanded);
  const send = useStore(useChatStore, (s) => s.send);
  const undo = useStore(useChatStore, (s) => s.undo);

  // The assistant edits the open document, so there must be a saved one.
  const hasDocument = useDocumentStore((s) => isSavedDocument(s.documents, s.document));
  const ai = useAiAvailability();
  // The AI privacy notice link exists in hosted mode only (local mode has no notice).
  const hosted = useStore(useAuthStore, (s) => s.mode === "hosted");
  // Typing stays possible when AI is unavailable; only sending to the AI is switched off.
  const canSend = pending === null && hasDocument && ai.available;

  const submit = () => {
    if (!canSend) return;
    void send(draft);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (shouldUndoOnShortcut(event, { isTextarea: true, value: event.currentTarget.value })) {
      event.preventDefault();
      void undo();
      return;
    }
    const action = handleInputKeyDown(event, { draft, canSend });
    if (action === "send") {
      event.preventDefault();
      submit();
    } else if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      // Sending is disabled while a request is pending; do not insert a newline.
      event.preventDefault();
    }
  };

  return (
    <>
    {!hasDocument && (
      <p className="chat-input-hint" id={CHAT_NO_DOCUMENT_HINT_ID} role="status">
        Create or open a document to use the assistant.
      </p>
    )}
    {!ai.available && (
      <p className="chat-input-hint" id={CHAT_AI_UNAVAILABLE_HINT_ID} role="status">
        {ai.message}
      </p>
    )}
    <div className="chat-input-bar">
      <button
        type="button"
        className="btn btn--sm chat-toggle"
        aria-expanded={expanded}
        aria-controls={CHAT_PANEL_ID}
        onClick={() => setExpanded(!expanded)}
      >
        {expanded ? "Collapse chat" : "Expand chat"}
      </button>
      <SelectionChip />
      <textarea
        id={CHAT_INPUT_ID}
        className="chat-input"
        aria-label="Message to assistant"
        placeholder="Ask the assistant…"
        rows={1}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={onKeyDown}
        aria-describedby={hasDocument ? undefined : CHAT_NO_DOCUMENT_HINT_ID}
      />
      <button
        type="button"
        className="btn btn--sm chat-send"
        disabled={!canSend}
        onClick={submit}
        aria-describedby={
          !hasDocument ? CHAT_NO_DOCUMENT_HINT_ID : !ai.available ? CHAT_AI_UNAVAILABLE_HINT_ID : undefined
        }
        title={hasDocument ? undefined : "Create or open a document first"}
      >
        Send
      </button>
    </div>
    {hosted && (
      <p className="chat-input-hint">
        <button type="button" className="notice-link" onClick={() => useAiNoticeStore.getState().openReadOnly()}>
          {PRIVACY_NOTICE_LINK_LABEL}
        </button>
      </p>
    )}
    </>
  );
}
