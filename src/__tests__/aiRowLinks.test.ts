/**
 * kiroween-demo-readiness Requirement 21: row-level updates for Gemini-built Grid tables.
 * The table below has exactly the origin shape the server writes for a Gemini table
 * (server/src/services/extractionValidators.ts withOrigin: method "ai", block refs holding the
 * cited block's full text, generatedHash = hash of the content). Properties P13 to P16 plus the
 * Midnight Archive scenario: Scene 2 edited by hand, Scene 4 time changed in Text.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import type { OmniDocument } from "@shared/document";
import type { AssistantResponse, ChatRequest } from "@shared/assistant";

vi.mock("../services/api", () => ({
  saveDocument: async (doc: OmniDocument) => doc,
  getDocument: async () => {
    throw new Error("not mocked");
  },
  getAllDocuments: async () => [],
  createDocument: async () => {
    throw new Error("not mocked");
  },
  deleteDocument: async () => undefined,
  getDocumentHistory: async () => [],
  restoreDocumentVersion: async () => {
    throw new Error("not mocked");
  },
  checkBackendHealth: async () => ({ ok: true }),
  generateAIDocument: async () => {
    throw new Error("not mocked");
  },
  editAIDocument: async () => {
    throw new Error("not mocked");
  },
  sendChatMessage: async () => {
    throw new Error("not mocked");
  },
  ChatApiError: class ChatApiError extends Error {},
}));

import { OmniDocumentSchema } from "@shared/document";
import { contentHash, linkStatus, sourceText } from "../core/views/linkStatus";
import { hashValue } from "../core/document/hash";
import { aiRowStatuses, linkAiTableRows, restrictTableUpdateToRow } from "../core/views/aiRowLinks";
import { derivedTableInfo } from "../core/views/derivedRows";
import { planUpdate } from "../core/views/sync";
import { classifyChangeSet } from "../core/document/proposal";
import type { ContentBlock } from "../core/document/types";
import { useDocumentStore } from "../store/documentStore";
import { useProposalStore } from "../store/proposalStore";
import { useSelectionStore } from "../store/selectionStore";
import { proposeBlockUpdate } from "../store/updateActions";
import { applyProposal } from "../store/proposalActions";
import { createChatStore } from "../store/chatStore";

const T0 = "2026-01-01T00:00:00.000Z";
const SCENES = [
  ["Scene 1 — The Message", "Maya's dorm room", "Halloween, 11:30 p.m.", "Maya, Leo", "Maya receives a voice message."],
  ["Scene 2 — The Locked Door", "Abandoned library entrance", "11:40 p.m.", "Maya, Leo, Dr. Vale", "Vale waits by a locked door."],
  ["Scene 3 — The Discovery", "Basement archive", "11:50 p.m.", "Maya, Leo, Nora, Dr. Vale", "Leo reads Vale's journal."],
  ["Scene 4 — The Choice", "Archive control room", "11:58 p.m.", "Maya, Leo, Nora, Dr. Vale", "Maya reaches the emergency switch."],
  ["Scene 5 — Ending A: Release", "Archive, then library courtyard", "Midnight", "Maya, Leo, Nora, Dr. Vale", "Maya pulls the switch."],
  ["Scene 6 — Ending B: The Collection", "Basement archive", "Midnight", "Maya, Leo, Nora, Dr. Vale", "Maya lowers her hand."],
] as const;

function story(): OmniDocument {
  const blocks: OmniDocument["blocks"] = [{ id: "intro", type: "paragraph", content: "A short mystery with two endings." }];
  SCENES.forEach(([h, loc, time, who, event], i) => {
    blocks.push({ id: `h${i + 1}`, type: "heading", content: h });
    blocks.push({ id: `p${i + 1}`, type: "paragraph", content: `Location: ${loc}\nTime: ${time}\nCharacters present: ${who}\n\n${event}` });
  });
  return { id: "story", title: "The Midnight Archive", schemaVersion: 1, createdAt: T0, updatedAt: T0, blocks, relationships: [], views: {} } as OmniDocument;
}

const NEXT = ["Scene 2", "Scene 3", "Scene 4", "Scene 5 or Scene 6", "Ending A", "Ending B"];
/** What Gemini returns: paraphrased events, exact times, locations and characters. */
const geminiRows = (): string[][] =>
  SCENES.map(([, loc, time, who], i) => [String(i + 1), time.replace("Halloween, ", ""), loc, who, `Event ${i + 1} (paraphrased)`, NEXT[i]]);
