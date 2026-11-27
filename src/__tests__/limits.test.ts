// Shared Limits module (T12.9). Requirements NR6.10 to NR6.14.
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  EXTRACTION_LIMITS,
  appliesTo,
  checkCell,
  checkCopy,
  checkHeader,
  checkLabel,
  countSentences,
} from "../../shared/assistant/limits";

const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(" ");
const chars = (n: number) => "a".repeat(n);
const status = (r: { status: string }) => r.status;

describe("checkLabel", () => {
  it("ok at 12 words, warn at 13, warn at 25, reject at 26", () => {
    expect(status(checkLabel(words(12)))).toBe("ok");
    expect(status(checkLabel(words(13)))).toBe("warn");
    expect(status(checkLabel(words(25)))).toBe("warn");
    expect(status(checkLabel(words(26)))).toBe("reject");
  });

  it("rejects over 160 characters even with few words", () => {
    expect(status(checkLabel(chars(160)))).toBe("ok");
    expect(status(checkLabel(chars(161)))).toBe("reject");
  });

  it("passes a realistic long process step", () => {
    expect(checkLabel("Check whether the customer account is verified before issuing a refund").status).not.toBe("reject");
  });

  it("does not count markers", () => {
    const marked = `**${words(12).split(" ").join("** **")}**`;
    expect(status(checkLabel(marked))).toBe("ok");
    expect(status(checkLabel(`**${chars(160)}**`))).toBe("ok");
  });

  it("carries a message or reason", () => {
    const w = checkLabel(words(13));
    const r = checkLabel(words(26));
    expect(w.status === "warn" && w.message.length > 0).toBe(true);
    expect(r.status === "reject" && r.reason.length > 0).toBe(true);
  });
});

describe("checkCell", () => {
  it("ok at 80, warn at 81 and 200, reject at 201", () => {
    expect(status(checkCell(chars(80)))).toBe("ok");
    expect(status(checkCell(chars(81)))).toBe("warn");
    expect(status(checkCell(chars(200)))).toBe("warn");
    expect(status(checkCell(chars(201)))).toBe("reject");
  });

  it("allows 3 sentences and rejects 4", () => {
    expect(status(checkCell("One. Two. Three."))).toBe("ok");
    expect(status(checkCell("One. Two. Three. Four."))).toBe("reject");
  });

  it("does not count markers", () => {
    expect(status(checkCell(`**${chars(80)}**`))).toBe("ok");
  });
});

describe("countSentences", () => {
  it("ignores decimals and common abbreviations", () => {
    expect(countSentences("Costs 3.5 dollars, e.g. fees. Dr. Smith agrees! Really?")).toBe(3);
    expect(countSentences("Version 2.0 is out")).toBe(1);
    expect(countSentences("")).toBe(0);
    expect(countSentences("No terminator")).toBe(1);
  });
});

describe("checkHeader", () => {
  it("ok at 60, reject at 61", () => {
    expect(status(checkHeader(chars(60)))).toBe("ok");
    expect(status(checkHeader(chars(61)))).toBe("reject");
    expect(status(checkHeader(`**${chars(60)}**`))).toBe("ok");
  });
});

describe("checkCopy", () => {
  const paragraph =
    "The refund process begins when a customer submits a request through the support portal, after which an agent reviews the order history, confirms the account is verified, and then approves or declines the refund within two business days.";
  const paraWords = paragraph.split(" ");

  it("rejects the pasted paragraph, a prefix and a 90 percent near-copy", () => {
    expect(status(checkCopy(paragraph, [paragraph]))).toBe("reject");
    expect(status(checkCopy(paraWords.slice(0, 12).join(" "), [paragraph]))).toBe("reject");
    // drop 3 of 37 words (about 8 percent), and add markers and punctuation
    const near = paraWords.filter((_, i) => ![5, 15, 25].includes(i)).join(" ");
    expect(status(checkCopy(`**${near}**`, [paragraph]))).toBe("reject");
  });

  it("accepts a real summary, and a very short start of the source", () => {
    expect(status(checkCopy("Refund request review", [paragraph]))).toBe("ok");
    expect(status(checkCopy("The refund process", [paragraph]))).toBe("ok");
  });

  it("does not protect sources of 25 words or fewer", () => {
    const short = words(25);
    expect(status(checkCopy(short, [short]))).toBe("ok");
    expect(status(checkCopy(words(26), [words(26)]))).toBe("reject");
  });
});

describe("appliesTo", () => {
  it("is false for Text blocks and authored blocks, true for derived view blocks", () => {
    expect(appliesTo({ type: "paragraph" })).toBe(false);
    expect(appliesTo({ type: "concept" })).toBe(false);
    expect(appliesTo({ type: "table", origin: undefined })).toBe(false);
    expect(appliesTo({ type: "concept", origin: { method: "rule" } })).toBe(true);
    expect(appliesTo({ type: "paragraph", origin: { method: "rule" } })).toBe(false);
  });
});

describe("single definition of the limits (NR6.10)", () => {
  const root = path.resolve(__dirname, "../..");
  // Only source folders are walked. Data folders are never opened.
  const roots = ["src", "server/src", "shared"].map((p) => path.join(root, p));
  const skip = new Set(["node_modules", "dist", "__tests__"]);
  const limitsFile = path.join(root, "shared", "assistant", "limits.ts");

  function* walk(dir: string): Generator<string> {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (skip.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) yield* walk(full);
      else if (/\.[cm]?[jt]sx?$/.test(e.name) && !/\.test\./.test(e.name)) yield full;
    }
  }

  // Names unique to the limit objects, declared as object keys or assigned.
  const keyDecl = /\b(targetWords|hardWords|hardChars|targetChars|hardSentences|nearCopyRatio|minSourceWords|mindMapChildren|mindMapNodes|mindMapDepth|tableColumns|tableRows)\s*:\s*\d/;
  const objectDecl = /\b(const|let|var)\s+EXTRACTION_LIMITS\b|\bEXTRACTION_LIMITS\s*=[^=]/;

  it("only shared/assistant/limits.ts declares them", () => {
    const offenders: string[] = [];
    for (const r of roots) {
      for (const file of walk(r)) {
        if (file === limitsFile) continue;
        const text = readFileSync(file, "utf8");
        if (keyDecl.test(text) || objectDecl.test(text)) offenders.push(path.relative(root, file));
      }
    }
    expect(offenders).toEqual([]);
  });

  it("the module itself declares EXTRACTION_LIMITS (the scan can find it)", () => {
    const text = readFileSync(limitsFile, "utf8");
    expect(objectDecl.test(text)).toBe(true);
    expect(keyDecl.test(text)).toBe(true);
    expect(EXTRACTION_LIMITS.label.hardWords).toBe(25);
  });
});
