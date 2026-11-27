/**
 * Focused tests for the gateway module's own logic (T12.2). Mock provider only:
 * no live calls, no key. Ledger files go to temporary directories.
 * Requirements NR15.2, NR15.11, NR15.12.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAiGateway, type GatewayOutcome } from "../../server/src/gateway/aiGateway";
import { resolveGatewayConfig, type GatewayConfig } from "../../server/src/config";
import { ProviderError, type AIProvider, type ProviderResult } from "../../server/src/services/aiProvider";

const local: GatewayConfig = { mode: "local", aiEnabled: true, dailyBudgetUsd: undefined, publicReleaseApproved: false };
const owner = (id = "o1", ip = "1.1.1.1") => ({ ownerId: id, ip });
const ok = (inTok = 100, outTok = 50): ProviderResult => ({
  text: "{}",
  usage: { inputTokens: inTok, outputTokens: outTok, reported: true },
});
const mock = (fn?: () => Promise<ProviderResult>): AIProvider & { calls: number } => {
  const p = {
    calls: 0,
    generateJson: async () => "{}",
    generateWithUsage: async () => {
      p.calls += 1;
      return fn ? fn() : ok();
    },
  };
  return p;
};
const kind = (o: GatewayOutcome) => (o.ok ? "ok" : o.kind);

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(path.join(os.tmpdir(), "gw-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  vi.useRealTimers();
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

describe("gateway config (hosted start-up refusals)", () => {
  it("local defaults leave behaviour unchanged", () => {
    expect(resolveGatewayConfig({})).toEqual({ mode: "local", aiEnabled: true, dailyBudgetUsd: undefined, publicReleaseApproved: false });
  });
  it("hosted refuses without a budget, and without the release flag starts closed", () => {
    expect(() => resolveGatewayConfig({ OMNI_MODE: "hosted", OMNI_PUBLIC_RELEASE: "1" })).toThrow();
    const closed = resolveGatewayConfig({ OMNI_MODE: "hosted", AI_DAILY_BUDGET_USD: "5", AI_ENABLED: "1" });
    expect(closed).toMatchObject({ aiEnabled: false, publicReleaseApproved: false });
    const cfg = resolveGatewayConfig({ OMNI_MODE: "hosted", AI_DAILY_BUDGET_USD: "5", OMNI_PUBLIC_RELEASE: "1" });
    expect(cfg).toMatchObject({ aiEnabled: false, publicReleaseApproved: true });
  });
});

describe("AiGateway", () => {
  it("passes the provider result through and never leaks numbers or names in failures", async () => {
    const gw = createAiGateway({ provider: mock(), config: local });
    expect(kind(await gw.call(owner(), { prompt: "hi" }))).toBe("ok");
    const big = await gw.call(owner(), { prompt: "x".repeat(300_000) });
    expect(big).toEqual({ ok: false, kind: "too-large", message: expect.any(String) });
    expect(JSON.stringify(big)).not.toMatch(/\d|gemini/i);
  });

  it("allows one in-flight request per owner", async () => {
    const finishers: Array<(r: ProviderResult) => void> = [];
    const gw = createAiGateway({ provider: mock(() => new Promise((r) => finishers.push(r))), config: local });
    const first = gw.call(owner(), { prompt: "a" });
    expect(kind(await gw.call(owner(), { prompt: "b" }))).toBe("busy");
    const other = gw.call(owner("o2"), { prompt: "b" }); // a different owner is not blocked
    await vi.waitFor(() => expect(finishers.length).toBe(2));
    finishers.forEach((f) => f(ok()));
    expect(kind(await first)).toBe("ok");
    expect(kind(await other)).toBe("ok");
  });

  it("applies the short-burst limit (soon) and the daily limit (later) per owner", async () => {
    const burst = createAiGateway({
      provider: mock(),
      config: local,
      limits: { ownerBurstTokens: 1000, estimatedOutputTokens: 100 },
    });
    expect(kind(await burst.call(owner(), { prompt: "a".repeat(2000) }))).toBe("ok"); // actual 150 tokens
    expect(kind(await burst.call(owner(), { prompt: "a".repeat(4000) }))).toBe("unavailable-soon"); // estimate 1100
    const daily = createAiGateway({ provider: mock(), config: local, limits: { ownerDailyTokens: 400, estimatedOutputTokens: 100 } });
    expect(kind(await daily.call(owner(), { prompt: "a" }))).toBe("ok");
    expect(kind(await daily.call(owner(), { prompt: "a" }))).toBe("ok");
    expect(kind(await daily.call(owner(), { prompt: "a" }))).toBe("unavailable-later");
  });

  it("applies the per-IP backstop across owners", async () => {
    const gw = createAiGateway({ provider: mock(), config: local, limits: { ipBurstTokens: 400, estimatedOutputTokens: 100 } });
    expect(kind(await gw.call(owner("a", "9.9.9.9"), { prompt: "x" }))).toBe("ok");
    expect(kind(await gw.call(owner("b", "9.9.9.9"), { prompt: "x" }))).toBe("ok");
    expect(kind(await gw.call(owner("c", "9.9.9.9"), { prompt: "x" }))).toBe("unavailable-soon");
    expect(kind(await gw.call(owner("d", "8.8.8.8"), { prompt: "x" }))).toBe("ok");
  });

  it("steps through conserving and paused as the budget is spent, and reuses answers when conserving", async () => {
    const provider = mock(async () => ok(1_000_000, 0)); // 0.125 USD per call (exact in binary)
    const cfg = { ...local, dailyBudgetUsd: 1 };
    const gw = createAiGateway({
      provider,
      config: cfg,
      limits: { estimatedOutputTokens: 10, inputUsdPerMillion: 0.125, outputUsdPerMillion: 0 },
    });
    expect(gw.pressure()).toBe("normal");
    for (let i = 0; i < 7; i++) expect(kind(await gw.call(owner(`u${i}`), { prompt: "same" }))).toBe("ok");
    expect(gw.pressure()).toBe("conserving");
    const calls = provider.calls;
    expect(kind(await gw.call(owner("u0"), { prompt: "same" }))).toBe("ok"); // reused
    expect(provider.calls).toBe(calls);
    await gw.callRetry(owner("u0"), { prompt: "same" }); // retry is billed, not reused
    expect(provider.calls).toBe(calls + 1);
    expect(gw.pressure()).toBe("paused");
    expect(kind(await gw.call(owner("v3"), { prompt: "z" }))).toBe("unavailable-later");
    expect(gw.available()).toEqual({ available: false, try: "later" });
  });

  it("honours the kill switch", async () => {
    const gw = createAiGateway({ provider: mock(), config: local });
    gw.setKillSwitch(true);
    expect(kind(await gw.call(owner(), { prompt: "a" }))).toBe("unavailable-later");
    gw.setKillSwitch(false);
    expect(kind(await gw.call(owner(), { prompt: "a" }))).toBe("ok");
  });

  it("opens the breaker on repeated upstream errors and honours Retry-After", async () => {
    let now = 1_000_000;
    const provider = mock(async () => {
      throw new ProviderError("quota");
    });
    const gw = createAiGateway({ provider, config: local, clock: () => now, limits: { breakerThreshold: 2 } });
    expect(kind(await gw.call(owner(), { prompt: "a" }))).toBe("unavailable-soon");
    expect(provider.calls).toBe(1);
    await gw.call(owner(), { prompt: "a" }); // second failure opens the breaker
    expect(provider.calls).toBe(2);
    expect(kind(await gw.call(owner(), { prompt: "a" }))).toBe("unavailable-soon");
    expect(provider.calls).toBe(2); // no upstream call while open
    now += 31_000;
    await gw.call(owner(), { prompt: "a" });
    expect(provider.calls).toBe(3);

    const hinted = mock(async () => {
      throw Object.assign(new ProviderError("quota"), { retryAfterSeconds: 3600 });
    });
    const gw2 = createAiGateway({ provider: hinted, config: local, clock: () => now });
    expect(kind(await gw2.call(owner(), { prompt: "a" }))).toBe("unavailable-later");
    expect(gw2.available()).toEqual({ available: false, try: "later" });
    now += 3_601_000;
    expect(gw2.available()).toEqual({ available: true });
  });

  it("queues behind the global rate cap and times out when the queue wait is too long", async () => {
    vi.useFakeTimers();
    const gw = createAiGateway({
      provider: mock(),
      config: local,
      limits: { globalRequestsPerMinute: 1, queueTimeoutMs: 10_000, maxQueue: 1 },
    });
    expect(kind(await gw.call(owner("a"), { prompt: "x" }))).toBe("ok");
    const queued = gw.call(owner("b"), { prompt: "x" });
    expect(kind(await gw.call(owner("c"), { prompt: "x" }))).toBe("busy"); // queue full
    await vi.advanceTimersByTimeAsync(10_001);
    expect(kind(await queued)).toBe("unavailable-soon");

    const gw2 = createAiGateway({
      provider: mock(),
      config: local,
      limits: { globalRequestsPerMinute: 1, queueTimeoutMs: 90_000 },
    });
    await gw2.call(owner("a"), { prompt: "x" });
    const waiting = gw2.call(owner("b"), { prompt: "x" });
    await vi.advanceTimersByTimeAsync(60_100);
    expect(kind(await waiting)).toBe("ok");
  });

  it("keeps the daily ledger across a restart and fails closed on a corrupt file", async () => {
    const dir = tmp();
    const cfg = { ...local, dailyBudgetUsd: 0.5 };
    const limits = { estimatedOutputTokens: 10, inputUsdPerMillion: 0.1, outputUsdPerMillion: 0 };
    const a = createAiGateway({ provider: mock(async () => ok(4_000_000, 0)), config: cfg, ledgerDir: dir, limits });
    expect(kind(await a.call(owner(), { prompt: "a" }))).toBe("ok"); // 0.4 USD
    await a.flush();
    expect(readdirSync(dir).some((f) => /^ledger-\d{4}-\d{2}-\d{2}\.json$/.test(f))).toBe(true);

    const b = createAiGateway({ provider: mock(async () => ok(4_000_000, 0)), config: cfg, ledgerDir: dir, limits });
    expect(b.pressure()).not.toBe("paused");
    expect(kind(await b.call(owner("o2"), { prompt: "a" }))).toBe("ok"); // 0.8 total after this call
    expect(kind(await b.call(owner("o3"), { prompt: "a" }))).toBe("unavailable-later");

    const bad = tmp();
    const day = new Date().toISOString().slice(0, 10);
    const { writeFileSync } = await import("node:fs");
    writeFileSync(path.join(bad, `ledger-${day}.json`), "{not json");
    const c = createAiGateway({ provider: mock(), config: local, ledgerDir: bad });
    expect(kind(await c.call(owner(), { prompt: "a" }))).toBe("unavailable-later");
  });

  it("refuses a ledger directory inside the protected data directory (path check only)", () => {
    const protectedDir = path.resolve(__dirname, "..", "..", "server", "data", "ledger");
    expect(() => createAiGateway({ provider: mock(), config: local, ledgerDir: protectedDir })).toThrow();
  });

  it("asProvider throws only the coarse kind", async () => {
    const gw = createAiGateway({ provider: mock(), config: local });
    gw.setKillSwitch(true);
    await expect(gw.asProvider(owner()).generateJson({ prompt: "a", signal: new AbortController().signal })).rejects.toMatchObject({
      kind: "unavailable-later",
    });
  });
});
