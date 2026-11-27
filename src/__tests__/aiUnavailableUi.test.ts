/**
 * T12.7: friendly "AI unavailable" UI (design 16.12; NR15.14, NR15.15).
 * The services/api module is mocked: no network, no live AI.
 */
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { OmniDocument } from "@shared/document";

const { saveDocument, getAiStatus } = vi.hoisted(() => ({
  saveDocument: vi.fn(async (d: unknown) => d),
  getAiStatus: vi.fn(),
}));
vi.mock("../services/api", async () => {
  const actual = await vi.importActual<typeof import("../services/api")>("../services/api");
  return { ...actual, saveDocument, getAiStatus };
});

import { ChatPanel } from "../components/chat/ChatPanel";
import { InputBar } from "../components/chat/InputBar";
import { EmptyViewState } from "../components/shared/EmptyViewState";
import { ExtractButton, ExtractProposalPanel } from "../components/shared/ExtractProposalPanel";
import { ChatApiError } from "../services/api";
import {
  AI_STATUS_MIN_INTERVAL_MS,
  FRIENDLY_DEFAULTS,
  createAiStatusStore,
  friendlyFailureMessage,
  useAiStatusStore,
} from "../store/aiStatusStore";
import { createChatStore, useChatStore } from "../store/chatStore";
import { useDocumentStore } from "../store/documentStore";
import { improveWithAI, useExtractPanelStore } from "../store/extractActions";
import { useProposalStore } from "../store/proposalStore";

// zustand's server snapshot ignores state preset with setState(); use the live snapshot instead.
const reactApi = React as unknown as {
  useSyncExternalStore: <T>(sub: (cb: () => void) => () => void, get: () => T, getServer?: () => T) => T;
};
const originalUseSyncExternalStore = reactApi.useSyncExternalStore;
beforeAll(() => {
  reactApi.useSyncExternalStore = (sub, get) => originalUseSyncExternalStore(sub, get, get);
});
afterAll(() => {
  reactApi.useSyncExternalStore = originalUseSyncExternalStore;
});

const doc: OmniDocument = {
  id: "doc-1",
  title: "Notes",
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks: [{ id: "p1", type: "paragraph", content: "Firewalls filter traffic." }],
  relationships: [],
  views: {},
};

const plain = (markup: string) => markup.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
const setUnavailable = (tryAgain: "soon" | "later") =>
  useAiStatusStore.setState({ status: "unavailable", tryAgain, lastCheckedAt: null, inFlight: false });
const setAvailable = () => useAiStatusStore.setState({ status: "available", tryAgain: null });

const CODES = ["ai-unavailable-soon", "ai-unavailable-later", "ai-too-large", "ai-busy"] as const;
const SERVER_MESSAGES: Record<(typeof CODES)[number], string> = {
  "ai-unavailable-soon": "AI is taking a short break. Try again in a few minutes. Everything else still works.",
  "ai-unavailable-later": "AI is resting for now and will be back later. You can keep writing, and Extract still works.",
  "ai-too-large": "This document is a bit long for AI to read in one go. Extract still works on any size.",
  "ai-busy": "AI is busy right now. Please try again in a moment.",
};

beforeEach(() => {
  useDocumentStore.setState({ document: doc, documents: [doc], isLoading: false, isSaving: false, error: null, undoLog: [] });
  useProposalStore.getState().clear();
  useExtractPanelStore.setState({ empty: {} });
  useChatStore.setState({ messages: [], pending: null, draft: "", expanded: true });
  useAiStatusStore.setState({ status: "unknown", tryAgain: null, lastCheckedAt: null, inFlight: false });
  saveDocument.mockClear();
  getAiStatus.mockReset();
});
afterEach(() => vi.useRealTimers());

const inputBar = () => renderToStaticMarkup(createElement(InputBar));
const sendButton = (markup: string) => /<button[^>]*chat-send[^>]*>/.exec(markup)?.[0] ?? "";
const improveButtonTag = (markup: string) => /<button[^>]*>\s*Improve with AI/.exec(markup)?.[0] ?? "";
const emptyState = () =>
  renderToStaticMarkup(
    createElement(EmptyViewState, { view: "grid", document: doc, onAddManually: () => {}, onExtract: () => {}, onImproveWithAI: () => {} }),
  );
const extractPanel = () => {
  useExtractPanelStore.setState({ empty: { grid: { documentId: doc.id, reason: "No tables were found." } } });
  return renderToStaticMarkup(createElement(ExtractProposalPanel, { view: "grid" }));
};

