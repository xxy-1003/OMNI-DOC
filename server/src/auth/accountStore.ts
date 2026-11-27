/**
 * Account store (design 16.3.3, T13.17): one SQLite file at <hostedRoot>/auth/auth.sqlite.
 *
 * - The file is only ever created by openAccountStore, which hosted mode and tests call.
 *   Local and sandbox mode never import this module's open function.
 * - The path must not be, or lie inside, a protected directory (server/data). Checked lexically
 *   and through links before any directory or file is created.
 * - WAL, foreign keys on, busy_timeout. One server instance (NR15.17).
 * - Every statement is prepared with bound parameters. No SQL is built from input.
 * - No email, password, token or session id is written to a security event or a log.
 *
 * Account ids: Better Auth is configured (T13.19) with
 *   advanced.database.generateId: () => generateAccountId()
 * which returns a random UUIDv4 (122 random bits from node:crypto, no email or time in it).
 * The id is opaque and is used as ownerId / accountId everywhere else.
 *
 * Emails: normalizeEmail (trim, NFKC, lowercase) MUST be applied by every caller before it
 * reaches the library or this repository. The unique index lower(trim(email)) is the backstop.
 */
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { assertNotProtected, defaultProtectedDirs } from "../config";
import {
  AccountStoreError,
  assertAccountStoreReady,
  loadMigrations,
  migrate,
  type Migration,
} from "./migrator";

export { AccountStoreError, assertAccountStoreReady, loadMigrations, migrate } from "./migrator";
export type { Migration } from "./migrator";

/** trim, Unicode NFKC, lowercase. Idempotent. The only email normalizer. */
export function normalizeEmail(email: string): string {
  return email.trim().normalize("NFKC").toLowerCase();
}

const ACCOUNT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function generateAccountId(): string {
  return randomUUID();
}

export function isAccountId(value: unknown): value is string {
  return typeof value === "string" && ACCOUNT_ID_RE.test(value);
}

export const SECURITY_EVENT_KINDS = [
  "login-failed",
  "login-succeeded",
  "login-locked",
  "logout",
  "password-reset-requested",
  "password-reset-completed",
  "password-changed",
  "email-verified",
  "verification-resent",
  "sessions-revoked",
  "account-created",
  "account-deleted",
  "rate-limited",
] as const;
export type SecurityEventKind = (typeof SECURITY_EVENT_KINDS)[number];

export type DeletionReason = "user" | "unverified-purge" | "inactive";

export type AccountStoreOptions = {
  protectedDirs?: string[];
  /** Secret for hashing client IPs in security events. Random per process when omitted. */
  ipHashKey?: string;
  /** Test hook: migrations to apply instead of the shipped ones. */
  migrations?: readonly Migration[];
  busyTimeoutMs?: number;
  now?: () => Date;
};

export type AccountRecord = {
  id: string;
  email: string;
  emailVerified: boolean;
  createdAt: string;
  lastLoginAt: string | null;
  failedLoginCount: number;
  lockedUntil: string | null;
};

export type SecurityEventRow = { id: number; accountId: string | null; kind: string; createdAt: string; ipHash: string | null };

export type LoginThrottleRow = { keyHash: string; failedCount: number; lockedUntil: string | null; updatedAt: string };

export type IpCounterKind = "backstop" | "signup-day";

/** Persisted per-address counter (migration 0003). Times are whole seconds since the epoch. */
export type IpCounterRow = {
  kind: IpCounterKind;
  keyHash: string;
  windowStart: number;
  count: number;
  strikes: number;
  blockedUntil: number;
  lastStrike: number;
  touched: number;
};

export type PurgeResult = { dryRun: boolean; count: number; accountIds: string[] };

