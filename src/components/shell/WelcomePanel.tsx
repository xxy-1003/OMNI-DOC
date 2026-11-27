import { useDocumentStore } from "../../store/documentStore";
import { NewDocumentForm } from "./NewDocumentForm";
import { sortByRecent } from "./documentList";

const RECENT_LIMIT = 5;

/**
 * Shown by every view while no saved document is open. Lets the user create a
 * document (with a name) or open a recent one, so the app is usable from an empty start.
 */
export function WelcomePanel({ viewName }: { viewName: string }) {
  const documents = useDocumentStore((s) => s.documents);
  const isLoading = useDocumentStore((s) => s.isLoading);
  const error = useDocumentStore((s) => s.error);
  const openDocument = useDocumentStore((s) => s.openDocument);
  const recent = sortByRecent(documents).slice(0, RECENT_LIMIT);

  return (
    <div className="welcome-panel" role="region" aria-label="Get started">
      <h2 className="welcome-panel__title">Welcome to OMNI</h2>
      <p className="welcome-panel__text">
        Create a document or open one to start working in the {viewName} view.
      </p>

      <section className="welcome-panel__section" aria-label="Create a document">
        <h3 className="welcome-panel__heading">New document</h3>
        <NewDocumentForm idPrefix={`welcome-${viewName.toLowerCase().replace(/\s+/g, "-")}`} />
      </section>

      <section className="welcome-panel__section" aria-label="Recent documents">
        <h3 className="welcome-panel__heading">Recent documents</h3>
        {isLoading && recent.length === 0 ? (
          <p className="welcome-panel__muted">Loading documents…</p>
        ) : recent.length === 0 ? (
          <p className="welcome-panel__muted">
            {error ? "Documents could not be loaded. Is the server running?" : "No documents yet. Create your first one above."}
          </p>
        ) : (
          <ul className="welcome-panel__list">
            {recent.map((d) => (
              <li key={d.id}>
                <button type="button" className="welcome-panel__doc" disabled={isLoading} onClick={() => void openDocument(d.id)}>
                  <span className="welcome-panel__doc-title">{d.title}</span>
                  <span className="welcome-panel__doc-meta">
                    {d.blocks.length} block{d.blocks.length === 1 ? "" : "s"}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