describe("friendly message for each failure code", () => {
  for (const code of CODES) {
    it(`shows the server message in the chat for ${code}`, async () => {
      const store = createChatStore({
        sendChat: async () => {
          throw new ChatApiError(SERVER_MESSAGES[code], "http", 503, code);
        },
        documentStore: useDocumentStore,
        now: () => 0,
        timeoutMs: 60_000,
        setTimeout: () => null,
        clearTimeout: () => {},
      });
      await store.getState().send("Tidy this up");
      const notice = store.getState().messages.find((m) => m.role === "error");
      expect(notice?.text).toBe(SERVER_MESSAGES[code]);

      useChatStore.setState({ messages: store.getState().messages });
      const text = plain(renderToStaticMarkup(createElement(ChatPanel)));
      expect(text).toContain(SERVER_MESSAGES[code]);
      expect(text).not.toMatch(/\d/);
    });

    it(`uses a safe default when the server sent no message for ${code}`, () => {
      expect(friendlyFailureMessage(code, undefined)).toBe(FRIENDLY_DEFAULTS[code]);
      expect(friendlyFailureMessage(code, "  ")).toBe(FRIENDLY_DEFAULTS[code]);
      expect(friendlyFailureMessage(code, "From the server")).toBe("From the server");
    });
  }

  it("an unavailable code flips the status, a busy code does not", async () => {
    const run = async (code: string) => {
      const store = createChatStore({
        sendChat: async () => {
          throw new ChatApiError("", "http", 503, code);
        },
        documentStore: useDocumentStore,
        now: () => 0,
        timeoutMs: 60_000,
        setTimeout: () => null,
        clearTimeout: () => {},
      });
      await store.getState().send("Hello");
    };
    await run("ai-busy");
    expect(useAiStatusStore.getState().status).toBe("unknown");
    await run("ai-unavailable-later");
    expect(useAiStatusStore.getState()).toMatchObject({ status: "unavailable", tryAgain: "later" });
  });

  it("falls back to a plain default for an unknown code", () => {
    expect(friendlyFailureMessage("something-else", undefined)).not.toMatch(/\d/);
    expect(friendlyFailureMessage(undefined, undefined).length).toBeGreaterThan(0);
  });
});

describe("controls follow the status", () => {
  it("keeps Send and Improve enabled when the status is available or unknown", () => {
    for (const set of [() => setAvailable(), () => undefined]) {
      set();
      expect(sendButton(inputBar())).not.toMatch(/disabled/);
      expect(improveButtonTag(emptyState())).not.toMatch(/disabled/);
    }
  });

  for (const tryAgain of ["soon", "later"] as const) {
    it(`disables Send and Improve with the "${tryAgain}" wording`, () => {
      setUnavailable(tryAgain);
      const expected = tryAgain === "soon" ? SERVER_MESSAGES["ai-unavailable-soon"] : SERVER_MESSAGES["ai-unavailable-later"];
      const bar = inputBar();
      expect(sendButton(bar)).toMatch(/disabled/);
      expect(plain(bar)).toContain(expected);

      const empty = emptyState();
      expect(improveButtonTag(empty)).toMatch(/disabled/);
      expect(plain(empty)).toContain(expected);

      const panel = extractPanel();
      expect(improveButtonTag(panel)).toMatch(/disabled/);
      expect(plain(panel)).toContain(expected);
    });
  }

  it("keeps rule-based Extract enabled and the message box editable", () => {
    setUnavailable("later");
    expect(renderToStaticMarkup(createElement(ExtractButton, { view: "grid" }))).not.toMatch(/disabled/);
    const empty = emptyState();
    expect(/<button[^>]*>\s*Extract\s*<\/button>/.exec(empty)?.[0]).not.toMatch(/disabled/);
    expect(/<textarea[^>]*>/.exec(inputBar())?.[0]).not.toMatch(/disabled/);
  });

  it("does not start an AI request from 'Improve with AI' when unavailable", async () => {
    setUnavailable("soon");
    const send = vi.fn(async () => {});
    const started = await improveWithAI("grid", {}, {
      chat: { getState: () => ({ send, setActiveView: () => {}, setExpanded: () => {}, pending: null }) },
    });
    expect(started).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it("editing and saving still work when AI is unavailable", async () => {
    setUnavailable("later");
    await useDocumentStore.getState().updateTitle("Renamed");
    expect(useDocumentStore.getState().document.title).toBe("Renamed");
    expect(saveDocument).toHaveBeenCalled();
  });

  it("shows no digits-with-units and no model names in the unavailable states", () => {
    const pages: string[] = [];
    for (const tryAgain of ["soon", "later"] as const) {
      setUnavailable(tryAgain);
      pages.push(plain(inputBar()), plain(emptyState()), plain(extractPanel()));
    }
    for (const page of pages) {
      expect(page).not.toMatch(/\d+\s*(%|s\b|sec|seconds?|min|minutes?|h\b|hours?|ms|k\b|requests?|calls?|tokens?)/i);
      expect(page).not.toMatch(/gemini|gpt|claude|model|quota|tokens?|limit/i);
    }
    // Only the "No tables" empty state's own block count could carry a digit; the AI notes carry none.
    for (const message of Object.values(SERVER_MESSAGES)) expect(message).not.toMatch(/\d/);
  });
});

describe("status checks are rate limited", () => {
  it("checks once per 60 seconds and never overlaps", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    let release: (() => void) | undefined;
    const getStatus = vi.fn(
      () =>
        new Promise<{ state: "available" }>((resolve) => {
          release = () => resolve({ state: "available" });
        }),
    );
    const store = createAiStatusStore({ getStatus, now: () => Date.now(), minIntervalMs: AI_STATUS_MIN_INTERVAL_MS });

    const first = store.getState().refresh();
    expect(await store.getState().refresh()).toBe(false); // overlapping
    release?.();
    expect(await first).toBe(true);
    expect(store.getState().status).toBe("available");

    for (let i = 0; i < 20; i++) {
      vi.advanceTimersByTime(2_000);
      expect(await store.getState().refresh()).toBe(false);
    }
    expect(getStatus).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(AI_STATUS_MIN_INTERVAL_MS);
    const second = store.getState().refresh();
    release?.();
    expect(await second).toBe(true);
    expect(getStatus).toHaveBeenCalledTimes(2);
  });

  it("an unavailable answer carries the try wording, and a failed check means unknown", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const answers = [{ state: "unavailable", tryAgain: "later" } as const, { state: "unknown" } as const];
    const store = createAiStatusStore({
      getStatus: async () => answers.shift() ?? { state: "unknown" },
      now: () => Date.now(),
      minIntervalMs: AI_STATUS_MIN_INTERVAL_MS,
    });
    await store.getState().refresh();
    expect(store.getState()).toMatchObject({ status: "unavailable", tryAgain: "later" });
    vi.advanceTimersByTime(AI_STATUS_MIN_INTERVAL_MS);
    await store.getState().refresh();
    expect(store.getState()).toMatchObject({ status: "unknown", tryAgain: null });

    const throwing = createAiStatusStore({
      getStatus: async () => {
        throw new Error("network down");
      },
      now: () => Date.now(),
      minIntervalMs: AI_STATUS_MIN_INTERVAL_MS,
    });
    await throwing.getState().refresh();
    expect(throwing.getState().status).toBe("unknown");
  });
});

