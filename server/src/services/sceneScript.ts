/**
 * Scene scripts and cast lists (kiroween-demo-readiness task 10.6).
 *
 * Pure and deterministic: no I/O, no model. Three jobs:
 *   1. read a scene-based script ("Scene 1", "Scene 2", ...) into scenes with their whole text, fields and
 *      transitions (`sceneDetails`), which the Grid prompt shows to the model;
 *   2. read an explicit cast list (a "Characters" heading followed by "Name: description" lines)
 *      (`castList`), which selects the cast-focused Mind Map prompt;
 *   3. cheap checks of a response against those two structures (`validateSceneScript`).
 *
 * The checks never call the model. A structural miss (a scene table without its "Main Event" or "Next
 * Scene or Ending" column, a cast member without a node, no labelled link between characters when the
 * cast lines name each other, scenes drawn as branches of a character map) is an error: the answer
 * cannot be repaired by the user, and the retry message says exactly what to add. A content miss (a
 * Main Event that repeats only the scene's opening, a Next cell that omits a target) is a warning:
 * the user can judge it in the proposal and it costs no retry.
 */
import type { ChangeSet } from "../../../shared/assistant/changeSet";
import { contentWords } from "../../../shared/assistant/support";
import { toPlain } from "../../../shared/format/inline";

type BlockLike = { id: string; type: string; content: unknown };
export type DocLike = { blocks: readonly BlockLike[] };

const text = (b: BlockLike): string =>
  typeof b.content === "string" ? b.content : Array.isArray(b.content) ? b.content.filter((x) => typeof x === "string").join("\n") : "";

// ---------------------------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------------------------

const TITLES = new Set(["dr", "dr.", "mr", "mr.", "mrs", "mrs.", "ms", "ms.", "prof", "prof."]);