const COLUMNS = ["Scene", "Time", "Location", "Characters", "Main Event", "Next Scene"];

/** The table block as the server pipeline builds it, before the client adds row links. */
function geminiTable(doc: OmniDocument, rows = geminiRows()): ContentBlock {
  const content = { columns: COLUMNS, rows };
  const refs = doc.blocks.filter((b) => b.id.startsWith("p")).map((b) => ({ kind: "block" as const, blockId: b.id, text: sourceText(b), aligned: sourceText(b) }));
  return { id: "grid1", type: "table", content, origin: { method: "ai", refs, generatedHash: hashValue(content) } } as ContentBlock;
}

/** The story with the Gemini table applied (linked as the chat store links it). */
function withLinkedTable(): OmniDocument {
  const doc = story();
  return { ...doc, blocks: [...doc.blocks, linkAiTableRows(geminiTable(doc), doc)] };
}
const tableOf = (doc: OmniDocument) => doc.blocks.find((b) => b.id === "grid1")!;
const rowsOf = (doc: OmniDocument) => (tableOf(doc).content as { rows: string[][] }).rows;
const keysOf = (doc: OmniDocument) => (tableOf(doc).content as { rowKeys: string[] }).rowKeys;
const setBlock = (doc: OmniDocument, id: string, patch: Partial<ContentBlock>): OmniDocument => ({
  ...doc,
  blocks: doc.blocks.map((b) => (b.id === id ? ({ ...b, ...patch } as ContentBlock) : b)),
});
const editCell = (doc: OmniDocument, r: number, c: number, value: string) => {
  const t = tableOf(doc);
  const content = structuredClone(t.content) as { rows: string[][] };
  content.rows[r][c] = value;
  return setBlock(doc, "grid1", { content: content as ContentBlock["content"] });
};
const scene4Time = (doc: OmniDocument, time: string) => {
  const p = doc.blocks.find((b) => b.id === "p4")!;
  return setBlock(doc, "p4", { content: (p.content as string).replace(/Time: .*/, `Time: ${time}`) });
};

beforeEach(() => {
  useProposalStore.getState().clear();
  useSelectionStore.setState({ selectedBlockIds: [] });
});

describe("block references written by the server read in sync right after generation", () => {
  it("an AI table citing whole blocks is in sync, not 'source changed' (fails before the fix)", () => {
    const doc = story();
    const t = geminiTable(doc);
    expect(linkStatus(t, { title: doc.title, blocks: [...doc.blocks, t] })).toBe("in-sync");
  });
});

describe("linking rows of a Gemini table (P13)", () => {
  it("links each of the six rows to its own scene paragraph, without changing any cell", () => {
    const doc = story();
    const before = geminiTable(doc);
    const linked = linkAiTableRows(before, doc);
    const links = linked.origin!.rowSources!;
    const keys = (linked.content as { rowKeys: string[] }).rowKeys;
    expect(keys).toHaveLength(6);
    expect(keys.map((k) => links[k].blockId)).toEqual(["p1", "p2", "p3", "p4", "p5", "p6"]);
    expect((linked.content as { rows: string[][] }).rows).toEqual((before.content as { rows: string[][] }).rows);
    expect(linked.origin!.generatedHash).toBe(contentHash(linked.content));
    const all = { title: doc.title, blocks: [...doc.blocks, linked] };
    expect(linkStatus(linked, all)).toBe("in-sync");
    expect(Object.values(aiRowStatuses(linked, all)!)).toEqual(Array(6).fill("in-sync"));
  });

  it("links no row when two rows describe the same scene (ambiguous): the table is left unchanged", () => {
    const doc = story();
    const rows = geminiRows();
    rows[5] = [...rows[3]];
    const t = geminiTable(doc, rows);
    expect(linkAiTableRows(t, doc)).toBe(t);
  });

  it("links no row when a row fits two scenes equally (Scenes 5 and 6 both at midnight)", () => {
    const doc = story();
    const rows = geminiRows();
    rows[4] = ["", "Midnight", "", "Maya, Leo, Nora, Dr. Vale", "An ending", ""];
    expect(linkAiTableRows(geminiTable(doc, rows), doc).origin!.rowSources).toBeUndefined();
  });

  it("links no row when a row has too little evidence", () => {
    const doc = story();
    const rows = geminiRows();
    rows[2] = ["?", "unknown", "somewhere", "someone", "something", "next"];
    expect(linkAiTableRows(geminiTable(doc, rows), doc).origin!.rowSources).toBeUndefined();
  });

  it("P13: for any shuffle and noise, all rows are linked to distinct blocks or none are; cells never change", () => {
    fc.assert(
      fc.property(fc.shuffledSubarray([0, 1, 2, 3, 4, 5], { minLength: 1 }), fc.array(fc.nat({ max: 5 }), { maxLength: 3 }), fc.boolean(), (order, dupes, noise) => {
        const doc = story();
        const base = geminiRows();
        let rows = order.map((i) => [...base[i]]);
        for (const d of dupes) rows = [...rows, [...base[d]]];
        if (noise) rows = [...rows, ["x", "nothing", "no place", "nobody", "-", "-"]];
        const t = geminiTable(doc, rows);
        const linked = linkAiTableRows(t, doc);
        expect((linked.content as { rows: string[][] }).rows).toEqual(rows);
        const links = linked.origin!.rowSources;
        if (links) {
          const keys = (linked.content as { rowKeys: string[] }).rowKeys;
          expect(keys).toHaveLength(rows.length);
          expect(new Set(keys.map((k) => links[k].blockId)).size).toBe(rows.length);
        } else {
          expect(linked).toBe(t);
        }
      }),
      { numRuns: 200 },
    );
  });
});

