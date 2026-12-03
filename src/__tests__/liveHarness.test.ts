/**
 * T5.11: pure parts of the opt-in live harness, plus the D1 price constants and the D5 provider
 * options. No network, no real key: only fake clients and fake values.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HOSTED_LIMITS, LOCAL_LIMITS } from "../../server/src/gateway/gatewayLimits";
import {
  createGeminiProvider,
  parseMaxOutputTokens,
  parseThinkingLevel,
  type GeminiLike,
} from "../../server/src/services/aiProvider";
import {
  assertLiveOptIn,
  assertLivePath,
  assertSandboxIgnored,
  classifyUpstream,
  coarseFromStop,
  LiveCounters,
  LiveRefusal,
  observeUpstream,
  prepareRunDirs,
  redact,
  scanForLeaks,
  scanRunDir,
  shouldStop,
  sizeOf,
  T511_LIMITS,
  writeArtifact,
} from "../../server/src/live/liveHarness";

const FAKE_KEY = "AIzaSyFAKEFAKEFAKEFAKEFAKEFAKE12345678";

function tmpRepo(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "live-harness-"));
  fs.writeFileSync(path.join(root, ".gitignore"), ".sandbox/\n");
  fs.mkdirSync(path.join(root, "server", "data"), { recursive: true });
  return root;
}

describe("D1: gateway price constants", () => {
  it("use the official prices in both modes", () => {
    for (const limits of [LOCAL_LIMITS, HOSTED_LIMITS]) {
      expect(limits.inputUsdPerMillion).toBe(0.3);
      expect(limits.outputUsdPerMillion).toBe(2.5);
    }
  });
});

describe("D5: provider output cap and thinking level", () => {
  function run(opts: Partial<Parameters<typeof createGeminiProvider>[0]>) {
    const calls: Array<Parameters<GeminiLike["models"]["generateContent"]>[0]> = [];
    const client: GeminiLike = {
      models: {
        generateContent: async (args) => {
          calls.push(args);
          return { text: "{}" };
        },
      },
    };
    const provider = createGeminiProvider({ getApiKey: () => "k", getModel: () => "m", createClient: () => client, ...opts });
    return { provider, calls };
  }

  it("sends neither field by default", async () => {
    const { provider, calls } = run({});
    await provider.generateJson({ prompt: "p", signal: new AbortController().signal });
    // httpOptions carries the per-call retry guard (on by default); no output cap and no thinking level.
    expect(Object.keys(calls[0].config).sort()).toEqual(["abortSignal", "automaticContinuation", "httpOptions", "responseMimeType"]);
    expect(Object.keys(calls[0].config.httpOptions!)).toEqual(["fetch"]);
    expect(calls[0].config.automaticContinuation).toBe(false);
  });

  it("with retries off (the live harnesses), sends only the base fields and no continuation", async () => {
    const { provider, calls } = run({ retries: false });
    await provider.generateJson({ prompt: "p", signal: new AbortController().signal });
    expect(Object.keys(calls[0].config).sort()).toEqual(["abortSignal", "automaticContinuation", "responseMimeType"]);
    expect(calls[0].config.automaticContinuation).toBe(false);
  });

  it("sends both when given, with the level upper-cased", async () => {
    const { provider, calls } = run({ getMaxOutputTokens: () => 64, getThinkingLevel: () => "minimal" });
    await provider.generateJson({ prompt: "p", signal: new AbortController().signal });
    expect(calls[0].config.maxOutputTokens).toBe(64);
    expect(calls[0].config.thinkingConfig).toEqual({ thinkingLevel: "MINIMAL" });
  });

  it("ignores invalid values", async () => {
    const { provider, calls } = run({ getMaxOutputTokens: () => -3, getThinkingLevel: () => "extreme" });
    await provider.generateJson({ prompt: "p", signal: new AbortController().signal });
    expect(calls[0].config).not.toHaveProperty("maxOutputTokens");
    expect(calls[0].config).not.toHaveProperty("thinkingConfig");
  });

  it("parses env-style values", () => {
    expect(parseMaxOutputTokens("8192")).toBe(8192);
    for (const bad of [undefined, "", "0", "-1", "1.5", "abc"]) expect(parseMaxOutputTokens(bad)).toBeUndefined();
    expect(parseThinkingLevel(" Low ")).toBe("LOW");
    expect(parseThinkingLevel("")).toBeUndefined();
    expect(parseThinkingLevel(undefined)).toBeUndefined();
  });
});

describe("opt-in", () => {
  it("refuses without OMNI_LIVE=1 and inside a test run", () => {
    expect(() => assertLiveOptIn({})).toThrow(LiveRefusal);
    expect(() => assertLiveOptIn({ OMNI_LIVE: "0" })).toThrow(LiveRefusal);
    expect(() => assertLiveOptIn({ OMNI_LIVE: "1", NODE_ENV: "test" })).toThrow(LiveRefusal);
    expect(() => assertLiveOptIn({ OMNI_LIVE: "1", VITEST: "true" })).toThrow(LiveRefusal);
    expect(() => assertLiveOptIn({ OMNI_LIVE: "1" })).not.toThrow();
  });
});

describe("redaction and leak scan", () => {
  it("removes the key value, key patterns, auth headers, model ids and budget numbers", () => {
    const text = [
      `key ${FAKE_KEY}`,
      "other AIzaSyABCDEFGHIJKLMNOPQRSTUVWX",
      "Authorization: Bearer abc.def-123",
      "x-goog-api-key: secretvalue123",
      "model gemini-3.5-flash-lite and gemini-9-pro",
      "budget 1.50 and 1,000,000 but not 11.50 or 0.0015",
    ].join("\n");
    const out = redact(text, { secrets: [FAKE_KEY], models: ["gemini-3.5-flash-lite"], numbers: ["1.50", "1,000,000"] });
    expect(out).not.toContain(FAKE_KEY);
    expect(out).not.toMatch(/AIza/);
    expect(out).not.toMatch(/abc\.def/);
    expect(out).not.toContain("secretvalue123");
    expect(out).not.toMatch(/gemini-/);
    expect(out).toContain("[redacted-number]");
    expect(out).toContain("11.50");
    expect(out).toContain("0.0015");
    expect(scanForLeaks(out, { key: FAKE_KEY })).toEqual([]);
  });

  it("the scan names leak kinds and never returns values", () => {
    const kinds = scanForLeaks(`${FAKE_KEY} gemini-3-flash Bearer abcdefghijkl`, { key: FAKE_KEY });
    expect(kinds).toEqual(expect.arrayContaining(["key", "key-pattern", "model-id", "bearer"]));
    expect(JSON.stringify(kinds)).not.toContain(FAKE_KEY);
  });
});

describe("scanRunDir quarantine", () => {
  it("renames a leaking file out of the run directory instead of deleting it", () => {
    const repo = tmpRepo();
    const live = path.join(repo, ".sandbox", "live");
    const runDir = path.join(live, "run-quarantine-1");
    fs.mkdirSync(path.join(runDir, "ledger"), { recursive: true });
    fs.writeFileSync(path.join(runDir, "clean.md"), "nothing to see");
    fs.writeFileSync(path.join(runDir, "ledger", "bad.json"), "model is gemini-3-flash");
    const scan = scanRunDir(runDir, {});
    expect(scan.leaks).toEqual([{ file: path.join("ledger", "bad.json"), kinds: ["model-id"] }]);
    expect(fs.existsSync(path.join(runDir, "ledger", "bad.json"))).toBe(false);
    expect(fs.readFileSync(path.join(live, "_quarantine", "run-quarantine-1", "ledger", "bad.json"), "utf8")).toContain("gemini-");
    expect(fs.existsSync(path.join(runDir, "clean.md"))).toBe(true);
    expect(scanRunDir(runDir, {}).leaks).toEqual([]);
  });
});

describe("counters and stop logic", () => {
  it("adds provider-reported usage, splits thinking, and prices it at the official rate", () => {
    const c = new LiveCounters(T511_LIMITS);
    expect(c.beforeCall()).toBeNull();
    c.noteCall();
    const stop = c.record({ promptTokens: 100, candidatesTokens: 10, thoughtsTokens: 5, totalTokens: 115 });
    expect(stop).toBeNull();
    expect(c).toMatchObject({ calls: 1, inputTokens: 100, outputTokens: 10, thinkingTokens: 5, totalTokens: 115 });
    expect(c.costUsd).toBeCloseTo((100 * 0.3 + 15 * 2.5) / 1_000_000, 12);
  });

  it("refuses a call that would pass the stage call cap", () => {
    const c = new LiveCounters({ ...T511_LIMITS, stageCalls: 1 });
    c.noteCall();
    expect(c.beforeCall()).toBe("limit-calls");
  });

  it("stops when usage is not reported", () => {
    const c = new LiveCounters(T511_LIMITS);
    expect(c.record(undefined)).toBe("usage-not-reported");
    expect(c.record({ promptTokens: 5 })).toBe("usage-not-reported");
    expect(coarseFromStop("usage-not-reported")).toBe("usage not reported");
  });

  it("stops when the token or cost ceiling is passed", () => {
    const tokens = new LiveCounters({ ...T511_LIMITS, stageTokens: 100 });
    expect(tokens.record({ promptTokens: 90, candidatesTokens: 20, totalTokens: 110 })).toBe("limit-tokens");
    const cost = new LiveCounters({ ...T511_LIMITS, stageCostUsd: 0.000001 });
    expect(cost.record({ promptTokens: 50, candidatesTokens: 50, totalTokens: 100 })).toBe("limit-cost");
    expect(coarseFromStop("limit-cost")).toBe("limit reached");
  });

  it("classifies upstream failures coarsely and stops on everything but pass", () => {
    expect(classifyUpstream({ status: 401 })).toBe("key rejected (401/403)");
    expect(classifyUpstream({ status: 403 })).toBe("key rejected (401/403)");
    expect(classifyUpstream({ status: 404 })).toBe("model not found (404)");
    expect(classifyUpstream({ status: 429 })).toBe("quota (429)");
    expect(classifyUpstream({ name: "AbortError" })).toBe("network/timeout");
    expect(classifyUpstream({ code: "ECONNRESET" })).toBe("network/timeout");
    expect(classifyUpstream({ status: 500 })).toBe("overloaded (5xx)");
    expect(classifyUpstream({ status: 503, name: "ApiError" })).toBe("overloaded (5xx)");
    expect(classifyUpstream({ status: 400, name: "ApiError" })).toBe("request rejected (400)");
    expect(classifyUpstream({ status: 422 })).toBe("unexpected response");
    expect(classifyUpstream({ name: "TypeError", code: "ECONNRESET" })).toBe("network/timeout");
    // Every new outcome still stops the run, and an SDK-shaped error is read for status, name and code only.
    expect(shouldStop("overloaded (5xx)")).toBe(true);
    expect(shouldStop("request rejected (400)")).toBe(true);
    const sdkLike = Object.assign(new Error('{"error":{"code":503,"message":"secret detail"}}'), { name: "ApiError", status: 503 });
    expect(observeUpstream(sdkLike)).toEqual({ status: 503, name: "ApiError" });
    expect(classifyUpstream(undefined)).toBe("unexpected response");
    expect(observeUpstream({ status: 429, name: "ApiError", message: "secret text" })).toEqual({ status: 429, name: "ApiError" });
    expect(shouldStop("pass")).toBe(false);
    for (const o of ["quota (429)", "key rejected (401/403)", "model not found (404)", "unexpected response", "usage not reported", "limit reached", "missing key"] as const) {
      expect(shouldStop(o)).toBe(true);
    }
  });

  it("gates prompt sizes by the planned figure and the character guard", () => {
    expect(sizeOf("a", "x".repeat(4_000), 1_000).withinGate).toBe(true);
    expect(sizeOf("b", "x".repeat(4_000 * 14), 10_000).withinGate).toBe(false);
    expect(sizeOf("c", "x".repeat(40_001)).withinGate).toBe(false);
  });
});

describe("path guard", () => {
  it("accepts paths under .sandbox/live and refuses everything else", () => {
    const repo = tmpRepo();
    const ok = path.join(repo, ".sandbox", "live", "run-1");
    expect(assertLivePath(ok, { repoRoot: repo })).toBe(path.resolve(ok));
    expect(() => assertLivePath(path.join(repo, "server", "data", "x"), { repoRoot: repo })).toThrow(LiveRefusal);
    expect(() => assertLivePath(path.join(repo, "server", "data"), { repoRoot: repo })).toThrow(LiveRefusal);
    expect(() => assertLivePath(path.join(repo, ".sandbox", "data"), { repoRoot: repo })).toThrow(LiveRefusal);
    expect(() => assertLivePath(path.join(repo, ".sandbox", "live", "..", "..", "server", "data"), { repoRoot: repo })).toThrow(LiveRefusal);
  });

  it("requires .sandbox to be git-ignored, a valid run id and a fresh ledger directory", () => {
    const repo = tmpRepo();
    fs.writeFileSync(path.join(repo, ".gitignore"), "node_modules\n");
    expect(() => assertSandboxIgnored(repo)).toThrow(LiveRefusal);
    fs.writeFileSync(path.join(repo, ".gitignore"), ".sandbox/\n");
    expect(() => prepareRunDirs("../escape", { repoRoot: repo })).toThrow(LiveRefusal);
    const dirs = prepareRunDirs("20300101-000000-abcde", { repoRoot: repo });
    expect(dirs.ledgerDir).toBe(path.join(dirs.runDir, "ledger"));
    expect(fs.existsSync(dirs.ledgerDir)).toBe(true);
    fs.writeFileSync(path.join(dirs.ledgerDir, "old.json"), "{}");
    expect(() => prepareRunDirs("20300101-000000-abcde", { repoRoot: repo })).toThrow(/fresh/);
  });

  it("writes artifacts redacted, and the run scan deletes a file that still holds the key", () => {
    const repo = tmpRepo();
    const dirs = prepareRunDirs("20300101-000000-fffff", { repoRoot: repo });
    const ctx = { secrets: [FAKE_KEY], models: ["gemini-3.5-flash-lite"] };
    const file = writeArtifact(dirs.runDir, "report.md", `key ${FAKE_KEY} model gemini-3.5-flash-lite`, ctx, { repoRoot: repo });
    expect(fs.readFileSync(file, "utf8")).not.toContain(FAKE_KEY);
    expect(scanRunDir(dirs.runDir, { key: FAKE_KEY })).toEqual({ files: 1, leaks: [] });
    fs.writeFileSync(path.join(dirs.runDir, "bad.txt"), `oops ${FAKE_KEY}`);
    const scan = scanRunDir(dirs.runDir, { key: FAKE_KEY });
    expect(scan.leaks).toEqual([{ file: "bad.txt", kinds: expect.arrayContaining(["key"]) }]);
    expect(fs.existsSync(path.join(dirs.runDir, "bad.txt"))).toBe(false);
    expect(() => writeArtifact(dirs.runDir, "../x.txt", "x", ctx, { repoRoot: repo })).toThrow(LiveRefusal);
  });
});
