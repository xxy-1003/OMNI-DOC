/**
 * P18 (design §17): inline formatting codec and renderers.
 * Validates: Requirements NR11.1, NR11.3, NR11.4, NR11.7
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fc from "fast-check";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseInline, renderReact, renderSvg, serializeInline, toPlain } from "../core/format/inline";

const MARKER_CHARS = ["*", "_", "`", "\\"];
const pieces = fc.constantFrom("a", "b", " ", "x y", "**", "*", "_", "__", "`", "\\", "\n", "<", ">", "&", "é", "1");
const marked = fc.array(pieces, { maxLength: 14 }).map((a) => a.join(""));
const noMarkers = fc.string({ maxLength: 40 }).filter((s) => !MARKER_CHARS.some((c) => s.includes(c)));
const htmlish = fc
  .array(fc.constantFrom("<script>", "</script>", "<img src=x onerror=1>", "&amp;", "**", "*", "`", "a", " ", "_"), { maxLength: 10 })
  .map((a) => a.join(""));

const wrap = (nodes: unknown) => createElement("div", null, nodes as never);
const wrapSvg = (nodes: unknown) => createElement("svg", null, createElement("text", null, nodes as never));

describe("P18 inline formatting", () => {
  it("parse(serialize(parse(x))) equals parse(x)", () => {
    fc.assert(
      fc.property(marked, (x) => {
        const ast = parseInline(x);
        expect(parseInline(serializeInline(ast))).toEqual(ast);
      }),
      { numRuns: 300 }
    );
  });

  it("toPlain(x) equals x when x has no markers", () => {
    fc.assert(fc.property(noMarkers, (x) => {
        expect(toPlain(x)).toBe(x);
      }), { numRuns: 200 });
  });

  it("rendering never produces injected HTML", () => {
    fc.assert(
      fc.property(htmlish, (x) => {
        const ast = parseInline(x);
        for (const html of [
          renderToStaticMarkup(wrap(renderReact(ast))),
          renderToStaticMarkup(wrapSvg(renderSvg(ast))),
        ]) {
          expect(html).not.toContain("<script");
          expect(html).not.toContain("<img");
          expect(html).not.toContain("onerror=1>");
        }
      }),
      { numRuns: 200 }
    );
  });

  it("keeps a script tag as escaped text", () => {
    const html = renderToStaticMarkup(wrap(renderReact(parseInline("**<script>alert(1)</script>**"))));
    expect(html).toBe("<div><strong>&lt;script&gt;alert(1)&lt;/script&gt;</strong></div>");
    const svg = renderToStaticMarkup(wrapSvg(renderSvg(parseInline("*<script>*"))));
    expect(svg).toContain("&lt;script&gt;");
    expect(svg).toContain("<tspan");
  });

  it("uses dangerouslySetInnerHTML nowhere in src", () => {
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((n) => {
        const p = join(dir, n);
        return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
      });
    const offenders = walk(join(process.cwd(), "src")).filter(
      (f) => !/[\\/]__tests__[\\/]/.test(f) && readFileSync(f, "utf8").includes("dangerouslySetInnerHTML")
    );
    expect(offenders).toEqual([]);
  });
});
