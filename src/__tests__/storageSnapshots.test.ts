/**
 * Phase 1 (T1.1 to T1.6): verified snapshots, retention, delete, restore and concurrency.
 * Every test uses its own temporary directory. Failures are injected through the
 * storage's file-system hooks. Nothing here touches server/data.
 */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import * as nodeFs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OmniDocument } from "@shared/document";
import {
  DEFAULT_RETENTION,
  StorageError,
  createDocumentStorage,
  type DocumentStorage,
  type StorageFs,
  type StorageOptions,
} from "../../server/src/storage/documentStorage";
import { writeFileAtomic } from "../../server/src/writeJsonAtomic";

const ID_A = "11111111-1111-4111-8111-111111111111";
const ID_B = "22222222-2222-4222-8222-222222222222";

let root: string;
let documentsDir: string;
let historyDir: string;
let clock: number;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "omni-storage-test-"));
  documentsDir = path.join(root, "documents");
  historyDir = path.join(root, "history");
  mkdirSync(documentsDir, { recursive: true });
  clock = 1_700_000_000_000;
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const makeDoc = (id: string, title: string, blocks = 0): OmniDocument => ({
  id,
  title,
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks: Array.from({ length: blocks }, (_, i) => ({ id: `b${i}`, type: "paragraph" as const, content: `text ${i}` })),
  relationships: [],
  views: {},
});
const livePath = (id: string) => path.join(documentsDir, `${id}.json`);
const histDir = (id: string) => path.join(historyDir, id);
const snapshotFiles = (id: string) => (existsSync(histDir(id)) ? readdirSync(histDir(id)).sort() : []);
const readSnapshot = (id: string, file: string) => readFileSync(path.join(histDir(id), file));

/** Write a stored document with deliberately unusual formatting, so byte-exactness is visible. */
function seedRaw(id: string, doc: OmniDocument): Buffer {
  const raw = Buffer.from(JSON.stringify(doc, null, "\t").replace(/\n/g, "\r\n") + "\r\n\r\n", "utf8");
  writeFileSync(livePath(id), raw);
  return raw;
}

function make(extra: Partial<StorageOptions> = {}): DocumentStorage {
  return createDocumentStorage({
    documentsDir,
    historyDir,
    now: () => clock++,
    onWarning: () => undefined,
    ...extra,
  });
}

const errno = (code: string) => Object.assign(new Error(`${code} (injected)`), { code });
const inHistory = (p: unknown) => String(p).startsWith(historyDir);
type OpenFn = StorageFs["open"];
type ReadFileFn = StorageFs["readFile"];
type UnlinkFn = StorageFs["unlink"];
type MkdirFn = StorageFs["mkdir"];

/** An open() that fails for snapshot files only. */
const openFails = (code = "EIO") =>
  ({
    open: (async (file: string, flags?: string) => {
      if (inHistory(file)) throw errno(code);
      return nodeFs.open(file, flags);
    }) as unknown as OpenFn,
  }) satisfies Partial<StorageFs>;

