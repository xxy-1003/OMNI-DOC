/**
 * Pure inline-format codec (no React, no store, no network).
 *
 * Stored strings carry Markdown-style markers:
 *   **bold**  __bold__   *italic*  _italic_   `code`   \* \_ \` \\ (escapes)
 * `parseInline` turns a string into a small AST, `serializeInline` writes the
 * AST back with the same markers, and `toPlain` strips the markers.
 *
 * Rules:
 * - Markers never span a line break; each line is parsed on its own.
 * - `_` and `__` open only at a word boundary (not after a letter or digit)
 *   and close only when not followed by a letter or digit.
 * - An opener must be followed by a non-space character, a closer must follow
 *   a non-space character, and the content must not be empty.
 * - Italic can sit inside bold (`***x***`, `**a *b* c**`). Bold inside italic
 *   and same-kind nesting are not recognised; those markers stay literal.
 * - A marker with no partner stays literal text, so no character is lost.
 * - Code spans are verbatim (no escapes, no nesting).
 *
 * Design §11. Requirements NR11.3, NR11.4.
 */

export type InlineNode =
  | { type: "text"; value: string }
  | { type: "code"; value: string }
  | { type: "strong"; children: InlineNode[] }
  | { type: "em"; children: InlineNode[] };

interface Ctx {
  kind: "strong" | "em";
  tok: string;
}

interface Attempt {
  end: number;
  node: InlineNode;
}

const ESCAPABLE = "\\*_`";
const WHITESPACE = /\s/u;
const ALNUM = /[\p{L}\p{N}]/u;

function charBefore(s: string, i: number): string | null {
  if (i <= 0) return null;
  const lo = s.charCodeAt(i - 1);
  if (lo >= 0xdc00 && lo <= 0xdfff && i >= 2) {
    const hi = s.charCodeAt(i - 2);
    if (hi >= 0xd800 && hi <= 0xdbff) return s.slice(i - 2, i);
  }
  return s[i - 1] ?? null;
}

function charAt(s: string, i: number): string | null {
  if (i >= s.length) return null;
  const cp = s.codePointAt(i);
  return cp === undefined ? null : String.fromCodePoint(cp);
}

function canOpen(s: string, i: number, tok: string): boolean {
  const next = charAt(s, i + tok.length);
  if (next === null || WHITESPACE.test(next)) return false;
  // A single marker followed by the same character is a leftover of a failed pair.
  if (tok.length === 1 && next === tok) return false;
  if (tok[0] === "_") {
    const prev = charBefore(s, i);
    if (prev !== null && ALNUM.test(prev)) return false;
  }
  return true;
}

function canClose(s: string, i: number, tok: string): boolean {
  const prev = charBefore(s, i);
  if (prev === null || WHITESPACE.test(prev)) return false;
  if (tok[0] === "_") {
    const next = charAt(s, i + tok.length);
    if (next !== null && ALNUM.test(next)) return false;
  }
  return true;
}

