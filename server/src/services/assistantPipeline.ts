/**
 * Assistant pipeline for POST /api/ai/chat.
 *
 * Calls the provider, validates the output (JSON, schema, hydration, id remap, simulated
 * apply, mode conformance) and retries the provider exactly once on a validation failure.
 * Never writes to disk and never logs the API key or Document content.
 *
 * When a selection is present, the scope check (evaluateScope) runs last and a failed
 * decision is a validation failure.
 */

import { randomUUID } from "node:crypto";
import type {
  ChangeSet,
  ChatRequest,
  ModelOperation,
  ModelResponse,
  Operation,
  ScopeExpansion,
} from "../../../shared/assistant/changeSet";
import { ModelResponseSchema } from "../../../shared/assistant/changeSet";
import type { Intent, ViewId } from "../../../shared/assistant/changeSet";
import { validateModeConformance } from "../../../shared/assistant/conformance";
import { validateOwnership } from "../../../shared/assistant/ownershipRules";
import { describeOriginIssue, findOriginIssuesForOperations } from "../../../shared/document/provenance";
import { describeCrossOwnerRelationship, findCrossOwnerRelationships } from "../../../shared/document/relationshipRules";
import { allowedTargetViews, validateSourceProtection } from "../../../shared/assistant/protection";
import { evaluateScope } from "../../../shared/assistant/scope";
import type { OmniDocument } from "../../../src/core/document/types";
import { applyChangeSet } from "../../../src/core/document/changeSet";
import { FRIENDLY_MESSAGES } from "../gateway/aiGateway";
import { GATEWAY_CODES, GATEWAY_STATUS, mapGatewayError } from "../gateway/friendlyErrors";
import { ProviderError, type AIProvider } from "./aiProvider";
import { buildChatPrompt } from "./assistantPrompt";
import {
  findUnrequestedDerivedUpdates,
  prepareUpdate,
  resolveSources,
  validateDerived,
  validateUpdateResponse,
  type CitedTexts,
} from "./extractionValidators";
import type { AiUpdatePlan } from "../../../src/core/views/sync";
import { validateSceneScript } from "./sceneScript";
import { MAX_ORIGIN_REFS } from "../../../shared/document/schema";
import { stripBlockMarkdown } from "../../../shared/assistant/extractHelpers";
import { warnKeyTerms, type CitedSource } from "../../../shared/assistant/keyTerms";

export const DEFAULT_DEADLINE_MS = 60000;
export const CROSS_OWNER_CODE = "cross-owner-relationship";
const VIEW_LABEL: Record<ViewId, string> = { text: "Text", grid: "Grid", mindmap: "Mind Map", flowchart: "Flowchart" };

export type PipelineStage = "request-validation" | "provider-call" | "output-validation";

export interface PipelineLogEntry {
  type: string;
  stage: PipelineStage;
  ts: string;
  /**
   * Sandbox only, opt-in (OMNI_SANDBOX=1 and OMNI_LOG_VALIDATION_DETAIL=1): the validation message of a
   * failed attempt. It can quote document text, so it is never logged outside the sandbox.
   */
  detail?: string;
}

/** True only in the sandbox with the explicit opt-in. */
export function validationDetailEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.OMNI_SANDBOX === "1" && env.OMNI_LOG_VALIDATION_DETAIL === "1";
}

export type PipelineResult =
  | {
      ok: true;
      documentId: string;
      reply: string;
      changeSet: ChangeSet;
      scopeExpansion?: ScopeExpansion;
      intent?: Intent;
      /** Update responses only: the blocks the user asked to update. */
      updateBlockIds?: string[];
      targetView: ViewId;
      /** Plain-language notes about original content the change touches. */
      warnings: string[];
    }
  | { ok: false; status: 400 | 413 | 429 | 502 | 503 | 504; message: string; code?: string };

