/**
 * Opt-in live Gemini harness: pure parts (T5.11, live-gemini-test-plan.md sections 5 to 7).
 *
 * Nothing here talks to the network. The runner (server/scripts/liveAi.ts) wires these parts
 * to the real provider and gateway. Everything the harness writes or prints goes through
 * `redact`, and only coarse outcome words are reported.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { usageFromGemini, type GeminiUsageMetadata } from "../services/aiProvider";

// ---------------------------------------------------------------------------
// Opt-in
// ---------------------------------------------------------------------------

export const LIVE_ENV_FLAG = "OMNI_LIVE";

export class LiveRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LiveRefusal";
  }
}

/** Throws unless OMNI_LIVE=1 is set explicitly. Also refuses inside a test run. */
export function assertLiveOptIn(env: NodeJS.ProcessEnv): void {
  if (env.NODE_ENV === "test" || (env.VITEST ?? "") !== "") {
    throw new LiveRefusal("Refusing to run live calls inside a test run.");
  }
  if ((env[LIVE_ENV_FLAG] ?? "").trim() !== "1") {
    throw new LiveRefusal(`Live calls are off. Set ${LIVE_ENV_FLAG}=1 to run them on purpose.`);
  }
}

// ---------------------------------------------------------------------------
// Prices, limits, counters
// ---------------------------------------------------------------------------

/** Official standard-tier prices (plan section 4.1). The harness keeps its own total with these. */
export const OFFICIAL_PRICE = { inputUsdPerMillion: 0.3, outputUsdPerMillion: 2.5 } as const;

export interface RunLimits {
  runCalls: number;
  stageCalls: number;
  runTokens: number;
  stageTokens: number;
  runCostUsd: number;
  stageCostUsd: number;
}

/** T5.11 values from plan sections 2.2, 3.5 and 5.2. */
export const T511_LIMITS: RunLimits = {
  runCalls: 90,
  stageCalls: 2,
  runTokens: 1_000_000,
  stageTokens: 2_000,
  runCostUsd: 1.5,
  stageCostUsd: 0.01,
};

export type StopReason = "limit-calls" | "limit-tokens" | "limit-cost" | "usage-not-reported";

/** Counts reported by the provider (counts only, never text). */
export interface RawUsage {
  promptTokens?: number;
  toolUseTokens?: number;
  candidatesTokens?: number;
  thoughtsTokens?: number;
  totalTokens?: number;
}

export function rawFromMetadata(meta: GeminiUsageMetadata | undefined): RawUsage | undefined {
  if (!meta || typeof meta !== "object") return undefined;
  return {
    ...(meta.promptTokenCount !== undefined ? { promptTokens: meta.promptTokenCount } : {}),
    ...(meta.toolUsePromptTokenCount !== undefined ? { toolUseTokens: meta.toolUsePromptTokenCount } : {}),
    ...(meta.candidatesTokenCount !== undefined ? { candidatesTokens: meta.candidatesTokenCount } : {}),
    ...(meta.thoughtsTokenCount !== undefined ? { thoughtsTokens: meta.thoughtsTokenCount } : {}),
    ...(meta.totalTokenCount !== undefined ? { totalTokens: meta.totalTokenCount } : {}),
  };
}

export class LiveCounters {
  calls = 0;
  inputTokens = 0;
  outputTokens = 0;
  thinkingTokens = 0;
  totalTokens = 0;
  costUsd = 0;

  constructor(
    private readonly limits: RunLimits,
    private readonly price: { inputUsdPerMillion: number; outputUsdPerMillion: number } = OFFICIAL_PRICE,
  ) {}

  /** Resume: continue from the totals of an earlier segment of the same stage, so every cap counts the whole stage. */
  seed(totals: { calls: number; inputTokens: number; outputTokens: number; thinkingTokens: number; totalTokens: number; costUsd: number }): void {
    this.calls = totals.calls;
    this.inputTokens = totals.inputTokens;
    this.outputTokens = totals.outputTokens;
    this.thinkingTokens = totals.thinkingTokens;
    this.totalTokens = totals.totalTokens;
    this.costUsd = totals.costUsd;
  }

  /** Checked before every call. A call that would pass a call cap is never made. */
  beforeCall(): StopReason | null {
    if (this.calls + 1 > this.limits.stageCalls || this.calls + 1 > this.limits.runCalls) return "limit-calls";
    return this.limitReason();
  }

  /** Counts one call that is about to reach Google. */
  noteCall(): void {
    this.calls += 1;
  }

