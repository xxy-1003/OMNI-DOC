/**
 * Hosted-mode configuration and start-up checks (design 16.2, NR15).
 *
 * OMNI_MODE=local (default) returns { mode: "local" } and reads nothing else, so
 * local and sandbox behaviour is unchanged and needs no new environment.
 *
 * OMNI_MODE=hosted validates every required setting and throws one
 * HostedConfigError that names the offending settings only. It never contains a
 * setting's value, a secret, an email address or a path. Credentials of the email
 * provider are checked for presence by variable NAME and are never read into the
 * config, a log line or an error.
 *
 * The auth routes that use this config come in T13.17 and later. Until then a
 * hosted start only validates the configuration and refuses to start when it is
 * unsafe.
 *
 * Settings (hosted mode):
 *   OMNI_DATA_DIR                 hosted root. Must not be, or lie inside, a protected dir
 *                                 (<repo>/server/data and the guard's other protected dirs).
 *   OMNI_AUTH_SECRET              at least 32 characters.
 *   PUBLIC_BASE_URL               https URL (http://localhost only with OMNI_ALLOW_INSECURE_LOCALHOST=1).
 *   OMNI_ALLOWED_ORIGINS          comma separated explicit origins, no "*".
 *   OMNI_EMAIL_PROVIDER           "smtp" or "api" ("file" is refused in hosted mode).
 *   OMNI_EMAIL_FROM               sender address.
 *   OMNI_UNVERIFIED_TTL_DAYS      integer 1..30, default 7.
 *   AI_DAILY_BUDGET_USD           explicit positive number.
 *   OMNI_PUBLIC_RELEASE           exactly "1" opens public registration. Anything else: closed.
 *   OMNI_DELETE_INACTIVE_DAYS     optional positive integer.
 *   OMNI_TRUST_PROXY              optional: 0/false (default), hop count 1..10, or "loopback". The reverse
 *                                 proxy must overwrite X-Forwarded-For. Hosted only.
 */
import path from "node:path";
import { assertNotProtected, defaultProtectedDirs } from "./config";

export const MIN_AUTH_SECRET_LENGTH = 32;
export const DEFAULT_UNVERIFIED_TTL_DAYS = 7;
export const EMAIL_PROVIDERS = ["smtp", "api"] as const;
export type EmailProvider = (typeof EMAIL_PROVIDERS)[number];

/** Environment variable names whose presence is required per provider. Values are never read. */
export const EMAIL_CREDENTIAL_VARS: Record<EmailProvider, readonly string[]> = {
  smtp: ["OMNI_SMTP_HOST", "OMNI_SMTP_USER", "OMNI_SMTP_PASSWORD"],
  api: ["OMNI_EMAIL_API_KEY"],
};

export class HostedConfigError extends Error {
  /** Names of the offending settings. Never values. */
  readonly settings: readonly string[];
  constructor(settings: readonly string[]) {
    super(`Hosted mode refused to start. Check these settings: ${settings.join(", ")}.`);
    this.name = "HostedConfigError";
    this.settings = settings;
  }
}

export type LocalModeConfig = { mode: "local" };

export type HostedConfig = {
  mode: "hosted";
  /** Resolved hosted root. Do not log. */
  dataRoot: string;
  /** Session and token signing secret. Do not log. */
  authSecret: string;
  publicBaseUrl: string;
  allowedOrigins: readonly string[];
  emailProvider: EmailProvider;
  emailFrom: string;
  unverifiedTtlDays: number;
  aiDailyBudgetUsd: number;
  /** False unless OMNI_PUBLIC_RELEASE is exactly "1". Public registration stays closed. */
  publicAccess: boolean;
  /** Undefined when auto-delete of inactive accounts is off. */
  deleteInactiveDays: number | undefined;
  allowInsecureLocalhost: boolean;
  /** Express "trust proxy" value. false (default) means req.ip is the socket address. */
  trustProxy: TrustProxySetting;
};

export type TrustProxySetting = false | number | "loopback";

/**
 * OMNI_TRUST_PROXY: unset, "", "0" or "false" -> false; a whole number 1..10 -> that many hops;
 * "loopback" -> only a proxy on the loopback address. Anything else -> null (invalid).
 * req.ip then honours X-Forwarded-For only behind that proxy, which MUST overwrite the header
 * (not append to a client-supplied one).
 */
export function parseTrustProxy(value: string | undefined): TrustProxySetting | null {
  const v = (value ?? "").trim().toLowerCase();
  if (v === "" || v === "0" || v === "false") return false;
  if (v === "loopback") return "loopback";
  if (/^\d+$/.test(v)) {
    const n = Number(v);
    return n >= 1 && n <= 10 ? n : null;
  }
  return null;
}

export type OmniRuntimeConfig = LocalModeConfig | HostedConfig;

export type HostedConfigOptions = {
  cwd?: string;
  /** Directories the hosted root must not be or lie inside. Defaults to the sandbox guard's list. */
  protectedDirs?: string[];
};

