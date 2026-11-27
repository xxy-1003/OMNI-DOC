import { useEffect, useRef, useState } from "react";
import { NewDocumentForm } from "./NewDocumentForm";

/** "+ New" button next to the document title. Opens a small form to name and create a document. */
export function NewDocumentControl() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);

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

  return (
    <div className="new-doc-control" ref={ref}>
      <button
        type="button"
        className="docs-toggle new-doc-control__button"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((v) => !v)}
        title="Create a new document"
      >
        + New
      </button>
      {open && (
        <div className="header-popover new-doc-control__popover" role="dialog" aria-label="New document">
          <NewDocumentForm autoFocus idPrefix="new-doc-header" onCreated={() => setOpen(false)} onCancel={() => setOpen(false)} />
        </div>
      )}
    </div>
  );
}
