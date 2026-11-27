/**
 * Server data configuration and the sandbox safety guard.
 *
 * - OMNI_DATA_DIR  data root. Documents live in <root>/documents and, from
 *                  phase 1 on, snapshots in <root>/history.
 *                  Default: <cwd>/data (unchanged from before this setting existed).
 * - PORT           listening port. Default 3001.
 * - OMNI_SANDBOX   "1" or "true": sandbox mode. The data root MUST then be set
 *                  explicitly and MUST NOT be the protected default directory
 *                  (<repo>/server/data) or lie inside it.
 *
 * The protected-directory check compares paths only. It does not read, list or
 * stat the protected directory, so a refused configuration never touches it.
 * A path that is not inside the protected directory by name is additionally
 * resolved through symlinks, to catch a link that points into it.
 */
import { realpathSync } from "node:fs";
import path from "node:path";

export const DEFAULT_PORT = 3001;

export class DataRootError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DataRootError";
  }
}

export type DataConfig = {
  root: string;
  documentsDir: string;
  historyDir: string;
  sandbox: boolean;
  port: number;
  label: "sandbox" | "default";
};

export type ResolveOptions = {
  /** Working directory used for the default root. Defaults to process.cwd(). */
  cwd?: string;
  /** Directories that sandbox and test mode must never use. Defaults to <repo>/server/data. */
  protectedDirs?: string[];
};

const isWindows = process.platform === "win32";

/** Lexical normal form used for comparisons (absolute, no trailing separator, case-folded on Windows). */
function normalize(p: string): string {
  let out = path.resolve(p);
  while (out.length > 1 && (out.endsWith("\\") || out.endsWith("/")) && path.parse(out).root !== out) {
    out = out.slice(0, -1);
  }
  return isWindows ? out.toLowerCase() : out;
}

function isSameOrInside(candidate: string, parent: string): boolean {
  const c = normalize(candidate);
  const p = normalize(parent);
  return c === p || c.startsWith(p.endsWith(path.sep) ? p : p + path.sep);
}

/** realpath that tolerates a path that does not exist yet: resolves the deepest existing ancestor. */
function realpathLoose(p: string): string {
  const absolute = path.resolve(p);
  try {
    return realpathSync.native(absolute);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    const parent = path.dirname(absolute);
    if ((code === "ENOENT" || code === "ENOTDIR") && parent !== absolute) {
      return path.join(realpathLoose(parent), path.basename(absolute));
    }
    return absolute;
  }
}