describe("getAiStatus", () => {
  it("maps the server answers and treats failure as unknown", async () => {
    const actual = await vi.importActual<typeof import("../services/api")>("../services/api");
    const answer = (body: unknown, ok = true) =>
      vi.fn(async () => ({ ok, json: async () => body }) as unknown as Response);
    vi.stubGlobal("fetch", answer({ available: true }));
    expect(await actual.getAiStatus()).toEqual({ state: "available" });
    vi.stubGlobal("fetch", answer({ available: false, try: "later" }));
    expect(await actual.getAiStatus()).toEqual({ state: "unavailable", tryAgain: "later" });
    vi.stubGlobal("fetch", answer({ available: false, try: "soon" }));
    expect(await actual.getAiStatus()).toEqual({ state: "unavailable", tryAgain: "soon" });
    vi.stubGlobal("fetch", answer({}, false));
    expect(await actual.getAiStatus()).toEqual({ state: "unknown" });
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new TypeError("network");
    }));
    expect(await actual.getAiStatus()).toEqual({ state: "unknown" });
    vi.unstubAllGlobals();
  });
});

describe("no quota UI or model names in client code", () => {
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return name === "__tests__" ? [] : walk(path);
      return /\.(ts|tsx)$/.test(name) && !/\.test\./.test(name) ? [path] : [];
    });
  const root = join(__dirname, "..");
  const files = [...walk(join(root, "components")), ...walk(join(root, "store")), ...walk(join(root, "services"))];

  it("has no model names or quota wording in client source", () => {
    expect(files.length).toBeGreaterThan(10);
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      expect(source, file).not.toMatch(/gemini|quota/i);
    }
  });

  it("has no 'tokens', 'quota' or model words inside user-facing string literals", () => {
    for (const file of files) {
      const literals = readFileSync(file, "utf8").match(/"[^"\n]{12,}"|`[^`\n]{12,}`/g) ?? [];
      for (const literal of literals) {
        if (!/\s/.test(literal)) continue; // identifiers, paths, class names
        expect(literal, file).not.toMatch(/\btokens?\b|\bquota\b|\bgemini\b|\bgpt\b|\bclaude\b|\bmodel name\b/i);
      }
    }
  });
});
