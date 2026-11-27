/**
 * Live extraction evaluation (T5.12): pure parts. No network, no file reads except where noted.
 *
 * The runner (server/scripts/liveExtract.ts) wires these to the real pipeline and gateway.
 * Everything here is deterministic and unit tested with plain data (no mocks of the product).
 *
 * Contents: the case list, hard assertions (plan 8.1), acceptance rates (plan 8.2), the
 * request pacer, the stop decision (plan 6), the ledger-versus-reported verification, usage
 * statistics, and the plain-text renderers used by the review sheets.
 */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ChangeSet, ViewId } from "../../../shared/assistant/changeSet";
import { splitSentences } from "../../../shared/assistant/extractHelpers";
import { appliesTo, checkCell, checkCopy, checkHeader, checkLabel } from "../../../shared/assistant/limits";
import { checkSupport } from "../../../shared/assistant/support";
import { isSourceBlock, ownerOf, type OwnerView } from "../../../shared/document/ownership";
import { findCrossOwnerRelationships } from "../../../shared/document/relationshipRules";
import { toPlain } from "../../../shared/format/inline";
import { applyChangeSet } from "../../../src/core/document/changeSet";
import { classifyChangeSet } from "../../../src/core/document/proposal";
import type { ContentBlock, OmniDocument } from "../../../src/core/document/types";
import {
  assertLivePath,
  classifyUpstream,
  redact,
  OFFICIAL_PRICE,
  type CoarseOutcome,
  type LivePathOptions,
  type RawUsage,
  type RedactionContext,
  type RunLimits,
  type StopReason,
  type UpstreamObservation,
} from "./liveHarness";

// ---------------------------------------------------------------------------
// Limits for this stage (plan sections 2.2, 3.5, 5.2, 6 S9)
// ---------------------------------------------------------------------------

/** What the T5.11 preflight already used (run 20261126-134821-1e670). */
export const T511_PRIOR = { calls: 1, tokens: 18, costUsd: 0.0000164 } as const;

/** Stage cap 36 calls, 420,000 tokens, stop at 1.5 x the expected 0.22 USD; run caps reduced by the prior use. */
export function t512Limits(
  prior: { calls: number; tokens: number; costUsd: number } = T511_PRIOR,
  caps: { calls: number; tokens: number; costUsd: number } = { calls: 36, tokens: 420_000, costUsd: 0.33 },
): RunLimits {
  return {
    runCalls: 90 - prior.calls,
    stageCalls: caps.calls,
    runTokens: 1_000_000 - prior.tokens,
    stageTokens: caps.tokens,
    runCostUsd: 1.5 - prior.costUsd,
    stageCostUsd: caps.costUsd,
  };
}

export const MAX_OUTPUT_TOKENS = 8_192;
export const OWNER_BURST_TOKENS = 60_000;
export const OWNER_BURST_WINDOW_MS = 60_000;
/** Tokens the gateway reserves for one call that has a 40,000 character prompt at most (plan 3.2). */
export const RESERVE_PER_CALL = 18_000;

// ---------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------

export type CaseKind = "extract" | "edit" | "convert" | "update";
export type DocKey = "cybersecurity" | "ai-education" | "procedure" | "specification" | "notes";

export interface DocSpec {
  key: DocKey;
  /** Path relative to the repository root. */
  file: string;
  planTokens: number;
  informational?: boolean;
  procedure?: boolean;
}

export const DOCS: readonly DocSpec[] = [
  { key: "cybersecurity", file: "fixtures/sandbox/cybersecurity.json", planTokens: 6_710 },
  { key: "ai-education", file: "fixtures/sandbox/ai-education.json", planTokens: 6_460 },
  { key: "procedure", file: "fixtures/live/procedure.json", planTokens: 6_810, procedure: true },
  { key: "specification", file: "fixtures/live/specification.json", planTokens: 7_560 },
  { key: "notes", file: "fixtures/live/notes.json", planTokens: 7_160, informational: true },
];

export type ExtractView = "grid" | "mindmap" | "flowchart";
export const EXTRACT_VIEWS: readonly ExtractView[] = ["grid", "mindmap", "flowchart"];

export const VIEW_MESSAGES: Record<ExtractView, string> = {
  mindmap: "Extract the key points into a mind map.",
  flowchart: "Extract the process steps into a flowchart.",
  grid: "Extract the terms and their descriptions into a grid.",
};

export interface CaseSpec {
  id: string;
  kind: CaseKind;
  docKey: DocKey;
  /** The view the user is in. */
  view: ViewId;
  /** The view the output is meant for. */
  targetView: ViewId;
  message: string;
  /** Edit and convert: blocks to select (ids of the document). */
  selectBlockIds?: string[];
}

export function buildCases(): CaseSpec[] {
  const cases: CaseSpec[] = [];
  for (const doc of DOCS) {
    for (const view of EXTRACT_VIEWS) {
      cases.push({ id: `extract-${view}-${doc.key}`, kind: "extract", docKey: doc.key, view, targetView: view, message: VIEW_MESSAGES[view] });
    }
  }
  cases.push({
    id: "chat-edit-cybersecurity",
    kind: "edit",
    docKey: "cybersecurity",
    view: "text",
    targetView: "text",
    message: "Add a short summary paragraph at the end.",
  });
  cases.push({
    id: "chat-convert-specification",
    kind: "convert",
    docKey: "specification",
    view: "text",
    targetView: "mindmap",
    message: "Convert the Core Features list into a Mind Map.",
    selectBlockIds: ["block-3", "block-4"],
  });
  cases.push({
    id: "chat-update-ai-education",
    kind: "update",
    docKey: "ai-education",
    view: "mindmap",
    targetView: "mindmap",
    message: "Update this block from the text it came from.",
  });
  return cases;
}

// ---------------------------------------------------------------------------
// Hashing and originals
// ---------------------------------------------------------------------------

export const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export const blockHash = (value: unknown): string => sha256(canonical(value));

/** Differences between a document and the same document after a change, for blocks that existed before. */
export function compareOriginals(before: OmniDocument, after: OmniDocument, allowedChanged: ReadonlySet<string> = new Set()): string[] {
  const issues: string[] = [];
  if (before.title !== after.title) issues.push("the title changed");
  const afterById = new Map(after.blocks.map((b) => [b.id, b]));
  for (const b of before.blocks) {
    const a = afterById.get(b.id);
    if (!a) issues.push(`block ${b.id} is gone`);
    else if (!allowedChanged.has(b.id) && blockHash(a) !== blockHash(b)) issues.push(`block ${b.id} changed`);
  }
  const keptOrder = after.blocks.map((b) => b.id).filter((id) => before.blocks.some((x) => x.id === id));
  if (keptOrder.join("|") !== before.blocks.map((b) => b.id).filter((id) => afterById.has(id)).join("|")) {
    issues.push("the order of the original blocks changed");
  }
  const relAfter = new Map(after.relationships.map((r) => [r.id, r]));
  for (const r of before.relationships) {
    const a = relAfter.get(r.id);
    if (!a || blockHash(a) !== blockHash(r)) issues.push(`relationship ${r.id} changed or is gone`);
  }
  return issues;
}

// ---------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------

function leaves(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) leaves(v, out);
  else if (value && typeof value === "object") for (const k of Object.keys(value)) leaves((value as Record<string, unknown>)[k], out);
  return out;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

const cell = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));

export function tableParts(content: unknown): { headers: string[]; rows: string[][] } {
  if (!isRecord(content)) return { headers: [], rows: [] };
  const rawHeaders = content.columns ?? content.headers;
  const rawRows = content.rows ?? content.data;
  const headers = Array.isArray(rawHeaders) ? rawHeaders.map(cell) : [];
  const rows = Array.isArray(rawRows)
    ? rawRows.map((r) => (Array.isArray(r) ? r.map(cell) : isRecord(r) ? Object.values(r).map(cell) : [cell(r)]))
    : [];
  return { headers, rows };
}

const plain = (text: string): string => toPlain(text).replace(/\s+/g, " ").trim();
const wordCount = (text: string): number => (plain(text) === "" ? 0 : plain(text).split(" ").length);

function itemsOfBlock(block: Pick<ContentBlock, "content">): string[] {
  return typeof block.content === "string" ? block.content.split(/\r?\n/) : leaves(block.content);
}

type Ref = NonNullable<ContentBlock["origin"]>["refs"][number];

/** The source texts a block's refs cite, read from `doc`. */
export function citedItems(refs: readonly Ref[], doc: Pick<OmniDocument, "title" | "blocks">): string[] {
  const out: string[] = [];
  for (const ref of refs) {
    if (ref.kind === "title") {
      out.push(doc.title);
      continue;
    }
    const block = doc.blocks.find((b) => b.id === ref.blockId);
    if (ref.kind === "item" || ref.kind === "span") {
      out.push(ref.text);
    } else if (block) {
      const items = itemsOfBlock(block).filter((i) => i.trim() !== "");
      if (block.type === "paragraph") out.push(...splitSentences(items.join(" ")));
      else out.push(...items);
    }
  }
  return out;
}

function citedWhole(refs: readonly Ref[], doc: Pick<OmniDocument, "title" | "blocks">): string[] {
  return refs.map((ref) => {
    if (ref.kind === "title") return doc.title;
    if (ref.kind === "item" || ref.kind === "span") return ref.text;
    const block = doc.blocks.find((b) => b.id === ref.blockId);
    return block ? itemsOfBlock(block).join("\n") : "";
  });
}

// ---------------------------------------------------------------------------
// Assertions (plan 8.1)
// ---------------------------------------------------------------------------

export type AssertionStatus = "pass" | "fail" | "na";
export interface AssertionResult {
  id: string;
  name: string;
  status: AssertionStatus;
  detail: string;
}

export interface EvalContext {
  kind: CaseKind;
  docKey: DocKey;
  targetView: ViewId;
  /** The request document as sent (for update: with the edited source). */
  before: OmniDocument;
  /** JSON of the request document taken before the call and again after the pipeline returned. */
  jsonBefore: string;
  jsonAfter: string;
  changeSet: ChangeSet;
  reply: string;
  updateBlockIds?: readonly string[];
  /** The rule extractor, run on the same document and view, built nothing (no operations). Unknown when undefined. */
  ruleEmpty?: boolean;
  /** Mind Map only: the depth of the tree the rule extractor builds for the same document (a note on H6, never a relaxation). */
  ruleDepth?: number;
}

