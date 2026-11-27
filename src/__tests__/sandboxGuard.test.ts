/**
 * Phase 0 (T0.6): the test-time file-system guard.
 *
 * The protected paths used here are only ever passed to the guarded functions,
 * which refuse them before any file-system call. The real directory is never read.
 */
import fs from "node:fs";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PROTECTED_DATA_DIR, installFsGuard, isProtectedPath } from "./setup/protectedPaths";

const inside = (...parts: string[]) => path.join(PROTECTED_DATA_DIR, ...parts);
// The setup file and this file load separate copies of the guard module, so the
// error class cannot be compared with instanceof. Its message identifies it.
const REFUSED = /Test attempted ".*" on the protected data directory/;

describe("test environment set up by the vitest setup file", () => {
  it("runs in sandbox mode with a temporary data root", () => {
    expect(process.env.OMNI_SANDBOX).toBe("1");
    const root = path.resolve(process.env.OMNI_DATA_DIR ?? "");
    expect(root.toLowerCase().startsWith(path.resolve(tmpdir()).toLowerCase())).toBe(true);
    expect(isProtectedPath(root)).toBe(false);
  });

  it("installing the guard twice is harmless", () => {
    expect(() => installFsGuard()).not.toThrow();
  });
});

describe("isProtectedPath", () => {
  it("covers the directory and everything under it", () => {
    expect(isProtectedPath(PROTECTED_DATA_DIR)).toBe(true);
    expect(isProtectedPath(inside("documents"))).toBe(true);
    expect(isProtectedPath(inside("documents", "any.json"))).toBe(true);
    expect(isProtectedPath(path.join(PROTECTED_DATA_DIR, "documents", "..", "history", "x"))).toBe(true);
  });

  it("does not cover siblings or other folders", () => {
    expect(isProtectedPath(PROTECTED_DATA_DIR + "-sandbox")).toBe(false);
    expect(isProtectedPath(path.join(PROTECTED_DATA_DIR, "..", "src"))).toBe(false);
    expect(isProtectedPath(path.join(tmpdir(), "x"))).toBe(false);
  });
});

describe("guarded file-system functions refuse the protected directory", () => {
  const target = inside("documents", "some-document.json");

  it("sync functions throw", () => {
    expect(() => fs.readFileSync(target)).toThrow(REFUSED);
    expect(() => fs.readdirSync(inside("documents"))).toThrow(REFUSED);
    expect(() => fs.writeFileSync(target, "x")).toThrow(REFUSED);
    expect(() => fs.unlinkSync(target)).toThrow(REFUSED);
    expect(() => fs.openSync(target, "r")).toThrow(REFUSED);
    expect(() => fs.statSync(PROTECTED_DATA_DIR)).toThrow(REFUSED);
    expect(() => fs.existsSync(target)).toThrow(REFUSED);
    expect(() => fs.mkdirSync(inside("history"), { recursive: true })).toThrow(REFUSED);
  });

  it("rename and copy are refused when either side is protected", () => {
    const outside = path.join(tmpdir(), "omni-guard-never-created.json");
    expect(() => fs.renameSync(target, outside)).toThrow(REFUSED);
    expect(() => fs.renameSync(outside, target)).toThrow(REFUSED);
    expect(() => fs.copyFileSync(target, outside)).toThrow(REFUSED);
    expect(() => fs.copyFileSync(outside, target)).toThrow(REFUSED);
  });

  it("promise functions reject", async () => {
    await expect(fs.promises.readFile(target)).rejects.toThrow(REFUSED);
    await expect(fs.promises.readdir(inside("documents"))).rejects.toThrow(REFUSED);
    await expect(fs.promises.writeFile(target, "x")).rejects.toThrow(REFUSED);
    await expect(fs.promises.rename(target, path.join(tmpdir(), "never"))).rejects.toThrow(REFUSED);
  });

  it("named imports from node:fs/promises are guarded too", async () => {
    await expect(readFile(target)).rejects.toThrow(REFUSED);
    await expect(readdir(inside("documents"))).rejects.toThrow(REFUSED);
    await expect(writeFile(target, "x")).rejects.toThrow(REFUSED);
  });

  it("accepts file URLs and buffers as paths", () => {
    expect(() => fs.readFileSync(new URL(`file:///${target.replace(/\\/g, "/")}`))).toThrow(REFUSED);
    expect(() => fs.readFileSync(Buffer.from(target))).toThrow(REFUSED);
  });
});

describe("the guard leaves normal file access alone", () => {
  it("reads and writes a temporary directory", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "omni-guard-test-"));
    try {
      const file = path.join(dir, "ok.json");
      await writeFile(file, '{"ok":true}');
      expect(await readFile(file, "utf8")).toBe('{"ok":true}');
      expect(fs.readFileSync(file, "utf8")).toBe('{"ok":true}');
      expect(fs.readdirSync(dir)).toEqual(["ok.json"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps properties of wrapped functions (realpathSync.native)", () => {
    expect(typeof fs.realpathSync.native).toBe("function");
    expect(fs.realpathSync.native(tmpdir())).toBeTruthy();
  });

  it("reads files inside the repository outside server/data", () => {
    const pkg = path.join(PROTECTED_DATA_DIR, "..", "package.json");
    expect(isProtectedPath(pkg)).toBe(false);
    expect(fs.readFileSync(pkg, "utf8")).toContain('"name"');
  });
});
