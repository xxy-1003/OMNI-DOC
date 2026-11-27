import "./chat.css";

import { useEffect, useRef } from "react";
import type { KeyboardEvent } from "react";
import { useStore } from "zustand";

import { useChatStore } from "../../store/chatStore";
import { useProposalStore } from "../../store/proposalStore";
import type { AppMode } from "../shell/viewMode";
import { isUnfocusedKeyTarget, launcherIndicators, shouldCollapseOnEscape } from "./chatInput";
import { ChatPanel } from "./ChatPanel";
import { CHAT_INPUT_ID, CHAT_PANEL_ID, InputBar } from "./InputBar";

export interface ChatDockProps {
  /** Current app mode; it is the Active_View. */
  mode: AppMode;
}

/**
 * Fixed, bottom-right overlay outside the editor layout (NR12.2). The panel stays
 * mounted while collapsed (only hidden), so messages and draft survive collapse and view switches.
 */
export function ChatDock({ mode }: ChatDockProps) {
  const setActiveView = useStore(useChatStore, (s) => s.setActiveView);
  const expanded = useStore(useChatStore, (s) => s.expanded);
  const setExpanded = useStore(useChatStore, (s) => s.setExpanded);
  const pendingRequests = useStore(useChatStore, (s) => (s.pending ? 1 : 0));
  const proposalWaiting = useStore(useProposalStore, (s) =>
    Object.values(s.proposals).some((p) => p.status === "pending" || p.status === "stale"),
  );

  const dockRef = useRef<HTMLDivElement | null>(null);
  const launcherRef = useRef<HTMLButtonElement | null>(null);
  const wasExpanded = useRef(expanded);

  useEffect(() => {
    setActiveView(mode);
  }, [mode, setActiveView]);

  // Move focus with the collapse/expand so keyboard users are never left on a hidden control.
  useEffect(() => {
    if (wasExpanded.current === expanded) return;
    wasExpanded.current = expanded;
    const active = document.activeElement;
    const focusLost = !active || active === document.body || dockRef.current?.contains(active);
    if (!focusLost) return;
    if (expanded) document.getElementById(CHAT_INPUT_ID)?.focus();
    else launcherRef.current?.focus();
  }, [expanded]);

  // With nothing focused (for example after clicking Send, which disables the button) key events
  // go to the body, outside the dock. Esc still collapses the chat then.
  useEffect(() => {
    if (!expanded) return;
    const onDocumentKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!isUnfocusedKeyTarget(event.target as Element | null)) return;
      if (shouldCollapseOnEscape(event, { expanded })) {
        event.preventDefault();
        setExpanded(false);
      }
    };
    document.addEventListener("keydown", onDocumentKeyDown);
    return () => document.removeEventListener("keydown", onDocumentKeyDown);
  }, [expanded, setExpanded]);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (shouldCollapseOnEscape(event, { expanded })) {
      event.preventDefault();
      setExpanded(false);
    }
  };

  const { badge, dot } = launcherIndicators({ pendingRequests, proposalWaiting });

  return (
    <div
      ref={dockRef}
      className={`chat-dock chat-dock--${expanded ? "expanded" : "collapsed"}`}
      role="region"
      aria-label="AI assistant"
      onKeyDown={onKeyDown}
    >
      <button
        ref={launcherRef}
        type="button"
        className="chat-launcher"
        aria-label="Expand chat"
        aria-expanded={expanded}
        aria-controls={CHAT_PANEL_ID}
        hidden={expanded}
        onClick={() => setExpanded(true)}
      >
        <span aria-hidden="true">Chat</span>
        {badge && (
          <span className="chat-launcher__badge" data-testid="chat-launcher-badge" title="Request in progress">
            {badge}
          </span>
        )}
        {dot && (
          <span className="chat-launcher__dot" data-testid="chat-launcher-dot" title="A proposal is waiting for review" />
        )}
      </button>
      <div className="chat-dock__window" hidden={!expanded}>
        <ChatPanel />
        <InputBar />
      </div>
    </div>
  );
}