  /** Adds provider-reported usage. Returns a stop reason when the usage is missing or a limit is passed. */
  record(raw: RawUsage | undefined): StopReason | null {
    const meta: GeminiUsageMetadata = {
      ...(raw?.promptTokens !== undefined ? { promptTokenCount: raw.promptTokens } : {}),
      ...(raw?.toolUseTokens !== undefined ? { toolUsePromptTokenCount: raw.toolUseTokens } : {}),
      ...(raw?.candidatesTokens !== undefined ? { candidatesTokenCount: raw.candidatesTokens } : {}),
      ...(raw?.thoughtsTokens !== undefined ? { thoughtsTokenCount: raw.thoughtsTokens } : {}),
      ...(raw?.totalTokens !== undefined ? { totalTokenCount: raw.totalTokens } : {}),
    };
    const usage = usageFromGemini(meta);
    if (!usage.reported) return "usage-not-reported";
    this.inputTokens += usage.inputTokens;
    this.outputTokens += raw?.candidatesTokens ?? Math.max(0, usage.outputTokens - (raw?.thoughtsTokens ?? 0));
    this.thinkingTokens += raw?.thoughtsTokens ?? 0;
    // Output as billed: everything after the input, thinking included.
    this.totalTokens += usage.inputTokens + usage.outputTokens;
    this.costUsd +=
      (usage.inputTokens * this.price.inputUsdPerMillion + usage.outputTokens * this.price.outputUsdPerMillion) / 1_000_000;
    return this.limitReason();
  }

  private limitReason(): StopReason | null {
    if (this.totalTokens > this.limits.stageTokens || this.totalTokens > this.limits.runTokens) return "limit-tokens";
    if (this.costUsd > this.limits.stageCostUsd || this.costUsd > this.limits.runCostUsd) return "limit-cost";
    return null;
  }
}

// ---------------------------------------------------------------------------
// Coarse outcomes and stop logic
// ---------------------------------------------------------------------------

export type CoarseOutcome =
  | "pass"
  | "missing key"
  | "key rejected (401/403)"
  | "model not found (404)"
  | "quota (429)"
  | "request rejected (400)"
  | "overloaded (5xx)"
  | "network/timeout"
  | "unexpected response"
  | "usage not reported"
  | "limit reached"
  | "not opted in";

/** What the wrapped client saw from upstream. Status and error name only, never the message. */
export interface UpstreamObservation {
  status?: number;
  name?: string;
  code?: string;
}

const NETWORK_CODES = new Set(["ECONNRESET", "ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT", "ABORT_ERR"]);

export function observeUpstream(error: unknown): UpstreamObservation {
  const e = (error ?? {}) as { status?: unknown; code?: unknown; name?: unknown; cause?: unknown };
  const cause = (e.cause ?? {}) as { code?: unknown };
  const status = typeof e.status === "number" ? e.status : typeof e.code === "number" ? e.code : undefined;
  const code = typeof e.code === "string" ? e.code : typeof cause.code === "string" ? cause.code : undefined;
  return {
    ...(status !== undefined ? { status } : {}),
    ...(typeof e.name === "string" ? { name: e.name } : {}),
    ...(code !== undefined ? { code } : {}),
  };
}

export function classifyUpstream(obs: UpstreamObservation | undefined): CoarseOutcome {
  if (!obs) return "unexpected response";
  if (obs.status === 401 || obs.status === 403) return "key rejected (401/403)";
  if (obs.status === 404) return "model not found (404)";
  if (obs.status === 429) return "quota (429)";
  // 400 (invalid argument: request or config) and 5xx (500 internal, 503 overloaded) are told apart so that the next run's
  // report says which one it was. Both still stop the run (shouldStop).
  if (obs.status === 400) return "request rejected (400)";
  if (obs.status !== undefined && obs.status >= 500 && obs.status <= 599) return "overloaded (5xx)";
  if (obs.name === "AbortError" || obs.name === "TimeoutError" || (obs.code && NETWORK_CODES.has(obs.code.toUpperCase()))) {
    return "network/timeout";
  }
  if (obs.name === "TypeError" && obs.status === undefined) return "network/timeout";
  return "unexpected response";
}

export function coarseFromStop(reason: StopReason): CoarseOutcome {
  return reason === "usage-not-reported" ? "usage not reported" : "limit reached";
}

/** Every outcome other than pass stops the run at once, and nothing is retried. */
export function shouldStop(outcome: CoarseOutcome): boolean {
  return outcome !== "pass";
}

// ---------------------------------------------------------------------------
// Redaction and leak scan
// ---------------------------------------------------------------------------

