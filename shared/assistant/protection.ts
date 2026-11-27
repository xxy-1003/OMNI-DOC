/**
 * Protection of original Text content (shared by the server pipeline and the client).
 *
 * Pure functions. They answer three questions about a Change_Set:
 *   1. Which original ("source") blocks would it change, move, retype or delete?
 *   2. Is the change allowed for the view the request is about?
 *   3. Which views may the request target (the active view, plus any view the message names)?
 *
 * Source blocks are the Text view's blocks: heading, paragraph and list. The document
 * title also counts as source content.
 *
 * The type-to-view mapping lives in shared/document/ownership.ts. It is re-exported here so
 * existing imports keep working.
 */
import type { ContentBlock, OmniDocument } from "../document/types";
import { SOURCE_BLOCK_TYPES, isSourceBlock, isSourceType, ownerOf } from "../document/ownership";
import type { ChangeSet, ViewId } from "./changeSet";

export { SOURCE_BLOCK_TYPES, isSourceBlock, isSourceType };

/** The view that owns a block type. */
export const ownerOfType = (type: ContentBlock["type"]): ViewId => ownerOf(type);

// ---------------------------------------------------------------------------
// Which views may a request target?
// ---------------------------------------------------------------------------

const VIEW_PATTERNS: Record<ViewId, RegExp> = {
  mindmap: /\bmind[\s-]?maps?\b|\bmind[\s-]?mapping\b/i,
  flowchart: /\bflow[\s-]?charts?\b|\bflow diagrams?\b|\bprocess (?:diagram|map)s?\b/i,
  grid: /\b(?:grids?|spreadsheets?|tables?|sheets?)\b/i,
  text: /\b(?:in|to|into|as|for)\s+(?:the\s+)?text(?:\s+(?:view|mode))?\b|\btext\s+(?:view|mode)\b|\bplain text\b|\bprose\b/i,
};

/** Views the message names, other than the active one. */
export function namedViews(message: string, activeView: ViewId): ViewId[] {
  return (Object.keys(VIEW_PATTERNS) as ViewId[]).filter((v) => v !== activeView && VIEW_PATTERNS[v].test(message));
}

/**
 * The views a response may target: the active view, plus any other view the user's
 * message names. The server decides this from the request; the model's own claim is
 * only accepted if it is in this set.
 */
export function allowedTargetViews(message: string, activeView: ViewId): Set<ViewId> {
  return new Set<ViewId>([activeView, ...namedViews(message, activeView)]);
}

// ---------------------------------------------------------------------------
// What does a Change_Set do to original content?
// ---------------------------------------------------------------------------

export type SourceTouch =
  | { kind: "deleted"; id: string }
  | { kind: "updated"; id: string }
  | { kind: "retyped"; id: string }
  | { kind: "moved"; id: string }
  | { kind: "title" };

function contentChanged(change: Record<string, unknown>, block: ContentBlock): boolean {
  for (const key of ["type", "content", "level", "ordered"] as const) {
    if (!(key in change)) continue;
    if (JSON.stringify(change[key]) !== JSON.stringify(block[key])) return true;
  }
  return false;
}

/** Every operation that deletes, edits, retypes or moves an original block, or renames the document. */
export function collectSourceTouches(changeSet: ChangeSet, document: Pick<OmniDocument, "blocks">): SourceTouch[] {
  const blocks = new Map(document.blocks.map((b) => [b.id, b]));
  const touches: SourceTouch[] = [];
  for (const op of changeSet.operations) {
    switch (op.op) {
      case "deleteBlock": {
        const block = blocks.get(op.id);
        // Fall back to the snapshot the operation carries when the block is not in `document`.
        if ((block && isSourceBlock(block)) || (!block && isSourceType(op.expected.type))) {
          touches.push({ kind: "deleted", id: op.id });
        }
        break;
      }
      case "updateBlock": {
        const block = blocks.get(op.id);
        if (!block || !isSourceBlock(block)) break;
        if (!contentChanged(op.changes as Record<string, unknown>, block)) break;
        const newType = op.changes.type;
        touches.push({ kind: newType !== undefined && newType !== block.type && !isSourceType(newType) ? "retyped" : "updated", id: op.id });
        break;
      }
      case "moveBlock": {
        const block = blocks.get(op.id);
        if (block && isSourceBlock(block)) touches.push({ kind: "moved", id: op.id });
        break;
      }
      case "setTitle":
        touches.push({ kind: "title" });
        break;
      default:
        break;
    }
  }
  return touches;
}