export interface RunAssistantInput {
  request: ChatRequest;
  provider: AIProvider;
  /** Provider for the validation retry (attempt 2). A gateway view marks it as a billed retry. Defaults to `provider`. */
  retryProvider?: AIProvider;
  deadlineMs?: number;
  log?: (entry: PipelineLogEntry) => void;
}

const MESSAGES = {
  quota: "The AI service is temporarily unavailable due to usage limits.",
  timeout: "The Assistant request timed out.",
  failed: "The Assistant request failed.",
  notConfigured: "The AI service is not configured.",
  invalid: "The Assistant could not produce a valid result.",
} as const;

const SUPPORTED_OPS = new Set([
  "addBlock",
  "updateBlock",
  "deleteBlock",
  "moveBlock",
  "addRelationship",
  "updateRelationship",
  "deleteRelationship",
  "setTitle",
]);

/**
 * Drops every operation whose `op` is not supported (notably node-position operations).
 * Returns the input unchanged when it is not an object with an `operations` array.
 */
export function discardUnsupportedOps(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.operations)) return raw;
  const operations = obj.operations.filter((op) => {
    if (!op || typeof op !== "object") return true; // let the schema reject it
    const name = (op as { op?: unknown }).op;
    return typeof name === "string" && SUPPORTED_OPS.has(name);
  });
  return { ...obj, operations };
}

function stripContent(type: string | undefined, content: unknown): unknown {
  if (type === "heading" && typeof content === "string") {
    const s = stripBlockMarkdown(content);
    return s === "" ? content : s;
  }
  if (type === "list" && Array.isArray(content)) {
    return content.map((item) => {
      if (typeof item !== "string") return item;
      const s = stripBlockMarkdown(item);
      return s === "" ? item : s;
    });
  }
  return content;
}

/**
 * Removes leading block-level Markdown ("# ", "- ", "1. ") from heading text and list items the
 * model wrote, so view labels stay plain text. Inline formatting is left alone.
 */
export function stripModelBlockMarkdown(operations: readonly ModelOperation[]): ModelOperation[] {
  return operations.map((op): ModelOperation => {
    if (op.op === "addBlock") {
      const content = stripContent(op.block.type, op.block.content);
      return content === op.block.content ? op : ({ ...op, block: { ...op.block, content } } as ModelOperation);
    }
    if (op.op === "updateBlock" && op.changes.content !== undefined && op.changes.type !== undefined) {
      const content = stripContent(op.changes.type, op.changes.content);
      return content === op.changes.content ? op : ({ ...op, changes: { ...op.changes, content } } as ModelOperation);
    }
    return op;
  });
}

export type IdAssignment =
  | { ok: true; operations: ModelOperation[] }
  | { ok: false; error: string };

/**
 * Replaces every temporary id of an added Block or Relationship with a fresh UUID and
 * rewrites all references to it. An added id that equals an existing id, or that is added
 * twice, is a validation failure.
 */
