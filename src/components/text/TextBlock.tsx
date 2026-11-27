import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type RefObject,
} from "react";

import type { ContentBlock } from "../../core/document";
import {
  TEXT_BLOCK_KINDS,
  blockKind,
  hasValidContentShape,
  headingLevel,
  isTextBlockType,
  type TextBlockKind,
} from "../../core/document/blockConversion";
import { isCanonicalTable } from "../../core/document/tableUtils";
import { blockTypeLabel } from "../shared/blockUtils";
import type { SelectionGestureModifiers } from "../shared/selectionModel";
import { renderInlineText, toggleMarker, type InlineMarker } from "../../core/format/inline";
import { useBlockDraft } from "./useBlockDraft";

// ---------------------------------------------------------------------------
// Types shared with TextView
// ---------------------------------------------------------------------------

/**
 * The block types the Text editor offers. Concept, Process and Decision belong to the Mind Map and
 * Flowchart views, so they are not offered here. (convertBlock still understands them.)
 */
const NOT_TEXT_KINDS: readonly TextBlockKind[] = ["concept", "process", "decision"];
const TEXT_EDITOR_KINDS = TEXT_BLOCK_KINDS.filter((option) => !NOT_TEXT_KINDS.includes(option.kind));

export type Caret = number | "start" | "end";

export type FocusRequest = {
  blockId: string;
  item?: number;
  caret: Caret;
  nonce: number;
};

export type Formatter = (marker: InlineMarker) => void;

/** Structural editing actions implemented by TextView on the shared store. */
export interface TextBlockActions {
  activate: (blockId: string) => void;
  deactivate: (blockId: string) => void;
  // Structural actions return true if they changed the document. The block
  // resets its draft only on success, so an aborted action (e.g. a pending
  // edit elsewhere could not be committed) never discards typed text.
  splitText: (block: ContentBlock, before: string, after: string) => boolean;
  insertParagraphAbove: (block: ContentBlock) => boolean;
  backspaceEmpty: (block: ContentBlock) => boolean;
  mergeWithPrevious: (block: ContentBlock, text: string) => boolean;
  exitList: (block: ContentBlock, itemIndex: number, items: string[]) => boolean;
  emptyListToParagraph: (block: ContentBlock) => boolean;
  focusNeighbor: (block: ContentBlock, direction: -1 | 1) => void;
  move: (block: ContentBlock, delta: -1 | 1) => void;
  convert: (block: ContentBlock, kind: TextBlockKind) => void;
  remove: (block: ContentBlock) => void;
  repairShape: (block: ContentBlock) => void;
  registerFormatter: (blockId: string, formatter: Formatter | null) => void;
  select: (blockId: string, modifiers: SelectionGestureModifiers) => void;
}

/** Clicks on these never change the block selection (editing / controls). */
const SELECTION_IGNORED = "textarea, input, select, button, a, .text-block__display";

interface TextBlockProps {
  block: ContentBlock;
  index: number;
  total: number;
  documentId: string;
  relationshipCount: number;
  /** Where this block is used in other views, e.g. "Mind Map (3)". */
  usedIn?: string[];
  /** Highlighted because a selected block in another view is linked to it. */
  isLinked?: boolean;
  isActive: boolean;
  isSelected: boolean;
  readOnly: boolean;
  focusRequest: FocusRequest | null;
  actions: TextBlockActions;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function resolveCaret(caret: Caret, length: number): number {
  if (caret === "start") return 0;
  if (caret === "end") return length;
  return Math.min(Math.max(caret, 0), length);
}

function useAutosize(ref: RefObject<HTMLTextAreaElement | null>, value: string) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [ref, value]);
}

const FORMAT_KEYS: Record<string, InlineMarker> = { b: "**", i: "*", e: "`" };

function formatShortcut(e: KeyboardEvent): InlineMarker | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return null;
  return FORMAT_KEYS[e.key.toLowerCase()] ?? null;
}

/**
 * Blur handling is deferred one tick: focus may move between elements of the
 * same block (list items, block toolbar) or be restored after a reorder.
 */
function deferBlur(e: FocusEvent<HTMLElement>, onLeave: () => void) {
  const frame = e.currentTarget.closest(".text-block");
  window.setTimeout(() => {
    if (!frame || !frame.contains(window.document.activeElement)) onLeave();
  }, 0);
}