/** True when the Change_Set only adds blocks and relationships. */
export function isAdditiveOnly(changeSet: ChangeSet): boolean {
  return changeSet.operations.every((op) => op.op === "addBlock" || op.op === "addRelationship");
}

/** Short plain-language lines about what a Change_Set does to original content. */
export function describeSourceTouches(touches: readonly SourceTouch[]): string[] {
  const count = (kind: SourceTouch["kind"]) => touches.filter((t) => t.kind === kind).length;
  const plural = (n: number) => `${n} original text block${n === 1 ? "" : "s"}`;
  const lines: string[] = [];
  if (count("deleted")) lines.push(`Deletes ${plural(count("deleted"))}.`);
  if (count("updated")) lines.push(`Rewrites ${plural(count("updated"))}.`);
  if (count("retyped")) lines.push(`Turns ${plural(count("retyped"))} into a different kind of block.`);
  if (count("moved")) lines.push(`Reorders ${plural(count("moved"))}.`);
  if (count("title")) lines.push("Changes the document title.");
  return lines;
}

// ---------------------------------------------------------------------------
// The rules
// ---------------------------------------------------------------------------

export type ProtectionIntent = "generate" | "edit" | "explain" | "convert" | "extract" | "update";

export interface ProtectionInput {
  changeSet: ChangeSet;
  /** The document the request was made against (before the change). */
  document: Pick<OmniDocument, "blocks">;
  intent: ProtectionIntent | undefined;
  /** The view the response is for. */
  targetView: ViewId;
  /** The view the user was in when sending. */
  activeView: ViewId;
  /** The user's message, used to see whether it names another view. */
  message: string;
  selectedIds: readonly string[];
}

export type ProtectionResult =
  | { ok: true; touches: SourceTouch[]; warnings: string[] }
  | { ok: false; violations: string[]; touches: SourceTouch[] };

/**
 * Rule P1 (additive only): converting, extracting, or generating for a view other than
 *   Text, or for a view other than the one the user is in, may only add blocks and
 *   relationships. Any update, delete or move is rejected.
 * Rule P2 (original text): original blocks (and the title) may be changed or deleted only when
 *   the response targets Text and the message does not ask about another view, or when the user
 *   selected exactly those blocks. Anything else is rejected.
 * Changes that pass are still shown to the user as a Proposal and need explicit approval.
 */
export function validateSourceProtection(input: ProtectionInput): ProtectionResult {
  const { changeSet, document, intent, targetView, activeView, message, selectedIds } = input;
  const touches = collectSourceTouches(changeSet, document);
  const violations: string[] = [];

  const additiveOnly =
    intent === "convert" ||
    intent === "extract" ||
    (intent === "generate" && targetView !== "text") ||
    targetView !== activeView;
  if (additiveOnly && !isAdditiveOnly(changeSet)) {
    const offending = changeSet.operations.filter((op) => op.op !== "addBlock" && op.op !== "addRelationship");
    const kinds = [...new Set(offending.map((op) => op.op))].join(", ");
    violations.push(
      `Converting or generating content for another view may only add new blocks and relationships, ` +
        `but the output also uses: ${kinds}. Leave every existing block unchanged and add new blocks instead.`
    );
  }

  const freeTextEdit = targetView === "text" && namedViews(message, activeView).length === 0;
  if (!freeTextEdit && !additiveOnly) {
    const selected = new Set(selectedIds);
    const unselected = touches.filter((t) => t.kind !== "title" && !selected.has(t.id));
    if (unselected.length > 0) {
      const ids = [...new Set(unselected.map((t) => (t as { id: string }).id))].join(", ");
      violations.push(
        `The output changes or deletes original text blocks (${ids}) that the user did not select, ` +
          `outside a Text edit. Keep original text unchanged unless the user selected it.`
      );
    }
    if (touches.some((t) => t.kind === "title")) {
      violations.push("The output changes the document title, which is only allowed for an edit of the Text itself.");
    }
  }

  if (violations.length > 0) return { ok: false, violations, touches };
  return { ok: true, touches, warnings: describeSourceTouches(touches) };
}
