export type InputKeyAction = "send" | "newline" | "none";

/** The subset of a keyboard event these helpers read (React or native). */
export interface KeyEventLike {
  key: string;
  shiftKey: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: { isComposing?: boolean; keyCode?: number };
}

function isComposing(event: KeyEventLike): boolean {
  return (
    event.isComposing === true ||
    event.nativeEvent?.isComposing === true ||
    event.keyCode === 229 ||
    event.nativeEvent?.keyCode === 229
  );
}

/**
 * Enter sends, Shift+Enter keeps the browser's newline, everything else is
 * left alone. Keys pressed during IME composition are always ignored.
 */
export function handleInputKeyDown(
  event: KeyEventLike,
  state: { draft: string; canSend: boolean },
): InputKeyAction {
  if (isComposing(event)) return "none";
  if (event.key !== "Enter") return "none";
  if (event.shiftKey) return "newline";
  return state.canSend ? "send" : "none";
}

/** True for Ctrl+Z or Cmd+Z without Shift or Alt (redo and other combos are left alone). */
export function isUndoShortcut(event: KeyEventLike): boolean {
  if (isComposing(event)) return false;
  if (event.shiftKey || event.altKey) return false;
  if (!event.ctrlKey && !event.metaKey) return false;
  return event.key.toLowerCase() === "z";
}

/**
 * Design decision D10: the shortcut undoes the last AI change only when the
 * event target is not the message textarea, or the textarea is empty. This
 * keeps native text undo while typing.
 */
export function shouldUndoOnShortcut(
  event: KeyEventLike,
  target: { isTextarea: boolean; value: string },
): boolean {
  if (!isUndoShortcut(event)) return false;
  return !target.isTextarea || target.value.length === 0;
}

/**
 * Esc collapses an expanded chat. Ignored while composing (IME), with modifiers,
 * or when another handler already used the key.
 */
export function shouldCollapseOnEscape(
  event: KeyEventLike & { defaultPrevented?: boolean },
  state: { expanded: boolean },
): boolean {
  if (!state.expanded) return false;
  if (event.key !== "Escape") return false;
  if (event.defaultPrevented) return false;
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false;
  return !isComposing(event);
}

/**
 * True when a key press has no focused control to land on (the page body). That happens after
 * clicking Send, because the button turns disabled and focus falls to the body. Esc must still
 * collapse the open chat then (NR12.4).
 */
export function isUnfocusedKeyTarget(target: { tagName?: string } | null | undefined): boolean {
  const tag = target?.tagName?.toUpperCase();
  return !tag || tag === "BODY" || tag === "HTML";
}

/** What the collapsed launcher shows: a count of pending requests and a dot when a Proposal waits. */
export function launcherIndicators(state: { pendingRequests: number; proposalWaiting: boolean }): {
  badge: string | null;
  dot: boolean;
} {
  return {
    badge: state.pendingRequests > 0 ? String(state.pendingRequests) : null,
    dot: state.proposalWaiting,
  };
}