export interface EvalOutcome {
  results: AssertionResult[];
  /** Soft findings counted but not failures (limit warnings, paraphrase warnings found by the harness). */
  warnings: string[];
  /** Reasons a person should read this output. */
  manualReview: string[];
  /** Added derived blocks, for the sheets. */
  derivedCount: number;
}

const ok = (id: string, name: string, detail = ""): AssertionResult => ({ id, name, status: "pass", detail });
const bad = (id: string, name: string, detail: string): AssertionResult => ({ id, name, status: "fail", detail });
const na = (id: string, name: string, detail: string): AssertionResult => ({ id, name, status: "na", detail });
const verdict = (id: string, name: string, issues: string[], passDetail = ""): AssertionResult =>
  issues.length === 0 ? ok(id, name, passDetail) : bad(id, name, issues.slice(0, 6).join("; ") + (issues.length > 6 ? `; and ${issues.length - 6} more` : ""));

interface Derived {
  id: string;
  type: ContentBlock["type"];
  content: ContentBlock["content"];
  origin: ContentBlock["origin"];
}

function derivedBlocksOf(ctx: EvalContext): Derived[] {
  const out: Derived[] = [];
  for (const op of ctx.changeSet.operations) {
    if (op.op === "addBlock" && !isSourceBlock(op.block)) {
      out.push({ id: op.block.id, type: op.block.type, content: op.block.content, origin: op.block.origin });
    } else if (op.op === "updateBlock") {
      const existing = ctx.before.blocks.find((b) => b.id === op.id);
      if (existing && !isSourceBlock(existing)) {
        out.push({
          id: op.id,
          type: (op.changes.type ?? existing.type) as ContentBlock["type"],
          content: (op.changes.content ?? existing.content) as ContentBlock["content"],
          origin: (op.changes.origin ?? existing.origin) as ContentBlock["origin"],
        });
      }
    }
  }
  return out;
}

const blockText = (d: Pick<Derived, "content">): string => leaves(d.content).join(" ");

function checkProvenance(ctx: EvalContext, derived: Derived[], warnings: string[]): AssertionResult {
  const id = "H3";
  const name = "Provenance valid and accurate";
  if (derived.length === 0) return na(id, name, "no derived blocks");
  const issues: string[] = [];
  for (const d of derived) {
    const where = `${d.type} ${d.id}`;
    const o = d.origin;
    if (!o) {
      issues.push(`${where} has no origin`);
      continue;
    }
    if (o.method !== "ai") issues.push(`${where} method is ${o.method}`);
    if (o.refs.length < 1 || o.refs.length > 8) issues.push(`${where} has ${o.refs.length} refs`);
    for (const ref of o.refs) {
      if (ref.kind === "title") {
        if (ref.text !== ctx.before.title) issues.push(`${where} title ref text differs from the title`);
        continue;
      }
      const src = ctx.before.blocks.find((b) => b.id === ref.blockId);
      if (!src) {
        issues.push(`${where} cites missing block ${ref.blockId}`);
        continue;
      }
      if (!isSourceBlock(src)) issues.push(`${where} cites derived block ${ref.blockId}`);
      const items = itemsOfBlock(src);
      const whole = items.join("\n");
      if (ref.kind === "block" && ref.text !== whole) issues.push(`${where} block ref text is not the cited block text`);
      if (ref.kind === "item" && !items.some((i) => i.trim() === ref.text.trim())) issues.push(`${where} item ref text is not an item of ${ref.blockId}`);
      if (ref.kind === "span" && !whole.includes(ref.text)) issues.push(`${where} span ref text does not occur in ${ref.blockId}`);
    }
    if (o.refs.length > 0) {
      const texts = citedWhole(o.refs, ctx.before);
      const candidates = d.type === "table" ? tableParts(d.content).rows.flat() : [blockText(d)];
      for (const c of candidates) {
        const s = checkSupport(c, texts);
        if (s.band === "reject") issues.push(`${where} text "${plain(c).slice(0, 40)}" is only ${Math.round(s.ratio * 100)}% supported by its sources`);
        else if (s.band === "warn") warnings.push(`${where}: "${plain(c).slice(0, 40)}" is paraphrased (${Math.round(s.ratio * 100)}% of its words are in the sources)`);
      }
    }
  }
  return verdict(id, name, issues, `${derived.length} derived block(s) checked`);
}

function checkLimits(ctx: EvalContext, derived: Derived[], warnings: string[]): AssertionResult {
  const id = "H4";
  const name = "Limits on plain text (warnings counted)";
  const view = derived.filter((d) => appliesTo({ type: d.type, origin: d.origin }));
  if (view.length === 0) return na(id, name, "no derived blocks");
  const issues: string[] = [];
  let warned = 0;
  for (const d of view) {
    const copies = d.origin ? citedItems(d.origin.refs, ctx.before) : [];
    const check = (text: string, r: ReturnType<typeof checkLabel>, withCopy: boolean): void => {
      const c = withCopy ? checkCopy(text, copies) : r;
      const res = r.status === "reject" ? r : c.status === "reject" ? c : r;
      if (res.status === "reject") issues.push(`${d.type} ${d.id}: "${plain(text).slice(0, 40)}" ${res.reason}`);
      else if (res.status === "warn") {
        warned += 1;
        warnings.push(`${d.id}: ${res.message}`);
      }
    };
    if (d.type === "table") {
      const { headers, rows } = tableParts(d.content);
      for (const h of headers) check(h, checkHeader(h), false);
      for (const c of rows.flat()) check(c, checkCell(c), true);
    } else {
      const t = blockText(d);
      check(t, checkLabel(t), true);
    }
  }
  return verdict(id, name, issues, `${warned} warning(s)`);
}

function checkLabelsShorter(ctx: EvalContext, derived: Derived[]): AssertionResult {
  const id = "H5";
  const name = "Labels shorter than their source text";
  const labels = derived.filter((d) => d.type !== "table" && d.origin);
  if (labels.length === 0) return na(id, name, "no label blocks");
  const issues: string[] = [];
  for (const d of labels) {
    const label = plain(blockText(d));
    const sources = citedItems(d.origin?.refs ?? [], ctx.before).map(plain);
    const longest = Math.max(0, ...sources.map((s) => s.length));
    const verbatimHeading = sources.some((s) => s.toLowerCase() === label.toLowerCase() && wordCount(s) <= 8);
    const tiny = sources.length > 0 && Math.min(...sources.map(wordCount)) <= 5 && label.length <= longest;
    if (!(label.length < longest || verbatimHeading || tiny)) {
      issues.push(`${d.id}: "${label.slice(0, 40)}" (${label.length} chars) is not shorter than its source (${longest} chars)`);
    }
  }
  return verdict(id, name, issues, `${labels.length} label(s)`);
}

export interface TreeAnalysis {
  nodes: number;
  roots: number;
  depth: number;
  cycle: boolean;
  multiParent: number;
  reachableFromOneRoot: boolean;
}

export function analyseTree(nodeIds: readonly string[], rels: readonly { sourceBlockId: string; targetBlockId: string; type: string }[]): TreeAnalysis {
  const nodes = new Set(nodeIds);
  const parents = new Map<string, string[]>();
  for (const r of rels) {
    if (r.type !== "parent-child" || !nodes.has(r.sourceBlockId) || !nodes.has(r.targetBlockId)) continue;
    parents.set(r.targetBlockId, [...(parents.get(r.targetBlockId) ?? []), r.sourceBlockId]);
  }
  const roots = nodeIds.filter((n) => !parents.has(n));
  let cycle = false;
  let depth = 0;
  const rootOf = new Map<string, string>();
  for (const n of nodeIds) {
    const seen = new Set<string>([n]);
    let cur = n;
    let d = 0;
    for (;;) {
      const p = parents.get(cur)?.[0];
      if (p === undefined) break;
      if (seen.has(p)) {
        cycle = true;
        break;
      }
      seen.add(p);
      cur = p;
      d += 1;
    }
    depth = Math.max(depth, d);
    rootOf.set(n, cur);
  }
  const multiParent = [...parents.values()].filter((p) => p.length > 1).length;
  return {
    nodes: nodeIds.length,
    roots: roots.length,
    depth,
    cycle,
    multiParent,
    reachableFromOneRoot: !cycle && roots.length === 1 && new Set(rootOf.values()).size === 1,
  };
}

function checkHierarchy(ctx: EvalContext, derived: Derived[]): AssertionResult {
  const id = "H6";
  const name = "Real hierarchy (Mind Map) / valid links (Flowchart)";
  const rels = ctx.changeSet.operations.flatMap((op) => (op.op === "addRelationship" ? [op.relationship] : []));
  // An update changes the content of one derived block. It adds no nodes and no links, so a tree depth means nothing there.
  // Extraction and conversion cases keep the full check (no relaxation for mind map extractions).
  if (ctx.kind === "update") return na(id, name, "not applicable: an update changes one derived block and adds no hierarchy");
  if (ctx.targetView === "mindmap") {
    const nodes = derived.filter((d) => d.type === "concept").map((d) => d.id);
    if (nodes.length === 0) return bad(id, name, "the Mind Map has no nodes");
    const t = analyseTree(nodes, rels);
    const issues: string[] = [];
    if (t.cycle) issues.push("a cycle");
    if (t.roots !== 1) issues.push(`${t.roots} roots instead of one`);
    if (t.multiParent > 0) issues.push(`${t.multiParent} node(s) with more than one parent`);
    const minDepth = ctx.kind === "extract" ? 2 : 1;
    if (t.depth < minDepth) issues.push(`depth ${t.depth}, needs at least ${minDepth}`);
    const outside = rels.filter((r) => !nodes.includes(r.sourceBlockId) || !nodes.includes(r.targetBlockId));
    if (outside.length > 0) issues.push(`${outside.length} link(s) leave the new nodes`);
    const res = verdict(id, name, issues, `${t.nodes} nodes, depth ${t.depth}`);
    // H6 is not relaxed. The note only says what the rule extractor builds for the same document.
    if (res.status === "fail" && ctx.ruleDepth !== undefined) res.detail += `; note: the rule extractor builds depth ${ctx.ruleDepth} for this document`;
    return res;
  }
  if (ctx.targetView === "flowchart") {
    const nodes = derived.filter((d) => d.type === "process" || d.type === "decision");
    if (nodes.length === 0 && rels.length === 0) return na(id, name, "empty flowchart");
    const ids = new Set(nodes.map((n) => n.id));
    const issues: string[] = [];
    for (const r of rels) {
      if (r.type !== "next" && r.type !== "branch") issues.push(`link ${r.id} has type ${r.type}`);
      if (!ids.has(r.sourceBlockId) || !ids.has(r.targetBlockId)) issues.push(`link ${r.id} leaves the new blocks`);
      if (r.sourceBlockId === r.targetBlockId) issues.push(`link ${r.id} is a self loop`);
    }
    for (const d of nodes.filter((n) => n.type === "decision")) {
      const branches = rels.filter((r) => r.sourceBlockId === d.id && r.type === "branch").length;
      if (branches < 2) issues.push(`decision ${d.id} has ${branches} branch(es)`);
    }
    return verdict(id, name, issues, `${nodes.length} blocks, ${rels.length} links`);
  }
  return na(id, name, "not a Mind Map or Flowchart output");
}

