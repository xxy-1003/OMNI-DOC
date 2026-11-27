import { useCallback, useMemo, useRef, useState } from "react";
import "../shared/selection.css";
import { WelcomePanel } from "../shell/WelcomePanel";
import "./text.css";

import { isVisibleIn, visibleBlocksForView, hiddenBlockCount } from "../../core/document";
import type { ContentBlock, NewBlockInput } from "../../core/document";
import { derivedBlocksOf, linkedBlockIds, moveTargetIndex, usageBySource, usageLabels } from "../../core/views";
import {
  convertBlock,
  hasValidContentShape,
  isTextBlockType,
  listItemsToText,
  textToListItems,
  type TextBlockKind,
} from "../../core/document/blockConversion";
import { useDocumentStore } from "../../store/documentStore";
import { useSelectionStore } from "../../store/selectionStore";
import { flushPendingEdits } from "../shared/pendingEdits";
import { usePendingEditGuards } from "../shared/usePendingEditGuards";
import type { InlineMarker } from "../../core/format/inline";
import { handleTextViewKeyDown, selectTextBlock } from "./selectionHandlers";
import {
  TextBlock,
  type Caret,
  type FocusRequest,
  type Formatter,
  type TextBlockActions,
} from "./TextBlock";

const store = () => useDocumentStore.getState();

/** The blocks the Text view shows, in document order. Blocks other views own are not in it. */
const visible = () => store().document.blocks.filter((b) => isVisibleIn(b, "text"));

/** Blocks the Text view can place a caret in. */
function isEditable(block: ContentBlock): boolean {
  return (
    hasValidContentShape(block) &&
    (isTextBlockType(block.type) || block.type === "list")
  );
}

function newBlockInput(kind: TextBlockKind): NewBlockInput {
  const id = crypto.randomUUID();
  switch (kind) {
    case "heading-1":
    case "heading-2":
    case "heading-3":
      return { id, type: "heading", content: "", level: Number(kind.slice(-1)) as 1 | 2 | 3 };
    case "bulleted-list":
      return { id, type: "list", content: [""], ordered: false };
    case "numbered-list":
      return { id, type: "list", content: [""], ordered: true };
    default:
      return { id, type: kind, content: "" };
  }
}

const QUICK_ADD: { kind: TextBlockKind; label: string }[] = [
  { kind: "paragraph", label: "Paragraph" },
  { kind: "heading-2", label: "Heading" },
  { kind: "bulleted-list", label: "Bulleted list" },
  { kind: "numbered-list", label: "Numbered list" },
];

