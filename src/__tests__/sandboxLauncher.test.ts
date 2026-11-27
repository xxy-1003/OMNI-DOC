/**
 * Phase 0 (T0.5): the sandbox launcher (scripts/sandbox.mjs).
 *
 * Pure functions are imported and exercised directly. The command-line behaviour
 * runs the script as a child process against temporary directories only.
 * Refusals of the protected directory happen before any file-system call, so the
 * real directory is never read, listed or written.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OmniDocumentSchema } from "@shared/document";
import {
  DEFAULT_ROOT,
  PROTECTED_DIR,
  PROTECTED_IDS,
  REAL_SERVER_PORT,
  SERVER_PORT,
  assertSafeRoot,
  buildSeedDocuments,
  isSameOrInside,
  seed,
} from "../../scripts/sandbox.mjs";
import { PROTECTED_DATA_DIR } from "./setup/protectedPaths";

const script = path.resolve(__dirname, "..", "..", "scripts", "sandbox.mjs");
let tmp: string;

beforeAll(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "omni-launcher-test-"));
});
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

function cli(args: string[], env: NodeJS.ProcessEnv = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...env },
    timeout: 20000,
  });
}

describe("constants", () => {
  it("point at the protected directory the guard knows about", () => {
    expect(path.resolve(PROTECTED_DIR).toLowerCase()).toBe(path.resolve(PROTECTED_DATA_DIR).toLowerCase());
  });

  it("defaults to a separate root and port", () => {
    expect(isSameOrInside(DEFAULT_ROOT, PROTECTED_DIR)).toBe(false);
    expect(SERVER_PORT).toBe(3101);
    expect(SERVER_PORT).not.toBe(REAL_SERVER_PORT);
    expect(DEFAULT_ROOT.replace(/\\/g, "/")).toMatch(/\/\.sandbox\/data$/);
  });

  it("lists exactly the two recovered documents as protected", () => {
    expect(PROTECTED_IDS).toEqual([
      "e20774ad-f887-4638-afa8-dc248ba087ab",
      "0fc38654-6740-4f58-a6b1-22aa9bf09812",
    ]);
  });
});

describe("assertSafeRoot", () => {
  it("accepts a temporary root and the default sandbox root", () => {
    expect(() => assertSafeRoot(path.join(tmp, "ok"))).not.toThrow();
    expect(() => assertSafeRoot(DEFAULT_ROOT)).not.toThrow();
  });

  it("refuses the protected directory and anything inside it, by name only", () => {
    // The in-process file-system guard would throw a different error if this touched the folder.
    for (const dir of [PROTECTED_DIR, path.join(PROTECTED_DIR, "documents"), path.join(PROTECTED_DIR, "x", "..", "documents")]) {
      expect(() => assertSafeRoot(dir)).toThrow(/protected data directory/);
    }
  });
});

describe("seed", () => {
  it("builds new documents from fixtures with new ids and a sandbox title", () => {
    const items = buildSeedDocuments(undefined, "2026-01-01T00:00:00.000Z");
    expect(items).toHaveLength(7);
    const ids = items.map((i: { document: { id: string } }) => i.document.id);
    expect(new Set(ids).size).toBe(7);
    for (const item of items as { file: string; document: Record<string, unknown> & { id: string; title: string } }[]) {
      expect(item.document.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(PROTECTED_IDS).not.toContain(item.document.id);
      expect(item.document.title.startsWith("[Sandbox] ")).toBe(true);
      expect(item.file).toBe(`${item.document.id}.json`);
      expect(OmniDocumentSchema.safeParse(item.document).success).toBe(true);
    }
  });

  it("writes into a temporary root and leaves a second run alone", () => {
    const root = path.join(tmp, "seeded");
    const log: string[] = [];
    const first = seed(root, { log: (m: string) => log.push(m) });
    expect(first.written).toHaveLength(7);
    const files = readdirSync(path.join(root, "documents")).sort();
    expect(files).toHaveLength(7);
    for (const f of files) {
      const doc = JSON.parse(readFileSync(path.join(root, "documents", f), "utf8"));
      expect(OmniDocumentSchema.safeParse(doc).success).toBe(true);
      expect(f).toBe(`${doc.id}.json`);
    }
    const second = seed(root, { log: (m: string) => log.push(m) });
    expect(second.skipped).toBe(true);
    expect(readdirSync(path.join(root, "documents")).sort()).toEqual(files);
  });

  it("refuses to seed the protected directory", () => {
    expect(() => seed(PROTECTED_DIR)).toThrow(/protected data directory/);
  });

  it("only resets inside .sandbox", () => {
    const root = path.join(tmp, "not-in-sandbox");
    seed(root, { log: () => {} });
    expect(() => seed(root, { reset: true, log: () => {} })).toThrow(/only allowed for a root inside/);
  });
});

describe("command line", () => {
  it("prints the protected ids", () => {
    const out = execFileSync(process.execPath, [script, "ids"], { encoding: "utf8" });
    expect(JSON.parse(out)).toEqual(PROTECTED_IDS);
  });

  it("seeds a temporary root", () => {
    const root = path.join(tmp, "cli-seed");
    const result = cli(["seed", "--root", root]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Seeded 7 document(s)");
    expect(readdirSync(path.join(root, "documents"))).toHaveLength(7);
  });

  it.each([["seed"], ["server"], ["verify"]])("%s refuses the protected directory with a non-zero exit", (command) => {
    const result = cli([command, "--root", PROTECTED_DATA_DIR]);
    expect(result.status).not.toBe(0);
    expect(`${result.stdout}${result.stderr}`).toMatch(/protected data directory/);
  });

  it("refuses to run the sandbox server on the real server's port", () => {
    const result = cli(["server", "--root", path.join(tmp, "port-check"), "--port", "3001"]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/real server's port/);
  });

  it("verify fails when no sandbox server is running", () => {
    const root = path.join(tmp, "verify-root");
    seed(root, { log: () => {} });
    const result = cli(["verify", "--root", root, "--port", "3999", "--web-port", "5999"]);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("FAIL sandbox server is reachable");
    expect(result.stdout).toContain("PASS data root is not the protected directory");
    expect(result.stdout).toContain("SKIP frontend dev server not running");
  });
});
