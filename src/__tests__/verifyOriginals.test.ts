/**
 * T0.8 helper: scripts/verify-originals.mjs. Temporary directories only (os.tmpdir).
 * Nothing here touches server/data.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { UsageError, compare, hashDir, parseArgs, verify } from "../../scripts/verify-originals.mjs";

const script = path.resolve(__dirname, "..", "..", "scripts", "verify-originals.mjs");
let tmp: string;
let dir: string;
let baselineFile: string;

const sha = (text: string | Buffer) => createHash("sha256").update(text).digest("hex");
const cli = (args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8", timeout: 20000 });
const snapshotOf = (d: string) => readdirSync(d, { recursive: true }).sort().map(String);

beforeAll(async () => {
  tmp = mkdtempSync(path.join(tmpdir(), "omni-verify-originals-"));
  dir = path.join(tmp, "docs");
  mkdirSync(path.join(dir, "sub"), { recursive: true });
  writeFileSync(path.join(dir, "b.json"), '{"b":1}');
  writeFileSync(path.join(dir, "a.json"), '{"a":1}');
  writeFileSync(path.join(dir, "sub", "c.txt"), Buffer.from([0xff, 0x00, 0x41]));
  baselineFile = path.join(tmp, "baseline.json");
  writeFileSync(baselineFile, JSON.stringify(await hashDir(dir)));
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("arguments", () => {
  it("requires both --dir and --baseline and has no default folder", () => {
    expect(() => parseArgs([])).toThrow(UsageError);
    expect(() => parseArgs(["--dir", dir])).toThrow(/required/);
    expect(() => parseArgs(["--baseline", baselineFile])).toThrow(/required/);
    expect(() => parseArgs(["--dir", "--baseline", "x"])).toThrow(/needs a value/);
    expect(() => parseArgs(["--dir", dir, "--baseline", baselineFile, "--write"])).toThrow(/Unknown argument/);
    expect(parseArgs(["--dir", dir, "--baseline", baselineFile])).toEqual({ dir: path.resolve(dir), baseline: path.resolve(baselineFile) });
  });

  it("exits with code 2 and does nothing when an argument is missing", () => {
    for (const args of [[], ["--dir", dir], ["--baseline", baselineFile]]) {
      const result = cli(args);
      expect(result.status).toBe(2);
      expect(result.stderr).toMatch(/required/);
    }
  });
});

describe("hashing", () => {
  it("hashes every file, sorted by name, with relative '/' paths and sizes", async () => {
    const entries = await hashDir(dir);
    expect(entries.map((e: { Name: string }) => e.Name)).toEqual(["a.json", "b.json", "sub/c.txt"]);
    expect(entries[0]).toEqual({ Name: "a.json", Sha256: sha('{"a":1}'), Length: 7 });
    expect(entries[2].Sha256).toBe(sha(Buffer.from([0xff, 0x00, 0x41])));
  });

  it("never writes inside the folder", async () => {
    const before = snapshotOf(dir);
    const bytes = readFileSync(path.join(dir, "a.json"));
    await verify({ dir, baseline: baselineFile });
    const result = cli(["--dir", dir, "--baseline", baselineFile]);
    expect(result.status).toBe(0);
    expect(snapshotOf(dir)).toEqual(before);
    expect(readFileSync(path.join(dir, "a.json")).equals(bytes)).toBe(true);
  });
});

describe("comparison", () => {
  it("reports a match, with counts", async () => {
    const result = await verify({ dir, baseline: baselineFile });
    expect(result).toMatchObject({ ok: true, baselineCount: 3, currentCount: 3 });
    expect(result.matched).toHaveLength(3);
    const run = cli(["--dir", dir, "--baseline", baselineFile]);
    expect(run.stdout).toContain("Matching:       3");
    expect(run.stdout).toContain("all files match");
  });

  it("detects a changed, a missing and an extra file, naming files only", () => {
    const base = [
      { Name: "a.json", Sha256: sha("a"), Length: 1 },
      { Name: "b.json", Sha256: sha("b"), Length: 1 },
      { Name: "c.json", Sha256: sha("c"), Length: 1 },
    ];
    const now = [
      { Name: "a.json", Sha256: sha("a"), Length: 1 },
      { Name: "b.json", Sha256: sha("B"), Length: 1 },
      { Name: "d.json", Sha256: sha("d"), Length: 1 },
    ];
    expect(compare(base, now)).toMatchObject({ ok: false, matched: ["a.json"], changed: ["b.json"], missing: ["c.json"], added: ["d.json"] });
  });

  it("exits with code 1 and prints file names when a file differs", () => {
    const copy = path.join(tmp, "copy");
    mkdirSync(path.join(copy, "sub"), { recursive: true });
    writeFileSync(path.join(copy, "a.json"), '{"a":1}');
    writeFileSync(path.join(copy, "b.json"), '{"b":2}'); // same size, different bytes
    writeFileSync(path.join(copy, "sub", "c.txt"), Buffer.from([0xff, 0x00, 0x41]));
    const run = cli(["--dir", copy, "--baseline", baselineFile]);
    expect(run.status).toBe(1);
    expect(run.stdout).toContain("CHANGED: b.json");
    expect(run.stdout).toContain("MISMATCH");
    expect(run.stdout).not.toContain('"b":2');
  });

  it("accepts a PowerShell-style baseline (BOM, single object, backslashes, upper-case hash)", async () => {
    const one = path.join(tmp, "one");
    mkdirSync(path.join(one, "sub"), { recursive: true });
    writeFileSync(path.join(one, "sub", "x.json"), "x");
    const file = path.join(tmp, "ps-baseline.json");
    writeFileSync(file, "\uFEFF" + JSON.stringify({ Name: "sub\\x.json", Sha256: sha("x").toUpperCase(), Length: 1 }));
    expect(await verify({ dir: one, baseline: file })).toMatchObject({ ok: true });
  });

  it("refuses a folder that does not exist and a broken baseline", async () => {
    await expect(verify({ dir: path.join(tmp, "nope"), baseline: baselineFile })).rejects.toThrow(/not a folder/);
    const bad = path.join(tmp, "bad.json");
    writeFileSync(bad, '[{"Name":"a.json","Sha256":"short"}]');
    await expect(verify({ dir, baseline: bad })).rejects.toThrow(/64-character/);
  });
});