/** The word a person is usually named by in a text: the first name, or the surname after a title. */
export function nameKey(label: string): string | null {
  const words = label.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  const pick = TITLES.has(words[0].toLowerCase()) ? words[1] : words[0];
  const word = (pick ?? "").replace(/[^\p{L}'-]/gu, "").toLowerCase();
  return word.length >= 3 ? word : null;
}

// ---------------------------------------------------------------------------------------------
// Scenes
// ---------------------------------------------------------------------------------------------

export type SceneRef = { scene: number; headingId: string; heading: string; bodyBlockIds: string[] };

/**
 * A scene-based script: at least two original headings that start with "Scene <number>". Returns each
 * scene's heading and the non-heading original blocks under it (up to the next heading), in order.
 */
export function sceneStructure(document: DocLike): SceneRef[] {
  const out: SceneRef[] = [];
  let current: SceneRef | null = null;
  for (const b of document.blocks) {
    if (b.type === "heading") {
      const m = typeof b.content === "string" ? /^\s*scene\s+(\d+)\b/i.exec(b.content) : null;
      current = m ? { scene: Number(m[1]), headingId: b.id, heading: b.content as string, bodyBlockIds: [] } : null;
      if (current) out.push(current);
    } else if (current && (b.type === "paragraph" || b.type === "list")) {
      current.bodyBlockIds.push(b.id);
    }
  }
  return out.length >= 2 ? out : [];
}

export type SceneDetail = SceneRef & {
  time?: string;
  location?: string;
  characters?: string;
  /** The scene's text without its Location/Time/Characters lines, one entry per paragraph, in order. */
  paragraphs: string[];
  /** Explicit choices: "Pull the switch: Continue to Scene 5." */
  transitions: Array<{ label: string; toScene: number }>;
  /** An ending: the heading says "Ending", or the last scene leads nowhere. */
  terminal: boolean;
  /** The scene numbers this scene leads to (explicit choices, else the following scene). Empty for an ending. */
  leadsTo: number[];
  /** The text a "Next Scene or Ending" cell should carry: "Scene 5 or Scene 6", "Scene 2", "Ending A". */
  next: string;
};

const HEADER_LINE = /^\s*(location|time|characters present)\s*:\s*(.*)$/i;
const TRANSITION_LINE = /^\s*(.+?)\s*:\s*continue to scene\s+(\d+)\b/i;

/** Every scene of a scene script with its whole text, header fields, choices and next step. */
export function sceneDetails(document: DocLike): SceneDetail[] {
  const scenes = sceneStructure(document);
  const byId = new Map(document.blocks.map((b) => [b.id, b]));
  return scenes.map((s, index) => {
    const full = s.bodyBlockIds.map((id) => text(byId.get(id)!)).join("\n\n");
    const chunks = full.split(/\n\s*\n/).map((c) => c.trim()).filter(Boolean);
    const fields: Record<string, string> = {};
    const paragraphs: string[] = [];
    for (const chunk of chunks) {
      const lines = chunk.split(/\r?\n/);
      if (lines.every((l) => HEADER_LINE.test(l))) {
        for (const l of lines) {
          const m = HEADER_LINE.exec(l)!;
          fields[m[1].toLowerCase()] = m[2].trim();
        }
      } else {
        paragraphs.push(chunk);
      }
    }
    const transitions = full
      .split(/\r?\n/)
      .flatMap((line) => {
        const m = TRANSITION_LINE.exec(line);
        return m ? [{ label: m[1].trim(), toScene: Number(m[2]) }] : [];
      });
    const last = index === scenes.length - 1;
    const terminal = /\bending\b/i.test(s.heading) || (transitions.length === 0 && last);
    const following = scenes[index + 1]?.scene;
    const leadsTo = terminal ? [] : transitions.length > 0 ? [...new Set(transitions.map((t) => t.toScene))] : following !== undefined ? [following] : [];
    const ending = /ending\s+[\p{L}\p{N}]+/iu.exec(toPlain(s.heading))?.[0];
    const next = terminal ? (ending ? ending.replace(/^ending/i, "Ending") : "Ending") : leadsTo.map((n) => `Scene ${n}`).join(" or ");
    return {
      ...s,
      ...(fields.time ? { time: fields.time } : {}),
      ...(fields.location ? { location: fields.location } : {}),
      ...(fields["characters present"] ? { characters: fields["characters present"] } : {}),
      paragraphs,
      transitions,
      terminal,
      leadsTo,
      next,
    };
  });
}

/** Required Grid columns of a scene table, as the column names the prompt asks for. */
export const SCENE_GRID_COLUMNS = ["Scene", "Time", "Location", "Characters", "Main Event", "Next Scene or Ending"] as const;

const isMainEvent = (h: string) => /main\s*event/i.test(h);
const isNext = (h: string) => /next\s*(scene|ending)/i.test(h);

function tableOf(content: unknown): { headers: string[]; rows: string[][] } {
  const rec = content && typeof content === "object" && !Array.isArray(content) ? (content as Record<string, unknown>) : {};
  const rawHeaders = rec.columns ?? rec.headers;
  const rawRows = rec.rows ?? rec.data;
  const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));
  return {
    headers: Array.isArray(rawHeaders) ? rawHeaders.map(str) : [],
    rows: Array.isArray(rawRows) ? rawRows.map((r) => (Array.isArray(r) ? r.map(str) : [])) : [],
  };
}

export type SceneCheck = { errors: string[]; warnings: string[] };