export type AccountStore = {
  readonly db: Database.Database;
  readonly dbFile: string;
  findByEmailNormalized(email: string): AccountRecord | undefined;
  recordSecurityEvent(event: { accountId?: string | null; kind: SecurityEventKind; ip?: string }): void;
  listSecurityEvents(accountId: string, limit?: number): SecurityEventRow[];
  countSecurityEvents(kind: SecurityEventKind, sinceIso: string): number;
  /** Increments and returns the failed-login counter. Returns undefined for an unknown account. */
  incrementFailedLogin(accountId: string): number | undefined;
  setLockedUntil(accountId: string, untilIso: string | null): void;
  /** Successful login: zero the counter, clear the lock, set lastLoginAt. */
  recordLoginSuccess(accountId: string): void;
  /** Operator unlock: zero the counter and clear the lock without touching lastLoginAt. */
  resetFailedLogin(accountId: string): void;
  /** Throttle state of an address with no account (T13.21). The key is an HMAC, never the email. */
  getLoginThrottle(keyHash: string): LoginThrottleRow | undefined;
  /** Adds one failure for the key (creating the row) and returns the new count. */
  bumpLoginThrottle(keyHash: string): number;
  setLoginThrottleLock(keyHash: string, untilIso: string | null): void;
  clearLoginThrottle(keyHash: string): boolean;
  /** Deletes throttle rows not updated since the given time. Returns the number deleted. */
  pruneLoginThrottle(beforeIso: string): number;
  /** One persisted per-address counter (T13.11), or undefined. The key is an HMAC, never an address. */
  getIpCounter(kind: IpCounterKind, keyHash: string): IpCounterRow | undefined;
  /**
   * Atomic read-modify-write of one counter inside an IMMEDIATE transaction. `update` gets the
   * current row (or undefined) and returns the row to store (null deletes it) and a result.
   */
  updateIpCounter<T>(
    kind: IpCounterKind,
    keyHash: string,
    update: (current: IpCounterRow | undefined) => { next: IpCounterRow | null; result: T }
  ): T;
  /** Deletes unblocked counters of a kind not touched since `beforeSec`. Returns the number deleted. */
  pruneIpCounters(kind: IpCounterKind, beforeSec: number, nowSec: number): number;
  /** Keeps at most `max` counters of a kind, deleting the least recently touched. Returns the number deleted. */
  trimIpCounters(kind: IpCounterKind, max: number): number;
  countIpCounters(kind: IpCounterKind): number;
  /** Unverified accounts created more than ttlDays ago. With dryRun nothing is changed. */
  purgeUnverified(options: { ttlDays: number; dryRun?: boolean }): PurgeResult;
  /** Deletes the account and, by cascade, sessions, credentials and security events. */
  deleteAccount(accountId: string, reason: DeletionReason): boolean;
  deletionCounters(): { day: string; reason: string; count: number }[];
  close(): void;
};

const DAY_MS = 24 * 60 * 60 * 1000;

function toAccount(row: Record<string, unknown>): AccountRecord {
  return {
    id: row.id as string,
    email: row.email as string,
    emailVerified: row.emailVerified === 1,
    createdAt: String(row.createdAt),
    lastLoginAt: row.lastLoginAt === null ? null : String(row.lastLoginAt),
    failedLoginCount: row.failedLoginCount as number,
    lockedUntil: row.lockedUntil === null ? null : String(row.lockedUntil),
  };
}

/** Resolves <dataRoot>/auth/auth.sqlite and refuses a protected location (no file is touched). */
export function resolveAuthDbPath(dataRoot: string, protectedDirs?: readonly string[]): { dir: string; file: string } {
  const dir = path.resolve(dataRoot, "auth");
  const file = path.join(dir, "auth.sqlite");
  try {
    assertNotProtected([path.resolve(dataRoot), dir, file], protectedDirs ?? defaultProtectedDirs());
  } catch {
    // The guard's message contains the path; ours does not.
    throw new AccountStoreError("protected-path", "The account store location is inside a protected data directory.");
  }
  return { dir, file };
}

export function openAccountStore(config: { dataRoot: string }, options: AccountStoreOptions = {}): AccountStore {
  const { dir, file } = resolveAuthDbPath(config.dataRoot, options.protectedDirs);
  mkdirSync(dir, { recursive: true, mode: 0o700 }); // mode is ignored where the OS has no POSIX modes
  const db = new Database(file);
  try {
    db.pragma(`busy_timeout = ${Math.trunc(options.busyTimeoutMs ?? 5000)}`);
    db.pragma("journal_mode = WAL");
    db.pragma("synchronous = NORMAL");
    db.pragma("foreign_keys = ON");
    const migrations = options.migrations ?? loadMigrations();
    migrate(db, migrations);
    assertAccountStoreReady(db, migrations);
    return buildStore(db, file, options);
  } catch (error) {
    db.close();
    throw error;
  }
}