export function TextView() {
  const document = useDocumentStore((s) => s.document);
  const documents = useDocumentStore((s) => s.documents);
  const isLoading = useDocumentStore((s) => s.isLoading);
  const selectedBlockIds = useSelectionStore((s) => s.selectedBlockIds);

  const isDocumentSaved = documents.some((d) => d.id === document.id);
  const readOnly = isLoading || !isDocumentSaved;

  const [activeBlockId, setActiveBlockId] = useState<string | null>(null);
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const formatters = useRef(new Map<string, Formatter>());
  const nonce = useRef(0);

  // "Used in" chips: where each original block is used in other views.
  const usage = useMemo(() => usageBySource(document), [document]);
  const linked = useMemo(() => linkedBlockIds(selectedBlockIds, document), [selectedBlockIds, document]);

  const relationshipCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of document.relationships) {
      counts.set(r.sourceBlockId, (counts.get(r.sourceBlockId) ?? 0) + 1);
      counts.set(r.targetBlockId, (counts.get(r.targetBlockId) ?? 0) + 1);
    }
    return counts;
  }, [document.relationships]);

  // Commit drafts if the tab is hidden, the page is closed or the view unmounts.
  usePendingEditGuards();

  // ---------------------------------------------------------------------------
  // Actions — every change goes through the shared store's operations
  // ---------------------------------------------------------------------------

  const actions = useMemo<TextBlockActions>(() => {
    const report = (error: unknown) => {
      setNotice(error instanceof Error ? error.message : "Unable to update the document.");
    };
    // Commit every pending draft before a structural change. If any draft
    // can't be committed, the action is aborted (the drafts stay registered
    // and visible) and the problem is reported.
    const flushed = (): boolean => {
      const { failures } = flushPendingEdits();
      if (failures.length === 0) return true;
      report(failures[0]);
      return false;
    };
    const current = (blockId: string) =>
      store().document.blocks.find((b) => b.id === blockId) ?? null;
    const run = (promise: Promise<unknown>) => {
      promise.catch(report);
    };
    const requestFocus = (blockId: string, caret: Caret, item?: number) => {
      nonce.current += 1;
      setActiveBlockId(blockId);
      setFocusRequest({ blockId, caret, item, nonce: nonce.current });
    };
    const indexOf = (blockId: string) =>
      store().document.blocks.findIndex((b) => b.id === blockId);
    const linkCount = (blockId: string) =>
      store().document.relationships.filter(
        (r) => r.sourceBlockId === blockId || r.targetBlockId === blockId
      ).length;
    // Neighbours are taken from the blocks this view shows: a block that belongs to another view
    // is never focused, merged into or moved past by mistake.
    const editableNeighbor = (blockId: string, direction: -1 | 1) => {
      const blocks = visible();
      const start = blocks.findIndex((b) => b.id === blockId);
      for (let i = start + direction; start !== -1 && i >= 0 && i < blocks.length; i += direction) {
        if (isEditable(blocks[i])) return blocks[i];
      }
      return null;
    };
    const insert = (index: number, input: NewBlockInput) => {
      run(store().insertContentBlock(index, input));
    };

    return {
      select: selectTextBlock,

      activate: (blockId) => {
        setNotice(null);
        requestFocus(blockId, "end");
      },

      deactivate: (blockId) => {
        setActiveBlockId((current) => (current === blockId ? null : current));
      },

      splitText: (block, before, after) => {
        if (!flushed()) return false;
        const index = indexOf(block.id);
        if (index === -1) return false;
        // Compare with the canonical content *after* the flush (which may have
        // just committed this block's own draft), not the render-time props.
        if (before !== current(block.id)?.content) {
          run(store().updateContentBlock(block.id, { content: before }));
        }
        // Enter in a heading continues with a paragraph; other text types
        // (paragraph, concept, process, decision) continue with the same type.
        const type = block.type === "heading" ? "paragraph" : block.type;
        const input: NewBlockInput = { id: crypto.randomUUID(), type, content: after };
        insert(index + 1, input);
        requestFocus(input.id!, "start");
        return true;
      },

      insertParagraphAbove: (block) => {
        if (!flushed()) return false;
        const index = indexOf(block.id);
        if (index === -1) return false;
        insert(index, { id: crypto.randomUUID(), type: "paragraph", content: "" });
        requestFocus(block.id, "start");
        return true;
      },

      backspaceEmpty: (block) => {
        if (!flushed()) return false;
        const fresh = current(block.id);
        if (!fresh) return false;
        // Empty non-paragraph text block → becomes a paragraph (same ID).
        if (fresh.type !== "paragraph") {
          const result = convertBlock({ ...fresh, content: "" }, "paragraph");
          if (!result.ok) return false;
          run(store().updateContentBlock(block.id, result.updates));
          requestFocus(block.id, "start");
          return true;
        }
        if (linkCount(block.id) > 0) {
          setNotice(
            "This block has Mind Map / Flowchart connections. Use the ✕ button to delete it."
          );
          return false;
        }
        if (visible().length <= 1) return false;
        const target = editableNeighbor(block.id, -1) ?? editableNeighbor(block.id, 1);
        run(store().deleteContentBlock(block.id));
        if (target) requestFocus(target.id, "end");
        return true;
      },

      mergeWithPrevious: (block, text) => {
        const shown = visible();
        const before = shown.findIndex((b) => b.id === block.id);
        const candidate = before > 0 ? shown[before - 1] : null;
        if (!candidate || !isEditable(candidate) || linkCount(block.id) > 0) return false;
        if (!flushed()) return false;
        // Re-read after the flush so the previous block's latest content is used.
        const now = visible();
        const index = now.findIndex((b) => b.id === block.id);
        const previous = index > 0 ? now[index - 1] : null;
        if (!previous || !isEditable(previous)) return false;

        if (typeof previous.content === "string") {
          const joinAt = previous.content.length;
          run(store().updateContentBlock(previous.id, { content: previous.content + text }));
          run(store().deleteContentBlock(block.id));
          requestFocus(previous.id, joinAt);
        } else {
          const items = [...(previous.content as string[])];
          const last = items.length - 1;
          const joinAt = items[last]?.length ?? 0;
          if (last < 0) items.push(text);
          else items[last] = items[last] + text;
          run(store().updateContentBlock(previous.id, { content: items }));
          run(store().deleteContentBlock(block.id));
          requestFocus(previous.id, joinAt, Math.max(last, 0));
        }
        return true;
      },

      exitList: (block, itemIndex, items) => {
        if (!flushed()) return false;
        const index = indexOf(block.id);
        if (index === -1) return false;
        const before = items.slice(0, itemIndex);
        const after = items.slice(itemIndex + 1);
        const paragraph: NewBlockInput = { id: crypto.randomUUID(), type: "paragraph", content: "" };

        if (before.length === 0 && after.length === 0) {
          // The list only had this empty item: turn it into a paragraph (same ID).
          run(
            store().updateContentBlock(block.id, {
              type: "paragraph",
              content: "",
              ordered: undefined,
            })
          );
          requestFocus(block.id, "start");
          return true;
        }

        if (before.length === 0) {
          // Empty first item: paragraph goes above, the list keeps its ID.
          run(store().updateContentBlock(block.id, { content: after }));
          insert(index, paragraph);
        } else {
          // The list keeps the items before; a paragraph follows; any items
          // after the empty one continue in a new list of the same kind.
          run(store().updateContentBlock(block.id, { content: before }));
          insert(index + 1, paragraph);
          if (after.length > 0) {
            insert(index + 2, {
              id: crypto.randomUUID(),
              type: "list",
              content: after,
              ordered: block.ordered,
            });
          }
        }
        requestFocus(paragraph.id!, "start");
        return true;
      },

      emptyListToParagraph: (block) => {
        if (!flushed()) return false;
        if (!current(block.id)) return false;
        run(
          store().updateContentBlock(block.id, {
            type: "paragraph",
            content: "",
            ordered: undefined,
          })
        );
        requestFocus(block.id, "start");
        return true;
      },

      focusNeighbor: (block, direction) => {
        const target = editableNeighbor(block.id, direction);
        if (target) requestFocus(target.id, direction === -1 ? "end" : "start");
      },

      move: (block, delta) => {
        if (!flushed()) return;
        // Move past the next block this view shows. Blocks of other views keep their order.
        const target = moveTargetIndex(store().document, "text", block.id, delta);
        if (target === null) return;
        run(store().moveContentBlock(block.id, target));
        if (isEditable(block)) requestFocus(block.id, "end");
      },

      convert: (block, kind) => {
        if (!flushed()) return;
        const fresh = current(block.id);
        if (!fresh) return;
        const result = convertBlock(fresh, kind);
        if (!result.ok) {
          setNotice(result.reason);
          return;
        }
        setNotice(null);
        run(store().updateContentBlock(block.id, result.updates));
      },

      remove: (block) => {
        if (!flushed()) return;
        const links = linkCount(block.id);
        const derived = derivedBlocksOf(block.id, store().document).length;
        const warnings: string[] = [];
        if (links > 0) {
          warnings.push(
            `This block has ${links} connection(s) in the Mind Map / Flowchart. Deleting it also removes those connections.`
          );
        }
        if (derived > 0) {
          warnings.push(
            `${derived} block(s) in other views were made from this block. They are kept, and will show that their source is missing.`
          );
        }
        if (warnings.length > 0 && !window.confirm(`${warnings.join("\n\n")}\n\nDelete anyway?`)) {
          return;
        }
        run(store().deleteContentBlock(block.id));
        setActiveBlockId((current) => (current === block.id ? null : current));
      },

      repairShape: (block) => {
        if (!flushed()) return;
        const fresh = current(block.id);
        if (!fresh) return;
        const { content } = fresh;
        if (fresh.type === "list" && typeof content === "string") {
          const items = textToListItems(content);
          if (window.confirm(`Convert this text into ${items.length} list item(s), one per line?`)) {
            run(store().updateContentBlock(block.id, { content: items }));
          }
        } else if (isTextBlockType(fresh.type) && Array.isArray(content)) {
          if (window.confirm("Join these items into a single text block, one item per line?")) {
            run(store().updateContentBlock(block.id, { content: listItemsToText(content) }));
          }
        }
      },

      registerFormatter: (blockId, formatter) => {
        if (formatter) formatters.current.set(blockId, formatter);
        else formatters.current.delete(blockId);
      },
    };
  }, []);

  const addBlock = useCallback(
    (kind: TextBlockKind) => {
      const { failures } = flushPendingEdits();
      if (failures.length > 0) {
        setNotice(failures[0] instanceof Error ? failures[0].message : "Unable to save pending edits.");
        return;
      }
      const blocks = store().document.blocks;
      const activeIndex = activeBlockId ? blocks.findIndex((b) => b.id === activeBlockId) : -1;
      const index = activeIndex === -1 ? blocks.length : activeIndex + 1;
      const input = newBlockInput(kind);
      store()
        .insertContentBlock(index, input)
        .catch((error: unknown) =>
          setNotice(error instanceof Error ? error.message : "Unable to add block.")
        );
      nonce.current += 1;
      setActiveBlockId(input.id!);
      setFocusRequest({ blockId: input.id!, caret: "start", nonce: nonce.current });
    },
    [activeBlockId]
  );

  const applyFormat = (marker: InlineMarker) => {
    if (activeBlockId) formatters.current.get(activeBlockId)?.(marker);
  };

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  if (!isDocumentSaved) {
    return (
      <div className="text-view">
        <WelcomePanel viewName="Text" />
      </div>
    );
  }

  const blocks = visibleBlocksForView(document, "text");
  const hidden = hiddenBlockCount(document, "text");

  return (
    <div className="text-view">
      <div className="graph-toolbar text-toolbar">
        <span className="toolbar-label">Add</span>
        {QUICK_ADD.map(({ kind, label }) => (
          <button
            key={kind}
            className="btn btn--ghost btn--sm"
            disabled={readOnly}
            onClick={() => addBlock(kind)}
          >
            + {label}
          </button>
        ))}
        <span className="toolbar-divider" />
        <span className="toolbar-label">Format</span>
        {(
          [
            ["**", "B", "Bold (Ctrl+B)"],
            ["*", "I", "Italic (Ctrl+I)"],
            ["`", "</>", "Code (Ctrl+E)"],
          ] as [InlineMarker, string, string][]
        ).map(([marker, label, title]) => (
          <button
            key={marker}
            className={`btn btn--ghost btn--sm text-format text-format--${label === "B" ? "bold" : label === "I" ? "italic" : "code"}`}
            disabled={readOnly || activeBlockId === null}
            title={title}
            aria-label={title}
            // Keep focus (and the selection) in the editor.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => applyFormat(marker)}
          >
            {label}
          </button>
        ))}
        <span className="text-toolbar__spacer" />

      </div>

      {isLoading && <div className="graph-hint">Loading document…</div>}
      {notice && (
        <div className="graph-error" role="alert">
          {notice}
          <button className="btn btn--ghost btn--sm" onClick={() => setNotice(null)}>
            Dismiss
          </button>
        </div>
      )}

      <div
        className="text-scroll"
        onClick={(e) => {
          // Click on empty view space (not on a block or a control).
          const el = e.target as Element;
          if (el === e.currentTarget || el.classList.contains("text-page")) {
            useSelectionStore.getState().clearSelection();
          }
        }}
        onKeyDown={(e) => {
          handleTextViewKeyDown(e.key, e.target as Element);
        }}
      >

        <article className="text-page" aria-label="Document text">
          {blocks.length === 0 ? (
            <div className="view-empty text-empty">
              <p>{hidden > 0 ? "This document has no text yet." : "This document is empty."}</p>
              {hidden > 0 && (
                <p className="text-empty__note">
                  {hidden} block{hidden === 1 ? "" : "s"} that belong to the Grid, Mind Map or Flowchart view{" "}
                  {hidden === 1 ? "is" : "are"} kept and shown there.
                </p>
              )}
              <div className="text-empty__actions">
                {QUICK_ADD.map(({ kind, label }) => (
                  <button
                    key={kind}
                    className="btn btn--sm"
                    disabled={readOnly}
                    onClick={() => addBlock(kind)}
                  >
                    + {label}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            blocks.map((block, index) => (
              <TextBlock
                key={block.id}
                block={block}
                index={index}
                total={blocks.length}
                documentId={document.id}
                relationshipCount={relationshipCounts.get(block.id) ?? 0}
                usedIn={usageLabels(usage.get(block.id) ?? {})}
                isActive={activeBlockId === block.id}
                isSelected={selectedBlockIds.includes(block.id)}
                isLinked={linked.has(block.id)}
                readOnly={readOnly}
                focusRequest={focusRequest?.blockId === block.id ? focusRequest : null}
                actions={actions}
              />
            ))
          )}
        </article>

        <p className="graph-hint-footer text-footer">
          Enter: new block / list item · Shift+Enter: line break · Enter on an empty list item: exit list ·
          Backspace on an empty block: remove it · Alt+Shift+Up/Down: move block · Ctrl+B / I / E: bold, italic, code
        </p>
      </div>
    </div>
  );
}
