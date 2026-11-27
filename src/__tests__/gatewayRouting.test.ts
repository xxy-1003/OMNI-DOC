/**
 * T12.3: every AI path goes through the gateway. Mock provider and temporary
 * directories only: no live calls, no key, no server/data. Requirement NR15.3.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAiGateway } from "../../server/src/gateway/aiGateway";
import { createGateway, ownerFor, resolveLedgerDir } from "../../server/src/gateway";
import type { GatewayConfig } from "../../server/src/config";
import { generateDocumentFromPrompt } from "../../server/src/services/ai";
import { runAssistant } from "../../server/src/services/assistantPipeline";
import {
  createGeminiProvider,
  extractRetryAfterMs,
  ProviderError,
  type AIProvider,
  type GeminiLike,
} from "../../server/src/services/aiProvider";
import type { ChatRequest } from "@shared/assistant";

const local: GatewayConfig = { mode: "local", aiEnabled: true, dailyBudgetUsd: undefined, publicReleaseApproved: false };
const owner = { ownerId: "local-owner", ip: "127.0.0.1" };

const dirs: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

describe("no SDK import outside the provider module (static scan)", () => {
  const repo = path.resolve(__dirname, "..", "..");
  const allowed = path.join(repo, "server", "src", "services", "aiProvider.ts");
  const importRe = /(?:from\s*|import\s*\(\s*|require\s*\(\s*|import\s+)["']@google\/genai["']/;

  function walk(dir: string, out: string[]): string[] {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === "data" || name === "dist") continue;
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full, out);
      else if (/\.(ts|tsx|js|mjs|cjs)$/.test(name)) out.push(full);
    }
    return out;
  }

  it("finds the SDK only in aiProvider.ts across server/src, server/scripts and shared", () => {
    const files = [
      ...walk(path.join(repo, "server", "src"), []),
      ...walk(path.join(repo, "server", "scripts"), []),
      ...walk(path.join(repo, "shared"), []),
    ];
    expect(files.length).toBeGreaterThan(10);
    const offenders = files.filter((f) => f !== allowed && importRe.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
    expect(importRe.test(readFileSync(allowed, "utf8"))).toBe(true);
  });
});

describe("legacy generate goes through the gateway", () => {
  it("calls the provider via the gateway view and bills it", async () => {
    let calls = 0;
    const provider: AIProvider = {
      generateJson: async () => "{}",
      generateWithUsage: async () => {
        calls += 1;
        return { text: "not json", usage: { inputTokens: 10, outputTokens: 5, reported: true } };
      },
    };
    const gw = createAiGateway({ provider, config: local });
    await expect(generateDocumentFromPrompt("make a doc", gw.asProvider(owner))).rejects.toThrow();
    expect(calls).toBe(1);
  });

  it("a paused gateway fails the call with a coarse error and never reaches the provider", async () => {
    const generateWithUsage = vi.fn();
    const gw = createAiGateway({ provider: { generateJson: async () => "{}", generateWithUsage }, config: local });
    gw.setKillSwitch(true);
    await expect(generateDocumentFromPrompt("x", gw.asProvider(owner))).rejects.toMatchObject({ name: "GatewayError" });
    expect(generateWithUsage).not.toHaveBeenCalled();
  });
});

describe("validation retry is a billed gateway call", () => {
  it("attempt 2 uses the retry view and is never answered from the reuse cache", async () => {
    let calls = 0;
    const provider: AIProvider = {
      generateJson: async () => "{}",
      generateWithUsage: async () => {
        calls += 1;
        return { text: "not json", usage: { inputTokens: 10, outputTokens: 5, reported: true } };
      },
    };
    const gw = createAiGateway({ provider, config: local });
    const request: ChatRequest = {
      message: "hello",
      view: "text",
      document: {
        id: "11111111-1111-4111-8111-111111111111",
        title: "T",
        schemaVersion: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        blocks: [],
        relationships: [],
        views: {},
      },
      history: [],
    } as unknown as ChatRequest;
    const result = await runAssistant({
      request,
      provider: gw.asProvider(owner),
      retryProvider: gw.asProvider(owner, "retry"),
    });
    expect(result.ok).toBe(false);
    expect(calls).toBe(2);
  });
});

describe("Retry-After reaches the breaker", () => {
  it("reads seconds, HTTP dates and message hints", () => {
    expect(extractRetryAfterMs({ headers: { "Retry-After": "12" } })).toBe(12_000);
    expect(extractRetryAfterMs({ response: { headers: new Headers({ "retry-after": "3" }) } })).toBe(3_000);
    expect(extractRetryAfterMs({ headers: { "retry-after": new Date(1_000_000 + 7_000).toUTCString() } }, 1_000_000)).toBe(7_000);
    expect(extractRetryAfterMs({ message: '{"retryDelay":"30s"}' })).toBe(30_000);
    expect(extractRetryAfterMs({ message: "Please retry in 2.5s." })).toBe(2_500);
    expect(extractRetryAfterMs({ message: "boom" })).toBeUndefined();
  });

  it("a 429 with Retry-After becomes retryAfterMs on ProviderError and opens the breaker for that long", async () => {
    const client: GeminiLike = {
      models: {
        generateContent: async () => {
          throw Object.assign(new Error("quota"), { status: 429, headers: { "retry-after": "400" } });
        },
      },
    };
    const provider = createGeminiProvider({ getApiKey: () => "k", getModel: () => "m", createClient: () => client });
    const err = await provider.generateJson({ prompt: "p", signal: new AbortController().signal }).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).retryAfterMs).toBe(400_000);

    let now = 1_000_000;
    const gw = createAiGateway({ provider, config: local, clock: () => now });
    const first = await gw.call(owner, { prompt: "p" });
    expect(first.ok).toBe(false);
    expect(gw.available()).toEqual({ available: false, try: "later" });
    now += 401_000;
    expect(gw.available()).toEqual({ available: true });
  });
});

describe("shared gateway construction", () => {
  const provider: AIProvider = { generateJson: async () => "{}" };

  it("uses an in-memory ledger in tests and local default mode", () => {
    expect(resolveLedgerDir({ VITEST: "1" }, local, { root: "/x", sandbox: true })).toBeUndefined();
    expect(resolveLedgerDir({}, local, { root: "/x", sandbox: false })).toBeUndefined();
  });

  it("puts the ledger under the sandbox data root, and refuses a protected directory", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "gw-root-"));
    dirs.push(root);
    expect(resolveLedgerDir({}, local, { root, sandbox: true })).toBe(path.join(root, "ledger"));
    const protectedDir = path.resolve(__dirname, "..", "..", "server", "data", "ledger");
    expect(() => createGateway({ env: {}, provider, config: local, ledgerDir: protectedDir })).toThrow();
  });

  it("exposes available() and derives the owner from the request", async () => {
    const gw = createGateway({ env: { VITEST: "1" }, provider, config: local });
    expect(gw.available()).toEqual({ available: true });
    expect(ownerFor({ ip: "9.9.9.9" } as never)).toEqual({ ownerId: "local-owner", ip: "9.9.9.9" });
  });
});
