// Shared extractor helpers (T5.1). Requirements NR6.10, NR6.14; design §7.
// Property: deriveLabel adds no word, respects the hard limits, is deterministic and idempotent.
// **Validates: Requirements NR6.10, NR6.14**
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  deriveLabel,
  hashText,
  isWordSubsequence,
  normalizedWords,
  splitSentences,
  splitTermDescription,
  stripBlockMarkdown,
  toPlainText,
  wordsMissingFrom,
} from "../../shared/assistant/extractHelpers";
import { EXTRACTION_LIMITS, checkLabel } from "../../shared/assistant/limits";
import { hashValue } from "../core/document/hash";

const L = EXTRACTION_LIMITS.label;
const wc = (s: string) => s.split(/\s+/).filter(Boolean).length;

describe("stripBlockMarkdown / toPlainText", () => {
  it("strips headings, bullets, ordered markers, quotes and task boxes", () => {
    expect(stripBlockMarkdown("# Title")).toBe("Title");
    expect(stripBlockMarkdown("### Deep heading ###")).toBe("Deep heading");
    expect(stripBlockMarkdown("- item")).toBe("item");
    expect(stripBlockMarkdown("* item")).toBe("item");
    expect(stripBlockMarkdown("+ item")).toBe("item");
    expect(stripBlockMarkdown("12. item")).toBe("item");
    expect(stripBlockMarkdown("3) item")).toBe("item");
    expect(stripBlockMarkdown("> - [x] done")).toBe("done");
  });
  it("keeps a leading emphasis marker that is not a bullet", () => {
    expect(stripBlockMarkdown("*em* word")).toBe("*em* word");
    expect(toPlainText("**Bold** start")).toBe("Bold start");
  });
  it("removes inline markers and joins lines", () => {
    expect(toPlainText("- **Phishing**: a `scam`\n- second")).toBe("Phishing: a scam second");
  });
});

describe("splitSentences", () => {
  it("ignores decimals, abbreviations and initials", () => {
    expect(splitSentences("Rate is 3.5 percent, e.g. high. Dr. Smith agrees. J. Smith too!")).toEqual([
      "Rate is 3.5 percent, e.g. high.",
      "Dr. Smith agrees.",
      "J. Smith too!",
    ]);
  });
  it("returns [] for empty input and one sentence without a full stop", () => {
    expect(splitSentences("  ")).toEqual([]);
    expect(splitSentences("no stop")).toEqual(["no stop"]);
  });
});

describe("deriveLabel golden cases", () => {
  it("returns a short source unchanged and not cut", () => {
    expect(deriveLabel("Verify the account")).toEqual({ label: "Verify the account", cut: false });
  });
  it("strips markers", () => {
    expect(deriveLabel("**Phishing** and *social* engineering")).toEqual({
      label: "Phishing and social engineering",
      cut: false,
    });
  });
  it("strips heading and bullet markers", () => {
    expect(deriveLabel("## Getting started").label).toBe("Getting started");
    expect(deriveLabel("- Check the log").label).toBe("Check the log");
    expect(deriveLabel("* Check the log").label).toBe("Check the log");
    expect(deriveLabel("1. Check the log").label).toBe("Check the log");
  });
  it("keeps a realistic long process step whole (within the hard limits)", () => {
    const step = "Check whether the customer account is verified before issuing a refund";
    const r = deriveLabel(step);
    expect(r).toEqual({ label: step, cut: false });
  });
  it("cuts a long sentence at the first sentence when it fits", () => {
    const r = deriveLabel(
      "Rotate the keys every quarter. After that, notify every team lead by email and record the date in the shared audit register for later review.",
    );
    expect(r).toEqual({ label: "Rotate the keys every quarter", cut: true });
  });
  it("does not end a sentence at an abbreviation or a decimal", () => {
    const r = deriveLabel(
      "Use tools e.g. nmap for version 2.5 scans of every host. Then continue with the long remaining part of the procedure now",
      { maxWords: 12 },
    );
    expect(r.cut).toBe(true);
    expect(r.label).toBe("Use tools e.g. nmap for version 2.5 scans of every host");
  });
  it("cuts a long unpunctuated sentence at a clause boundary", () => {
    const r = deriveLabel(
      "Review the incident report, which was written by the on call engineer last night during the outage window",
      { maxWords: 8 },
    );
    expect(r).toEqual({ label: "Review the incident report", cut: true });
  });
  it("cuts at the word budget and never ends on a dangling word", () => {
    const r = deriveLabel("Encrypt every backup before it is copied to the remote storage location of the vendor", {
      maxWords: 6,
    });
    expect(r.cut).toBe(true);
    expect(r.label).toBe("Encrypt every backup before it");
  });
  it("respects a smaller word budget for mind map leaves", () => {
    const r = deriveLabel("Zero trust network access for remote staff and contractors", { maxWords: 3 });
    expect(r).toEqual({ label: "Zero trust network", cut: true });
  });
  it("applies a character budget (flowchart items)", () => {
    const r = deriveLabel("Collect every signed consent form from the registration desk personally", { maxChars: 40 });
    expect(r.cut).toBe(true);
    expect(r.label.length).toBeLessThanOrEqual(40);
    expect(isWordSubsequence(r.label, "Collect every signed consent form from the registration desk personally")).toBe(true);
  });
  it("never exceeds the hard limits even when options ask for more", () => {
    const long = Array.from({ length: 60 }, (_, i) => `word${i}`).join(" ");
    const r = deriveLabel(long, { maxWords: 999, maxChars: 99999 });
    expect(wc(r.label)).toBeLessThanOrEqual(L.hardWords);
    expect(r.label.length).toBeLessThanOrEqual(L.hardChars);
    expect(checkLabel(r.label).status).not.toBe("reject");
  });
  it("returns an empty label for empty or marker-only input", () => {
    expect(deriveLabel("")).toEqual({ label: "", cut: false });
    expect(deriveLabel("- ").label).toBe("");
  });
});