function buildStore(db: Database.Database, dbFile: string, options: AccountStoreOptions): AccountStore {
  const now = options.now ?? (() => new Date());
  const ipKey = options.ipHashKey ?? randomBytes(32).toString("hex");
  const hashIp = (ip: string): string => createHmac("sha256", ipKey).update(ip).digest("hex").slice(0, 32);

  const selectByEmail = db.prepare(
    `SELECT id, email, emailVerified, createdAt, lastLoginAt, failedLoginCount, lockedUntil
       FROM "user" WHERE email = ?`
  );
  const insertEvent = db.prepare(
    `INSERT INTO security_events (accountId, kind, createdAt, ipHash) VALUES (?, ?, ?, ?)`
  );
  const selectEvents = db.prepare(
    `SELECT id, accountId, kind, createdAt, ipHash FROM security_events
      WHERE accountId = ? ORDER BY id DESC LIMIT ?`
  );
  const countEvents = db.prepare(`SELECT COUNT(*) AS n FROM security_events WHERE kind = ? AND createdAt >= ?`);
  const bumpFailed = db.prepare(`UPDATE "user" SET failedLoginCount = failedLoginCount + 1 WHERE id = ?`);
  const readFailed = db.prepare(`SELECT failedLoginCount FROM "user" WHERE id = ?`);
  const setLock = db.prepare(`UPDATE "user" SET lockedUntil = ? WHERE id = ?`);
  const loginOk = db.prepare(
    `UPDATE "user" SET failedLoginCount = 0, lockedUntil = NULL, lastLoginAt = ? WHERE id = ?`
  );
  const resetFailed = db.prepare(`UPDATE "user" SET failedLoginCount = 0, lockedUntil = NULL WHERE id = ?`);
  const selectThrottle = db.prepare(
    `SELECT keyHash, failedCount, lockedUntil, updatedAt FROM login_throttle WHERE keyHash = ?`
  );
  const upsertThrottle = db.prepare(
    `INSERT INTO login_throttle (keyHash, failedCount, lockedUntil, updatedAt) VALUES (?, 1, NULL, ?)
       ON CONFLICT (keyHash) DO UPDATE SET failedCount = failedCount + 1, updatedAt = excluded.updatedAt`
  );
  const lockThrottle = db.prepare(`UPDATE login_throttle SET lockedUntil = ?, updatedAt = ? WHERE keyHash = ?`);
  const deleteThrottle = db.prepare(`DELETE FROM login_throttle WHERE keyHash = ?`);
  const pruneThrottle = db.prepare(`DELETE FROM login_throttle WHERE updatedAt < ?`);
  const bumpThrottleTx = db.transaction((keyHash: string, at: string) => {
    upsertThrottle.run(keyHash, at);
    return (selectThrottle.get(keyHash) as LoginThrottleRow).failedCount;
  });
  const selectIpCounter = db.prepare(
    `SELECT kind, keyHash, windowStart, count, strikes, blockedUntil, lastStrike, touched
       FROM ip_counters WHERE kind = ? AND keyHash = ?`
  );
  const upsertIpCounter = db.prepare(
    `INSERT INTO ip_counters (kind, keyHash, windowStart, count, strikes, blockedUntil, lastStrike, touched)
       VALUES (@kind, @keyHash, @windowStart, @count, @strikes, @blockedUntil, @lastStrike, @touched)
       ON CONFLICT (kind, keyHash) DO UPDATE SET windowStart = excluded.windowStart, count = excluded.count,
         strikes = excluded.strikes, blockedUntil = excluded.blockedUntil, lastStrike = excluded.lastStrike,
         touched = excluded.touched`
  );
  const deleteIpCounter = db.prepare(`DELETE FROM ip_counters WHERE kind = ? AND keyHash = ?`);
  const pruneIpCountersStmt = db.prepare(`DELETE FROM ip_counters WHERE kind = ? AND touched < ? AND blockedUntil <= ?`);
  const countIpCountersStmt = db.prepare(`SELECT COUNT(*) AS n FROM ip_counters WHERE kind = ?`);
  const trimIpCountersStmt = db.prepare(
    `DELETE FROM ip_counters WHERE kind = @kind AND keyHash IN (
       SELECT keyHash FROM ip_counters WHERE kind = @kind ORDER BY touched ASC LIMIT @excess)`
  );
  const updateIpCounterTx = db.transaction(
    (
      kind: IpCounterKind,
      keyHash: string,
      update: (current: IpCounterRow | undefined) => { next: IpCounterRow | null; result: unknown }
    ) => {
      const current = selectIpCounter.get(kind, keyHash) as IpCounterRow | undefined;
      const { next, result } = update(current);
      if (next === null) deleteIpCounter.run(kind, keyHash);
      else upsertIpCounter.run({ ...next, kind, keyHash });
      return result;
    }
  );
  const selectStale = db.prepare(
    `SELECT id FROM "user" WHERE emailVerified = 0 AND createdAt < ? ORDER BY createdAt, id`
  );
  const deleteUser = db.prepare(`DELETE FROM "user" WHERE id = ?`);
  const bumpCounter = db.prepare(
    `INSERT INTO deletion_counters (day, reason, count) VALUES (?, ?, 1)
       ON CONFLICT (day, reason) DO UPDATE SET count = count + 1`
  );
  const selectCounters = db.prepare(`SELECT day, reason, count FROM deletion_counters ORDER BY day, reason`);

  const deleteWithTombstone = (accountId: string, reason: DeletionReason): boolean => {
    const result = deleteUser.run(accountId);
    if (result.changes === 0) return false;
    bumpCounter.run(now().toISOString().slice(0, 10), reason);
    return true;
  };
  const deleteTx = db.transaction(deleteWithTombstone);
  const purgeTx = db.transaction((cutoff: string) => {
    const ids = (selectStale.all(cutoff) as { id: string }[]).map((r) => r.id);
    for (const id of ids) deleteWithTombstone(id, "unverified-purge");
    return ids;
  });

  return {
    db,
    dbFile,
    findByEmailNormalized(email) {
      const row = selectByEmail.get(normalizeEmail(email)) as Record<string, unknown> | undefined;
      return row ? toAccount(row) : undefined;
    },
    recordSecurityEvent({ accountId = null, kind, ip }) {
      if (!(SECURITY_EVENT_KINDS as readonly string[]).includes(kind)) {
        throw new TypeError("Unknown security event kind.");
      }
      insertEvent.run(accountId, kind, now().toISOString(), ip ? hashIp(ip) : null);
    },
    listSecurityEvents(accountId, limit = 100) {
      return selectEvents.all(accountId, Math.max(1, Math.trunc(limit))) as SecurityEventRow[];
    },
    countSecurityEvents(kind, sinceIso) {
      return (countEvents.get(kind, sinceIso) as { n: number }).n;
    },
    incrementFailedLogin(accountId) {
      const tx = db.transaction(() => {
        if (bumpFailed.run(accountId).changes === 0) return undefined;
        return (readFailed.get(accountId) as { failedLoginCount: number }).failedLoginCount;
      });
      return tx.immediate();
    },
    setLockedUntil(accountId, untilIso) {
      setLock.run(untilIso, accountId);
    },
    recordLoginSuccess(accountId) {
      loginOk.run(now().toISOString(), accountId);
    },
    resetFailedLogin(accountId) {
      resetFailed.run(accountId);
    },
    getLoginThrottle(keyHash) {
      return selectThrottle.get(keyHash) as LoginThrottleRow | undefined;
    },
    bumpLoginThrottle(keyHash) {
      return bumpThrottleTx.immediate(keyHash, now().toISOString());
    },
    setLoginThrottleLock(keyHash, untilIso) {
      lockThrottle.run(untilIso, now().toISOString(), keyHash);
    },
    clearLoginThrottle(keyHash) {
      return deleteThrottle.run(keyHash).changes > 0;
    },
    pruneLoginThrottle(beforeIso) {
      return pruneThrottle.run(beforeIso).changes;
    },
    getIpCounter(kind, keyHash) {
      return selectIpCounter.get(kind, keyHash) as IpCounterRow | undefined;
    },
    updateIpCounter<T>(
      kind: IpCounterKind,
      keyHash: string,
      update: (current: IpCounterRow | undefined) => { next: IpCounterRow | null; result: T }
    ): T {
      return updateIpCounterTx.immediate(kind, keyHash, update) as T;
    },
    pruneIpCounters(kind, beforeSec, nowSec) {
      return pruneIpCountersStmt.run(kind, Math.trunc(beforeSec), Math.trunc(nowSec)).changes;
    },
    trimIpCounters(kind, max) {
      const n = (countIpCountersStmt.get(kind) as { n: number }).n;
      const excess = n - Math.max(0, Math.trunc(max));
      return excess > 0 ? trimIpCountersStmt.run({ kind, excess }).changes : 0;
    },
    countIpCounters(kind) {
      return (countIpCountersStmt.get(kind) as { n: number }).n;
    },
    purgeUnverified({ ttlDays, dryRun = false }) {
      if (!Number.isFinite(ttlDays) || ttlDays <= 0) throw new RangeError("ttlDays must be a positive number.");
      const cutoff = new Date(now().getTime() - ttlDays * DAY_MS).toISOString();
      const ids = dryRun
        ? (selectStale.all(cutoff) as { id: string }[]).map((r) => r.id)
        : purgeTx.immediate(cutoff);
      return { dryRun, count: ids.length, accountIds: ids };
    },
    deleteAccount(accountId, reason) {
      return deleteTx.immediate(accountId, reason);
    },
    deletionCounters() {
      return selectCounters.all() as { day: string; reason: string; count: number }[];
    },
    close() {
      db.close();
    },
  };
}
