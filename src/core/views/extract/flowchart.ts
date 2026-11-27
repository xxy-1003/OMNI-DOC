/**
 * Flowchart extractor (design §7, §16.13; NR6.3, NR6.6, NR3.7). Pure: no I/O, no clock, no random.
 *
 * Scores each section (a heading and the blocks up to the next heading):
 *   ordered list +3, process-cue heading +2, sequence words in at least half the list items +2,
 *   three or more sequence cues in a paragraph +2, and (amendment) a process-cue heading with a
 *   list of three or more short instruction-style items without "Term: description" +1.
 * A score of 3 or more is a process. Steps come from list items only. A section that qualifies
 * through paragraph cues alone is reported as a warning and yields no blocks.
 *
 * Output adds only `process` and `decision` blocks (origin method "rule", refs to the source list
 * item) and `next` and `branch` relationships between those blocks. A decision is made only for an
 * item that states both outcomes ("If X, do Y; otherwise Z"); its two branches are labelled with
 * the stated outcome text. Nothing links a derived block to its source except `origin.refs`.
 */
import type { ChangeSet, Operation } from "@shared/assistant/changeSet";
import {
  deriveLabel,
  splitTermDescription,
  splitWords,
  toPlainText,
} from "@shared/assistant/extractHelpers";
import { EXTRACTION_LIMITS, checkCopy } from "@shared/assistant/limits";
import type { ContentBlock, OmniDocument } from "../../document/types";
import { contentHash, sourceItems } from "../linkStatus";
import type { ExtractionResult } from "./types";

const PROCESS_CUE_HEADING = /\b(steps?|how to|what to do|procedures?|workflow|stages|checklist)\b/i;
const SEQUENCE_WORD =
  /\b(first|second|third|then|next|after|afterwards|finally|lastly|before|once|later|subsequently)\b/gi;
const MIN_PROCESS_SCORE = 3;
const MAX_SHORT_ITEM_WORDS = 25;
// Openers of statements and descriptions rather than instructions.
const NON_INSTRUCTION_START = new Set([
  "the", "a", "an", "this", "that", "these", "those", "it", "its", "there", "they", "we", "you",
  "your", "our", "their", "his", "her", "my", "students", "people", "users", "many", "most", "some",
  "all", "each", "every", "no", "not", "and", "or", "but", "because", "when", "while", "although",
]);
const DECISION_PATTERN =
  /^if\s+(.+?),\s*(?:then\s+)?(.+?)\s*(?:[;,]|\.\s)\s*(?:otherwise|or else|else|if not)\b[,:]?\s+(.+?)\.?$/i;

type Source = { block: ContentBlock; text: string; occurrence: number; plain: string };
type Section = { heading: string; lists: ContentBlock[]; paragraphs: ContentBlock[] };

function headingText(block: ContentBlock): string {
  return typeof block.content === "string" ? toPlainText(block.content) : "";
}

function sectionsOf(doc: OmniDocument): Section[] {
  const sections: Section[] = [];
  let current: Section | null = null;
  for (const block of doc.blocks) {
    if (block.type === "heading") {
      current = { heading: headingText(block), lists: [], paragraphs: [] };
      sections.push(current);
    } else if (current && block.type === "list") current.lists.push(block);
    else if (current && block.type === "paragraph") current.paragraphs.push(block);
  }
  return sections;
}

function listItems(block: ContentBlock): string[] {
  return sourceItems(block).filter((s) => toPlainText(s) !== "");
}

function isInstructionItem(item: string): boolean {
  const plain = toPlainText(item);
  const words = splitWords(plain);
  if (words.length === 0 || words.length > MAX_SHORT_ITEM_WORDS) return false;
  if (splitTermDescription(item) !== null) return false;
  const first = words[0].toLowerCase().replace(/[^\p{L}]+/gu, "");
  if (first === "" || NON_INSTRUCTION_START.has(first)) return false;
  return !(first.length > 4 && first.endsWith("ing"));
}

function countCues(text: string): number {
  return (toPlainText(text).match(SEQUENCE_WORD) ?? []).length;
}

/** Score of one section by the rules in the file header. */
function scoreSection(section: Section): number {
  const items = section.lists.flatMap(listItems);
  const cueHeading = PROCESS_CUE_HEADING.test(section.heading);
  let score = 0;
  if (section.lists.some((l) => l.ordered === true && listItems(l).length > 0)) score += 3;
  if (cueHeading) score += 2;
  if (items.length > 0 && items.filter((i) => countCues(i) > 0).length * 2 >= items.length) score += 2;
  if (section.paragraphs.some((p) => typeof p.content === "string" && countCues(p.content) >= 3)) score += 2;
  if (cueHeading && items.length >= 3 && items.every(isInstructionItem)) score += 1;
  return score;
}

function sourcesOf(section: Section): Source[] {
  const out: Source[] = [];
  const lists = section.lists.some((l) => l.ordered === true) ? section.lists.filter((l) => l.ordered === true) : section.lists;
  for (const block of lists) {
    const seen = new Map<string, number>();
    for (const text of sourceItems(block)) {
      const n = seen.get(text) ?? 0;
      seen.set(text, n + 1);
      const plain = toPlainText(text);
      if (plain !== "") out.push({ block, text, occurrence: n, plain });
    }
  }
  return out;
}

export type Decision = { condition: string; yes: string; no: string };

/** The label of a process or decision block derived from `text`; `sourceItem` is the list item it cites. */
export function flowchartLabel(text: string, sourceItem: string): string {
  let derived = deriveLabel(text);
  // A long label cut from a long item must not read as a copy of it (NR6.13).
  if (checkCopy(derived.label, [sourceItem]).status === "reject") {
    derived = deriveLabel(text, { maxWords: EXTRACTION_LIMITS.copy.minPrefixWords - 1 });
  }
  return derived.label;
}

