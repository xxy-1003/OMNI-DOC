/**
 * T12.4: availability signal and friendly error mapping (design §16.5, §16.12, NR15.14).
 * Mock provider and in-memory gateway only: no live calls, no key, no server/data.
 */
import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Request, Response } from "express";
import type { OmniDocument } from "@shared/document";
import { createAiGateway, FRIENDLY_MESSAGES, GatewayError, type GatewayFailureKind } from "../../server/src/gateway/aiGateway";
import { GATEWAY_CODES, GATEWAY_STATUS, mapGatewayError } from "../../server/src/gateway/friendlyErrors";
import { createStatusHandler } from "../../server/src/routes/aiStatus";
import { createChatHandler } from "../../server/src/routes/chat";
import { createAiHandlers } from "../../server/src/routes/aiHandlers";
import { createDocumentStorage } from "../../server/src/storage/documentStorage";
import type { GatewayConfig } from "../../server/src/config";
import type { AIProvider } from "../../server/src/services/aiProvider";

const local: GatewayConfig = { mode: "local", aiEnabled: true, dailyBudgetUsd: undefined, publicReleaseApproved: false };
const owner = { ownerId: "local-owner", ip: "127.0.0.1" };
const KINDS: GatewayFailureKind[] = ["unavailable-soon", "unavailable-later", "too-large", "busy"];

function fakeRes() {
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    status(c: number) { this.statusCode = c; return this; },
    json(b: unknown) { this.body = b; return this; },
    set() { return this; },
  };
  return res as typeof res & Response;
}

const doc: OmniDocument = {
  id: "11111111-1111-4111-8111-111111111111",
  title: "T",
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks: [{ id: "b1", type: "paragraph", content: "hello" }],
  relationships: [],
  views: {},
} as OmniDocument;

const chatBody = { message: "fix it", document: doc, view: "text", history: [] };
const NUMBER_WITH_UNIT = /\d+\s*(%|ms|s|sec|seconds?|min|minutes?|hours?|h|tokens?|requests?|chars?|characters?|kb|mb|usd|\$)/i;

function expectNoLeak(value: unknown): void {
  const text = JSON.stringify(value);
  expect(text).not.toMatch(NUMBER_WITH_UNIT);
  expect(text).not.toMatch(/\d/);
  expect(text).not.toMatch(/gemini|flash|lite|quota|limit/i);
}

describe("GET /api/ai/status", () => {
  const run = (gw: { available: () => unknown }) => {
    const res = fakeRes();
    createStatusHandler(() => gw as never)({} as Request, res);
    return res.body as Record<string, unknown>;
  };

  it("returns exactly {available:true} when available", () => {
    const body = run(createAiGateway({ provider: { generateJson: async () => "{}" } as never, config: local }));
    expect(Object.keys(body)).toEqual(["available"]);
    expect(body).toEqual({ available: true });
  });

  it("returns exactly {available:false, try} when paused or breaker is open", () => {
    const gw = createAiGateway({ provider: { generateJson: async () => "{}" } as never, config: local });
    gw.setKillSwitch(true);
    const body = run(gw);
    expect(Object.keys(body).sort()).toEqual(["available", "try"]);
    expect(body).toEqual({ available: false, try: "later" });
    expectNoLeak(body);
  });

  it("maps a short breaker wait to soon, with only the two keys", () => {
    const body = run({ available: () => ({ available: false, try: "soon" }) });
    expect(body).toEqual({ available: false, try: "soon" });
  });
});

describe("shared friendly mapper", () => {
  it("maps each gateway kind to its fixed message, status and code", () => {
    const seen = new Set<string>();
    for (const kind of KINDS) {
      const f = mapGatewayError(new GatewayError(kind));
      expect(f).toEqual({ status: GATEWAY_STATUS[kind], message: FRIENDLY_MESSAGES[kind], code: GATEWAY_CODES[kind] });
      seen.add(f!.code);
      expectNoLeak({ message: f!.message, code: f!.code });
    }
    expect(seen.size).toBe(4);
    expect(GATEWAY_STATUS).toMatchObject({ busy: 429, "too-large": 413, "unavailable-soon": 503, "unavailable-later": 503 });
  });

  it("uses the design §16.12 wording for the three availability messages", () => {
    expect(FRIENDLY_MESSAGES["unavailable-soon"]).toMatch(/short break/);
    expect(FRIENDLY_MESSAGES["unavailable-later"]).toMatch(/resting/);
    expect(FRIENDLY_MESSAGES["too-large"]).toMatch(/a bit long/);
  });

  it("ignores non-gateway errors", () => {
    expect(mapGatewayError(new Error("x"))).toBeNull();
    expect(mapGatewayError(null)).toBeNull();
  });
});

