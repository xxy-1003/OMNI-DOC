/**
 * Gemini token accounting and partial usage in the gateway (T12.1 correction A1b).
 * Mock clients and temporary directories only. No live calls, no key, no server/data.
 */
import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createGeminiProvider,
  generateWithUsage,
  usageFromGemini,
  type ProviderResult,
  type AIProvider,
} from "../../server/src/services/aiProvider";
import { createAiGateway } from "../../server/src/gateway/aiGateway";
import { dayString } from "../../server/src/gateway/ledger";
import type { GatewayConfig } from "../../server/src/config";

const signal = () => new AbortController().signal;
const MODEL_NAME = "secret-model-name";

function viaProvider(usageMetadata?: Record<string, number>) {
  const p = createGeminiProvider({
    getApiKey: () => "key",
    getModel: () => MODEL_NAME,
    createClient: () => ({ models: { generateContent: async () => ({ text: "{}", usageMetadata }) } }),
  });
  return generateWithUsage(p, { prompt: "p", signal: signal() });
}

describe("usageFromGemini", () => {
  it("counts thinking tokens as output through total minus prompt", () => {
    const u = usageFromGemini({ promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 20, totalTokenCount: 35 });
    expect(u).toEqual({ inputTokens: 10, outputTokens: 25, reported: true, inputReported: true, outputReported: true });
  });

  it("adds tool-use prompt tokens to input without double counting them", () => {
    const u = usageFromGemini({ promptTokenCount: 10, toolUsePromptTokenCount: 4, candidatesTokenCount: 6, totalTokenCount: 20 });
    expect(u.inputTokens).toBe(14);
    expect(u.outputTokens).toBe(6);
  });

  it("falls back to candidates + thoughts when total is absent", () => {
    expect(usageFromGemini({ promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 7 }).outputTokens).toBe(12);
    expect(usageFromGemini({ promptTokenCount: 10, candidatesTokenCount: 5 }).outputTokens).toBe(5);
  });

  it("does not report output from thoughts alone", () => {
    const u = usageFromGemini({ promptTokenCount: 10, thoughtsTokenCount: 7 });
    expect(u).toMatchObject({ inputReported: true, outputReported: false, reported: false, outputTokens: 0, outputMinTokens: 7 });
  });

  it("thoughts only (no candidates, no total): floor set, output still unreported", () => {
    const u = usageFromGemini({ promptTokenCount: 10, thoughtsTokenCount: 7 });
    expect(u.outputMinTokens).toBe(7);
    expect(u.outputReported).toBe(false);
  });

  it("no floor when candidates, total, or valid thoughts are not in the thoughts-only shape", () => {
    expect(usageFromGemini({ promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 7 })).not.toHaveProperty("outputMinTokens");
    expect(usageFromGemini({ promptTokenCount: 10, thoughtsTokenCount: 7, totalTokenCount: 30 })).not.toHaveProperty("outputMinTokens");
    expect(usageFromGemini({ promptTokenCount: 10, thoughtsTokenCount: -3 })).not.toHaveProperty("outputMinTokens");
    expect(usageFromGemini({ promptTokenCount: 10, thoughtsTokenCount: NaN })).not.toHaveProperty("outputMinTokens");
    expect(usageFromGemini({ promptTokenCount: 10, thoughtsTokenCount: Infinity })).not.toHaveProperty("outputMinTokens");
  });

  it("thoughts with unusable total and no candidates still gives the floor", () => {
    const u = usageFromGemini({ promptTokenCount: 10, thoughtsTokenCount: 7, totalTokenCount: 8 });
    expect(u).toMatchObject({ outputReported: false, outputMinTokens: 7 });
  });

  it.each([
    ["negative prompt", { promptTokenCount: -1, candidatesTokenCount: 5 }, false, true, 5],
    ["NaN prompt", { promptTokenCount: NaN, candidatesTokenCount: 5 }, false, true, 5],
    ["total below prompt, candidates present", { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 8 }, true, true, 5],
    ["total below prompt, no candidates", { promptTokenCount: 10, totalTokenCount: 8 }, true, false, 0],
    ["negative total", { promptTokenCount: 10, candidatesTokenCount: 3, totalTokenCount: -4 }, true, true, 3],
    ["infinite candidates", { promptTokenCount: 10, candidatesTokenCount: Infinity }, true, false, 0],
  ])("handles invalid metadata safely: %s", (_n, meta, inRep, outRep, out) => {
    const u = usageFromGemini(meta);
    expect(u.inputReported).toBe(inRep);
    expect(u.outputReported).toBe(outRep);
    expect(u.reported).toBe(inRep && outRep);
    expect(u.outputTokens).toBe(out);
  });

  it("marks everything unreported when usageMetadata is absent", () => {
    expect(usageFromGemini(undefined)).toEqual({ inputTokens: 0, outputTokens: 0, reported: false, inputReported: false, outputReported: false });
  });

  it("does not leak the model name or counts into the provider result text", async () => {
    const r = await viaProvider({ promptTokenCount: 1, totalTokenCount: 3 });
    expect(JSON.stringify(r)).not.toContain(MODEL_NAME);
    expect(r.usage.outputTokens).toBe(2);
  });
});

