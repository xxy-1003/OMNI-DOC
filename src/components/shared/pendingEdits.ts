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
  /** Registry keys of the drafts that could not be committed. */
  failedKeys: string[];
};

const pending = new Map<string, FlushFn>();
/** Keys of older drafts kept because they couldn't be committed when replaced. */
const preserved = new Set<string>();
let preservedCounter = 0;

/**
 * Register the flush callback for an editor with a dirty draft.
 *
 * Re-registering the same callback is a no-op. If a DIFFERENT callback is
 * already registered under this key (an older draft, e.g. from an editor that
 * has since unmounted), it is never silently replaced: it is committed first,
 * and if that fails it is kept under its own key — ahead of the new draft, so
 * a newer draft is committed after it — and keeps blocking document lifecycle
 * actions and view switches until it is committed or explicitly discarded.
 */
export function setPendingEdit(key: string, flush: FlushFn): void {
  const existing = pending.get(key);
  if (existing && existing !== flush) {
    try {
      existing();
      if (pending.get(key) === existing) pending.delete(key);
    } catch (error) {
      const keep = `${key}#preserved-${++preservedCounter}`;
      pending.delete(key);
      pending.set(keep, existing);
      preserved.add(keep);
      console.error(`An earlier unsaved edit (${key}) could not be committed; it has been kept.`, error);
    }
  }
  pending.set(key, flush);
}

/** Remove the callback once the draft has been committed or discarded. */
export function clearPendingEdit(key: string): void {
  pending.delete(key);
  preserved.delete(key);
}

/**
 * True for an older draft kept by setPendingEdit: its editor is no longer on
 * screen, so it can't be retried or discarded there.
 */
export function isPreservedPendingEdit(key: string): boolean {
  return preserved.has(key);
}

/** Explicitly discard a draft (user decision). Its edit is not committed. */
export function discardPendingEdit(key: string): void {
  clearPendingEdit(key);
}

export function hasPendingEdits(): boolean {
  return pending.size > 0;
}

/** Registry key of a Mind Map / Flowchart node draft. */
export function nodeDraftKey(documentId: string, blockId: string): string {
  return `node:${documentId}:${blockId}`;
}

/**
 * Block ids of `documentId` that have a pending draft, from Mind Map / Flowchart node keys
 * (`node:<doc>:<block>`) and Text block keys (`text:<doc>:<block>`). A kept older draft
 * (`...#preserved-N`) counts. Grid drafts are keyed per document (`grid:<doc>`), not per block,
 * so they are not listed. Read-only; used to exclude such blocks from an explicit update.
 */
export function listPendingDraftBlockIds(documentId: string): string[] {
  const ids = new Set<string>();
  for (const key of pending.keys()) {
    const base = key.replace(/#preserved-\d+$/, "");
    for (const prefix of ["node:", "text:"]) {
      const head = `${prefix}${documentId}:`;
      if (base.startsWith(head)) ids.add(base.slice(head.length));
    }
  }
  return [...ids];
}

export function hasPendingDraft(documentId: string, blockId: string): boolean {
  return listPendingDraftBlockIds(documentId).includes(blockId);
}

/** True when the Grid editor of `documentId` has a pending draft (key `grid:<doc>`, kept older drafts included). */
export function hasPendingGridDraft(documentId: string): boolean {
  const key = `grid:${documentId}`;
  for (const k of pending.keys()) {
    if (k.replace(/#preserved-\d+$/, "") === key) return true;
  }
  return false;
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
  const failedKeys: string[] = [];

  for (const [key, flush] of entries) {
    try {
      flush();
      if (pending.get(key) === flush) {
        pending.delete(key);
        preserved.delete(key);
      }
    } catch (error) {
      failures.push(error);
      failedKeys.push(key);
    }
  }

  if (failures.length > 0) {
    console.error("Some pending edits could not be committed:", failures);
  }

  return { flushed: entries.length, failures, failedKeys };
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
