import { useState } from "react";

import type { Conflict } from "../../core/document";

export interface ConflictPromptProps {
  conflicts: readonly Conflict[];
  /** "Undo non-conflicting changes only". */
  onUndoNonConflicting: () => void;
  /** Confirmed overwrite of one item. */
  onOverwrite: (itemKey: string) => void;
  onCancel: () => void;
  disabled?: boolean;
}

const KIND_TEXT: Record<Conflict["kind"], string> = {
  modified: "edited since the AI change",
  deleted: "deleted since the AI change",
  occupied: "position now used by another item",
  referenced: "now connected to your own items",
};

/** Only these kinds can be overwritten; deleted and occupied items stay skipped. */
function canOverwrite(conflict: Conflict): boolean {
  return conflict.kind === "modified" || conflict.kind === "referenced";
}

export function ConflictPrompt({
  conflicts,
  onUndoNonConflicting,
  onOverwrite,
  onCancel,
  disabled = false,
}: ConflictPromptProps) {
  const [confirming, setConfirming] = useState<string | null>(null);

  return (
    <div className="chat-conflict" role="group" aria-label="Undo conflicts">
      <p className="chat-conflict__title">
        Some items changed after the AI change. They will not be overwritten unless you confirm each one.
      </p>
      <ul className="chat-conflict__list">
        {conflicts.map((c) => (
          <li key={c.key} className="chat-conflict__item">
            <span className="chat-conflict__label">
              {c.label} ({KIND_TEXT[c.kind]})
            </span>
            {canOverwrite(c) &&
              (confirming === c.key ? (
                <span className="chat-conflict__confirm">
                  <button
                    type="button"
                    className="btn btn--sm btn--danger"
                    disabled={disabled}
                    aria-label={`Confirm overwrite of ${c.label}`}
                    onClick={() => {
                      setConfirming(null);
                      onOverwrite(c.key);
                    }}
                  >
                    Confirm overwrite
                  </button>
                  <button type="button" className="btn btn--sm" onClick={() => setConfirming(null)}>
                    Keep item
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  className="btn btn--sm"
                  disabled={disabled}
                  aria-label={`Overwrite this item: ${c.label}`}
                  onClick={() => setConfirming(c.key)}
                >
                  Overwrite this item
                </button>
              ))}
          </li>
        ))}
      </ul>
      <div className="chat-conflict__actions">
        <button type="button" className="btn btn--sm" disabled={disabled} onClick={onUndoNonConflicting}>
          Undo non-conflicting changes only
        </button>
        <button type="button" className="btn btn--sm" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