/** An open() whose snapshot file handle fails in one method. */
const handleFails = (method: "writeFile" | "sync" | "close") => ({
  open: (async (file: string, flags?: string) => {
    const handle = await nodeFs.open(file, flags);
    if (!inHistory(file)) return handle;
    return new Proxy(handle, {
      get(target, prop) {
        if (prop === method) {
          // A failing close() must still release the real descriptor, otherwise Node warns
          // (DEP0137) when the FileHandle is garbage collected. The storage code already
          // closes its handle on failure; only this fake failure used to leak it.
          return async () => {
            if (method === "close") await target.close();
            throw errno("EIO");
          };
        }
        const value = Reflect.get(target, prop) as unknown;
        return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    });
  }) as unknown as OpenFn,
});

const edit = (title: string) => (existing: OmniDocument): OmniDocument => ({ ...existing, title });

describe("snapshot before every overwrite (T1.2, T1.3)", () => {
  it("copies the replaced file byte for byte, not a re-serialised version of it", async () => {
    const storage = make();
    const original = seedRaw(ID_A, makeDoc(ID_A, "first", 3));
    await storage.update(ID_A, edit("second"));

    const files = snapshotFiles(ID_A);
    expect(files).toHaveLength(1);
    const snapshot = readSnapshot(ID_A, files[0]);
    expect(snapshot.equals(original)).toBe(true);
    expect(sha(snapshot)).toBe(sha(original));
    expect(snapshot.toString("utf8")).toContain("\r\n\r\n"); // formatting survived: it was not re-serialised
    expect(JSON.parse(readFileSync(livePath(ID_A), "utf8")).title).toBe("second");
  });

  it("creates one snapshot per overwrite, each equal to the version it replaced", async () => {
    const storage = make();
    const versions: Buffer[] = [seedRaw(ID_A, makeDoc(ID_A, "v0"))];
    for (let i = 1; i <= 5; i++) {
      await storage.update(ID_A, edit(`v${i}`));
      versions.push(readFileSync(livePath(ID_A)));
    }
    const files = snapshotFiles(ID_A);
    expect(files).toHaveLength(5);
    files.forEach((file, i) => expect(readSnapshot(ID_A, file).equals(versions[i])).toBe(true));
  });

  it("names snapshots so they sort chronologically, even if the clock goes backwards", async () => {
    let ticks = [5000, 4000, 3000, 9000];
    const storage = make({ now: () => ticks.shift() ?? 9000 });
    seedRaw(ID_A, makeDoc(ID_A, "v0"));
    for (let i = 1; i <= 4; i++) await storage.update(ID_A, edit(`v${i}`));
    const files = snapshotFiles(ID_A);
    expect(files).toHaveLength(4);
    expect(files.map((f) => JSON.parse(readSnapshot(ID_A, f).toString()).title)).toEqual(["v0", "v1", "v2", "v3"]);
    expect(files.every((f) => /^\d{13}-\d{4}-[0-9a-f]{8}\.json$/.test(f))).toBe(true);
    ticks = [];
  });

  it("does not snapshot or write when the new document is invalid or has another id", async () => {
    const storage = make();
    const original = seedRaw(ID_A, makeDoc(ID_A, "v0"));
    await expect(storage.update(ID_A, () => { throw new Error("bad request"); })).rejects.toThrow("bad request");
    await expect(storage.update(ID_A, () => ({ ...makeDoc(ID_A, ""), title: "" }))).rejects.toThrow();
    await expect(storage.update(ID_A, () => makeDoc(ID_B, "other"))).rejects.toMatchObject({ code: "INVALID_ID" });
    expect(snapshotFiles(ID_A)).toEqual([]);
    expect(readFileSync(livePath(ID_A)).equals(original)).toBe(true);
  });

  it("reports a missing document without creating history", async () => {
    const storage = make();
    await expect(storage.update(ID_A, edit("x"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(snapshotFiles(ID_A)).toEqual([]);
    expect(existsSync(histDir(ID_A))).toBe(false);
  });
});

describe("fail closed: no verified snapshot, no overwrite (T1.3)", () => {
  const cases: [string, Partial<StorageFs>][] = [
    ["the snapshot file cannot be opened", openFails("EACCES")],
    ["the snapshot cannot be written", handleFails("writeFile")],
    ["the snapshot cannot be flushed to disk", handleFails("sync")],
    ["the snapshot cannot be closed", handleFails("close")],
    [
      "the history folder cannot be created",
      { mkdir: (async (p: string, o?: object) => { if (inHistory(p)) throw errno("EROFS"); return nodeFs.mkdir(p, o); }) as unknown as MkdirFn },
    ],
    [
      "the snapshot reads back differently",
      {
        readFile: (async (p: string, o?: object) => {
          const data = await nodeFs.readFile(p, o as never);
          if (!inHistory(p) || typeof data === "string") return data;
          const altered = Buffer.from(data);
          altered[0] = altered[0] ^ 0xff;
          return altered;
        }) as unknown as ReadFileFn,
      },
    ],
    [
      "the snapshot reads back truncated",
      {
        readFile: (async (p: string, o?: object) => {
          const data = await nodeFs.readFile(p, o as never);
          return inHistory(p) && typeof data !== "string" ? data.subarray(0, data.length - 1) : data;
        }) as unknown as ReadFileFn,
      },
    ],
  ];

  it.each(cases)("leaves the stored document untouched when %s", async (_name, fsOverride) => {
    const storage = make({ fs: fsOverride });
    const original = seedRaw(ID_A, makeDoc(ID_A, "keep me", 2));
    const error = await storage.update(ID_A, edit("must not be saved")).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(StorageError);
    expect((error as StorageError).code).toBe("SNAPSHOT_FAILED");
    expect(readFileSync(livePath(ID_A)).equals(original)).toBe(true);
    // No half-written or unverified snapshot is left behind.
    expect(snapshotFiles(ID_A)).toEqual([]);
    expect(readdirSync(documentsDir).sort()).toEqual([`${ID_A}.json`]);
  });

  it("keeps the document unchanged if the final write fails after a good snapshot", async () => {
    const failRename = vi.fn(async () => { throw errno("EIO"); });
    const storage = make({
      atomic: {
        open: nodeFs.open,
        rename: failRename as unknown as typeof nodeFs.rename,
        unlink: nodeFs.unlink,
        platform: "linux",
        sleep: async () => undefined,
      },
    });
    const original = seedRaw(ID_A, makeDoc(ID_A, "keep me"));
    const error = await storage.update(ID_A, edit("new")).catch((e: unknown) => e);
    expect((error as { code?: string }).code).toBe("EIO");
    expect(readFileSync(livePath(ID_A)).equals(original)).toBe(true);
    expect(snapshotFiles(ID_A)).toHaveLength(1); // the snapshot is valid and harmless
    expect(readdirSync(documentsDir).sort()).toEqual([`${ID_A}.json`]); // temporary file cleaned up
  });

  it("never replaces an existing snapshot, and picks another name instead", async () => {
    const names = ["1700000000000-0001-aaaaaaaa", "1700000000000-0002-bbbbbbbb"];
    const storage = make({ snapshotName: () => names.shift() as string });
    seedRaw(ID_A, makeDoc(ID_A, "v0"));
    mkdirSync(histDir(ID_A), { recursive: true });
    const sentinel = path.join(histDir(ID_A), "1700000000000-0001-aaaaaaaa.json");
    writeFileSync(sentinel, "pre-existing snapshot");

    await storage.update(ID_A, edit("v1"));

    expect(readFileSync(sentinel, "utf8")).toBe("pre-existing snapshot");
    expect(snapshotFiles(ID_A)).toEqual(["1700000000000-0001-aaaaaaaa.json", "1700000000000-0002-bbbbbbbb.json"]);
    expect(JSON.parse(readSnapshot(ID_A, "1700000000000-0002-bbbbbbbb.json").toString()).title).toBe("v0");
  });

  it("fails closed when every candidate snapshot name is already taken", async () => {
    const storage = make({ snapshotName: () => "1700000000000-0001-aaaaaaaa" });
    const original = seedRaw(ID_A, makeDoc(ID_A, "v0"));
    mkdirSync(histDir(ID_A), { recursive: true });
    const sentinel = path.join(histDir(ID_A), "1700000000000-0001-aaaaaaaa.json");
    writeFileSync(sentinel, "pre-existing snapshot");

    await expect(storage.update(ID_A, edit("v1"))).rejects.toMatchObject({ code: "SNAPSHOT_FAILED" });
    expect(readFileSync(sentinel, "utf8")).toBe("pre-existing snapshot");
    expect(readFileSync(livePath(ID_A)).equals(original)).toBe(true);
  });

  it("rejects an unsafe snapshot name", async () => {
    const storage = make({ snapshotName: () => "../escape" });
    const original = seedRaw(ID_A, makeDoc(ID_A, "v0"));
    await expect(storage.update(ID_A, edit("v1"))).rejects.toMatchObject({ code: "SNAPSHOT_FAILED" });
    expect(readFileSync(livePath(ID_A)).equals(original)).toBe(true);
    expect(existsSync(path.join(historyDir, "escape.json"))).toBe(false);
  });
});

describe("retention: newest 50 snapshots per document (T1.4)", () => {
  it("defaults to 50", () => {
    expect(DEFAULT_RETENTION).toBe(50);
    expect(make().retention).toBe(50);
  });

  it("keeps exactly the newest 50 and drops the oldest from the 51st save on", async () => {
    const storage = make();
    seedRaw(ID_A, makeDoc(ID_A, "0"));
    for (let i = 1; i <= 50; i++) await storage.update(ID_A, edit(String(i)));
    expect(snapshotFiles(ID_A)).toHaveLength(50); // snapshots of versions 0..49
    await storage.update(ID_A, edit("51"));
    expect(snapshotFiles(ID_A)).toHaveLength(50);
    const titles = snapshotFiles(ID_A).map((f) => JSON.parse(readSnapshot(ID_A, f).toString()).title);
    expect(titles[0]).toBe("1"); // version "0" was pruned
    expect(titles.at(-1)).toBe("50");
  });

  it("prunes per document, not across documents", async () => {
    const storage = make({ retention: 3 });
    seedRaw(ID_A, makeDoc(ID_A, "0"));
    seedRaw(ID_B, makeDoc(ID_B, "0"));
    for (let i = 1; i <= 6; i++) await storage.update(ID_A, edit(String(i)));
    await storage.update(ID_B, edit("1"));
    expect(snapshotFiles(ID_A)).toHaveLength(3);
    expect(snapshotFiles(ID_B)).toHaveLength(1);
  });

  it("still saves when pruning fails, and reports a warning", async () => {
    const warnings: string[] = [];
    const storage = make({
      retention: 2,
      onWarning: (m) => warnings.push(m),
      fs: { unlink: (async (p: string) => { if (inHistory(p)) throw errno("EPERM"); return nodeFs.unlink(p); }) as unknown as UnlinkFn },
    });
    seedRaw(ID_A, makeDoc(ID_A, "0"));
    for (let i = 1; i <= 4; i++) await storage.update(ID_A, edit(String(i)));
    expect(JSON.parse(readFileSync(livePath(ID_A), "utf8")).title).toBe("4");
    expect(snapshotFiles(ID_A)).toHaveLength(4); // nothing could be pruned, nothing was lost
    expect(warnings.length).toBeGreaterThan(0);
  });
});

describe("delete (T1.5)", () => {
  it("snapshots the exact bytes first, then deletes", async () => {
    const storage = make();
    const original = seedRaw(ID_A, makeDoc(ID_A, "to delete", 2));
    await storage.remove(ID_A);
    expect(existsSync(livePath(ID_A))).toBe(false);
    const files = snapshotFiles(ID_A);
    expect(files).toHaveLength(1);
    expect(readSnapshot(ID_A, files[0]).equals(original)).toBe(true);
  });

  it("does not delete when the snapshot cannot be created", async () => {
    const storage = make({ fs: openFails("EIO") });
    const original = seedRaw(ID_A, makeDoc(ID_A, "keep me"));
    await expect(storage.remove(ID_A)).rejects.toMatchObject({ code: "SNAPSHOT_FAILED" });
    expect(readFileSync(livePath(ID_A)).equals(original)).toBe(true);
  });

  it("reports a missing document and creates no snapshot", async () => {
    const storage = make();
    await expect(storage.remove(ID_A)).rejects.toMatchObject({ code: "ENOENT" });
    expect(snapshotFiles(ID_A)).toEqual([]);
  });

  it("makes a deleted document restorable", async () => {
    const storage = make();
    const original = seedRaw(ID_A, makeDoc(ID_A, "deleted by mistake", 3));
    await storage.remove(ID_A);
    const [version] = await storage.listHistory(ID_A);
    const restored = await storage.restore(ID_A, version.versionId);
    expect(restored.title).toBe("deleted by mistake");
    expect(readFileSync(livePath(ID_A)).equals(original)).toBe(true);
    expect(snapshotFiles(ID_A)).toHaveLength(1); // nothing live to snapshot: no extra snapshot
  });
});

describe("restore (T1.5)", () => {
  it("reproduces the snapshot exactly (bytes and parsed document)", async () => {
    const storage = make();
    const v0 = seedRaw(ID_A, makeDoc(ID_A, "version zero", 4));
    const parsedV0 = JSON.parse(v0.toString("utf8"));
    await storage.update(ID_A, edit("version one"));
    await storage.update(ID_A, edit("version two"));
    const oldest = (await storage.listHistory(ID_A)).at(-1)!;

    const restored = await storage.restore(ID_A, oldest.versionId);

    expect(readFileSync(livePath(ID_A)).equals(v0)).toBe(true);
    expect(sha(readFileSync(livePath(ID_A)))).toBe(sha(v0));
    expect(JSON.parse(readFileSync(livePath(ID_A), "utf8"))).toEqual(parsedV0);
    expect(restored).toEqual(parsedV0);
  });

  it("snapshots the live version before replacing it", async () => {
    const storage = make();
    seedRaw(ID_A, makeDoc(ID_A, "version zero"));
    await storage.update(ID_A, edit("version one"));
    const before = readFileSync(livePath(ID_A));
    const [target] = (await storage.listHistory(ID_A)).slice(-1);
    const countBefore = snapshotFiles(ID_A).length;

    await storage.restore(ID_A, target.versionId);

    const files = snapshotFiles(ID_A);
    expect(files).toHaveLength(countBefore + 1);
    expect(readSnapshot(ID_A, files.at(-1)!).equals(before)).toBe(true); // the replaced version is kept
  });

  it("does not restore when the pre-restore snapshot cannot be created", async () => {
    const good = make();
    seedRaw(ID_A, makeDoc(ID_A, "version zero"));
    await good.update(ID_A, edit("version one"));
    const live = readFileSync(livePath(ID_A));
    const [target] = await good.listHistory(ID_A);

    const broken = make({ fs: openFails("EIO") });
    await expect(broken.restore(ID_A, target.versionId)).rejects.toMatchObject({ code: "SNAPSHOT_FAILED" });
    expect(readFileSync(livePath(ID_A)).equals(live)).toBe(true);
  });

  it("restores at the retention limit and still keeps exactly the newest 50", async () => {
    const storage = make();
    seedRaw(ID_A, makeDoc(ID_A, "0"));
    for (let i = 1; i <= 55; i++) await storage.update(ID_A, edit(String(i)));
    expect(snapshotFiles(ID_A)).toHaveLength(50);
    const newest = (await storage.listHistory(ID_A))[0];
    const wanted = readSnapshot(ID_A, `${newest.versionId}.json`);
    await storage.restore(ID_A, newest.versionId);
    expect(readFileSync(livePath(ID_A)).equals(wanted)).toBe(true);
    expect(snapshotFiles(ID_A)).toHaveLength(50);
  });

  it("rejects bad version ids, unknown versions and unusable snapshots without changing anything", async () => {
    const storage = make();
    const live = seedRaw(ID_A, makeDoc(ID_A, "live"));
    for (const bad of ["../x", "1700000000000-0001-ZZZZZZZZ", "", "1700000000000-0001-aaaaaaaa.json"]) {
      await expect(storage.restore(ID_A, bad)).rejects.toMatchObject({ code: "INVALID_VERSION" });
    }
    await expect(storage.restore(ID_A, "1700000000000-0001-aaaaaaaa")).rejects.toMatchObject({ code: "VERSION_NOT_FOUND" });

    mkdirSync(histDir(ID_A), { recursive: true });
    writeFileSync(path.join(histDir(ID_A), "1700000000000-0001-aaaaaaaa.json"), "{ not json");
    await expect(storage.restore(ID_A, "1700000000000-0001-aaaaaaaa")).rejects.toMatchObject({ code: "RESTORE_FAILED" });

    writeFileSync(path.join(histDir(ID_A), "1700000000000-0002-bbbbbbbb.json"), JSON.stringify(makeDoc(ID_B, "someone else")));
    await expect(storage.restore(ID_A, "1700000000000-0002-bbbbbbbb")).rejects.toMatchObject({ code: "RESTORE_FAILED" });

    expect(readFileSync(livePath(ID_A)).equals(live)).toBe(true);
  });

  it("lists history newest first with title, block count and time", async () => {
    const storage = make();
    seedRaw(ID_A, makeDoc(ID_A, "first", 1));
    await storage.update(ID_A, (d) => ({ ...makeDoc(ID_A, "second", 2), createdAt: d.createdAt }));
    await storage.update(ID_A, edit("third"));
    const versions = await storage.listHistory(ID_A);
    expect(versions.map((v) => [v.title, v.blockCount])).toEqual([["second", 2], ["first", 1]]);
    expect(Date.parse(versions[0].savedAt)).toBeGreaterThan(Date.parse(versions[1].savedAt));
    expect(await storage.listHistory(ID_B)).toEqual([]);
  });
});

describe("concurrency (T1.6)", () => {
  it("serialises parallel overwrites: each one snapshots exactly the version it replaced", async () => {
    const storage = make();
    seedRaw(ID_A, makeDoc(ID_A, "0"));
    await Promise.all(
      Array.from({ length: 20 }, () => storage.update(ID_A, (d) => ({ ...d, title: String(Number(d.title) + 1) })))
    );
    expect(JSON.parse(readFileSync(livePath(ID_A), "utf8")).title).toBe("20");
    const files = snapshotFiles(ID_A);
    expect(files).toHaveLength(20);
    const titles = files.map((f) => Number(JSON.parse(readSnapshot(ID_A, f).toString()).title));
    expect(titles).toEqual(Array.from({ length: 20 }, (_, i) => i)); // 0..19, each exactly once, in order
  });

  it("serialises an overwrite and a delete of the same document", async () => {
    const storage = make();
    seedRaw(ID_A, makeDoc(ID_A, "0"));
    const results = await Promise.allSettled([storage.update(ID_A, edit("1")), storage.remove(ID_A), storage.update(ID_A, edit("2"))]);
    expect(results[0].status).toBe("fulfilled");
    expect(results[1].status).toBe("fulfilled");
    expect(results[2].status).toBe("rejected"); // the document was already deleted
    expect(existsSync(livePath(ID_A))).toBe(false);
    expect(snapshotFiles(ID_A)).toHaveLength(2);
  });

  it("does not make different documents wait for each other", async () => {
    const storage = make();
    seedRaw(ID_A, makeDoc(ID_A, "0"));
    seedRaw(ID_B, makeDoc(ID_B, "0"));
    await Promise.all([storage.update(ID_A, edit("a")), storage.update(ID_B, edit("b"))]);
    expect(snapshotFiles(ID_A)).toHaveLength(1);
    expect(snapshotFiles(ID_B)).toHaveLength(1);
  });

  it("keeps working after a failed operation", async () => {
    const storage = make();
    seedRaw(ID_A, makeDoc(ID_A, "0"));
    await expect(storage.update(ID_A, () => { throw new Error("nope"); })).rejects.toThrow("nope");
    await expect(storage.update(ID_A, edit("1"))).resolves.toMatchObject({ title: "1" });
  });
});

describe("create, read, list and id checks (T1.1)", () => {
  it("creates a document and never replaces an existing one", async () => {
    const storage = make();
    await storage.create(ID_A, makeDoc(ID_A, "new"));
    expect(JSON.parse(readFileSync(livePath(ID_A), "utf8")).title).toBe("new");
    expect(snapshotFiles(ID_A)).toEqual([]); // nothing was replaced

    const before = readFileSync(livePath(ID_A));
    await expect(storage.create(ID_A, makeDoc(ID_A, "other"))).rejects.toMatchObject({ code: "DOCUMENT_EXISTS" });
    expect(readFileSync(livePath(ID_A)).equals(before)).toBe(true);
  });

  it("rejects a document whose id differs from the target id", async () => {
    const storage = make();
    await expect(storage.create(ID_A, makeDoc(ID_B, "x"))).rejects.toMatchObject({ code: "INVALID_ID" });
    expect(readdirSync(documentsDir)).toEqual([]);
  });

  it("creates the documents folder when it is missing", async () => {
    rmSync(documentsDir, { recursive: true });
    await make().create(ID_A, makeDoc(ID_A, "new"));
    expect(existsSync(livePath(ID_A))).toBe(true);
  });

  it("reads one document and reports a missing one", async () => {
    const storage = make();
    seedRaw(ID_A, makeDoc(ID_A, "read me"));
    expect((await storage.read(ID_A)).title).toBe("read me");
    await expect(storage.read(ID_B)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("lists only valid .json documents (no temp files, history, notes or broken files)", async () => {
    const warnings: string[] = [];
    const storage = make({ onWarning: (m) => warnings.push(m) });
    seedRaw(ID_A, makeDoc(ID_A, "a"));
    seedRaw(ID_B, makeDoc(ID_B, "b"));
    writeFileSync(path.join(documentsDir, `.${ID_A}.json.123.tmp`), "{}");
    writeFileSync(path.join(documentsDir, "notes.txt"), "not a document");
    writeFileSync(path.join(documentsDir, "33333333-3333-4333-8333-333333333333.json"), "{ broken");
    await storage.update(ID_A, edit("a2")); // creates history, which must not appear in the list
    const titles = (await storage.list()).map((d) => d.title).sort();
    expect(titles).toEqual(["a2", "b"]);
    expect(warnings).toHaveLength(1);
  });

  it.each(["../etc/passwd", "..\\x", "not-a-uuid", "", `${ID_A}/../${ID_B}`, `${ID_A}.json`])(
    "rejects the unsafe id %j before any file access",
    async (bad) => {
      const storage = make();
      await expect(storage.read(bad)).rejects.toMatchObject({ code: "INVALID_ID" });
      await expect(storage.update(bad, edit("x"))).rejects.toMatchObject({ code: "INVALID_ID" });
      await expect(storage.remove(bad)).rejects.toMatchObject({ code: "INVALID_ID" });
      await expect(storage.listHistory(bad)).rejects.toMatchObject({ code: "INVALID_ID" });
      await expect(storage.restore(bad, "1700000000000-0001-aaaaaaaa")).rejects.toMatchObject({ code: "INVALID_ID" });
      expect(existsSync(historyDir)).toBe(false);
    }
  );
});

describe("writeFileAtomic (bytes)", () => {
  it("writes the given bytes exactly, including bytes that are not valid UTF-8", async () => {
    const target = path.join(root, "bytes.bin");
    const bytes = Uint8Array.from([0xff, 0xfe, 0x00, 0x41, 0x0d, 0x0a, 0xc3, 0x28]);
    await writeFileAtomic(target, bytes);
    expect(readFileSync(target).equals(Buffer.from(bytes))).toBe(true);
    expect(readdirSync(root).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });
});

describe("P20 snapshot-before-overwrite (T1.9)", () => {
  // **Validates: Requirements NR7.1, NR7.2, NR7.3, NR7.4, NR7.5, NR7.6**
  type Kind = "save" | "restore" | "remove";
  type Fault = "none" | "open" | "write" | "readback" | "prune";
  interface Step {
    kind: Kind;
    fault: Fault;
    pick: number;
    n: number;
  }
  const stepArb: fc.Arbitrary<Step> = fc.record({
    kind: fc.oneof(
      { weight: 8, arbitrary: fc.constant<Kind>("save") },
      { weight: 2, arbitrary: fc.constant<Kind>("restore") },
      { weight: 1, arbitrary: fc.constant<Kind>("remove") },
    ),
    fault: fc.oneof(
      { weight: 8, arbitrary: fc.constant<Fault>("none") },
      { weight: 1, arbitrary: fc.constantFrom<Fault>("open", "write", "readback") },
      { weight: 1, arbitrary: fc.constant<Fault>("prune") },
    ),
    pick: fc.nat(1000),
    n: fc.nat(100000),
  });

  const faultFs = (fault: Fault): Partial<StorageFs> => {
    switch (fault) {
      case "open":
        return openFails("EIO");
      case "write":
        return handleFails("writeFile");
      case "readback":
        return {
          readFile: (async (p: string, o?: object) => {
            const data = await nodeFs.readFile(p, o as never);
            if (!inHistory(p) || typeof data === "string") return data;
            const altered = Buffer.from(data);
            altered[0] = altered[0] ^ 0xff;
            return altered;
          }) as unknown as ReadFileFn,
        };
      case "prune":
        return { unlink: (async (p: string) => { if (inHistory(p)) throw errno("EPERM"); return nodeFs.unlink(p); }) as unknown as UnlinkFn };
      default:
        return {};
    }
  };

  let maxSnapshots = 0;
  let runIndex = 0;

  /**
   * The retention limit the storage must enforce. It is written out here and not read from
   * DEFAULT_RETENTION, so the model does not depend on the value it checks. The test "defaults to 50"
   * above pins DEFAULT_RETENTION itself.
   */
  const RETENTION = 50;

  /** Adds the last steps of a sequence to a failure, so a shrunk counterexample can be read without a debugger. */
  function withStepLog(error: unknown, log: string[]): unknown {
    if (error instanceof Error) {
      error.message += `\n\nLast steps of this sequence (the last line is the failing step):\n${log.slice(-10).join("\n")}`;
    }
    return error;
  }

  async function runSequence(steps: Step[]): Promise<void> {
    const base = path.join(root, `run-${runIndex++}`);
    documentsDir = path.join(base, "documents");
    historyDir = path.join(base, "history");
    mkdirSync(documentsDir, { recursive: true });
    const log: string[] = [];
    try {
      const clean = make();
      let exists = true;
      seedRaw(ID_A, makeDoc(ID_A, "seed", 2));
      const liveBytes = () => readFileSync(livePath(ID_A));

      // The model of the history: the sha256 every snapshot that must exist has to have, by file name.
      // A hash is recorded when a snapshot is created, from the live bytes read BEFORE the step, never
      // from the snapshot on disk, and it is dropped only when the model says that snapshot is pruned.
      const expectedHash = new Map<string, string>();
      /** The files on disk are exactly the files the model holds, and each still has its recorded hash. */
      const expectRetainedBytes = (files: string[]) => {
        expect([...expectedHash.keys()].sort()).toEqual(files);
        for (const file of files) expect(sha(readSnapshot(ID_A, file))).toBe(expectedHash.get(file));
      };

      for (const [index, step] of steps.entries()) {
        const before = exists ? liveBytes() : null;
        const filesBefore = snapshotFiles(ID_A);
        const injected = step.fault !== "none";
        // A read-back fault would also corrupt the chosen snapshot while restore reads it, so restores use a write fault instead.
        const fault: Fault = step.kind === "restore" && step.fault === "readback" ? "write" : step.fault;
        const storage = injected ? make({ fs: faultFs(fault) }) : clean;

        let restoreTarget: { id: string; bytes: Buffer; hash: string | undefined } | null = null;
        if (step.kind === "restore") {
          const versions = await clean.listHistory(ID_A);
          if (versions.length === 0) continue;
          const v = versions[step.pick % versions.length];
          restoreTarget = {
            id: v.versionId,
            bytes: readSnapshot(ID_A, `${v.versionId}.json`),
            hash: expectedHash.get(`${v.versionId}.json`), // what the model says this snapshot holds
          };
        }

        const run = async () => {
          if (step.kind === "save") {
            return exists ? storage.update(ID_A, edit(`t${step.n}`)) : storage.create(ID_A, makeDoc(ID_A, `t${step.n}`, step.n % 4));
          }
          if (step.kind === "remove") return exists ? storage.remove(ID_A) : undefined;
          return storage.restore(ID_A, restoreTarget!.id);
        };
        if (step.kind === "remove" && !exists) continue;

        const entry = log.push(`#${index} ${step.kind}/${step.fault}: document ${exists ? "exists" : "deleted"}, ${filesBefore.length} snapshots before`) - 1;

        const snapshotFault = injected && step.fault !== "prune" && before !== null;
        if (snapshotFault) {
          // (c) fail closed: SNAPSHOT_FAILED, document and history untouched, nothing partial.
          const error = await run().catch((e: unknown) => e);
          expect(error).toBeInstanceOf(StorageError);
          expect((error as StorageError).code).toBe("SNAPSHOT_FAILED");
          expect(liveBytes().equals(before!)).toBe(true);
          expect(snapshotFiles(ID_A)).toEqual(filesBefore);
          expectRetainedBytes(filesBefore); // nothing added, removed or changed, an excess included
          expect(readdirSync(documentsDir).sort()).toEqual([`${ID_A}.json`]);
          if (filesBefore.length <= RETENTION) expect(snapshotFiles(ID_A).length).toBeLessThanOrEqual(RETENTION);
          log[entry] += ` -> failed closed, ${filesBefore.length} snapshots`;
          continue;
        }

        // (d) a prune failure never fails the operation; any other step must succeed too.
        await run();
        const after = snapshotFiles(ID_A);
        if (step.kind === "remove") exists = false;
        else exists = true;

        // The history this step must leave, from the history before it and the storage rules. The one
        // new file name is read from `after` (its count and its place are asserted below); every other
        // name comes from `filesBefore`.
        //  - A snapshot of the replaced or deleted file is added only when a live file existed.
        //    create() (a save of a deleted document) and a restore of a deleted document add none.
        //  - The new snapshot is the newest one.
        //  - update, delete and restore call prune(). create() does not: that describes the current
        //    implementation, it is not something the storage contract promises.
        //  - prune() keeps the newest RETENTION snapshots. An injected prune fault makes every
        //    unlink in the history fail, so nothing is removed, but only when there is an excess:
        //    with no excess prune() never unlinks anything.
        const added = after.filter((f) => !filesBefore.includes(f));
        expect(added).toHaveLength(before !== null ? 1 : 0);
        const unpruned = [...filesBefore, ...added];
        expect([...unpruned].sort()).toEqual(unpruned); // the added snapshot sorts last: it is the newest
        const pruneRuns = step.kind !== "save" || before !== null;
        const pruneBlocked = injected && step.fault === "prune";
        const excess = unpruned.length > RETENTION;
        const expected = pruneRuns && !(pruneBlocked && excess) ? unpruned.slice(-RETENTION) : unpruned;
        // Exactly these files remain: the newest snapshots, never an arbitrary subset.
        expect(after).toEqual(expected);
        // Bytes: the new snapshot must hold the file that was replaced or deleted, and every snapshot
        // that survives must still hold what it held. Pruned snapshots leave the model.
        if (before !== null) expectedHash.set(added[0], sha(before));
        for (const name of [...expectedHash.keys()]) if (!expected.includes(name)) expectedHash.delete(name);
        expectRetainedBytes(after);

        if (before !== null) {
          // (a) the newest snapshot is the exact file that was just replaced or deleted.
          expect(after.length).toBeGreaterThan(0);
          const newest = readSnapshot(ID_A, after.at(-1)!);
          expect(newest.equals(before)).toBe(true);
          expect(sha(newest)).toBe(sha(before));
          if (!(injected && step.fault === "prune") && filesBefore.length < RETENTION) expect(after.length).toBe(filesBefore.length + 1);
        } else {
          // Nothing was replaced: no snapshot is added. Pruning may still remove old ones (restore of a
          // deleted document), so the history is a trimmed copy of what it was, never a new file.
          expect(added).toEqual([]);
          expect(after.every((f) => filesBefore.includes(f))).toBe(true);
        }
        if (step.kind === "remove") expect(existsSync(livePath(ID_A))).toBe(false);
        // (e) restore is byte-exact to the chosen snapshot, as the model recorded it and as read from disk.
        if (restoreTarget) {
          expect(restoreTarget.hash).toBeDefined();
          expect(sha(liveBytes())).toBe(restoreTarget.hash);
          expect(liveBytes().equals(restoreTarget.bytes)).toBe(true);
          expect(sha(liveBytes())).toBe(sha(restoreTarget.bytes));
        }
        // (b) never more than RETENTION snapshots once a prune ran and was not blocked. More may remain only
        // after a blocked prune, or after create(), which does not prune.
        if (pruneRuns && !pruneBlocked) expect(after.length).toBeLessThanOrEqual(RETENTION);
        // A blocked prune may leave extras (allowed above), so only count settled states.
        if (after.length <= RETENTION) maxSnapshots = Math.max(maxSnapshots, after.length);
        expect(readdirSync(documentsDir).filter((n) => n.endsWith(".tmp"))).toEqual([]);
        log[entry] += ` -> ${after.length} snapshots`;
      }
    } catch (error) {
      throw withStepLog(error, log);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }

  it("P20: snapshots are byte-exact, bounded at 50, fail closed and restore exactly", async () => {
    maxSnapshots = 0;
    await fc.assert(
      fc.asyncProperty(fc.array(stepArb, { minLength: 60, maxLength: 85 }), async (steps) => {
        await runSequence(steps);
      }),
      { numRuns: 6 },
    );
    expect(maxSnapshots).toBe(RETENTION); // the sequences are long enough to reach the limit
  }, 120_000);

  it("P20: an injected snapshot failure on a lone save, restore and delete fails closed (examples)", async () => {
    const steps: Step[] = [
      ...Array.from({ length: 3 }, (_, n): Step => ({ kind: "save", fault: "none", pick: 0, n })),
      { kind: "save", fault: "open", pick: 0, n: 9 },
      { kind: "restore", fault: "write", pick: 0, n: 0 },
      { kind: "remove", fault: "readback", pick: 0, n: 0 },
      { kind: "save", fault: "prune", pick: 0, n: 10 },
    ];
    await runSequence(steps);
  });

  // -------------------------------------------------------------------------------------------
  // The history after a failed prune, deterministically.
  //
  // A failed prune leaves more than RETENTION snapshots and never fails the operation. The next
  // update, delete or restore that prunes successfully keeps the NEWEST RETENTION. A restore of a
  // deleted document makes no snapshot but still prunes. These tests call the storage directly, so
  // they do not depend on the model inside runSequence.
  // -------------------------------------------------------------------------------------------

  describe("a failed prune leaves extras until the next operation that prunes", () => {
    /** `count` successful updates of the seeded document: `count` snapshots. Returns versions 0..count (the live bytes after each). */
    async function fillTo(count: number, storage: DocumentStorage): Promise<Buffer[]> {
      const versions: Buffer[] = [seedRaw(ID_A, makeDoc(ID_A, "v0"))];
      for (let i = 1; i <= count; i++) {
        await storage.update(ID_A, edit(`v${i}`));
        versions.push(readFileSync(livePath(ID_A)));
      }
      return versions;
    }
    const stuck = () => make({ fs: faultFs("prune") }); // every unlink in the history fails
    /** `files` must be the snapshots of versions[from], versions[from + 1], ... in that order, byte for byte. */
    const expectSnapshotsOf = (files: string[], versions: Buffer[], from: number) =>
      files.forEach((file, i) => expect(readSnapshot(ID_A, file).equals(versions[from + i])).toBe(true));

    it("a failed prune leaves 51 snapshots and the operation still succeeds; create() does not remove them", async () => {
      const clean = make();
      await fillTo(RETENTION, clean);
      const full = snapshotFiles(ID_A);
      expect(full).toHaveLength(RETENTION);

      await stuck().remove(ID_A); // snapshot made (51), prune blocked
      expect(existsSync(livePath(ID_A))).toBe(false);
      const dirtyFiles = snapshotFiles(ID_A);
      expect(dirtyFiles).toEqual([...full, expect.any(String)]);
      expect(dirtyFiles).toHaveLength(RETENTION + 1);

      // CHARACTERISATION of the current implementation, not a storage requirement: create() does not
      // call prune(), so it leaves the excess alone. The contract only says the newest RETENTION are kept.
      // If create() is ever changed to prune, this assertion is expected to change with it.
      await clean.create(ID_A, makeDoc(ID_A, "reborn", 1));
      expect(snapshotFiles(ID_A)).toEqual(dirtyFiles);
    });

    it("restoring a deleted document adds no snapshot, and its prune keeps the newest 50", async () => {
      const clean = make();
      await fillTo(RETENTION, clean);
      await stuck().remove(ID_A);
      const dirtyFiles = snapshotFiles(ID_A);
      expect(dirtyFiles).toHaveLength(RETENTION + 1);

      const chosen = (await clean.listHistory(ID_A))[5]; // newest first: a snapshot that survives pruning
      const chosenBytes = readSnapshot(ID_A, `${chosen.versionId}.json`);
      await clean.restore(ID_A, chosen.versionId);

      expect(snapshotFiles(ID_A)).toEqual(dirtyFiles.slice(1)); // no new file; only the oldest was removed
      expect(readFileSync(livePath(ID_A)).equals(chosenBytes)).toBe(true);
    });

    it("an update clears the extras and keeps the newest 50, byte for byte", async () => {
      const clean = make();
      const versions = await fillTo(RETENTION, clean); // snapshots of v0..v49
      await stuck().update(ID_A, edit("stuck-1")); // 51
      versions.push(readFileSync(livePath(ID_A)));
      await stuck().update(ID_A, edit("stuck-2")); // 52
      versions.push(readFileSync(livePath(ID_A)));
      expect(snapshotFiles(ID_A)).toHaveLength(RETENTION + 2);

      await clean.update(ID_A, edit("clean")); // 53 before pruning
      const kept = snapshotFiles(ID_A);
      expect(kept).toHaveLength(RETENTION);
      // 53 snapshots were taken (of versions 0..52). The newest 50 are the snapshots of versions 3..52.
      expectSnapshotsOf(kept, versions, 3);
    });

    it("a delete clears the extras and keeps the newest 50", async () => {
      const clean = make();
      const versions = await fillTo(RETENTION, clean);
      await stuck().update(ID_A, edit("stuck")); // 51
      versions.push(readFileSync(livePath(ID_A)));
      expect(snapshotFiles(ID_A)).toHaveLength(RETENTION + 1);

      await clean.remove(ID_A); // snapshot of the live file (version 51), then prune
      const kept = snapshotFiles(ID_A);
      expect(kept).toHaveLength(RETENTION);
      expect(existsSync(livePath(ID_A))).toBe(false);
      // Snapshots of versions 0..51 exist (52). The newest 50 are versions 2..51.
      expectSnapshotsOf(kept, versions, 2);
    });

    it("restoring a deleted document with a short history makes no snapshot and removes none", async () => {
      const clean = make();
      await fillTo(3, clean);
      await clean.remove(ID_A);
      const before = snapshotFiles(ID_A);
      expect(before).toHaveLength(4);
      await clean.restore(ID_A, (await clean.listHistory(ID_A))[2].versionId);
      expect(snapshotFiles(ID_A)).toEqual(before);
    });

    it("a snapshot failure while the history is over the limit changes nothing; the next success keeps the newest 50", async () => {
      const clean = make();
      const versions = await fillTo(RETENTION, clean); // snapshots of v0..v49
      await stuck().update(ID_A, edit("stuck")); // snapshot of v50, prune blocked: 51
      versions.push(readFileSync(livePath(ID_A))); // version 51 is live
      const dirtyFiles = snapshotFiles(ID_A);
      expect(dirtyFiles).toHaveLength(RETENTION + 1);
      expectSnapshotsOf(dirtyFiles, versions, 0);

      // The safety snapshot cannot be written, so the update fails closed.
      const error = await make({ fs: faultFs("open") }).update(ID_A, edit("refused")).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(StorageError);
      expect((error as StorageError).code).toBe("SNAPSHOT_FAILED");
      expect(readFileSync(livePath(ID_A)).equals(versions[51])).toBe(true);
      expect(readdirSync(documentsDir).sort()).toEqual([`${ID_A}.json`]);
      // The excess is still there and still reported: the same 51 files, unchanged, nothing pruned or added.
      expect(snapshotFiles(ID_A)).toEqual(dirtyFiles);
      expectSnapshotsOf(snapshotFiles(ID_A), versions, 0);
      expect(await clean.listHistory(ID_A)).toHaveLength(RETENTION + 1);

      await clean.update(ID_A, edit("clean")); // snapshot of v51: 52, then prune
      const kept = snapshotFiles(ID_A);
      expect(kept).toHaveLength(RETENTION);
      expectSnapshotsOf(kept, versions, 2); // the newest 50 of versions 0..51
    });

    it("a restore over a live document while the history is over the limit keeps a safety snapshot and the newest 50", async () => {
      const clean = make();
      const versions = await fillTo(RETENTION, clean); // snapshots of v0..v49
      await stuck().update(ID_A, edit("stuck")); // snapshot of v50, prune blocked: 51
      versions.push(readFileSync(livePath(ID_A))); // version 51 is live
      const dirtyFiles = snapshotFiles(ID_A);
      expect(dirtyFiles).toHaveLength(RETENTION + 1);

      // Newest first, so position 10 is the 11th newest of 51: the snapshot of version 40.
      const chosen = (await clean.listHistory(ID_A))[10];
      await clean.restore(ID_A, chosen.versionId);

      expect(readFileSync(livePath(ID_A)).equals(versions[40])).toBe(true); // the restored bytes
      const kept = snapshotFiles(ID_A);
      expect(kept).toHaveLength(RETENTION);
      // The safety snapshot: exactly one new file, the newest, holding the document that was replaced.
      const added = kept.filter((f) => !dirtyFiles.includes(f));
      expect(added).toHaveLength(1);
      expect(added[0]).toBe(kept.at(-1));
      expect(readSnapshot(ID_A, added[0]).equals(versions[51])).toBe(true);
      // 52 snapshots (versions 0..51) were taken. The newest 50 are versions 2..51.
      expectSnapshotsOf(kept, versions, 2);
    });

    // The same situations through the sequence runner of the property test. These are the sequences that
    // exposed the original bookkeeping error, plus the other ways out of an over-limit history. runSequence
    // asserts the exact history and the bytes of every snapshot after each step, and names the failing
    // step in its error message.
    const mk = (kind: Kind, fault: Fault = "none", n = 0, pick = 0): Step => ({ kind, fault, pick, n });
    const saves = (count: number): Step[] => Array.from({ length: count }, (_, n) => mk("save", "none", n));
    it.each<[string, Step[]]>([
      ["a failed prune on delete, then restore of the deleted document", [...saves(RETENTION), mk("remove", "prune"), mk("restore")]],
      ["a failed prune on delete, then create, then update", [...saves(RETENTION), mk("remove", "prune"), mk("save", "none", 1), mk("save", "none", 2)]],
      ["a failed prune on update, then update", [...saves(RETENTION), mk("save", "prune", 1), mk("save", "none", 2)]],
      ["a failed prune on update, then delete", [...saves(RETENTION), mk("save", "prune", 1), mk("remove")]],
      [
        "three failed prunes, then one successful update",
        [...saves(RETENTION), mk("save", "prune", 1), mk("save", "prune", 2), mk("save", "prune", 3), mk("save", "none", 4)],
      ],
      ["a failed prune, then a fail-closed update, then update", [...saves(RETENTION), mk("save", "prune", 1), mk("save", "open", 2), mk("save", "none", 3)]],
      ["a failed prune, then restore over a live document", [...saves(RETENTION), mk("save", "prune", 1), mk("restore")]],
      [
        "a failed prune, a second blocked prune on restore, then update",
        [...saves(RETENTION), mk("save", "prune", 1), mk("restore", "prune"), mk("save", "none", 2)],
      ],
      ["a failed prune, then restore of the oldest snapshot, which the same prune removes", [...saves(RETENTION), mk("save", "prune", 1), mk("restore", "none", 0, RETENTION)]],
      ["prune faults with nothing to prune", [...saves(3), mk("save", "prune", 1), mk("remove", "prune"), mk("restore", "prune")]],
    ])("model: %s", async (_name, steps) => {
      await runSequence(steps);
    });
  });
});
