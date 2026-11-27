/**
 * Phase 0 (T0.1, T0.2): data-root configuration and the sandbox guard.
 * All paths are temporary or fictional. Nothing here touches server/data.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  DEFAULT_PORT,
  DataRootError,
  defaultProtectedDirs,
  healthPayload,
  isSandboxEnv,
  resolveDataConfig,
} from "../../server/src/config";
import { PROTECTED_DATA_DIR } from "./setup/protectedPaths";

let tmp: string;
let fakeProtected: string;

beforeAll(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "omni-config-test-"));
  fakeProtected = path.join(tmp, "repo", "server", "data");
  mkdirSync(fakeProtected, { recursive: true });
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

const sandboxEnv = (dir: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
  OMNI_SANDBOX: "1",
  OMNI_DATA_DIR: dir,
  ...extra,
});

describe("defaults are unchanged (T0.1)", () => {
  it("uses <cwd>/data and port 3001 when nothing is configured", () => {
    const cfg = resolveDataConfig({}, { cwd: tmp, protectedDirs: [fakeProtected] });
    expect(cfg.root).toBe(path.join(tmp, "data"));
    expect(cfg.documentsDir).toBe(path.join(tmp, "data", "documents"));
    expect(cfg.historyDir).toBe(path.join(tmp, "data", "history"));
    expect(cfg.port).toBe(DEFAULT_PORT);
    expect(DEFAULT_PORT).toBe(3001);
    expect(cfg.sandbox).toBe(false);
    expect(cfg.label).toBe("default");
  });

  it("does not apply the sandbox guard outside sandbox mode", () => {
    // The default location must keep working exactly as before.
    const cfg = resolveDataConfig({}, { cwd: path.join(tmp, "repo", "server"), protectedDirs: [fakeProtected] });
    expect(cfg.documentsDir).toBe(path.join(fakeProtected, "documents"));
  });

  it("honours OMNI_DATA_DIR (absolute and relative) and PORT", () => {
    const abs = resolveDataConfig({ OMNI_DATA_DIR: path.join(tmp, "elsewhere"), PORT: "3555" }, { cwd: tmp });
    expect(abs.root).toBe(path.join(tmp, "elsewhere"));
    expect(abs.port).toBe(3555);
    const rel = resolveDataConfig({ OMNI_DATA_DIR: "rel-data" }, { cwd: tmp });
    expect(rel.root).toBe(path.join(tmp, "rel-data"));
  });

  it.each(["abc", "0", "70000", "3001x", "-5", "30.5"])("rejects invalid PORT %s", (bad) => {
    expect(() => resolveDataConfig({ PORT: bad }, { cwd: tmp })).toThrow(DataRootError);
  });

  it("treats a blank PORT as the default", () => {
    expect(resolveDataConfig({ PORT: "  " }, { cwd: tmp }).port).toBe(3001);
  });

  it("recognises sandbox flags", () => {
    expect(isSandboxEnv({ OMNI_SANDBOX: "1" })).toBe(true);
    expect(isSandboxEnv({ OMNI_SANDBOX: "true" })).toBe(true);
    expect(isSandboxEnv({ OMNI_SANDBOX: "TRUE" })).toBe(true);
    expect(isSandboxEnv({ OMNI_SANDBOX: "0" })).toBe(false);
    expect(isSandboxEnv({})).toBe(false);
  });
});

describe("sandbox guard (T0.2)", () => {
  it("accepts a separate temporary root", () => {
    const root = path.join(tmp, "sandbox-data");
    const cfg = resolveDataConfig(sandboxEnv(root, { PORT: "3101" }), { cwd: tmp, protectedDirs: [fakeProtected] });
    expect(cfg.sandbox).toBe(true);
    expect(cfg.label).toBe("sandbox");
    expect(cfg.port).toBe(3101);
    expect(cfg.documentsDir).toBe(path.join(root, "documents"));
  });

  it.each([undefined, "", "   "])("requires an explicit OMNI_DATA_DIR in sandbox mode (%j)", (value) => {
    const env: NodeJS.ProcessEnv = { OMNI_SANDBOX: "1" };
    if (value !== undefined) env.OMNI_DATA_DIR = value;
    expect(() => resolveDataConfig(env, { cwd: tmp, protectedDirs: [fakeProtected] })).toThrow(/explicit data directory/);
  });

  it("refuses the protected directory itself, its children and trailing separators", () => {
    for (const dir of [
      fakeProtected,
      path.join(fakeProtected, "documents"),
      path.join(fakeProtected, "history"),
      path.join(fakeProtected, "deeper", "still"),
      fakeProtected + path.sep,
    ]) {
      expect(() => resolveDataConfig(sandboxEnv(dir), { cwd: tmp, protectedDirs: [fakeProtected] })).toThrow(
        /protected data directory/
      );
    }
  });

  it("refuses a path that reaches the protected directory through ..", () => {
    const sneaky = path.join(tmp, "a", "b", "..", "..", "repo", "server", "data");
    expect(() => resolveDataConfig(sandboxEnv(sneaky), { cwd: tmp, protectedDirs: [fakeProtected] })).toThrow(
      /protected data directory/
    );
  });

  it("refuses a relative path that resolves into the protected directory", () => {
    expect(() =>
      resolveDataConfig(sandboxEnv(path.join("repo", "server", "data")), { cwd: tmp, protectedDirs: [fakeProtected] })
    ).toThrow(/protected data directory/);
  });

  it.runIf(process.platform === "win32")("compares case-insensitively on Windows", () => {
    expect(() =>
      resolveDataConfig(sandboxEnv(fakeProtected.toUpperCase()), { cwd: tmp, protectedDirs: [fakeProtected] })
    ).toThrow(/protected data directory/);
  });

  it("does not treat a sibling with a shared prefix as protected", () => {
    const sibling = fakeProtected + "-sandbox";
    expect(() => resolveDataConfig(sandboxEnv(sibling), { cwd: tmp, protectedDirs: [fakeProtected] })).not.toThrow();
  });

  it("refuses a link that points into the protected directory", () => {
    const link = path.join(tmp, "link-to-protected");
    try {
      symlinkSync(fakeProtected, link, process.platform === "win32" ? "junction" : "dir");
    } catch (error) {
      // Creating links can be disallowed; the lexical tests above still cover the guard.
      console.warn(`link test skipped: ${(error as Error).message}`);
      return;
    }
    expect(() => resolveDataConfig(sandboxEnv(link), { cwd: tmp, protectedDirs: [fakeProtected] })).toThrow(
      /resolves into the protected data directory/
    );
  });

  it("knows the real protected directory by default, without touching it", () => {
    // Pure path comparison: the guard test file's own file-system guard would throw if this read the folder.
    const dirs = defaultProtectedDirs();
    expect(dirs.map((d) => d.toLowerCase())).toContain(PROTECTED_DATA_DIR.toLowerCase());
    expect(() => resolveDataConfig(sandboxEnv(PROTECTED_DATA_DIR))).toThrow(/protected data directory/);
    expect(() => resolveDataConfig(sandboxEnv(path.join(PROTECTED_DATA_DIR, "documents")))).toThrow(
      /protected data directory/
    );
  });
});

describe("health payload (T0.3)", () => {
  it("reports mode, label and port, never a path", () => {
    const cfg = resolveDataConfig(sandboxEnv(path.join(tmp, "sandbox-data"), { PORT: "3101" }), {
      cwd: tmp,
      protectedDirs: [fakeProtected],
    });
    const payload = healthPayload(cfg);
    expect(payload).toEqual({
      success: true,
      message: "OMNI backend is healthy!",
      sandbox: true,
      dataRoot: "sandbox",
      port: 3101,
    });
    expect(JSON.stringify(payload)).not.toContain(tmp);
  });

  it("reports a non-sandbox server as such", () => {
    const payload = healthPayload(resolveDataConfig({}, { cwd: tmp }));
    expect(payload.sandbox).toBe(false);
    expect(payload.dataRoot).toBe("default");
    expect(payload.port).toBe(3001);
  });
});
