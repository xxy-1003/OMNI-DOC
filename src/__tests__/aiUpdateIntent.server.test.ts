/**
 * T6.13 (server): the `update` intent. Only `updateBlock` on a listed AI-built block, changing only
 * `content`; V5 and the Limits checks apply to the new content; convert and extract stay additive-only;
 * a plain chat message never produces update operations (NR14.13).
 * The provider is canned. No network, no API key. Requirements NR6.16, NR4.4, NR3.10, NR14.13.
 */
import { describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";
import { ChatRequestSchema, type ChatRequest } from "@shared/assistant";
import type { OmniDocument } from "@shared/document";
import { hashValue } from "../core/document/hash";
import { runAssistant } from "../../server/src/services/assistantPipeline";
import { createChatHandler } from "../../server/src/routes/chat";
import type { AIProvider } from "../../server/src/services/aiProvider";

const ITEM_MFA = "Enable multi-factor authentication on every account";
const ITEM_PM = "Use a password manager to store unique passwords";

const doc: OmniDocument = {
  id: "doc-1",
  title: "Account Security",
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks: [
    { id: "h1", type: "heading", content: "Account Security", level: 1 },
    { id: "l1", type: "list", content: [ITEM_MFA, ITEM_PM], ordered: false },
    // AI-built, edited by the user, source unchanged: a valid update target.
    {
      id: "c1",
      type: "concept",
      content: "Password manager (my edit)",
      origin: {
        method: "ai",
        refs: [{ kind: "item", blockId: "l1", text: ITEM_PM, aligned: ITEM_PM, occurrence: 0 }],
        generatedHash: hashValue("Password manager"),
      },
    },
    {
      id: "c4",
      type: "concept",
      content: "MFA (my edit)",
      origin: {
        method: "ai",
        refs: [{ kind: "item", blockId: "l1", text: ITEM_MFA, aligned: ITEM_MFA, occurrence: 0 }],
        generatedHash: hashValue("MFA"),
      },
    },
    {
      id: "c2",
      type: "concept",
      content: "Multi-factor",
      origin: {
        method: "rule",
        refs: [{ kind: "item", blockId: "l1", text: ITEM_MFA, aligned: ITEM_MFA, occurrence: 0 }],
        generatedHash: hashValue("Multi-factor"),
      },
    },
    { id: "c3", type: "concept", content: "Free idea", origin: { method: "ai-new", refs: [] } },
  ],
  relationships: [],
  views: {},
};

const updateRequest = (ids: string[] = ["c1"], over: Partial<ChatRequest> = {}): ChatRequest => ({
  message: "Update this block from the text it came from.",
  document: structuredClone(doc),
  view: "mindmap",
  history: [],
  intent: "update",
  updateBlockIds: ids,
  ...over,
});
const chatRequest = (message: string, over: Partial<ChatRequest> = {}): ChatRequest => ({
  message,
  document: structuredClone(doc),
  view: "mindmap",
  history: [],
  ...over,
});

const reply = (operations: unknown[], extra: Record<string, unknown> = {}) =>
  JSON.stringify({ intent: "update", reply: "Updated.", operations, ...extra });
const upd = (id: string, changes: Record<string, unknown>) => ({ op: "updateBlock", id, changes });

function providerOf(output: string) {
  const generateJson = vi.fn<(input: { prompt: string }) => Promise<string>>(async () => output);
  return { provider: { generateJson } as unknown as AIProvider, generateJson, prompt: (n: number) => generateJson.mock.calls[n][0].prompt };
}

async function run(output: string, request: ChatRequest) {
  const p = providerOf(output);
  const result = await runAssistant({ request, provider: p.provider });
  return { result, p };
}

async function rejected(output: string, request: ChatRequest, ...messages: RegExp[]) {
  const { result, p } = await run(output, request);
  expect(result).toMatchObject({ ok: false, status: 502 });
  expect(p.generateJson).toHaveBeenCalledTimes(2);
  for (const m of messages) expect(p.prompt(1)).toMatch(m);
}

describe("update intent: accepted", () => {
  it("accepts updateBlock content on a listed AI block; the server writes the origin bookkeeping", async () => {
    const { result, p } = await run(reply([upd("c1", { content: "Use a password manager" })]), updateRequest());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.intent).toBe("update");
    expect(result.updateBlockIds).toEqual(["c1"]);
    expect(result.changeSet.operations).toHaveLength(1);
    const op = result.changeSet.operations[0];
    expect(op.op).toBe("updateBlock");
    if (op.op !== "updateBlock") return;
    expect(Object.keys(op.changes).sort()).toEqual(["content", "origin"]);
    expect(op.changes.origin).toMatchObject({
      method: "ai",
      generatedHash: hashValue("Use a password manager"),
      refs: [{ kind: "item", blockId: "l1", text: ITEM_PM }],
    });
    expect(p.prompt(0)).toContain("UPDATE REQUEST");
    expect(p.generateJson).toHaveBeenCalledTimes(1);
  });

  it("accepts an empty answer (nothing to change)", async () => {
    const { result } = await run(reply([]), updateRequest());
    expect(result).toMatchObject({ ok: true, intent: "update" });
  });
});

