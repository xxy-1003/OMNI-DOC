import { useEffect, useRef, useState } from "react";
import type { OmniDocument } from "../../core/document";
import { useDocumentStore } from "../../store/documentStore";
import { blockLabel, blockSearchText, blockTypeLabel } from "../shared/blockUtils";
import { parseCommand } from "./replParser";
import { resolveId } from "./replUtils";

// ---------------------------------------------------------------------------
// Output entry types
// ---------------------------------------------------------------------------

type OutputKind = "input" | "output" | "error" | "success";

interface OutputEntry {
  id: number;
  kind: OutputKind;
  text: string;
}

let entryCounter = 0;
function makeEntry(kind: OutputKind, text: string): OutputEntry {
  return { id: entryCounter++, kind, text };
}

// ---------------------------------------------------------------------------
// Store slice type for the execute function
// ---------------------------------------------------------------------------

type StoreState = ReturnType<typeof useDocumentStore.getState>;

interface StoreActions {
  addContentBlock: StoreState["addContentBlock"];
  updateContentBlock: StoreState["updateContentBlock"];
  deleteContentBlock: StoreState["deleteContentBlock"];
  addRelationship: StoreState["addRelationship"];
  deleteRelationship: StoreState["deleteRelationship"];
}

const HELP_TEXT = `Available commands:
  help                              Show this help
  list blocks                       List all content blocks
  list relationships                List all relationships
  add <type> <content>              Add a new block
    Types: heading paragraph concept process decision
    Create structured lists/tables in Text or Grid mode.
  update <blockId> <content>        Update a block's text content
  delete <blockId>                  Delete a block (also removes its connections)
  connect <srcId> <tgtId> [type=related] [label="text"]
                                    Add a relationship between two blocks
    Types: parent-child related next branch
    Use label="Your label" to annotate the connection (quotes required for spaces).
  disconnect <relationshipId>       Remove a relationship
  search <query>                    Search block content (case-insensitive, full text)

Tips:
  • IDs are shown in brackets when you list blocks/relationships.
  • Use quotes for content with spaces: add concept "My new idea"
  • connect defaults to type=related if no type given.
  • ID prefix matching is supported — use enough chars to be unambiguous.`;

// ---------------------------------------------------------------------------
// Execute command against document
// ---------------------------------------------------------------------------

