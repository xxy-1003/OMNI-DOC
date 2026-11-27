/**
 * Durable per-day usage ledger (design §16.5 item 7).
 *
 * One JSON file per UTC day, `<dir>/ledger-YYYY-MM-DD.json`, written atomically
 * after every recorded call, so a restart cannot reset the daily budget. Owner
 * ids are stored only as a short hash. A file that exists but cannot be read
 * back is treated as "unknown": the day is reported as broken and the gateway
 * fails closed instead of starting from zero.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { writeJsonAtomic } from "../writeJsonAtomic";

export interface LedgerOwnerEntry {
  tokens: number;
  requests: number;
}

export interface LedgerDay {
  day: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  owners: Record<string, LedgerOwnerEntry>;
}

export function ownerKey(ownerId: string): string {
  return createHash("sha256").update(ownerId).digest("hex").slice(0, 16);
}

export function dayString(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

const emptyDay = (day: string): LedgerDay => ({
  day,
  requests: 0,
  inputTokens: 0,
  outputTokens: 0,
  costUsd: 0,
  owners: {},
});

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

function parseDay(text: string, day: string): LedgerDay | null {
  try {
    const raw = JSON.parse(text) as Partial<LedgerDay> | null;
    if (!raw || raw.day !== day) return null;
    if (!isNum(raw.requests) || !isNum(raw.inputTokens) || !isNum(raw.outputTokens) || !isNum(raw.costUsd)) {
      return null;
    }
    const owners: Record<string, LedgerOwnerEntry> = {};
    if (!raw.owners || typeof raw.owners !== "object") return null;
    for (const [k, v] of Object.entries(raw.owners)) {
      if (!v || !isNum(v.tokens) || !isNum(v.requests)) return null;
      owners[k] = { tokens: v.tokens, requests: v.requests };
    }
    return {
      day,
      requests: raw.requests,
      inputTokens: raw.inputTokens,
      outputTokens: raw.outputTokens,
      costUsd: raw.costUsd,
      owners,
    };
  } catch {
    return null;
  }
}

export interface LedgerOptions {
  /** Coarse event names only. */
  onEvent?: (event: string) => void;
  /** Consecutive write failures that pause persistence-dependent work. Default 3. */
  failureThreshold?: number;
  /** Minimum gap between probe writes while paused. Default 30 s. */
  probeBackoffMs?: number;
  /** Replaceable file writer (failure injection in tests). Defaults to an atomic JSON write. */
  write?: (file: string, data: unknown) => Promise<void>;
}

export class DailyLedger {
  private data: LedgerDay | null = null;
  private broken = false;
  private pending: Promise<void> = Promise.resolve();
  private consecutiveWriteFailures = 0;
  private writesPaused = false;
  private nextProbeAt = 0;
  private probing = false;
  /** Totals changed in memory while paused and not yet part of any written snapshot. */
  private unpersisted = false;
  private readonly onEvent: (event: string) => void;
  private readonly failureThreshold: number;
  private readonly probeBackoffMs: number;
  private readonly write: (file: string, data: unknown) => Promise<void>;

  /** `dir` undefined keeps the ledger in memory only (tests, or before T12.3 wires a directory). */
  constructor(
    private readonly dir: string | undefined,
    private readonly clock: () => number,
    options: LedgerOptions = {},
  ) {
    this.onEvent = options.onEvent ?? (() => {});
    this.failureThreshold = Math.max(1, Math.floor(options.failureThreshold ?? 3));
    this.probeBackoffMs = Math.max(0, options.probeBackoffMs ?? 30_000);
    this.write = options.write ?? ((file, data) => writeJsonAtomic(file, data));
    if (dir) mkdirSync(dir, { recursive: true });
  }

  /** True while repeated write failures keep the ledger from persisting (fail closed). */
  isPersistencePaused(): boolean {
    return this.writesPaused;
  }

  /**
   * While paused and the back-off has passed, start one probe write of the current totals.
   * Called on incoming requests, not on a timer. Returns immediately.
   */
  maybeProbe(): void {
    if (!this.dir || !this.writesPaused || this.probing) return;
    if (this.clock() < this.nextProbeAt) return;
    const day = this.today();
    if (!day) return;
    this.probing = true;
    this.unpersisted = false;
    const snapshot = JSON.parse(JSON.stringify(day)) as LedgerDay;
    const file = this.fileFor(day.day);
    this.pending = this.pending
      .then(() => this.write(file, snapshot))
      .then(
        () => {
          this.probing = false;
          this.onWriteOk();
          if (this.unpersisted) this.persist();
        },
        () => {
          this.probing = false;
          this.nextProbeAt = this.clock() + this.probeBackoffMs;
          this.onEvent("gateway:ledger-probe-failed");
        },
      );
  }

  private onWriteOk(): void {
    this.consecutiveWriteFailures = 0;
    if (this.writesPaused) {
      this.writesPaused = false;
      this.onEvent("gateway:ledger-resumed");
    }
  }

  private onWriteFailed(): void {
    this.consecutiveWriteFailures += 1;
    this.onEvent("gateway:ledger-write-failed");
    if (!this.writesPaused && this.consecutiveWriteFailures >= this.failureThreshold) {
      this.writesPaused = true;
      this.nextProbeAt = this.clock() + this.probeBackoffMs;
      this.onEvent("gateway:ledger-paused");
    }
  }

  private persist(): void {
    const day = this.data;
    if (!this.dir || !day) return;
    const snapshot = JSON.parse(JSON.stringify(day)) as LedgerDay;
    const file = this.fileFor(day.day);
    this.pending = this.pending
      .then(() => this.write(file, snapshot))
      .then(
        () => this.onWriteOk(),
        () => this.onWriteFailed(),
      );
  }

  private fileFor(day: string): string {
    return path.join(this.dir as string, `ledger-${day}.json`);
  }

  /** Today's totals, or null when today's file is unreadable (fail closed). Rolls the day over. */
  today(): LedgerDay | null {
    const day = dayString(this.clock());
    if (this.data && this.data.day === day) return this.broken ? null : this.data;
    this.broken = false;
    this.data = emptyDay(day);
    if (this.dir) {
      let text: string | undefined;
      try {
        text = readFileSync(this.fileFor(day), "utf-8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.broken = true;
      }
      if (text !== undefined) {
        const parsed = parseDay(text, day);
        if (parsed) this.data = parsed;
        else this.broken = true;
      }
    }
    return this.broken ? null : this.data;
  }

  ownerTokens(ownerId: string): number {
    return this.today()?.owners[ownerKey(ownerId)]?.tokens ?? 0;
  }

  record(ownerId: string, inputTokens: number, outputTokens: number, costUsd: number): void {
    const day = this.today();
    if (!day) return;
    day.requests += 1;
    day.inputTokens += inputTokens;
    day.outputTokens += outputTokens;
    day.costUsd += costUsd;
    const key = ownerKey(ownerId);
    const entry = (day.owners[key] ??= { tokens: 0, requests: 0 });
    entry.tokens += inputTokens + outputTokens;
    entry.requests += 1;
    if (!this.dir) return;
    // While paused, keep the totals in memory only. The next probe write carries them.
    if (this.writesPaused) this.unpersisted = true;
    else this.persist();
  }

  /** Resolves when all queued writes have finished. */
  flush(): Promise<void> {
    return this.pending;
  }
}
