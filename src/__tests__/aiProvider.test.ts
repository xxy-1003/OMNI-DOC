/**
 * Mocked-SDK tests for the Gemini provider. A fake client is injected, so nothing
 * reaches @google/genai. Requirements 5.22, 5.23, 9.4.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ChatRequest } from "@shared/assistant";
import {
  createGeminiProvider,
  generateWithUsage,
  getChatModel,
  ProviderError,
  type GeminiLike,
} from "../../server/src/services/aiProvider";
import { MODEL } from "../../server/src/services/ai";
import { runAssistant } from "../../server/src/services/assistantPipeline";

function fakeClient(impl: () => Promise<{ text?: string }>): {
  client: GeminiLike;
  calls: Array<Parameters<GeminiLike["models"]["generateContent"]>[0]>;
} {
  const calls: Array<Parameters<GeminiLike["models"]["generateContent"]>[0]> = [];
  return {
    calls,
    client: {
      models: {
        generateContent: async (args) => {
          calls.push(args);
          return impl();
        },
      },
    },
  };
}

function providerFor(impl: () => Promise<{ text?: string }>, ...keyArg: [string | undefined?]) {
  const fake = fakeClient(impl);
  const key = keyArg.length > 0 ? keyArg[0] : "key";
  const provider = createGeminiProvider({
    getApiKey: () => key,
    getModel: () => "test-model",
    createClient: () => fake.client,
  });
  return { provider, ...fake };
}

async function kindOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(ProviderError);
    return (e as ProviderError).kind;
  }
  throw new Error("expected rejection");
}

const signal = () => new AbortController().signal;

function makeRequest(): ChatRequest {
  return {
    message: "Explain this",
    view: "text",
    history: [],
    document: {
      id: "doc-1",
      title: "Title",
      schemaVersion: 1,
      createdAt: "2024-01-01T00:00:00.000Z",
      updatedAt: "2024-01-01T00:00:00.000Z",
      blocks: [{ id: "b1", type: "paragraph", content: "Hello" }],
      relationships: [],
      views: { mindMap: { nodePositions: {} }, flowchart: { nodePositions: {} } },
    },
  } as ChatRequest;
}

describe("createGeminiProvider", () => {
  it("returns the model text and requests JSON with the abort signal", async () => {
    const { provider, calls } = providerFor(async () => ({ text: '{"a":1}' }));
    const s = signal();
    await expect(provider.generateJson({ prompt: "p", signal: s })).resolves.toBe('{"a":1}');
    expect(calls).toHaveLength(1);
    expect(calls[0].model).toBe("test-model");
    expect(calls[0].contents).toBe("p");
    expect(calls[0].config.responseMimeType).toBe("application/json");
    // The SDK gets the retry guard's signal: it fires when the caller's signal fires.
    const sdkSignal = calls[0].config.abortSignal!;
    expect(sdkSignal).toBeInstanceOf(AbortSignal);
    expect(sdkSignal.aborted).toBe(false);
    const controller = new AbortController();
    const { provider: second, calls: secondCalls } = providerFor(async () => ({ text: "{}" }));
    await second.generateJson({ prompt: "p", signal: controller.signal });
    controller.abort();
    expect(secondCalls[0].config.abortSignal!.aborted).toBe(true);
  });

  it("with retries off, passes the caller's own signal and installs no retry guard", async () => {
    const fake = fakeClient(async () => ({ text: "{}" }));
    const provider = createGeminiProvider({ getApiKey: () => "key", getModel: () => "m", createClient: () => fake.client, retries: false });
    const s = signal();
    await provider.generateJson({ prompt: "p", signal: s });
    expect(fake.calls[0].config.abortSignal).toBe(s);
    expect(fake.calls[0].config).not.toHaveProperty("httpOptions");
  });

  it("returns invalid JSON text unchanged and the pipeline rejects it", async () => {
    const { provider } = providerFor(async () => ({ text: "not json {" }));
    await expect(provider.generateJson({ prompt: "p", signal: signal() })).resolves.toBe(
      "not json {",
    );
    const result = await runAssistant({ request: makeRequest(), provider });
    expect(result).toMatchObject({ ok: false, status: 502 });
  });

  it("returns valid JSON that fails the schema and the pipeline rejects it", async () => {
    const { provider, calls } = providerFor(async () => ({ text: '{"reply":"","operations":"x"}' }));
    const result = await runAssistant({ request: makeRequest(), provider });
    expect(result).toMatchObject({ ok: false, status: 502 });
    expect(calls).toHaveLength(2); // one retry on validation failure
  });

  it("accepts a valid response through the pipeline", async () => {
    const { provider } = providerFor(async () => ({
      text: JSON.stringify({ intent: "explain", reply: "ok", operations: [] }),
    }));
    const result = await runAssistant({ request: makeRequest(), provider });
    expect(result).toMatchObject({ ok: true, reply: "ok" });
  });

  it("classifies quota errors (status 429 and RESOURCE_EXHAUSTED)", async () => {
    const a = providerFor(async () => {
      throw Object.assign(new Error("x"), { status: 429 });
    });
    expect(await kindOf(a.provider.generateJson({ prompt: "p", signal: signal() }))).toBe("quota");
    const b = providerFor(async () => {
      throw new Error("RESOURCE_EXHAUSTED: quota");
    });
    expect(await kindOf(b.provider.generateJson({ prompt: "p", signal: signal() }))).toBe("quota");
  });

  it("classifies an aborted request as timeout", async () => {
    const controller = new AbortController();
    const { provider } = providerFor(async () => {
      controller.abort();
      throw Object.assign(new Error("aborted"), { name: "AbortError" });
    });
    expect(await kindOf(provider.generateJson({ prompt: "p", signal: controller.signal }))).toBe(
      "timeout",
    );
  });

  it.each([undefined, "", "   "])("reports not-configured for key %j without calling the client", async (key) => {
    const { provider, calls } = providerFor(async () => ({ text: "{}" }), key as string | undefined);
    expect(await kindOf(provider.generateJson({ prompt: "p", signal: signal() }))).toBe(
      "not-configured",
    );
    expect(calls).toHaveLength(0);
  });

  it("classifies model-not-found (status 404)", async () => {
    const { provider } = providerFor(async () => {
      throw Object.assign(new Error("models/x is not found"), { status: 404 });
    });
    expect(await kindOf(provider.generateJson({ prompt: "p", signal: signal() }))).toBe(
      "not-found",
    );
  });

  it("classifies other failures as other", async () => {
    const { provider } = providerFor(async () => {
      throw new Error("boom");
    });
    expect(await kindOf(provider.generateJson({ prompt: "p", signal: signal() }))).toBe("other");
  });
});

describe("provider usage reporting (T12.1)", () => {
  type Resp = { text?: string; usageMetadata?: Record<string, number> };
  const usageProvider = (impl: () => Promise<Resp>) =>
    createGeminiProvider({
      getApiKey: () => "key",
      getModel: () => "secret-model-name",
      createClient: () => ({ models: { generateContent: impl } }),
    });

  it("passes SDK token usage through with the text", async () => {
    const p = usageProvider(async () => ({
      text: "{}",
      usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 34 },
    }));
    const r = await generateWithUsage(p, { prompt: "p", signal: signal() });
    expect(r).toEqual({ text: "{}", usage: { inputTokens: 12, outputTokens: 34, reported: true, inputReported: true, outputReported: true } });
  });

  it("flags usage as not reported when the SDK omits it", async () => {
    const p = usageProvider(async () => ({ text: "{}" }));
    const r = await generateWithUsage(p, { prompt: "p", signal: signal() });
    expect(r.usage).toEqual({ inputTokens: 0, outputTokens: 0, reported: false, inputReported: false, outputReported: false });
  });

  it("falls back for providers without generateWithUsage", async () => {
    const r = await generateWithUsage({ generateJson: async () => "x" }, { prompt: "p", signal: signal() });
    expect(r).toEqual({ text: "x", usage: { inputTokens: 0, outputTokens: 0, reported: false, inputReported: false, outputReported: false } });
  });

  it.each([
    [Object.assign(new Error("x"), { status: 429 }), "quota"],
    [Object.assign(new Error("a"), { name: "AbortError" }), "timeout"],
    [Object.assign(new Error("not found"), { status: 404 }), "config"],
    [new Error("boom"), "other"],
  ])("assigns a coarse error class", async (thrown, cls) => {
    const p = usageProvider(async () => {
      throw thrown;
    });
    try {
      await p.generateWithUsage!({ prompt: "p", signal: signal() });
      throw new Error("expected rejection");
    } catch (e) {
      expect((e as ProviderError).errorClass).toBe(cls);
    }
  });

  it("never exposes the model name in results, errors or logs", async () => {
    const logs: string[] = [];
    const spies = (["log", "warn", "error", "info"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logs.push(a.join(" "))),
    );
    try {
      const ok = usageProvider(async () => ({ text: "{}", usageMetadata: { promptTokenCount: 1 } }));
      const result = await generateWithUsage(ok, { prompt: "p", signal: signal() });
      const bad = usageProvider(async () => {
        throw Object.assign(new Error("models/secret-model-name is not found"), { status: 404 });
      });
      let err: ProviderError | undefined;
      try {
        await bad.generateWithUsage!({ prompt: "p", signal: signal() });
      } catch (e) {
        err = e as ProviderError;
      }
      expect(JSON.stringify(result)).not.toContain("secret-model-name");
      expect(err?.message).not.toContain("secret-model-name");
      expect(JSON.stringify({ kind: err?.kind, cls: err?.errorClass })).not.toContain("secret-model-name");
      expect(logs.join("\n")).not.toContain("secret-model-name");
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
  });
});

describe("getChatModel", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns the default model when GEMINI_MODEL is unset", async () => {
    vi.stubEnv("GEMINI_MODEL", "");
    delete process.env.GEMINI_MODEL;
    expect(await getChatModel()).toBe(MODEL);
  });

  it("returns the trimmed override when GEMINI_MODEL is set and qualified", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiprov-"));
    try {
      const file = path.join(dir, "q.json");
      fs.writeFileSync(file, JSON.stringify({ models: [{ id: "custom-model", date: "2026-01-01", result: "pass" }] }));
      vi.stubEnv("OMNI_MODEL_QUALIFICATION_FILE", file);
      vi.stubEnv("GEMINI_MODEL", "  custom-model ");
      expect(await getChatModel()).toBe("custom-model");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
