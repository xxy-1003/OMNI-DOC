/**
 * T13.1: hosted-mode configuration and start-up checks.
 * Mock env objects and temporary directories only. Nothing here touches server/data.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  HostedConfigError,
  redactedHostedSummary,
  resolveHostedConfig,
  type HostedConfig,
} from "../../server/src/hostedConfig";
import { PROTECTED_DATA_DIR } from "./setup/protectedPaths";

let tmp: string;
let fakeProtected: string;
let root: string;

const SECRET = "s3cr3t-value-0123456789-abcdefghijklmnop";
const SMTP_PASSWORD = "smtp-password-VALUE-xyz";
const API_KEY = "api-key-VALUE-abc";

beforeAll(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "omni-hosted-test-"));
  fakeProtected = path.join(tmp, "repo", "server", "data");
  root = path.join(tmp, "hosted-root");
  mkdirSync(fakeProtected, { recursive: true });
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

const validEnv = (extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
  OMNI_MODE: "hosted",
  OMNI_DATA_DIR: root,
  OMNI_AUTH_SECRET: SECRET,
  PUBLIC_BASE_URL: "https://notes.example.org",
  OMNI_ALLOWED_ORIGINS: "https://notes.example.org, https://www.example.org",
  OMNI_EMAIL_PROVIDER: "smtp",
  OMNI_EMAIL_FROM: "no-reply@example.org",
  OMNI_SMTP_HOST: "smtp.example.org",
  OMNI_SMTP_USER: "mailer-user",
  OMNI_SMTP_PASSWORD: SMTP_PASSWORD,
  AI_DAILY_BUDGET_USD: "5",
  ...extra,
});

const resolve = (env: NodeJS.ProcessEnv) => resolveHostedConfig(env, { cwd: tmp, protectedDirs: [fakeProtected] });

function refusal(env: NodeJS.ProcessEnv): HostedConfigError {
  try {
    resolve(env);
  } catch (error) {
    expect(error).toBeInstanceOf(HostedConfigError);
    return error as HostedConfigError;
  }
  throw new Error("expected a refusal");
}

describe("local mode is unchanged", () => {
  it.each([{}, { OMNI_MODE: "local" }, { OMNI_MODE: " LOCAL " }])("needs nothing in %j", (env) => {
    expect(resolve(env)).toEqual({ mode: "local" });
  });

  it("rejects an unknown OMNI_MODE by name only", () => {
    expect(refusal({ OMNI_MODE: "cloud" }).settings).toEqual(["OMNI_MODE"]);
  });
});

describe("hosted mode: valid configuration", () => {
  it("returns a typed config with defaults and a closed public state", () => {
    const cfg = resolve(validEnv()) as HostedConfig;
    expect(cfg.mode).toBe("hosted");
    expect(cfg.dataRoot).toBe(root);
    expect(cfg.unverifiedTtlDays).toBe(7);
    expect(cfg.aiDailyBudgetUsd).toBe(5);
    expect(cfg.allowedOrigins).toEqual(["https://notes.example.org", "https://www.example.org"]);
    expect(cfg.publicAccess).toBe(false);
    expect(cfg.deleteInactiveDays).toBeUndefined();
  });

  it("opens public access only for exactly OMNI_PUBLIC_RELEASE=1", () => {
    expect((resolve(validEnv({ OMNI_PUBLIC_RELEASE: "1" })) as HostedConfig).publicAccess).toBe(true);
    for (const v of ["true", "0", "yes", "11", " ", "on"]) {
      expect((resolve(validEnv({ OMNI_PUBLIC_RELEASE: v })) as HostedConfig).publicAccess).toBe(false);
    }
  });

  it("accepts the api provider, a TTL and an inactivity window", () => {
    const cfg = resolve(
      validEnv({
        OMNI_EMAIL_PROVIDER: "api",
        OMNI_EMAIL_API_KEY: API_KEY,
        OMNI_UNVERIFIED_TTL_DAYS: "30",
        OMNI_DELETE_INACTIVE_DAYS: "365",
      })
    ) as HostedConfig;
    expect(cfg.emailProvider).toBe("api");
    expect(cfg.unverifiedTtlDays).toBe(30);
    expect(cfg.deleteInactiveDays).toBe(365);
  });

  it("allows http://localhost only with OMNI_ALLOW_INSECURE_LOCALHOST=1", () => {
    const env = { PUBLIC_BASE_URL: "http://localhost:5174", OMNI_ALLOWED_ORIGINS: "http://localhost:5174" };
    expect(refusal(validEnv(env)).settings).toEqual(["PUBLIC_BASE_URL", "OMNI_ALLOWED_ORIGINS"]);
    expect(resolve(validEnv({ ...env, OMNI_ALLOW_INSECURE_LOCALHOST: "1" })).mode).toBe("hosted");
    // Not a localhost host: still refused with the flag.
    expect(
      refusal(validEnv({ PUBLIC_BASE_URL: "http://example.org", OMNI_ALLOW_INSECURE_LOCALHOST: "1" })).settings
    ).toEqual(["PUBLIC_BASE_URL"]);
  });
});

describe("hosted mode: refusals name the setting only", () => {
  const cases: Array<[string, NodeJS.ProcessEnv, string[]]> = [
    ["missing data dir", { OMNI_DATA_DIR: undefined }, ["OMNI_DATA_DIR"]],
    ["blank data dir", { OMNI_DATA_DIR: "  " }, ["OMNI_DATA_DIR"]],
    ["missing secret", { OMNI_AUTH_SECRET: undefined }, ["OMNI_AUTH_SECRET"]],
    ["short secret", { OMNI_AUTH_SECRET: "x".repeat(31) }, ["OMNI_AUTH_SECRET"]],
    ["missing base url", { PUBLIC_BASE_URL: undefined }, ["PUBLIC_BASE_URL"]],
    ["http base url", { PUBLIC_BASE_URL: "http://notes.example.org" }, ["PUBLIC_BASE_URL"]],
    ["garbage base url", { PUBLIC_BASE_URL: "not a url" }, ["PUBLIC_BASE_URL"]],
    ["base url with credentials", { PUBLIC_BASE_URL: "https://u:p@example.org" }, ["PUBLIC_BASE_URL"]],
    ["missing origins", { OMNI_ALLOWED_ORIGINS: undefined }, ["OMNI_ALLOWED_ORIGINS"]],
    ["empty origins", { OMNI_ALLOWED_ORIGINS: " , " }, ["OMNI_ALLOWED_ORIGINS"]],
    ["wildcard origin", { OMNI_ALLOWED_ORIGINS: "*" }, ["OMNI_ALLOWED_ORIGINS"]],
    ["wildcard subdomain", { OMNI_ALLOWED_ORIGINS: "https://*.example.org" }, ["OMNI_ALLOWED_ORIGINS"]],
    ["origin with a path", { OMNI_ALLOWED_ORIGINS: "https://example.org/app" }, ["OMNI_ALLOWED_ORIGINS"]],
    ["origin with trailing slash", { OMNI_ALLOWED_ORIGINS: "https://example.org/" }, ["OMNI_ALLOWED_ORIGINS"]],
    ["one bad origin in a list", { OMNI_ALLOWED_ORIGINS: "https://a.example.org,nope" }, ["OMNI_ALLOWED_ORIGINS"]],
    ["missing provider", { OMNI_EMAIL_PROVIDER: undefined }, ["OMNI_EMAIL_PROVIDER"]],
    ["unknown provider", { OMNI_EMAIL_PROVIDER: "carrier-pigeon" }, ["OMNI_EMAIL_PROVIDER"]],
    ["file outbox provider", { OMNI_EMAIL_PROVIDER: "file" }, ["OMNI_EMAIL_PROVIDER"]],
    ["missing smtp credential", { OMNI_SMTP_PASSWORD: undefined }, ["OMNI_SMTP_PASSWORD"]],
    ["missing api credential", { OMNI_EMAIL_PROVIDER: "api" }, ["OMNI_EMAIL_API_KEY"]],
    ["missing from", { OMNI_EMAIL_FROM: undefined }, ["OMNI_EMAIL_FROM"]],
    ["bad from", { OMNI_EMAIL_FROM: "not-an-address" }, ["OMNI_EMAIL_FROM"]],
    ["ttl zero", { OMNI_UNVERIFIED_TTL_DAYS: "0" }, ["OMNI_UNVERIFIED_TTL_DAYS"]],
    ["ttl 31", { OMNI_UNVERIFIED_TTL_DAYS: "31" }, ["OMNI_UNVERIFIED_TTL_DAYS"]],
    ["ttl fraction", { OMNI_UNVERIFIED_TTL_DAYS: "2.5" }, ["OMNI_UNVERIFIED_TTL_DAYS"]],
    ["ttl text", { OMNI_UNVERIFIED_TTL_DAYS: "week" }, ["OMNI_UNVERIFIED_TTL_DAYS"]],
    ["missing budget", { AI_DAILY_BUDGET_USD: undefined }, ["AI_DAILY_BUDGET_USD"]],
    ["zero budget", { AI_DAILY_BUDGET_USD: "0" }, ["AI_DAILY_BUDGET_USD"]],
    ["negative budget", { AI_DAILY_BUDGET_USD: "-1" }, ["AI_DAILY_BUDGET_USD"]],
    ["text budget", { AI_DAILY_BUDGET_USD: "lots" }, ["AI_DAILY_BUDGET_USD"]],
    ["bad inactivity days", { OMNI_DELETE_INACTIVE_DAYS: "soon" }, ["OMNI_DELETE_INACTIVE_DAYS"]],
    ["zero inactivity days", { OMNI_DELETE_INACTIVE_DAYS: "0" }, ["OMNI_DELETE_INACTIVE_DAYS"]],
  ];

  it.each(cases)("%s", (_name, override, settings) => {
    const env = validEnv();
    for (const [k, v] of Object.entries(override)) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }
    const error = refusal(env);
    expect(error.settings).toEqual(settings);
    expect(error.message).toContain(settings[0]);
  });

  it("reports several problems together", () => {
    const error = refusal({ OMNI_MODE: "hosted" });
    expect(error.settings).toEqual(
      expect.arrayContaining([
        "OMNI_DATA_DIR",
        "OMNI_AUTH_SECRET",
        "PUBLIC_BASE_URL",
        "OMNI_ALLOWED_ORIGINS",
        "OMNI_EMAIL_PROVIDER",
        "OMNI_EMAIL_FROM",
        "AI_DAILY_BUDGET_USD",
      ])
    );
  });
});

describe("hosted data root vs the protected directory", () => {
  it.each([
    ["the protected directory itself", () => fakeProtected],
    ["inside it", () => path.join(fakeProtected, "hosted")],
    ["via ..", () => path.join(tmp, "a", "b", "..", "..", "repo", "server", "data", "x")],
    ["with a trailing separator", () => fakeProtected + path.sep],
  ])("refuses %s", (_name, dir) => {
    const error = refusal(validEnv({ OMNI_DATA_DIR: dir() }));
    expect(error.settings).toEqual(["OMNI_DATA_DIR"]);
    expect(error.message).not.toContain(tmp);
    expect(error.message).not.toMatch(/protected data directory/);
  });

  it("refuses a relative path that resolves into it", () => {
    expect(refusal(validEnv({ OMNI_DATA_DIR: path.join("repo", "server", "data") })).settings).toEqual([
      "OMNI_DATA_DIR",
    ]);
  });

  it("accepts a sibling with a shared prefix", () => {
    expect(resolve(validEnv({ OMNI_DATA_DIR: fakeProtected + "-hosted" })).mode).toBe("hosted");
  });

  it("refuses a link that points into the protected directory", () => {
    const link = path.join(tmp, "link-to-protected");
    try {
      symlinkSync(fakeProtected, link, process.platform === "win32" ? "junction" : "dir");
    } catch (error) {
      console.warn(`link test skipped: ${(error as Error).message}`);
      return;
    }
    expect(refusal(validEnv({ OMNI_DATA_DIR: link })).settings).toEqual(["OMNI_DATA_DIR"]);
  });

  it("knows the real protected directory by default, without touching it", () => {
    const env = validEnv({ OMNI_DATA_DIR: path.join(PROTECTED_DATA_DIR, "hosted") });
    expect(() => resolveHostedConfig(env)).toThrow(HostedConfigError);
  });
});

describe("redaction", () => {
  it("keeps secrets, credentials, emails, URLs and paths out of the summary", () => {
    const cfg = resolve(validEnv({ OMNI_PUBLIC_RELEASE: "1", OMNI_DELETE_INACTIVE_DAYS: "90" }));
    const summary = JSON.stringify(redactedHostedSummary(cfg));
    for (const secret of [SECRET, SMTP_PASSWORD, "mailer-user", "smtp.example.org", "no-reply@example.org", "example.org", tmp, root]) {
      expect(summary).not.toContain(secret);
    }
    expect(JSON.parse(summary)).toMatchObject({
      mode: "hosted",
      dataRoot: "hosted",
      publicAccess: true,
      deleteInactiveEnabled: true,
      allowedOriginCount: 2,
    });
    expect(redactedHostedSummary({ mode: "local" })).toEqual({ mode: "local" });
  });

  it("keeps values out of every refusal message", () => {
    const env = validEnv({
      OMNI_AUTH_SECRET: "short-secret-VALUE",
      PUBLIC_BASE_URL: "http://leaky.example.net",
      OMNI_EMAIL_FROM: "bad-from-VALUE",
      OMNI_ALLOWED_ORIGINS: "*",
      AI_DAILY_BUDGET_USD: "-77.5",
      OMNI_DATA_DIR: path.join(fakeProtected, "inner"),
    });
    const error = refusal(env);
    for (const value of ["short-secret-VALUE", "leaky.example.net", "bad-from-VALUE", "77.5", SMTP_PASSWORD, tmp]) {
      expect(error.message).not.toContain(value);
    }
    expect(error.settings.length).toBeGreaterThanOrEqual(6);
  });
});
