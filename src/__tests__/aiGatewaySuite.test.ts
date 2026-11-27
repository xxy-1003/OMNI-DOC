/**
 * Gateway test suite on a mock provider (T12.6, design §16.5 and §16.11).
 * Mock provider, fake clock and temporary directories only. No live calls, no key,
 * no server/data. Complements aiGatewayCore.test.ts (basic module checks).
 * Requirements NR15.11, NR15.19.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import fc from "fast-check";
import { mkdtempSync, rmSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createAiGateway,
  FRIENDLY_MESSAGES,
  type GatewayOutcome,
  type GatewayOwner,
} from "../../server/src/gateway/aiGateway";
import { dayString, ownerKey } from "../../server/src/gateway/ledger";
import { HOSTED_LIMITS, type GatewayLimits } from "../../server/src/gateway/gatewayLimits";
import { resolveGatewayConfig, type GatewayConfig } from "../../server/src/config";
import { ProviderError, type AIProvider, type ProviderResult } from "../../server/src/services/aiProvider";

const local: GatewayConfig = { mode: "local", aiEnabled: true, dailyBudgetUsd: undefined, publicReleaseApproved: false };
const T0 = Date.UTC(2031, 5, 15, 12, 0, 0);
/** 1 USD per million tokens in and out, so cost = tokens / 1e6 exactly. */
const PRICE: Partial<GatewayLimits> = { inputUsdPerMillion: 1, outputUsdPerMillion: 1 };

const owner = (id = "o1", ip = "1.1.1.1"): GatewayOwner => ({ ownerId: id, ip });
const usage = (i: number, o: number): ProviderResult => ({
  text: "{}",
  usage: { inputTokens: i, outputTokens: o, reported: true },
});
const kind = (o: GatewayOutcome) => (o.ok ? "ok" : o.kind);

function mockProvider(fn?: (prompt: string) => Promise<ProviderResult>) {
  const p = {
    calls: 0,
    generateJson: async () => "{}",
    generateWithUsage: async (input: { prompt: string }) => {
      p.calls += 1;
      return fn ? fn(input.prompt) : usage(100, 50);
    },
  };
  return p satisfies AIProvider;
}