async function executeCommand(
  input: string,
  document: OmniDocument,
  store: StoreActions,
  isDocumentSaved: boolean
): Promise<{ kind: OutputKind; text: string }> {
  const parsed = parseCommand(input);

  if (!parsed.ok) {
    return { kind: "error", text: parsed.message };
  }

  const { command } = parsed;

  if (command.cmd === "help") {
    return { kind: "output", text: HELP_TEXT };
  }

  if (!isDocumentSaved) {
    return {
      kind: "error",
      text: "No saved document is open. Create or open a document first.",
    };
  }

  if (command.cmd === "list") {
    if (command.target === "blocks") {
      if (document.blocks.length === 0) {
        return { kind: "output", text: "No blocks." };
      }
      const lines = document.blocks.map(
        (b) =>
          `[${b.id}]  ${blockTypeLabel(b.type).padEnd(10)}  ${blockLabel(b)}`
      );
      return { kind: "output", text: lines.join("\n") };
    }

    if (command.target === "relationships") {
      if (document.relationships.length === 0) {
        return { kind: "output", text: "No relationships." };
      }
      const lines = document.relationships.map((r) => {
        const src = document.blocks.find((b) => b.id === r.sourceBlockId);
        const tgt = document.blocks.find((b) => b.id === r.targetBlockId);
        const srcLabel = src ? blockLabel(src) : "(unknown)";
        const tgtLabel = tgt ? blockLabel(tgt) : "(unknown)";
        const labelPart = r.label ? ` "${r.label}"` : "";
        return `[${r.id}]  ${r.type.padEnd(14)}  ${srcLabel} → ${tgtLabel}${labelPart}`;
      });
      return { kind: "output", text: lines.join("\n") };
    }
  }

  if (command.cmd === "add") {
    // Only string content is accepted via REPL for type safety.
    // list/table content requires the dedicated views.
    if (command.blockType === "list" || command.blockType === "table") {
      return {
        kind: "error",
        text: `"${command.blockType}" blocks have structured content. Use the Text or Grid view to create them.`,
      };
    }

    try {
      await store.addContentBlock(command.blockType, command.content);
      return {
        kind: "success",
        text: `Added ${command.blockType} block. Run 'list blocks' to see the new ID.`,
      };
    } catch {
      return { kind: "error", text: "Failed to save new block to backend." };
    }
  }

  if (command.cmd === "update") {
    const resolved = resolveId(document.blocks, command.blockId, "Block");
    if (!resolved.ok) {
      return { kind: "error", text: resolved.error };
    }
    const blockId = resolved.id;

    const targetBlock = document.blocks.find((b) => b.id === blockId)!;

    if (typeof targetBlock.content !== "string") {
      return {
        kind: "error",
        text: `Block "${blockId}" has structured content (${targetBlock.type}). Use the Text or Grid view to edit it.`,
      };
    }

    try {
      await store.updateContentBlock(blockId, { content: command.content });
      return {
        kind: "success",
        text: `Updated block [${blockId}].`,
      };
    } catch {
      return { kind: "error", text: "Failed to save update to backend." };
    }
  }

  if (command.cmd === "delete") {
    const resolved = resolveId(document.blocks, command.blockId, "Block");
    if (!resolved.ok) {
      return { kind: "error", text: resolved.error };
    }
    const blockId = resolved.id;

    try {
      await store.deleteContentBlock(blockId);
      return {
        kind: "success",
        text: `Deleted block [${blockId}] and its connections.`,
      };
    } catch {
      return { kind: "error", text: "Failed to save deletion to backend." };
    }
  }

  if (command.cmd === "connect") {
    const srcResolved = resolveId(document.blocks, command.sourceId, "Block");
    if (!srcResolved.ok) {
      return { kind: "error", text: srcResolved.error };
    }

    const tgtResolved = resolveId(document.blocks, command.targetId, "Block");
    if (!tgtResolved.ok) {
      return { kind: "error", text: tgtResolved.error };
    }

    const sourceId = srcResolved.id;
    const targetId = tgtResolved.id;

    const result = await store.addRelationship(
      sourceId,
      targetId,
      command.relType,
      command.label
    );

    if (!result.ok) {
      return { kind: "error", text: result.error };
    }

    return {
      kind: "success",
      text: `Connected [${sourceId.slice(0, 8)}…] → [${targetId.slice(0, 8)}…] as "${command.relType}". Relationship ID: ${result.relationshipId}`,
    };
  }

  if (command.cmd === "disconnect") {
    const resolved = resolveId(
      document.relationships,
      command.relationshipId,
      "Relationship"
    );
    if (!resolved.ok) {
      return { kind: "error", text: resolved.error };
    }
    const relId = resolved.id;

    try {
      await store.deleteRelationship(relId);
      return {
        kind: "success",
        text: `Removed relationship [${relId}].`,
      };
    } catch {
      return { kind: "error", text: "Failed to save deletion to backend." };
    }
  }

  if (command.cmd === "search") {
    const q = command.query.toLowerCase();
    const matches = document.blocks.filter((b) =>
      blockSearchText(b).toLowerCase().includes(q)
    );

    if (matches.length === 0) {
      return { kind: "output", text: `No blocks match "${command.query}".` };
    }

    const lines = matches.map(
      (b) => `[${b.id}]  ${blockTypeLabel(b.type).padEnd(10)}  ${blockLabel(b)}`
    );
    return {
      kind: "output",
      text: `${matches.length} result(s) for "${command.query}":\n${lines.join("\n")}`,
    };
  }

  return { kind: "error", text: "Unhandled command." };
}

// ---------------------------------------------------------------------------
// ReplView component
// ---------------------------------------------------------------------------