export function assignIds(
  operations: readonly ModelOperation[],
  document: Pick<OmniDocument, "blocks" | "relationships">,
  newId: () => string = randomUUID,
): IdAssignment {
  const existing = new Set<string>([
    ...document.blocks.map((b) => b.id),
    ...document.relationships.map((r) => r.id),
  ]);
  const blockMap = new Map<string, string>();
  const relMap = new Map<string, string>();
  const used = new Set<string>(existing);

  const fresh = (): string => {
    let id = newId();
    while (used.has(id)) id = newId();
    used.add(id);
    return id;
  };

  for (const op of operations) {
    if (op.op === "addBlock") {
      const id = op.block.id;
      if (existing.has(id)) {
        return { ok: false, error: `Added block id "${id}" collides with an existing id.` };
      }
      if (blockMap.has(id) || relMap.has(id)) {
        return { ok: false, error: `Added id "${id}" is used more than once.` };
      }
      blockMap.set(id, fresh());
    } else if (op.op === "addRelationship") {
      const id = op.relationship.id;
      if (existing.has(id)) {
        return { ok: false, error: `Added relationship id "${id}" collides with an existing id.` };
      }
      if (blockMap.has(id) || relMap.has(id)) {
        return { ok: false, error: `Added id "${id}" is used more than once.` };
      }
      relMap.set(id, fresh());
    }
  }

  const b = (id: string) => blockMap.get(id) ?? id;
  const r = (id: string) => relMap.get(id) ?? id;

  const mapped = operations.map((op): ModelOperation => {
    switch (op.op) {
      case "addBlock":
        return { ...op, block: { ...op.block, id: b(op.block.id) } };
      case "addRelationship":
        return {
          ...op,
          relationship: {
            ...op.relationship,
            id: r(op.relationship.id),
            sourceBlockId: b(op.relationship.sourceBlockId),
            targetBlockId: b(op.relationship.targetBlockId),
          },
        };
      case "updateBlock":
      case "deleteBlock":
      case "moveBlock":
        return { ...op, id: b(op.id) };
      case "updateRelationship":
      case "deleteRelationship":
        return { ...op, id: r(op.id) };
      default:
        return op;
    }
  });
  return { ok: true, operations: mapped };
}

export type Hydration = { ok: true; operations: Operation[] } | { ok: false; error: string };

/** Fills `expected` / `expectedTitle` from the request Document. A missing id is a failure. */
export function hydrateExpected(
  operations: readonly ModelOperation[],
  document: OmniDocument,
): Hydration {
  const blocks = new Map(document.blocks.map((blk) => [blk.id, blk]));
  const rels = new Map(document.relationships.map((rel) => [rel.id, rel]));
  const out: Operation[] = [];
  const missing: string[] = [];

  const blockSnap = (id: string) => {
    const blk = blocks.get(id);
    if (!blk) {
      missing.push(id);
      return null;
    }
    return {
      type: blk.type,
      content: blk.content,
      ...(blk.level !== undefined ? { level: blk.level } : {}),
      ...(blk.ordered !== undefined ? { ordered: blk.ordered } : {}),
      ...(blk.origin !== undefined ? { origin: blk.origin } : {}),
    };
  };
  const relSnap = (id: string) => {
    const rel = rels.get(id);
    if (!rel) {
      missing.push(id);
      return null;
    }
    return {
      sourceBlockId: rel.sourceBlockId,
      targetBlockId: rel.targetBlockId,
      type: rel.type,
      ...(rel.label !== undefined ? { label: rel.label } : {}),
    };
  };

  for (const op of operations) {
    switch (op.op) {
      case "updateBlock": {
        const expected = blockSnap(op.id);
        if (expected) out.push({ ...op, expected });
        break;
      }
      case "deleteBlock": {
        const expected = blockSnap(op.id);
        if (expected) out.push({ ...op, expected });
        break;
      }
      case "updateRelationship": {
        const expected = relSnap(op.id);
        if (expected) out.push({ ...op, expected });
        break;
      }
      case "deleteRelationship": {
        const expected = relSnap(op.id);
        if (expected) out.push({ ...op, expected });
        break;
      }
      case "setTitle":
        out.push({ ...op, expectedTitle: document.title });
        break;
      case "moveBlock":
        if (!blocks.has(op.id)) missing.push(op.id);
        else out.push(op);
        break;
      default:
        out.push(op);
    }
  }
  if (missing.length > 0) {
    return { ok: false, error: `Operations refer to ids that do not exist: ${missing.join(", ")}.` };
  }
  return { ok: true, operations: out };
}

type Attempt =
  | {
      ok: true;
      reply: string;
      changeSet: ChangeSet;
      scopeExpansion?: ScopeExpansion;
      intent?: Intent;
      updateBlockIds?: string[];
      targetView: ViewId;
      warnings: string[];
    }
  | { ok: false; error: string; code?: string };

