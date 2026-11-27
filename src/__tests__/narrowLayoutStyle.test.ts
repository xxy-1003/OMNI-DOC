/**
 * Cycle D CSS polish: narrow-screen app header (O1) and static bottom padding for scrollable views (O3).
 * **Validates: Requirements NR12.2, NR13.1**
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync("src/omni.css", "utf8").replace(/\r\n/g, "\n");
const rule = (selector: string) =>
  new RegExp(`(?:^|\\n)${selector.replace(/[.]/g, "\\.")}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";
const mediaBlock = /@media \(max-width: 768px\) \{([\s\S]*?)\n\}\n/.exec(css)?.[1] ?? "";

describe("narrow app header (O1)", () => {
  it("grows with its content: min-height, no fixed height", () => {
    const r = rule(".app-header");
    expect(r).toMatch(/min-height:\s*48px/);
    expect(r).not.toMatch(/(^|[\s;])height:/);
    expect(r).toMatch(/flex-wrap:\s*wrap/);
  });

  it("lets the title shrink with an ellipsis", () => {
    expect(rule(".app-header__title")).toMatch(/min-width:\s*0/);
    const b = rule(".title-button");
    expect(b).toMatch(/text-overflow:\s*ellipsis/);
    expect(b).toMatch(/max-width:\s*min\(300px,\s*100%\)/);
  });

  it("puts the mode tabs on their own row up to 768px", () => {
    expect(mediaBlock).toMatch(/\.app-header \.mode-tabs\s*\{[^}]*flex:\s*1 0 100%/);
    expect(rule(".mode-tabs")).toMatch(/flex-wrap:\s*wrap/);
  });
});

const ruleRaw = (selector: string) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";
};

describe("main area does not scroll because of the control above the view", () => {
  it("is a flex column, so the 'Update all unedited' pill takes its own height", () => {
    const r = rule(".app-main");
    expect(r).toMatch(/display:\s*flex/);
    expect(r).toMatch(/flex-direction:\s*column/);
    expect(r).toMatch(/min-height:\s*0/);
    expect(ruleRaw(".app-main > *")).toMatch(/flex:\s*0 0 auto/);
  });

  it("gives the view (the last child) the remaining height and lets it shrink", () => {
    const r = ruleRaw(".app-main > :last-child");
    expect(r).toMatch(/flex:\s*1 1 0/);
    expect(r).toMatch(/min-height:\s*0/);
  });
});

describe("static bottom padding for the launcher (O3)", () => {
  it("pads the Text and Grid scroll areas by 72px inside the 768px media query", () => {
    expect(mediaBlock).toMatch(/\.app-main \.text-scroll,\s*\.app-main \.grid-scroll\s*\{[^}]*padding-bottom:\s*72px/);
  });

  it("does not depend on the chat state", () => {
    expect(css).not.toMatch(/chat-dock--expanded[^{]*\{[^}]*padding/);
    expect(mediaBlock).not.toMatch(/chat|expanded|:has\(/);
  });
});
