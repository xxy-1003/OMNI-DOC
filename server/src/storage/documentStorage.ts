/**
 * Document storage with verified snapshots.
 *
 * All access to stored documents goes through this module. Rules:
 *
 *  - Before a stored document is replaced, restored over, or deleted, an exact
 *    byte copy of the file being replaced is written to the history folder and
 *    read back and compared. If that cannot be done, the operation does not
 *    happen and the stored document is left untouched ("fail closed").
 *  - A snapshot is created with exclusive create ("wx"), so an existing
 *    snapshot is never overwritten. Snapshot names sort chronologically.
 *  - The newest `retention` snapshots (default 50) are kept per document.
 *    A failure while pruning is reported but never fails the operation.
 *  - Operations on one document id run one at a time, so "snapshot, then
 *    write" cannot interleave with another writer in this process.
 *
 * Layout:  <documentsDir>/<id>.json        live documents
 *          <historyDir>/<id>/<name>.json   snapshots, oldest to newest by name
 *
 * Owner scope (design 16.4, T13.3). Callers never get a store for "the" data root. They ask a
 * StorageManager for the store of one owner: `storageFor(ownerId)`.
 *
 *  - local / sandbox: the only owner is "local" and its store is the existing data root
 *    (<root>/documents, <root>/history). Nothing is moved or created.
 *  - hosted: the owner is an account id. Its store is <hostedRoot>/workspaces/<accountId>/
 *    with documents/ and history/ below it. The account id must pass `isAccountId`
 *    and a second, local shape check, so it can never hold a separator or "..".
 *
 * A store only addresses its own folder, and its locks are its own, so locks are per
 * (owner, document id). Another owner's document id is simply a missing file.
 * `createDocumentStorage` builds ONE such store from explicit folders. It is the building
 * block used by the manager; routes never call it.
 *
 * Fairness caps (T13.4, see ./workspaceLimits for the reasoning). Hosted stores get a quota:
 * document count, bytes per document and total live bytes, with a smaller count for an unverified
 * account (`storageFor(ownerId, { verified })`). The check runs inside the store, under one lock per
 * workspace, before any file or snapshot is written. A write that keeps or shrinks a document is
 * always allowed and delete is never refused. A refusal is a StorageError WORKSPACE_LIMIT whose
 * `limit` is a code and which carries no number.
 */
import { createHash, randomBytes } from "node:crypto";
import * as nodeFs from "node:fs/promises";
import path from "node:path";
import { OmniDocumentSchema, StrictOmniDocumentSchema } from "../../../shared/document";
import type { OmniDocument } from "../../../shared/document";
import { writeFileAtomic, writeJsonAtomic, type AtomicWriteDeps } from "../writeJsonAtomic";
import { logError } from "../http/logging";
import { assertNotProtected, defaultProtectedDirs } from "../config";
import {
  DEFAULT_WORKSPACE_LIMITS,
  WORKSPACE_LIMIT_MESSAGE,
  quotaFor,
  type WorkspaceLimitCode,
  type WorkspaceLimits,
  type WorkspaceQuota,
} from "./workspaceLimits";

export const DEFAULT_RETENTION = 50;
/** All mutating operations of a store with a quota share this one lock (count and total are workspace-wide). */
const WORKSPACE_LOCK_KEY = "\0workspace";
const MAX_NAME_ATTEMPTS = 5;
const TRANSIENT_CODES = new Set(["EBUSY", "EPERM"]);
const TRANSIENT_DELAYS_MS = [10, 20, 40, 80];

export const DOCUMENT_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/** A snapshot name without extension: <13-digit epoch ms>-<4-digit counter>-<8 hex>. */
export const VERSION_ID_PATTERN = /^\d{13}-\d{4}-[0-9a-f]{8}$/;

export type StorageErrorCode =
  | "SNAPSHOT_FAILED"
  | "DOCUMENT_EXISTS"
  | "VERSION_NOT_FOUND"
  | "INVALID_ID"
  | "INVALID_VERSION"
  | "RESTORE_FAILED"
  | "INVALID_OWNER"
  | "WORKSPACE_REFUSED"
  | "WORKSPACE_LIMIT";

