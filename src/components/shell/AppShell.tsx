import { type ReactNode, useEffect, useState } from "react";
import { useDocumentStore } from "../../store/documentStore";
import { SaveStatus } from "../shared/SaveStatus";

export type AppMode = "text" | "grid" | "mindmap" | "flowchart" | "repl";

interface AppShellProps {
  mode: AppMode;
  onModeChange: (mode: AppMode) => void;
  children: ReactNode;
}

const MODE_LABELS: Record<AppMode, string> = {
  text: "Text",
  grid: "Grid",
  mindmap: "Mind Map",
  flowchart: "Flowchart",
  repl: "REPL",
};

export function AppShell({ mode, onModeChange, children }: AppShellProps) {
  const document = useDocumentStore((s) => s.document);
  const documents = useDocumentStore((s) => s.documents);
  const isLoading = useDocumentStore((s) => s.isLoading);
  const loadDocuments = useDocumentStore((s) => s.loadDocuments);
  const openDocument = useDocumentStore((s) => s.openDocument);
  const updateTitle = useDocumentStore((s) => s.updateTitle);

  const [showDocs, setShowDocs] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");

  const isDocumentSaved = documents.some((d) => d.id === document.id);

  useEffect(() => {
    if (showDocs) loadDocuments();
  }, [showDocs, loadDocuments]);

  const handleTitleClick = () => {
    if (!isDocumentSaved) return;
    setTitleDraft(document.title);
    setEditingTitle(true);
  };

  const handleTitleCommit = async () => {
    setEditingTitle(false);
    if (titleDraft.trim() && titleDraft !== document.title) {
      await updateTitle(titleDraft.trim()).catch(() => {});
    }
  };

  return (
    <div className="app-shell">
      {/* Top bar */}
      <header className="app-header">
        <div className="app-header__brand">OMNI</div>

        {/* Document title */}
        <div className="app-header__title">
          {editingTitle ? (
            <input
              className="title-input"
              value={titleDraft}
              autoFocus
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={handleTitleCommit}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleTitleCommit();
                if (e.key === "Escape") setEditingTitle(false);
              }}
            />
          ) : (
            <button
              className="title-button"
              onClick={handleTitleClick}
              title={isDocumentSaved ? "Click to rename" : "Create or open a document first"}
            >
              {document.title}
            </button>
          )}
        </div>

        {/* Mode tabs */}
        <nav className="mode-tabs" aria-label="Document view modes">
          {(Object.keys(MODE_LABELS) as AppMode[]).map((m) => (
            <button
              key={m}
              className={`mode-tab${mode === m ? " mode-tab--active" : ""}`}
              onClick={() => onModeChange(m)}
              aria-current={mode === m ? "page" : undefined}
            >
              {MODE_LABELS[m]}
            </button>
          ))}
        </nav>

        {/* Document list toggle */}
        <button
          className="docs-toggle"
          onClick={() => setShowDocs((v) => !v)}
          aria-expanded={showDocs}
        >
          Documents
        </button>

        <SaveStatus />
      </header>

      <div className="app-body">
        {/* Document list sidebar */}
        {showDocs && (
          <aside className="docs-sidebar">
            <h2 className="docs-sidebar__heading">Documents</h2>
            {isLoading ? (
              <p className="docs-sidebar__status">Loading…</p>
            ) : documents.length === 0 ? (
              <p className="docs-sidebar__status">No documents yet.</p>
            ) : (
              <ul className="docs-sidebar__list">
                {documents.map((d) => (
                  <li
                    key={d.id}
                    className={`docs-sidebar__item${
                      d.id === document.id ? " docs-sidebar__item--active" : ""
                    }`}
                  >
                    <button
                      onClick={() => {
                        openDocument(d.id);
                        setShowDocs(false);
                      }}
                      disabled={isLoading}
                    >
                      {d.title}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </aside>
        )}

        {/* Main content area */}
        <main className="app-main">{children}</main>
      </div>
    </div>
  );
}