/** Provider whose calls stay pending until the test resolves them. */
function deferredProvider() {
  const pending: Array<{ prompt: string; resolve: (r: ProviderResult) => void }> = [];
  const started: string[] = [];
  const provider: AIProvider = {
    generateJson: async () => "{}",
    generateWithUsage: (input) =>
      new Promise<ProviderResult>((resolve) => {
        started.push(input.prompt);
        pending.push({ prompt: input.prompt, resolve });
      }),
  };
  return { provider, pending, started };
}

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(path.join(os.tmpdir(), "gw-suite-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  vi.useRealTimers();
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

function readLedger(dir: string, ms: number) {
  return JSON.parse(readFileSync(path.join(dir, `ledger-${dayString(ms)}.json`), "utf-8")) as {
    requests: number;
    inputTokens: number;
    outputTokens: number;
    costUsd: number;
    owners: Record<string, { tokens: number; requests: number }>;
  };
}

/** Every string a caller or log could see must be free of digits and model names. */
function expectNoLeak(value: unknown): void {
  const text = JSON.stringify(value);
  expect(text).not.toMatch(/\d/);
  expect(text).not.toMatch(/gemini|flash|model|quota|limit|token|budget|remaining/i);
}

describe("per-owner limits", () => {
  it("burst allowance frees up after the window and failed calls do not hold it", async () => {
    let now = T0;
    const gw = createAiGateway({
      provider: mockProvider(),
      config: local,
      clock: () => now,
      limits: { ownerBurstTokens: 1000, estimatedOutputTokens: 100 },
    });
    expect(kind(await gw.call(owner(), { prompt: "a".repeat(2000) }))).toBe("ok"); // actual 150
    expect(kind(await gw.call(owner(), { prompt: "a".repeat(3600) }))).toBe("unavailable-soon"); // 150 + 1000
    now += 59_000;
    expect(kind(await gw.call(owner(), { prompt: "a".repeat(3600) }))).toBe("unavailable-soon");
    now += 1_001;
    expect(kind(await gw.call(owner(), { prompt: "a".repeat(3600) }))).toBe("ok");

    let fail = true;
    const gw2 = createAiGateway({
      provider: mockProvider(async () => {
        if (fail) throw new ProviderError("other");
        return usage(10, 10);
      }),
      config: local,
      clock: () => now,
      limits: { ownerBurstTokens: 1000, estimatedOutputTokens: 100, breakerThreshold: 99 },
    });
    expect(kind(await gw2.call(owner(), { prompt: "a".repeat(3600) }))).toBe("unavailable-soon"); // upstream failure, est 1000
    fail = false;
    expect(kind(await gw2.call(owner(), { prompt: "a".repeat(3600) }))).toBe("ok"); // reservation was dropped
  });

  it("daily allowance is per owner, survives the burst window and resets on a new UTC day", async () => {
    let now = T0;
    const gw = createAiGateway({
      provider: mockProvider(),
      config: local,
      clock: () => now,
      limits: { ownerDailyTokens: 400, estimatedOutputTokens: 100 },
    });
    expect(kind(await gw.call(owner("a"), { prompt: "a" }))).toBe("ok");
    expect(kind(await gw.call(owner("a"), { prompt: "a" }))).toBe("ok");
    expect(kind(await gw.call(owner("a"), { prompt: "a" }))).toBe("unavailable-later");
    now += 2 * 3_600_000; // same day, burst window long gone
    expect(kind(await gw.call(owner("a"), { prompt: "a" }))).toBe("unavailable-later");
    expect(kind(await gw.call(owner("b"), { prompt: "a" }))).toBe("ok"); // other owners unaffected
    now = Date.UTC(2031, 5, 16, 0, 0, 1);
    expect(kind(await gw.call(owner("a"), { prompt: "a" }))).toBe("ok");
  });

  it("rejects missing or oversized identities without a provider call", async () => {
    const provider = mockProvider();
    const gw = createAiGateway({ provider, config: local });
    expect(kind(await gw.call(owner(""), { prompt: "a" }))).toBe("unavailable-later");
    expect(kind(await gw.call(owner("x".repeat(257)), { prompt: "a" }))).toBe("unavailable-later");
    expect(kind(await gw.call(owner("o"), { prompt: "" }))).toBe("unavailable-later");
    expect(provider.calls).toBe(0);
  });
});

describe("per-IP backstop", () => {
  it("is shared across owners behind one address and frees after its window", async () => {
    let now = T0;
    const gw = createAiGateway({
      provider: mockProvider(),
      config: local,
      clock: () => now,
      limits: { ipBurstTokens: 400, estimatedOutputTokens: 100 },
    });
    expect(kind(await gw.call(owner("a", "7.7.7.7"), { prompt: "x" }))).toBe("ok");
    expect(kind(await gw.call(owner("b", "7.7.7.7"), { prompt: "x" }))).toBe("ok");
    expect(kind(await gw.call(owner("c", "7.7.7.7"), { prompt: "x" }))).toBe("unavailable-soon");
    now += 60_001;
    expect(kind(await gw.call(owner("c", "7.7.7.7"), { prompt: "x" }))).toBe("ok");
  });

  it("treats a missing address as one shared bucket", async () => {
    const gw = createAiGateway({
      provider: mockProvider(),
      config: local,
      limits: { ipBurstTokens: 400, estimatedOutputTokens: 100 },
    });
    expect(kind(await gw.call({ ownerId: "a", ip: "" }, { prompt: "x" }))).toBe("ok");
    expect(kind(await gw.call({ ownerId: "b", ip: "" }, { prompt: "x" }))).toBe("ok");
    expect(kind(await gw.call({ ownerId: "c", ip: "" }, { prompt: "x" }))).toBe("unavailable-soon");
  });

  // The new-session limit is not part of the gateway module. It belongs to session creation (T13.2, T13.11).
});

describe("one in-flight request per owner", () => {
  it("releases the owner after success and after failure", async () => {
    const fail = { on: true };
    const gw = createAiGateway({
      provider: mockProvider(async () => {
        if (fail.on) throw new ProviderError("timeout");
        return usage(1, 1);
      }),
      config: local,
    });
    expect(kind(await gw.call(owner(), { prompt: "a" }))).toBe("unavailable-soon");
    fail.on = false;
    expect(kind(await gw.call(owner(), { prompt: "a" }))).toBe("ok");
  });

  it("answers busy to an overlapping call without calling the provider", async () => {
    const d = deferredProvider();
    const gw = createAiGateway({ provider: d.provider, config: local });
    const first = gw.call(owner(), { prompt: "a" });
    await Promise.resolve();
    expect(kind(await gw.call(owner(), { prompt: "b" }))).toBe("busy");
    expect(kind(await gw.call(owner(), { prompt: "c" }))).toBe("busy");
    await vi.waitFor(() => expect(d.pending.length).toBe(1));
    d.pending[0].resolve(usage(1, 1));
    expect(kind(await first)).toBe("ok");
    expect(d.started).toEqual(["a"]);
  });
});

describe("global rate, concurrency and queue", () => {
  it("serves queued callers in order and never runs more than the concurrency cap", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    const d = deferredProvider();
    const gw = createAiGateway({
      provider: d.provider,
      config: local,
      clock: () => Date.now(),
      limits: { maxConcurrent: 1, maxQueue: 5, queueTimeoutMs: 30_000 },
    });
    const a = gw.call(owner("a"), { prompt: "pa" });
    const b = gw.call(owner("b"), { prompt: "pb" });
    const c = gw.call(owner("c"), { prompt: "pc" });
    await vi.advanceTimersByTimeAsync(0);
    expect(d.started).toEqual(["pa"]);
    d.pending[0].resolve(usage(1, 1));
    await vi.advanceTimersByTimeAsync(0);
    expect(d.started).toEqual(["pa", "pb"]);
    d.pending[1].resolve(usage(1, 1));
    await vi.advanceTimersByTimeAsync(0);
    expect(d.started).toEqual(["pa", "pb", "pc"]);
    d.pending[2].resolve(usage(1, 1));
    expect([kind(await a), kind(await b), kind(await c)]).toEqual(["ok", "ok", "ok"]);
  });

  it("times out a queued caller and frees its place without calling the provider", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    const d = deferredProvider();
    const gw = createAiGateway({
      provider: d.provider,
      config: local,
      clock: () => Date.now(),
      limits: { maxConcurrent: 1, maxQueue: 1, queueTimeoutMs: 5_000 },
    });
    const a = gw.call(owner("a"), { prompt: "pa" });
    const b = gw.call(owner("b"), { prompt: "pb" });
    await vi.advanceTimersByTimeAsync(0);
    expect(kind(await gw.call(owner("c"), { prompt: "pc" }))).toBe("busy"); // queue is full
    await vi.advanceTimersByTimeAsync(5_001);
    expect(kind(await b)).toBe("unavailable-soon");
    // The queue place and the owner are free again.
    const b2 = gw.call(owner("b"), { prompt: "pb2" });
    await vi.advanceTimersByTimeAsync(0);
    d.pending[0].resolve(usage(1, 1));
    expect(kind(await a)).toBe("ok");
    await vi.advanceTimersByTimeAsync(0);
    d.pending[1].resolve(usage(1, 1));
    expect(kind(await b2)).toBe("ok");
    expect(d.started).toEqual(["pa", "pb2"]); // the timed-out request never reached the provider
  });

  it("holds callers behind the per-minute request cap until the minute rolls over", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    const provider = mockProvider();
    const gw = createAiGateway({
      provider,
      config: local,
      clock: () => Date.now(),
      limits: { globalRequestsPerMinute: 2, queueTimeoutMs: 120_000 },
    });
    expect(kind(await gw.call(owner("a"), { prompt: "x" }))).toBe("ok");
    expect(kind(await gw.call(owner("b"), { prompt: "x" }))).toBe("ok");
    const third = gw.call(owner("c"), { prompt: "x" });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(provider.calls).toBe(2);
    await vi.advanceTimersByTimeAsync(30_100);
    expect(kind(await third)).toBe("ok");
    expect(provider.calls).toBe(3);
  });
});