export class StorageError extends Error {
  readonly code: StorageErrorCode;
  /** Set when code is WORKSPACE_LIMIT: which cap was hit. Never a number. */
  readonly limit?: WorkspaceLimitCode;
  constructor(code: StorageErrorCode, message: string, options?: { cause?: unknown; limit?: WorkspaceLimitCode }) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "StorageError";
    this.code = code;
    if (options?.limit) this.limit = options.limit;
  }
}

export function isStorageError(error: unknown, code?: StorageErrorCode): error is StorageError {
  return error instanceof StorageError && (code === undefined || error.code === code);
}

/** The file-system functions the storage uses. Replaceable in tests. */
export type StorageFs = Pick<typeof nodeFs, "mkdir" | "open" | "readFile" | "readdir" | "unlink" | "stat">;

export interface StorageOptions {
  documentsDir: string;
  historyDir: string;
  /** Snapshots kept per document. Default 50. */
  retention?: number;
  /** Test hooks. */
  fs?: Partial<StorageFs>;
  atomic?: AtomicWriteDeps;
  now?: () => number;
  snapshotName?: () => string;
  onWarning?: (message: string, error?: unknown) => void;
  /**
   * Hosted workspaces only (T13.4). Absent: no caps (local, sandbox, plain unit tests). With a quota
   * every mutating operation runs under one workspace lock, is checked BEFORE any file or snapshot is
   * written, and the live-document usage is cached and updated on every write and delete.
   */
  quota?: WorkspaceQuota;
}

export interface VersionInfo {
  versionId: string;
  savedAt: string;
  title: string | null;
  blockCount: number | null;
}

export interface DocumentStorage {
  readonly documentsDir: string;
  readonly historyDir: string;
  readonly retention: number;
  ensure(): Promise<void>;
  list(): Promise<OmniDocument[]>;
  read(id: string): Promise<OmniDocument>;
  create(id: string, document: OmniDocument): Promise<void>;
  /** Replace a stored document with a verified snapshot of the old one first. */
  update(id: string, producer: (existing: OmniDocument) => OmniDocument | Promise<OmniDocument>): Promise<OmniDocument>;
  overwrite(id: string, document: OmniDocument): Promise<OmniDocument>;
  remove(id: string): Promise<void>;
  listHistory(id: string): Promise<VersionInfo[]>;
  restore(id: string, versionId: string): Promise<OmniDocument>;
  /** A view of this same workspace (same files, locks and usage cache) that enforces another quota. */
  withQuota?(quota: WorkspaceQuota): DocumentStorage;
}

const errorCode = (error: unknown): string | undefined => (error as NodeJS.ErrnoException | undefined)?.code;
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function retryTransient<T>(operation: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      const code = errorCode(error);
      const transient = process.platform === "win32" && code !== undefined && TRANSIENT_CODES.has(code);
      if (!transient || attempt >= TRANSIENT_DELAYS_MS.length) throw error;
      await sleep(TRANSIENT_DELAYS_MS[attempt]);
    }
  }
}

