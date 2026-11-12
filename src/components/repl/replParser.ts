import type { BlockType, Relationship } from "../../core/document";

// ---------------------------------------------------------------------------
// Token / AST types
// ---------------------------------------------------------------------------

export type ReplCommand =
  | { cmd: "help" }
  | { cmd: "list"; target: "blocks" | "relationships" }
  | { cmd: "add"; blockType: BlockType; content: string }
  | { cmd: "update"; blockId: string; content: string }
  | { cmd: "delete"; blockId: string }
  | { cmd: "connect"; sourceId: string; targetId: string; relType: Relationship["type"]; label?: string }
  | { cmd: "disconnect"; relationshipId: string }
  | { cmd: "search"; query: string };

export interface ParseError {
  ok: false;
  message: string;
}

export interface ParseOk {
  ok: true;
  command: ReplCommand;
}

export type ParseResult = ParseOk | ParseError;

// ---------------------------------------------------------------------------
// Tokeniser: splits on whitespace, respects "quoted strings".
//
// Rules:
//  - Quoted strings strip the surrounding quotes and unescape \" and \'.
//  - key="quoted value" is returned as a single token "key=unquoted value".
//  - An unclosed quote causes the tokeniser to include an error sentinel
//    token \x00UNCLOSED so the parser can produce a clear error.
//  - Empty tokens (after stripping) are discarded.
// ---------------------------------------------------------------------------

interface TokeniseResult {
  tokens: string[];
  error?: string;
}

function tokenise(input: string): TokeniseResult {
  const tokens: string[] = [];
  let i = 0;
  const src = input.trim();

  while (i < src.length) {
    // Skip whitespace
    if (/\s/.test(src[i])) {
      i++;
      continue;
    }

    // Quoted string (standalone)
    if (src[i] === '"' || src[i] === "'") {
      const quote = src[i];
      i++;
      let str = "";
      let closed = false;
      while (i < src.length) {
        if (src[i] === "\\" && i + 1 < src.length) {
          str += src[i + 1];
          i += 2;
        } else if (src[i] === quote) {
          closed = true;
          i++; // consume closing quote
          break;
        } else {
          str += src[i];
          i++;
        }
      }
      if (!closed) {
        return { tokens, error: "Unclosed quote in command." };
      }
      tokens.push(str);
      continue;
    }

    // Regular token (no leading quote)
    // Stop early if we encounter a quote immediately after `=`,
    // which signals a key="quoted value" pattern.
    let tok = "";
    while (i < src.length && !/\s/.test(src[i])) {
      const ch = src[i];
      // If we're inside a key= position and hit a quote, stop here
      // so we can consume the quoted value as part of this token.
      if ((ch === '"' || ch === "'") && tok.endsWith("=")) {
        break;
      }
      tok += ch;
      i++;
    }

    // Check for key="quoted value" pattern: tok ends with "=" and next char is a quote
    const eqIdx = tok.indexOf("=");
    if (
      eqIdx > 0 &&
      eqIdx === tok.length - 1 &&
      i < src.length &&
      (src[i] === '"' || src[i] === "'")
    ) {
      // The token is e.g. "label=" — consume the quoted value
      const quote = src[i];
      i++;
      let val = "";
      let closed = false;
      while (i < src.length) {
        if (src[i] === "\\" && i + 1 < src.length) {
          val += src[i + 1];
          i += 2;
        } else if (src[i] === quote) {
          closed = true;
          i++;
          break;
        } else {
          val += src[i];
          i++;
        }
      }
      if (!closed) {
        return { tokens, error: "Unclosed quote in command." };
      }
      tokens.push(tok + val); // e.g. "label=Yes proceed"
      continue;
    }

    if (tok.length > 0) {
      tokens.push(tok);
    }
  }

  return { tokens };
}

// ---------------------------------------------------------------------------
// Key=value pair extractor
// Values are already unquoted by the tokeniser.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Valid block types and relationship types
// ---------------------------------------------------------------------------

const BLOCK_TYPES = new Set<BlockType>([
  "heading",
  "paragraph",
  "list",
  "table",
  "concept",
  "process",
  "decision",
]);

const REL_TYPES = new Set<Relationship["type"]>([
  "parent-child",
  "related",
  "next",
  "branch",
]);

function isBlockType(s: string): s is BlockType {
  return BLOCK_TYPES.has(s as BlockType);
}