describe("daily budget, pressure steps and reuse", () => {
  const cfg = (budget: number): GatewayConfig => ({ ...local, dailyBudgetUsd: budget });
  const limits = { ...PRICE, estimatedOutputTokens: 10 };

  it("moves normal, conserving, paused at the configured fractions and recovers next day", async () => {
    let now = T0;
    const gw = createAiGateway({
      provider: mockProvider(async () => usage(500_000, 0)), // 0.5 USD
      config: cfg(1),
      clock: () => now,
      limits: { ...limits, conservingAt: 0.5 },
    });
    expect(gw.pressure()).toBe("normal");
    expect(gw.available()).toEqual({ available: true });
    expect(kind(await gw.call(owner("a"), { prompt: "p1" }))).toBe("ok");
    expect(gw.pressure()).toBe("conserving");
    expect(gw.available()).toEqual({ available: true });
    expect(kind(await gw.call(owner("b"), { prompt: "p2" }))).toBe("ok");
    expect(gw.pressure()).toBe("paused");
    expect(gw.available()).toEqual({ available: false, try: "later" });
    expect(kind(await gw.call(owner("c"), { prompt: "p3" }))).toBe("unavailable-later");
    now = Date.UTC(2031, 5, 16, 0, 0, 5);
    expect(gw.pressure()).toBe("normal");
    expect(kind(await gw.call(owner("c"), { prompt: "p3" }))).toBe("ok");
  });

  it("counts in-flight reservations so concurrent callers cannot overshoot the budget", async () => {
    const d = deferredProvider();
    const gw = createAiGateway({
      provider: d.provider,
      config: cfg(0.0002),
      limits: { ...PRICE, estimatedOutputTokens: 100, charsPerToken: 1 }, // each call estimates 0.000125 USD
    });
    const first = gw.call(owner("a"), { prompt: "x".repeat(25) });
    await Promise.resolve();
    expect(kind(await gw.call(owner("b"), { prompt: "x".repeat(25) }))).toBe("unavailable-later");
    await vi.waitFor(() => expect(d.pending.length).toBe(1));
    d.pending[0].resolve(usage(5, 5));
    expect(kind(await first)).toBe("ok");
    const second = gw.call(owner("b"), { prompt: "x".repeat(25) }); // reservation released, real spend is tiny
    await vi.waitFor(() => expect(d.pending.length).toBe(2));
    d.pending[1].resolve(usage(5, 5));
    expect(kind(await second)).toBe("ok");
  });

  it("uses the pre-call estimate when the provider reports no usage", async () => {
    const dir = tmp();
    const provider: AIProvider = { generateJson: async () => "{}" }; // no generateWithUsage
    const gw = createAiGateway({
      provider,
      config: local,
      clock: () => T0,
      ledgerDir: dir,
      limits: { estimatedOutputTokens: 50 },
    });
    expect(kind(await gw.call(owner(), { prompt: "a".repeat(400) }))).toBe("ok");
    await gw.flush();
    const day = readLedger(dir, T0);
    expect(day.inputTokens).toBe(100);
    expect(day.outputTokens).toBe(50);
  });

  it("halves the prompt cap while conserving", async () => {
    const gw = createAiGateway({
      provider: mockProvider(async () => usage(100_000, 0)),
      config: cfg(1),
      limits: { ...limits, promptCapChars: 1000, conservingAt: 0.05 },
    });
    expect(kind(await gw.call(owner("a"), { prompt: "a".repeat(900) }))).toBe("ok");
    expect(gw.pressure()).toBe("conserving");
    expect(kind(await gw.call(owner("b"), { prompt: "a".repeat(900) }))).toBe("too-large");
    expect(kind(await gw.call(owner("b"), { prompt: "a".repeat(500) }))).toBe("ok");
  });

  it("reuses an identical answer only when conserving, only for the same owner, and only until it expires", async () => {
    let now = T0;
    const provider = mockProvider(async () => usage(100_000, 0));
    const gw = createAiGateway({
      provider,
      config: cfg(1),
      clock: () => now,
      limits: { ...limits, conservingAt: 0.05, cacheTtlMs: 60_000 },
    });
    // Normal pressure: identical prompts are both billed.
    const normal = createAiGateway({ provider: mockProvider(), config: local });
    await normal.call(owner(), { prompt: "same" });
    await normal.call(owner(), { prompt: "same" });
    expect(await Promise.resolve(normal.pressure())).toBe("normal");

    expect(kind(await gw.call(owner("a"), { prompt: "same" }))).toBe("ok");
    expect(gw.pressure()).toBe("conserving");
    const calls = provider.calls;
    const reused = await gw.call(owner("a"), { prompt: "same" });
    expect(reused.ok && reused.result.usage).toEqual({ inputTokens: 0, outputTokens: 0, reported: false, inputReported: false, outputReported: false });
    expect(provider.calls).toBe(calls);
    await gw.call(owner("b"), { prompt: "same" }); // different owner: not reused
    expect(provider.calls).toBe(calls + 1);
    now += 60_001;
    await gw.call(owner("a"), { prompt: "same" }); // expired
    expect(provider.calls).toBe(calls + 2);
  });

  it("does not charge the ledger for a reused answer", async () => {
    const dir = tmp();
    const gw = createAiGateway({
      provider: mockProvider(async () => usage(100_000, 0)),
      config: cfg(1),
      clock: () => T0,
      ledgerDir: dir,
      limits: { ...limits, conservingAt: 0.05 },
    });
    await gw.call(owner("a"), { prompt: "same" });
    await gw.call(owner("a"), { prompt: "same" });
    await gw.flush();
    expect(readLedger(dir, T0).requests).toBe(1);
  });
});

