import type { DocumentVersion } from "../../services/api";
import { describeVersion, formatSavedAt } from "./documentList";

export type HistoryLoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; versions: DocumentVersion[] };

interface HistoryListProps {
  state: HistoryLoadState;
  /** Version id being restored, if any. */
  restoring: string | null;
  disabled: boolean;
  onRestore: (version: DocumentVersion) => void;
  notice?: string | null;
}

/** The contents of the history popover. Pure display; the container loads and restores. */
export function HistoryList({ state, restoring, disabled, onRestore, notice }: HistoryListProps) {
  return (
    <div className="history-list">
      <p className="history-list__intro">
        Earlier saved versions, newest first. Restoring keeps the current version in this list first.
      </p>
      {notice && (
        <p className="history-list__error" role="alert">
          {notice}
        </p>
      )}
      {state.status === "loading" && (
        <p className="history-list__status" role="status">
          Loading versions…
        </p>
      )}
      {state.status === "error" && (
        <p className="history-list__error" role="alert">
          {state.message}
        </p>
      )}
      {state.status === "ready" && state.versions.length === 0 && (
        <p className="history-list__status">No earlier versions yet. A version is kept each time the document is saved over.</p>
      )}
      {state.status === "ready" && state.versions.length > 0 && (
        <ul className="history-list__items" aria-label="Earlier versions">
          {state.versions.map((version) => {
            const { title, detail } = describeVersion(version);
            return (
              <li key={version.versionId} className="history-list__item" data-version-id={version.versionId}>
                <div className="history-list__text">
                  <span className="history-list__when">{formatSavedAt(version.savedAt)}</span>
                  <span className="history-list__what">
                    {title} · {detail}
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn--sm btn--ghost history-list__restore"
                  disabled={disabled || restoring !== null}
                  aria-label={`Restore the version from ${formatSavedAt(version.savedAt)}`}
                  onClick={() => onRestore(version)}
                >
                  {restoring === version.versionId ? "Restoring…" : "Restore"}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
