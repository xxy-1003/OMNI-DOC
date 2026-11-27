import { useState, type KeyboardEvent } from "react";

import { GridIcon } from "./GridIcon";
import { addSheet, deleteSheet, renameSheet, type Sheet } from "./sheetActions";

interface SheetTabsProps {
  sheets: Sheet[];
  activeId: string | null;
  readOnly?: boolean;
  onSelect: (blockId: string) => void;
  /** Called with the reason when an action is refused. Null clears it. */
  onNotice?: (message: string | null) => void;
  /** Injected for tests. Defaults to window.confirm. */
  confirm?: (message: string) => boolean;
}

/** One tab per table block the Grid owns. Add, rename (double-click or F2) and delete (asks first). */
export function SheetTabs({ sheets, activeId, readOnly = false, onSelect, onNotice, confirm }: SheetTabsProps) {
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  const ask = confirm ?? ((message: string) => window.confirm(message));

  const report = (result: { ok: boolean; reason?: string }) => {
    onNotice?.(result.ok ? null : (result.reason ?? "That didn't work."));
    return result.ok;
  };

  const finishRename = (save: boolean) => {
    const current = renaming;
    setRenaming(null);
    if (current && save) report(renameSheet(current.id, current.value));
  };

  const onTabKey = (e: KeyboardEvent<HTMLElement>, index: number) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const next = sheets[index + (e.key === "ArrowLeft" ? -1 : 1)];
      if (next) onSelect(next.id);
    } else if (e.key === "F2" && !readOnly) {
      e.preventDefault();
      setRenaming({ id: sheets[index].id, value: sheets[index].title ?? "" });
    }
  };

  return (
    <div className="sheet-tabs" role="tablist" aria-label="Sheets">
      {sheets.map((sheet, index) => {
        const active = sheet.id === activeId;
        return (
          <span key={sheet.id} className={`sheet-tab${active ? " sheet-tab--active" : ""}`}>
            {renaming?.id === sheet.id ? (
              <input
                className="sheet-tab__input"
                aria-label={`Rename ${sheet.name}`}
                value={renaming.value}
                placeholder={sheet.name}
                autoFocus
                onChange={(e) => setRenaming({ id: sheet.id, value: e.target.value })}
                onBlur={() => finishRename(true)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") finishRename(true);
                  else if (e.key === "Escape") finishRename(false);
                }}
              />
            ) : (
              <button
                type="button"
                role="tab"
                className="sheet-tab__label"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                onClick={() => onSelect(sheet.id)}
                onDoubleClick={() => !readOnly && setRenaming({ id: sheet.id, value: sheet.title ?? "" })}
                onKeyDown={(e) => onTabKey(e, index)}
                title={readOnly ? sheet.name : `${sheet.name} (double-click or F2 to rename)`}
              >
                {sheet.name}
              </button>
            )}
            {active && (
              <button
                type="button"
                className="sheet-tab__delete"
                disabled={readOnly}
                aria-label={`Delete ${sheet.name}`}
                title={`Delete ${sheet.name}`}
                onClick={() => {
                  const result = deleteSheet(sheet.id, ask);
                  if (!report(result)) return;
                  if (result.ok && result.deleted) {
                    const neighbor = sheets[index + 1] ?? sheets[index - 1];
                    if (neighbor) onSelect(neighbor.id);
                  }
                }}
              >
                <GridIcon name="close" />
              </button>
            )}
          </span>
        );
      })}
      <button
        type="button"
        className="sheet-tabs__add"
        disabled={readOnly}
        aria-label="Add sheet"
        title="Add sheet"
        onClick={() => {
          const result = addSheet(activeId);
          if (report(result) && result.ok) onSelect(result.id);
        }}
      >
        <GridIcon name="plus" />
      </button>
    </div>
  );
}