describe("update intent: rejected per operation type", () => {
  const cases: Array<[string, unknown]> = [
    ["addBlock", { op: "addBlock", block: { id: "new-1", type: "concept", content: "Extra" } }],
    ["deleteBlock", { op: "deleteBlock", id: "c1" }],
    ["moveBlock", { op: "moveBlock", id: "c1", toIndex: 0 }],
    ["addRelationship", { op: "addRelationship", relationship: { id: "r1", sourceBlockId: "c1", targetBlockId: "c4", type: "related" } }],
    ["setTitle", { op: "setTitle", title: "New title" }],
  ];
  it.each(cases)("rejects %s", async (name, op) => {
    await rejected(reply([upd("c1", { content: "Use a password manager" }), op]), updateRequest(["c1"]), new RegExp(`"${name}"`));
  });

  it("rejects an id that is not in updateBlockIds (another AI block, a rule block, a source block)", async () => {
    for (const id of ["c4", "c2", "h1", "l1"]) {
      await rejected(reply([upd(id, { content: "Use a password manager" })]), updateRequest(["c1"]), /did not choose to update/);
    }
  });

  it("rejects a change other than content (type, level, ordered)", async () => {
    await rejected(reply([upd("c1", { content: "Use a password manager", type: "process" })]), updateRequest(), /only "content"/);
    await rejected(reply([upd("c1", { content: "Use a password manager", level: 2 })]), updateRequest(), /only "content"/);
  });

  it("accepts a changes object that repeats the unchanged type", async () => {
    const { result } = await run(reply([upd("c1", { content: "Use a password manager", type: "concept" })]), updateRequest());
    expect(result.ok).toBe(true);
  });

  it("rejects an update without content, and content of another kind", async () => {
    await rejected(reply([upd("c1", {})]), updateRequest(), /no new "content"/);
    await rejected(reply([upd("c1", { content: ["a", "b"] })]), updateRequest(), /same kind/);
  });

  it("rejects the same block updated twice", async () => {
    await rejected(
      reply([upd("c1", { content: "Use a password manager" }), upd("c1", { content: "Password manager" })]),
      updateRequest(),
      /more than once/,
    );
  });

  it("rejects an intent other than update", async () => {
    await rejected(JSON.stringify({ intent: "edit", reply: "x", operations: [upd("c1", { content: "Password manager" })] }), updateRequest(), /must be "update"/);
  });
});

describe("update intent: the new content is checked (V5 and Limits)", () => {
  it("rejects content that the cited source does not support", async () => {
    await rejected(reply([upd("c1", { content: "Quantum blockchain synergy leverages decentralised cloud" })]), updateRequest(), /Source support/);
  });

  it("rejects a label over the hard limit", async () => {
    const long = Array.from({ length: 30 }, () => "password").join(" ");
    await rejected(reply([upd("c1", { content: long })]), updateRequest(), /Too long or copied/);
  });
});