export interface RedactionContext {
  /** Exact secret values (the key). Never written anywhere. */
  secrets?: readonly (string | undefined)[];
  /** The model id, if known. */
  models?: readonly (string | undefined)[];
  /** Budget and limit values as they might be printed, for example "1.50" or "1,000,000". */
  numbers?: readonly string[];
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function redact(text: string, ctx: RedactionContext = {}): string {
  let out = text;
  for (const secret of ctx.secrets ?? []) {
    if (secret && secret.length >= 8) out = out.split(secret).join("[redacted-key]");
  }
  out = out
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, "[redacted-key]")
    .replace(/x-goog-api-key["']?\s*[:=]\s*["']?[^\s"',;]+/gi, "x-goog-api-key: [redacted-key]")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted-key]");
  for (const model of ctx.models ?? []) {
    if (model && model.length >= 4) out = out.split(model).join("[redacted-model]");
  }
  out = out.replace(/gemini-[A-Za-z0-9._-]*/gi, "[redacted-model]");
  for (const n of ctx.numbers ?? []) {
    if (n) out = out.replace(new RegExp(`(?<![\\d.,])${escapeRe(n)}(?![\\d]|[.,]\\d)`, "g"), "[redacted-number]");
  }
  return out;
}

/** Names of the leak kinds found in text. Never returns the leaked values. */
export function scanForLeaks(text: string, ctx: { key?: string | undefined; model?: string | undefined } = {}): string[] {
  const found: string[] = [];
  if (ctx.key && ctx.key.length >= 8 && text.includes(ctx.key)) found.push("key");
  if (/AIza[0-9A-Za-z_-]{20,}/.test(text)) found.push("key-pattern");
  if (/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/i.test(text)) found.push("bearer");
  if (/x-goog-api-key["']?\s*[:=]\s*["']?(?!\[redacted)[^\s"',;]{8,}/i.test(text)) found.push("api-key-header");
  if (/gemini-[A-Za-z0-9]/i.test(text) || (ctx.model && text.includes(ctx.model))) found.push("model-id");
  return found;
}

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

const isWindows = process.platform === "win32";
const fold = (p: string): string => (isWindows ? p.toLowerCase() : p);

export function isSameOrInside(candidate: string, parent: string): boolean {
  const c = fold(path.resolve(candidate));
  const p = fold(path.resolve(parent));
  return c === p || c.startsWith(p + path.sep);
}

function realpathLoose(p: string): string {
  const absolute = path.resolve(p);
  try {
    return realpathSync.native(absolute);
  } catch (error) {
    const parent = path.dirname(absolute);
    const code = (error as NodeJS.ErrnoException).code;
    if ((code === "ENOENT" || code === "ENOTDIR") && parent !== absolute) {
      return path.join(realpathLoose(parent), path.basename(absolute));
    }
    return absolute;
  }
}

export interface LivePathOptions {
  repoRoot: string;
  /** Defaults to <repoRoot>/server/data. */
  protectedDir?: string;
}

/**
 * Throws unless `candidate` is inside <repoRoot>/.sandbox/live and not inside the protected
 * data directory. Same two-step check as scripts/sandbox.mjs: lexical first, links second.
 */
export function assertLivePath(candidate: string, options: LivePathOptions): string {
  const protectedDir = options.protectedDir ?? path.join(options.repoRoot, "server", "data");
  const liveBase = path.join(options.repoRoot, ".sandbox", "live");
  const resolved = path.resolve(candidate);
  if (isSameOrInside(resolved, protectedDir)) {
    throw new LiveRefusal("Refusing a path inside the protected data directory.");
  }
  if (!isSameOrInside(resolved, liveBase)) {
    throw new LiveRefusal("Live artifacts may only be written under .sandbox/live.");
  }
  const canonicalProtected = path.join(realpathLoose(path.dirname(path.resolve(protectedDir))), path.basename(protectedDir));
  const real = realpathLoose(resolved);
  if (isSameOrInside(real, protectedDir) || isSameOrInside(real, canonicalProtected)) {
    throw new LiveRefusal("Refusing a path that resolves into the protected data directory.");
  }
  if (!isSameOrInside(real, realpathLoose(liveBase))) {
    throw new LiveRefusal("Live artifacts may only be written under .sandbox/live.");
  }
  return resolved;
}

/** `.sandbox/` must be git-ignored before anything is written there (plan S12). */
export function assertSandboxIgnored(repoRoot: string): void {
  const file = path.join(repoRoot, ".gitignore");
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  if (!/^\/?\.sandbox\/?\s*$/m.test(text)) throw new LiveRefusal(".sandbox/ is not git-ignored.");
}

export function newRunId(now: Date = new Date(), random: () => number = Math.random): string {
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\..*$/, "").replace("T", "-");
  return `${stamp}-${Math.floor(random() * 0xfffff).toString(16).padStart(5, "0")}`;
}

