// @vitest-environment node
/**
 * T13.8: AI privacy notice (NR15.9, design 16.7). No network beyond stubbed fetch, no Gemini,
 * no real email. Static markup via renderToStaticMarkup, pure functions, and stores.
 */
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { OmniDocument } from "@shared/document";

import { AccountMenuView } from "../components/auth/AccountMenu";
import { AuthGateView } from "../components/auth/AuthGate";
import { PrivacyNoticeDialog } from "../components/auth/PrivacyNoticeDialog";
import { SignUpScreen } from "../components/auth/AuthScreens";
import { chooseScreen, parseAuthRoute } from "../components/auth/authRoute";
import {
  PRIVACY_NOTICE_SHORT,
  PRIVACY_NOTICE_TEXT,
  PRIVACY_NOTICE_VERSION,
  TERMS_URL,
} from "../components/auth/privacyNotice";
import { InputBar } from "../components/chat/InputBar";
import { ackStorageKey, clearAckMemory, hashAccount, readAck, shouldShowNotice, writeAck, type AckStorage } from "../services/noticeAck";
import { ensureAiNotice, needsNoticeBeforeAi, useAiNoticeStore } from "../store/aiNoticeStore";
import { useAuthStore } from "../store/authStore";
import { createChatStore } from "../store/chatStore";
import { useDocumentStore } from "../store/documentStore";
import { improveWithAI } from "../store/extractActions";
import type { AssistantResponse } from "@shared/assistant";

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

const plain = (markup: string) => markup.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
const EMAIL = "Person@Example.test";

function memoryStorage(): AckStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

const hostedSignedIn = () => useAuthStore.setState({ mode: "hosted", status: "signedIn", emailVerified: true, email: EMAIL });

beforeEach(() => {
  clearAckMemory();
  useAiNoticeStore.setState({ dialog: null });
  useAuthStore.setState({ mode: "unknown", status: "signedOut", emailVerified: false, email: null });
});
afterEach(() => vi.unstubAllGlobals());

// ------------------------------------------------------------------ wording

