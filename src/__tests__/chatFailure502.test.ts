// @vitest-environment node
/**
 * What the user sees when the server answers a chat request with HTTP 502 (failed extraction).
 * Uses the real sendChatMessage and the real chat store; only the network boundary (fetch) is
 * stood in for. The text must be a short plain sentence: no raw error, no model id, no limits.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OmniDocument } from "@shared/document";
import { sendChatMessage } from "../services/api";
import { createChatStore } from "../store/chatStore";
import { useDocumentStore } from "../store/documentStore";

const doc = { id: "doc-1", title: "T", blocks: [{ id: "b1", type: "paragraph", content: "one" }], relationships: [], views: {} } as unknown as OmniDocument;

function storeWithFetch(response: Response | Error) {
  vi.stubGlobal("fetch", async () => {
    if (response instanceof Error) throw response;
    return response;
  });
  let n = 0;
  return createChatStore({
    sendChat: (req) => sendChatMessage(req),
    documentStore: useDocumentStore,
    now: () => 1_700_000_000_000,
    timeoutMs: 60_000,
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>),
    newId: () => `id-${++n}`,
  });
}

const INTERNALS = /gemini|AIza|RESOURCE_EXHAUSTED|quota|stack|at \S+ \(|\bundefined\b|\[object|SyntaxError|<html|8192/i;

beforeEach(() => {
  useDocumentStore.setState({ document: doc, documents: [doc], isLoading: false, isSaving: false, error: null, undoLog: [] });
});
afterEach(() => vi.unstubAllGlobals());

describe("HTTP 502 from a failed extraction", () => {
  const bodies: [string, Response][] = [
    ["server message and code", new Response(JSON.stringify({ message: "The Assistant could not produce a valid result.", code: "validation" }), { status: 502 })],
    ["JSON without a message", new Response(JSON.stringify({}), { status: 502 })],
    ["non-JSON body", new Response("<html>Bad Gateway gemini-x</html>", { status: 502 })],
    ["empty body", new Response(null, { status: 502 })],
  ];
  for (const [label, res] of bodies) {
    it(`shows one friendly error message (${label})`, async () => {
      const store = storeWithFetch(res);
      await store.getState().send("turn this into a table");
      const errors = store.getState().messages.filter((m) => m.role === "error");
      expect(errors).toHaveLength(1);
      const text = errors[0].text;
      expect(text.trim().length).toBeGreaterThan(10);
      expect(text).toMatch(/assistant/i);
      expect(text).not.toMatch(INTERNALS);
      expect(store.getState().pending).toBeNull();
      expect(useDocumentStore.getState().document).toBe(doc);
    });
  }
});
