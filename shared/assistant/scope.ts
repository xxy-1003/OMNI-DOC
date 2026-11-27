import type { OmniDocument } from "../document/types";
import { MIN_EXPANSION_QUOTE_LENGTH } from "./changeSet";
import type { ChangeSet, ScopeExpansion, ViewId } from "./changeSet";
import { blockTexts } from "./coverage";

export type ScopeViolation = { opIndex: number; op: string; id?: string; rule: string };
export type ScopeResult = { ok: true } | { ok: false; violations: ScopeViolation[] };

/**
 * Checks that a Change_Set only touches the selected Blocks (see design, "Shared: scope
 * validation"). Pure. Returns every violation.
 */
export function validateSelectedScope(
  changeSet: ChangeSet,
  document: OmniDocument,
  resultingDocument: OmniDocument,
  selectedIds: readonly string[],
  // The linking rules accept both relationship chains and adjacency in every View.
  _view: ViewId,
): ScopeResult {
  void _view;
  const ops = changeSet.operations;
  if (selectedIds.length === 0 || ops.length === 0) return { ok: true };

  const selected = new Set(selectedIds);
  const addedBlockIds = new Set<string>();
  for (const op of ops) if (op.op === "addBlock") addedBlockIds.add(op.block.id);

  const relById = new Map(document.relationships.map((r) => [r.id, r]));
  const violations: ScopeViolation[] = [];

  // Undirected adjacency over relationships added by this Change_Set.
  const addedLinks = new Map<string, Set<string>>();
  const link = (a: string, b: string) => {
    if (!addedLinks.has(a)) addedLinks.set(a, new Set());
    addedLinks.get(a)!.add(b);
  };
  for (const op of ops) {
    if (op.op !== "addRelationship") continue;
    link(op.relationship.sourceBlockId, op.relationship.targetBlockId);
    link(op.relationship.targetBlockId, op.relationship.sourceBlockId);
  }

  // Fixpoint: an added Block is linked via an added relationship chain or by adjacency.
  const linked = new Set<string>();
  const resultIds = resultingDocument.blocks.map((b) => b.id);
  const isAnchor = (id: string) => selected.has(id) || linked.has(id);
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of addedBlockIds) {
      if (linked.has(id)) continue;
      let ok = false;
      for (const n of addedLinks.get(id) ?? []) {
        if (isAnchor(n)) {
          ok = true;
          break;
        }
      }
      if (!ok) {
        const i = resultIds.indexOf(id);
        if (i >= 0) {
          ok =
            (i > 0 && isAnchor(resultIds[i - 1])) ||
            (i < resultIds.length - 1 && isAnchor(resultIds[i + 1]));
        }
      }
      if (ok) {
        linked.add(id);
        changed = true;
      }
    }
  }

  ops.forEach((op, opIndex) => {
    const fail = (rule: string, id?: string) =>
      violations.push({ opIndex, op: op.op, ...(id !== undefined ? { id } : {}), rule });
    switch (op.op) {
      case "updateBlock":
      case "deleteBlock":
      case "moveBlock":
        if (!selected.has(op.id)) fail("scope.block-target", op.id);
        break;
      case "updateRelationship":
      case "deleteRelationship": {
        const rel = relById.get(op.id);
        const source = rel?.sourceBlockId ?? op.expected.sourceBlockId;
        const target = rel?.targetBlockId ?? op.expected.targetBlockId;
        if (!selected.has(source) && !selected.has(target)) {
          fail("scope.relationship-endpoint", op.id);
        }
        break;
      }
      case "addRelationship": {
        const { sourceBlockId: s, targetBlockId: t } = op.relationship;
        const ok = selected.has(s) || selected.has(t) || addedBlockIds.has(s) || addedBlockIds.has(t);
        if (!ok) fail("scope.relationship-add", op.relationship.id);
        break;
      }
      case "addBlock":
        if (!linked.has(op.block.id)) fail("scope.add-linked", op.block.id);
        break;
      case "setTitle":
        fail("scope.title");
        break;
    }
  });

  return violations.length === 0 ? { ok: true } : { ok: false, violations };
}

export function normalizeForQuote(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
}

export type QuoteCheck =
  | { ok: true }
  | { ok: false; reason: "too-short" | "no-letter-or-digit" | "not-in-message" | "selection-only" };

export function checkExpansionQuote(
  quote: string,
  currentMessage: string,
  selectedBlocks: { id: string; texts: string[] }[],
): QuoteCheck {
  const q = normalizeForQuote(quote);
  if (q.length < MIN_EXPANSION_QUOTE_LENGTH) return { ok: false, reason: "too-short" };
  if (!/[\p{L}\p{N}]/u.test(q)) return { ok: false, reason: "no-letter-or-digit" };
  if (!normalizeForQuote(currentMessage).includes(q)) {
    return { ok: false, reason: "not-in-message" };
  }
  for (const block of selectedBlocks) {
    if (q === normalizeForQuote(block.id)) return { ok: false, reason: "selection-only" };
    for (const text of block.texts) {
      if (normalizeForQuote(text).includes(q)) return { ok: false, reason: "selection-only" };
    }
  }
  return { ok: true };
}

export type ScopeDecision =
  | { ok: true; expansionUsed: ScopeExpansion | null }
  | {
      ok: false;
      reason:
        | "expansion-missing"
        | "targets-invalid"
        | "quote-invalid"
        | "quote-not-in-message"
        | "not-covered";
      quoteReason?: "too-short" | "no-letter-or-digit" | "selection-only";
      violations: ScopeViolation[];
    };

export function evaluateScope(input: {
  changeSet: ChangeSet;
  document: OmniDocument;
  resultingDocument: OmniDocument;
  selectedIds: readonly string[];
  view: ViewId;
  message: string;
  expansion?: ScopeExpansion;
}): ScopeDecision {
  const { changeSet, document, resultingDocument, selectedIds, view, message, expansion } = input;
  if (selectedIds.length === 0 || changeSet.operations.length === 0) {
    return { ok: true, expansionUsed: null };
  }
  const first = validateSelectedScope(changeSet, document, resultingDocument, selectedIds, view);
  if (first.ok) return { ok: true, expansionUsed: null };
  const violations = first.violations;
  if (!expansion) return { ok: false, reason: "expansion-missing", violations };

  const blockIds = new Set(document.blocks.map((b) => b.id));
  const targets = expansion.targets;
  if (new Set(targets).size !== targets.length || targets.some((t) => !blockIds.has(t))) {
    return { ok: false, reason: "targets-invalid", violations };
  }

  const selectedSet = new Set(selectedIds);
  const selectedBlocks = document.blocks
    .filter((b) => selectedSet.has(b.id))
    .map((b) => ({ id: b.id, texts: blockTexts(b) }));
  const quote = checkExpansionQuote(expansion.userRequestQuote, message, selectedBlocks);
  if (!quote.ok) {
    if (quote.reason === "not-in-message") {
      return { ok: false, reason: "quote-not-in-message", violations };
    }
    return { ok: false, reason: "quote-invalid", quoteReason: quote.reason, violations };
  }

  const widened = [...new Set([...selectedIds, ...targets])];
  const second = validateSelectedScope(changeSet, document, resultingDocument, widened, view);
  if (second.ok) return { ok: true, expansionUsed: expansion };
  return { ok: false, reason: "not-covered", violations: second.violations };
}