describe("Midnight Archive: Scene 2 edited by hand, Scene 4 time changed in Text", () => {
  const scenario = () => {
    let doc = withLinkedTable();
    doc = editCell(doc, 1, 2, "Library entrance (my note)"); // manual edit, Scene 2 location
    doc = scene4Time(doc, "11:57 p.m.");
    return doc;
  };

  it("only Scene 4 is flagged; the Grid still shows 11:58 p.m.", () => {
    const doc = scenario();
    const info = derivedTableInfo(tableOf(doc), doc)!;
    expect(info.mappingBroken).toBe(false);
    expect(info.rows.map((r) => r.status)).toEqual(["in-sync", "edited", "in-sync", "source-changed", "in-sync", "in-sync"]);
    expect(rowsOf(doc)[3][1]).toBe("11:58 p.m.");
  });

  it("the row update changes only Scene 4, keeps Scene 2's edit, and needs no confirmation", async () => {
    const doc = scenario();
    useDocumentStore.setState({ document: doc, undoLog: [], isLoading: false });
    const result = proposeBlockUpdate(["grid1"], { view: "grid", rowKey: keysOf(doc)[3] }, { documentStore: useDocumentStore, proposalStore: useProposalStore });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.proposal.update!.requiresConfirmation).toBe(false);
    expect(classifyChangeSet(result.proposal.changeSet, doc).needsConfirmation).toBe(false);
    expect(rowsOf(useDocumentStore.getState().document)[3][1]).toBe("11:58 p.m."); // not until Apply
    const outcome = await applyProposal(result.proposal.id);
    expect(outcome.ok).toBe(true);
    const after = useDocumentStore.getState().document;
    const rows = rowsOf(after);
    expect(rows[3][1]).toBe("11:57 p.m.");
    expect(rows[3].filter((_, c) => c !== 1)).toEqual(rowsOf(doc)[3].filter((_, c) => c !== 1));
    expect(rows[1][2]).toBe("Library entrance (my note)");
    for (const i of [0, 1, 2, 4, 5]) expect(rows[i]).toEqual(rowsOf(doc)[i]);
    expect(keysOf(after)).toEqual(keysOf(doc));
    expect(derivedTableInfo(tableOf(after), after)!.rows.map((r) => r.status)).toEqual(["in-sync", "edited", "in-sync", "in-sync", "in-sync", "in-sync"]);
  });

  it("asks for the second confirmation when the Scene 4 row itself was edited", async () => {
    let doc = withLinkedTable();
    doc = editCell(doc, 3, 4, "My own summary");
    doc = scene4Time(doc, "11:57 p.m.");
    useDocumentStore.setState({ document: doc, undoLog: [], isLoading: false });
    const r = proposeBlockUpdate(["grid1"], { view: "grid", rowKey: keysOf(doc)[3] });
    if (!r.ok) throw new Error("expected a proposal");
    expect(r.proposal.update!.requiresConfirmation).toBe(true);
    expect((await applyProposal(r.proposal.id)).ok).toBe(false);
    expect((await applyProposal(r.proposal.id, { confirmed: true })).ok).toBe(true);
    expect(rowsOf(useDocumentStore.getState().document)[3][4]).toBe("My own summary");
  });

  it("a change the row does not quote needs the assistant (refusal needs-ai), and nothing changes", () => {
    let doc = withLinkedTable();
    const p = doc.blocks.find((b) => b.id === "p4")!;
    doc = setBlock(doc, "p4", { content: (p.content as string).replace("emergency switch", "red lever") });
    const plan = planUpdate(["grid1"], doc, { rowKey: keysOf(doc)[3] })[0];
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.reason).toBe("needs-ai");
  });
});