describe("notice wording", () => {
  const MODEL_OR_QUOTA = /gemini|flash|\blite\b|\bmodel\b|quota|api[ -]?key|AIza|\btier\b|\brpm\b|\brpd\b|\d+\s?(rpm|rpd|tokens)/i;
  const PRIVACY_PROMISES = /private from google|google (cannot|can not|never) (see|read|store|keep)|never (see|read|store|keep|log)|completely private|fully private|not stored|no data is kept|google does not (see|keep|store)/i;

  it("says each required thing in plain words", () => {
    const text = PRIVACY_NOTICE_TEXT;
    expect(text).toMatch(/text of your document and your instructions are sent to Google/);
    expect(text).toMatch(/We use Google's paid service/);
    expect(text).toMatch(/Google states that it does not use this content to improve its products/);
    expect(text).toMatch(/limited period to detect abuse and meet legal requirements/);
    expect(text).toMatch(/processed in any country where Google operates/);
    expect(text).toMatch(/AI output can be wrong/);
    expect(text).toMatch(/18 or older/);
    expect(text).toMatch(/not allowed to share with a service provider/);
    expect(text.match(/[.!?](\s|$)/g)).toHaveLength(5);
  });

  it("the short variant keeps the same claims and is shorter", () => {
    const text = PRIVACY_NOTICE_SHORT;
    expect(text.length).toBeLessThan(PRIVACY_NOTICE_TEXT.length);
    expect(text).toMatch(/sent? .*to Google|send your document text and your instructions to Google/);
    expect(text).toMatch(/Google's paid service/);
    expect(text).toMatch(/does not use this content to improve its products/);
    expect(text).toMatch(/limited period/);
    expect(text).toMatch(/any country where it operates/);
    expect(text).toMatch(/AI output can be wrong/);
    expect(text).toMatch(/18 or older/);
  });

  it("never names the model, a quota, a key or a tier, and promises no privacy beyond Google's own statements", () => {
    for (const text of [PRIVACY_NOTICE_TEXT, PRIVACY_NOTICE_SHORT]) {
      expect(text).not.toMatch(MODEL_OR_QUOTA);
      expect(text).not.toMatch(PRIVACY_PROMISES);
      expect(text).not.toMatch(/\d{2}-\d{2}/); // no dates or day counts of retention
    }
    // Every claim about Google's handling is attributed to Google ("Google states ...").
    expect(PRIVACY_NOTICE_TEXT.match(/Google states that/g)!.length).toBe(2);
  });

  it("has a version and the owner-confirmation comment on the paid-service sentence", () => {
    expect(PRIVACY_NOTICE_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}\.\d+$/);
    const source = readFileSync(join(__dirname, "..", "components", "auth", "privacyNotice.ts"), "utf8");
    expect(source.match(/OWNER MUST CONFIRM PAID TIER AND BILLING BEFORE RELEASE \(T13\.14\)/g)!.length).toBeGreaterThanOrEqual(1);
    expect(TERMS_URL).toBe("/terms"); // placeholder until the owner supplies the real address
  });
});

// ------------------------------------------------------------------ sign-up and the /privacy route

describe("sign-up and /privacy", () => {
  it("sign-up still shows the notice with an acknowledgement checkbox that gates the button", () => {
    const html = renderToStaticMarkup(createElement(SignUpScreen));
    expect(plain(html)).toContain(PRIVACY_NOTICE_TEXT);
    expect(html).toMatch(/<input[^>]*type="checkbox"[^>]*required=""/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Create account/);
    expect(html).toContain('href="/privacy"');
  });

  it("/privacy parses as a route, shows in hosted mode signed in or out, and never in local mode", () => {
    expect(parseAuthRoute("/privacy")).toBe("privacy");
    for (const status of ["signedOut", "signedIn"] as const) {
      expect(chooseScreen({ mode: "hosted", status, pathname: "/privacy" })).toBe("privacy");
    }
    expect(chooseScreen({ mode: "local", status: "signedOut", pathname: "/privacy" })).toBeNull();
    const page = renderToStaticMarkup(
      createElement(AuthGateView, { mode: "hosted", status: "signedOut", pathname: "/privacy" }, createElement("div", null, "THE APP")),
    );
    expect(plain(page)).toContain(PRIVACY_NOTICE_TEXT);
  });
});

// ------------------------------------------------------------------ the pure gate

describe("shouldShowNotice and the acknowledgement record", () => {
  it("asks until this account acknowledged this version", () => {
    const ack = { accountKey: hashAccount(EMAIL), version: PRIVACY_NOTICE_VERSION };
    expect(shouldShowNotice(EMAIL, PRIVACY_NOTICE_VERSION, null)).toBe(true);
    expect(shouldShowNotice(null, PRIVACY_NOTICE_VERSION, ack)).toBe(true);
    expect(shouldShowNotice(EMAIL, PRIVACY_NOTICE_VERSION, ack)).toBe(false);
    expect(shouldShowNotice(EMAIL.toUpperCase(), PRIVACY_NOTICE_VERSION, ack)).toBe(false); // same identity
    expect(shouldShowNotice(EMAIL, "2099-01-01.1", ack)).toBe(true); // version bump re-asks
    expect(shouldShowNotice("other@example.test", PRIVACY_NOTICE_VERSION, ack)).toBe(true); // another account
  });

  it("stores only a hash of the account under omni.aiNoticeAck.<hash>, with the version as value", () => {
    const storage = memoryStorage();
    expect(readAck(EMAIL, storage)).toBeNull();
    writeAck(EMAIL, "v1", storage);
    const keys = [...storage.data.keys()];
    expect(keys).toEqual([ackStorageKey(EMAIL)]);
    expect(keys[0]).toMatch(/^omni\.aiNoticeAck\.[0-9a-f]{14}$/);
    expect(keys[0]!.toLowerCase()).not.toContain("example");
    expect(storage.data.get(keys[0]!)).toBe("v1");
    clearAckMemory();
    expect(readAck(EMAIL, storage)).toEqual({ accountKey: hashAccount(EMAIL), version: "v1" });
    expect(readAck("other@example.test", storage)).toBeNull();
  });

  it("works without any storage (memory only) and survives a throwing storage", () => {
    writeAck(EMAIL, "v1", null);
    expect(readAck(EMAIL, null)?.version).toBe("v1");
    const broken: AckStorage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("full");
      },
    };
    expect(() => writeAck("x@example.test", "v1", broken)).not.toThrow();
    expect(readAck("x@example.test", broken)?.version).toBe("v1");
    expect(readAck("y@example.test", broken)).toBeNull();
  });
});