/** Font-independent stroke icon (glyphs like ↑ may be missing from fonts). */
function Icon({ path }: { path: string }) {
  return (
    <svg className="text-icon" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
      <path d={path} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function placeholderFor(block: ContentBlock): string {
  if (block.type === "heading") return `Heading ${headingLevel(block)}`;
  if (block.type === "paragraph") return "Type something…";
  return `${blockTypeLabel(block.type)}…`;
}

// ---------------------------------------------------------------------------
// TextBlock — frame + controls, delegates to an editor by content shape
// ---------------------------------------------------------------------------

export function TextBlock(props: TextBlockProps) {
  const { block, index, total, relationshipCount, usedIn = [], readOnly, actions } = props;
  const kind = blockKind(block);
  const isList = block.type === "list" && Array.isArray(block.content);
  const isText = isTextBlockType(block.type) && typeof block.content === "string";

  return (
    <div
      className={`text-block text-block--${block.type}${props.isActive ? " text-block--active" : ""}${props.isSelected ? " is-block-selected" : ""}${props.isLinked ? " is-block-linked" : ""}`}
      data-block-id={block.id}
      aria-selected={props.isSelected}
      onMouseDown={(e) => {
        // Avoid native text selection on Shift-click range selection.
        if (e.shiftKey && !(e.target as Element).closest(SELECTION_IGNORED)) e.preventDefault();
      }}
      onClick={(e) => {
        if ((e.target as Element).closest(SELECTION_IGNORED)) return;
        actions.select(block.id, { shift: e.shiftKey, ctrlOrMeta: e.ctrlKey || e.metaKey });
      }}
    >
      <div className="text-block__controls" aria-label="Block controls">
        <select
          className="toolbar-select text-block__kind"
          value={kind ?? ""}
          disabled={readOnly || kind === null}
          title={kind === null ? "This block can't be converted in the Text view" : "Change block type"}
          aria-label="Block type"
          onChange={(e) => actions.convert(block, e.target.value as TextBlockKind)}
        >
          {kind === null && <option value="">{blockTypeLabel(block.type)}</option>}
          {TEXT_EDITOR_KINDS.map((option) => (
            <option key={option.kind} value={option.kind}>
              {option.label}
            </option>
          ))}
        </select>
        <button
          className="btn btn--ghost btn--sm"
          onClick={() => actions.move(block, -1)}
          disabled={readOnly || index === 0}
          title="Move up (Alt+Shift+Up)"
          aria-label="Move block up"
        >
          <Icon path="M8 13V3M3.5 7.5 8 3l4.5 4.5" />
        </button>
        <button
          className="btn btn--ghost btn--sm"
          onClick={() => actions.move(block, 1)}
          disabled={readOnly || index === total - 1}
          title="Move down (Alt+Shift+Down)"
          aria-label="Move block down"
        >
          <Icon path="M8 3v10M3.5 8.5 8 13l4.5-4.5" />
        </button>
        <button
          className="btn btn--ghost btn--sm text-block__delete"
          onClick={() => actions.remove(block)}
          disabled={readOnly}
          title="Delete block"
          aria-label="Delete block"
        >
          <Icon path="M4 4l8 8M12 4l-8 8" />
        </button>
        {relationshipCount > 0 && (
          <span
            className="text-block__links"
            title={`${relationshipCount} connection(s) in Mind Map / Flowchart`}
          >
            <Icon path="M6.5 9.5l3-3M7 4.5l1-1a2.5 2.5 0 0 1 3.5 3.5l-1 1M9 11.5l-1 1A2.5 2.5 0 0 1 4.5 9l1-1" />
            {relationshipCount}
          </span>
        )}
        {usedIn.length > 0 && (
          <span className="text-block__used" title="Blocks in other views were made from this text">
            Used in {usedIn.join(", ")}
          </span>
        )}
      </div>

      <div className="text-block__body">
        {isText ? (
          <TextContentEditor {...props} content={block.content as string} />
        ) : isList ? (
          <ListContentEditor {...props} items={block.content as string[]} />
        ) : (
          <StructuredPreview block={block} readOnly={readOnly} actions={actions} />
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Text blocks: heading, paragraph, concept, process, decision
// ---------------------------------------------------------------------------

function TextContentEditor({
  block,
  documentId,
  isActive,
  readOnly,
  focusRequest,
  actions,
  content,
}: TextBlockProps & { content: string }) {
  const draft = useBlockDraft<string>(documentId, block.id, content);
  const ref = useRef<HTMLTextAreaElement>(null);
  const value = draft.value;
  const isHeading = block.type === "heading";
  const level = headingLevel(block);

  useAutosize(ref, isActive ? value : "");

  useEffect(() => {
    const el = ref.current;
    if (!focusRequest || !el) return;
    el.focus();
    const pos = resolveCaret(focusRequest.caret, el.value.length);
    el.setSelectionRange(pos, pos);
  }, [focusRequest, isActive]);

  const { update, reset, release, commit } = draft;
  useEffect(() => {
    if (!isActive) return;
    actions.registerFormatter(block.id, (marker) => {
      const el = ref.current;
      if (!el || readOnly) return;
      const next = toggleMarker(el.value, el.selectionStart, el.selectionEnd, marker);
      update(next.text);
      requestAnimationFrame(() => {
        el.focus();
        el.setSelectionRange(next.selectionStart, next.selectionEnd);
      });
    });
    return () => actions.registerFormatter(block.id, null);
  }, [actions, block.id, isActive, readOnly, update]);

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    const el = e.currentTarget;
    const { selectionStart: start, selectionEnd: end, value: text } = el;
    const collapsedAtStart = start === 0 && end === 0;

    const marker = formatShortcut(e);
    if (marker) {
      e.preventDefault();
      if (readOnly) return;
      const next = toggleMarker(text, start, end, marker);
      update(next.text);
      requestAnimationFrame(() => el.setSelectionRange(next.selectionStart, next.selectionEnd));
      return;
    }

    if (e.altKey && e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      actions.move(block, e.key === "ArrowUp" ? -1 : 1);
      return;
    }

    if (e.key === "Enter") {
      // Shift+Enter inserts a line break, except in single-line headings.
      if (e.shiftKey && !isHeading) return;
      e.preventDefault();
      if (readOnly || e.shiftKey) return;
      if (collapsedAtStart && text.length > 0) {
        actions.insertParagraphAbove(block);
        return;
      }
      const before = text.slice(0, start);
      const after = text.slice(end);
      if (actions.splitText(block, before, after)) reset();
      return;
    }

    if (e.key === "Backspace" && collapsedAtStart && !readOnly) {
      if (text === "") {
        e.preventDefault();
        if (actions.backspaceEmpty(block)) reset();
        return;
      }
      if (actions.mergeWithPrevious(block, text)) {
        e.preventDefault();
        reset();
      }
      return;
    }

    if (e.key === "ArrowUp" && collapsedAtStart) {
      e.preventDefault();
      actions.focusNeighbor(block, -1);
    } else if (e.key === "ArrowDown" && start === text.length && end === text.length) {
      e.preventDefault();
      actions.focusNeighbor(block, 1);
    }
  };

  const typeClass = isHeading ? `text-heading text-heading--h${level}` : `text-paragraph text-paragraph--${block.type}`;
  const badge = !isHeading && block.type !== "paragraph" && (
    <span className={`text-block__badge text-block__badge--${block.type}`}>
      {blockTypeLabel(block.type)}
    </span>
  );

  if (!isActive) {
    return (
      <div className="text-block__row">
        {badge}
        <div
          className={`text-block__display ${typeClass}`}
          role="textbox"
          aria-readonly={readOnly}
          aria-label={placeholderFor(block)}
          tabIndex={0}
          onFocus={() => actions.activate(block.id)}
          onClick={() => actions.activate(block.id)}
        >
          {value ? renderInlineText(value) : <span className="text-placeholder">{placeholderFor(block)}</span>}
        </div>
      </div>
    );
  }

  return (
    <div className="text-block__row">
      {badge}
      <textarea
        ref={ref}
        className={`text-block__input ${typeClass}`}
        value={value}
        rows={1}
        readOnly={readOnly}
        placeholder={placeholderFor(block)}
        aria-label={placeholderFor(block)}
        onChange={(e) => update(isHeading ? e.target.value.replace(/\n/g, " ") : e.target.value)}
        onKeyDown={onKeyDown}
        onBlur={(e) => {
          // Commit synchronously: blur fires before the click handler of
          // whatever took focus. Only the UI cleanup is deferred.
          commit();
          deferBlur(e, () => {
            release();
            actions.deactivate(block.id);
          });
        }}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// List blocks
// ---------------------------------------------------------------------------

type ItemFocus = { index: number; caret: Caret; nonce: number };

function ListContentEditor({
  block,
  documentId,
  isActive,
  readOnly,
  focusRequest,
  actions,
  items: canonicalItems,
}: TextBlockProps & { items: string[] }) {
  const draft = useBlockDraft<string[]>(documentId, block.id, canonicalItems);
  const draftItems = draft.value;
  const items = useMemo(() => (draftItems.length > 0 ? draftItems : [""]), [draftItems]);
  const ordered = block.ordered === true;
  const ListTag = ordered ? "ol" : "ul";
  const itemRefs = useRef<(HTMLTextAreaElement | null)[]>([]);
  const listRef = useRef<HTMLOListElement & HTMLUListElement>(null);
  const activeItem = useRef(0);
  const nonce = useRef(0);
  const [itemFocus, setItemFocus] = useState<ItemFocus | null>(null);
  const { update, reset, release, commit } = draft;

  const focusItem = (index: number, caret: Caret) => {
    nonce.current += 1;
    setItemFocus({ index, caret, nonce: nonce.current });
  };

  // Focus requested by TextView (navigation between blocks)
  useEffect(() => {
    if (!focusRequest) return;
    const count = itemRefs.current.filter(Boolean).length;
    const index =
      focusRequest.item ??
      (focusRequest.caret === "start" ? 0 : Math.max(count - 1, 0));
    const el = itemRefs.current[index];
    if (!el) return;
    el.focus();
    const pos = resolveCaret(focusRequest.caret, el.value.length);
    el.setSelectionRange(pos, pos);
  }, [focusRequest, isActive]);

  // Focus requested internally (new item, merged item)
  useEffect(() => {
    if (!itemFocus) return;
    const el = itemRefs.current[itemFocus.index];
    if (!el) return;
    el.focus();
    const pos = resolveCaret(itemFocus.caret, el.value.length);
    el.setSelectionRange(pos, pos);
  }, [itemFocus]);

  useLayoutEffect(() => {
    const inputs = listRef.current?.querySelectorAll<HTMLTextAreaElement>("textarea") ?? [];
    for (const el of inputs) {
      el.style.height = "auto";
      el.style.height = `${el.scrollHeight}px`;
    }
  }, [items, isActive]);

  useEffect(() => {
    if (!isActive) return;
    actions.registerFormatter(block.id, (marker) => {
      const i = activeItem.current;
      const el = itemRefs.current[i];
      if (!el || readOnly) return;
      const next = toggleMarker(el.value, el.selectionStart, el.selectionEnd, marker);
      // Read the live values from the inputs (they mirror the current draft).
      const nextItems = itemRefs.current.slice(0, items.length).map((r) => r?.value ?? "");
      nextItems[i] = next.text;
      update(nextItems);
      requestAnimationFrame(() => {
        el.focus();
        el.setSelectionRange(next.selectionStart, next.selectionEnd);
      });
    });
    return () => actions.registerFormatter(block.id, null);
  }, [actions, block.id, isActive, readOnly, update, items.length]);

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>, i: number) => {
    if (e.nativeEvent.isComposing) return;
    const el = e.currentTarget;
    const { selectionStart: start, selectionEnd: end, value: text } = el;
    const collapsedAtStart = start === 0 && end === 0;

    const marker = formatShortcut(e);
    if (marker) {
      e.preventDefault();
      if (readOnly) return;
      const next = toggleMarker(text, start, end, marker);
      const nextItems = [...items];
      nextItems[i] = next.text;
      update(nextItems);
      requestAnimationFrame(() => el.setSelectionRange(next.selectionStart, next.selectionEnd));
      return;
    }

    if (e.altKey && e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      actions.move(block, e.key === "ArrowUp" ? -1 : 1);
      return;
    }

    if (e.key === "Enter") {
      e.preventDefault();
      if (readOnly) return;
      if (text === "") {
        // Enter on an empty item exits the list.
        if (actions.exitList(block, i, items)) reset();
        return;
      }
      const nextItems = [...items];
      nextItems.splice(i, 1, text.slice(0, start), text.slice(end));
      update(nextItems, true);
      focusItem(i + 1, "start");
      return;
    }

    if (e.key === "Backspace" && collapsedAtStart && !readOnly) {
      if (text === "") {
        e.preventDefault();
        if (items.length === 1) {
          if (actions.emptyListToParagraph(block)) reset();
          return;
        }
        const nextItems = items.filter((_, idx) => idx !== i);
        update(nextItems, true);
        if (i > 0) focusItem(i - 1, "end");
        else focusItem(0, "start");
        return;
      }
      if (i > 0) {
        // Merge this item into the previous one.
        e.preventDefault();
        const prev = items[i - 1];
        const nextItems = [...items];
        nextItems.splice(i - 1, 2, prev + text);
        update(nextItems, true);
        focusItem(i - 1, prev.length);
      }
      return;
    }

    if (e.key === "ArrowUp" && collapsedAtStart) {
      e.preventDefault();
      if (i > 0) focusItem(i - 1, "end");
      else actions.focusNeighbor(block, -1);
    } else if (e.key === "ArrowDown" && start === text.length && end === text.length) {
      e.preventDefault();
      if (i < items.length - 1) focusItem(i + 1, "start");
      else actions.focusNeighbor(block, 1);
    }
  };

  if (!isActive) {
    return (
      <ListTag
        className={`text-list text-list--${ordered ? "ordered" : "bulleted"} text-block__display`}
        tabIndex={0}
        aria-label={ordered ? "Numbered list (press Enter or click to edit)" : "Bulleted list (press Enter or click to edit)"}
        onFocus={() => actions.activate(block.id)}
        onClick={() => actions.activate(block.id)}
      >
        {items.map((item, i) => (
          <li key={i}>
            {item ? renderInlineText(item) : <span className="text-placeholder">List item</span>}
          </li>
        ))}
      </ListTag>
    );
  }

  return (
    <ListTag ref={listRef} className={`text-list text-list--${ordered ? "ordered" : "bulleted"}`}>
      {items.map((item, i) => (
        <li key={i}>
          <textarea
            ref={(el) => {
              itemRefs.current[i] = el;
            }}
            className="text-block__input text-list__input"
            value={item}
            rows={1}
            readOnly={readOnly}
            placeholder="List item"
            aria-label={`List item ${i + 1}`}
            onFocus={() => {
              activeItem.current = i;
            }}
            onChange={(e) => {
              const nextItems = [...items];
              nextItems[i] = e.target.value.replace(/\n/g, " ");
              update(nextItems);
            }}
            onKeyDown={(e) => onKeyDown(e, i)}
            onBlur={(e) => {
              // Commit synchronously (see TextContentEditor); moving between
              // items of the same list only commits, it doesn't end editing.
              commit();
              deferBlur(e, () => {
                release();
                actions.deactivate(block.id);
              });
            }}
          />
        </li>
      ))}
    </ListTag>
  );
}

// ---------------------------------------------------------------------------
// Tables and blocks with unexpected content — shown read-only, never altered
// ---------------------------------------------------------------------------

function StructuredPreview({
  block,
  readOnly,
  actions,
}: {
  block: ContentBlock;
  readOnly: boolean;
  actions: TextBlockActions;
}) {
  const { content } = block;

  if (block.type === "table" && isCanonicalTable(content)) {
    const previewRows = content.rows.slice(0, 5);
    return (
      <div className="text-structured">
        <div className="text-structured__label">
          Table · {content.rows.length} row(s) × {content.columns.length} column(s) — edit it in the Grid view
        </div>
        <div className="text-structured__scroll">
          <table className="text-table-preview">
            <thead>
              <tr>
                {content.columns.map((c, i) => (
                  <th key={i}>{renderInlineText(c)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {previewRows.map((row, r) => (
                <tr key={r}>
                  {row.map((cell, c) => (
                    <td key={c}>{renderInlineText(cell)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {content.rows.length > previewRows.length && (
          <div className="text-structured__more">
            … {content.rows.length - previewRows.length} more row(s)
          </div>
        )}
      </div>
    );
  }

  const canRepair =
    !hasValidContentShape(block) &&
    ((block.type === "list" && typeof content === "string") ||
      (isTextBlockType(block.type) && Array.isArray(content)));

  const description =
    block.type === "table"
      ? "Table data in a non-standard format — shown read-only. The Grid view can convert it to an editable table after confirmation."
      : `This ${blockTypeLabel(block.type).toLowerCase()} block has content in an unexpected format and is shown read-only so nothing is lost.`;

  return (
    <div className="text-structured text-structured--warn">
      <div className="text-structured__label">{description}</div>
      <pre className="text-structured__raw">
        {typeof content === "string" ? content : JSON.stringify(content, null, 2)}
      </pre>
      {canRepair && (
        <button
          className="btn btn--ghost btn--sm"
          disabled={readOnly}
          onClick={() => actions.repairShape(block)}
        >
          {block.type === "list" ? "Convert text to list items" : "Join items into text"}
        </button>
      )}
    </div>
  );
}
