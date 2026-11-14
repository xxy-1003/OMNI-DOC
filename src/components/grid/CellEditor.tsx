import { useLayoutEffect, useRef, type KeyboardEvent } from "react";

export type CommitMove = "down" | "next" | "prev" | "stay";

interface CellEditorProps {
  value: string;
  label: string;
  /** Headings and table headers: Enter always commits, line breaks removed. */
  singleLine?: boolean;
  /** While a document is loading the draft is kept but can't be changed. */
  readOnly?: boolean;
  onChange: (value: string) => void;
  /** Commit the draft; returns false if it was rejected (draft kept). */
  onCommit: (move: CommitMove) => void;
  onCancel: () => void;
  /** Extra shortcuts handled by the parent (e.g. Alt+Shift+Arrow). */
  onExtraKey?: (e: KeyboardEvent<HTMLTextAreaElement>) => boolean;
}

/**
 * In-cell text editor. Enter commits and moves down, Shift+Enter inserts a
 * line break (multi-line cells), Tab / Shift+Tab commit and move sideways,
 * Escape cancels. Leaving the cell (blur) commits synchronously.
 */
export function CellEditor({
  value,
  label,
  singleLine = false,
  readOnly = false,
  onChange,
  onCommit,
  onCancel,
  onExtraKey,
}: CellEditorProps) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const cancelled = useRef(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (onExtraKey?.(e)) return;

    if (e.key === "Escape") {
      e.preventDefault();
      cancelled.current = true;
      onCancel();
    } else if (e.key === "Enter" && (!e.shiftKey || singleLine)) {
      e.preventDefault();
      onCommit("down");
    } else if (e.key === "Tab") {
      e.preventDefault();
      onCommit(e.shiftKey ? "prev" : "next");
    }
  };

  return (
    <textarea
      ref={ref}
      className="grid-cell-editor"
      value={value}
      rows={1}
      readOnly={readOnly}
      aria-label={label}
      onChange={(e) => onChange(singleLine ? e.target.value.replace(/\r?\n/g, " ") : e.target.value)}
      onKeyDown={onKeyDown}
      onBlur={() => {
        // Commit synchronously: blur fires before the click handler of
        // whatever took focus. Skip if the edit was just cancelled.
        if (cancelled.current) return;
        onCommit("stay");
      }}
    />
  );
}
