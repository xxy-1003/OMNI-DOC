/**
 * Document lifecycle hooks (store layer).
 *
 * Lets other layers run synchronous work *before* the store reloads or
 * replaces the current document (open, create, AI generate / edit, list
 * refresh) without the store importing those layers. Editors use it to commit
 * in-progress drafts into the canonical document first.
 *
 * This module has no imports, so the store depends only on this contract;
 * the component layer registers itself here (dependency points downwards).
 *
 * Failure semantics: every hook is run (so independent drafts are still
 * committed), but if any hook throws, `runBeforeDocumentChange()` throws and
 * the lifecycle action must be aborted — the current document must not be
 * replaced while a draft could not be committed.
 */

export type BeforeDocumentChangeHook = () => void;

export class LifecycleHookError extends Error {
  readonly causes: unknown[];

  constructor(causes: unknown[]) {
    const first = causes[0];
    super(
      first instanceof Error && first.message
        ? first.message
        : "Unable to save pending edits. The current document was kept open."
    );
    this.name = "LifecycleHookError";
    this.causes = causes;
  }
}

const hooks = new Set<BeforeDocumentChangeHook>();

/** Register a hook; returns a function that unregisters it. Idempotent per hook. */
export function registerBeforeDocumentChange(hook: BeforeDocumentChangeHook): () => void {
  hooks.add(hook);
  return () => {
    hooks.delete(hook);
  };
}

export function hasBeforeDocumentChangeHook(hook: BeforeDocumentChangeHook): boolean {
  return hooks.has(hook);
}

export function beforeDocumentChangeHookCount(): number {
  return hooks.size;
}

/** Run every hook; throws LifecycleHookError if any of them failed. */
export function runBeforeDocumentChange(): void {
  const causes: unknown[] = [];

  for (const hook of [...hooks]) {
    try {
      hook();
    } catch (error) {
      causes.push(error);
    }
  }

  if (causes.length > 0) throw new LifecycleHookError(causes);
}
