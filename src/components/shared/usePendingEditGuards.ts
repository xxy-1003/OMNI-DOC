import { useEffect } from "react";
import { useDocumentStore } from "../../store/documentStore";
import { flushPendingEdits } from "./pendingEdits";

/**
 * Page-level protection for editor drafts, shared by the Text and Grid views.
 *
 * - tab hidden (switching apps, closing on mobile) → commit drafts;
 * - page unload → commit drafts and ask the browser to warn if a draft could
 *   not be committed or a save is still in flight;
 * - view unmount → commit drafts (safety net; App also flushes before
 *   switching views, and store lifecycle actions flush via documentLifecycle).
 *
 * Commits go into the canonical store synchronously; persistence is owned by
 * the store's save queue.
 */
export function usePendingEditGuards(): void {
  useEffect(() => {
    const onHidden = () => {
      if (window.document.visibilityState === "hidden") flushPendingEdits();
    };
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      const { failures } = flushPendingEdits();
      if (failures.length > 0 || useDocumentStore.getState().isSaving) e.preventDefault();
    };
    window.document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("beforeunload", onBeforeUnload);
      flushPendingEdits();
    };
  }, []);
}
