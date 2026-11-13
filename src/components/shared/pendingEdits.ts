/**
 * Pending-edit registry (Person 2 — Text / Grid editors).
 *
 * Editors keep an in-progress draft (e.g. the text being typed) in React
 * component state and commit it to the canonical document store on blur,
 * after a short idle delay, or when explicitly flushed.
 *
 * This registry is NOT document state. It only holds "commit my draft now"
 * callbacks so that code outside an editor (view switching, page unload,
 * document lifecycle actions) can force all drafts into the store first.
 *
 * Contract for flush callbacks:
 * - commit synchronously into the store (store actions apply
 *   `set({ document })` before their first `await`), so once a flush
 *   succeeds the draft is part of the canonical document and its
 *   persistence is owned by the store's save queue;
 * - throw if the draft could NOT be committed (after surfacing the error
 *   through the store's `error` field). A failed entry stays registered so
 *   the draft is kept and can be retried.
 */

import {
  registerBeforeDocumentChange,
} from "../../store/documentLifecycle";

type FlushFn = () => void;

export type FlushResult = {
  /** Number of drafts attempted. */
  flushed: number;
  /** Errors from drafts that could not be committed (they stay registered). */
  failures: unknown[];
};

const pending = new Map<string, FlushFn>();

/** Register (or replace) the flush callback for an editor with a dirty draft. */
export function setPendingEdit(key: string, flush: FlushFn): void {
  pending.set(key, flush);
}

/** Remove the callback once the draft has been committed or discarded. */
export function clearPendingEdit(key: string): void {
  pending.delete(key);
}

export function hasPendingEdits(): boolean {
  return pending.size > 0;
}

/**
 * Try to commit every pending draft into the store. Every draft is attempted
 * even if another fails; successful entries are removed, failed entries are
 * kept (their drafts remain available). Does not throw — callers must check
 * `failures`.
 */
export function flushPendingEdits(): FlushResult {
  const entries = [...pending.entries()];
  const failures: unknown[] = [];

  for (const [key, flush] of entries) {
    try {
      flush();
      if (pending.get(key) === flush) pending.delete(key);
    } catch (error) {
      failures.push(error);
    }
  }

  if (failures.length > 0) {
    console.error("Some pending edits could not be committed:", failures);
  }

  return { flushed: entries.length, failures };
}

export class PendingEditsError extends Error {
  readonly failures: unknown[];

  constructor(failures: unknown[]) {
    const first = failures[0];
    super(
      first instanceof Error && first.message
        ? first.message
        : "Some edits could not be saved. The current document was kept open."
    );
    this.name = "PendingEditsError";
    this.failures = failures;
  }
}

/** Like flushPendingEdits, but throws PendingEditsError if any draft failed. */
export function flushPendingEditsOrThrow(): void {
  const { failures } = flushPendingEdits();
  if (failures.length > 0) throw new PendingEditsError(failures);
}

// ---------------------------------------------------------------------------
// Lifecycle registration
//
// Registered during evaluation of THIS module — the module that owns the
// registry. A pending edit can only be created via setPendingEdit(), which
// requires this module to have been evaluated first, so whenever a draft
// exists the hook is guaranteed to be registered; this does not depend on the
// order in which other modules import each other. (The app's static import
// graph — App → TextView → pendingEdits — also evaluates it before React
// renders, i.e. before any lifecycle action can run.)
// ---------------------------------------------------------------------------

const unregisterLifecycleHook = registerBeforeDocumentChange(flushPendingEditsOrThrow);

if (import.meta.hot) {
  // Avoid stale duplicate hooks when Vite hot-reloads this module.
  import.meta.hot.dispose(() => unregisterLifecycleHook());
}
