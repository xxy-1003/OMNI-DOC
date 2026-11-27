import { useEffect, useRef, useState } from "react";
import { getDocumentHistory, type DocumentVersion } from "../../services/api";
import { useDocumentStore } from "../../store/documentStore";
import { HistoryList, type HistoryLoadState } from "./HistoryList";
import { formatSavedAt, isSavedDocument } from "./documentList";

/** Header "History" button: lists earlier saved versions of the open document and restores one. */
export function HistoryMenu() {
  const doc = useDocumentStore((s) => s.document);
  const saved = useDocumentStore((s) => isSavedDocument(s.documents, s.document));
  const isLoading = useDocumentStore((s) => s.isLoading);
  const restoreDocumentVersion = useDocumentStore((s) => s.restoreDocumentVersion);

  const [open, setOpen] = useState(false);
  const [state, setState] = useState<HistoryLoadState>({ status: "loading" });
  const [restoring, setRestoring] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [trackedId, setTrackedId] = useState(doc.id);
  const ref = useRef<HTMLDivElement | null>(null);

  // A different document closes the menu. (Adjusting state while rendering is React's
  // recommended way to reset state when a prop changes; it avoids an extra effect pass.)
  if (trackedId !== doc.id) {
    setTrackedId(doc.id);
    setOpen(false);
  }

  const toggle = () => {
    if (!open) {
      setNotice(null);
      setState({ status: "loading" });
    }
    setOpen(!open);
  };

  // While open, fetch the list. A result that arrives after closing, or after switching
  // document, is ignored.
  useEffect(() => {
    if (!open || !saved) return;
    let current = true;
    getDocumentHistory(doc.id)
      .then((versions) => {
        if (current) setState({ status: "ready", versions });
      })
      .catch((error: unknown) => {
        if (current) {
          setState({ status: "error", message: error instanceof Error ? error.message : "Unable to load document history." });
        }
      });
    return () => {
      current = false;
    };
  }, [open, saved, doc.id]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.document.addEventListener("mousedown", onPointerDown);
    window.document.addEventListener("keydown", onKeyDown);
    return () => {
      window.document.removeEventListener("mousedown", onPointerDown);
      window.document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const onRestore = async (version: DocumentVersion) => {
    const when = formatSavedAt(version.savedAt);
    const confirmed = window.confirm(
      `Restore the version saved on ${when}?\n\nThe current version is kept in the history first, so you can come back to it.`
    );
    if (!confirmed) return;
    setRestoring(version.versionId);
    setNotice(null);
    const ok = await restoreDocumentVersion(version.versionId);
    setRestoring(null);
    if (ok) {
      setOpen(false);
    } else {
      setNotice(useDocumentStore.getState().error ?? "The version could not be restored.");
    }
  };

  return (
    <div className="history-menu" ref={ref}>
      <button
        type="button"
        className="docs-toggle history-menu__button"
        aria-expanded={open}
        aria-haspopup="dialog"
        disabled={!saved}
        onClick={toggle}
        title={saved ? "Earlier saved versions of this document" : "Open a saved document to see its history"}
      >
        History
      </button>
      {open && saved && (
        <div className="header-popover history-menu__popover" role="dialog" aria-label="Document history">
          <HistoryList state={state} restoring={restoring} disabled={isLoading} onRestore={(v) => void onRestore(v)} notice={notice} />
        </div>
      )}
    </div>
  );
}
