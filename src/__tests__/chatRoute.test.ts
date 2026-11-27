/**
 * Route tests for POST /api/ai/chat (createChatHandler) with fake req/res and a mocked provider.
 *
 * Property 12: Invalid requests never reach the provider
 * **Validates: Requirements 5.2, 5.3, 5.4, 5.8, 7.3**
 * Unit tests: Requirements 5.5, 5.8, 5.13, 5.16, 5.17, 6.7
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import fc from "fast-check";
import type { OmniDocument } from "@shared/document";

const fsSpies = vi.hoisted(() => ({
  writeFile: vi.fn(),
  rename: vi.fn(),
  mkdir: vi.fn(),
  unlink: vi.fn(),
  writeJsonAtomic: vi.fn(),
}));

vi.mock("node:fs/promises", async (orig) => {
  const actual = await orig<typeof import("node:fs/promises")>();
  return { ...actual, ...fsSpies, default: { ...actual, ...fsSpies } };
});
vi.mock("../../server/src/writeJsonAtomic", () => ({ writeJsonAtomic: fsSpies.writeJsonAtomic }));

import { createChatHandler, type ChatDeps } from "../../server/src/routes/chat";
import { CHAT_MESSAGES, chatErrorHandler } from "../../server/src/services/chatErrors";
import type { AIProvider } from "../../server/src/services/aiProvider";
import type { PipelineLogEntry } from "../../server/src/services/assistantPipeline";

const SECRET_KEY = "SECRET-KEY-VALUE-123";
const DOC_MARKER = "UNIQUE-DOCUMENT-CONTENT-MARKER";

function makeDoc(): OmniDocument {
  return {
    id: "doc-1",
    title: "Title",
    schemaVersion: 1,
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
    blocks: [
      { id: "b1", type: "paragraph", content: DOC_MARKER },
      { id: "b2", type: "paragraph", content: "World" },
    ],
    relationships: [],
    views: {},
  } as OmniDocument;
}

function validBody(): Record<string, unknown> {
  return { message: "Fix the first block", document: makeDoc(), view: "text", history: [] };
}

const goodOutput = JSON.stringify({
  reply: "Done.",
  operations: [{ op: "updateBlock", id: "b1", changes: { content: "Hello 2" } }],
});

function setup(overrides: Partial<ChatDeps> = {}, output: string = goodOutput) {
  const generateJson = vi.fn(async () => output);
  const logs: PipelineLogEntry[] = [];
  const deps: ChatDeps = {
    provider: { generateJson } as unknown as AIProvider,
    getApiKey: () => SECRET_KEY,
    maxPromptChars: 200000,
    now: () => 1_700_000_000_000,
    log: (e) => logs.push(e),
    ...overrides,
  };
  const handler = createChatHandler(deps);
  return { handler, generateJson, logs, deps };
}

async function call(handler: ReturnType<typeof createChatHandler>, body: unknown) {
  let status = 200;
  let json: unknown;
  const res = {
    status(code: number) {
      status = code;
      return res;
    },
    json(payload: unknown) {
      json = payload;
      return res;
    },
  };
  await handler({ body } as never, res as never);
  return { status, json: json as Record<string, unknown> };
}

beforeEach(() => {
  Object.values(fsSpies).forEach((s) => s.mockReset());
});

describe("Property 12: invalid requests never reach the provider", () => {
  const arbInvalidBody = fc.oneof(
    // message violations
    fc.constantFrom("", "   ", "x".repeat(8001)).map((message) => ({ ...validBody(), message })),
    fc.constantFrom(undefined, null, 5, {}).map((message) => ({ ...validBody(), message })),
    // view violations
    fc
      .oneof(fc.string().filter((s) => !["text", "grid", "mindmap", "flowchart"].includes(s)), fc.constant(undefined))
      .map((view) => ({ ...validBody(), view })),
    // history violations
    fc.constant({ ...validBody(), history: Array.from({ length: 21 }, () => ({ role: "user", text: "hi" })) }),
    fc.constant({ ...validBody(), history: "nope" }),
    // document violations
    fc.constant({ ...validBody(), document: { id: "x" } }),
    // selectedContext violations
    fc.constant({ ...validBody(), selectedContext: { blockIds: ["missing"] } }),
    fc.constant({ ...validBody(), selectedContext: { blockIds: ["b1", "b1"] } }),
    // non-object bodies
    fc.constantFrom(undefined, null, "text", 42, []),
  );

  it("answers 400 without calling the provider", async () => {
    await fc.assert(
      fc.asyncProperty(arbInvalidBody, async (body) => {
        const { handler, generateJson } = setup();
        const { status, json } = await call(handler, body);
        expect(status).toBe(400);
        expect(json.success).toBe(false);
        expect(generateJson).not.toHaveBeenCalled();
      }),
      { numRuns: 100 },
    );
  });

  it("answers 413 for oversized prompts without calling the provider", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 200 }), async (max) => {
        const { handler, generateJson } = setup({ maxPromptChars: max });
        const { status } = await call(handler, validBody());
        expect(status).toBe(413);
        expect(generateJson).not.toHaveBeenCalled();
      }),
      { numRuns: 25 },
    );
  });

  it("answers 503 without calling the provider when the key is missing", async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(undefined, "", " ", "\t\n  "), async (key) => {
        const { handler, generateJson } = setup({ getApiKey: () => key });
        const { status } = await call(handler, validBody());
        expect(status).toBe(503);
        expect(generateJson).not.toHaveBeenCalled();
      }),
    );
  });
});

describe("chat route unit tests", () => {
  it("returns 413 when the body is too large", async () => {
    const { handler, generateJson } = setup({ maxPromptChars: 50 });
    const { status, json } = await call(handler, validBody());
    expect(status).toBe(413);
    expect(json).toEqual({ success: false, message: CHAT_MESSAGES.documentTooLarge });
    expect(generateJson).not.toHaveBeenCalled();
  });

  it("maps a body-parser entity.too.large error to 413", () => {
    let status = 0;
    let json: unknown;
    const res = {
      headersSent: false,
      status(c: number) {
        status = c;
        return res;
      },
      json(p: unknown) {
        json = p;
        return res;
      },
    };
    chatErrorHandler({ type: "entity.too.large" }, {} as never, res as never, vi.fn());
    expect(status).toBe(413);
    expect(json).toEqual({ success: false, message: CHAT_MESSAGES.tooLarge });
  });

  it("returns an identical 503 for absent, empty, and whitespace keys, and keeps serving", async () => {
    const results: Array<{ status: number; json: Record<string, unknown> }> = [];
    let key: string | undefined = undefined;
    const { handler, generateJson } = setup({ getApiKey: () => key });
    for (const k of [undefined, "", "   "]) {
      key = k;
      results.push(await call(handler, validBody()));
    }
    expect(results[0].status).toBe(503);
    expect(results[0].json).toEqual({ success: false, message: CHAT_MESSAGES.notConfigured });
    expect(results[1]).toEqual(results[0]);
    expect(results[2]).toEqual(results[0]);
    expect(generateJson).not.toHaveBeenCalled();

    // The same handler still serves a request once a key is present.
    key = SECRET_KEY;
    const ok = await call(handler, validBody());
    expect(ok.status).toBe(200);
    expect(ok.json).toMatchObject({ success: true, documentId: "doc-1", reply: "Done." });
    expect(generateJson).toHaveBeenCalledTimes(1);
  });

  it("never touches fs or writeJsonAtomic, on success or failure", async () => {
    const ok = setup();
    expect((await call(ok.handler, validBody())).status).toBe(200);
    const bad = setup({}, "not json");
    expect((await call(bad.handler, validBody())).status).toBe(502);
    expect((await call(ok.handler, { nope: true })).status).toBe(400);

    for (const spy of Object.values(fsSpies)) expect(spy).not.toHaveBeenCalled();
  });

  it("logs contain neither the key nor Document content", async () => {
    const consoleSpies = (["log", "error", "warn", "info"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => undefined),
    );
    try {
      const all: PipelineLogEntry[] = [];
      const log = (e: PipelineLogEntry) => all.push(e);
      await call(setup({ log }).handler, validBody()); // success
      await call(setup({ log }, "not json").handler, validBody()); // retry then 502
      await call(setup({ log, maxPromptChars: 10 }).handler, validBody()); // 413
      await call(setup({ log, getApiKey: () => " " }).handler, validBody()); // 503
      await call(setup({ log }).handler, { ...validBody(), view: "bad" }); // 400

      expect(all.length).toBeGreaterThan(0);
      const text =
        JSON.stringify(all) + consoleSpies.map((s) => JSON.stringify(s.mock.calls)).join("");
      expect(text).not.toContain(SECRET_KEY);
      expect(text).not.toContain(DOC_MARKER);
      for (const e of all) expect(Object.keys(e).sort()).toEqual(["stage", "ts", "type"]);
    } finally {
      consoleSpies.forEach((s) => s.mockRestore());
    }
  });

  it("response bodies never contain the key", async () => {
    const { handler } = setup({}, "not json");
    const { json } = await call(handler, validBody());
    expect(JSON.stringify(json)).not.toContain(SECRET_KEY);
  });
});