export function createDocumentStorage(options: StorageOptions): DocumentStorage {
  const { documentsDir, historyDir } = options;
  const retention = options.retention ?? DEFAULT_RETENTION;
  const fs: StorageFs = { ...nodeFs, ...options.fs };
  const now = options.now ?? Date.now;
  const warn =
    options.onWarning ??
    ((message: string, error?: unknown) => logError(`[storage] ${message}`, error));

  let lastStamp = 0;
  let counter = 0;
  const locks = new Map<string, Promise<unknown>>();

  function assertId(id: string): void {
    if (typeof id !== "string" || !DOCUMENT_ID_PATTERN.test(id)) {
      throw new StorageError("INVALID_ID", "Invalid document ID.");
    }
  }
  function assertVersion(versionId: string): void {
    if (typeof versionId !== "string" || !VERSION_ID_PATTERN.test(versionId)) {
      throw new StorageError("INVALID_VERSION", "Invalid version ID.");
    }
  }
  const docPath = (id: string) => path.join(documentsDir, `${id}.json`);
  const historyPath = (id: string) => path.join(historyDir, id);

  /** Run `task` after every earlier task for the same id has finished. */
  function withLock<T>(id: string, task: () => Promise<T>): Promise<T> {
    const previous = locks.get(id) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(task);
    const tail = run.catch(() => undefined);
    locks.set(id, tail);
    void tail.then(() => {
      if (locks.get(id) === tail) locks.delete(id);
    });
    return run;
  }

  function nextSnapshotName(): string {
    if (options.snapshotName) return options.snapshotName();
    const stamp = Math.max(now(), lastStamp); // never goes backwards within this process
    lastStamp = stamp;
    counter = (counter + 1) % 10000;
    return `${String(stamp).padStart(13, "0")}-${String(counter).padStart(4, "0")}-${randomBytes(4).toString("hex")}`;
  }

  async function snapshotNames(id: string): Promise<string[]> {
    let names: string[];
    try {
      names = await fs.readdir(historyPath(id));
    } catch (error) {
      if (errorCode(error) === "ENOENT") return [];
      throw error;
    }
    return names
      .filter((n) => n.endsWith(".json") && VERSION_ID_PATTERN.test(n.slice(0, -".json".length)))
      .map((n) => n.slice(0, -".json".length))
      .sort();
  }

  /**
   * Write `bytes` as a new snapshot of document `id`, then read it back and compare.
   * Returns the version id. On any failure the partial snapshot is removed and a
   * SNAPSHOT_FAILED error is thrown; the caller must then not touch the document.
   */
  async function createSnapshot(id: string, bytes: Uint8Array): Promise<string> {
    const fail = (error: unknown) =>
      new StorageError(
        "SNAPSHOT_FAILED",
        "A safety snapshot of the existing document could not be created.",
        { cause: error }
      );
    const dir = historyPath(id);
    try {
      await fs.mkdir(dir, { recursive: true });
    } catch (error) {
      throw fail(error);
    }

    for (let attempt = 0; attempt < MAX_NAME_ATTEMPTS; attempt++) {
      const name = nextSnapshotName();
      if (!VERSION_ID_PATTERN.test(name)) throw fail(new Error(`Invalid snapshot name "${name}".`));
      const file = path.join(dir, `${name}.json`);

      let handle: Awaited<ReturnType<StorageFs["open"]>> | undefined;
      try {
        handle = await retryTransient(() => fs.open(file, "wx")); // exclusive: never replaces a snapshot
      } catch (error) {
        if (errorCode(error) === "EEXIST") continue; // taken: try another name, never reuse it
        throw fail(error);
      }

      try {
        await handle.writeFile(bytes);
        await handle.sync();
        await handle.close();
        handle = undefined;
        const readBack = await retryTransient(() => fs.readFile(file));
        if (readBack.length !== bytes.length || sha256(readBack) !== sha256(bytes)) {
          throw new Error("The snapshot does not match the document it was copied from.");
        }
        return name;
      } catch (error) {
        if (handle) await handle.close().catch(() => undefined);
        await fs.unlink(file).catch(() => undefined); // our own, just-created, unusable snapshot
        throw fail(error);
      }
    }
    throw fail(new Error("Could not find an unused snapshot name."));
  }

  /** Keep the newest `retention` snapshots. Never throws. */
  async function prune(id: string): Promise<void> {
    try {
      const names = await snapshotNames(id);
      const excess = names.length - retention;
      for (let i = 0; i < excess; i++) {
        await fs.unlink(path.join(historyPath(id), `${names[i]}.json`));
      }
    } catch (error) {
      warn(`Could not prune snapshots for ${id}; the operation itself succeeded.`, error);
    }
  }

  function parseDocument(bytes: Uint8Array): OmniDocument {
    return OmniDocumentSchema.parse(JSON.parse(Buffer.from(bytes).toString("utf8")));
  }

  /* Usage of the live documents: size of every <id>.json and their sum. Loaded once, lazily, by
   * stat-ing the documents folder (always under the workspace lock), then kept current by every
   * write, restore and delete. Shared by every quota view of this workspace. */
  type Usage = { sizes: Map<string, number>; total: number };
  let usage: Usage | null = null;

  async function loadUsage(): Promise<Usage> {
    if (usage) return usage;
    let names: string[] = [];
    try {
      names = await fs.readdir(documentsDir);
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
    }
    const loaded: Usage = { sizes: new Map(), total: 0 };
    for (const name of names) {
      if (!name.endsWith(".json") || name.startsWith(".")) continue;
      try {
        const info = await fs.stat(path.join(documentsDir, name));
        if (!info.isFile()) continue;
        loaded.sizes.set(name.slice(0, -".json".length), info.size);
        loaded.total += info.size;
      } catch (error) {
        if (errorCode(error) !== "ENOENT") throw error;
      }
    }
    usage = loaded;
    return loaded;
  }
  function setSize(u: Usage, id: string, bytes: number): void {
    u.total += bytes - (u.sizes.get(id) ?? 0);
    u.sizes.set(id, bytes);
  }
  function dropSize(id: string): void {
    if (!usage) return;
    usage.total -= usage.sizes.get(id) ?? 0;
    usage.sizes.delete(id);
  }

  /**
   * Refuse BEFORE anything is written. A write that keeps or shrinks the stored size is always
   * allowed, so a user at a cap can still edit down and free space. Order: size, count, total.
   */
  function admit(u: Usage, id: string, newBytes: number, quota: WorkspaceQuota): void {
    const existing = u.sizes.get(id);
    if (existing !== undefined && newBytes <= existing) return;
    const refuse = (limit: WorkspaceLimitCode) => new StorageError("WORKSPACE_LIMIT", WORKSPACE_LIMIT_MESSAGE, { limit });
    if (newBytes > quota.maxDocBytes) throw refuse("DOC_SIZE");
    if (existing === undefined && u.sizes.size >= quota.maxDocs) throw refuse(quota.countLimit);
    if (u.total + newBytes - (existing ?? 0) > quota.maxTotalBytes) throw refuse("WORKSPACE_SIZE");
  }
  const serializedBytes = (document: OmniDocument): number => Buffer.byteLength(JSON.stringify(document, null, 2), "utf8");

  function build(quota: WorkspaceQuota | undefined): DocumentStorage {
  /** Locks per document id, or one workspace-wide lock when this store has a quota. */
  const lock = <T>(id: string, task: () => Promise<T>): Promise<T> => withLock(quota ? WORKSPACE_LOCK_KEY : id, task);

  const storage: DocumentStorage = {
    documentsDir,
    historyDir,
    retention,

    withQuota: (next) => build(next),

    async ensure() {
      await fs.mkdir(documentsDir, { recursive: true });
    },

    async list() {
      await storage.ensure();
      const files = await fs.readdir(documentsDir);
      const documents: OmniDocument[] = [];
      for (const file of files) {
        if (!file.endsWith(".json")) continue;
        try {
          documents.push(parseDocument(await fs.readFile(path.join(documentsDir, file))));
        } catch (error) {
          warn(`Unable to read ${file}`, error);
        }
      }
      return documents;
    },

    async read(id) {
      assertId(id);
      return parseDocument(await fs.readFile(docPath(id)));
    },

    async create(id, document) {
      assertId(id);
      const valid = StrictOmniDocumentSchema.parse(document);
      if (valid.id !== id) throw new StorageError("INVALID_ID", "The document id does not match the target id.");
      return lock(id, async () => {
        try {
          await fs.stat(docPath(id));
          throw new StorageError("DOCUMENT_EXISTS", "A document with this id already exists. Nothing was overwritten.");
        } catch (error) {
          if (isStorageError(error)) throw error;
          if (errorCode(error) !== "ENOENT") throw error;
        }
        let bytes = 0;
        if (quota) {
          const u = await loadUsage();
          bytes = serializedBytes(valid);
          admit(u, id, bytes, quota); // before the folder or any file is created
        }
        await storage.ensure();
        await writeJsonAtomic(docPath(id), valid, options.atomic);
        if (quota && usage) setSize(usage, id, bytes);
      });
    },

    async update(id, producer) {
      assertId(id);
      return lock(id, async () => {
        const file = docPath(id);
        const raw = await fs.readFile(file); // ENOENT: there is nothing to overwrite
        const existing = parseDocument(raw);
        // Validation happens before anything is written or snapshotted.
        const next = OmniDocumentSchema.parse(await producer(existing));
        if (next.id !== id) throw new StorageError("INVALID_ID", "The document id does not match the stored document.");
        let bytes = 0;
        if (quota) {
          const u = await loadUsage();
          setSize(u, id, raw.length); // the file on disk is the truth
          bytes = serializedBytes(next);
          admit(u, id, bytes, quota); // a refusal creates no snapshot and writes nothing
        }
        await createSnapshot(id, raw); // throws SNAPSHOT_FAILED: the document is left as it is
        await writeJsonAtomic(file, next, options.atomic);
        if (quota && usage) setSize(usage, id, bytes);
        await prune(id);
        return next;
      });
    },

    async overwrite(id, document) {
      return storage.update(id, () => document);
    },

    async remove(id) {
      assertId(id);
      return lock(id, async () => {
        const file = docPath(id);
        const raw = await fs.readFile(file); // ENOENT: nothing to delete, no snapshot
        await createSnapshot(id, raw);
        await fs.unlink(file);
        dropSize(id); // delete is never refused by a cap, and frees its space at once
        await prune(id);
      });
    },

    async listHistory(id) {
      assertId(id);
      const names = (await snapshotNames(id)).reverse(); // newest first
      const versions: VersionInfo[] = [];
      for (const name of names) {
        let title: string | null = null;
        let blockCount: number | null = null;
        try {
          const doc = parseDocument(await fs.readFile(path.join(historyPath(id), `${name}.json`)));
          title = doc.title;
          blockCount = doc.blocks.length;
        } catch {
          // listed anyway: an unreadable snapshot is still a snapshot
        }
        versions.push({
          versionId: name,
          savedAt: new Date(Number(name.slice(0, 13))).toISOString(),
          title,
          blockCount,
        });
      }
      return versions;
    },

    async restore(id, versionId) {
      assertId(id);
      assertVersion(versionId);
      return lock(id, async () => {
        const snapshotFile = path.join(historyPath(id), `${versionId}.json`);
        let snapshotBytes: Buffer;
        try {
          snapshotBytes = await fs.readFile(snapshotFile);
        } catch (error) {
          if (errorCode(error) === "ENOENT") throw new StorageError("VERSION_NOT_FOUND", "Version not found.");
          throw error;
        }

        let restored: OmniDocument;
        try {
          restored = parseDocument(snapshotBytes);
        } catch (error) {
          throw new StorageError("RESTORE_FAILED", "That snapshot is not a valid document and was not restored.", { cause: error });
        }
        if (restored.id !== id) {
          throw new StorageError("RESTORE_FAILED", "That snapshot belongs to a different document and was not restored.");
        }

        const file = docPath(id);
        let live: Buffer | null = null;
        try {
          live = await fs.readFile(file);
        } catch (error) {
          if (errorCode(error) !== "ENOENT") throw error; // a deleted document can be restored
        }
        if (quota) {
          const u = await loadUsage();
          if (live) setSize(u, id, live.length);
          else dropSize(id);
          admit(u, id, snapshotBytes.length, quota); // before the safety snapshot and before any write
        }
        if (live) await createSnapshot(id, live); // keep what is being replaced; fail closed

        await storage.ensure();
        await writeFileAtomic(file, snapshotBytes, options.atomic);

        const written = await fs.readFile(file);
        if (quota && usage) setSize(usage, id, written.length);
        if (written.length !== snapshotBytes.length || sha256(written) !== sha256(snapshotBytes)) {
          // Put back what was there and report the failure.
          if (live) await writeFileAtomic(file, live, options.atomic).catch(() => undefined);
          if (quota && usage) {
            if (live) setSize(usage, id, live.length);
            else dropSize(id);
          }
          throw new StorageError("RESTORE_FAILED", "The restored file did not match the snapshot. The previous version was put back.");
        }
        await prune(id);
        return restored;
      });
    },
  };

  return storage;
  }

  return build(options.quota);
}

