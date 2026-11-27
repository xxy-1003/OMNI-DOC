/**
 * Storage fairness caps per workspace (T13.4, design 16.4 and 16.12, NR15.18, NR15.21).
 *
 * Hosted mode only. Local and sandbox mode have no caps (the store gets no quota).
 *
 * What is capped, and why the total covers live documents only:
 *  - document count per workspace            (OMNI_MAX_DOCS, default 200)
 *  - bytes per document, as stored on disk   (OMNI_MAX_DOC_BYTES, default 1 MiB of serialized JSON)
 *  - total bytes of live documents           (OMNI_MAX_WORKSPACE_BYTES, default 50 MiB)
 *  - unverified accounts: a smaller count    (OMNI_UNVERIFIED_MAX_DOCS, default 5)
 *
 * Snapshots (history) are NOT part of the total. A delete or an overwrite always creates a
 * snapshot, so counting them would make "delete to free space" fail or grow the workspace, and a
 * user at the cap could not shrink a document. Snapshots are bounded separately: at most
 * `retention` (50) per document, and every snapshot is a byte copy of an earlier live version of
 * one document, so it is never larger than the per-document cap (a document that was already
 * bigger than a later-lowered cap keeps its older, larger snapshots until pruned). A refused write
 * creates no snapshot, so a user cannot grow history by being refused. The worst case for history
 * is therefore documents x 50 x per-document cap; it is bounded by configuration, not unlimited.
 *
 * Refusals never carry a number: the error holds a code only.
 */
import { HostedConfigError } from "../hostedConfig";

/** Which cap was hit. UNVERIFIED_LIMIT is the smaller document-count allowance of an unverified account. */
export type WorkspaceLimitCode = "DOC_COUNT" | "DOC_SIZE" | "WORKSPACE_SIZE" | "UNVERIFIED_LIMIT";

export const WORKSPACE_LIMIT_CODES: readonly WorkspaceLimitCode[] = [
  "DOC_COUNT",
  "DOC_SIZE",
  "WORKSPACE_SIZE",
  "UNVERIFIED_LIMIT",
];

/** The validated configuration. */
export interface WorkspaceLimits {
  maxDocs: number;
  maxDocBytes: number;
  maxWorkspaceBytes: number;
  unverifiedMaxDocs: number;
}

/** What one store enforces. */
export interface WorkspaceQuota {
  maxDocs: number;
  maxDocBytes: number;
  maxTotalBytes: number;
  /** The code reported when the count cap is hit. */
  countLimit: "DOC_COUNT" | "UNVERIFIED_LIMIT";
}

const MIB = 1024 * 1024;

export const DEFAULT_WORKSPACE_LIMITS: Readonly<WorkspaceLimits> = Object.freeze({
  maxDocs: 200,
  maxDocBytes: 1 * MIB,
  maxWorkspaceBytes: 50 * MIB,
  unverifiedMaxDocs: 5,
});

/** Inclusive [min, max] for every setting. */
export const WORKSPACE_LIMIT_BOUNDS = Object.freeze({
  maxDocs: [1, 100_000],
  maxDocBytes: [10 * 1024, 32 * MIB],
  maxWorkspaceBytes: [1 * MIB, 10 * 1024 * MIB],
  unverifiedMaxDocs: [1, 1000],
} as const);

const ENV_NAMES = {
  maxDocs: "OMNI_MAX_DOCS",
  maxDocBytes: "OMNI_MAX_DOC_BYTES",
  maxWorkspaceBytes: "OMNI_MAX_WORKSPACE_BYTES",
  unverifiedMaxDocs: "OMNI_UNVERIFIED_MAX_DOCS",
} as const satisfies Record<keyof WorkspaceLimits, string>;

function parseBounded(value: string, [min, max]: readonly [number, number]): number | null {
  if (!/^\d+$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
}

/**
 * Reads the OMNI_* overrides. Unset or empty means the default. A value that is not a whole number
 * inside the bounds, or a per-document cap above the workspace cap, throws one HostedConfigError
 * that names the settings and never the values.
 */
export function resolveWorkspaceLimits(env: NodeJS.ProcessEnv = process.env): WorkspaceLimits {
  const limits: WorkspaceLimits = { ...DEFAULT_WORKSPACE_LIMITS };
  const bad: string[] = [];
  for (const key of Object.keys(ENV_NAMES) as (keyof WorkspaceLimits)[]) {
    const raw = (env[ENV_NAMES[key]] ?? "").trim();
    if (raw === "") continue;
    const n = parseBounded(raw, WORKSPACE_LIMIT_BOUNDS[key]);
    if (n === null) bad.push(ENV_NAMES[key]);
    else limits[key] = n;
  }
  if (bad.length === 0 && limits.maxDocBytes > limits.maxWorkspaceBytes) {
    bad.push(ENV_NAMES.maxDocBytes, ENV_NAMES.maxWorkspaceBytes);
  }
  if (bad.length > 0) throw new HostedConfigError(bad);
  return limits;
}

/** The quota one account's store enforces. An unverified account gets the smaller count allowance. */
export function quotaFor(limits: WorkspaceLimits, verified: boolean): WorkspaceQuota {
  const smaller = !verified && limits.unverifiedMaxDocs < limits.maxDocs;
  return {
    maxDocs: smaller ? limits.unverifiedMaxDocs : limits.maxDocs,
    maxDocBytes: limits.maxDocBytes,
    maxTotalBytes: limits.maxWorkspaceBytes,
    countLimit: smaller ? "UNVERIFIED_LIMIT" : "DOC_COUNT",
  };
}

/** Fixed, generic text. Never a count, a limit or a byte number. */
export const WORKSPACE_LIMIT_MESSAGE = "Workspace limit reached";

/** HTTP status for a refusal: 413 for a too-large document, 409 for the count and total caps. */
export function workspaceLimitStatus(limit: WorkspaceLimitCode): 409 | 413 {
  return limit === "DOC_SIZE" ? 413 : 409;
}