describe("update intent: the request is checked before the model is called", () => {
  it("rejects empty updateBlockIds with 400 and no provider call", async () => {
    const p = providerOf(reply([]));
    const result = await runAssistant({ request: updateRequest([]), provider: p.provider });
    expect(result).toMatchObject({ ok: false, status: 400 });
    expect(p.generateJson).not.toHaveBeenCalled();
  });

  it("rejects a rule-built block, an ai-new block and an unknown id with 400 and no provider call", async () => {
    for (const id of ["c2", "c3", "nope", "h1"]) {
      const p = providerOf(reply([]));
      const result = await runAssistant({ request: updateRequest([id]), provider: p.provider });
      expect(result).toMatchObject({ ok: false, status: 400 });
      expect(p.generateJson).not.toHaveBeenCalled();
    }
  });

  it("the request schema refuses empty, duplicate and unknown ids, and ids without the update intent", () => {
    const base = updateRequest();
    expect(ChatRequestSchema.safeParse(base).success).toBe(true);
    expect(ChatRequestSchema.safeParse({ ...base, updateBlockIds: [] }).success).toBe(false);
    expect(ChatRequestSchema.safeParse({ ...base, updateBlockIds: undefined }).success).toBe(false);
    expect(ChatRequestSchema.safeParse({ ...base, updateBlockIds: ["c1", "c1"] }).success).toBe(false);
    expect(ChatRequestSchema.safeParse({ ...base, updateBlockIds: ["nope"] }).success).toBe(false);
    expect(ChatRequestSchema.safeParse({ ...base, intent: undefined }).success).toBe(false);
  });

  it("the route answers 400 for an update with empty updateBlockIds", async () => {
    const generateJson = vi.fn(async () => reply([]));
    const handler = createChatHandler({
      provider: { generateJson } as unknown as AIProvider,
      getApiKey: () => "test-key",
      maxPromptChars: 1_000_000,
      now: () => 0,
      log: () => undefined,
    });
    let status = 0;
    let body: unknown;
    const res = {
      status(code: number) {
        status = code;
        return this;
      },
      json(b: unknown) {
        body = b;
        return this;
      },
    } as unknown as Response;
    await handler({ body: { ...updateRequest(), updateBlockIds: [] } } as unknown as Request, res);
    expect(status).toBe(400);
    expect(JSON.stringify(body)).toMatch(/updateBlockIds/);
    expect(generateJson).not.toHaveBeenCalled();
  });
});

describe("convert and extract stay additive-only", () => {
  it.each(["extract", "convert"])("rejects updateBlock in a %s response", async (intent) => {
    const output = JSON.stringify({ intent, targetView: "mindmap", reply: "x", operations: [upd("c1", { content: "Password manager" })] });
    await rejected(output, chatRequest("Make a mind map of this"));
  });
});

describe("NR14.13: a chat message never updates derived blocks", () => {
  it("'update the mind map' with no selection: update operations from the model are rejected", async () => {
    const output = JSON.stringify({ intent: "edit", reply: "Updated.", operations: [upd("c1", { content: "Use a password manager" })] });
    await rejected(output, chatRequest("update the mind map"), /derived blocks the user did not select/);
  });

  it("a model answer with intent update is rejected for a chat request", async () => {
    await rejected(reply([]), chatRequest("update the mind map"), /explicit update request/);
  });

  it("the same operations on a derived block the user selected go through the normal edit path", async () => {
    const output = JSON.stringify({ intent: "edit", reply: "Edited.", operations: [upd("c1", { content: "Password manager" })] });
    const { result } = await run(output, chatRequest("shorten this", { selectedContext: { blockIds: ["c1"] } }));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.intent).toBe("edit");
  });

  it("a chat message that changes only authored blocks is not affected", async () => {
    const output = JSON.stringify({ intent: "edit", reply: "Edited.", operations: [upd("c3", { content: "Free idea 2" })] });
    const { result } = await run(output, chatRequest("rename the free idea"));
    expect(result.ok).toBe(true);
  });
});

describe("update intent: provenance of a source-drifted block", () => {
  const DRIFTED_PM = "Use a password manager to store unique passwords safely";
  const drifted = (): OmniDocument => {
    const d = structuredClone(doc);
    const l1 = d.blocks.find((b) => b.id === "l1")!;
    l1.content = [ITEM_MFA, DRIFTED_PM];
    return d;
  };
  const originOf = (r: Awaited<ReturnType<typeof run>>["result"]) => {
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("not ok");
    const op = r.changeSet.operations[0];
    if (op.op !== "updateBlock") throw new Error("not updateBlock");
    return op.changes.origin!;
  };

  it("writes refs refreshed to the current source, whatever the model sent", async () => {
    const stale = { method: "rule", refs: [{ kind: "item", blockId: "l1", text: "old text", aligned: "old text" }], generatedHash: "x" };
    const { result } = await run(
      reply([upd("c1", { content: "Use a password manager", origin: stale })]),
      updateRequest(["c1"], { document: drifted() }),
    );
    expect(originOf(result)).toMatchObject({
      method: "ai",
      generatedHash: hashValue("Use a password manager"),
      refs: [{ kind: "item", blockId: "l1", text: DRIFTED_PM, aligned: DRIFTED_PM }],
    });
  });

  it("gives the same origin with or without a model-supplied origin", async () => {
    const request = () => updateRequest(["c1"], { document: drifted() });
    const a = await run(reply([upd("c1", { content: "Use a password manager" })]), request());
    const b = await run(
      reply([upd("c1", { content: "Use a password manager", origin: { method: "rule", refs: [], detached: true, generatedHash: "bad" } })]),
      request(),
    );
    expect(originOf(b.result)).toEqual(originOf(a.result));
  });
});