/* ------------------------------------------------------------------------------------------
 * Owner scope (T13.3)
 * ---------------------------------------------------------------------------------------- */

/** The implicit owner of local and sandbox mode. Maps to the existing data root. */
export const LOCAL_OWNER_ID = "local";
/** Folder below the hosted root that holds one folder per account. Fixed, never from a request. */
export const WORKSPACES_DIR = "workspaces";
/** Second, local shape check for an account id (UUID text: hex and dashes only). */
const SAFE_ACCOUNT_SEGMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Anything that can give the store of one owner. Routes depend on this and nothing else. */
export interface StorageSource {
  /**
   * `verified: false` selects the smaller allowance of an unverified account (hosted). Omitted
   * means verified; the routes always pass the owner's flag. Local and sandbox ignore it (no caps).
   */
  storageFor(ownerId: string, scope?: { verified?: boolean }): DocumentStorage;
}

export interface WorkspaceDeletionOptions {
  /** Count only; remove nothing. */
  dryRun?: boolean;
}

/** Counts only. No path, name or content. */
export interface WorkspaceDeletionResult {
  dryRun: boolean;
  /** False when the account had no workspace folder. */
  existed: boolean;
  documents: number;
  snapshots: number;
  files: number;
  directories: number;
}

export interface StorageManager extends StorageSource {
  readonly mode: "local" | "hosted";
  /**
   * Hosted only (T13.23 hook, not wired to any route): remove one account's whole folder.
   * Refuses anything outside <hostedRoot>/workspaces. Returns counts only.
   */
  deleteWorkspace(accountId: string, options?: WorkspaceDeletionOptions): Promise<WorkspaceDeletionResult>;
}