describe("retries are billed calls", () => {
  it("a retry reaches the provider, is recorded, and counts against the owner's daily allowance", async () => {
    const dir = tmp();
    const provider = mockProvider(async () => usage(100, 100));
    const gw = createAiGateway({
      provider,
      config: local,
      clock: () => T0,
      ledgerDir: dir,
      limits: { ...PRICE, estimatedOutputTokens: 100, ownerDailyTokens: 500 },
    });
    expect(kind(await gw.call(owner(), { prompt: "a".repeat(400) }))).toBe("ok"); // 200 used
    expect(kind(await gw.callRetry(owner(), { prompt: "a".repeat(400) }))).toBe("ok"); // 400 used
    expect(provider.calls).toBe(2);
    expect(kind(await gw.callRetry(owner(), { prompt: "a".repeat(400) }))).toBe("unavailable-later"); // 400 + 200 > 500
    await gw.flush();
    const day = readLedger(dir, T0);
    expect(day.requests).toBe(2);
    expect(day.owners[ownerKey("o1")]).toEqual({ tokens: 400, requests: 2 });
  });

  it("never answers a retry from the reuse cache and never stores a retry answer for reuse", async () => {
    const provider = mockProvider(async () => usage(100_000, 0));
    const gw = createAiGateway({
      provider,
      config: { ...local, dailyBudgetUsd: 1 },
      limits: { ...PRICE, estimatedOutputTokens: 10, conservingAt: 0.05 },
    });
    await gw.call(owner(), { prompt: "p" });
    expect(gw.pressure()).toBe("conserving");
    const before = provider.calls;
    await gw.callRetry(owner(), { prompt: "p" });
    expect(provider.calls).toBe(before + 1);
    // A retry for a prompt never seen as a primary is not reusable afterwards.
    await gw.callRetry(owner("z"), { prompt: "only-retry" });
    const mid = provider.calls;
    await gw.call(owner("z"), { prompt: "only-retry" });
    expect(provider.calls).toBe(mid + 1);
  });

  it("asProvider with purpose retry bills through the same path", async () => {
    const provider = mockProvider();
    const gw = createAiGateway({ provider, config: { ...local, dailyBudgetUsd: 1 }, limits: { ...PRICE, conservingAt: 0.00001 } });
    await gw.asProvider(owner()).generateJson({ prompt: "q", signal: new AbortController().signal });
    expect(gw.pressure()).toBe("conserving");
    await gw.asProvider(owner(), "retry").generateJson({ prompt: "q", signal: new AbortController().signal });
    expect(provider.calls).toBe(2);
  });
});