describe("splitTermDescription", () => {
  it("splits on ': '", () => {
    expect(splitTermDescription("Phishing: fake emails that steal logins")).toEqual({
      term: "Phishing",
      description: "fake emails that steal logins",
      delimiter: ": ",
    });
  });
  it("splits on spaced hyphen, en dash and em dash", () => {
    expect(splitTermDescription("Firewall - blocks traffic")?.delimiter).toBe(" - ");
    expect(splitTermDescription("Firewall – blocks traffic")?.delimiter).toBe(" – ");
    expect(splitTermDescription("Firewall — blocks traffic")?.delimiter).toBe(" — ");
  });
  it("splits bold terms and list markers", () => {
    expect(splitTermDescription("- **Malware**: harmful software")).toEqual({
      term: "Malware",
      description: "harmful software",
      delimiter: ": ",
    });
    expect(splitTermDescription("**Malware:** harmful software")?.term).toBe("Malware");
  });
  it("uses the earliest delimiter", () => {
    expect(splitTermDescription("Tool - does a: thing")).toEqual({
      term: "Tool",
      description: "does a: thing",
      delimiter: " - ",
    });
  });
  it("returns null without a delimiter, for times, URLs and compound words", () => {
    expect(splitTermDescription("Just a plain item")).toBeNull();
    expect(splitTermDescription("Meet at 10:30 sharp")).toBeNull();
    expect(splitTermDescription("See https://example.com/x")).toBeNull();
    expect(splitTermDescription("A well-known risk")).toBeNull();
  });
  it("returns null for an empty term, an empty description or an over-long term", () => {
    expect(splitTermDescription(": only description")).toBeNull();
    expect(splitTermDescription("Term:")).toBeNull();
    expect(splitTermDescription("Term: ")).toBeNull();
    expect(splitTermDescription(`${"long ".repeat(20)}term: description`)).toBeNull();
  });
});

describe("word helpers and hashing", () => {
  it("normalizes words", () => {
    expect(normalizedWords("**Hello**, World! - 3.5")).toEqual(["hello", "world", "35"]);
  });
  it("detects sub-sequences and missing words", () => {
    expect(isWordSubsequence("alpha gamma", "Alpha beta gamma")).toBe(true);
    expect(isWordSubsequence("gamma alpha", "Alpha beta gamma")).toBe(false);
    expect(wordsMissingFrom("alpha delta delta", ["Alpha beta"])).toEqual(["delta"]);
  });
  it("hashText is deterministic, differs on change, and matches hashValue of a string", () => {
    expect(hashText("abc")).toBe(hashText("abc"));
    expect(hashText("abc")).not.toBe(hashText("abd"));
    expect(hashText("abc")).toBe(hashValue("abc"));
  });
});

describe("deriveLabel property", () => {
  const word = fc.stringMatching(/^[A-Za-z]{1,14}$/);
  const piece = fc.tuple(word, fc.constantFrom("", "", "", ",", ";", ".", ":")).map(([w, p]) => w + p);
  const source = fc
    .tuple(
      fc.constantFrom("", "", "- ", "* ", "1. ", "## "),
      fc.array(piece, { minLength: 0, maxLength: 70 }),
      fc.constantFrom("", "**", "*"),
    )
    .map(([prefix, ps, m]) => {
      const text = ps.join(" ");
      return prefix + (m !== "" && text !== "" ? `${m}${text.split(" ")[0]}${m} ${text.split(" ").slice(1).join(" ")}` : text);
    });
  const budget = fc.record({ maxWords: fc.integer({ min: 1, max: 40 }), maxChars: fc.integer({ min: 20, max: 300 }) });

  it("adds no word, stays within hard limits, is deterministic and idempotent", () => {
    fc.assert(
      fc.property(source, budget, (src, opts) => {
        const a = deriveLabel(src, opts);
        const b = deriveLabel(src, opts);
        expect(b).toEqual(a);
        expect(isWordSubsequence(a.label, src)).toBe(true);
        expect(wc(a.label)).toBeLessThanOrEqual(Math.min(opts.maxWords, L.hardWords));
        expect(a.label.length).toBeLessThanOrEqual(Math.min(opts.maxChars, L.hardChars));
        expect(checkLabel(a.label).status).not.toBe("reject");
        const again = deriveLabel(a.label, opts);
        expect(again.label).toBe(a.label);
        expect(again.cut).toBe(false);
        if (!a.cut) expect(normalizedWords(a.label)).toEqual(normalizedWords(src));
      }),
      { numRuns: 200 },
    );
  });
});
