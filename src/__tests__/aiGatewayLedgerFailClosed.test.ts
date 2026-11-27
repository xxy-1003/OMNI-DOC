/**
 * T13.15: the gateway pauses (fails closed) on repeated ledger write failures and
 * resumes when a probe write succeeds. Mock provider, injected writer failures,
 * ledger files only in os.tmpdir(). Requirements NR15.20, NR15.14.
 */
import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAiGateway, type GatewayOutcome } from "../../server/src/gateway/aiGateway";
import { dayString } from "../../server/src/gateway/ledger";
import type { GatewayConfig } from "../../server/src/config";
import type { AIProvider, ProviderResult } from "../../server/src/services/aiProvider";
import { writeJsonAtomic } from "../../server/src/writeJsonAtomic";

const local: GatewayConfig = { mode: "local", aiEnabled: true, dailyBudgetUsd: undefined, publicReleaseApproved: false };
const T0 = Date.UTC(2031, 5, 15, 12, 0, 0);
const owner = (id = "o1") => ({ ownerId: id, ip: "1.1.1.1" });
const okResult = (): ProviderResult => ({ text: "{}", usage: { inputTokens: 100, outputTokens: 50, reported: true } });

function provider(fn?: () => Promise<ProviderResult>): AIProvider & { calls: number } {
  const p = {
    calls: 0,
    generateJson: async () => "{}",
    generateWithUsage: async () => {
      p.calls += 1;
      return fn ? fn() : okResult();
    },
  };
  return p;
}

const SECRET = "EIO secret-disk-failure C:\\very\\private\\path";

/** A writer that fails while `failing` is true, otherwise writes for real (in the temp dir). */
function writer() {
  const w = {
    failing: false,
    attempts: 0,
    write: async (file: string, data: unknown): Promise<void> => {
      w.attempts += 1;
      if (w.failing) throw new Error(SECRET);
      await writeJsonAtomic(file, data);
    },
  };
  return w;
}