const EMAIL_RE = /^[^\s@<>()",;:\\]+@[^\s@<>()",;:\\]+\.[^\s@<>()",;:\\]+$/;

const text = (value: string | undefined): string => (value ?? "").trim();

function isLocalhostHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function validBaseUrl(value: string, allowInsecureLocalhost: boolean): boolean {
  const url = parseUrl(value);
  if (!url || url.username !== "" || url.password !== "") return false;
  if (url.protocol === "https:") return url.hostname !== "";
  return allowInsecureLocalhost && url.protocol === "http:" && isLocalhostHost(url.hostname);
}

function validOrigin(value: string, allowInsecureLocalhost: boolean): boolean {
  if (value.includes("*")) return false;
  const url = parseUrl(value);
  if (!url || url.origin === "null" || url.origin !== value) return false;
  if (url.protocol === "https:") return true;
  return allowInsecureLocalhost && url.protocol === "http:" && isLocalhostHost(url.hostname);
}

function parseIntInRange(value: string, min: number, max: number): number | null {
  if (!/^\d+$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
}

export function resolveHostedConfig(
  env: NodeJS.ProcessEnv = process.env,
  options: HostedConfigOptions = {}
): OmniRuntimeConfig {
  const modeText = text(env.OMNI_MODE).toLowerCase();
  if (modeText === "" || modeText === "local") return { mode: "local" };
  if (modeText !== "hosted") throw new HostedConfigError(["OMNI_MODE"]);

  const bad: string[] = [];
  const insecure = text(env.OMNI_ALLOW_INSECURE_LOCALHOST) === "1";

  // Data root: explicit, and never a protected directory (same logic as the sandbox guard).
  let dataRoot = "";
  const dataDir = text(env.OMNI_DATA_DIR);
  if (dataDir === "") {
    bad.push("OMNI_DATA_DIR");
  } else {
    const cwd = options.cwd ?? process.cwd();
    dataRoot = path.resolve(cwd, dataDir);
    try {
      assertNotProtected(
        [dataRoot, path.join(dataRoot, "documents"), path.join(dataRoot, "history")],
        options.protectedDirs ?? defaultProtectedDirs(cwd)
      );
    } catch {
      // The guard's message contains the path. Only the setting name is reported.
      bad.push("OMNI_DATA_DIR");
    }
  }

  const authSecret = env.OMNI_AUTH_SECRET ?? "";
  if (authSecret.length < MIN_AUTH_SECRET_LENGTH) bad.push("OMNI_AUTH_SECRET");

  const publicBaseUrl = text(env.PUBLIC_BASE_URL);
  if (!validBaseUrl(publicBaseUrl, insecure)) bad.push("PUBLIC_BASE_URL");

  const origins = text(env.OMNI_ALLOWED_ORIGINS)
    .split(",")
    .map((o) => o.trim())
    .filter((o) => o !== "");
  if (origins.length === 0 || !origins.every((o) => validOrigin(o, insecure))) bad.push("OMNI_ALLOWED_ORIGINS");

  const providerText = text(env.OMNI_EMAIL_PROVIDER).toLowerCase();
  const provider = (EMAIL_PROVIDERS as readonly string[]).includes(providerText)
    ? (providerText as EmailProvider)
    : undefined;
  if (!provider) {
    bad.push("OMNI_EMAIL_PROVIDER");
  } else {
    for (const name of EMAIL_CREDENTIAL_VARS[provider]) {
      if (text(env[name]) === "") bad.push(name);
    }
  }
  const emailFrom = text(env.OMNI_EMAIL_FROM);
  if (!EMAIL_RE.test(emailFrom)) bad.push("OMNI_EMAIL_FROM");

  let unverifiedTtlDays = DEFAULT_UNVERIFIED_TTL_DAYS;
  if (text(env.OMNI_UNVERIFIED_TTL_DAYS) !== "") {
    const n = parseIntInRange(text(env.OMNI_UNVERIFIED_TTL_DAYS), 1, 30);
    if (n === null) bad.push("OMNI_UNVERIFIED_TTL_DAYS");
    else unverifiedTtlDays = n;
  }

  const budgetText = text(env.AI_DAILY_BUDGET_USD);
  const budget = budgetText === "" ? NaN : Number(budgetText);
  if (!Number.isFinite(budget) || budget <= 0) bad.push("AI_DAILY_BUDGET_USD");

  let deleteInactiveDays: number | undefined;
  if (text(env.OMNI_DELETE_INACTIVE_DAYS) !== "") {
    const n = parseIntInRange(text(env.OMNI_DELETE_INACTIVE_DAYS), 1, 36500);
    if (n === null) bad.push("OMNI_DELETE_INACTIVE_DAYS");
    else deleteInactiveDays = n;
  }

  const trustProxy = parseTrustProxy(env.OMNI_TRUST_PROXY);
  if (trustProxy === null) bad.push("OMNI_TRUST_PROXY");

  if (bad.length > 0) throw new HostedConfigError([...new Set(bad)]);

  return {
    mode: "hosted",
    dataRoot,
    authSecret,
    publicBaseUrl,
    allowedOrigins: origins,
    emailProvider: provider as EmailProvider,
    emailFrom,
    unverifiedTtlDays,
    aiDailyBudgetUsd: budget,
    publicAccess: text(env.OMNI_PUBLIC_RELEASE) === "1",
    deleteInactiveDays,
    allowInsecureLocalhost: insecure,
    trustProxy: trustProxy as TrustProxySetting,
  };
}

/** Log-safe summary: booleans, counts and names only. No secret, email, URL or path. */
export function redactedHostedSummary(config: OmniRuntimeConfig): Record<string, string | number | boolean> {
  if (config.mode === "local") return { mode: "local" };
  return {
    mode: "hosted",
    dataRoot: "hosted",
    authSecretConfigured: true,
    publicBaseUrlConfigured: true,
    allowedOriginCount: config.allowedOrigins.length,
    emailProvider: config.emailProvider,
    emailFromConfigured: true,
    unverifiedTtlDays: config.unverifiedTtlDays,
    aiBudgetConfigured: true,
    publicAccess: config.publicAccess,
    registration: config.publicAccess ? "open" : "closed",
    deleteInactiveEnabled: config.deleteInactiveDays !== undefined,
    insecureLocalhost: config.allowInsecureLocalhost,
    trustProxy: String(config.trustProxy),
  };
}