function isRelType(s: string): s is Relationship["type"] {
  return REL_TYPES.has(s as Relationship["type"]);
}

// ---------------------------------------------------------------------------
// Parser
// ---------------------------------------------------------------------------

export function parseCommand(input: string): ParseResult {
  const { tokens, error: tokenError } = tokenise(input);

  if (tokenError) {
    return { ok: false, message: tokenError };
  }

  if (tokens.length === 0) {
    return { ok: false, message: "Empty command. Type 'help' for available commands." };
  }

  const cmd = tokens[0].toLowerCase();

  // help
  if (cmd === "help") {
    return { ok: true, command: { cmd: "help" } };
  }

  // list blocks | list relationships
  if (cmd === "list") {
    const target = tokens[1]?.toLowerCase();
    if (target === "blocks" || target === "relationships") {
      return { ok: true, command: { cmd: "list", target } };
    }
    return {
      ok: false,
      message: "Usage: list blocks | list relationships",
    };
  }

  // add <type> <content>
  if (cmd === "add") {
    const rawType = tokens[1]?.toLowerCase();
    if (!rawType) {
      return {
        ok: false,
        message: `Usage: add <type> <content>\nTypes: ${[...BLOCK_TYPES].join(", ")}`,
      };
    }
    if (!isBlockType(rawType)) {
      return {
        ok: false,
        message: `Unknown block type "${rawType}". Valid types: ${[...BLOCK_TYPES].join(", ")}`,
      };
    }
    const content = tokens.slice(2).join(" ");
    if (!content.trim()) {
      return { ok: false, message: `Usage: add ${rawType} "Your content here"` };
    }
    return { ok: true, command: { cmd: "add", blockType: rawType, content } };
  }

  // update <blockId> <content>
  if (cmd === "update") {
    const blockId = tokens[1];
    if (!blockId) {
      return { ok: false, message: "Usage: update <blockId> <new content>" };
    }
    const content = tokens.slice(2).join(" ");
    if (!content.trim()) {
      return { ok: false, message: `Usage: update ${blockId} "New content here"` };
    }
    return { ok: true, command: { cmd: "update", blockId, content } };
  }

  // delete <blockId>
  if (cmd === "delete") {
    const blockId = tokens[1];
    if (!blockId) {
      return { ok: false, message: "Usage: delete <blockId>" };
    }
    return { ok: true, command: { cmd: "delete", blockId } };
  }

  // connect <sourceId> <targetId> [type=related] [label="…"]
  // Note: label must be provided as label="text" or label=text (no bare positional arg).
  if (cmd === "connect") {
    const sourceId = tokens[1];
    const targetId = tokens[2];
    if (!sourceId || !targetId) {
      return {
        ok: false,
        message: 'Usage: connect <sourceId> <targetId> [type=related] [label="text"]',
      };
    }

    const kv = new Map<string, string>();
    for (const option of tokens.slice(3)) {
      const eq = option.indexOf("=");
      const key = option.slice(0, eq).toLowerCase();
      const value = option.slice(eq + 1);
      if (eq <= 0 || !["type", "label"].includes(key) || !value.trim()) {
        return { ok: false, message: `Invalid option "${option}". Use type=<type> or label="text".` };
      }
      if (kv.has(key)) return { ok: false, message: `Duplicate option "${key}".` };
      kv.set(key, value);
    }
    const rawType = kv.get("type") ?? "related";

    if (!isRelType(rawType)) {
      return {
        ok: false,
        message: `Unknown relationship type "${rawType}". Valid types: ${[...REL_TYPES].join(", ")}`,
      };
    }

    const label = kv.get("label");

    return {
      ok: true,
      command: {
        cmd: "connect",
        sourceId,
        targetId,
        relType: rawType,
        label,
      },
    };
  }

  // disconnect <relationshipId>
  if (cmd === "disconnect") {
    const relationshipId = tokens[1];
    if (!relationshipId) {
      return { ok: false, message: "Usage: disconnect <relationshipId>" };
    }
    return { ok: true, command: { cmd: "disconnect", relationshipId } };
  }

  // search <query>
  if (cmd === "search") {
    const query = tokens.slice(1).join(" ");
    if (!query.trim()) {
      return { ok: false, message: 'Usage: search "keyword"' };
    }
    return { ok: true, command: { cmd: "search", query } };
  }

  return {
    ok: false,
    message: `Unknown command "${tokens[0]}". Type 'help' for available commands.`,
  };
}
