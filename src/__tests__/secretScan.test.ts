import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

// Requirements 6.2, 6.3, 6.5
const root = path.resolve(__dirname, "..", "..");
const srcDir = path.join(root, "src");

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else yield full;
  }
}

describe("secret leak scan", () => {
  it("does not reference GEMINI_API_KEY in client source (tests excluded)", () => {
    const offenders: string[] = [];
    for (const file of walk(srcDir)) {
      // Tests may mention the variable name in comments.
      if (file.includes(`${path.sep}__tests__${path.sep}`)) continue;
      if (/\.test\.[cm]?[jt]sx?$/.test(file)) continue;
      if (readFileSync(file, "utf8").includes("GEMINI_API_KEY")) {
        offenders.push(path.relative(root, file));
      }
    }
    expect(offenders).toEqual([]);
  });

  it(".gitignore lists server/.env", () => {
    const lines = readFileSync(path.join(root, ".gitignore"), "utf8")
      .split(/\r?\n/)
      .map((l) => l.trim());
    expect(lines).toContain("server/.env");
  });
});