describe("ensureAiNotice (the first-AI-use gate)", () => {
  it("local, sandbox and unidentified servers never show a dialog", () => {
    for (const mode of ["local", "unknown"] as const) {
      useAuthStore.setState({ mode, status: "signedOut", email: null });
      expect(ensureAiNotice()).toBe(true);
      expect(useAiNoticeStore.getState().dialog).toBeNull();
    }
    hostedSignedIn();
    useAuthStore.setState({ mode: "local" });
    expect(needsNoticeBeforeAi(useAuthStore.getState())).toBe(false);
  });

  it("hosted: blocks until acknowledged, then lets later requests straight through", async () => {
    hostedSignedIn();
    const first = ensureAiNotice();
    expect(first).not.toBe(true);
    expect(useAiNoticeStore.getState().dialog).toBe("gate");
    const second = ensureAiNotice(); // concurrent request shares the dialog
    useAiNoticeStore.getState().accept();
    expect(await first).toBe(true);
    expect(await second).toBe(true);
    expect(useAiNoticeStore.getState().dialog).toBeNull();
    expect(ensureAiNotice()).toBe(true);
    expect(readAck(EMAIL)?.version).toBe(PRIVACY_NOTICE_VERSION);
  });

  it("hosted: cancelling answers false and records nothing, so the next request asks again", async () => {
    hostedSignedIn();
    const pending = ensureAiNotice();
    useAiNoticeStore.getState().dismiss();
    expect(await pending).toBe(false);
    expect(readAck(EMAIL)).toBeNull();
    expect(ensureAiNotice()).not.toBe(true);
    useAiNoticeStore.getState().dismiss();
  });

  it("a version bump asks again; another account asks again", () => {
    hostedSignedIn();
    writeAck(EMAIL, "2020-01-01.1");
    expect(needsNoticeBeforeAi(useAuthStore.getState())).toBe(true);
    writeAck(EMAIL, PRIVACY_NOTICE_VERSION);
    expect(needsNoticeBeforeAi(useAuthStore.getState())).toBe(false);
    expect(needsNoticeBeforeAi(useAuthStore.getState(), "2099-01-01.1")).toBe(true);
    useAuthStore.setState({ email: "someone.else@example.test" });
    expect(needsNoticeBeforeAi(useAuthStore.getState())).toBe(true);
  });

  it("the read-only dialog does not touch the acknowledgement and does not replace a waiting gate", async () => {
    hostedSignedIn();
    useAiNoticeStore.getState().openReadOnly();
    expect(useAiNoticeStore.getState().dialog).toBe("readonly");
    useAiNoticeStore.getState().accept(); // close
    expect(readAck(EMAIL)).toBeNull();
    const pending = ensureAiNotice();
    useAiNoticeStore.getState().openReadOnly();
    expect(useAiNoticeStore.getState().dialog).toBe("gate");
    useAiNoticeStore.getState().dismiss();
    expect(await pending).toBe(false);
  });
});

// ------------------------------------------------------------------ the entry points