describe("circuit breaker", () => {
  const upstream = (error: () => Error) => mockProvider(async () => { throw error(); });

  it("opens after the threshold, stays open until the back-off ends, then half-opens and closes on success", async () => {
    let now = T0;
    let failing = true;
    const provider = mockProvider(async () => {
      if (failing) throw new ProviderError("quota");
      return usage(1, 1);
    });
    const gw = createAiGateway({ provider, config: local, clock: () => now, limits: { breakerThreshold: 2 } });
    expect(kind(await gw.call(owner("a"), { prompt: "x" }))).toBe("unavailable-soon");
    expect(gw.available()).toEqual({ available: true }); // below the threshold
    await gw.call(owner("b"), { prompt: "x" });
    expect(gw.available()).toEqual({ available: false, try: "soon" });
    now += 29_999;
    expect(kind(await gw.call(owner("c"), { prompt: "x" }))).toBe("unavailable-soon");
    expect(provider.calls).toBe(2);
    now += 1; // back-off over: half-open, the next call is a probe
    failing = false;
    expect(kind(await gw.call(owner("c"), { prompt: "x" }))).toBe("ok");
    expect(provider.calls).toBe(3);
    expect(gw.available()).toEqual({ available: true });
    // Closed: the failure count starts again, one failure does not reopen it.
    failing = true;
    await gw.call(owner("d"), { prompt: "x" });
    expect(gw.available()).toEqual({ available: true });
  });

  it("re-opens with a longer back-off when the half-open probe fails", async () => {
    let now = T0;
    const provider = upstream(() => new ProviderError("other"));
    const gw = createAiGateway({ provider, config: local, clock: () => now, limits: { breakerThreshold: 2 } });
    await gw.call(owner("a"), { prompt: "x" });
    await gw.call(owner("a"), { prompt: "x" }); // opens for 30 s
    now += 30_000;
    await gw.call(owner("a"), { prompt: "x" }); // probe fails: 60 s
    expect(provider.calls).toBe(3);
    now += 59_999;
    expect(gw.available()).toEqual({ available: false, try: "soon" });
    await gw.call(owner("a"), { prompt: "x" });
    expect(provider.calls).toBe(3);
    now += 1;
    expect(gw.available()).toEqual({ available: true });
  });

  it("honours Retry-After even below the failure threshold, and caps it", async () => {
    let now = T0;
    const hinted = createAiGateway({
      provider: upstream(() => new ProviderError("quota", "x", 10_000)),
      config: local,
      clock: () => now,
    });
    expect(kind(await hinted.call(owner(), { prompt: "x" }))).toBe("unavailable-soon");
    expect(hinted.available()).toEqual({ available: false, try: "soon" });
    now += 10_000;
    expect(hinted.available()).toEqual({ available: true });

    const long = createAiGateway({
      provider: upstream(() => new ProviderError("quota", "x", 6 * 3_600_000)),
      config: local,
      clock: () => now,
    });
    expect(kind(await long.call(owner(), { prompt: "x" }))).toBe("unavailable-later");
    expect(long.available()).toEqual({ available: false, try: "later" });
    now += 15 * 60_000 - 1; // 1 ms left: shown as "soon"
    expect(long.available()).toEqual({ available: false, try: "soon" });
    now += 1; // capped at 15 minutes, not 6 hours
    expect(long.available()).toEqual({ available: true });
  });

  it("does not count configuration errors or timeouts toward the breaker", async () => {
    const cfgErr = createAiGateway({
      provider: upstream(() => new ProviderError("not-configured")),
      config: local,
      limits: { breakerThreshold: 1 },
    });
    expect(kind(await cfgErr.call(owner(), { prompt: "x" }))).toBe("unavailable-later");
    expect(cfgErr.available()).toEqual({ available: true });
    const tm = createAiGateway({
      provider: upstream(() => new ProviderError("timeout")),
      config: local,
      limits: { breakerThreshold: 1 },
    });
    expect(kind(await tm.call(owner(), { prompt: "x" }))).toBe("unavailable-soon");
    expect(tm.available()).toEqual({ available: true });
  });

  it("does not bill upstream failures", async () => {
    const dir = tmp();
    const gw = createAiGateway({
      provider: upstream(() => new ProviderError("quota")),
      config: local,
      clock: () => T0,
      ledgerDir: dir,
    });
    await gw.call(owner(), { prompt: "x" });
    await gw.flush();
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe("kill switch", () => {
  it("stops calls without touching the provider, reports unavailable, and can be lifted", async () => {
    const provider = mockProvider();
    const gw = createAiGateway({ provider, config: local });
    gw.setKillSwitch(true);
    expect(gw.pressure()).toBe("paused");
    expect(gw.available()).toEqual({ available: false, try: "later" });
    expect(kind(await gw.call(owner(), { prompt: "x" }))).toBe("unavailable-later");
    expect(provider.calls).toBe(0);
    gw.setKillSwitch(false);
    expect(gw.available()).toEqual({ available: true });
    expect(kind(await gw.call(owner(), { prompt: "x" }))).toBe("ok");
  });

  it("starts switched off when AI_ENABLED is false", async () => {
    const provider = mockProvider();
    const gw = createAiGateway({ provider, config: { ...local, aiEnabled: false } });
    expect(kind(await gw.call(owner(), { prompt: "x" }))).toBe("unavailable-later");
    expect(provider.calls).toBe(0);
  });

  it("stops a request that was waiting in the queue when the switch is thrown", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    const d = deferredProvider();
    const gw = createAiGateway({
      provider: d.provider,
      config: local,
      clock: () => Date.now(),
      limits: { maxConcurrent: 1 },
    });
    const a = gw.call(owner("a"), { prompt: "pa" });
    const b = gw.call(owner("b"), { prompt: "pb" });
    await vi.advanceTimersByTimeAsync(0);
    gw.setKillSwitch(true);
    d.pending[0].resolve(usage(1, 1));
    expect(kind(await a)).toBe("ok"); // already running
    expect(kind(await b)).toBe("unavailable-soon");
    expect(d.started).toEqual(["pa"]);
  });
});

describe("restart persistence and a corrupt ledger", () => {
  const cfg: GatewayConfig = { ...local, dailyBudgetUsd: 1 };
  const limits = { ...PRICE, estimatedOutputTokens: 10 };

  it("a fresh gateway on the same directory sees earlier spend and per-owner use", async () => {
    const dir = tmp();
    const first = createAiGateway({
      provider: mockProvider(async () => usage(850_000, 0)),
      config: cfg,
      clock: () => T0,
      ledgerDir: dir,
      limits: { ...limits, ownerDailyTokens: 850_005 },
    });
    expect(kind(await first.call(owner("a"), { prompt: "p" }))).toBe("ok");
    await first.flush();

    const provider = mockProvider(async () => usage(150_000, 0));
    const second = createAiGateway({ provider, config: cfg, clock: () => T0, ledgerDir: dir, limits: { ...limits, ownerDailyTokens: 850_005 } });
    expect(second.pressure()).toBe("conserving");
    expect(kind(await second.call(owner("a"), { prompt: "p".repeat(100) }))).toBe("unavailable-later"); // owner total survived
    expect(provider.calls).toBe(0);
    expect(kind(await second.call(owner("b"), { prompt: "p2" }))).toBe("ok");
    expect(second.pressure()).toBe("paused");

    await second.flush();
    const third = createAiGateway({ provider, config: cfg, clock: () => T0, ledgerDir: dir, limits });
    expect(third.pressure()).toBe("paused"); // a restart cannot reset the budget
    expect(kind(await third.call(owner("c"), { prompt: "p3" }))).toBe("unavailable-later");
  });

  it("stores only a hash of the owner id", async () => {
    const dir = tmp();
    const gw = createAiGateway({ provider: mockProvider(), config: local, clock: () => T0, ledgerDir: dir });
    await gw.call(owner("secret-owner-id-123"), { prompt: "p" });
    await gw.flush();
    const file = readFileSync(path.join(dir, `ledger-${dayString(T0)}.json`), "utf-8");
    expect(file).not.toContain("secret-owner-id-123");
  });

  it("a new UTC day starts from a clean ledger file", async () => {
    const dir = tmp();
    let now = T0;
    const gw = createAiGateway({
      provider: mockProvider(async () => usage(1_000_000, 0)),
      config: cfg,
      clock: () => now,
      ledgerDir: dir,
      limits,
    });
    await gw.call(owner(), { prompt: "p" });
    expect(gw.pressure()).toBe("paused");
    now = Date.UTC(2031, 5, 16, 0, 0, 1);
    const next = createAiGateway({ provider: mockProvider(), config: cfg, clock: () => now, ledgerDir: dir, limits });
    expect(next.pressure()).toBe("normal");
  });

  const corruptCases: Array<[string, string]> = [
    ["invalid JSON", "{not json"],
    ["an empty file", ""],
    ["a wrong day", JSON.stringify({ day: "1999-01-01", requests: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, owners: {} })],
    ["a negative cost", JSON.stringify({ day: dayString(T0), requests: 0, inputTokens: 0, outputTokens: 0, costUsd: -5, owners: {} })],
    ["a missing owners map", JSON.stringify({ day: dayString(T0), requests: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 })],
    ["a bad owner entry", JSON.stringify({ day: dayString(T0), requests: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, owners: { x: { tokens: "a", requests: 1 } } })],
    ["a null document", "null"],
  ];
  it.each(corruptCases)("fails closed on %s and makes no provider call", async (_name, content) => {
    const dir = tmp();
    writeFileSync(path.join(dir, `ledger-${dayString(T0)}.json`), content);
    const provider = mockProvider();
    const gw = createAiGateway({ provider, config: local, clock: () => T0, ledgerDir: dir });
    expect(gw.pressure()).toBe("paused");
    expect(gw.available()).toEqual({ available: false, try: "later" });
    expect(kind(await gw.call(owner(), { prompt: "p" }))).toBe("unavailable-later");
    expect(provider.calls).toBe(0);
    // The bad file is left as it was, not overwritten with zeros.
    expect(readFileSync(path.join(dir, `ledger-${dayString(T0)}.json`), "utf-8")).toBe(content);
  });

  it("fails closed when the ledger path cannot be read as a file", async () => {
    const dir = tmp();
    mkdirSync(path.join(dir, `ledger-${dayString(T0)}.json`));
    const provider = mockProvider();
    const gw = createAiGateway({ provider, config: local, clock: () => T0, ledgerDir: dir });
    expect(kind(await gw.call(owner(), { prompt: "p" }))).toBe("unavailable-later");
    expect(provider.calls).toBe(0);
  });
});

describe("start-up refusals", () => {
  const hosted = { OMNI_MODE: "hosted" };
  it("hosted mode refuses without an explicit budget, and starts closed without the release flag", () => {
    expect(() => resolveGatewayConfig({ ...hosted })).toThrow(/budget/i);
    expect(() => resolveGatewayConfig({ ...hosted, OMNI_PUBLIC_RELEASE: "1" })).toThrow(/budget/i);
    for (const flag of [undefined, "0", "yes", "true"]) {
      const closed = resolveGatewayConfig({
        ...hosted,
        AI_DAILY_BUDGET_USD: "5",
        AI_ENABLED: "1",
        ...(flag === undefined ? {} : { OMNI_PUBLIC_RELEASE: flag }),
      });
      expect(closed).toEqual({ mode: "hosted", aiEnabled: false, dailyBudgetUsd: 5, publicReleaseApproved: false });
    }
    // The old flag is gone: it opens nothing.
    expect(
      resolveGatewayConfig({ ...hosted, AI_DAILY_BUDGET_USD: "5", AI_ENABLED: "1", PUBLIC_RELEASE_APPROVED: "1" }),
    ).toMatchObject({ aiEnabled: false, publicReleaseApproved: false });
  });

  it.each(["0", "-1", "abc", "NaN", "Infinity"])("rejects the budget value %s", (value) => {
    expect(() => resolveGatewayConfig({ ...hosted, AI_DAILY_BUDGET_USD: value, OMNI_PUBLIC_RELEASE: "1" })).toThrow();
    expect(() => resolveGatewayConfig({ AI_DAILY_BUDGET_USD: value })).toThrow();
  });

  it("rejects an unknown mode", () => {
    expect(() => resolveGatewayConfig({ OMNI_MODE: "public" })).toThrow();
  });

  it("hosted mode with both settings starts with AI off until it is enabled explicitly", () => {
    const base = { ...hosted, AI_DAILY_BUDGET_USD: "2.5", OMNI_PUBLIC_RELEASE: "1" };
    expect(resolveGatewayConfig(base)).toEqual({ mode: "hosted", aiEnabled: false, dailyBudgetUsd: 2.5, publicReleaseApproved: true });
    expect(resolveGatewayConfig({ ...base, AI_ENABLED: "1" }).aiEnabled).toBe(true);
  });

  it("local mode has no ceiling and stays on by default, and an optional budget is honoured", () => {
    expect(resolveGatewayConfig({})).toMatchObject({ mode: "local", aiEnabled: true, dailyBudgetUsd: undefined });
    expect(resolveGatewayConfig({ AI_DAILY_BUDGET_USD: "3" }).dailyBudgetUsd).toBe(3);
    expect(resolveGatewayConfig({ AI_ENABLED: "0" }).aiEnabled).toBe(false);
  });

  it("a hosted gateway uses the tighter hosted prompt cap", async () => {
    const provider = mockProvider();
    const config = resolveGatewayConfig({ ...hosted, AI_DAILY_BUDGET_USD: "5", OMNI_PUBLIC_RELEASE: "1", AI_ENABLED: "1" });
    const gw = createAiGateway({ provider, config });
    expect(kind(await gw.call(owner(), { prompt: "a".repeat(HOSTED_LIMITS.promptCapChars + 1) }))).toBe("too-large");
    expect(provider.calls).toBe(0);
    expect(kind(await gw.call(owner(), { prompt: "a".repeat(100) }))).toBe("ok");
  });
});

describe("no leakage of counts, limits or model names", () => {
  it("failure objects, errors, status and log events carry nothing but fixed text", async () => {
    let now = T0;
    const events: string[] = [];
    const leaky = "gemini-3.5-flash-lite quota 1500 requests per day, retry in 42s";
    let mode: "quota" | "ok" = "quota";
    const gw = createAiGateway({
      provider: mockProvider(async () => {
        if (mode === "quota") throw new ProviderError("quota", leaky, 20_000);
        return usage(1000, 1000);
      }),
      config: { ...local, dailyBudgetUsd: 1 },
      clock: () => now,
      log: (e) => events.push(e),
      limits: { ...PRICE, promptCapChars: 500, ownerDailyTokens: 2100, estimatedOutputTokens: 10, breakerThreshold: 1 },
    });
    const outcomes: GatewayOutcome[] = [];
    outcomes.push(await gw.call(owner(), { prompt: "x" })); // upstream quota with a leaky message
    outcomes.push(await gw.call(owner(), { prompt: "x" })); // breaker open
    now += 25_000;
    outcomes.push(await gw.call(owner(), { prompt: "x".repeat(600) })); // too large
    mode = "ok";
    await gw.call(owner(), { prompt: "x" });
    outcomes.push(await gw.call(owner(), { prompt: "x".repeat(450) })); // owner daily
    gw.setKillSwitch(true);
    outcomes.push(await gw.call(owner(), { prompt: "x" })); // paused
    const status = gw.available();

    for (const o of outcomes) {
      expect(o.ok).toBe(false);
      if (!o.ok) expect(o.message).toBe(FRIENDLY_MESSAGES[o.kind]);
      expect(Object.keys(o).sort()).toEqual(["kind", "message", "ok"]);
      expectNoLeak(o);
    }
    expectNoLeak(status);
    expect(Object.keys(status).every((k) => k === "available" || k === "try")).toBe(true);
    expect(events.length).toBeGreaterThan(0);
    for (const e of events) expect(e).toMatch(/^gateway:[a-z]+(-[a-z]+)*$/);
    expect(JSON.stringify(events)).not.toMatch(/\d|gemini|flash/i);
    for (const m of Object.values(FRIENDLY_MESSAGES)) expectNoLeak(m);

    const thrown = await gw.asProvider(owner()).generateJson({ prompt: "x", signal: new AbortController().signal }).catch((e) => e);
    expect(thrown).toMatchObject({ name: "GatewayError" });
    expectNoLeak({ message: thrown.message, kind: thrown.kind });
  });
});

describe("simulated multi-user load (50 owners, fake clock)", () => {
  /** Deterministic pseudo-random sequence. */
  const rng = (seed: number) => () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };

  async function simulate(budgetUsd: number, rounds: number) {
    const dir = tmp();
    let now = T0;
    const rand = rng(12345);
    const estOut = 1000;
    let providerSpend = 0;
    const provider = mockProvider(async (prompt) => {
      const out = Math.floor(rand() * estOut);
      const i = Math.ceil(prompt.length / 4);
      providerSpend += (i + out) / 1_000_000;
      return usage(i, out);
    });
    const gw = createAiGateway({
      provider,
      config: { ...local, dailyBudgetUsd: budgetUsd },
      clock: () => now,
      ledgerDir: dir,
      limits: { ...PRICE, estimatedOutputTokens: estOut },
    });
    const maxEst = (40_000 / 4 + estOut) / 1_000_000;
    const served = new Map<string, number>();
    const owners = Array.from({ length: 50 }, (_, i) => `owner-${i}`);
    for (let r = 0; r < rounds; r++) {
      const batch = owners.map((id, i) => {
        const size = rand() < 0.7 ? 400 + Math.floor(rand() * 4000) : 4000 + Math.floor(rand() * 36_000); // mixed sizes
        return gw.call(owner(id, `10.0.0.${i % 10}`), { prompt: "p".repeat(size) }).then((o) => ({ id, o }));
      });
      for (const { id, o } of await Promise.all(batch)) if (o.ok) served.set(id, (served.get(id) ?? 0) + 1);
      now += 61_000;
    }
    await gw.flush();
    return { gw, dir, served, owners, providerSpend, maxEst, provider, now: T0 };
  }

  it("never exceeds the daily budget by more than one in-flight estimate and serves every owner", async () => {
    const budget = 0.8;
    const s = await simulate(budget, 8);
    const ledger = readLedger(s.dir, s.now);
    expect(ledger.costUsd).toBeLessThanOrEqual(budget + s.maxEst);
    expect(ledger.costUsd).toBeCloseTo(s.providerSpend, 9);
    expect(s.providerSpend).toBeLessThanOrEqual(budget + s.maxEst);
    // The demand was larger than the budget: spend ended near it and the gateway was under pressure.
    expect(s.gw.pressure()).not.toBe("normal");
    expect(ledger.costUsd).toBeGreaterThanOrEqual(budget * 0.8);
    for (const id of s.owners) expect(s.served.get(id) ?? 0).toBeGreaterThanOrEqual(1); // nobody starved
    const perOwner = Object.values(ledger.owners).map((o) => o.requests);
    expect(Math.max(...perOwner) - Math.min(...perOwner)).toBeLessThanOrEqual(8);
    expect(ledger.requests).toBe(s.provider.calls);
  });

  it("serves everyone in full when the budget is ample", async () => {
    const s = await simulate(50, 3);
    for (const id of s.owners) expect(s.served.get(id)).toBe(3);
    expect(s.gw.pressure()).toBe("normal");
  });
});

describe("Feature: multi-view-ai-sync-formatting, Property gateway-budget", () => {
  // Feature: multi-view-ai-sync-formatting, Property gateway-budget
  // Validates: Requirements NR15.11, NR15.19
  it("recorded spend never exceeds the budget plus one in-flight estimate, and status never reveals numbers", async () => {
    const step = fc.record({
      owner: fc.integer({ min: 0, max: 5 }),
      len: fc.integer({ min: 1, max: 40_000 }),
      out: fc.integer({ min: 0, max: 1000 }),
      retry: fc.boolean(),
      upstreamFails: fc.boolean(),
      advanceMs: fc.integer({ min: 0, max: 120_000 }),
    });
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 60 }), // budget in cents
        fc.array(step, { maxLength: 40 }),
        async (cents, steps) => {
          const budget = cents / 100;
          const estOut = 500;
          const maxEst = (10_000 + estOut) / 1_000_000;
          let now = T0;
          let spend = 0;
          let failNext = false;
          const gw = createAiGateway({
            provider: mockProvider(async (prompt) => {
              if (failNext) throw new ProviderError("other");
              const result = usage(Math.ceil(prompt.length / 4), nextOut);
              spend += (result.usage.inputTokens + result.usage.outputTokens) / 1_000_000;
              return result;
            }),
            config: { ...local, dailyBudgetUsd: budget },
            clock: () => now,
            limits: { ...PRICE, estimatedOutputTokens: estOut, breakerThreshold: 3 },
          });
          let nextOut = 0;
          for (const s of steps) {
            now += s.advanceMs;
            nextOut = s.out;
            failNext = s.upstreamFails;
            const req = { prompt: "w".repeat(s.len) };
            const o = s.retry ? await gw.callRetry(owner(`o${s.owner}`), req) : await gw.call(owner(`o${s.owner}`), req);
            if (!o.ok) expectNoLeak(o);
            const status = gw.available();
            expect(Object.keys(status).every((k) => k === "available" || k === "try")).toBe(true);
            expectNoLeak(status);
            expect(["normal", "conserving", "paused"]).toContain(gw.pressure());
            expect(spend).toBeLessThanOrEqual(budget + maxEst + 1e-9);
          }
          return true;
        },
      ),
      { numRuns: 100 },
    );
  });
});