/** Key-term warning (NR6.15) for the sources the added blocks cite. Never produces a validation error. */
function keyTermWarningsFor(changeSet: ChangeSet, document: Pick<OmniDocument, "blocks">, reply: string): string[] {
  const byId = new Map(document.blocks.map((b) => [b.id, b]));
  const sources: CitedSource[] = [];
  const extracted: string[] = [];
  const collect = (value: unknown) => {
    if (typeof value === "string") extracted.push(value);
    else if (Array.isArray(value)) value.forEach(collect);
    else if (value && typeof value === "object") Object.values(value).forEach(collect);
  };
  for (const op of changeSet.operations) {
    if (op.op !== "addBlock") continue;
    collect(op.block.content);
    for (const ref of op.block.origin?.refs ?? []) {
      if (ref.kind === "title") continue;
      const source = byId.get(ref.blockId);
      if (source) sources.push({ type: source.type, content: ref.kind === "block" ? source.content : ref.text });
    }
  }
  return warnKeyTerms(sources, extracted, reply);
}

/**
 * Validation of an `update` response (design 6.6). Only `updateBlock` on a listed derived block, only
 * `content` changes, never a source block; V5 and the Limits checks run on the new content. The
 * server writes the origin bookkeeping itself.
 */
function validateUpdateOutput(model: ModelResponse, request: ChatRequest, plans: readonly AiUpdatePlan[]): Attempt {
  if (model.intent !== undefined && model.intent !== "update") {
    return { ok: false, error: `This is an update request, so "intent" must be "update", not "${model.intent}".` };
  }
  const update = validateUpdateResponse({ operations: model.operations, document: request.document, plans });
  if (!update.ok) return { ok: false, error: `The update was not accepted. ${update.errors.join(" ")}` };

  const hydrated = hydrateExpected(update.operations, request.document);
  if (!hydrated.ok) return { ok: false, error: hydrated.error };
  const changeSet: ChangeSet = { operations: hydrated.operations };

  const originIssues = findOriginIssuesForOperations(request.document, changeSet.operations);
  if (originIssues.length > 0) {
    return { ok: false, error: `The update has invalid provenance. ${originIssues.map(describeOriginIssue).join(" ")}` };
  }
  const applied = applyChangeSet(request.document, changeSet);
  if (!applied.ok) {
    return { ok: false, error: `The update could not be applied: ${applied.error.kind}.` };
  }
  const targetView: ViewId = model.targetView ?? request.view;
  const allowedViews = allowedTargetViews(request.message, request.view);
  if (!allowedViews.has(targetView)) {
    return { ok: false, error: `The output is for the ${targetView} view, but the request allows only: ${[...allowedViews].join(", ")}.` };
  }
  const ownership = validateOwnership(changeSet, request.document, applied.document, targetView);
  if (ownership.length > 0) {
    return { ok: false, error: `The update does not respect which view owns which content: ${ownership.join(" ")}` };
  }
  return {
    ok: true,
    reply: model.reply,
    changeSet,
    targetView,
    warnings: update.warnings,
    intent: "update",
    updateBlockIds: [...(request.updateBlockIds ?? [])],
  };
}

