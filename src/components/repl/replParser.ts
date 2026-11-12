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
// Tokeniser: splits on whitespace, respects "quoted strings"
// ---------------------------------------------------------------------------

function tokenise(input: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  const src = input.trim();

  while (i < src.length) {
    // Skip whitespace
    if (/\s/.test(src[i])) {
      i++;
      continue;
    }

    // Quoted string
    if (src[i] === '"' || src[i] === "'") {
      const quote = src[i];
      i++;
      let str = "";
      while (i < src.length && src[i] !== quote) {
        if (src[i] === "\\" && i + 1 < src.length) {
          str += src[i + 1];
          i += 2;
        } else {
          str += src[i];
          i++;
        }
      }
      i++; // closing quote
      tokens.push(str);
      continue;
    }

    // Regular token
    let tok = "";
    while (i < src.length && !/\s/.test(src[i])) {
      tok += src[i];
      i++;
    }
    tokens.push(tok);
  }

  return tokens;
}

// ---------------------------------------------------------------------------
// Key=value pair extractor
// ---------------------------------------------------------------------------

function extractKV(tokens: string[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const tok of tokens) {
    const eq = tok.indexOf("=");
    if (eq > 0) {
      map.set(tok.slice(0, eq).toLowerCase(), tok.slice(eq + 1));
    }
  }
  return map;
}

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
  const tokens = tokenise(input);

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
  if (cmd === "connect") {
    const sourceId = tokens[1];
    const targetId = tokens[2];
    if (!sourceId || !targetId) {
      return {
        ok: false,
        message: "Usage: connect <sourceId> <targetId> [type=related] [label=\"text\"]",
      };
    }

    const kv = extractKV(tokens.slice(3));
    const rawType = kv.get("type") ?? "related";

    if (!isRelType(rawType)) {
      return {
        ok: false,
        message: `Unknown relationship type "${rawType}". Valid types: ${[...REL_TYPES].join(", ")}`,
      };
    }

    // label may come from kv or as a bare quoted token at position 3
    const kvLabel = kv.get("label");
    // Bare token at position 3 that isn't a kv pair
    const bareLabel =
      tokens[3] && !tokens[3].includes("=") ? tokens[3] : undefined;
    const label = kvLabel ?? bareLabel;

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