const dirs: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(path.join(os.tmpdir(), "gw-ledger-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

function setup(options: { threshold?: number; backoff?: number } = {}) {
  const dir = tmp();
  const w = writer();
  const p = provider();
  const logs: string[] = [];
  const clock = { now: T0 };
  const gw = createAiGateway({
    provider: p,
    config: local,
    ledgerDir: dir,
    ledgerWriter: w.write,
    clock: () => clock.now,
    log: (e) => logs.push(e),
    limits: { ledgerFailureThreshold: options.threshold ?? 3, ledgerProbeBackoffMs: options.backoff ?? 60_000 },
  });
  const ledgerFile = path.join(dir, `ledger-${dayString(T0)}.json`);
  /** One call per distinct owner so the per-owner limits never interfere. */
  let n = 0;
  const callOnce = async (): Promise<GatewayOutcome> => {
    const out = await gw.call(owner(`u${n++}`), { prompt: "hello" });
    await gw.flush();
    return out;
  };
  return { gw, w, p, logs, clock, dir, ledgerFile, callOnce };
}

const kind = (o: GatewayOutcome): string => (o.ok ? "ok" : o.kind);

describe("ledger fail-closed (T13.15)", () => {
  it("pauses after N consecutive write failures and makes no provider call afterwards", async () => {
    const s = setup();
    s.w.failing = true;
    expect(kind(await s.callOnce())).toBe("ok");
    expect(kind(await s.callOnce())).toBe("ok");
    expect(kind(await s.callOnce())).toBe("ok"); // third write failure pauses
    expect(s.p.calls).toBe(3);
    const refused = await s.callOnce();
    expect(kind(refused)).toBe("unavailable-later");
    expect(s.p.calls).toBe(3);
    expect(s.logs).toContain("gateway:ledger-paused");
  });

  it("honours a configurable threshold", async () => {
    const s = setup({ threshold: 1 });
    s.w.failing = true;
    await s.callOnce();
    expect(kind(await s.callOnce())).toBe("unavailable-later");
    expect(s.p.calls).toBe(1);
  });

  it("does not leak numbers, paths or error text in responses, status or logs", async () => {
    const s = setup();
    s.w.failing = true;
    for (let i = 0; i < 3; i++) await s.callOnce();
    const refused = await s.callOnce();
    const asProviderError = await s.gw
      .asProvider(owner("zz"))
      .generateJson({ prompt: "x", signal: new AbortController().signal })
      .catch((e: Error) => e);
    const surface = JSON.stringify([refused, s.gw.available(), String(asProviderError)]);
    expect(surface).not.toMatch(/\d/);
    expect(surface).not.toContain("secret");
    expect(surface).not.toContain("private");
    expect(surface).not.toContain(s.dir);
    const logText = s.logs.join("\n");
    expect(logText).not.toMatch(/\d/);
    expect(logText).not.toContain("secret");
    expect(logText).not.toContain(s.dir);
  });

  it("status endpoint data is only available:false and try:later while paused", async () => {
    const s = setup();
    s.w.failing = true;
    for (let i = 0; i < 3; i++) await s.callOnce();
    expect(s.gw.available()).toEqual({ available: false, try: "later" });
    s.w.failing = false;
    s.clock.now += 61_000;
    s.gw.available(); // starts the probe
    await s.gw.flush();
    expect(s.gw.available()).toEqual({ available: true });
  });

  it("does not probe before the back-off and resumes after a successful probe", async () => {
    const s = setup();
    s.w.failing = true;
    for (let i = 0; i < 3; i++) await s.callOnce();
    s.w.failing = false;
    const attempts = s.w.attempts;
    expect(kind(await s.callOnce())).toBe("unavailable-later"); // before back-off: no probe
    expect(s.w.attempts).toBe(attempts);

    s.clock.now += 61_000;
    expect(kind(await s.callOnce())).toBe("unavailable-later"); // this request only triggers the probe
    expect(s.w.attempts).toBe(attempts + 1);
    expect(s.logs).toContain("gateway:ledger-resumed");
    expect(kind(await s.callOnce())).toBe("ok");
  });

  it("a failed probe keeps the pause and waits another back-off", async () => {
    const s = setup();
    s.w.failing = true;
    for (let i = 0; i < 3; i++) await s.callOnce();
    s.clock.now += 61_000;
    await s.callOnce(); // probe fails
    const attempts = s.w.attempts;
    await s.callOnce(); // still inside the new back-off
    expect(s.w.attempts).toBe(attempts);
    expect(s.gw.available()).toEqual({ available: false, try: "later" });
    expect(s.p.calls).toBe(3);
  });

  it("isolated failures below the threshold never pause", async () => {
    const s = setup();
    for (const failing of [true, false, true, false, true, false]) {
      s.w.failing = failing;
      expect(kind(await s.callOnce())).toBe("ok");
    }
    expect(s.logs).not.toContain("gateway:ledger-paused");
    expect(s.p.calls).toBe(6);
  });

  it("keeps the ledger consistent across the pause: counts match calls made, none lost or doubled", async () => {
    // One in-flight call reserves before the pause and settles during it.
    let release: (r: ProviderResult) => void = () => {};
    let first = true;
    const dir2 = tmp();
    const w2 = writer();
    const p2 = provider(() => {
      if (first) {
        first = false;
        return new Promise<ProviderResult>((r) => (release = r));
      }
      return Promise.resolve(okResult());
    });
    const clock2 = { now: T0 };
    const g = createAiGateway({
      provider: p2,
      config: local,
      ledgerDir: dir2,
      ledgerWriter: w2.write,
      clock: () => clock2.now,
      limits: { ledgerFailureThreshold: 3, ledgerProbeBackoffMs: 60_000 },
    });
    const slowCall = g.call(owner("slow"), { prompt: "hello" }); // reserved, waiting on the provider
    await Promise.resolve();
    await Promise.resolve();
    w2.failing = true;
    for (let i = 0; i < 3; i++) {
      expect((await g.call(owner(`f${i}`), { prompt: "hello" })).ok).toBe(true);
      await g.flush();
    }
    expect(g.available()).toEqual({ available: false, try: "later" });
    expect(p2.calls).toBe(4); // slow + 3

    release(okResult()); // settles while paused: must not crash
    expect((await slowCall).ok).toBe(true);
    await g.flush();
    expect(kind(await g.call(owner("refused"), { prompt: "hello" }))).toBe("unavailable-later");
    expect(p2.calls).toBe(4); // refused call cost nothing

    w2.failing = false;
    clock2.now += 61_000;
    g.available();
    await g.flush();
    expect(g.available()).toEqual({ available: true });
    expect((await g.call(owner("after"), { prompt: "hello" })).ok).toBe(true);
    await g.flush();

    const saved = JSON.parse(readFileSync(path.join(dir2, `ledger-${dayString(T0)}.json`), "utf-8")) as {
      requests: number;
      inputTokens: number;
      outputTokens: number;
    };
    expect(p2.calls).toBe(5);
    expect(saved.requests).toBe(5);
    expect(saved.inputTokens).toBe(5 * 100);
    expect(saved.outputTokens).toBe(5 * 50);
  });

  it("a call that settles after the probe was queued is still persisted after resume", async () => {
    const dir = tmp();
    const w = writer();
    const clock = { now: T0 };
    let release: (r: ProviderResult) => void = () => {};
    let first = true;
    const p = provider(() => {
      if (first) {
        first = false;
        return new Promise<ProviderResult>((r) => (release = r));
      }
      return Promise.resolve(okResult());
    });
    const g = createAiGateway({
      provider: p,
      config: local,
      ledgerDir: dir,
      ledgerWriter: w.write,
      clock: () => clock.now,
      limits: { ledgerFailureThreshold: 1, ledgerProbeBackoffMs: 1000 },
    });
    const slowCall = g.call(owner("slow"), { prompt: "hello" });
    await Promise.resolve();
    await Promise.resolve();
    w.failing = true;
    await g.call(owner("a"), { prompt: "hello" });
    await g.flush(); // paused
    w.failing = false;
    clock.now += 2000;
    g.available(); // probe queued, not yet resolved
    release(okResult()); // settles while the probe is pending
    await slowCall;
    await g.flush();
    await g.flush();
    expect(g.available()).toEqual({ available: true });
    const saved = JSON.parse(readFileSync(path.join(dir, `ledger-${dayString(T0)}.json`), "utf-8")) as { requests: number };
    expect(saved.requests).toBe(2);
  });

  it("local defaults still work without a ledger directory or injected writer", async () => {
    const p = provider();
    const gw = createAiGateway({ provider: p, config: local });
    expect(kind(await gw.call(owner(), { prompt: "hi" }))).toBe("ok");
    expect(gw.available()).toEqual({ available: true });
  });
});