export function parseDecision(plain: string): Decision | null {
  const m = DECISION_PATTERN.exec(plain.trim());
  if (!m) return null;
  const [, condition, yes, no] = m;
  const ok = (s: string) => /[\p{L}\p{N}]/u.test(s);
  if (!ok(condition) || !ok(yes) || !ok(no)) return null;
  return { condition: `If ${condition.trim()}`, yes: yes.trim(), no: no.trim() };
}

function refOf(s: Source) {
  const base = { kind: "item" as const, blockId: s.block.id, text: s.text, aligned: s.text };
  return s.occurrence > 0 ? { ...base, occurrence: s.occurrence } : base;
}

function matchesSource(block: ContentBlock, s: Source): boolean {
  const ref = block.origin?.refs[0];
  return (
    (block.type === "process" || block.type === "decision") &&
    ref?.kind === "item" &&
    ref.blockId === s.block.id &&
    ref.aligned === s.text &&
    (ref.occurrence ?? 0) === s.occurrence
  );
}

export function extractFlowchart(doc: OmniDocument): ExtractionResult {
  const warnings: string[] = [];
  const ops: Operation[] = [];
  const usedBlockIds = new Set(doc.blocks.map((b) => b.id));
  const usedRelIds = new Set(doc.relationships.map((r) => r.id));
  const sourceBlockIds = new Set<string>();
  const cap = EXTRACTION_LIMITS.size.mindMapNodes;
  let added = 0;
  let relsAdded = 0;
  let dropped = 0;
  let capped = false;
  let qualified = 0;
  const addedIds = new Set<string>();

  const uniqueId = (prefix: string, used: Set<string>): string => {
    let n = 1;
    while (used.has(`${prefix}-${n}`)) n++;
    const id = `${prefix}-${n}`;
    used.add(id);
    return id;
  };
  const existingEdge = (from: string, to: string, type: string) =>
    doc.relationships.some((r) => r.sourceBlockId === from && r.targetBlockId === to && r.type === type);
  const addRel = (from: string, to: string, type: "next" | "branch", label?: string) => {
    if (from === to || existingEdge(from, to, type)) return;
    if (ops.some((o) => o.op === "addRelationship" && o.relationship.sourceBlockId === from && o.relationship.targetBlockId === to && o.relationship.type === type)) return;
    ops.push({
      op: "addRelationship",
      relationship: {
        id: uniqueId("flow-rel", usedRelIds),
        sourceBlockId: from,
        targetBlockId: to,
        type,
        ...(label ? { label } : {}),
      },
    });
    relsAdded++;
  };
  const addBlock = (type: "process" | "decision", text: string, s: Source): string => {
    const label = flowchartLabel(text, s.text);
    const id = uniqueId(`flow-${s.block.id}-${s.occurrence}`, usedBlockIds);
    ops.push({
      op: "addBlock",
      block: {
        id,
        type,
        content: label,
        origin: { method: "rule", refs: [refOf(s)], generatedHash: contentHash(label) },
      },
    });
    added++;
    addedIds.add(id);
    sourceBlockIds.add(s.block.id);
    return id;
  };

  for (const section of sectionsOf(doc)) {
    const score = scoreSection(section);
    if (score < MIN_PROCESS_SCORE) continue;
    const sources = sourcesOf(section);
    if (sources.length < 2) {
      warnings.push(`Possible process under "${section.heading}": the steps are not in a list, so use AI to build the flowchart.`);
      continue;
    }
    qualified++;

    let prevOuts: string[] = [];
    for (const s of sources) {
      const existing = doc.blocks.filter((b) => matchesSource(b, s));
      let ins: string;
      let outs: string[];
      if (existing.length > 0) {
        const entry = existing.find((b) => b.type === "decision") ?? existing[0];
        ins = entry.id;
        const branches = doc.relationships.filter((r) => r.type === "branch" && r.sourceBlockId === entry.id);
        outs = entry.type === "decision" && branches.length > 0 ? branches.map((r) => r.targetBlockId) : [entry.id];
      } else {
        const decision = parseDecision(s.plain);
        const need = decision ? 3 : 1;
        if (capped || added + need > cap) {
          capped = true;
          dropped++;
          continue;
        }
        if (decision) {
          ins = addBlock("decision", decision.condition, s);
          const yesId = addBlock("process", decision.yes, s);
          const noId = addBlock("process", decision.no, s);
          addRel(ins, yesId, "branch", deriveLabel(decision.yes).label);
          addRel(ins, noId, "branch", deriveLabel(decision.no).label);
          outs = [yesId, noId];
        } else {
          ins = addBlock("process", s.plain, s);
          outs = [ins];
        }
      }
      // Only links that start at a block added now: an existing block gets no new incoming link,
      // so every added run keeps a start block and stays additions-only.
      for (const from of prevOuts) if (addedIds.has(from)) addRel(from, ins, "next");
      prevOuts = outs;
    }
  }

  if (capped) warnings.push(`The flowchart is limited to ${cap} blocks; ${dropped} list items were left out.`);

  const changeSet: ChangeSet = { operations: ops };
  const stats = { sourcesUsed: sourceBlockIds.size, blocksAdded: added, relationshipsAdded: relsAdded, dropped };
  if (ops.length === 0) {
    const reason =
      qualified > 0
        ? "Everything found is already in the flowchart."
        : "No process found. This document reads as information, not steps.";
    return { view: "flowchart", changeSet, stats, warnings, empty: { reason } };
  }
  return { view: "flowchart", changeSet, stats, warnings };
}
