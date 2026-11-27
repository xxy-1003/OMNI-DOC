/**
 * T9.7: the Text editor stays a plain textarea (NR11.5, design §11).
 * Fails if contentEditable appears anywhere under src/components/text/.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(process.cwd(), "src", "components", "text");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

describe("Text editor is a plain textarea", () => {
  it("has no contentEditable / contenteditable in src/components/text", () => {
    const all = files(ROOT);
    expect(all.length).toBeGreaterThan(0);
    const offenders = all.filter((f) => /contenteditable/i.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });
});
