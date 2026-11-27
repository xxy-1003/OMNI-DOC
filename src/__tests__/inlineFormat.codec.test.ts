/**
 * T9.1: shared inline-format module (parse, serialize, toPlain, renderers).
 * Pure: no store, no network.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { describe, it, expect } from "vitest";
import fc from "fast-check";

import {
  parseInline,
  renderReact,
  renderSvg,
  serializeInline,
  toPlain,
  type InlineNode,
} from "../core/format/inline";

const t = (value: string): InlineNode => ({ type: "text", value });
const strong = (...children: InlineNode[]): InlineNode => ({ type: "strong", children });
const em = (...children: InlineNode[]): InlineNode => ({ type: "em", children });
const code = (value: string): InlineNode => ({ type: "code", value });

describe("parseInline golden cases", () => {
  it("parses strong, em and code", () => {
    expect(parseInline("a **b** *c* `d`")).toEqual([
      t("a "), strong(t("b")), t(" "), em(t("c")), t(" "), code("d"),
    ]);
  });

  it("parses __x__ and _x_ at word boundaries", () => {
    expect(parseInline("__b__ and _i_")).toEqual([strong(t("b")), t(" and "), em(t("i"))]);
    expect(parseInline("snake_case_name")).toEqual([t("snake_case_name")]);
    expect(parseInline("a_b_")).toEqual([t("a_b_")]);
  });

  it("parses *** as bold italic and nests em inside strong", () => {
    expect(parseInline("***x***")).toEqual([strong(em(t("x")))]);
    expect(parseInline("**a *b* c**")).toEqual([strong(t("a "), em(t("b")), t(" c"))]);
  });

  it("handles backslash escapes", () => {
    expect(parseInline("\\*a\\* \\_b\\_ \\`c\\` \\\\")).toEqual([t("*a* _b_ `c` \\")]);
    expect(parseInline("C:\\path")).toEqual([t("C:\\path")]);
  });

  it("keeps unmatched markers literal", () => {
    expect(parseInline("2 * 3 * 4")).toEqual([t("2 * 3 * 4")]);
    expect(parseInline("**open")).toEqual([t("**open")]);
    expect(parseInline("a ` b")).toEqual([t("a ` b")]);
    expect(parseInline("** x **")).toEqual([t("** x **")]);
  });

  it("does not parse inside code and does not span lines", () => {
    expect(parseInline("`*a*`")).toEqual([code("*a*")]);
    expect(parseInline("*a\nb*")).toEqual([t("*a\nb*")]);
    expect(parseInline("**a**\n_b_")).toEqual([strong(t("a")), t("\n"), em(t("b"))]);
  });
});

describe("toPlain", () => {
  it("strips markers and keeps content", () => {
    expect(toPlain("**a** *b* __c__ _d_ `e` \\*f")).toBe("a b c d e *f");
    expect(toPlain("***x***\n**y**")).toBe("x\ny");
  });

  it("returns marker-free text unchanged", () => {
    fc.assert(
      fc.property(
        fc.string().filter((s) => !/[*_`\\]/.test(s)),
        (s) => toPlain(s) === s
      ),
      { numRuns: 200 }
    );
  });
});

describe("serializeInline", () => {
  it("writes the canonical marker format", () => {
    expect(serializeInline(parseInline("__b__ _i_ `c`"))).toBe("**b** *i* `c`");
    expect(serializeInline(parseInline("***x***"))).toBe("***x***");
  });

  it("serializes unformatted text to itself", () => {
    for (const s of ["", "plain", "2 * 3 * 4", "snake_case", "**open", "line1\nline2"]) {
      expect(serializeInline(parseInline(s))).toBe(s);
    }
    fc.assert(
      fc.property(fc.string(), (s) => {
        const ast = parseInline(s);
        if (ast.length === 1 && ast[0].type === "text" && !s.includes("\\")) {
          return serializeInline(ast) === s;
        }
        return true;
      }),
      { numRuns: 200 }
    );
  });

  // Feature: multi-view-ai-sync-formatting, Property codec-roundtrip
  // **Validates: Requirements NR11.3, NR11.4, NR11.7**
  it("round trips: parse(serialize(parse(x))) equals parse(x)", () => {
    const piece = fc.constantFrom(
      "*", "**", "***", "_", "__", "`", "\\", "\n", " ", "a", "b", "1", "é", "<b>", "x y"
    );
    const source = fc.oneof(
      fc.array(piece, { maxLength: 24 }).map((p) => p.join("")),
      fc.string({ maxLength: 40 }),
      fc.stringMatching(/^[*_` \\a-c\n]{0,30}$/)
    );
    fc.assert(
      fc.property(source, (x) => {
        const ast = parseInline(x);
        expect(parseInline(serializeInline(ast))).toEqual(ast);
      }),
      { numRuns: 500 }
    );
  });

  it("loses no characters when markers are unmatched", () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom("*", "_", "`", " ", "a"), { maxLength: 20 }).map((p) => p.join("")),
        (x) => {
          // Only check strings that parse to plain text: then nothing may be dropped.
          const ast = parseInline(x);
          if (ast.every((n) => n.type === "text")) {
            expect(toPlain(x)).toBe(x);
          }
        }
      ),
      { numRuns: 300 }
    );
  });
});

describe("renderers", () => {
  const html = (nodes: ReturnType<typeof renderReact>) =>
    renderToStaticMarkup(createElement("p", null, ...nodes));
  const svg = (nodes: ReturnType<typeof renderSvg>) =>
    renderToStaticMarkup(createElement("text", null, ...nodes));

  it("renderReact outputs elements and no raw markers", () => {
    const out = html(renderReact(parseInline("**b** *i* `c` ***x***")));
    expect(out).toBe(
      "<p><strong>b</strong> <em>i</em> <code>c</code> <strong><em>x</em></strong></p>"
    );
    expect(out).not.toMatch(/[*`]/);
  });

  it("renderSvg outputs tspans and no raw markers", () => {
    const out = svg(renderSvg(parseInline("**b** *i* `c`")));
    expect(out).toContain("<tspan");
    expect(out).toContain('font-weight="700"');
    expect(out).toContain('font-style="italic"');
    expect(out).not.toMatch(/[*`]/);
  });

  it("never injects HTML: tags stay literal, escaped text", () => {
    const src = "**<script>alert(1)</script>** <img src=x onerror=alert(1)>";
    const react = html(renderReact(parseInline(src)));
    const sv = svg(renderSvg(parseInline(src)));
    for (const out of [react, sv]) {
      expect(out).not.toContain("<script");
      expect(out).not.toContain("<img");
      expect(out).toContain("&lt;script&gt;");
      expect(out).toContain("&lt;img");
    }
  });
});
