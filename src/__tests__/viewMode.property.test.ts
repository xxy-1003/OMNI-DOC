/**
 * Property 18: Unknown view values fall back to Text.
 * **Validates: Requirements 8.10, 9.17**
 * Also covers Requirements 8.1, 8.2, 8.11, 8.13 (REPL removal, view switcher contents).
 */
import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { APP_MODES, parseAppMode } from "../components/shell/viewMode";

const ROOT = resolve(__dirname, "..", "..");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

describe("Property 18: unknown view values fall back to Text", () => {
  it("returns text for any value that is not one of the four modes", () => {
    fc.assert(
      fc.property(
        fc.anything().filter((v) => !(typeof v === "string" && (APP_MODES as readonly string[]).includes(v))),
        (v) => parseAppMode(v) === "text",
      ),
      { numRuns: 200 },
    );
  });

  it("returns text for repl and near-miss strings", () => {
    for (const v of ["repl", "REPL", "Text ", "MindMap", "", undefined, null, 3]) {
      expect(parseAppMode(v)).toBe("text");
    }
  });

  it("returns each valid mode unchanged", () => {
    fc.assert(fc.property(fc.constantFrom(...APP_MODES), (m) => parseAppMode(m) === m));
  });
});

describe("view switcher contents", () => {
  it("APP_MODES is exactly text, grid, mindmap, flowchart", () => {
    expect([...APP_MODES].sort()).toEqual(["flowchart", "grid", "mindmap", "text"]);
  });

  it("MODE_LABELS keys and labels are exactly Text, Grid, Mind Map, Flowchart", () => {
    const src = readFileSync(join(ROOT, "src/components/shell/AppShell.tsx"), "utf8");
    const block = /const MODE_LABELS[^{]*\{([\s\S]*?)\};/.exec(src);
    expect(block).not.toBeNull();
    const entries = [...block![1].matchAll(/(\w+):\s*"([^"]+)"/g)].map((m) => [m[1], m[2]]);
    expect(Object.fromEntries(entries)).toEqual({
      text: "Text",
      grid: "Grid",
      mindmap: "Mind Map",
      flowchart: "Flowchart",
    });
    expect(entries.map((e) => e[0]).sort()).toEqual([...APP_MODES].sort());
  });
});

describe("REPL removal", () => {
  it("has no whole-word repl|ReplView|replParser|replUtils match in src, docs, or README.md", () => {
    const re = /\b(repl|ReplView|replParser|replUtils)\b/i;
    const files = [
      ...walk(join(ROOT, "src")),
      ...(existsSync(join(ROOT, "docs")) ? walk(join(ROOT, "docs")) : []),
      join(ROOT, "README.md"),
    ].filter((f) => /\.(ts|tsx|js|jsx|css|md|html|json)$/.test(f));
    const hits: string[] = [];
    for (const f of files) {
      if (f === __filename) continue; // this test names the words it searches for
      readFileSync(f, "utf8")
        .split(/\r?\n/)
        .forEach((line, i) => {
          if (re.test(line)) hits.push(`${f}:${i + 1}: ${line.trim()}`);
        });
    }
    expect(hits).toEqual([]);
  });
});