/** Checks the table of a scene script (see the module header for the error and warning split). */
export function checkSceneTable(content: unknown, scenes: readonly SceneDetail[]): SceneCheck {
  const { headers, rows } = tableOf(content);
  const errors: string[] = [];
  const warnings: string[] = [];
  const mainAt = headers.findIndex(isMainEvent);
  const nextAt = headers.findIndex(isNext);
  const missing = [mainAt < 0 ? `"Main Event"` : "", nextAt < 0 ? `"Next Scene or Ending"` : ""].filter(Boolean);
  if (missing.length > 0) {
    errors.push(
      `The scene table has no ${missing.join(" and ")} column. A table of a scene script needs the columns ${SCENE_GRID_COLUMNS.map((c) => `"${c}"`).join(", ")}: ` +
        `"Main Event" says what happens in the whole scene, and "Next Scene or Ending" names the scene or scenes it leads to, or the ending.`,
    );
    return { errors, warnings };
  }
  if (rows.length !== scenes.length) warnings.push(`The table has ${rows.length} rows for ${scenes.length} scenes. Check that every scene has a row.`);

  rows.forEach((row, i) => {
    const scene = scenes.find((s) => new RegExp(`\\b${s.scene}\\b`).test(row[0] ?? "")) ?? scenes[i];
    if (!scene) return;
    const label = `Scene ${scene.scene}`;
    const next = row[nextAt] ?? "";
    if (scene.terminal) {
      if (!/\bend/i.test(next)) warnings.push(`${label} is an ending, but its "Next Scene or Ending" cell does not say so ("${scene.next}").`);
    } else {
      const absent = scene.leadsTo.filter((n) => !new RegExp(`\\b${n}\\b`).test(next));
      if (absent.length > 0) warnings.push(`${label}: the "Next Scene or Ending" cell should lead to ${absent.map((n) => `Scene ${n}`).join(" and ")}.`);
    }
    const event = row[mainAt] ?? "";
    const opening = scene.paragraphs[0];
    if (opening && scene.paragraphs.length >= 2) {
      const words = contentWords(event);
      const known = new Set(contentWords(opening));
      if (words.length > 0 && words.every((w) => known.has(w))) {
        warnings.push(`${label}: the "Main Event" cell repeats only the scene's opening paragraph. Cover how the scene turns and ends.`);
      }
    }
  });
  return { errors, warnings };
}

// ---------------------------------------------------------------------------------------------
// Cast list
// ---------------------------------------------------------------------------------------------

export type CastMember = { name: string; blockId: string; /** The exact line of the text, usable as a spanText. */ line: string; description: string };

const CAST_HEADING = /^\s*(?:the\s+)?(?:main\s+)?(?:characters|cast|cast of characters|dramatis personae)\s*:?\s*$/i;
const CAST_NAME = /^[\p{Lu}][\p{L}.'’-]*(?:\s+[\p{Lu}][\p{L}.'’-]*){0,3}$/u;

/**
 * The explicit cast list of a document: a heading such as "Characters" followed by paragraphs or lists whose
 * lines read "Name: description". Needs at least 2 members; otherwise returns an empty list.
 */
