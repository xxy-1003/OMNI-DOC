/**
 * Per-account login throttle with progressive lockout (T13.21, NR15.27, decision record F2).
 *
 * One code path for known and unknown addresses so that they cannot be told apart:
 *  - known address: counter and lock live on the user row (failedLoginCount, lockedUntil);
 *  - unknown address: the same numbers live in login_throttle, keyed by an HMAC of the normalized
 *    email under the auth secret (the email itself is never stored).
 * Nothing here is ever shown to a client. Callers answer a locked address exactly like a wrong
 * password.
 */
import { createHmac } from "node:crypto";
import { normalizeEmail, type AccountStore } from "./accountStore";
import { LOGIN_LOCKOUT } from "./authConfig";

export type LockoutPolicy = {
  threshold: number;
  windowsSeconds: readonly number[];
  unknownRetentionSeconds: number;
};

export type FailureResult = { accountId: string | null; count: number; lockedNow: boolean };

export type LoginThrottle = {
  /** True while the address is locked. Pure read. */
  isLocked(email: string): boolean;
  /** Counts one failed sign-in, locks when the threshold is reached. */
  recordFailure(email: string): FailureResult;
  /** Operator unlock. Returns true when there was anything to clear. */
  unlock(email: string): boolean;
  /** HMAC key of an address (exposed for tests). */
  keyOf(email: string): string;
};

export function createLoginThrottle(options: {
  store: AccountStore;
  secret: string;
  now: () => Date;
  policy?: LockoutPolicy;
}): LoginThrottle {
  const { store, secret, now } = options;
  const policy = options.policy ?? LOGIN_LOCKOUT;

  const keyOf = (email: string): string =>
    createHmac("sha256", secret).update(`omni:login-throttle:v1:${normalizeEmail(email)}`).digest("hex");

  const lockSeconds = (count: number): number => {
    if (count < policy.threshold) return 0;
    const index = Math.min(count - policy.threshold, policy.windowsSeconds.length - 1);
    return policy.windowsSeconds[index] ?? 0;
  };
  const stillLocked = (untilIso: string | null): boolean => {
    if (!untilIso) return false;
    const until = Date.parse(untilIso);
    return Number.isFinite(until) && until > now().getTime();
  };

  return {
    keyOf,
    isLocked(email) {
      const normalized = normalizeEmail(email);
      const account = store.findByEmailNormalized(normalized);
      if (account) return stillLocked(account.lockedUntil);
      return stillLocked(store.getLoginThrottle(keyOf(normalized))?.lockedUntil ?? null);
    },
    recordFailure(email) {
      const normalized = normalizeEmail(email);
      const account = store.findByEmailNormalized(normalized);
      let count: number;
      let lockedNow = false;
      const seconds = (c: number) => new Date(now().getTime() + lockSeconds(c) * 1000).toISOString();
      if (account) {
        count = store.incrementFailedLogin(account.id) ?? 0;
        if (lockSeconds(count) > 0) {
          store.setLockedUntil(account.id, seconds(count));
          lockedNow = true;
        }
        return { accountId: account.id, count, lockedNow };
      }
      const key = keyOf(normalized);
      count = store.bumpLoginThrottle(key);
      if (lockSeconds(count) > 0) {
        store.setLoginThrottleLock(key, seconds(count));
        lockedNow = true;
      }
      store.pruneLoginThrottle(new Date(now().getTime() - policy.unknownRetentionSeconds * 1000).toISOString());
      return { accountId: null, count, lockedNow };
    },
    unlock(email) {
      const normalized = normalizeEmail(email);
      const account = store.findByEmailNormalized(normalized);
      if (account) {
        const had = account.failedLoginCount > 0 || account.lockedUntil !== null;
        store.resetFailedLogin(account.id);
        return had;
      }
      return store.clearLoginThrottle(keyOf(normalized));
    },
  };
}