describe("links survive save, reopen and reorder (P16)", () => {
  it("the stored document keeps rowKeys and rowSources through the schema", () => {
    const doc = scene4Time(withLinkedTable(), "11:57 p.m.");
    const reopened = OmniDocumentSchema.parse(JSON.parse(JSON.stringify(doc))) as OmniDocument;
    expect(tableOf(reopened).origin!.rowSources).toEqual(tableOf(doc).origin!.rowSources);
    expect(derivedTableInfo(tableOf(reopened), reopened)!.rows.map((r) => r.status)).toEqual(derivedTableInfo(tableOf(doc), doc)!.rows.map((r) => r.status));
  });

  it("P16: any reorder of rows with their keys keeps each row's status", () => {
    fc.assert(
      fc.property(fc.shuffledSubarray([0, 1, 2, 3, 4, 5], { minLength: 6, maxLength: 6 }), (perm) => {
        const doc = scene4Time(withLinkedTable(), "11:57 p.m.");
        const before = aiRowStatuses(tableOf(doc), doc)!;
        const t = tableOf(doc).content as { rows: string[][]; rowKeys: string[] };
        const moved = setBlock(doc, "grid1", { content: { ...t, rows: perm.map((i) => t.rows[i]), rowKeys: perm.map((i) => t.rowKeys[i]) } as ContentBlock["content"] });
        expect(aiRowStatuses(tableOf(moved), moved)).toEqual(before);
        const key4 = t.rowKeys[3];
        const plan = planUpdate(["grid1"], moved, { rowKey: key4 })[0];
        expect(plan.ok).toBe(true);
      }),
      { numRuns: 100 },
    );
  });
});

describe("older AI tables keep table-level behaviour", () => {
  it("a Gemini table without row links has no row information and plans a table-level AI update", () => {
    const doc = story();
    const t = geminiTable(doc);
    const withT = { ...doc, blocks: [...doc.blocks, t] };
    expect(derivedTableInfo(t, withT)).toBeNull();
    const changed = scene4Time(withT, "11:57 p.m.");
    const plan = planUpdate(["grid1"], changed, { rowKey: "anything" })[0];
    expect(plan.ok && plan.kind).toBe("ai");
  });
});