export function castList(document: DocLike): CastMember[] {
  const out: CastMember[] = [];
  let inCast = false;
  for (const b of document.blocks) {
    if (b.type === "heading") {
      inCast = typeof b.content === "string" && CAST_HEADING.test(toPlain(b.content));
      continue;
    }
    if (!inCast || (b.type !== "paragraph" && b.type !== "list")) continue;
    for (const raw of text(b).split(/\r?\n/)) {
      const line = raw.trim();
      const m = /^(?:[-*•]\s*)?(.{2,40}?)\s*:\s*(\S.*)$/.exec(line);
      if (!m) continue;
      const name = toPlain(m[1]).replace(/[*_`]/g, "").trim();
      if (CAST_NAME.test(name)) out.push({ name, blockId: b.id, line, description: m[2].trim() });
    }
  }
  return out.length >= 2 ? out : [];
}

/** True when a concept label names this cast member (it starts with the member's name). */
function labelNames(label: string, member: CastMember): boolean {
  const a = nameKey(label);
  return a !== null && a === nameKey(member.name);
}

/** True when the cast lines themselves say how members relate (a description mentions another member). */
function linksSupported(cast: readonly CastMember[]): boolean {
  return cast.some((m) =>
    cast.some((o) => {
      const key = nameKey(o.name);
      return o !== m && key !== null && new RegExp(`\\b${key}\\b`, "i").test(m.description);
    }),
  );
}

export type CastCheck = SceneCheck;

/** Checks a character Mind Map against the cast list. */
export function checkCastMap(operations: ChangeSet["operations"], cast: readonly CastMember[]): CastCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  const concepts = operations.flatMap((op) => (op.op === "addBlock" && op.block.type === "concept" && typeof op.block.content === "string" ? [op.block] : []));
  const memberOf = new Map<string, number>();
  for (const c of concepts) {
    const i = cast.findIndex((m) => labelNames(c.content as string, m));
    if (i >= 0 && !memberOf.has(c.id)) memberOf.set(c.id, i);
  }
  const present = new Set(memberOf.values());
  const absent = cast.filter((_, i) => !present.has(i)).map((m) => m.name);
  if (absent.length > 0) {
    errors.push(`The character Mind Map must include every character of the cast list. Missing: ${absent.join(", ")}. Add one node for each, named after the character, citing that character's line.`);
  }
  const scenes = concepts.filter((c) => /^\s*scene\s+\d+/i.test(c.content as string)).map((c) => `"${c.content as string}"`);
  if (scenes.length > 0) {
    errors.push(`This Mind Map is about the characters. Do not add the scenes as branches (${scenes.slice(0, 3).join(", ")}). Link the characters to each other instead.`);
  }
  if (linksSupported(cast)) {
    const links = operations.filter(
      (op) =>
        op.op === "addRelationship" &&
        op.relationship.type === "related" &&
        !!op.relationship.label?.trim() &&
        memberOf.has(op.relationship.sourceBlockId) &&
        memberOf.has(op.relationship.targetBlockId),
    );
    if (links.length === 0) {
      errors.push(
        `The cast lines say how characters relate, but the Mind Map has no labelled link between two characters. Add short "related" links directly between the character nodes, ` +
          `each with a label of 2 to 4 words such as "older sister of", with the character who acts as the source.`,
      );
    }
  }
  return { errors, warnings };
}

// ---------------------------------------------------------------------------------------------
// Entry point for the pipeline
// ---------------------------------------------------------------------------------------------

const ABOUT_SCENES = /\b(scenes?|plot|timeline|storyline|flow)\b/i;

/**
 * Runs the scene-script and cast checks on a Change_Set whose blocks already carry `origin`. A table is a
 * scene table when it cites the bodies of at least two scenes. A Mind Map is a character map when its nodes
 * cite the cast list, or when the user's message does not ask about scenes or the plot.
 */
export function validateSceneScript(input: { changeSet: ChangeSet; document: DocLike; message?: string }): SceneCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  const { changeSet, document } = input;
  const scenes = sceneDetails(document);
  if (scenes.length > 0) {
    const bodyIds = new Set(scenes.flatMap((s) => s.bodyBlockIds));
    for (const op of changeSet.operations) {
      if (op.op !== "addBlock" || op.block.type !== "table") continue;
      const cited = new Set((op.block.origin?.refs ?? []).flatMap((r) => (r.kind !== "title" && bodyIds.has(r.blockId) ? [r.blockId] : [])));
      if (cited.size < 2) continue;
      const r = checkSceneTable(op.block.content, scenes);
      errors.push(...r.errors);
      warnings.push(...r.warnings);
    }
  }
  const cast = castList(document);
  if (cast.length > 0) {
    const concepts = changeSet.operations.flatMap((op) => (op.op === "addBlock" && op.block.type === "concept" ? [op.block] : []));
    const castBlocks = new Set(cast.map((m) => m.blockId));
    const citesCast = concepts.some((c) => (c.origin?.refs ?? []).some((r) => r.kind !== "title" && castBlocks.has(r.blockId)));
    if (concepts.length > 0 && (citesCast || !ABOUT_SCENES.test(input.message ?? ""))) {
      const r = checkCastMap(changeSet.operations, cast);
      errors.push(...r.errors);
      warnings.push(...r.warnings);
    }
  }
  return { errors, warnings };
}

/** The headings of every scene, for the support check of a scene table (a Next cell may name another scene). */
export function sceneHeadingTexts(document: DocLike): string[] {
  const byId = new Map(document.blocks.map((b) => [b.id, b]));
  return sceneStructure(document).flatMap((s) => {
    const h = byId.get(s.headingId);
    return h ? [text(h)] : [];
  });
}