export interface RunDirs {
  runId: string;
  runDir: string;
  ledgerDir: string;
}

export function prepareRunDirs(runId: string, options: LivePathOptions): RunDirs {
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(runId)) throw new LiveRefusal("Invalid run id.");
  assertSandboxIgnored(options.repoRoot);
  const runDir = assertLivePath(path.join(options.repoRoot, ".sandbox", "live", runId), options);
  const ledgerDir = assertLivePath(path.join(runDir, "ledger"), options);
  if (existsSync(ledgerDir) && readdirSync(ledgerDir).length > 0) throw new LiveRefusal("The ledger directory must be fresh.");
  mkdirSync(ledgerDir, { recursive: true });
  return { runId, runDir, ledgerDir };
}

/** Resume: the directories of a run that already exists (same guards as `prepareRunDirs`, but the ledger may hold earlier calls). */
export function openRunDirs(runId: string, options: LivePathOptions): RunDirs {
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(runId)) throw new LiveRefusal("Invalid run id.");
  assertSandboxIgnored(options.repoRoot);
  const runDir = assertLivePath(path.join(options.repoRoot, ".sandbox", "live", runId), options);
  if (!existsSync(path.join(runDir, "usage.json"))) throw new LiveRefusal("That run has no usage.json to resume from.");
  const ledgerDir = assertLivePath(path.join(runDir, "ledger"), options);
  mkdirSync(ledgerDir, { recursive: true });
  return { runId, runDir, ledgerDir };
}

/** Writes one artifact inside the run directory, after redaction. */
export function writeArtifact(runDir: string, name: string, text: string, ctx: RedactionContext, options: LivePathOptions): string {
  if (name !== path.basename(name)) throw new LiveRefusal("Artifact names are plain file names.");
  const file = assertLivePath(path.join(runDir, name), options);
  writeFileSync(file, redact(text, ctx), "utf8");
  return file;
}

/**
 * Scans every file in the run directory (ledger included). A file with a leak is never deleted:
 * it is moved (renamed) to `.sandbox/live/_quarantine/<run id>/`, outside the scanned directory.
 */
export function scanRunDir(runDir: string, ctx: { key?: string | undefined; model?: string | undefined }): { files: number; leaks: { file: string; kinds: string[] }[] } {
  const leaks: { file: string; kinds: string[] }[] = [];
  let files = 0;
  const quarantineRoot = path.join(path.dirname(path.resolve(runDir)), "_quarantine", path.basename(path.resolve(runDir)));
  const quarantine = (full: string): void => {
    const rel = path.relative(runDir, full);
    let target = path.join(quarantineRoot, rel);
    if (existsSync(target)) target = `${target}.${Date.now()}`;
    mkdirSync(path.dirname(target), { recursive: true });
    renameSync(full, target);
  };
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else {
        files += 1;
        const kinds = scanForLeaks(readFileSync(full, "utf8"), ctx);
        if (kinds.length > 0) {
          leaks.push({ file: path.relative(runDir, full), kinds });
          quarantine(full);
        }
      }
    }
  };
  walk(runDir);
  return { files, leaks };
}

// ---------------------------------------------------------------------------
// Dry run: prompt sizes (plan section 3.5)
// ---------------------------------------------------------------------------

/** Planned input estimates per document (plan section 3.3), used for the 1.3x gate. */
export const PLANNED_INPUT_TOKENS: Readonly<Record<string, number>> = {
  cybersecurity: 6_710,
  "ai-education": 6_460,
};

export const PROMPT_GUARD_CHARS = 40_000;
export const PROMPT_GATE_FACTOR = 1.3;

export interface PromptSize {
  label: string;
  chars: number;
  estTokens: number;
  plannedTokens: number | undefined;
  withinGate: boolean;
}

export function sizeOf(label: string, prompt: string, planned?: number): PromptSize {
  const chars = prompt.length;
  const estTokens = Math.ceil(chars / 4);
  const withinGate = chars <= PROMPT_GUARD_CHARS && (planned === undefined || estTokens <= planned * PROMPT_GATE_FACTOR);
  return { label, chars, estTokens, plannedTokens: planned, withinGate };
}

export function formatPromptSizes(sizes: readonly PromptSize[]): string {
  const rows = sizes.map(
    (s) =>
      `| ${s.label} | ${s.chars} | ${s.estTokens} | ${s.plannedTokens ?? "n/a"} | ${s.withinGate ? "yes" : "NO"} |`,
  );
  return [
    "| Prompt | Characters | Estimated tokens (chars / 4) | Planned tokens | Within gate |",
    "|---|---|---|---|---|",
    ...rows,
  ].join("\n");
}