describe("P14 and P15: only the target row changes", () => {
  it("P14: planAiRow changes only the target row's quoted cell, for any scene and time", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 4 }), fc.integer({ min: 0, max: 59 }), (scene, minute) => {
        const doc = withLinkedTable();
        const i = scene - 1;
        const old = SCENES[i][2].replace("Halloween, ", "");
        const now = `11:${String(minute).padStart(2, "0")} p.m.`;
        if (now === old) return;
        const p = doc.blocks.find((b) => b.id === `p${scene}`)!;
        const changed = setBlock(doc, `p${scene}`, { content: (p.content as string).replace(old, now) });
        const plan = planUpdate(["grid1"], changed, { rowKey: keysOf(doc)[i] })[0];
        expect(plan.ok).toBe(true);
        if (!plan.ok || plan.kind !== "rule") return;
        const next = plan.changes.content as { columns: string[]; rows: string[][]; rowKeys: string[] };
        expect(next.columns).toEqual(COLUMNS);
        expect(next.rowKeys).toEqual(keysOf(doc));
        next.rows.forEach((r, k) => (k === i ? expect(r[1]).toBe(now) : expect(r).toEqual(rowsOf(doc)[k])));
        expect(next.rows[i].filter((_, c) => c !== 1)).toEqual(rowsOf(doc)[i].filter((_, c) => c !== 1));
      }),
      { numRuns: 150 },
    );
  });

  it("P15: the AI fallback takes the target row by its key, in any row order, and keeps the rest byte-identical", () => {
    const cell = fc.string({ minLength: 1, maxLength: 12 });
    fc.assert(
      fc.property(
        fc.array(fc.array(cell, { minLength: 6, maxLength: 6 }), { minLength: 6, maxLength: 6 }),
        fc.shuffledSubarray([0, 1, 2, 3, 4, 5], { minLength: 6, maxLength: 6 }),
        fc.nat({ max: 5 }),
        (answerRows, order, target) => {
          const doc = withLinkedTable();
          const keys = keysOf(doc);
          // Gemini answers with its rows (and their keys) in another order.
          const answer = { columns: COLUMNS, rows: order.map((i) => answerRows[i]), rowKeys: order.map((i) => keys[i]) };
          const r = restrictTableUpdateToRow(tableOf(doc), answer, keys[target], doc);
          if (JSON.stringify(answerRows[target]) === JSON.stringify(rowsOf(doc)[target])) return expect(r.ok).toBe(false);
          expect(r.ok).toBe(true);
          if (!r.ok) return;
          const c = r.content as { columns: string[]; rows: string[][]; rowKeys: string[] };
          expect(c.columns).toEqual(COLUMNS);
          expect(c.rowKeys).toEqual(keys);
          c.rows.forEach((row, k) => expect(row).toEqual(k === target ? answerRows[target] : rowsOf(doc)[k]));
        },
      ),
      { numRuns: 200 },
    );
  });

  it("a reversed answer: Scene 4 is still taken from the row with Scene 4's key, not from position 4", () => {
    const doc = withLinkedTable();
    const keys = keysOf(doc);
    const rows = rowsOf(doc).map((r) => [...r]);
    rows[3][1] = "11:57 p.m.";
    const answer = { columns: COLUMNS, rows: [...rows].reverse(), rowKeys: [...keys].reverse() };
    const r = restrictTableUpdateToRow(tableOf(doc), answer, keys[3], doc);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const c = r.content as { rows: string[][]; rowKeys: string[] };
    expect(c.rows[3][1]).toBe("11:57 p.m.");
    expect(c.rows[3][0]).toBe("4");
    expect(c.rowKeys).toEqual(keys);
    for (const i of [0, 1, 2, 4, 5]) expect(c.rows[i]).toEqual(rowsOf(doc)[i]);
  });

  it("the AI fallback is refused when the answer changes the columns", () => {
    const doc = withLinkedTable();
    const answer = { columns: [...COLUMNS, "Extra"], rows: rowsOf(doc).map((r) => [...r, ""]), rowKeys: keysOf(doc) };
    expect(restrictTableUpdateToRow(tableOf(doc), answer, keysOf(doc)[3], doc).ok).toBe(false);
  });

  it("the AI fallback is refused when the answer has no row keys", () => {
    const doc = withLinkedTable();
    const r = restrictTableUpdateToRow(tableOf(doc), { columns: COLUMNS, rows: rowsOf(doc).map((x) => x.map((c) => c + "*")) }, keysOf(doc)[3], doc);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/row keys/);
  });

  it("the AI fallback is refused when the target key is missing from the answer", () => {
    const doc = withLinkedTable();
    const keys = keysOf(doc);
    const rows = rowsOf(doc).map((x) => x.map((c) => c + "*"));
    const missing = { columns: COLUMNS, rows, rowKeys: keys.map((k, i) => (i === 3 ? "r-invented" : k)) };
    const r = restrictTableUpdateToRow(tableOf(doc), missing, keys[3], doc);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/no row with this row's key/);
    const dropped = { columns: COLUMNS, rows: rows.filter((_, i) => i !== 3), rowKeys: keys.filter((_, i) => i !== 3) };
    expect(restrictTableUpdateToRow(tableOf(doc), dropped, keys[3], doc).ok).toBe(false);
  });

  it("the AI fallback is refused when the target key appears twice in the answer", () => {
    const doc = withLinkedTable();
    const keys = keysOf(doc);
    const rows = rowsOf(doc).map((x) => x.map((c) => c + "*"));
    const dup = { columns: COLUMNS, rows, rowKeys: keys.map((k, i) => (i === 5 ? keys[3] : k)) };
    const r = restrictTableUpdateToRow(tableOf(doc), dup, keys[3], doc);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/more than one row/);
  });

  it("the AI fallback is refused when the key list does not line up with the rows", () => {
    const doc = withLinkedTable();
    const keys = keysOf(doc);
    const short = { columns: COLUMNS, rows: rowsOf(doc).map((x) => x.map((c) => c + "*")), rowKeys: keys.slice(0, 5) };
    expect(restrictTableUpdateToRow(tableOf(doc), short, keys[3], doc).ok).toBe(false);
  });
});