/** Row cells must be drawn from one cited item. Returns the best support ratio per row. */
function checkRows(ctx: EvalContext, derived: Derived[]): AssertionResult {
  const id = "H7";
  const name = "Table rows from real term and description items";
  const tables = derived.filter((d) => d.type === "table");
  if (tables.length === 0) {
    if (ctx.targetView !== "grid") return na(id, name, "no table");
    // Both empty: no term and description list, the rule extractor builds no table, and the model added nothing.
    if (ctx.ruleEmpty === true && derived.length === 0) {
      return na(id, name, "not applicable, pass (both empty): the rule extractor also builds no table for this document and the model added nothing");
    }
    return bad(id, name, "no table was added");
  }
  const issues: string[] = [];
  let rowsChecked = 0;
  for (const t of tables) {
    const { headers, rows } = tableParts(t.content);
    if (headers.length < 2) issues.push(`table ${t.id} has ${headers.length} header(s)`);
    if (rows.length < 2) issues.push(`table ${t.id} has ${rows.length} row(s)`);
    const items = t.origin ? citedItems(t.origin.refs, ctx.before) : [];
    rows.forEach((row, i) => {
      rowsChecked += 1;
      if (row.length !== Math.max(headers.length, 1)) issues.push(`table ${t.id} row ${i + 1} has ${row.length} cells for ${headers.length} columns`);
      if (row.some((c) => plain(c) === "")) issues.push(`table ${t.id} row ${i + 1} has an empty cell`);
      const best = Math.max(0, ...items.map((item) => checkSupport(row.join(" "), [item]).ratio));
      if (best < 0.5) issues.push(`table ${t.id} row ${i + 1} ("${plain(row[0] ?? "").slice(0, 30)}") is only ${Math.round(best * 100)}% supported by any single cited item`);
    });
  }
  return verdict(id, name, issues, `${rowsChecked} row(s) checked`);
}