function parseLine(s: string): InlineNode[] {
  const memo = new Map<string, Attempt | null>();

  function tryParse(i: number, tok: string): Attempt | null {
    const key = `${i}:${tok}`;
    if (memo.has(key)) return memo.get(key) ?? null;
    const kind = tok.length === 2 ? "strong" : "em";
    const r = parseSeq(i + tok.length, { kind, tok });
    const result: Attempt | null =
      r.closed && r.nodes.length > 0
        ? { end: r.end, node: { type: kind, children: r.nodes } }
        : null;
    memo.set(key, result);
    return result;
  }

  function parseSeq(
    start: number,
    ctx: Ctx | null
  ): { nodes: InlineNode[]; end: number; closed: boolean } {
    const nodes: InlineNode[] = [];
    let buf = "";
    let i = start;
    const flush = () => {
      if (buf) {
        nodes.push({ type: "text", value: buf });
        buf = "";
      }
    };

    while (i < s.length) {
      const c = s[i];

      if (c === "\\" && i + 1 < s.length && ESCAPABLE.includes(s[i + 1])) {
        buf += s[i + 1];
        i += 2;
        continue;
      }

      if (c === "`") {
        const j = s.indexOf("`", i + 1);
        if (j > i + 1) {
          flush();
          nodes.push({ type: "code", value: s.slice(i + 1, j) });
          i = j + 1;
        } else {
          buf += c;
          i += 1;
        }
        continue;
      }

      if (c === "*" || c === "_") {
        const tokens = s.startsWith(c + c, i) ? [c + c, c] : [c];
        let handled = false;
        for (const tok of tokens) {
          const kind = tok.length === 2 ? "strong" : "em";
          if (
            ctx !== null &&
            ctx.tok === tok &&
            (nodes.length > 0 || buf.length > 0) &&
            canClose(s, i, tok)
          ) {
            flush();
            return { nodes, end: i + tok.length, closed: true };
          }
          if (
            (ctx === null || (ctx.kind === "strong" && kind === "em")) &&
            canOpen(s, i, tok)
          ) {
            const attempt = tryParse(i, tok);
            if (attempt) {
              flush();
              nodes.push(attempt.node);
              i = attempt.end;
              handled = true;
              break;
            }
          }
        }
        if (!handled) {
          buf += c;
          i += 1;
        }
        continue;
      }

      buf += c;
      i += 1;
    }

    flush();
    return { nodes, end: i, closed: false };
  }

  return parseSeq(0, null).nodes;
}

function mergeText(nodes: InlineNode[]): InlineNode[] {
  const out: InlineNode[] = [];
  for (const n of nodes) {
    const last = out[out.length - 1];
    if (n.type === "text") {
      if (n.value === "") continue;
      if (last && last.type === "text") {
        out[out.length - 1] = { type: "text", value: last.value + n.value };
        continue;
      }
    }
    out.push(n);
  }
  return out;
}

/** Parse a stored string into inline nodes. Never throws. */
export function parseInline(text: string): InlineNode[] {
  const lines = text.split("\n");
  const all: InlineNode[] = [];
  lines.forEach((line, idx) => {
    if (idx > 0) all.push({ type: "text", value: "\n" });
    all.push(...parseLine(line));
  });
  return mergeText(all);
}

function plainOf(nodes: InlineNode[]): string {
  let out = "";
  for (const n of nodes) {
    if (n.type === "text" || n.type === "code") out += n.value;
    else out += plainOf(n.children);
  }
  return out;
}

/** The text without markers (what a reader sees). */
export function toPlain(text: string): string {
  return plainOf(parseInline(text));
}

/** Plain text of an already parsed AST. */
export function astToPlain(ast: InlineNode[]): string {
  return plainOf(ast);
}

function escapeText(v: string): string {
  return v.replace(/[\\*_`]/g, "\\$&");
}

function serializeFull(nodes: InlineNode[]): string {
  return nodes
    .map((n) => {
      switch (n.type) {
        case "text":
          return escapeText(n.value);
        case "code":
          return "`" + n.value + "`";
        case "strong":
          return "**" + serializeFull(n.children) + "**";
        case "em":
          return "*" + serializeFull(n.children) + "*";
      }
    })
    .join("");
}

function sameAst(a: InlineNode[], b: InlineNode[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

const MINIMIZE_LIMIT = 2000;

/**
 * Write the AST with the same marker format. Literal marker characters are
 * escaped only where needed, so unformatted text serializes to itself.
 */
export function serializeInline(ast: InlineNode[]): string {
  if (ast.length === 0) return "";

  if (ast.length === 1 && ast[0].type === "text") {
    const raw = ast[0].value;
    if (sameAst(parseInline(raw), ast)) return raw;
  }

  const full = serializeFull(ast);
  if (!full.includes("\\") || full.length > MINIMIZE_LIMIT) return full;

  const introducers: number[] = [];
  for (let k = 0; k < full.length; k++) {
    if (full[k] === "\\" && k + 1 < full.length && ESCAPABLE.includes(full[k + 1])) {
      introducers.push(k);
      k += 1;
    }
  }
  let cur = full;
  for (let idx = introducers.length - 1; idx >= 0; idx--) {
    const p = introducers[idx];
    const candidate = cur.slice(0, p) + cur.slice(p + 1);
    if (sameAst(parseInline(candidate), ast)) cur = candidate;
  }
  return cur;
}
