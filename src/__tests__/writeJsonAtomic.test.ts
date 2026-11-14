/**
 * Server helper writeJsonAtomic: readers never see partial files; failures
 * keep the previous document and remove the temporary file; the Windows
 * rename retry path is exercised with injected errors (no Windows machine is
 * available in CI here — see the report).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, open, readFile, readdir, rename, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { writeJsonAtomic, type AtomicWriteDeps } from "../../server/src/writeJsonAtomic";

let dir: string;
let target: string;
const previous = { id: "doc", version: 1, blocks: ["previous"] };
const next = { id: "doc", version: 2, blocks: Array.from({ length: 2000 }, (_, i) => `block ${i}`) };

const realDeps = (): AtomicWriteDeps => ({
  open,
  rename,
  unlink,
  platform: process.platform,
  sleep: async () => {},
});

const errno = (code: string) => Object.assign(new Error(code), { code });
const readJson = async () => JSON.parse(await readFile(target, "utf-8"));
const tempFiles = async () => (await readdir(dir)).filter((f) => f.endsWith(".tmp"));

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "omni-atomic-"));
  target = path.join(dir, "doc.json");
  await writeFile(target, JSON.stringify(previous), "utf-8");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("writeJsonAtomic", () => {
  it("replaces an existing file with the new JSON and leaves no temp files", async () => {
    await writeJsonAtomic(target, next);
    expect(await readJson()).toEqual(next);
    expect(await tempFiles()).toEqual([]);
    expect(await readFile(target, "utf-8")).toBe(JSON.stringify(next, null, 2));
  });

  it("creates a new file", async () => {
    const fresh = path.join(dir, "new.json");
    await writeJsonAtomic(fresh, { a: 1 });
    expect(JSON.parse(await readFile(fresh, "utf-8"))).toEqual({ a: 1 });
  });

  it("concurrent readers always parse a complete document (200 write/read races)", async () => {
    let partial = 0;
    for (let i = 0; i < 200; i++) {
      const [, content] = await Promise.all([
        writeJsonAtomic(target, i % 2 ? next : previous),
        readFile(target, "utf-8"),
      ]);
      try {
        JSON.parse(content);
      } catch {
        partial += 1;
      }
    }
    expect(partial).toBe(0);
    expect(await tempFiles()).toEqual([]);
  });

  it("serialisation failure: nothing touched", async () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    await expect(writeJsonAtomic(target, circular)).rejects.toThrow();
    expect(await readJson()).toEqual(previous);
    expect(await tempFiles()).toEqual([]);
  });

  it("write failure: previous document kept, temp file removed", async () => {
    const deps = realDeps();
    deps.open = (async (...args: Parameters<typeof open>) => {
      const handle = await open(...args);
      handle.writeFile = (async () => {
        await handle.write("{ \"truncated\": "); // leave a partial temp file behind
        throw errno("ENOSPC");
      }) as typeof handle.writeFile;
      return handle;
    }) as typeof open;
    await expect(writeJsonAtomic(target, next, deps)).rejects.toThrow("ENOSPC");
    expect(await readJson()).toEqual(previous);
    expect(await tempFiles()).toEqual([]);
  });

  it("rename failure: previous document kept, temp file removed", async () => {
    const deps = { ...realDeps(), rename: (async () => { throw errno("EXDEV"); }) as typeof rename };
    await expect(writeJsonAtomic(target, next, deps)).rejects.toThrow("EXDEV");
    expect(await readJson()).toEqual(previous);
    expect(await tempFiles()).toEqual([]);
  });

  it("Windows: transient EPERM/EACCES/EBUSY on rename is retried, then succeeds", async () => {
    const codes = ["EPERM", "EACCES", "EBUSY"];
    const attempts: string[] = [];
    const deps = {
      ...realDeps(),
      platform: "win32" as const,
      rename: (async (from: string, to: string) => {
        const code = codes[attempts.length];
        attempts.push(code ?? "ok");
        if (code) throw errno(code);
        await rename(from, to);
      }) as typeof rename,
    };
    await writeJsonAtomic(target, next, deps);
    expect(attempts).toEqual(["EPERM", "EACCES", "EBUSY", "ok"]);
    expect(await readJson()).toEqual(next);
    expect(await tempFiles()).toEqual([]);
  });

  it("Windows: a persistent lock gives up after the retry budget, keeping the previous file", async () => {
    const sleep = vi.fn(async () => {});
    const deps = { ...realDeps(), platform: "win32" as const, sleep, rename: (async () => { throw errno("EPERM"); }) as typeof rename };
    await expect(writeJsonAtomic(target, next, deps)).rejects.toThrow("EPERM");
    expect(sleep).toHaveBeenCalledTimes(7);
    expect(sleep.mock.calls.reduce((sum, [ms]) => sum + (ms as number), 0)).toBeLessThanOrEqual(1100);
    expect(await readJson()).toEqual(previous);
    expect(await tempFiles()).toEqual([]);
  });

  it("non-Windows: EPERM is not retried", async () => {
    let calls = 0;
    const deps = { ...realDeps(), platform: "linux" as const, rename: (async () => { calls += 1; throw errno("EPERM"); }) as typeof rename };
    await expect(writeJsonAtomic(target, next, deps)).rejects.toThrow("EPERM");
    expect(calls).toBe(1);
    expect(await readJson()).toEqual(previous);
  });

  it("temporary files are never picked up by the document list (*.json filter)", async () => {
    const deps = { ...realDeps(), rename: (async () => { throw errno("EIO"); }) as typeof rename, unlink: (async () => {}) as typeof unlink };
    await expect(writeJsonAtomic(target, next, deps)).rejects.toThrow();
    const files = await readdir(dir);
    expect(files.filter((f) => f.endsWith(".json"))).toEqual(["doc.json"]); // leftover temp ignored
    expect(files.some((f) => f.endsWith(".tmp"))).toBe(true);
  });
});
