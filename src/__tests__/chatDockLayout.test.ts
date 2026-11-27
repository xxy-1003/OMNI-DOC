/**
 * Chat dock: fixed overlay, launcher, Esc handling, retention, inline text (T9.4, T10.1-T10.3).
 * Validates: NR11, NR12.2.
 */
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../services/api", () => ({
  saveDocument: async (d: unknown) => d,
  getDocument: async () => { throw new Error("not mocked"); },
  getAllDocuments: async () => [],
  createDocument: async () => { throw new Error("not mocked"); },
  checkBackendHealth: async () => ({ ok: true }),
  generateAIDocument: async () => { throw new Error("not mocked"); },
  editAIDocument: async () => { throw new Error("not mocked"); },
  sendChatMessage: async () => { throw new Error("not mocked"); },
}));

import { ChatDock } from "../components/chat/ChatDock";
import { ChatPanel } from "../components/chat/ChatPanel";
import { isUnfocusedKeyTarget, launcherIndicators, shouldCollapseOnEscape } from "../components/chat/chatInput";
import { useChatStore } from "../store/chatStore";
import { useProposalStore } from "../store/proposalStore";

const reactApi = React as unknown as {
  useSyncExternalStore: <T>(sub: (cb: () => void) => () => void, get: () => T, getServer?: () => T) => T;
};
const original = reactApi.useSyncExternalStore;
beforeAll(() => {
  reactApi.useSyncExternalStore = (sub, get) => original(sub, get, get);
});
afterAll(() => {
  reactApi.useSyncExternalStore = original;
});

const html = (el: React.ReactElement) => renderToStaticMarkup(el);
const css = readFileSync("src/components/chat/chat.css", "utf8");
const rule = (selector: string) =>
  new RegExp(`(?:^|\\n)${selector.replace(/[.]/g, "\\.")}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";

beforeEach(() => {
  useChatStore.setState({ messages: [], draft: "", expanded: false, pending: null });
});

describe("dock CSS", () => {
  it("is fixed bottom-right and out of the flow", () => {
    const r = rule(".chat-dock");
    expect(r).toMatch(/position:\s*fixed/);
    expect(r).toMatch(/right:/);
    expect(r).toMatch(/bottom:/);
  });

  it("sizes the window about 400x560, capped to the viewport, with a narrow-screen sheet", () => {
    const r = rule(".chat-dock__window");
    expect(r).toMatch(/min\(400px,\s*calc\(100vw/);
    expect(r).toMatch(/min\(560px,\s*calc\(100vh/);
    expect(css).toMatch(/@media \(max-width:\s*\d+px\)/);
  });

  it("no longer styles .app-content", () => {
    expect(css).not.toMatch(/\.app-content/);
    expect(readFileSync("src/components/shell/AppShell.tsx", "utf8")).not.toContain("app-content");
  });
});

describe("launcher", () => {
  it("indicators: badge for pending requests, dot for a waiting proposal", () => {
    expect(launcherIndicators({ pendingRequests: 0, proposalWaiting: false })).toEqual({ badge: null, dot: false });
    expect(launcherIndicators({ pendingRequests: 2, proposalWaiting: true })).toEqual({ badge: "2", dot: true });
  });

  it("renders the badge while a request is pending and keeps aria names", () => {
    useChatStore.setState({
      pending: { requestId: "r", messageId: "m" } as never,
    });
    const markup = html(createElement(ChatDock, { mode: "text" }));
    expect(markup).toContain('aria-label="Expand chat"');
    expect(markup).toContain("chat-launcher__badge");
    useChatStore.setState({ pending: null, expanded: true });
    expect(html(createElement(ChatDock, { mode: "text" }))).toContain("Collapse chat");
  });

  it("shows the dot only when a proposal waits", () => {
    expect(html(createElement(ChatDock, { mode: "text" }))).not.toContain("chat-launcher__dot");
    const prev = useProposalStore.getState();
    useProposalStore.setState({
      proposals: { p1: { id: "p1", status: "pending" } as never },
      order: ["p1"],
    });
    expect(html(createElement(ChatDock, { mode: "text" }))).toContain("chat-launcher__dot");
    useProposalStore.setState({ proposals: prev.proposals, order: prev.order });
  });
});

describe("Esc handler", () => {
  const key = (k: string, extra = {}) => ({ key: k, shiftKey: false, ...extra });
  it("collapses only an expanded chat on a plain Escape", () => {
    expect(shouldCollapseOnEscape(key("Escape"), { expanded: true })).toBe(true);
    expect(shouldCollapseOnEscape(key("Escape"), { expanded: false })).toBe(false);
    expect(shouldCollapseOnEscape(key("Enter"), { expanded: true })).toBe(false);
    expect(shouldCollapseOnEscape(key("Escape", { isComposing: true }), { expanded: true })).toBe(false);
    expect(shouldCollapseOnEscape(key("Escape", { defaultPrevented: true }), { expanded: true })).toBe(false);
  });
});

describe("Esc with nothing focused (regression: Send disables itself and focus falls to the body)", () => {
  it("treats body, html and no target as unfocused, and any control as focused", () => {
    expect(isUnfocusedKeyTarget({ tagName: "BODY" })).toBe(true);
    expect(isUnfocusedKeyTarget({ tagName: "HTML" })).toBe(true);
    expect(isUnfocusedKeyTarget(null)).toBe(true);
    expect(isUnfocusedKeyTarget({ tagName: "TEXTAREA" })).toBe(false);
    expect(isUnfocusedKeyTarget({ tagName: "BUTTON" })).toBe(false);
  });

  it("ChatDock listens for Escape on the document while expanded", () => {
    const src = readFileSync("src/components/chat/ChatDock.tsx", "utf8");
    expect(src).toContain('document.addEventListener("keydown"');
    expect(src).toContain("isUnfocusedKeyTarget");
  });
});

describe("retention and inert text", () => {
  it("keeps messages and draft in the DOM across collapse and view changes", () => {
    useChatStore.setState({
      messages: [{ id: "m1", role: "user", text: "kept", createdAt: "2026-01-01T00:00:00.000Z" }],
      draft: "my draft",
    });
    for (const mode of ["text", "grid", "mindmap", "flowchart"] as const) {
      const markup = html(createElement(ChatDock, { mode }));
      expect(markup).toContain("kept");
      expect(markup).toContain("my draft");
    }
  });

  it("renders inline formatting as elements and HTML as text", () => {
    useChatStore.setState({
      expanded: true,
      messages: [
        { id: "a1", role: "assistant", text: "**bold** <b>x</b>", createdAt: "2026-01-01T00:00:00.000Z" },
      ],
    });
    const markup = html(createElement(ChatPanel));
    expect(markup).toContain("<strong>bold</strong>");
    expect(markup).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(markup).not.toContain("<b>x</b>");
    expect(readFileSync("src/components/chat/ChatPanel.tsx", "utf8")).not.toContain("dangerouslySetInnerHTML");
  });
});