describe("the chat path: linking on arrival and the AI fallback for one row", () => {
  function chatWith(answer: (req: ChatRequest) => AssistantResponse) {
    let n = 0;
    return createChatStore({
      sendChat: async (req) => answer(req),
      documentStore: useDocumentStore,
      now: () => 1_700_000_000_000,
      timeoutMs: 60_000,
      setTimeout: () => null,
      clearTimeout: () => undefined,
      newId: () => `id-${++n}`,
      ensureAiNotice: () => true,
    });
  }
  const lastProposal = (chat: ReturnType<typeof chatWith>) => useProposalStore.getState().get([...chat.getState().messages].reverse().find((m) => m.proposalId)!.proposalId!)!;

  it("a Gemini table proposal arrives with row links already in its change set", async () => {
    const doc = story();
    useDocumentStore.setState({ document: doc, undoLog: [], isLoading: false });
    const chat = chatWith(() => ({ documentId: "story", reply: "Here is a table.", intent: "extract", targetView: "grid", changeSet: { operations: [{ op: "addBlock", block: geminiTable(doc) }] } }) as unknown as AssistantResponse);
    await chat.getState().send("Extract a table from this document");
    const op = lastProposal(chat).changeSet.operations[0] as { block: ContentBlock };
    expect(Object.keys(op.block.origin!.rowSources!)).toHaveLength(6);
  });

  it("'Update row' through the assistant keeps only the target row of the answer and Scene 2's edit", async () => {
    let doc = withLinkedTable();
    doc = editCell(doc, 1, 2, "Library entrance (my note)");
    const p = doc.blocks.find((b) => b.id === "p4")!;
    doc = setBlock(doc, "p4", { content: (p.content as string).replace("emergency switch", "red lever") });
    useDocumentStore.setState({ document: doc, undoLog: [], isLoading: false });
    const table = tableOf(doc);
    const chat = chatWith((req) => {
      // The assistant rewrites every row (the worst case). The server writes origin from the plan.
      const rows = rowsOf(doc).map((r) => r.map((c) => `${c}*`));
      const content = { columns: COLUMNS, rows, rowKeys: keysOf(doc) };
      const plan = planUpdate(req.updateBlockIds!, req.document as OmniDocument)[0];
      if (!plan.ok || plan.kind !== "ai") throw new Error("expected an AI plan");
      const origin = { ...table.origin!, refs: plan.refs.map((r) => r.next), generatedHash: contentHash(content) };
      const expected = { type: table.type, content: table.content, origin: table.origin };
      return { documentId: "story", reply: "Updated.", intent: "update", updateBlockIds: req.updateBlockIds, changeSet: { operations: [{ op: "updateBlock", id: "grid1", expected, changes: { content, origin } }] } } as unknown as AssistantResponse;
    });
    const sent = await chat.getState().requestUpdate(["grid1"], { rowKey: keysOf(doc)[3] });
    expect(sent.sent).toBe(true);
    const proposal = lastProposal(chat);
    const next = (proposal.changeSet.operations[0] as { changes: { content: { rows: string[][] } } }).changes.content.rows;
    expect(next[3]).toEqual(rowsOf(doc)[3].map((c) => `${c}*`));
    for (const i of [0, 1, 2, 4, 5]) expect(next[i]).toEqual(rowsOf(doc)[i]);
    expect(next[1][2]).toBe("Library entrance (my note)");
    expect(classifyChangeSet(proposal.changeSet, doc).needsConfirmation).toBe(false);
  });

  /** Scenario for the next tests: Scene 2 edited by hand, Scene 4 changed so that it needs the AI. */
  function needsAiScenario() {
    let doc = withLinkedTable();
    doc = editCell(doc, 1, 2, "Library entrance (my note)");
    const p = doc.blocks.find((b) => b.id === "p4")!;
    doc = setBlock(doc, "p4", { content: (p.content as string).replace("emergency switch", "red lever").replace("11:58 p.m.", "11:57 p.m.") });
    useDocumentStore.setState({ document: doc, undoLog: [], isLoading: false });
    return doc;
  }
  /** An update answer for grid1 with the given rows and keys, as the server would pass it on. */
  function updateAnswer(doc: OmniDocument, req: ChatRequest, rows: string[][], rowKeys: string[]): AssistantResponse {
    const table = tableOf(doc);
    const content = { columns: COLUMNS, rows, rowKeys };
    const plan = planUpdate(req.updateBlockIds!, req.document as OmniDocument)[0];
    if (!plan.ok || plan.kind !== "ai") throw new Error("expected an AI plan");
    const origin = { ...table.origin!, refs: plan.refs.map((r) => r.next), generatedHash: contentHash(content) };
    const expected = { type: table.type, content: table.content, origin: table.origin };
    return { documentId: "story", reply: "Updated.", intent: "update", updateBlockIds: req.updateBlockIds, changeSet: { operations: [{ op: "updateBlock", id: "grid1", expected, changes: { content, origin } }] } } as unknown as AssistantResponse;
  }

  it("Gemini reorders the rows: Scene 4 is taken by key, and after apply and reopen Scene 2's edit is kept", async () => {
    const doc = needsAiScenario();
    const keys = keysOf(doc);
    const chat = chatWith((req) => {
      const rows = rowsOf(doc).map((r) => [...r]);
      rows[3] = ["4", "11:57 p.m.", "Archive control room", "Maya, Leo, Nora, Dr. Vale", "Maya reaches the red lever", "Scene 5 or Scene 6"];
      rows[1] = [...rowsOf(withLinkedTable())[1]]; // Gemini sends back Scene 2 without the hand edit: must be ignored
      const order = [5, 3, 0, 4, 1, 2];
      return updateAnswer(doc, req, order.map((i) => rows[i]), order.map((i) => keys[i]));
    });
    expect((await chat.getState().requestUpdate(["grid1"], { rowKey: keys[3] })).sent).toBe(true);
    const proposal = lastProposal(chat);
    expect(proposal.status).toBe("pending");
    expect(rowsOf(useDocumentStore.getState().document)[3][1]).toBe("11:58 p.m."); // nothing before Apply
    await chat.getState().applyProposal(proposal.id);
    expect(useProposalStore.getState().get(proposal.id)!.status).toBe("applied");
    const reopened = OmniDocumentSchema.parse(JSON.parse(JSON.stringify(useDocumentStore.getState().document))) as OmniDocument;
    const rows = rowsOf(reopened);
    expect(rows[3]).toEqual(["4", "11:57 p.m.", "Archive control room", "Maya, Leo, Nora, Dr. Vale", "Maya reaches the red lever", "Scene 5 or Scene 6"]);
    expect(rows[1][2]).toBe("Library entrance (my note)");
    for (const i of [0, 1, 2, 4, 5]) expect(rows[i]).toEqual(rowsOf(doc)[i]);
    expect(keysOf(reopened)).toEqual(keys);
    expect(derivedTableInfo(tableOf(reopened), reopened)!.rows.map((r) => r.status)).toEqual(["in-sync", "edited", "in-sync", "in-sync", "in-sync", "in-sync"]);
  });

  it.each([
    ["the target key is duplicated", (keys: string[]) => keys.map((k, i) => (i === 5 ? keys[3] : k)), /more than one row/],
    ["the target key is missing", (keys: string[]) => keys.map((k, i) => (i === 3 ? "r-made-up" : k)), /no row with this row's key/],
  ])("Gemini's answer is refused when %s: no proposal, Grid unchanged", async (_label, mangle, message) => {
    const doc = needsAiScenario();
    const keys = keysOf(doc);
    const before = JSON.stringify(useDocumentStore.getState().document);
    const pendingBefore = useProposalStore.getState().pending().length;
    const chat = chatWith((req) => updateAnswer(doc, req, rowsOf(doc).map((r) => r.map((c) => c + "*")), mangle(keys)));
    await chat.getState().requestUpdate(["grid1"], { rowKey: keys[3] });
    expect(chat.getState().messages.some((m) => m.proposalId)).toBe(false);
    expect(useProposalStore.getState().pending().length).toBe(pendingBefore);
    expect(chat.getState().messages.at(-1)!.text).toMatch(message);
    expect(chat.getState().messages.at(-1)!.text).toMatch(/Nothing was changed/);
    expect(JSON.stringify(useDocumentStore.getState().document)).toBe(before);
  });
});
