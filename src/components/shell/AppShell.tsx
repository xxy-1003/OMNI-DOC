import { type ReactNode, useEffect, useState } from "react";
import { useDocumentStore } from "../../store/documentStore";
import { AccountMenu, UnverifiedBanner } from "../auth/AccountMenu";
import { PrivacyNoticeHost } from "../auth/PrivacyNoticeDialog";
import { ChatDock } from "../chat/ChatDock";
import { LegacyProposalDock } from "../chat/LegacyProposalDock";
import { SaveStatus } from "../shared/SaveStatus";
import { UpdateAllUneditedButton } from "../shared/UpdateAllUneditedButton";
import { useBackendInfo } from "./backendInfo";
import { sortByRecent } from "./documentList";
import { HistoryMenu } from "./HistoryMenu";
import { NewDocumentControl } from "./NewDocumentControl";
import { NewDocumentForm } from "./NewDocumentForm";
import { SandboxBadge } from "./SandboxBadge";

import type { AppMode } from "./viewMode";

export type { AppMode };

interface AppShellProps {
  mode: AppMode;
  onModeChange: (mode: AppMode) => void;
  children: ReactNode;
  /** Test seam: start with the Documents sidebar open. The app never sets it. */
  initialShowDocs?: boolean;
}

const MODE_LABELS: Record<AppMode, string> = {
  text: "Text",
  grid: "Grid",
  mindmap: "Mind Map",
  flowchart: "Flowchart",
};

export function AppShell({ mode, onModeChange, children, initialShowDocs = false }: AppShellProps) {
  const document = useDocumentStore((s) => s.document);
  const documents = useDocumentStore((s) => s.documents);
  const isLoading = useDocumentStore((s) => s.isLoading);
  const loadDocuments = useDocumentStore((s) => s.loadDocuments);
  const openDocument = useDocumentStore((s) => s.openDocument);
  const deleteDocument = useDocumentStore((s) => s.deleteDocument);
  const updateTitle = useDocumentStore((s) => s.updateTitle);

  const backendInfo = useBackendInfo();
  const [showDocs, setShowDocs] = useState(initialShowDocs);
  const [showNewForm, setShowNewForm] = useState(false);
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

  const handleDelete = async (id: string, title: string) => {
    const confirmed = window.confirm(
      `Delete "${title}"?\n\nIt is removed from your documents. The server keeps a safety copy of its last saved version.`
    );
    if (confirmed) await deleteDocument(id);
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

        <div className="app-header__tools">
          <NewDocumentControl />
          <button
            type="button"
            className="docs-toggle"
            onClick={() => setShowDocs((v) => !v)}
            aria-expanded={showDocs}
          >
            Documents
          </button>
          <HistoryMenu />
          <SaveStatus />
          <SandboxBadge info={backendInfo} />
          <AccountMenu />
        </div>
      </header>
      <UnverifiedBanner />

      <div className="app-body">
        {/* Document list sidebar */}
        {showDocs && (
          <aside className="docs-sidebar">
            <h2 className="docs-sidebar__heading">Documents</h2>
            <button
              type="button"
              className="btn btn--sm docs-sidebar__new"
              aria-expanded={showNewForm}
              onClick={() => setShowNewForm((v) => !v)}
            >
              + New document
            </button>
            {showNewForm && (
              <NewDocumentForm
                idPrefix="new-doc-sidebar"
                autoFocus
                onCreated={() => {
                  setShowNewForm(false);
                  setShowDocs(false);
                }}
                onCancel={() => setShowNewForm(false)}
              />
            )}
            {isLoading ? (
              <p className="docs-sidebar__status">Loading…</p>
            ) : documents.length === 0 ? (
              <p className="docs-sidebar__status">No documents yet.</p>
            ) : (
              <ul className="docs-sidebar__list">
                {sortByRecent(documents).map((d) => (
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
                    <button
                      type="button"
                      className="docs-sidebar__delete"
                      aria-label={`Delete ${d.title}`}
                      title="Delete this document"
                      onClick={() => void handleDelete(d.id, d.title)}
                      disabled={isLoading}
                    >
                      ✕
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </aside>
        )}

        {/* Main content area */}
        <main className="app-main">
          <LegacyProposalDock />
          <UpdateAllUneditedButton view={mode} />
          {children}
        </main>
        {/* Fixed overlay: outside the layout flow, reserves no space. */}
        <ChatDock mode={mode} />
        <PrivacyNoticeHost />
      </div>
    </div>
  );
}