describe("gateway partial usage accounting", () => {
  const local: GatewayConfig = { mode: "local", aiEnabled: true, dailyBudgetUsd: undefined, publicReleaseApproved: false };
  const T0 = Date.UTC(2031, 5, 15, 12, 0, 0);
  const dirs: string[] = [];
  afterEach(() => {
    while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true });
  });

  /** Prompt of 400 chars => estimated input 100; estimated output 50. Price 1 USD per million tokens. */
  async function run(usage: ProviderResult["usage"], estimatedOutputTokens = 50) {
    const dir = mkdtempSync(path.join(os.tmpdir(), "gw-usage-"));
    dirs.push(dir);
    const provider: AIProvider = { generateJson: async () => "{}", generateWithUsage: async () => ({ text: "{}", usage }) };
    const gw = createAiGateway({
      provider,
      config: local,
      clock: () => T0,
      ledgerDir: dir,
      limits: { inputUsdPerMillion: 1, outputUsdPerMillion: 1, estimatedOutputTokens },
    });
    const out = await gw.call({ ownerId: "o", ip: "1.1.1.1" }, { prompt: "a".repeat(400) });
    await gw.flush();
    const day = JSON.parse(readFileSync(path.join(dir, `ledger-${dayString(T0)}.json`), "utf-8")) as {
      inputTokens: number;
      outputTokens: number;
      costUsd: number;
    };
    return { out, day };
  }

  it("fully reported: ledger uses both reported values", async () => {
    const { day } = await run({ inputTokens: 7, outputTokens: 9, reported: true, inputReported: true, outputReported: true });
    expect([day.inputTokens, day.outputTokens]).toEqual([7, 9]);
    expect(day.costUsd).toBeCloseTo(16 / 1e6, 12);
  });

  it("input only reported: output is estimated", async () => {
    const { day } = await run({ inputTokens: 7, outputTokens: 0, reported: false, inputReported: true, outputReported: false });
    expect([day.inputTokens, day.outputTokens]).toEqual([7, 50]);
    expect(day.costUsd).toBeCloseTo(57 / 1e6, 12);
  });

  it("output only reported: input is estimated", async () => {
    const { day } = await run({ inputTokens: 0, outputTokens: 9, reported: false, inputReported: false, outputReported: true });
    expect([day.inputTokens, day.outputTokens]).toEqual([100, 9]);
    expect(day.costUsd).toBeCloseTo(109 / 1e6, 12);
  });

  it("fully estimated when nothing is reported", async () => {
    const { day } = await run({ inputTokens: 0, outputTokens: 0, reported: false, inputReported: false, outputReported: false });
    expect([day.inputTokens, day.outputTokens]).toEqual([100, 50]);
    expect(day.costUsd).toBeCloseTo(150 / 1e6, 12);
  });

  it("thoughts-only floor above a small estimate: ledger records at least the thoughts count", async () => {
    const usage = usageFromGemini({ promptTokenCount: 7, thoughtsTokenCount: 80 });
    const { day } = await run(usage, 10);
    expect([day.inputTokens, day.outputTokens]).toEqual([7, 80]);
    expect(day.costUsd).toBeCloseTo(87 / 1e6, 12);
  });

  it("thoughts-only floor below a larger estimate: ledger records the estimate", async () => {
    const usage = usageFromGemini({ promptTokenCount: 7, thoughtsTokenCount: 20 });
    const { day } = await run(usage, 50);
    expect([day.inputTokens, day.outputTokens]).toEqual([7, 50]);
  });

  it("thoughts + candidates is unchanged: reported sum is used, floor ignored", async () => {
    const usage = usageFromGemini({ promptTokenCount: 7, candidatesTokenCount: 5, thoughtsTokenCount: 80 });
    const { day } = await run(usage, 10);
    expect([day.inputTokens, day.outputTokens]).toEqual([7, 85]);
  });

  it("total present is unchanged", async () => {
    const usage = usageFromGemini({ promptTokenCount: 7, thoughtsTokenCount: 80, totalTokenCount: 30 });
    const { day } = await run(usage, 10);
    expect([day.inputTokens, day.outputTokens]).toEqual([7, 23]);
  });

  it("invalid thoughts are ignored: plain estimate", async () => {
    const usage = usageFromGemini({ promptTokenCount: 7, thoughtsTokenCount: -80 });
    const { day } = await run(usage, 10);
    expect([day.inputTokens, day.outputTokens]).toEqual([7, 10]);
  });

  it("the floor does not leak counts or the model name through the outward outcome", async () => {
    const r = await viaProvider({ promptTokenCount: 7, thoughtsTokenCount: 80 });
    expect(JSON.stringify(r)).not.toContain(MODEL_NAME);
    const { out } = await run(r.usage, 10);
    const s = JSON.stringify(out);
    expect(s).not.toContain(MODEL_NAME);
  });

  it("a legacy usage object without per-part flags follows `reported`", async () => {
    const { day } = await run({ inputTokens: 3, outputTokens: 4, reported: true });
    expect([day.inputTokens, day.outputTokens]).toEqual([3, 4]);
  });

  it("no model name or counts reach the outward outcome of a failure-free call beyond the result", async () => {
    const { out } = await run({ inputTokens: 7, outputTokens: 0, reported: false, inputReported: true, outputReported: false });
    expect(JSON.stringify(out)).not.toContain(MODEL_NAME);
  });
});
