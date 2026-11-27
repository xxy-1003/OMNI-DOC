/**
 * T6.6 / T6.7: NodeInspector, status badges, Open source, explicit actions, and derived-table row
 * statuses with the per-row update. Design §8.2, §8.3, §10.3. The api module is mocked (no network).
 */
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { OmniDocument } from "@shared/document";

const mockSave = vi.fn<(doc: OmniDocument) => Promise<OmniDocument>>();

vi.mock("../services/api", () => ({
  saveDocument: (doc: OmniDocument) => mockSave(doc),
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

import { hashValue } from "../core/document/hash";
import { derivedTableInfo } from "../core/views/derivedRows";
import { contentHash, linkStatus } from "../core/views/linkStatus";
import { planUpdate } from "../core/views/sync";
import { PushConfirmDialog } from "../components/shared/PushConfirmDialog";
import { NodeInspector } from "../components/shared/NodeInspector";
import { SvgLinkBadge } from "../components/shared/LinkStatusBadge";
import { sourceBadgeLabel } from "../components/shared/linkBadge";
import {
  inspectorModel,
  runChooseSource,
  runDetach,
  runKeepMine,
  runOpenSource,
  runPush,
  runUpdateFromText,
} from "../components/shared/nodeInspectorModel";
import { DerivedTableEditor } from "../components/grid/DerivedTableEditor";
import { MindMapView } from "../components/mindmap/MindMapView";
import { FlowchartView } from "../components/flowchart/FlowchartView";
import { pushPlan } from "../core/views/push";
import { useDocumentStore } from "../store/documentStore";
import { useNavigationStore } from "../store/navigationStore";
import { useProposalStore } from "../store/proposalStore";
import { useSelectionStore } from "../store/selectionStore";

// zustand's server snapshot ignores state preset with setState(); use the live snapshot instead.
const reactApi = React as unknown as {
  useSyncExternalStore: <T>(sub: (cb: () => void) => () => void, get: () => T, getServer?: () => T) => T;
};
const originalUseSyncExternalStore = reactApi.useSyncExternalStore;
beforeAll(() => {
  reactApi.useSyncExternalStore = (sub, get) => originalUseSyncExternalStore(sub, get, get);
});
afterAll(() => {
  reactApi.useSyncExternalStore = originalUseSyncExternalStore;
});

const ITEM = "Reset your password";
const LIST = [ITEM, "Contact support", "Log out"];
const rowOf = (entry: string) => {
  const [term, ...rest] = entry.split(": ");
  return [term, rest.join(": ")];
};

function makeDoc(items: string[] = LIST): OmniDocument {
  const tableItems = ["Alpha: first thing", "Bravo: second thing"];
  const rows = tableItems.map(rowOf);
  const rowRefs = Object.fromEntries(
    tableItems.map((t, i) => [`r${i + 1}`, { text: t, aligned: t, generatedHash: hashValue(rows[i]) }]),
  );
  const content = { columns: ["Term", "Description"], rows, rowKeys: ["r1", "r2"] };
  return {
    id: "doc-1",
    title: "Title",
    schemaVersion: 1,
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
    blocks: [
      { id: "s1", type: "list", content: items },
      { id: "s2", type: "list", content: tableItems },
      { id: "c1", type: "concept", content: ITEM, origin: { method: "rule", generatedHash: contentHash(ITEM), refs: [{ kind: "item", blockId: "s1", text: ITEM, aligned: ITEM }] } },
      { id: "c2", type: "concept", content: "Free", origin: { method: "ai-new", refs: [] } },
      { id: "c3", type: "concept", content: "Mine", origin: { method: "ai", refs: [{ kind: "item", blockId: "s1", text: "Log out", aligned: "Log out" }] } },
      { id: "p1", type: "process", content: "Contact support", origin: { method: "rule", generatedHash: contentHash("Contact support"), refs: [{ kind: "item", blockId: "s1", text: "Contact support", aligned: "Contact support" }] } },
      {
        id: "t1",
        type: "table",
        content,
        origin: {
          method: "rule",
          generatedHash: contentHash(content),
          delimiter: ":",
          shape: { columns: 2 },
          rowRefs,
          refs: [{ kind: "block", blockId: "s2", text: contentHash(tableItems), aligned: contentHash(tableItems) }],
        },
      },
    ],
    relationships: [],
    views: { mindMap: { nodePositions: {} }, flowchart: { nodePositions: {} } },
  } as unknown as OmniDocument;
}

const seed = (doc: OmniDocument) => {
  useDocumentStore.setState({ document: doc, documents: [doc], isLoading: false, isSaving: false, error: null, undoLog: [] });
  useSelectionStore.getState().clearSelection();
  useProposalStore.setState({ proposals: {}, order: [] });
  useNavigationStore.getState().clearOpenSource();
  mockSave.mockReset();
  mockSave.mockImplementation(async (d) => d);
};
const cur = () => useDocumentStore.getState().document;
const get = (doc: OmniDocument, id: string) => doc.blocks.find((b) => b.id === id)!;
const withSource = (items: string[]) => ({ ...makeDoc(), blocks: makeDoc().blocks.map((b) => (b.id === "s1" ? { ...b, content: items } : b)) }) as OmniDocument;
const withoutS1 = () => ({ ...makeDoc(), blocks: makeDoc().blocks.filter((b) => b.id !== "s1") }) as OmniDocument;
const plain = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

beforeEach(() => seed(makeDoc()));

describe("status badges", () => {
  it("label only source changed, source unclear and source missing states", () => {
    expect(sourceBadgeLabel("source-changed")).toBe("source changed");
    expect(sourceBadgeLabel("missing")).toBe("source missing");
    expect(sourceBadgeLabel("unresolved")).toBe("source unclear");
    for (const s of ["in-sync", "edited", "authored", "detached", "ai-new"] as const) expect(sourceBadgeLabel(s)).toBe("");
    expect(renderToStaticMarkup(createElement("svg", null, createElement(SvgLinkBadge, { status: "in-sync", x: 0, y: 0 })))).not.toContain("<text");
  });

  it("Mind Map and Flowchart nodes show the badge for a changed or missing source, and none when in step", () => {
    seed(withSource(["Reset your password now", "Contact support", "Log out"]));
    expect(plain(renderToStaticMarkup(createElement(MindMapView)))).toContain("source changed");
    expect(plain(renderToStaticMarkup(createElement(FlowchartView)))).not.toContain("source changed");
    seed(withoutS1());
    expect(renderToStaticMarkup(createElement(MindMapView))).toContain('data-link-status="missing"');
    expect(plain(renderToStaticMarkup(createElement(FlowchartView)))).toContain("source missing");
    seed(makeDoc());
    expect(renderToStaticMarkup(createElement(MindMapView))).not.toContain("link-badge-svg");
  });

  it("shows an unclear source when two source items fit equally well", () => {
    seed(withSource(["Reset your password A", "Reset your password B", "Log out"]));
    expect(inspectorModel(get(cur(), "c1"), cur())?.status).toBe("unresolved");
    expect(plain(renderToStaticMarkup(createElement(MindMapView)))).toContain("source unclear");
  });
});

describe("inspector model and markup", () => {
  it("has nothing to inspect for an authored block, and little for an AI-new one", () => {
    expect(inspectorModel(get(cur(), "s1"), cur())).toBeNull();
    const m = inspectorModel(get(cur(), "c2"), cur())!;
    expect(m.canUpdateFromText).toBe(false);
    expect(m.canOpenSource).toBe(false);
    expect(m.push).toBeNull();
  });

  it("reports status, excerpt and the offered actions", () => {
    seed(withSource(["Reset your password now", "Contact support", "Log out"]));
    const m = inspectorModel(get(cur(), "c1"), cur())!;
    expect(m.status).toBe("source-changed");
    expect(m.excerpts[0].text).toBe(ITEM);
    expect(m).toMatchObject({ canOpenSource: true, canUpdateFromText: true, canKeepMine: true, canDetach: true });
    expect(m.push && !m.push.ok && m.push.reason).toBe("source-changed");
  });

  it("renders status, excerpt and every action button", () => {
    seed(withSource(["Reset your password now", "Contact support", "Log out"]));
    const html = renderToStaticMarkup(createElement(NodeInspector, { blockId: "c1" }));
    const text = plain(html);
    for (const label of ["source changed", ITEM, "Open source", "Update from text", "Keep mine", "Detach", "Update text to match"]) expect(text).toContain(label);
    expect(renderToStaticMarkup(createElement(NodeInspector, { blockId: "s1" }))).toBe("");
  });

  it("offers candidates to choose from when the source is unclear", () => {
    seed(withSource(["Reset your password A", "Reset your password B", "Log out"]));
    const m = inspectorModel(get(cur(), "c1"), cur())!;
    expect(m.choices[0]?.state).toBe("unresolved");
    expect(m.choices[0].candidates.length).toBeGreaterThan(0);
    expect(plain(renderToStaticMarkup(createElement(NodeInspector, { blockId: "c1" })))).toContain("Choose where it comes from");
  });
});

describe("explicit actions", () => {
  it("rendering and status computation never change the document", () => {
    seed(withSource(["Reset your password now", "Contact support", "Log out"]));
    const before = JSON.stringify(cur());
    renderToStaticMarkup(createElement(NodeInspector, { blockId: "c1" }));
    renderToStaticMarkup(createElement(MindMapView));
    expect(JSON.stringify(cur())).toBe(before);
    expect(mockSave).not.toHaveBeenCalled();
    expect(useProposalStore.getState().order).toEqual([]);
  });

  it("Keep mine clears 'source changed' and leaves content alone", async () => {
    seed(withSource(["Reset your password now", "Contact support", "Log out"]));
    expect(await runKeepMine("c1")).toEqual({ ok: true });
    expect(linkStatus(get(cur(), "c1"), cur())).toBe("in-sync");
    expect(get(cur(), "c1").content).toBe(ITEM);
  });

  it("Detach cuts the link, and the inspector then offers no update", async () => {
    expect(await runDetach("c1")).toEqual({ ok: true });
    expect(get(cur(), "c1").origin?.detached).toBe(true);
    const m = inspectorModel(get(cur(), "c1"), cur())!;
    expect(m).toMatchObject({ detached: true, canUpdateFromText: false, canDetach: false, canKeepMine: false });
    expect((await runDetach("c1")).ok).toBe(false);
  });

  it("Choose source replaces only the unclear ref", async () => {
    seed(withoutS1());
    const choice = inspectorModel(get(cur(), "c1"), cur())!.choices[0];
    expect(choice.state).toBe("missing");
    const cand = choice.candidates[0];
    expect(cand).toBeDefined();
    expect(await runChooseSource("c1", choice.refIndex, cand)).toEqual({ ok: true });
    expect(get(cur(), "c1").origin!.refs[0]).toMatchObject({ blockId: cand.blockId, text: cand.text, aligned: cand.text });
    expect(get(cur(), "c1").content).toBe(ITEM);
  });

  it("Open source requests Text with the source block, or no block for the title", () => {
    expect(runOpenSource(get(cur(), "c1"))).toBe(true);
    expect(useNavigationStore.getState().openSourceRequest?.blockId).toBe("s1");
    useNavigationStore.getState().clearOpenSource();
    seed(withoutS1());
    expect(runOpenSource(get(cur(), "c1"))).toBe(false);
    expect(useNavigationStore.getState().openSourceRequest).toBeNull();
    const titled = { ...makeDoc(), blocks: [{ id: "c9", type: "concept", content: "Title", origin: { method: "rule", refs: [{ kind: "title", text: "Title", aligned: "Title" }] } }] } as unknown as OmniDocument;
    expect(runOpenSource(get(titled, "c9"))).toBe(true);
    expect(useNavigationStore.getState().openSourceRequest?.blockId).toBeNull();
  });

  it("Update from text builds a Proposal and changes nothing until it is applied", async () => {
    seed(withSource(["Reset your password now", "Contact support", "Log out"]));
    const before = JSON.stringify(cur());
    const r = await runUpdateFromText(get(cur(), "c1"));
    expect(r.kind).toBe("proposal");
    expect(JSON.stringify(cur())).toBe(before);
    const p = Object.values(useProposalStore.getState().proposals)[0];
    expect(p.source).toBe("update");
    expect(p.update?.blocks[0]).toMatchObject({ blockId: "c1", needsConfirmation: false });
  });

  it("an edited block needs the second confirmation", async () => {
    const doc = withSource(["Reset your password now", "Contact support", "Log out"]);
    seed({ ...doc, blocks: doc.blocks.map((b) => (b.id === "c1" ? { ...b, content: "My own words" } : b)) } as OmniDocument);
    const r = await runUpdateFromText(get(cur(), "c1"));
    expect(r.kind).toBe("proposal");
    expect(Object.values(useProposalStore.getState().proposals)[0].update?.requiresConfirmation).toBe(true);
  });

  it("flags an AI block with an unknown baseline, which the update confirm panel will confirm twice", () => {
    seed(withSource(["Reset your password", "Contact support", "log out"]));
    const m = inspectorModel(get(cur(), "c3"), cur())!;
    expect(m.baselineUnknown).toBe(true);
    expect(m.edited).toBe(false);
    expect(planUpdate(["c3"], cur())[0]).toMatchObject({ ok: true, kind: "ai", needsConfirmation: true });
  });

  it("a detached or source-missing block is refused", async () => {
    await runDetach("c1");
    const r = await runUpdateFromText(get(cur(), "c1"));
    expect(r).toMatchObject({ kind: "refused" });
  });
});

describe("Update text to match (push)", () => {
  it("the dialog confirms with the plan it displayed", () => {
    const edited = { ...makeDoc(), blocks: makeDoc().blocks.map((b) => (b.id === "c1" ? { ...b, content: "Reset your account" } : b)) } as OmniDocument;
    const plan = pushPlan("c1", edited);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const onConfirm = vi.fn();
    const tree = PushConfirmDialog({ plan, onConfirm, onCancel: () => undefined }) as React.ReactElement<{ children: React.ReactNode }>;
    const find = (node: unknown): React.ReactElement<{ onClick?: () => void; children?: unknown }> | null => {
      if (!React.isValidElement(node)) return Array.isArray(node) ? node.map(find).find(Boolean) ?? null : null;
      const el = node as React.ReactElement<{ onClick?: () => void; children?: unknown }>;
      if (el.type === "button" && el.props.children === "Confirm") return el;
      return find(el.props.children);
    };
    find(tree)!.props.onClick!();
    expect(onConfirm).toHaveBeenCalledWith(plan);
  });

  it("pushes only with the shown plan: the source text and the derived origin change", async () => {
    const edited = { ...makeDoc(), blocks: makeDoc().blocks.map((b) => (b.id === "c1" ? { ...b, content: "Reset your account" } : b)) } as OmniDocument;
    seed(edited);
    const shown = pushPlan("c1", cur());
    if (!shown.ok) throw new Error(shown.message);
    const res = await runPush("c1", shown);
    expect(res, JSON.stringify(res)).toMatchObject({ ok: true });
    expect(get(cur(), "s1").content).toEqual(["Reset your account", "Contact support", "Log out"]);
    expect(linkStatus(get(cur(), "c1"), cur())).toBe("in-sync");
  });

  it("refuses a plan that is no longer what the document would produce (stale)", async () => {
    const edited = { ...makeDoc(), blocks: makeDoc().blocks.map((b) => (b.id === "c1" ? { ...b, content: "Reset your account" } : b)) } as OmniDocument;
    seed(edited);
    const shown = pushPlan("c1", cur());
    if (!shown.ok) throw new Error(shown.message);
    await useDocumentStore.getState().updateContentBlock("c1", { content: "Something else" });
    const res = await runPush("c1", shown);
    expect(res).toMatchObject({ ok: false, reason: "stale" });
    expect(get(cur(), "s1").content).toEqual(LIST);
  });
});

describe("T6.7 derived table rows", () => {
  const changedTable = () => {
    const items = ["alpha: first thing", "Bravo: second thing"];
    const doc = makeDoc();
    return { ...doc, blocks: doc.blocks.map((b) => (b.id === "s2" ? { ...b, content: items } : b)) } as OmniDocument;
  };

  it("derives a status for each row from rowRefs", () => {
    expect(derivedTableInfo(get(makeDoc(), "t1"), makeDoc())).toEqual({
      mappingBroken: false,
      rows: [{ key: "r1", status: "in-sync" }, { key: "r2", status: "in-sync" }],
    });
    const doc = changedTable();
    expect(derivedTableInfo(get(doc, "t1"), doc)!.rows.map((r) => r.status)).toEqual(["source-changed", "in-sync"]);
    expect(derivedTableInfo(get(makeDoc(), "c1"), makeDoc())).toBeNull();
  });

  it("marks an edited row", () => {
    const doc = makeDoc();
    const t = get(doc, "t1");
    const content = { ...(t.content as object), rows: [["Alpha", "mine"], ["Bravo", "second thing"]] };
    const edited = { ...doc, blocks: doc.blocks.map((b) => (b.id === "t1" ? { ...b, content } : b)) } as OmniDocument;
    expect(derivedTableInfo(get(edited, "t1"), edited)!.rows.map((r) => r.status)).toEqual(["edited", "in-sync"]);
  });

  it("reports 'mapping broken' when the shape, row keys or source no longer fit, and shows no row status", () => {
    const doc = makeDoc();
    const t = get(doc, "t1");
    const variants: Array<Record<string, unknown>> = [
      { origin: { ...t.origin, shape: { columns: 3 } } },
      { content: { ...(t.content as object), rowKeys: ["r1"] } },
      { content: { columns: ["A", "B", "C"], rows: [["1", "2", "3"], ["4", "5", "6"]], rowKeys: ["r1", "r2"] } },
    ];
    for (const v of variants) {
      const broken = { ...doc, blocks: doc.blocks.map((b) => (b.id === "t1" ? { ...b, ...v } : b)) } as OmniDocument;
      const info = derivedTableInfo(get(broken, "t1"), broken)!;
      expect(info.mappingBroken).toBe(true);
      expect(info.rows.every((r) => r.status === null && r.key === null)).toBe(true);
    }
  });

  it("planUpdate with a row key plans just that row", () => {
    const doc = changedTable();
    const plan = planUpdate(["t1"], doc, { rowKey: "r1" })[0];
    expect(plan.ok && plan.kind === "rule" && plan.rows?.map((r) => [r.key, r.action])).toEqual([["r1", "update"], ["r2", "skipped"]]);
    const all = planUpdate(["t1"], doc)[0];
    expect(all.ok && all.kind === "rule" && all.rows?.map((r) => r.action)).toEqual(["update", "unchanged"]);
  });

  it("Update row builds a Proposal for that row only, and nothing is refreshed on its own", async () => {
    seed(changedTable());
    const before = JSON.stringify(cur());
    const r = await runUpdateFromText(get(cur(), "t1"), { view: "grid", rowKey: "r1" });
    expect(r.kind).toBe("proposal");
    expect(JSON.stringify(cur())).toBe(before);
    const info = Object.values(useProposalStore.getState().proposals)[0].update!;
    expect(info.rowKey).toBe("r1");
    expect(info.blocks[0].after).toContain("first thing");
    expect(info.blocks[0].after).not.toContain("second");
  });

  it("the Grid shows row statuses, Update row, and the mapping broken banner", () => {
    const doc = changedTable();
    seed(doc);
    const t = get(doc, "t1");
    const props = {
      block: t,
      blockId: "t1",
      table: t.content as never,
      readOnly: false,
      editing: null,
      selected: null,
      onSelect: () => undefined,
      onStartEdit: () => undefined,
      onEditChange: () => undefined,
      onCommit: () => undefined,
      onCancel: () => undefined,
      onOperation: () => undefined,
      onExit: () => undefined,
    };
    const html = renderToStaticMarkup(createElement(DerivedTableEditor, props));
    expect(plain(html)).toContain("source changed");
    expect((html.match(/Update row/g) ?? []).length).toBe(1);
    expect(html).not.toContain("Mapping broken");

    const broken = { ...doc, blocks: doc.blocks.map((b) => (b.id === "t1" ? { ...b, origin: { ...b.origin, shape: { columns: 5 } } } : b)) } as OmniDocument;
    seed(broken);
    const brokenHtml = renderToStaticMarkup(createElement(DerivedTableEditor, { ...props, block: get(broken, "t1") }));
    expect(brokenHtml).toContain("Mapping broken");
    expect(brokenHtml).not.toContain("Update row");
  });
});