describe("chat route", () => {
  const providerThrowing = (kind: GatewayFailureKind): AIProvider => ({
    generateJson: async () => {
      throw new GatewayError(kind);
    },
  });
  const post = async (provider: AIProvider, retryProvider?: AIProvider) => {
    const handler = createChatHandler({
      provider,
      ...(retryProvider ? { retryProvider } : {}),
      getApiKey: () => "k",
      maxPromptChars: 200000,
      now: () => 0,
      log: () => undefined,
    });
    const res = fakeRes();
    await handler({ body: chatBody } as Request, res);
    return res;
  };

  it.each(KINDS)("maps gateway kind %s to its friendly response", async (kind) => {
    const res = await post(providerThrowing(kind));
    expect(res.statusCode).toBe(GATEWAY_STATUS[kind]);
    expect(res.body).toEqual({ success: false, message: FRIENDLY_MESSAGES[kind], code: GATEWAY_CODES[kind] });
    expectNoLeak(res.body);
  });

  it("maps a gateway failure on the validation retry too", async () => {
    const bad: AIProvider = { generateJson: async () => "not json" };
    const res = await post(bad, providerThrowing("busy"));
    expect(res.statusCode).toBe(429);
    expect((res.body as { code: string }).code).toBe("ai-busy");
  });

  it("keeps the existing shape for non-gateway errors", async () => {
    const res = await post({ generateJson: async () => { throw new Error("boom"); } });
    expect(res.statusCode).toBe(502);
    expect(res.body).toEqual({ success: false, message: "The Assistant request failed." });
  });

  it("keeps the legacy 400 validation response unchanged", async () => {
    const handler = createChatHandler({ provider: providerThrowing("busy"), getApiKey: () => "k", maxPromptChars: 1, now: () => 0, log: () => undefined });
    const res = fakeRes();
    await handler({ body: { ...chatBody, message: "" } } as Request, res);
    expect(res.statusCode).toBe(400);
    expect(Object.keys(res.body as object).sort()).toEqual(["message", "success"]);
  });

  it("local-mode second simultaneous request gets the friendly busy answer", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const upstream = vi.fn(async () => {
      await gate;
      return { text: JSON.stringify({ reply: "ok", operations: [] }), usage: { inputTokens: 1, outputTokens: 1, reported: true } };
    });
    const gw = createAiGateway({ provider: { generateJson: async () => "{}", generateWithUsage: upstream }, config: local });
    const first = post(gw.asProvider(owner), gw.asProvider(owner, "retry"));
    await vi.waitFor(() => expect(upstream).toHaveBeenCalledTimes(1));
    const second = await post(gw.asProvider(owner), gw.asProvider(owner, "retry"));
    expect(second.statusCode).toBe(429);
    expect(second.body).toEqual({ success: false, message: FRIENDLY_MESSAGES.busy, code: "ai-busy" });
    release();
    await first;
    expect(upstream).toHaveBeenCalledTimes(1);
  });
});

describe("legacy generate and edit", () => {
  const root = mkdtempSync(path.join(tmpdir(), "omni-t124-"));
  const storage = createDocumentStorage({
    documentsDir: path.join(root, "documents"),
    historyDir: path.join(root, "history"),
    onWarning: () => undefined,
  });

  it.each(KINDS)("generate and edit map %s", async (kind) => {
    await storage.read(doc.id).catch(() => storage.create(doc.id, doc));
    const fail = async () => {
      throw new GatewayError(kind);
    };
    const h = createAiHandlers({ storage, generate: fail, edit: fail, log: () => undefined });
    const g = fakeRes();
    await h.generate({ body: { prompt: "make" } } as Request, g);
    const e = fakeRes();
    await h.edit({ body: { documentId: doc.id, instruction: "tidy" } } as Request, e);
    for (const res of [g, e]) {
      expect(res.statusCode).toBe(GATEWAY_STATUS[kind]);
      expect(res.body).toEqual({ success: false, persisted: false, message: FRIENDLY_MESSAGES[kind], code: GATEWAY_CODES[kind] });
      expectNoLeak(res.body);
    }
  });

  it("keeps the legacy 500 for non-gateway errors", async () => {
    const h = createAiHandlers({
      storage,
      generate: async () => { throw new Error("x"); },
      edit: async () => { throw new Error("x"); },
      log: () => undefined,
    });
    const g = fakeRes();
    await h.generate({ body: { prompt: "make" } } as Request, g);
    expect(g.statusCode).toBe(500);
    expect(g.body).toEqual({ success: false, persisted: false, message: "Unable to generate document using AI." });
    rmSync(root, { recursive: true, force: true });
  });
});

describe("real gateway outcomes", () => {
  it("a paused gateway and an oversized prompt produce fixed messages with no numbers", async () => {
    const gw = createAiGateway({ provider: { generateJson: async () => "{}", generateWithUsage: vi.fn() }, config: local });
    gw.setKillSwitch(true);
    const paused = await gw.call(owner, { prompt: "hi" });
    expect(paused).toMatchObject({ ok: false, kind: "unavailable-later", message: FRIENDLY_MESSAGES["unavailable-later"] });
    gw.setKillSwitch(false);
    const big = await gw.call(owner, { prompt: "x".repeat(50_000_000) });
    expect(big).toMatchObject({ ok: false, kind: "too-large", message: FRIENDLY_MESSAGES["too-large"] });
    expectNoLeak(paused);
    expectNoLeak(big);
  });
});
