import { useState, type FormEvent } from "react";
import { useDocumentStore } from "../../store/documentStore";
import { DEFAULT_DOCUMENT_TITLE, isSavedDocument, normalizeNewTitle } from "./documentList";

interface NewDocumentFormProps {
  /** Called after the document was created and opened. */
  onCreated?: () => void;
  onCancel?: () => void;
  autoFocus?: boolean;
  /** Prefix for element ids, so several forms can exist on one page. */
  idPrefix?: string;
}

/**
 * Name and create a document. It creates the document on the server (through the
 * store's createDocument, which first saves any pending edits) and opens it.
 * If that fails the form stays open and shows why.
 */
export function NewDocumentForm({ onCreated, onCancel, autoFocus = false, idPrefix = "new-doc" }: NewDocumentFormProps) {
  const createDocument = useDocumentStore((s) => s.createDocument);
  const [title, setTitle] = useState(DEFAULT_DOCUMENT_TITLE);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputId = `${idPrefix}-title`;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const before = useDocumentStore.getState().document.id;
    setBusy(true);
    setError(null);
    try {
      await createDocument(normalizeNewTitle(title));
    } finally {
      setBusy(false);
    }
    const state = useDocumentStore.getState();
    const created = state.document.id !== before && isSavedDocument(state.documents, state.document);
    if (created) {
      setTitle(DEFAULT_DOCUMENT_TITLE);
      onCreated?.();
    } else {
      setError(state.error ?? "Unable to create the document.");
    }
  };

  return (
    <form className="new-doc-form" onSubmit={submit} aria-label="New document">
      <label className="new-doc-form__label" htmlFor={inputId}>
        Document title
      </label>
      <input
        id={inputId}
        className="new-doc-form__input"
        value={title}
        autoFocus={autoFocus}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && onCancel) {
            e.preventDefault();
            onCancel();
          }
        }}
        maxLength={200}
        disabled={busy}
        placeholder={DEFAULT_DOCUMENT_TITLE}
      />
      <div className="new-doc-form__actions">
        <button type="submit" className="btn btn--sm" disabled={busy}>
          {busy ? "Creating…" : "Create"}
        </button>
        {onCancel && (
          <button type="button" className="btn btn--sm btn--ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
        )}
      </div>
      {error && (
        <p className="new-doc-form__error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