const doc = { id: "doc-1", title: "T", blocks: [{ id: "b1", type: "paragraph", content: "one" }], relationships: [], views: {} } as unknown as OmniDocument;
const reply: AssistantResponse = { message: "ok", changeSet: { operations: [] }, warnings: [] } as unknown as AssistantResponse;

function chatStoreWithRealGate(sendChat: (req: unknown) => Promise<AssistantResponse>) {
  let n = 0;
  return createChatStore({
    sendChat: (req) => sendChat(req),
    documentStore: useDocumentStore,
    now: () => 1_700_000_000_000,
    timeoutMs: 60_000,
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>),
    newId: () => `id-${++n}`,
    getSelection: () => [],
  });
}

describe("AI entry points never call the API before acknowledgement", () => {
  beforeEach(() => {
    useDocumentStore.setState({ document: doc, documents: [doc], isLoading: false, isSaving: false, error: null, undoLog: [] });
  });

  it("chat send: nothing is sent or shown until the user acknowledges", async () => {
    hostedSignedIn();
    const sent: unknown[] = [];
    const store = chatStoreWithRealGate(async (req) => (sent.push(req), reply));
    const done = store.getState().send("hello there");
    await Promise.resolve();
    expect(useAiNoticeStore.getState().dialog).toBe("gate");
    expect(sent).toHaveLength(0);
    expect(store.getState().messages).toHaveLength(0);
    useAiNoticeStore.getState().accept();
    await done;
    expect(sent).toHaveLength(1);
    // Acknowledged: the next send goes straight through with no dialog.
    await store.getState().send("and again");
    expect(sent).toHaveLength(2);
    expect(useAiNoticeStore.getState().dialog).toBeNull();
  });

  it("chat send: cancelling sends nothing and leaves no message", async () => {
    hostedSignedIn();
    const sent: unknown[] = [];
    const store = chatStoreWithRealGate(async (req) => (sent.push(req), reply));
    store.getState().setDraft("keep me");
    const done = store.getState().send("hello there");
    await Promise.resolve();
    useAiNoticeStore.getState().dismiss();
    await done;
    expect(sent).toHaveLength(0);
    expect(store.getState().messages).toHaveLength(0);
    expect(store.getState().pending).toBeNull();
    expect(store.getState().draft).toBe("keep me");
  });

  it("'Improve with AI' goes through chat send and is blocked the same way", async () => {
    hostedSignedIn();
    const sent: unknown[] = [];
    const store = chatStoreWithRealGate(async (req) => (sent.push(req), reply));
    const done = improveWithAI("mindmap", { aiAvailable: true }, { chat: store });
    await Promise.resolve();
    expect(sent).toHaveLength(0);
    expect(useAiNoticeStore.getState().dialog).toBe("gate");
    useAiNoticeStore.getState().accept();
    await done;
    expect(sent).toHaveLength(1);
  });

  it("local mode: send is exactly as before, with no dialog", async () => {
    useAuthStore.setState({ mode: "local", status: "signedOut", email: null });
    const sent: unknown[] = [];
    const store = chatStoreWithRealGate(async (req) => (sent.push(req), reply));
    await store.getState().send("hello there");
    expect(sent).toHaveLength(1);
    expect(useAiNoticeStore.getState().dialog).toBeNull();
  });

  it("legacy edit and generate (document store): no fetch before acknowledgement", async () => {
    hostedSignedIn();
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(String(url));
      return new Response(JSON.stringify({}), { status: 500, headers: { "content-type": "application/json" } });
    });
    const edit = useDocumentStore.getState().editAIDocument("make it shorter");
    await Promise.resolve();
    expect(calls.filter((u) => u.includes("/api/ai/"))).toHaveLength(0);
    expect(useAiNoticeStore.getState().dialog).toBe("gate");
    useAiNoticeStore.getState().dismiss(); // cancel
    await edit;
    expect(calls.filter((u) => u.includes("/api/ai/"))).toHaveLength(0);

    const generate = useDocumentStore.getState().generateAIDocument("a new document");
    await Promise.resolve();
    expect(calls.filter((u) => u.includes("/api/ai/"))).toHaveLength(0);
    useAiNoticeStore.getState().accept();
    await generate;
    expect(calls.some((u) => u.includes("/api/ai/generate"))).toBe(true);
  });

  const src = join(__dirname, "..");
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));

  it("only the gated stores import the AI API calls", () => {
    const clientFiles = files(src).filter((f) => !f.includes(`${join("src", "__tests__")}`) && /\.(ts|tsx)$/.test(f));
    const importers = (name: string) =>
      clientFiles.filter((f) => new RegExp(`\\b${name}\\b`).test(readFileSync(f, "utf8"))).map((f) => f.slice(src.length + 1).replace(/\\/g, "/"));
    expect(importers("sendChatMessage")).toEqual(["services/api.ts", "store/chatStore.ts"]);
    expect(importers("generateAIDocument").sort()).toEqual(["services/api.ts", "store/documentStore.ts"]);
    expect(importers("editAIDocumentOnServer")).toEqual(["store/documentStore.ts"]);
  });

  it("in the chat store the gate comes before any message is added (send, retry, update)", () => {
    const source = readFileSync(join(src, "store", "chatStore.ts"), "utf8");
    const body = (from: string, to: string) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)));
    expect(body("send: async (text)", "retry: async").indexOf("noticeGate()")).toBeGreaterThan(0);
    expect(body("send: async (text)", "retry: async").indexOf("noticeGate()")).toBeLessThan(body("send: async (text)", "retry: async").indexOf("append("));
    const retry = body("retry: async", "requestUpdate: async");
    expect(retry.indexOf("noticeGate()")).toBeGreaterThan(0);
    expect(retry.indexOf("noticeGate()")).toBeLessThan(retry.indexOf("startRequest("));
    const update = body("requestUpdate: async", "newConversation: ()");
    expect(update.indexOf("noticeGate()")).toBeGreaterThan(0);
    expect(update.indexOf("noticeGate()")).toBeLessThan(update.indexOf("append("));
  });
});