export function ReplView() {
  const document = useDocumentStore((s) => s.document);
  const documents = useDocumentStore((s) => s.documents);
  const addContentBlock = useDocumentStore((s) => s.addContentBlock);
  const updateContentBlock = useDocumentStore((s) => s.updateContentBlock);
  const deleteContentBlock = useDocumentStore((s) => s.deleteContentBlock);
  const addRelationship = useDocumentStore((s) => s.addRelationship);
  const deleteRelationship = useDocumentStore((s) => s.deleteRelationship);
  const isSaving = useDocumentStore((s) => s.isSaving);
  const error = useDocumentStore((s) => s.error);

  const isDocumentSaved = documents.some((d) => d.id === document.id);

  const [input, setInput] = useState("");
  const [output, setOutput] = useState<OutputEntry[]>([
    makeEntry("output", 'OMNI REPL ready. Type "help" for available commands.'),
  ]);
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [isRunning, setIsRunning] = useState(false);

  const outputRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Auto-scroll output
  useEffect(() => {
    const el = outputRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [output]);

  // Track the last store error appended to avoid duplicates.
  // Error is shown in the banner below the output log instead.
  const lastReportedError = useRef<string | null>(null);
  void lastReportedError; // used as external tracking ref, not rendered

  const appendOutput = (kind: OutputKind, text: string) => {
    setOutput((prev) => [...prev, makeEntry(kind, text)]);
  };

  const handleSubmit = async () => {
    const raw = input.trim();
    if (!raw || isRunning) return;

    appendOutput("input", `> ${raw}`);
    setInput("");
    setHistoryIndex(-1);
    setHistory((prev) => [raw, ...prev.slice(0, 99)]);
    setIsRunning(true);

    try {
      const result = await executeCommand(raw, document, {
      addContentBlock,
      updateContentBlock,
      deleteContentBlock,
      addRelationship,
      deleteRelationship,
    }, isDocumentSaved);

      appendOutput(result.kind, result.text);
    } catch (error) {
      appendOutput("error", error instanceof Error ? error.message : "Command failed.");
    } finally {
      setIsRunning(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      handleSubmit();
      return;
    }

    if (e.key === "ArrowUp") {
      e.preventDefault();
      const nextIndex = Math.min(historyIndex + 1, history.length - 1);
      setHistoryIndex(nextIndex);
      setInput(history[nextIndex] ?? "");
      return;
    }

    if (e.key === "ArrowDown") {
      e.preventDefault();
      const nextIndex = Math.max(historyIndex - 1, -1);
      setHistoryIndex(nextIndex);
      setInput(nextIndex === -1 ? "" : history[nextIndex] ?? "");
      return;
    }
  };

  return (
    <div
      className="repl-view"
      onClick={() => inputRef.current?.focus()}
    >
      {/* Output log */}
      <div className="repl-output" ref={outputRef} aria-live="polite" aria-label="REPL output">
        {output.map((entry) => (
          <div key={entry.id} className={`repl-line repl-line--${entry.kind}`}>
            {entry.text.split("\n").map((line, i) => (
              <div key={i} className="repl-line__text">
                {line}
              </div>
            ))}
          </div>
        ))}
        {isRunning && (
          <div className="repl-line repl-line--output">
            <div className="repl-line__text repl-running">Running…</div>
          </div>
        )}
        {isSaving && (
          <div className="repl-line repl-line--output">
            <div className="repl-line__text repl-saving">Saving…</div>
          </div>
        )}
      </div>

      {/* Store-level save error banner */}
      {error && (
        <div className="repl-line repl-line--error" style={{ padding: "4px 16px", borderTop: "1px solid #21262d" }}>
          <div className="repl-line__text">⚠ Backend error: {error}</div>
        </div>
      )}

      {/* Input row */}
      <div className="repl-input-row">
        <span className="repl-prompt">
          {isDocumentSaved ? ">" : "(no doc) >"}
        </span>
        <input
          ref={inputRef}
          className="repl-input"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          disabled={isRunning}
          autoComplete="off"
          spellCheck={false}
          aria-label="REPL command input"
          placeholder={
            isDocumentSaved
              ? "Type a command…"
              : "Open a document first, then type a command"
          }
        />
        <button
          className="btn btn--sm"
          onClick={handleSubmit}
          disabled={isRunning || !input.trim()}
        >
          Run
        </button>
      </div>
    </div>
  );
}