function validateOutput(text: string, request: ChatRequest, plans: readonly AiUpdatePlan[] = []): Attempt {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: "The output was not valid JSON." };
  }

  const parsed = ModelResponseSchema.safeParse(discardUnsupportedOps(raw));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue && issue.path.length > 0 ? ` at ${issue.path.join(".")}` : "";
    return { ok: false, error: `The output did not match the required schema${where}: ${issue?.message ?? "invalid"}.` };
  }
  const model: ModelResponse = parsed.data;

  if (request.intent === "update") return validateUpdateOutput(model, request, plans);

  // Update operations come only from an explicit update request (NR14.13). A plain chat message
  // never rewrites derived blocks, whatever the model answers.
  if (model.intent === "update") {
    return { ok: false, error: `The intent "update" is only for an explicit update request from the user. Use "edit" or another intent.` };
  }

  // V4 (first part): the model's `sources` become `origin`, with text read from the document. This
  // runs on the model's temporary ids, because that is what its sources use to refer to blocks it
  // adds. Its failures are reported below, after the checks that already existed.
  const derivation = resolveSources(stripModelBlockMarkdown(model.operations), request.document, model.intent);

  const ids = assignIds(derivation.operations, request.document);
  if (!ids.ok) return { ok: false, error: ids.error };

  // assignIds keeps the order of operations, so the cited texts follow the blocks to their new ids.
  const cited = new Map<string, CitedTexts>();
  derivation.operations.forEach((op, i) => {
    const renamed = ids.operations[i];
    if (op.op !== "addBlock" || renamed.op !== "addBlock") return;
    const texts = derivation.cited.get(op.block.id);
    if (texts) cited.set(renamed.block.id, texts);
  });

  const hydrated = hydrateExpected(ids.operations, request.document);
  if (!hydrated.ok) return { ok: false, error: hydrated.error };

  const changeSet: ChangeSet = { operations: hydrated.operations };

  // Provenance: a block points only at original text, never at itself or at another derived block.
  const originIssues = findOriginIssuesForOperations(request.document, changeSet.operations);
  if (originIssues.length > 0) {
    return {
      ok: false,
      error:
        `The output has invalid provenance. ${originIssues.map(describeOriginIssue).join(" ")} ` +
        `Point origin refs only at original text blocks, never at the block itself or at another derived block.`,
    };
  }

  const unrequested = findUnrequestedDerivedUpdates(changeSet.operations, request.document, request.selectedContext?.blockIds ?? []);
  if (unrequested.length > 0) {
    return {
      ok: false,
      error:
        `The output rewrites derived blocks the user did not select or ask to update (${unrequested.join(", ")}). ` +
        `Leave blocks that were built from the text unchanged unless the user selected them.`,
    };
  }

  const applied = applyChangeSet(request.document, changeSet);
  if (!applied.ok) {
    const e = applied.error;
    const detail =
      e.kind === "missing-id"
        ? `missing ids: ${e.ids.join(", ")}`
        : e.kind === "stale"
          ? `stale items: ${e.items.map((i) => i.key).join(", ")}`
          : e.kind === "invalid-relationship"
            ? `invalid relationship (${e.reason}): ${e.relationshipIds.join(", ")}`
            : e.message;
    return { ok: false, error: `The operations could not be applied: ${detail}.` };
  }

  // The view this response is for. The server decides which views are allowed from the
  // request itself, so the model cannot grant itself a view by claiming it.
  const targetView: ViewId = model.targetView ?? request.view;
  const allowedViews = allowedTargetViews(request.message, request.view);
  if (!allowedViews.has(targetView)) {
    return {
      ok: false,
      error:
        `The output is for the ${targetView} view, but the request allows only: ${[...allowedViews].join(", ")}. ` +
        `Use one of those views as "targetView".`,
    };
  }

  // V7: a relationship joins two blocks of the same view, never a derived block and its source.
  // No Proposal is made; the model is asked to try again. (validateOwnership below repeats this
  // check first, so every caller of it is covered.)
  const crossOwner = findCrossOwnerRelationships(request.document, changeSet.operations);
  if (crossOwner.length > 0) {
    return {
      ok: false,
      code: CROSS_OWNER_CODE,
      error:
        `The output adds relationships between blocks of different views. ${crossOwner.map(describeCrossOwnerRelationship).join(" ")} ` +
        `Remove those relationships. In this answer a relationship must join two ${VIEW_LABEL[targetView]} blocks. Link derived blocks to their sources only through origin refs.`,
    };
  }

  // Original text is never deleted, replaced or moved by a conversion, and is changed by an
  // edit only when the response targets Text or the user selected those blocks.
  const selectedIds = request.selectedContext?.blockIds ?? [];
  const protection = validateSourceProtection({
    changeSet,
    document: request.document,
    intent: model.intent,
    targetView,
    activeView: request.view,
    message: request.message,
    selectedIds,
  });
  if (!protection.ok) {
    return { ok: false, error: `The output would change original content: ${protection.violations.join(" ")}` };
  }

  // Each view owns certain kinds of block. New blocks and links must belong to the target view,
  // and an existing block is never turned into another view's kind.
  const ownership = validateOwnership(changeSet, request.document, applied.document, targetView);
  if (ownership.length > 0) {
    return { ok: false, error: `The output does not respect which view owns which content: ${ownership.join(" ")}` };
  }

  // V4 provenance, then V5 support, V6 structure caps and the Limits checks, on the view blocks added.
  if (derivation.errors.length > 0) {
    return {
      ok: false,
      error:
        `The output has missing or invalid sources. ${derivation.errors.join(" ")} ` +
        `Each added block needs "sources": existing original text blocks (blockId, or title: true), at most ${MAX_ORIGIN_REFS}, ` +
        `with itemText or spanText quoted exactly when used.`,
    };
  }
  const quality = validateDerived({ changeSet, document: request.document, cited });
  // Scene scripts and cast lists (task 10.6): a scene table needs its Main Event and Next columns, a
  // character map needs every cast member and the links between them. Cheap, local, no model call.
  const sceneScript = validateSceneScript({ changeSet, document: request.document, message: request.message });
  quality.errors.push(...sceneScript.errors);
  quality.warnings.push(...sceneScript.warnings);
  if (quality.errors.length > 0) {
    return { ok: false, error: `The output does not meet the extraction rules. ${quality.errors.join(" ")}` };
  }
  // NR6.15: a warning only. A missing key term never fails validation or causes a retry.
  const keyTermWarnings = model.intent === "convert" ? keyTermWarningsFor(changeSet, request.document, model.reply) : [];
  const warnings = [...protection.warnings, ...derivation.warnings, ...quality.warnings, ...keyTermWarnings];
  const common = { reply: model.reply, changeSet, targetView, warnings, ...(model.intent ? { intent: model.intent } : {}) };

  const addsContent = changeSet.operations.some(
    (op) => op.op === "addBlock" || op.op === "addRelationship",
  );
  if (addsContent) {
    const addsTable = changeSet.operations.some(
      (op) => op.op === "addBlock" && op.block.type === "table",
    );
    const tabular =
      (model.intent === "generate" || model.intent === "convert") &&
      (model.tabular === true || addsTable);
    const conformance = validateModeConformance(changeSet, targetView, applied.document, {
      tabular,
    });
    if (!conformance.ok) {
      const list = conformance.violations.map((v) => `${v.rule}: ${v.message}`).join("; ");
      return { ok: false, error: `The output violates the ${targetView} view rules: ${list}` };
    }
  }

  // The selection is target scope for the ACTIVE view only (NR6.9 amended). Content added to a
  // different target view is not restricted by it.
  if (selectedIds.length > 0 && targetView === request.view) {
    const decision = evaluateScope({
      changeSet,
      document: request.document,
      resultingDocument: applied.document,
      selectedIds,
      view: request.view,
      message: request.message,
      expansion: model.scopeExpansion,
    });
    if (!decision.ok) {
      const list = decision.violations
        .map((v) => `${v.rule} (operation ${v.opIndex} ${v.op}${v.id !== undefined ? ` ${v.id}` : ""})`)
        .join("; ");
      const quote = decision.quoteReason ? `, ${decision.quoteReason}` : "";
      return {
        ok: false,
        error: `The output changes content outside the selected Blocks (${decision.reason}${quote}): ${list}`,
      };
    }
    if (decision.expansionUsed) {
      return { ok: true, ...common, scopeExpansion: decision.expansionUsed };
    }
  }

  return { ok: true, ...common };
}

