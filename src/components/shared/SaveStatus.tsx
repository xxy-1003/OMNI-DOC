import { useDocumentStore } from "../../store/documentStore";

export function SaveStatus() {
  const isSaving = useDocumentStore((s) => s.isSaving);
  const isLoading = useDocumentStore((s) => s.isLoading);
  const error = useDocumentStore((s) => s.error);

  if (error) {
    return (
      <span className="save-status save-status--error" title={error}>
        ⚠ Save failed
      </span>
    );
  }

  if (isLoading) {
    return <span className="save-status save-status--loading">Loading…</span>;
  }

  if (isSaving) {
    return <span className="save-status save-status--saving">Saving…</span>;
  }

  return <span className="save-status save-status--ok">Saved</span>;
}