const SAYS_NO_PROCESS = /\b(no|not|without|isn't|doesn't|does not|cannot|can't)\b[^.]*\b(process|steps?|procedure|workflow|sequence|flow)/i;

function checkShape(ctx: EvalContext, derived: Derived[], manual: string[]): AssertionResult {
  const id = "H8";
  const name = "Informational notes: empty flowchart; procedure: a decision";
  const doc = DOCS.find((d) => d.key === ctx.docKey);
  if (ctx.targetView !== "flowchart" || ctx.kind !== "extract") return na(id, name, "not a flowchart extraction");
  const flow = derived.filter((d) => d.type === "process" || d.type === "decision");
  const rels = ctx.changeSet.operations.filter((op) => op.op === "addRelationship").length;
  if (doc?.informational) {
    if (!SAYS_NO_PROCESS.test(ctx.reply)) manual.push("the reply does not clearly say that no process was found");
    return flow.length === 0 && rels === 0
      ? ok(id, name, `empty, reply: "${plain(ctx.reply).slice(0, 120)}"`)
      : bad(id, name, `${flow.length} block(s) and ${rels} link(s) were added for a document with no process`);
  }
  if (doc?.procedure) {
    const decisions = flow.filter((d) => d.type === "decision");
    return decisions.length >= 1 ? ok(id, name, `${decisions.length} decision(s)`) : bad(id, name, "no decision block for a procedure with a decision");
  }
  // Both empty (the rule extractor finds no process either) is the correct answer, not a finding.
  if (flow.length === 0 && ctx.ruleEmpty !== true) manual.push("empty flowchart for a document that is not marked informational");
  return na(id, name, `no rule for this document (${flow.length} block(s))`);
}

function checkCrossOwner(ctx: EvalContext): AssertionResult {
  const id = "H9";
  const name = "No cross-owner relationships";
  const found = findCrossOwnerRelationships(ctx.before, ctx.changeSet.operations);
  const types = new Map<string, OwnerView>(ctx.before.blocks.map((b) => [b.id, ownerOf(b.type)]));
  for (const op of ctx.changeSet.operations) if (op.op === "addBlock") types.set(op.block.id, ownerOf(op.block.type));
  const own: string[] = [];
  for (const op of ctx.changeSet.operations) {
    if (op.op !== "addRelationship") continue;
    const a = types.get(op.relationship.sourceBlockId);
    const b = types.get(op.relationship.targetBlockId);
    if (!a || !b || a !== b) own.push(op.relationship.id);
  }
  return verdict(id, name, [...found.map((f) => `${f.relationshipId} joins ${f.sourceOwner} and ${f.targetOwner}`), ...own.map((r) => `${r} has endpoints of different owners or missing`)]);
}

function checkTargetOwnership(ctx: EvalContext): AssertionResult {
  const id = "H10";
  const name = "New blocks belong to the target view";
  const added = ctx.changeSet.operations.flatMap((op) => (op.op === "addBlock" ? [op.block] : []));
  if (added.length === 0) return na(id, name, "no blocks added");
  const wrong = added.filter((b) => ownerOf(b.type) !== ctx.targetView);
  return verdict(id, name, wrong.map((b) => `${b.type} ${b.id} is owned by ${ownerOf(b.type)}`), `${added.length} block(s)`);
}

export function evaluateAssertions(ctx: EvalContext): EvalOutcome {
  const warnings: string[] = [];
  const manual: string[] = [];
  const results: AssertionResult[] = [];
  const derived = derivedBlocksOf(ctx);
  const allowed = new Set(ctx.updateBlockIds ?? []);

  // H1 originals byte-identical
  const issues1: string[] = [];
  if (ctx.jsonBefore !== ctx.jsonAfter) issues1.push("the request document changed during the call");
  const sizes = `${sha256(ctx.jsonBefore).slice(0, 12)} before, ${sha256(ctx.jsonAfter).slice(0, 12)} after the Proposal`;
  const applied = applyChangeSet(ctx.before, ctx.changeSet);
  if (!applied.ok) issues1.push(`the Proposal does not apply (${applied.error.kind})`);
  else issues1.push(...compareOriginals(ctx.before, applied.document, allowed));
  results.push(verdict("H1", "Originals byte-identical (SHA-256 before and after)", issues1, `SHA-256 ${sizes}; originals unchanged after apply`));

  // H2 additive only
  const ops = ctx.changeSet.operations;
  const risk = classifyChangeSet(ctx.changeSet, ctx.before).risk;
  const issues2: string[] = [];
  if (ctx.kind === "update") {
    for (const op of ops) {
      if (op.op !== "updateBlock") issues2.push(`operation ${op.op} in an update`);
      else {
        if (!allowed.has(op.id)) issues2.push(`updates unselected block ${op.id}`);
        const extra = Object.keys(op.changes).filter((k) => k !== "content" && k !== "origin");
        if (extra.length > 0) issues2.push(`changes ${extra.join(", ")}`);
      }
    }
    if (risk !== "modifies-view") issues2.push(`classified ${risk}`);
    if (ops.length === 0) issues2.push("no operations");
  } else {
    for (const op of ops) if (op.op !== "addBlock" && op.op !== "addRelationship") issues2.push(`operation ${op.op}`);
    if (risk !== "additive") issues2.push(`classified ${risk}`);
  }
  results.push(verdict("H2", ctx.kind === "update" ? "Only the selected derived blocks change" : "Additive only", issues2, `classified ${risk}`));

  results.push(checkProvenance(ctx, derived, warnings));
  results.push(checkLimits(ctx, derived, warnings));
  results.push(checkLabelsShorter(ctx, derived));
  results.push(checkHierarchy(ctx, derived));
  results.push(checkRows(ctx, derived));
  results.push(checkShape(ctx, derived, manual));
  results.push(checkCrossOwner(ctx));
  results.push(checkTargetOwnership(ctx));

  if (ctx.kind === "edit") {
    const paragraphs = ops.filter((op) => op.op === "addBlock" && op.block.type === "paragraph").length;
    results.push(paragraphs >= 1 ? ok("H11", "The edit adds a paragraph", `${paragraphs}`) : bad("H11", "The edit adds a paragraph", "no paragraph was added"));
  }
  if (warnings.length > 0) manual.push(`${warnings.length} warning(s)`);
  return { results, warnings, manualReview: manual, derivedCount: derived.length };
}

/** A violation that stops the run at once (plan S5): an accepted Proposal that is not additive or changed originals. */
export function hasStopViolation(results: readonly AssertionResult[]): boolean {
  return results.some((r) => (r.id === "H1" || r.id === "H2") && r.status === "fail");
}

export function failedAssertions(results: readonly AssertionResult[]): AssertionResult[] {
  return results.filter((r) => r.status === "fail");
}

// ---------------------------------------------------------------------------
// Acceptance (plan 8.2, decision D6)
// ---------------------------------------------------------------------------

export interface AcceptanceInput {
  caseId: string;
  kind: CaseKind;
  /** Pipeline accepted the output. */
  accepted: boolean;
  /** Provider calls used by this case (1 or 2). */
  calls: number;
  /** The case ended in a provider or upstream error (never validated). Not a validation failure. */
  upstreamError?: boolean;
  /** No call was made for this case yet. */
  notRun?: boolean;
}

/** Acceptance over the cases that actually reached validation (upstream-error and not-run cases are out of the denominator). */
export interface AdjustedAcceptance {
  cases: number;
  firstAttempt: number;
  afterRetry: number;
  firstPct: number;
  afterPct: number;
  /** Extraction cases that ended in an upstream error and have not been rerun. */
  excludedUpstream: string[];
  /** Extraction cases with no call yet. */
  excludedNotRun: string[];
  /** All 15 cases reached validation, so the numbers are final for this basis. */
  complete: boolean;
  firstPass: boolean;
  afterPass: boolean;
}

export interface AcceptanceReport {
  /** Strict basis: all extraction cases, an upstream-error or not-run case counts as not accepted. */
  extractionCases: number;
  firstAttempt: number;
  afterRetry: number;
  firstPct: number;
  afterPct: number;
  firstPass: boolean;
  afterPass: boolean;
  adjusted: AdjustedAcceptance;
}

export const D6 = { firstAttempt: 11, afterRetry: 14, of: 15 } as const;
/** The same D6 targets as fractions of the cases: 11 of 15 is 73 percent, 14 of 15 is 93 percent. */
export const D6_PERCENT = { firstAttempt: 73, afterRetry: 93 } as const;

export function acceptance(items: readonly AcceptanceInput[]): AcceptanceReport {
  const ex = items.filter((i) => i.kind === "extract");
  const firstAttempt = ex.filter((i) => i.accepted && i.calls === 1).length;
  const afterRetry = ex.filter((i) => i.accepted).length;
  const n = ex.length;
  const pctOf = (x: number, d: number): number => (d === 0 ? 0 : Math.round((x / d) * 100));
  // Adjusted basis: cases that reached validation. A rerun case that was validated is in; an upstream-error case is out until then.
  const validated = ex.filter((i) => !i.notRun && !(i.upstreamError && !i.accepted));
  const aFirst = validated.filter((i) => i.accepted && i.calls === 1).length;
  const aAfter = validated.filter((i) => i.accepted).length;
  const d = validated.length;
  const complete = n === D6.of && d === D6.of;
  // 11 of 15 and 14 of 15 as exact fractions of the denominator (no rounding).
  const meets = (x: number, target: number): boolean => d > 0 && x * D6.of >= target * d;
  return {
    extractionCases: n,
    firstAttempt,
    afterRetry,
    firstPct: pctOf(firstAttempt, n),
    afterPct: pctOf(afterRetry, n),
    firstPass: n === D6.of && firstAttempt >= D6.firstAttempt,
    afterPass: n === D6.of && afterRetry >= D6.afterRetry,
    adjusted: {
      cases: d,
      firstAttempt: aFirst,
      afterRetry: aAfter,
      firstPct: pctOf(aFirst, d),
      afterPct: pctOf(aAfter, d),
      excludedUpstream: ex.filter((i) => i.upstreamError && !i.accepted).map((i) => i.caseId),
      excludedNotRun: ex.filter((i) => i.notRun).map((i) => i.caseId),
      complete,
      firstPass: meets(aFirst, D6.firstAttempt),
      afterPass: meets(aAfter, D6.afterRetry),
    },
  };
}

/** The lines of the "Acceptance (decision D6)" section: both bases, clearly labelled, and the decision the user must take. */
export function renderAcceptance(acc: AcceptanceReport): string[] {
  const a = acc.adjusted;
  const mark = (pass: boolean, provisional: boolean): string => `${pass ? "MET" : "NOT MET"}${provisional ? " (provisional)" : ""}`;
  const provisional = !a.complete;
  return [
    `Targets (D6): first attempt at least ${D6_PERCENT.firstAttempt} percent (${D6.firstAttempt} of ${D6.of}), after the retry at least ${D6_PERCENT.afterRetry} percent (${D6.afterRetry} of ${D6.of}).`,
    "",
    "### Basis 1: strict, over all 15 extraction cases",
    "",
    "An upstream-error case and a case not run yet count as not accepted.",
    "",
    `- First-attempt acceptance: ${acc.firstAttempt} of ${acc.extractionCases} (${acc.firstPct} percent). ${acc.firstPass ? "MET" : "NOT MET"}.`,
    `- Acceptance after the retry: ${acc.afterRetry} of ${acc.extractionCases} (${acc.afterPct} percent). ${acc.afterPass ? "MET" : "NOT MET"}.`,
    "",
    "### Basis 2: adjusted, over the cases that reached validation",
    "",
    `Denominator: ${a.cases} case(s) that reached validation. Excluded until rerun, because the provider failed and nothing was validated: ${a.excludedUpstream.length === 0 ? "none" : a.excludedUpstream.join(", ")}. Not run yet: ${a.excludedNotRun.length === 0 ? "none" : `${a.excludedNotRun.length} (${a.excludedNotRun.join(", ")})`}.${provisional ? " The result is provisional: it changes as the cases not run yet are validated." : ""}`,
    "",
    `- First-attempt acceptance: ${a.firstAttempt} of ${a.cases} (${a.firstPct} percent). ${mark(a.firstPass, provisional)}.`,
    `- Acceptance after the retry: ${a.afterRetry} of ${a.cases} (${a.afterPct} percent). ${mark(a.afterPass, provisional)}.`,
    "",
    "Decision for the user: which basis D6 is judged on. The harness reports both and does not choose. A provider error is never counted as a validation failure in either basis; it is listed under Reliability.",
  ];
}

// ---------------------------------------------------------------------------
// Reliability: provider (upstream) errors, kept apart from validation failures
// ---------------------------------------------------------------------------

/** One call that reached the provider and came back with an error. Status, name and code only: never message text. */
export interface ProviderErrorRecord {
  caseId: string;
  /** Coarse class from classifyUpstream: "overloaded (5xx)", "network/timeout", "quota (429)", "unexpected response", ... */
  errorClass: string;
  status: number | null;
  name: string | null;
  code: string | null;
  /** Calls spent: the errored call counts as a call and spends no tokens and no money. */
  calls: number;
  /** ISO time of the error, or null when the run was recorded before the time was kept. */
  at: string | null;
}

export function providerErrorOf(caseId: string, obs: UpstreamObservation | undefined, calls: number, at: string | null): ProviderErrorRecord {
  return { caseId, errorClass: classifyUpstream(obs), status: obs?.status ?? null, name: obs?.name ?? null, code: obs?.code ?? null, calls, at };
}

/** The text kept in the case record (`status 503, error name ApiError, code none`) as an observation again. */
export function parseUpstreamText(text: string): UpstreamObservation {
  const m = /^status (\d+|none), error name (\S+), code (\S+)$/.exec(text.trim());
  if (!m) return {};
  return {
    ...(m[1] !== "none" ? { status: Number(m[1]) } : {}),
    ...(m[2] !== "none" ? { name: m[2] } : {}),
    ...(m[3] !== "none" ? { code: m[3] } : {}),
  };
}

export const upstreamText = (obs: UpstreamObservation | undefined): string =>
  `status ${obs?.status ?? "none"}, error name ${obs?.name ?? "none"}, code ${obs?.code ?? "none"}`;

/**
 * Provider errors of a run: those recorded in usage.json, plus the ones that older files only show in `stopped`
 * (`upstream: <class> (case <id>)`) or in a case record. Deduplicated by case and class.
 */
export function collectProviderErrors(current: PriorState, earlier: readonly PriorState[] = []): ProviderErrorRecord[] {
  const out: ProviderErrorRecord[] = [...current.providerErrors];
  const has = (caseId: string, errorClass: string): boolean => out.some((e) => e.caseId === caseId && e.errorClass === errorClass);
  for (const s of [current, ...earlier]) {
    for (const c of s.cases) {
      if (!c.upstream) continue;
      const rec = providerErrorOf(c.id, parseUpstreamText(c.upstream), 1, null);
      if (!has(rec.caseId, rec.errorClass)) out.push(rec);
    }
    const m = /^upstream: (.+) \(case (\S+)\)$/.exec(s.stopped ?? "");
    if (m && !has(m[2], m[1])) {
      const known = s.cases.find((c) => c.id === m[2]);
      out.push({ caseId: m[2], errorClass: m[1], status: null, name: null, code: null, calls: Math.max(1, known?.calls ?? 1), at: null });
    }
  }
  return out;
}

const isUpstreamStop = (c: PriorCase | undefined): boolean => !!c && c.status !== "accepted" && !!c.upstream;

/** Where a case with a provider error stands now. */
export function reliabilityState(caseId: string, cases: readonly PriorCase[], reruns: Readonly<Record<string, number>>): string {
  const c = cases.find((x) => x.id === caseId);
  if (!c) return "unknown";
  if (isUpstreamStop(c)) return "upstream error, needs explicit approval to rerun";
  if (c.status === "accepted") return `rerun, then accepted${c.firstAttempt ? " (first attempt)" : " (after retry)"}`;
  if (c.status === "failed") return "rerun, then failed validation";
  return reruns[caseId] ? "rerun approved" : "not run again yet";
}

/** The "Reliability" section: provider errors (case, class, calls spent) apart from validation failures. */
export function renderReliability(
  errors: readonly ProviderErrorRecord[],
  cases: readonly PriorCase[],
  reruns: Readonly<Record<string, number>>,
  totalCalls: number,
): string[] {
  const spent = errors.reduce((s, e) => s + e.calls, 0);
  const validationFailed = cases.filter((c) => c.status === "failed" && !c.upstream && c.calls > 0);
  const waiting = cases.filter((c) => isUpstreamStop(c));
  const rerunLines = Object.entries(reruns).filter(([, n]) => n > 0).map(([id, n]) => `${id}: ${n}`);
  return [
    "Provider errors (the provider failed, nothing was validated) are kept apart from validation failures (the output came back and failed the checks).",
    "",
    `- Provider errors: ${errors.length}. Calls spent on them: ${spent} of ${totalCalls} stage calls. They count as calls and spend no tokens and no money.`,
    ...(errors.length === 0
      ? []
      : [
          "",
          "| Case | Error class | Status | Error name | Code | Calls spent | Time (UTC) | State now |",
          "|---|---|---|---|---|---|---|---|",
          ...errors.map(
            (e) =>
              `| ${e.caseId} | ${e.errorClass} | ${e.status ?? "none"} | ${e.name ?? "none"} | ${e.code ?? "none"} | ${e.calls} | ${e.at ?? "not recorded (older run file)"} | ${reliabilityState(e.caseId, cases, reruns)} |`,
          ),
        ]),
    "",
    `- Cases waiting for an explicit rerun approval (run with --rerun-upstream <case>): ${waiting.length === 0 ? "none" : waiting.map((c) => c.id).join(", ")}.`,
    `- Reruns approved and used (once per approval): ${rerunLines.length === 0 ? "none" : rerunLines.join(", ")}.`,
    `- Validation failures (separate, concluded, never repeated): ${validationFailed.length === 0 ? "none" : validationFailed.map((c) => `${c.id} (${c.calls} call(s))`).join(", ")}.`,
  ];
}

/**
 * The reasons a person should read a case, shared by the live run and the offline regeneration.
 * A provider error is not a validation failure and says so.
 */
export function manualReviewFor(input: {
  evalManual: readonly string[];
  retryError: string | undefined;
  accepted: boolean;
  upstream: string | undefined;
  replyHasLeakWords: boolean;
  targetMismatch?: string;
}): string[] {
  const manual = [...input.evalManual];
  if (input.targetMismatch) manual.push(input.targetMismatch);
  if (input.retryError) manual.push(`the first attempt failed validation: ${classifyValidationError(input.retryError)}`);
  if (!input.accepted) {
    manual.push(input.upstream ? "provider error (upstream), not a validation failure: nothing was validated; a rerun needs explicit approval" : "no Proposal was accepted");
  }
  if (input.accepted && input.replyHasLeakWords) manual.push("the reply contains a word on the plan's leak-word list (read the review sheet)");
  return manual;
}

/** What the rule extractor built for the same document and view: for H6, H7 and the flowchart flag. */
export function ruleContextOf(view: ViewId, ruleChangeSet: ChangeSet): { ruleEmpty: boolean; ruleDepth?: number } {
  const ruleEmpty = ruleChangeSet.operations.length === 0;
  if (view !== "mindmap" || ruleEmpty) return { ruleEmpty };
  const nodes = ruleChangeSet.operations.flatMap((op) => (op.op === "addBlock" && op.block.type === "concept" ? [op.block.id] : []));
  const rels = ruleChangeSet.operations.flatMap((op) => (op.op === "addRelationship" ? [op.relationship] : []));
  return { ruleEmpty, ruleDepth: analyseTree(nodes, rels).depth };
}

// ---------------------------------------------------------------------------
// Validation error classes
// ---------------------------------------------------------------------------

export function classifyValidationError(message: string): string {
  const m = message.trim();
  if (/not valid JSON/i.test(m)) return "not valid JSON";
  if (/did not match the required schema/i.test(m)) return "schema mismatch";
  if (/invalid provenance|missing or invalid sources/i.test(m)) return "provenance";
  if (/Source support|extraction rules/i.test(m)) return "support or limits (extraction rules)";
  if (/Too long or copied/i.test(m)) return "too long or copied";
  if (/different views|cross/i.test(m)) return "cross-owner relationship";
  if (/original content/i.test(m)) return "source protection";
  if (/which view owns/i.test(m)) return "view ownership";
  if (/view rules/i.test(m)) return "view conformance rules";
  if (/could not be applied|ids that do not exist|collides/i.test(m)) return "operations did not apply";
  if (/derived blocks the user did not select/i.test(m)) return "unrequested derived update";
  if (/outside the selected/i.test(m)) return "outside the selection";
  if (/output is for the/i.test(m)) return "wrong target view";
  return "other";
}

const RETRY_ERROR = /PREVIOUS ATTEMPT FAILED VALIDATION:\n([\s\S]*?)\n+Return a corrected JSON object/;

/** The validation error the pipeline put in a retry prompt, or undefined for a first attempt. */
export function previousErrorOf(prompt: string): string | undefined {
  return RETRY_ERROR.exec(prompt)?.[1]?.trim();
}

// ---------------------------------------------------------------------------
// Stop decision (plan section 6)
// ---------------------------------------------------------------------------

export interface StopInput {
  upstream: CoarseOutcome | undefined;
  providerError: boolean;
  usageMissing: boolean;
  limit: StopReason | null;
  malformed: boolean;
  truncated: boolean;
  consecutiveFailedCases: number;
  violation: boolean;
  leak: boolean;
  wallClockExceeded: boolean;
}

export function stopReason(i: StopInput): string | null {
  if (i.upstream !== undefined && i.upstream !== "pass") return `upstream: ${i.upstream}`;
  if (i.leak) return "leak check failed";
  if (i.violation) return "accepted Proposal broke originals or additive-only (S5)";
  if (i.usageMissing) return "usage not reported (S8)";
  if (i.limit) return `safety limit: ${i.limit}`;
  if (i.providerError) return "unexpected provider or gateway error";
  if (i.malformed) return "malformed response";
  if (i.truncated) return "response truncated at the output cap (S13)";
  if (i.consecutiveFailedCases >= 3) return "3 consecutive failed cases (S7)";
  if (i.wallClockExceeded) return "wall-clock limit (S10)";
  return null;
}

// ---------------------------------------------------------------------------
// Pacing against the gateway burst window
// ---------------------------------------------------------------------------

export interface TokenEntry {
  t: number;
  tokens: number;
}

/**
 * Milliseconds to wait so that the tokens in the burst window plus `need` fit in `limit`.
 * The gateway counts an entry while `now - t < windowMs`, and it reserves the estimate
 * (input chars / 4 plus the output cap) until the real usage replaces it.
 */
export function paceWaitMs(entries: readonly TokenEntry[], now: number, need: number, limit = OWNER_BURST_TOKENS, windowMs = OWNER_BURST_WINDOW_MS): number {
  const live = entries.filter((e) => now - e.t < windowMs && e.tokens > 0).sort((a, b) => a.t - b.t);
  let sum = live.reduce((s, e) => s + e.tokens, 0);
  if (sum + need <= limit) return 0;
  for (const e of live) {
    sum -= e.tokens;
    if (sum + need <= limit) return Math.max(0, e.t + windowMs - now) + 250;
  }
  return windowMs + 250;
}

// ---------------------------------------------------------------------------
// Usage records, statistics, ledger verification
// ---------------------------------------------------------------------------

export interface CallRecord {
  index: number;
  caseId: string;
  /** Request type: extract-grid, extract-mindmap, extract-flowchart, chat-edit, chat-convert, chat-update. */
  type: string;
  attempt: 1 | 2;
  promptChars: number;
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  reportedTotal: number | undefined;
  raw: RawUsage | undefined;
  ms: number;
  malformed: boolean;
  truncated: boolean;
}

export const typeOfCase = (c: Pick<CaseSpec, "kind" | "targetView">): string => (c.kind === "extract" ? `extract-${c.targetView}` : `chat-${c.kind}`);

export interface Stat {
  n: number;
  min: number;
  median: number;
  max: number;
}

export function summarize(values: readonly number[]): Stat {
  if (values.length === 0) return { n: 0, min: 0, median: 0, max: 0 };
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return { n: s.length, min: s[0], median: s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2, max: s[s.length - 1] };
}

export interface UsageByType {
  type: string;
  input: Stat;
  output: Stat;
  thinking: Stat;
  total: Stat;
}

export function usageByType(calls: readonly CallRecord[]): UsageByType[] {
  const types = [...new Set(calls.map((c) => c.type))];
  const extra = (label: string, list: CallRecord[]): UsageByType => ({
    type: label,
    input: summarize(list.map((c) => c.inputTokens)),
    output: summarize(list.map((c) => c.outputTokens)),
    thinking: summarize(list.map((c) => c.thinkingTokens)),
    total: summarize(list.map((c) => c.inputTokens + c.outputTokens + c.thinkingTokens)),
  });
  const rows = types.map((t) => extra(t, calls.filter((c) => c.type === t)));
  const retries = calls.filter((c) => c.attempt === 2);
  if (retries.length > 0) rows.push(extra("retry (all types)", retries));
  rows.push(extra("all calls", [...calls]));
  return rows;
}

export interface LedgerTotals {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface LedgerCheck {
  ok: boolean;
  lines: string[];
  recomputed: { calls: number; inputTokens: number; outputTokens: number; thinkingTokens: number; totalTokens: number; costUsd: number };
}

/**
 * Recomputes the spend from the raw counts Google reported (prompt, tool-use, candidates, thoughts)
 * and compares it with the gateway ledger and with the harness counters.
 */
export function verifyLedger(
  calls: readonly CallRecord[],
  ledger: LedgerTotals | null,
  counters: { calls: number; inputTokens: number; outputTokens: number; thinkingTokens: number; totalTokens: number; costUsd: number },
  price: { inputUsdPerMillion: number; outputUsdPerMillion: number } = OFFICIAL_PRICE,
  /**
   * Calls that reached Google and came back with an error. They are in the harness call counter but have no
   * usage record and no ledger entry, so the counter is compared with records plus these (like with like).
   */
  erroredCalls = 0,
): LedgerCheck {
  let input = 0;
  let candidates = 0;
  let thinking = 0;
  let reportedTotal = 0;
  let totalKnown = true;
  for (const c of calls) {
    const r = c.raw ?? {};
    input += (r.promptTokens ?? 0) + (r.toolUseTokens ?? 0);
    candidates += r.candidatesTokens ?? 0;
    thinking += r.thoughtsTokens ?? 0;
    if (r.totalTokens === undefined) totalKnown = false;
    else reportedTotal += r.totalTokens;
  }
  const output = candidates + thinking;
  const cost = (input * price.inputUsdPerMillion + output * price.outputUsdPerMillion) / 1_000_000;
  const recomputed = { calls: calls.length, inputTokens: input, outputTokens: candidates, thinkingTokens: thinking, totalTokens: input + output, costUsd: cost };
  const lines: string[] = [];
  let all = true;
  const same = (label: string, a: number, b: number, tolerance = 0): void => {
    const pass = Math.abs(a - b) <= tolerance;
    if (!pass) all = false;
    lines.push(`${pass ? "match" : "MISMATCH"}: ${label}: ${a} vs ${b}`);
  };
  if (totalKnown) same("reported total tokens against input + candidates + thinking", reportedTotal, input + output);
  else {
    all = false;
    lines.push("MISMATCH: a call did not report a total token count");
  }
  same("harness counter tokens against recomputation", counters.totalTokens, recomputed.totalTokens);
  same("harness counter cost against recomputation (USD)", counters.costUsd, cost, 1e-9);
  same(
    erroredCalls > 0
      ? `harness counter calls against records plus ${erroredCalls} errored call(s) without usage`
      : "harness counter calls against records",
    counters.calls,
    calls.length + erroredCalls,
  );
  if (ledger === null) {
    all = false;
    lines.push("MISMATCH: the gateway ledger could not be read");
  } else {
    same("ledger requests against calls", ledger.requests, calls.length);
    same("ledger input tokens against reported input", ledger.inputTokens, input);
    same("ledger output tokens against reported candidates + thinking", ledger.outputTokens, output);
    same("ledger spend against recomputation (USD)", ledger.costUsd, cost, 1e-9);
  }
  return { ok: all, lines, recomputed };
}

// ---------------------------------------------------------------------------
// Renderers (plain text for the review sheets)
// ---------------------------------------------------------------------------

export function documentToText(doc: Pick<OmniDocument, "title" | "blocks">): string {
  const lines = [`Title: ${doc.title}`, ""];
  for (const b of doc.blocks) {
    if (b.type === "heading") lines.push(`[${b.id}] ${"#".repeat(b.level ?? 1)} ${cellOf(b.content)}`);
    else if (b.type === "list") {
      lines.push(`[${b.id}] list:`);
      leaves(b.content).forEach((item, i) => lines.push(`  ${b.ordered ? `${i + 1}.` : "-"} ${item}`));
    } else if (b.type === "paragraph") lines.push(`[${b.id}] ${cellOf(b.content)}`);
    else lines.push(`[${b.id}] (${b.type}) ${leaves(b.content).join(" | ")}`);
  }
  return lines.join("\n");
}

const cellOf = (v: unknown): string => leaves(v).join(" ");

function refText(ref: Ref): string {
  if (ref.kind === "title") return "title";
  const t = plain(ref.text);
  return `${ref.blockId} ${ref.kind}${ref.kind === "block" ? "" : ` "${t.length > 50 ? `${t.slice(0, 47)}...` : t}"`}`;
}

/** The additions of a Change_Set as plain text, one line per block or link. */
export function changeSetToText(changeSet: ChangeSet, existing: Pick<OmniDocument, "blocks"> = { blocks: [] }): string {
  const label = new Map<string, string>(existing.blocks.map((b) => [b.id, plain(cellOf(b.content)).slice(0, 40)]));
  for (const op of changeSet.operations) if (op.op === "addBlock") label.set(op.block.id, plain(cellOf(op.block.content)).slice(0, 40));
  if (changeSet.operations.length === 0) return "(no operations)";
  const lines: string[] = [];
  for (const op of changeSet.operations) {
    if (op.op === "addBlock") {
      const b = op.block;
      const from = b.origin ? `   from: ${b.origin.refs.map(refText).join("; ")}` : "";
      if (b.type === "table") {
        const { headers, rows } = tableParts(b.content);
        lines.push(`+ table ${b.id}: columns [${headers.join(" | ")}]`);
        for (const r of rows) lines.push(`    | ${r.join(" | ")}`);
        if (from) lines.push(from);
      } else {
        lines.push(`+ ${b.type} ${b.id}: ${cellOf(b.content)}`);
        if (from) lines.push(from);
      }
    } else if (op.op === "addRelationship") {
      const r = op.relationship;
      lines.push(`+ link ${r.type}: "${label.get(r.sourceBlockId) ?? r.sourceBlockId}" -> "${label.get(r.targetBlockId) ?? r.targetBlockId}"${r.label ? ` (${r.label})` : ""}`);
    } else if (op.op === "updateBlock") {
      lines.push(`~ update ${op.id}: ${cellOf(op.changes.content ?? "")}`);
    } else lines.push(`! ${op.op}`);
  }
  return lines.join("\n");
}

export function renderAssertions(results: readonly AssertionResult[]): string {
  return [
    "| # | Assertion | Result | Detail |",
    "|---|---|---|---|",
    ...results.map((r) => `| ${r.id} | ${r.name} | ${r.status.toUpperCase()} | ${r.detail.replace(/\|/g, "/").replace(/\n/g, " ")} |`),
  ].join("\n");
}

export function renderStat(s: Stat): string {
  return s.n === 0 ? "n/a" : `${s.min} / ${s.median} / ${s.max}`;
}

export function renderUsageTable(rows: readonly UsageByType[]): string {
  return [
    "| Request type | Calls | Input min/median/max | Output (visible) | Thinking | Total |",
    "|---|---|---|---|---|---|",
    ...rows.map((r) => `| ${r.type} | ${r.input.n} | ${renderStat(r.input)} | ${renderStat(r.output)} | ${renderStat(r.thinking)} | ${renderStat(r.total)} |`),
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Quota words and file output
// ---------------------------------------------------------------------------

/** Words the plan (7.4) treats as quota leaks when the harness writes them in its own text. */
export function quotaWords(text: string): string[] {
  const found: string[] = [];
  if (/quota/i.test(text)) found.push("quota");
  if (/RESOURCE_EXHAUSTED/.test(text)) found.push("RESOURCE_EXHAUSTED");
  if (/\bremaining\b/i.test(text)) found.push("remaining");
  if (/\bper day\b/i.test(text)) found.push("per day");
  return found;
}

/** Writes a file below the run directory (sub-folders allowed), after redaction and the path guard. */
export function writeNestedArtifact(runDir: string, relative: string, text: string, ctx: RedactionContext, options: LivePathOptions): string {
  const parts = relative.split(/[\\/]/);
  if (parts.some((p) => p === "" || p === "." || p === "..")) throw new Error("Invalid artifact path.");
  const file = assertLivePath(path.join(runDir, ...parts), options);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, redact(text, ctx), "utf8");
  return file;
}

/** The update sample: put one word in front of the list item that a derived block cites (its first list source). */
export function editSourceForUpdate(doc: OmniDocument, derived: Pick<ContentBlock, "origin">): { document: OmniDocument; blockId: string } | null {
  const ref = derived.origin?.refs.find((r) => r.kind !== "title" && doc.blocks.some((b) => b.id === (r as { blockId: string }).blockId && b.type === "list"));
  if (!ref || ref.kind === "title") return null;
  // A small edit at the start of the item (it changes the term, which is what a label shows), so
  // that the matching in the update plan still finds the item with confidence.
  const addition = "Adaptive ";
  const document = structuredClone(doc);
  const block = document.blocks.find((b) => b.id === ref.blockId);
  if (!block || !Array.isArray(block.content)) return null;
  const items = block.content as string[];
  let index = ref.kind === "item" ? items.findIndex((i) => i.trim() === ref.text.trim()) : 0;
  if (index < 0) index = 0;
  items[index] = `${addition}${items[index].trimStart()}`;
  return { document, blockId: block.id };
}

// ---------------------------------------------------------------------------
// Resume: continue an existing run directory (plan, bookkeeping, report correction)
// ---------------------------------------------------------------------------

export interface PriorTotals {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  totalTokens: number;
  costUsd: number;
}

/** What usage.json keeps about one case. The detail fields exist only in files written since the resume feature. */
export interface PriorCase {
  id: string;
  status: string;
  calls: number;
  firstAttempt: boolean;
  /** Status, error name and code of an upstream error (never the message). */
  upstream?: string;
  retryError?: string;
  finalError?: string;
  failedAssertions?: AssertionResult[];
  warnings?: string[];
  manualReview?: string[];
  sheet?: string;
  gatewayEvents?: string[];
}

export interface PriorState {
  runId: string;
  stopped: string | null;
  calls: CallRecord[];
  totals: PriorTotals;
  /** Calls that reached Google, came back with an error and have no usage record. */
  failedCalls: number;
  cases: PriorCase[];
  /** Provider errors of the stage (case, class, status, name, code, calls, time). Older files: empty, see collectProviderErrors. */
  providerErrors: ProviderErrorRecord[];
  /** Approved reruns of upstream-error cases, by case id. */
  reruns: Record<string, number>;
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);
const optStr = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const strList = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : undefined);

/** Reads usage.json of an earlier segment. Returns null when it does not have the expected shape. */
export function parsePriorUsage(json: unknown): PriorState | null {
  if (!isRecord(json) || typeof json.runId !== "string" || !isRecord(json.totals) || !Array.isArray(json.calls) || !Array.isArray(json.cases)) return null;
  const t = json.totals;
  const totals: PriorTotals = {
    calls: num(t.calls),
    inputTokens: num(t.inputTokens),
    outputTokens: num(t.outputTokens),
    thinkingTokens: num(t.thinkingTokens),
    totalTokens: num(t.totalTokens),
    costUsd: num(t.costUsd),
  };
  const calls: CallRecord[] = json.calls.filter(isRecord).map((c) => {
    const reported = typeof c.reportedTotalTokens === "number" ? c.reportedTotalTokens : undefined;
    return {
      index: num(c.index),
      caseId: String(c.case ?? ""),
      type: String(c.type ?? ""),
      attempt: c.attempt === 2 ? 2 : 1,
      promptChars: num(c.promptChars),
      inputTokens: num(c.inputTokens),
      outputTokens: num(c.outputTokens),
      thinkingTokens: num(c.thinkingTokens),
      reportedTotal: reported,
      raw: {
        promptTokens: num(c.inputTokens),
        candidatesTokens: num(c.outputTokens),
        thoughtsTokens: num(c.thinkingTokens),
        ...(reported !== undefined ? { totalTokens: reported } : {}),
      },
      ms: num(c.ms),
      malformed: false,
      truncated: false,
    };
  });
  const cases: PriorCase[] = json.cases.filter(isRecord).map((c) => ({
    id: String(c.case ?? ""),
    status: String(c.status ?? "not run"),
    calls: num(c.calls),
    firstAttempt: c.firstAttempt === true,
    ...(optStr(c.upstream) ? { upstream: optStr(c.upstream) } : {}),
    ...(optStr(c.retryError) ? { retryError: optStr(c.retryError) } : {}),
    ...(optStr(c.finalError) ? { finalError: optStr(c.finalError) } : {}),
    ...(Array.isArray(c.failedAssertions) ? { failedAssertions: c.failedAssertions.filter(isRecord).map((a) => ({ id: String(a.id), name: String(a.name), status: "fail" as const, detail: String(a.detail ?? "") })) } : {}),
    ...(strList(c.warnings) ? { warnings: strList(c.warnings) } : {}),
    ...(strList(c.manualReview) ? { manualReview: strList(c.manualReview) } : {}),
    ...(optStr(c.sheet) ? { sheet: optStr(c.sheet) } : {}),
    ...(strList(c.gatewayEvents) ? { gatewayEvents: strList(c.gatewayEvents) } : {}),
  }));
  const stored = typeof json.failedCalls === "number" ? json.failedCalls : undefined;
  // Older files have no failedCalls: every call in the counter that has no record errored.
  const failedCalls = stored ?? Math.max(0, totals.calls - calls.length);
  const providerErrors: ProviderErrorRecord[] = Array.isArray(json.providerErrors)
    ? json.providerErrors.filter(isRecord).map((e) => ({
        caseId: String(e.case ?? ""),
        errorClass: String(e.errorClass ?? "unexpected response"),
        status: typeof e.status === "number" ? e.status : null,
        name: typeof e.name === "string" ? e.name : null,
        code: typeof e.code === "string" ? e.code : null,
        calls: num(e.calls),
        at: typeof e.at === "string" ? e.at : null,
      }))
    : [];
  const reruns: Record<string, number> = {};
  if (isRecord(json.reruns)) for (const [k, v] of Object.entries(json.reruns)) if (num(v) > 0) reruns[k] = num(v);
  return { runId: json.runId, stopped: typeof json.stopped === "string" ? json.stopped : null, calls, totals, failedCalls, cases, providerErrors, reruns };
}

/**
 * A case that must not be repeated: accepted, or failed after both attempts on validation. A failed case that
 * stopped on an upstream error (recorded, or with fewer than two calls in an older file) is not concluded.
 */
export function isConcluded(c: PriorCase | undefined): boolean {
  if (!c) return false;
  if (c.status === "accepted") return true;
  return c.status === "failed" && c.calls >= 2 && !c.upstream;
}

export const MAX_CALLS_PER_CASE = 2;

export interface ResumePlan {
  /** Cases that would run, in order, each with at most MAX_CALLS_PER_CASE calls. */
  run: string[];
  skipped: { id: string; reason: string }[];
  /** Cases that ended in an upstream error. They do not run without an explicit approval (--rerun-upstream <case>). */
  needsApproval: string[];
  /** Cases in `run` that are approved reruns of an upstream error. */
  reruns: string[];
  maxCalls: number;
  used: PriorTotals;
  left: { stageCalls: number; runCalls: number; stageTokens: number; runTokens: number; stageCostUsd: number; runCostUsd: number };
  /** False when the worst case needs more calls than the stage cap leaves. The cap is still enforced call by call. */
  fitsStageCap: boolean;
}

const ZERO_TOTALS: PriorTotals = { calls: 0, inputTokens: 0, outputTokens: 0, thinkingTokens: 0, totalTokens: 0, costUsd: 0 };

/** No network. Decides which cases a (resumed) run would make calls for. `from` forces that case and skips every earlier one. */
export function planResume(cases: readonly CaseSpec[], prior: PriorState | null, limits: RunLimits, opts: { from?: string; approveRerun?: readonly string[] } = {}): ResumePlan {
  const ids = cases.map((c) => c.id);
  if (opts.from !== undefined && !ids.includes(opts.from)) throw new Error("Unknown case for --from.");
  const fromIndex = opts.from === undefined ? -1 : ids.indexOf(opts.from);
  const byId = new Map((prior?.cases ?? []).map((c) => [c.id, c]));
  const approved = new Set(opts.approveRerun ?? []);
  for (const id of approved) {
    if (!ids.includes(id)) throw new Error("Unknown case for --rerun-upstream.");
    if (!isUpstreamStop(byId.get(id))) throw new Error("Not an upstream-error case: --rerun-upstream applies only to a case that ended in an upstream error.");
  }
  const run: string[] = [];
  const skipped: { id: string; reason: string }[] = [];
  const needsApproval: string[] = [];
  const reruns: string[] = [];
  cases.forEach((c, i) => {
    const p = byId.get(c.id);
    if (i < fromIndex) skipped.push({ id: c.id, reason: "before --from" });
    else if (isUpstreamStop(p)) {
      // An upstream error is never retried on its own. It runs once per explicit approval.
      if (approved.has(c.id)) {
        run.push(c.id);
        reruns.push(c.id);
      } else {
        needsApproval.push(c.id);
        skipped.push({ id: c.id, reason: `upstream error, needs explicit approval (--rerun-upstream ${c.id})` });
      }
    } else if (i === fromIndex) run.push(c.id);
    else if (p?.status === "accepted") skipped.push({ id: c.id, reason: "accepted (kept)" });
    else if (isConcluded(p)) skipped.push({ id: c.id, reason: "failed after both attempts (kept as failed, not repeated)" });
    else run.push(c.id);
  });
  const used = prior?.totals ?? ZERO_TOTALS;
  const left = {
    stageCalls: Math.max(0, limits.stageCalls - used.calls),
    runCalls: Math.max(0, limits.runCalls - used.calls),
    stageTokens: Math.max(0, limits.stageTokens - used.totalTokens),
    runTokens: Math.max(0, limits.runTokens - used.totalTokens),
    stageCostUsd: Math.max(0, limits.stageCostUsd - used.costUsd),
    runCostUsd: Math.max(0, limits.runCostUsd - used.costUsd),
  };
  const maxCalls = run.length * MAX_CALLS_PER_CASE;
  return { run, skipped, needsApproval, reruns, maxCalls, used, left, fitsStageCap: maxCalls <= Math.min(left.stageCalls, left.runCalls) };
}

// ---------------------------------------------------------------------------
// Estimate for a plan, from the per-type usage measured in usage.json
// ---------------------------------------------------------------------------

export interface CaseEstimate {
  id: string;
  type: string;
  /** False when no call of this type was measured: the statistics of all measured calls are used. */
  measured: boolean;
  expectedCalls: number;
  maxCalls: number;
  expectedTokens: number;
  maxTokens: number;
  expectedUsd: number;
  maxUsd: number;
}

export interface PlanEstimate {
  /** Validation retries per first attempt that reached validation, measured. */
  retryRate: number;
  perCase: CaseEstimate[];
  minCalls: number;
  expectedCalls: number;
  maxCalls: number;
  expectedTokens: number;
  maxTokens: number;
  expectedUsd: number;
  maxUsd: number;
}

const costOf = (input: number, output: number, price = OFFICIAL_PRICE): number => (input * price.inputUsdPerMillion + output * price.outputUsdPerMillion) / 1_000_000;

/**
 * Expected: the measured median of one call of the type, times 1 + the measured retry rate.
 * Worst case: the measured maximum of the type (input and output both), two calls per case.
 */
export function estimatePlan(plan: Pick<ResumePlan, "run">, cases: readonly CaseSpec[], calls: readonly CallRecord[]): PlanEstimate {
  const byType = new Map(usageByType(calls).map((r) => [r.type, r]));
  const all = byType.get("all calls");
  const firsts = calls.filter((c) => c.attempt === 1).length;
  const retries = calls.filter((c) => c.attempt === 2).length;
  const retryRate = firsts === 0 ? 0 : retries / firsts;
  const perCase: CaseEstimate[] = plan.run.map((id) => {
    const spec = cases.find((c) => c.id === id);
    const type = spec ? typeOfCase(spec) : "unknown";
    const own = byType.get(type);
    const row = own ?? all;
    const measured = !!own;
    const out = (r: UsageByType | undefined, pick: "median" | "max"): number => (r ? r.output[pick] + r.thinking[pick] : 0);
    const inMed = row?.input.median ?? 0;
    const outMed = out(row, "median");
    const inMax = row?.input.max ?? 0;
    const outMax = out(row, "max");
    const expectedCalls = 1 + retryRate;
    return {
      id,
      type,
      measured,
      expectedCalls,
      maxCalls: MAX_CALLS_PER_CASE,
      expectedTokens: Math.round((inMed + outMed) * expectedCalls),
      maxTokens: (inMax + outMax) * MAX_CALLS_PER_CASE,
      expectedUsd: costOf(inMed, outMed) * expectedCalls,
      maxUsd: costOf(inMax, outMax) * MAX_CALLS_PER_CASE,
    };
  });
  const sum = (f: (c: CaseEstimate) => number): number => perCase.reduce((s, c) => s + f(c), 0);
  return {
    retryRate,
    perCase,
    minCalls: perCase.length,
    expectedCalls: sum((c) => c.expectedCalls),
    maxCalls: sum((c) => c.maxCalls),
    expectedTokens: sum((c) => c.expectedTokens),
    maxTokens: sum((c) => c.maxTokens),
    expectedUsd: sum((c) => c.expectedUsd),
    maxUsd: sum((c) => c.maxUsd),
  };
}

export function renderPlan(plan: ResumePlan, runId: string | null, limits: RunLimits, prior = T511_PRIOR, estimate?: PlanEstimate): string[] {
  const lines = [
    `plan (no network, nothing written): ${runId ? `resume of run ${runId}` : "new run"}`,
    `already used in this stage: ${plan.used.calls} call(s) (errored calls included), ${plan.used.totalTokens} tokens, ${plan.used.costUsd.toFixed(6)} USD`,
    `stage cap ${limits.stageCalls} calls: ${plan.left.stageCalls} left. Cumulative cap 90 calls with the preflight (${prior.calls} used there): ${plan.left.runCalls} left.`,
    `token caps: stage ${limits.stageTokens}, ${plan.left.stageTokens} left; cumulative 1,000,000, ${plan.left.runTokens} left. Cost caps: stage ${limits.stageCostUsd} USD, ${plan.left.stageCostUsd.toFixed(4)} left; cumulative 1.50 USD, ${plan.left.runCostUsd.toFixed(4)} left.`,
    `cases that would run (${plan.run.length}), at most ${MAX_CALLS_PER_CASE} calls each (one attempt, one validation retry):`,
    ...plan.run.map((id, i) => `  ${i + 1}. ${id}${plan.reruns.includes(id) ? "  [RERUN of an upstream error, explicitly approved, once]" : ""}`),
    ...(plan.needsApproval.length > 0
      ? [
          `upstream error, needs explicit approval, NOT run (${plan.needsApproval.length}):`,
          ...plan.needsApproval.map((id) => `  ! ${id}: add --rerun-upstream ${id} to run it once`),
        ]
      : []),
    `cases skipped (${plan.skipped.length}):`,
    ...plan.skipped.map((s) => `  - ${s.id}: ${s.reason}`),
    `maximum calls if every case needs its retry: ${plan.maxCalls}`,
    plan.fitsStageCap
      ? "this fits inside the call caps."
      : `the worst case (${plan.maxCalls}) is more than the caps leave (${Math.min(plan.left.stageCalls, plan.left.runCalls)}); the run would stop at the cap before the last call, never past it.`,
  ];
  if (estimate) {
    const cumCalls = prior.calls + plan.used.calls;
    const cumTokens = prior.tokens + plan.used.totalTokens;
    const cumUsd = prior.costUsd + plan.used.costUsd;
    lines.push(
      "",
      "budget now (used of cap):",
      `  stage calls ${plan.used.calls} of ${limits.stageCalls} (${plan.left.stageCalls} left); cumulative calls ${cumCalls} of 90 (${plan.left.runCalls} left)`,
      `  stage tokens ${plan.used.totalTokens} of ${limits.stageTokens}; cumulative tokens ${cumTokens} of 1000000`,
      `  stage spend ${plan.used.costUsd.toFixed(6)} of ${limits.stageCostUsd} USD; cumulative spend ${cumUsd.toFixed(6)} of 1.50 USD`,
      "",
      `estimate for the ${plan.run.length} case(s) above, from the per-type usage measured in usage.json (measured retry rate ${estimate.retryRate.toFixed(2)} per first attempt):`,
      "  case | type | calls expected / max | tokens expected / max | USD expected / max",
      ...estimate.perCase.map(
        (c) =>
          `  ${c.id} | ${c.type}${c.measured ? "" : " (no measured call: median and max of all measured calls)"} | ${c.expectedCalls.toFixed(2)} / ${c.maxCalls} | ${c.expectedTokens} / ${c.maxTokens} | ${c.expectedUsd.toFixed(4)} / ${c.maxUsd.toFixed(4)}`,
      ),
      `  expected total: ${estimate.expectedCalls.toFixed(1)} calls (minimum ${estimate.minCalls}), about ${estimate.expectedTokens} tokens, about ${estimate.expectedUsd.toFixed(4)} USD`,
      `  worst case (maximum per type, two calls per case): ${estimate.maxCalls} calls, ${estimate.maxTokens} tokens, ${estimate.maxUsd.toFixed(4)} USD`,
      "after the worst case (used + worst, of cap):",
      `  stage calls ${plan.used.calls + estimate.maxCalls} of ${limits.stageCalls}; cumulative calls ${cumCalls + estimate.maxCalls} of 90`,
      `  stage tokens ${plan.used.totalTokens + estimate.maxTokens} of ${limits.stageTokens}; cumulative tokens ${cumTokens + estimate.maxTokens} of 1000000`,
      `  stage spend ${(plan.used.costUsd + estimate.maxUsd).toFixed(4)} of ${limits.stageCostUsd} USD; cumulative spend ${(cumUsd + estimate.maxUsd).toFixed(4)} of 1.50 USD`,
    );
  }
  return lines;
}

/** Replaces the "Ledger verification" section of a report with a new check and appends a correction note. */
export function replaceLedgerSection(report: string, check: LedgerCheck, note: string): string {
  const start = report.indexOf("## Ledger verification");
  if (start < 0) throw new Error("The report has no ledger section.");
  const next = report.indexOf("\n## ", start + 5);
  const section = ["## Ledger verification", "", `Result: ${check.ok ? "MATCH" : "MISMATCH"}`, "", ...check.lines.map((l) => `- ${l}`), ""].join("\n");
  const head = report.slice(0, start);
  const tail = next < 0 ? "" : report.slice(next + 1);
  return `${head}${section}\n${tail}`.trimEnd() + `\n\n${note}\n`;
}

// ---------------------------------------------------------------------------
// Stages (T5.12 first run, T11.3 repeat) and the comparison with an earlier run
// ---------------------------------------------------------------------------

export interface StagePrior {
  calls: number;
  tokens: number;
  costUsd: number;
}

export interface StageConfig {
  /** Stage name, as given to `--stage`. */
  name: string;
  /** Use of every earlier stage (preflight, earlier stages, browser run): the cumulative baseline the caps count from. */
  prior: StagePrior;
  /** An earlier run to compare with, or null. */
  baselineRunId: string | null;
  /** Stage caps when they differ from the default (36 calls, 420,000 tokens, 0.33 USD). */
  caps?: StagePrior;
  /** The stage runs only the cases named with `--only`, and refuses to run without it. */
  requiresOnly?: boolean;
}

/** T5.12 and the T5.13 browser run (6 calls) are in the T11.3 baseline: 32 calls, 272,992 tokens, 0.176810 USD. */
export const T113_PRIOR: StagePrior = { calls: 32, tokens: 272_992, costUsd: 0.17681 };
/** The T5.12 run that T11.3 is compared with. */
export const T512_RUN_ID = "20261126-151027-5148f";

/** Cumulative use after the two T11.3 live runs: 53 calls, 461,608 tokens, 0.282549 USD. */
export const T113_FIX_PRIOR: StagePrior = { calls: 53, tokens: 461_608, costUsd: 0.282549 };

/** Cumulative use after the T11.3-fix run: 56 calls, 493,485 tokens, 0.309648 USD. */
export const T113_REG_PRIOR: StagePrior = { calls: 56, tokens: 493_485, costUsd: 0.309648 };

export const STAGES: Readonly<Record<string, StageConfig>> = {
  "T11.3-reg": { name: "T11.3-reg", prior: T113_REG_PRIOR, baselineRunId: null, caps: { calls: 6, tokens: 70_000, costUsd: 0.06 }, requiresOnly: true },
  "T11.3-fix": { name: "T11.3-fix", prior: T113_FIX_PRIOR, baselineRunId: null, caps: { calls: 4, tokens: 45_000, costUsd: 0.04 }, requiresOnly: true },
  "T5.12": { name: "T5.12", prior: T511_PRIOR, baselineRunId: null },
  "T11.3": { name: "T11.3", prior: T113_PRIOR, baselineRunId: T512_RUN_ID },
};

/** Stage caps are the same for both stages (36 calls, 420,000 tokens, 0.33 USD). Unknown stage names are refused. */
export function stageConfig(name: string | undefined): StageConfig {
  const key = name ?? "T5.12";
  const cfg = STAGES[key];
  if (!cfg) throw new Error("Unknown stage. Known stages: " + Object.keys(STAGES).join(", ") + ".");
  return cfg;
}

export interface CaseTokens {
  calls: number;
  tokens: number;
}

export type CaseResult = "accepted first attempt" | "accepted after retry" | "failed validation" | "provider error" | "not run";

export function caseResultOf(c: PriorCase | undefined): CaseResult {
  if (!c || c.status === "not run" || c.status === "refused before call") return "not run";
  if (c.status === "accepted") return c.calls === 1 ? "accepted first attempt" : "accepted after retry";
  return c.upstream ? "provider error" : "failed validation";
}

function tokensOf(state: PriorState, caseId: string): CaseTokens {
  const mine = state.calls.filter((k) => k.caseId === caseId);
  return { calls: mine.length, tokens: mine.reduce((s, k) => s + k.inputTokens + k.outputTokens + k.thinkingTokens, 0) };
}

const acceptanceItems = (s: PriorState): AcceptanceInput[] =>
  buildCases().map((spec) => {
    const c = s.cases.find((x) => x.id === spec.id);
    return {
      caseId: spec.id,
      kind: spec.kind,
      accepted: c?.status === "accepted",
      calls: c?.calls ?? 0,
      upstreamError: c?.status !== "accepted" && !!c?.upstream,
      notRun: !c || c.status === "not run" || c.status === "refused before call",
    };
  });

/**
 * The comparison section: per case, then the plan's rule that the repeat is not worse than the earlier run
 * by more than one call on acceptance and on non-quality failures (provider errors, cases not run).
 */
export function renderComparison(current: PriorState, baseline: PriorState, currentLabel: string, baselineLabel: string): string[] {
  const cases = buildCases();
  const names = (c: PriorCase | undefined): string => (c?.failedAssertions ?? []).map((a) => a.id).join(", ") || "none";
  const rows = cases.map((spec) => {
    const a = baseline.cases.find((x) => x.id === spec.id);
    const b = current.cases.find((x) => x.id === spec.id);
    const ta = tokensOf(baseline, spec.id);
    const tb = tokensOf(current, spec.id);
    return `| ${spec.id} | ${caseResultOf(a)} | ${caseResultOf(b)} | ${names(a)} | ${names(b)} | ${ta.tokens} (${ta.calls}) | ${tb.tokens} (${tb.calls}) |`;
  });
  const accA = acceptance(acceptanceItems(baseline));
  const accB = acceptance(acceptanceItems(current));
  const nonQuality = (s: PriorState): number => buildCases().filter((spec) => ["provider error", "not run"].includes(caseResultOf(s.cases.find((x) => x.id === spec.id)))).length;
  const nqA = nonQuality(baseline);
  const nqB = nonQuality(current);
  const rule = (label: string, worse: number): string => `${worse > 1 ? "RULE BROKEN" : "within the rule"} (${label}, worse by ${Math.max(0, worse)})`;
  const hFails = (s: PriorState): number => s.cases.reduce((n, c) => n + (c.failedAssertions?.length ?? 0), 0);
  return [
    `Comparison of ${currentLabel} with ${baselineLabel} (run ${baseline.runId}). Rule from the plan: ${currentLabel} must not be worse than ${baselineLabel} by more than 1 call on acceptance and on non-quality failures.`,
    "",
    `| Case | ${baselineLabel} outcome | ${currentLabel} outcome | ${baselineLabel} failed H | ${currentLabel} failed H | ${baselineLabel} tokens (calls) | ${currentLabel} tokens (calls) |`,
    "|---|---|---|---|---|---|---|",
    ...rows,
    "",
    "| Measure | " + baselineLabel + " | " + currentLabel + " | Rule |",
    "|---|---|---|---|",
    `| Accepted on the first attempt (of 15) | ${accA.firstAttempt} | ${accB.firstAttempt} | ${rule("first attempt", accA.firstAttempt - accB.firstAttempt)} |`,
    `| Accepted after the retry (of 15) | ${accA.afterRetry} | ${accB.afterRetry} | ${rule("after retry", accA.afterRetry - accB.afterRetry)} |`,
    `| Non-quality failures (provider errors and cases not run) | ${nqA} | ${nqB} | ${rule("non-quality failures", nqB - nqA)} |`,
    `| Failed hard assertions (all cases) | ${hFails(baseline)} | ${hFails(current)} | informational |`,
    `| Provider calls | ${baseline.totals.calls} | ${current.totals.calls} | informational |`,
    `| Tokens | ${baseline.totals.totalTokens} | ${current.totals.totalTokens} | informational |`,
    `| Cost (USD) | ${baseline.totals.costUsd.toFixed(6)} | ${current.totals.costUsd.toFixed(6)} | informational |`,
  ];
}