function providerFailure(error: unknown): PipelineResult & { ok: false } {
  const friendly = mapGatewayError(error);
  if (friendly) return { ok: false, status: friendly.status, message: friendly.message, code: friendly.code };
  const kind = error instanceof ProviderError ? error.kind : "other";
  switch (kind) {
    case "quota":
      return { ok: false, status: 429, message: MESSAGES.quota };
    case "timeout":
      return { ok: false, status: 504, message: MESSAGES.timeout };
    case "not-configured":
      return { ok: false, status: 503, message: MESSAGES.notConfigured };
    case "auth":
      // Same fixed answer the gateway gives. A provider used without the gateway reaches this branch.
      return {
        ok: false,
        status: GATEWAY_STATUS.misconfigured,
        message: FRIENDLY_MESSAGES.misconfigured,
        code: GATEWAY_CODES.misconfigured,
      };
    default:
      return { ok: false, status: 502, message: MESSAGES.failed };
  }
}

export async function runAssistant({
  request,
  provider,
  retryProvider,
  deadlineMs = DEFAULT_DEADLINE_MS,
  log,
}: RunAssistantInput): Promise<PipelineResult> {
  const emit = (type: string, stage: PipelineStage, detail?: string) => {
    try {
      log?.({ type, stage, ts: new Date().toISOString(), ...(detail !== undefined && validationDetailEnabled() ? { detail: detail.slice(0, 2000) } : {}) });
    } catch {
      // logging must never break the pipeline
    }
  };

  // An update is checked before any provider call: the chosen blocks must exist, be AI-built and
  // have sources that resolve. Nothing is billed for a request that cannot succeed.
  let updatePlans: AiUpdatePlan[] = [];
  if (request.intent === "update") {
    const prepared = prepareUpdate(request.document, request.updateBlockIds);
    if (!prepared.ok) {
      emit("invalid-update", "request-validation");
      return { ok: false, status: 400, message: prepared.message };
    }
    updatePlans = prepared.plans;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deadlineMs);
  const { signal } = controller;
  // The same deadline as a time, so transport and HTTP retries never start an attempt that cannot finish.
  const deadline = Date.now() + deadlineMs;

  try {
    let previousError: string | undefined;
    let lastCode: string | undefined;

    for (const attempt of [1, 2] as const) {
      if (signal.aborted) {
        emit("timeout", "provider-call");
        return { ok: false, status: 504, message: MESSAGES.timeout };
      }

      const prompt = buildChatPrompt({ request, attempt, previousError, ...(request.intent === "update" ? { updatePlans } : {}) });

      let text: string;
      try {
        const active = attempt === 2 && retryProvider ? retryProvider : provider;
        text = await active.generateJson({ prompt, signal, deadline });
      } catch (error) {
        const failure = providerFailure(error);
        // A deadline abort may surface as any provider error kind.
        const result = signal.aborted
          ? ({ ok: false, status: 504, message: MESSAGES.timeout } as const)
          : failure;
        emit(
          error instanceof ProviderError ? error.kind : "other",
          "provider-call",
        );
        return result;
      }

      if (signal.aborted) {
        emit("timeout", "provider-call");
        return { ok: false, status: 504, message: MESSAGES.timeout };
      }

      const outcome = validateOutput(text, request, updatePlans);
      if (outcome.ok) {
        return {
          ok: true,
          documentId: request.document.id,
          reply: outcome.reply,
          changeSet: outcome.changeSet,
          targetView: outcome.targetView,
          warnings: outcome.warnings,
          ...(outcome.intent ? { intent: outcome.intent } : {}),
          ...(outcome.updateBlockIds ? { updateBlockIds: outcome.updateBlockIds } : {}),
          ...(outcome.scopeExpansion ? { scopeExpansion: outcome.scopeExpansion } : {}),
        };
      }
      emit("validation", "output-validation", outcome.error);
      previousError = outcome.error;
      lastCode = outcome.code;
    }

    return { ok: false, status: 502, message: MESSAGES.invalid, ...(lastCode ? { code: lastCode } : {}) };
  } finally {
    clearTimeout(timer);
  }
}