export function defaultProtectedDirs(cwd: string = process.cwd()): string[] {
  const dirs: string[] = [];
  // server/src/config.ts -> server/data
  if (typeof __dirname === "string") dirs.push(path.resolve(__dirname, "..", "data"));
  dirs.push(path.resolve(cwd, "data"));
  dirs.push(path.resolve(cwd, "server", "data"));
  const seen = new Set<string>();
  return dirs.filter((d) => {
    const key = normalize(d);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Throws DataRootError if any given path is, or lies inside, a protected directory. */
export function assertNotProtected(paths: readonly string[], protectedDirs: readonly string[]): void {
  for (const candidate of paths) {
    // 1. Lexical check first: no file-system call is made for a protected path.
    for (const dir of protectedDirs) {
      if (isSameOrInside(candidate, dir)) {
        throw new DataRootError(
          `Refusing to use "${candidate}": it is inside the protected data directory. ` +
            "Set OMNI_DATA_DIR to a separate sandbox directory."
        );
      }
    }
  }
  // The protected directory in canonical form (short names, casing, links in its
  // parents resolved), built from its PARENT so the directory itself is never touched.
  const canonicalProtected = protectedDirs.map((dir) =>
    path.join(realpathLoose(path.dirname(path.resolve(dir))), path.basename(dir))
  );
  for (const candidate of paths) {
    // 2. Resolve links (only reached for paths that are not protected by name).
    const real = realpathLoose(candidate);
    for (const dir of [...protectedDirs, ...canonicalProtected]) {
      if (isSameOrInside(real, dir)) {
        throw new DataRootError(
          `Refusing to use "${candidate}": it resolves into the protected data directory.`
        );
      }
    }
  }
}

function parsePort(value: string | undefined): number {
  if (value === undefined || value.trim() === "") return DEFAULT_PORT;
  const text = value.trim();
  const port = Number(text);
  if (!/^\d+$/.test(text) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new DataRootError(`Invalid PORT "${value}". Use a whole number from 1 to 65535.`);
  }
  return port;
}

export function isSandboxEnv(env: NodeJS.ProcessEnv): boolean {
  return /^(1|true)$/i.test((env.OMNI_SANDBOX ?? "").trim());
}

export function resolveDataConfig(
  env: NodeJS.ProcessEnv = process.env,
  options: ResolveOptions = {}
): DataConfig {
  const cwd = options.cwd ?? process.cwd();
  const sandbox = isSandboxEnv(env);
  const explicit = (env.OMNI_DATA_DIR ?? "").trim();

  if (sandbox && explicit === "") {
    throw new DataRootError(
      "OMNI_SANDBOX is set but OMNI_DATA_DIR is not. Sandbox mode requires an explicit data directory."
    );
  }

  const root = explicit !== "" ? path.resolve(cwd, explicit) : path.join(cwd, "data");
  const config: DataConfig = {
    root,
    documentsDir: path.join(root, "documents"),
    historyDir: path.join(root, "history"),
    sandbox,
    port: parsePort(env.PORT),
    label: sandbox ? "sandbox" : "default",
  };

  if (sandbox) {
    const protectedDirs = options.protectedDirs ?? defaultProtectedDirs(cwd);
    assertNotProtected([config.root, config.documentsDir, config.historyDir], protectedDirs);
  }
  return config;
}

/**
 * Provisional gateway settings (design §16.2).
 *
 * - OMNI_MODE               "local" (default) or "hosted".
 * - AI_ENABLED              kill switch. Default on in local mode, off in hosted mode.
 * - AI_DAILY_BUDGET_USD     daily spend ceiling. Optional locally (no ceiling), required in hosted mode.
 * - OMNI_PUBLIC_RELEASE     exactly "1" opens the hosted release. Off by default. Hosted mode without it
 *                           still starts, in the CLOSED state: kill switch on, AI unavailable, no provider
 *                           calls (and registration closed, see hostedConfig). This is the only release
 *                           flag; the former PUBLIC_RELEASE_APPROVED is gone and ignored. No effect in local mode.
 * Defaults leave local behaviour unchanged. Nothing here reads the file system.
 */
export type OmniMode = "local" | "hosted";

export type GatewayConfig = {
  mode: OmniMode;
  aiEnabled: boolean;
  /** Undefined means "no ceiling" and is only possible in local mode. */
  dailyBudgetUsd: number | undefined;
  publicReleaseApproved: boolean;
};

export class GatewayConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GatewayConfigError";
  }
}

function parseFlag(value: string | undefined, fallback: boolean, name: string): boolean {
  const text = (value ?? "").trim().toLowerCase();
  if (text === "") return fallback;
  if (text === "1" || text === "true") return true;
  if (text === "0" || text === "false") return false;
  throw new GatewayConfigError(`Invalid ${name}. Use 1, true, 0 or false.`);
}

export function resolveGatewayConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  const modeText = (env.OMNI_MODE ?? "").trim().toLowerCase();
  if (modeText !== "" && modeText !== "local" && modeText !== "hosted") {
    throw new GatewayConfigError('Invalid OMNI_MODE. Use "local" or "hosted".');
  }
  const mode: OmniMode = modeText === "hosted" ? "hosted" : "local";

  const budgetText = (env.AI_DAILY_BUDGET_USD ?? "").trim();
  let dailyBudgetUsd: number | undefined;
  if (budgetText !== "") {
    const value = Number(budgetText);
    if (!Number.isFinite(value) || value <= 0) {
      throw new GatewayConfigError("Invalid AI_DAILY_BUDGET_USD. Use a number greater than zero.");
    }
    dailyBudgetUsd = value;
  }

  let aiEnabled = parseFlag(env.AI_ENABLED, mode === "local", "AI_ENABLED");
  // One flag only: OMNI_PUBLIC_RELEASE, exactly "1" (same rule as HostedConfig.publicAccess).
  // It has no effect in local mode.
  const publicReleaseApproved = mode === "hosted" && (env.OMNI_PUBLIC_RELEASE ?? "").trim() === "1";

  if (mode === "hosted") {
    if (dailyBudgetUsd === undefined) {
      throw new GatewayConfigError("Hosted mode needs an explicit AI_DAILY_BUDGET_USD. Refusing to start.");
    }
    // Closed state: without the release flag the server starts, but the kill switch is on
    // (AI unavailable, no provider calls) whatever AI_ENABLED says.
    if (!publicReleaseApproved) aiEnabled = false;
  }
  return { mode, aiEnabled, dailyBudgetUsd, publicReleaseApproved };
}

/** Body of GET /api/health. Reports the mode and a label, never a file-system path. */
export function healthPayload(config: DataConfig) {
  return {
    success: true,
    message: "OMNI backend is healthy!",
    sandbox: config.sandbox,
    dataRoot: config.label,
    port: config.port,
  };
}

let cached: DataConfig | null = null;

/** Resolved once per process. Throws on an unsafe sandbox configuration. */
export function getDataConfig(): DataConfig {
  if (!cached) cached = resolveDataConfig();
  return cached;
}

/** Test helper. */
export function resetDataConfigForTests(): void {
  cached = null;
}