type ScopeOptions = Omit<StorageOptions, "documentsDir" | "historyDir">;

export type StorageManagerOptions = (
  | { mode: "local"; documentsDir: string; historyDir: string }
  | {
      mode: "hosted";
      hostedRoot: string;
      /** accountStore.isAccountId, injected so this module never loads the SQLite driver. */
      isAccountId: (value: unknown) => boolean;
      /** Directories the hosted root must not be or lie inside. Defaults to the sandbox guard's list. */
      protectedDirs?: readonly string[];
      /** Fairness caps per workspace. Default: DEFAULT_WORKSPACE_LIMITS. Hosted only. */
      limits?: WorkspaceLimits;
    }
) & { scope?: ScopeOptions };

function assertAccountSegment(accountId: unknown, isAccountId: (value: unknown) => boolean): string {
  if (typeof accountId !== "string" || !SAFE_ACCOUNT_SEGMENT.test(accountId) || !isAccountId(accountId)) {
    throw new StorageError("INVALID_OWNER", "Invalid owner.");
  }
  return accountId;
}

/** True when `child` is strictly inside `parent` (lexical, case-folded on Windows). */
function isStrictlyInside(child: string, parent: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

export function createStorageManager(options: StorageManagerOptions): StorageManager {
  const scopeOptions: ScopeOptions = options.scope ?? {};

  if (options.mode === "local") {
    const local = createDocumentStorage({
      ...scopeOptions,
      documentsDir: options.documentsDir,
      historyDir: options.historyDir,
    });
    return {
      mode: "local",
      storageFor(ownerId) {
        if (ownerId !== LOCAL_OWNER_ID) throw new StorageError("INVALID_OWNER", "Invalid owner.");
        return local;
      },
      async deleteWorkspace() {
        throw new StorageError("WORKSPACE_REFUSED", "Workspaces are only deleted in hosted mode.");
      },
    };
  }

  const hostedRoot = path.resolve(options.hostedRoot);
  const workspacesRoot = path.join(hostedRoot, WORKSPACES_DIR);
  const protectedDirs = options.protectedDirs ?? defaultProtectedDirs();
  // Path-only and link-resolving check. Nothing is created or read in a protected directory.
  assertNotProtected([hostedRoot, workspacesRoot], protectedDirs);
  const { isAccountId } = options;
  const limits: WorkspaceLimits = options.limits ?? DEFAULT_WORKSPACE_LIMITS;
  // One store per account. Its unverified view shares files, locks and the usage cache.
  const scopes = new Map<string, { verified: DocumentStorage; unverified: DocumentStorage }>();

  return {
    mode: "hosted",
    storageFor(ownerId, scopeArg) {
      const accountId = assertAccountSegment(ownerId, isAccountId);
      const cached = scopes.get(accountId);
      if (cached) return scopeArg?.verified === false ? cached.unverified : cached.verified;
      const accountRoot = path.join(workspacesRoot, accountId);
      if (!isStrictlyInside(accountRoot, workspacesRoot)) throw new StorageError("INVALID_OWNER", "Invalid owner.");
      assertNotProtected([accountRoot], protectedDirs); // also catches a link that leads out
      const scope = createDocumentStorage({
        ...scopeOptions,
        documentsDir: path.join(accountRoot, "documents"),
        historyDir: path.join(accountRoot, "history"),
        quota: quotaFor(limits, true),
      });
      const unverified = scope.withQuota?.(quotaFor(limits, false));
      if (!unverified) throw new StorageError("INVALID_OWNER", "Invalid owner."); // cannot happen: every store has withQuota
      const entry = { verified: scope, unverified };
      scopes.set(accountId, entry);
      return scopeArg?.verified === false ? entry.unverified : entry.verified;
    },
    async deleteWorkspace(accountId, deletion) {
      const result = await deleteWorkspace({
        hostedRoot,
        accountId,
        isAccountId,
        protectedDirs,
        ...(deletion?.dryRun !== undefined ? { dryRun: deletion.dryRun } : {}),
      });
      if (!result.dryRun) scopes.delete(accountId);
      return result;
    },
  };
}

export interface DeleteWorkspaceOptions {
  hostedRoot: string;
  accountId: string;
  isAccountId: (value: unknown) => boolean;
  protectedDirs?: readonly string[];
  dryRun?: boolean;
}

/**
 * Remove one account's whole folder (<hostedRoot>/workspaces/<accountId>). For the account
 * deletion cascade (T13.23); not wired to any route. Refuses an invalid id, a target that is
 * not strictly inside <hostedRoot>/workspaces (lexically and after resolving links) and a
 * target that is not a plain directory. Returns counts only.
 */
export async function deleteWorkspace(options: DeleteWorkspaceOptions): Promise<WorkspaceDeletionResult> {
  const accountId = assertAccountSegment(options.accountId, options.isAccountId);
  const dryRun = options.dryRun === true;
  const hostedRoot = path.resolve(options.hostedRoot);
  const workspaces = path.join(hostedRoot, WORKSPACES_DIR);
  const target = path.join(workspaces, accountId);
  const refuse = () => new StorageError("WORKSPACE_REFUSED", "Refusing to delete outside the workspaces folder.");
  if (!isStrictlyInside(target, workspaces)) throw refuse();
  try {
    assertNotProtected([target], options.protectedDirs ?? defaultProtectedDirs());
  } catch {
    throw refuse();
  }

  const empty: WorkspaceDeletionResult = { dryRun, existed: false, documents: 0, snapshots: 0, files: 0, directories: 0 };
  let stat: Awaited<ReturnType<typeof nodeFs.lstat>>;
  try {
    stat = await nodeFs.lstat(target);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return empty;
    throw error;
  }
  if (!stat.isDirectory()) throw refuse(); // a link or a file is never followed or removed here
  const realWorkspaces = await nodeFs.realpath(workspaces);
  const realTarget = await nodeFs.realpath(target);
  if (path.relative(path.join(realWorkspaces, accountId), realTarget) !== "") throw refuse();

  const counts = { documents: 0, snapshots: 0, files: 0, directories: 0 };
  const walk = async (dir: string, depth: number, section: "documents" | "history" | "other"): Promise<void> => {
    counts.directories += 1;
    for (const entry of await nodeFs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const next = depth === 0 && entry.name === "documents" ? "documents" : depth === 0 && entry.name === "history" ? "history" : section;
        await walk(full, depth + 1, next);
      } else {
        counts.files += 1;
        if (entry.name.endsWith(".json")) {
          if (section === "documents") counts.documents += 1;
          else if (section === "history") counts.snapshots += 1;
        }
      }
    }
  };
  await walk(target, 0, "other");
  if (!dryRun) await nodeFs.rm(target, { recursive: true, force: true });
  return { dryRun, existed: true, ...counts };
}

export function isStorageSource(value: unknown): value is StorageSource {
  return typeof (value as StorageSource | null | undefined)?.storageFor === "function";
}

/** A source that serves one ready-made store to the implicit local owner only. Never hosted. */
export function localSourceOf(scope: DocumentStorage): StorageSource {
  return {
    storageFor(ownerId) {
      if (ownerId !== LOCAL_OWNER_ID) throw new StorageError("INVALID_OWNER", "Invalid owner.");
      return scope;
    },
  };
}