// ------------------------------------------------------------------ where the notice is reachable

describe("reachable afterwards", () => {
  it("the account menu lists 'AI privacy notice' (the menu only exists in hosted mode)", () => {
    const text = plain(renderToStaticMarkup(createElement(AccountMenuView, { email: "a@b.test", initialOpen: true })));
    expect(text).toContain("AI privacy notice");
  });

  it("the chat dock input area has the link in hosted mode only", () => {
    hostedSignedIn();
    expect(plain(renderToStaticMarkup(createElement(InputBar)))).toContain("AI privacy notice");
    useAuthStore.setState({ mode: "local", status: "signedOut", email: null });
    expect(plain(renderToStaticMarkup(createElement(InputBar)))).not.toContain("AI privacy notice");
    useAuthStore.setState({ mode: "unknown" });
    expect(plain(renderToStaticMarkup(createElement(InputBar)))).not.toContain("AI privacy notice");
  });

  it("the gate dialog shows the short text with Cancel and acknowledge; read-only shows the full text with Close", () => {
    const gate = plain(renderToStaticMarkup(createElement(PrivacyNoticeDialog, { mode: "gate", onAccept: () => undefined, onClose: () => undefined })));
    expect(gate).toContain(PRIVACY_NOTICE_SHORT);
    expect(gate).toContain("Cancel");
    expect(gate).toContain("I understand, continue");
    const readOnly = plain(renderToStaticMarkup(createElement(PrivacyNoticeDialog, { mode: "readonly", onClose: () => undefined })));
    expect(readOnly).toContain(PRIVACY_NOTICE_TEXT);
    expect(readOnly).toContain("Close");
    expect(readOnly).not.toContain("I understand, continue");
  });
});
