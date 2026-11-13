/**
 * Pending-edit registry (Person 2 — Text / Grid editors).
 *
 * Editors keep an in-progress draft (e.g. the text being typed) in React
 * component state and commit it to the canonical document store on blur,
 * after a short idle delay, or when explicitly flushed.
 *
 * This registry is NOT document state. It only holds "commit my draft now"
 * callbacks so that code outside an editor (view switching, page unload,
 * opening another document) can force all drafts into the store first.
 *
 * Each flush callback must commit synchronously into the store: store
 * actions apply `set({ document })` before their first `await`, so once
 * `flushPendingEdits()` returns, every draft is part of the canonical
 * document and its persistence is owned by the store's save queue —
 * independent of whether the editor component is still mounted.
 */

type FlushFn = () => void;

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
 * Commit every pending draft into the store. Errors from individual flushes
 * are collected so one failing editor cannot block the others.
 * Returns the number of drafts flushed.
 */
export function flushPendingEdits(): number {
  const entries = [...pending.entries()];
  pending.clear();
  const errors: unknown[] = [];

  for (const [, flush] of entries) {
    try {
      flush();
    } catch (error) {
      errors.push(error);
    }
  }

  if (errors.length > 0) {
    console.error("Failed to flush pending edits:", errors);
  }

  return entries.length;
}
