import type { PushPlanOk } from "../../core/views/push";

/**
 * Shows what a push to Text will change: where, the text now, and the text after. Nothing is
 * written until Confirm. `onConfirm` receives the plan this dialog displayed; the caller must pass
 * it to `pushToSource(id, true, { shown })`. `shown` is mandatory there (missing-shown / stale).
 */
export function PushConfirmDialog({
  plan,
  busy = false,
  error,
  onConfirm,
  onCancel,
}: {
  plan: PushPlanOk;
  busy?: boolean;
  /** Why the last confirm did not apply, in plain words. */
  error?: string | null;
  onConfirm: (shown: PushPlanOk) => void;
  onCancel: () => void;
}) {
  return (
    <div className="push-confirm" role="dialog" aria-modal="true" aria-label="Update the text">
      <p className="push-confirm__title">Update the text to match this block?</p>
      <p className="push-confirm__where">
        <strong>Where:</strong> {plan.source.location}
      </p>
      <div className="push-confirm__diff">
        <div>
          <p className="push-confirm__label">Now in the text</p>
          <pre className="push-confirm__before" data-testid="push-before">{plan.before}</pre>
        </div>
        <div>
          <p className="push-confirm__label">After the update</p>
          <pre className="push-confirm__after" data-testid="push-after">{plan.after}</pre>
        </div>
      </div>
      {error && (
        <p className="push-confirm__error" role="alert">
          {error}
        </p>
      )}
      <div className="push-confirm__actions">
        <button type="button" className="btn btn--sm btn--primary" disabled={busy} onClick={() => onConfirm(plan)}>
          Confirm
        </button>
        <button type="button" className="btn btn--sm" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
