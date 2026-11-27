/**
 * Record that this browser showed an account the AI privacy notice (T13.8, NR15.9).
 *
 * This is a UX record only. The server is not asked to enforce it and does not know about it.
 * It is the ONLY place in the client that touches browser storage (a static test enforces that).
 *
 * What is stored: key `omni.aiNoticeAck.<hash of the account identity>`, value the notice version.
 * The identity is the signed-in email, lower-cased (the /me answer carries no account id). The
 * email itself is never stored: only a short non-cryptographic hash of it, which hides the address
 * from casual reading but is not a security measure.
 *
 * Storage may be missing or full (private mode, tests): the acknowledgement then lives in memory
 * for this page only, and the user is asked again on the next visit.
 */

export const NOTICE_ACK_PREFIX = "omni.aiNoticeAck.";

/** A stored acknowledgement: which account (hash) saw which notice version. */
export interface NoticeAck {
  accountKey: string;
  version: string;
}

/** 53-bit string hash (cyrb53), as 14 hex digits. Not cryptographic. */
export function hashAccount(accountId: string): string {
  const text = accountId.trim().toLowerCase();
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const value = 4294967296 * (2097151 & h2) + (h1 >>> 0);
  return value.toString(16).padStart(14, "0");
}

export function ackStorageKey(accountId: string): string {
  return `${NOTICE_ACK_PREFIX}${hashAccount(accountId)}`;
}

/**
 * Pure. True when the notice must be shown: there is no account, no record, a record of another
 * account, or a record of another notice version.
 */
export function shouldShowNotice(accountId: string | null, version: string, ack: NoticeAck | null): boolean {
  if (!accountId || accountId.trim() === "") return true;
  if (!ack) return true;
  return ack.accountKey !== hashAccount(accountId) || ack.version !== version;
}

/** The slice of the Storage interface used here. */
export interface AckStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const memory = new Map<string, string>();

function browserStorage(): AckStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** The acknowledgement recorded for this account, or null. */
export function readAck(accountId: string, storage: AckStorage | null = browserStorage()): NoticeAck | null {
  const key = ackStorageKey(accountId);
  let version: string | null = memory.get(key) ?? null;
  if (version === null) {
    try {
      version = storage?.getItem(key) ?? null;
    } catch {
      version = null;
    }
  }
  return version === null ? null : { accountKey: hashAccount(accountId), version };
}

/** Records that this account acknowledged this notice version. Never throws. */
export function writeAck(accountId: string, version: string, storage: AckStorage | null = browserStorage()): void {
  const key = ackStorageKey(accountId);
  memory.set(key, version);
  try {
    storage?.setItem(key, version);
  } catch {
    // Storage full or blocked: the in-memory record still covers this page.
  }
}

/** Test seam: forgets the in-memory records. */
export function clearAckMemory(): void {
  memory.clear();
}
