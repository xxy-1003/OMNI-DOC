/**
 * T7.6: the derived-sheet banner (source, link status, Update from text, Open source, Detach), the
 * row link indicators, and the rule that rendering never writes and nothing refreshes by itself.
 * The banner actions must use the same store paths as the NodeInspector.
 * **Validates: Requirements NR9.6**
 * No server, no Gemini.
 */
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { OmniDocument } from "@shared/document";

const { saveDocument } = vi.hoisted(() => ({ saveDocument: vi.fn(async (d: unknown) => d) }));
vi.mock("../services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/api")>()),
  saveDocument,
  getDocument: async () => {
    throw new Error("not mocked");
  },
  getAllDocuments: async () => [],
  createDocument: async () => {
    throw new Error("not mocked");
  },
  checkBackendHealth: async () => ({ ok: true }),
  generateAIDocument: async () => {
    throw new Error("not mocked");
  },
  editAIDocument: async () => {
    throw new Error("not mocked");
  },
}));

import { DerivedTableEditor } from "../components/grid/DerivedTableEditor";
import { derivedSheetModel, runSheetAction } from "../components/grid/derivedSheetModel";
import { inspectorModel, runDetach, runOpenSource, runUpdateFromText } from "../components/shared/nodeInspectorModel";
import { derivedTableInfo } from "../core/views/derivedRows";
import { linkStatusLabel } from "../core/views/linkStatus";
import { useDocumentStore } from "../store/documentStore";
import { useNavigationStore } from "../store/navigationStore";
import { useProposalStore } from "../store/proposalStore";
import "../store/proposalFreshness";
import { changeSourceItem, editRowCell, makeDerivedDoc, mapBlock, tableOf, termEntry } from "./helpers/updateFixtures";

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

const seed = (d: OmniDocument) => {
  useDocumentStore.setState({ document: d, documents: [d], isLoading: false, isSaving: false, error: null, undoLog: [] });
  useProposalStore.getState().clear();
  useNavigationStore.getState().clearOpenSource();
  saveDocument.mockClear();
};
const cur = () => useDocumentStore.getState().document;
const render = (d: OmniDocument) => renderToStaticMarkup(createElement(DerivedTableEditor, { block: tableOf(d) }));
const plain = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
/** Source of the third glossary entry changed, so row 3 reads "source changed". */
const changed = () => changeSourceItem(makeDerivedDoc(2, 3), "G1", 2, termEntry(2, " revised"));
const brokenShape = (d: OmniDocument) => mapBlock(d, tableOf(d).id, (b) => ({ ...b, origin: { ...b.origin!, shape: { columns: 5 } } }));

beforeEach(() => seed(makeDerivedDoc(2, 3)));

describe("derived-sheet banner", () => {
  it("shows the source and the link status in plain words (linkStatusLabel)", () => {
    const d = changed();
    seed(d);
    const model = derivedSheetModel(tableOf(d), d)!;
    expect(model.status).toBe("source-changed");
    expect(model.statusLabel).toBe(linkStatusLabel("source-changed"));
    expect(model.sources.join(" ")).toContain("Stomata");
    const html = render(d);
    expect(html).toContain('aria-label="Sheet source"');
    expect(html).toContain('data-link-status="source-changed"');
    expect(plain(html)).toContain(`Link: ${linkStatusLabel("source-changed")}`);
    expect(plain(html)).toContain("Stomata");
  });

  it("offers Update from text, Open source and Detach, all enabled for a live derived table", () => {
    const html = render(changed());
    for (const label of ["Update from text", "Open source", "Detach"]) {
      expect(html).toMatch(new RegExp(`<button(?![^>]*disabled)[^>]*>${label}</button>`));
    }
  });

  it("a table that was not made from a source has no banner", () => {
    const d = makeDerivedDoc(2, 3);
    const plainTable = { id: "tp", type: "table", content: { columns: ["A"], rows: [["1"]] } } as OmniDocument["blocks"][number];
    const withPlain = { ...d, blocks: [...d.blocks, plainTable] };
    seed(withPlain);
    expect(derivedSheetModel(plainTable, withPlain)).toBeNull();
    expect(renderToStaticMarkup(createElement(DerivedTableEditor, { block: plainTable }))).not.toContain("sheet-banner");
  });

  it("a detached table shows 'detached' and offers neither Update from text nor Detach", async () => {
    const d = makeDerivedDoc(2, 3);
    seed(d);
    expect((await runDetach(tableOf(d).id)).ok).toBe(true);
    const html = render(cur());
    expect(plain(html)).toContain("detached");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Update from text<\/button>/);
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Detach<\/button>/);
    expect(html).not.toContain("Update row");
  });
});

describe("row link indicators", () => {
  it("each row with a link shows its status from derivedRows, and only the changed row offers Update row", () => {
    const d = changed();
    const info = derivedTableInfo(tableOf(d), d)!;
    expect(info.rows.map((r) => r.status)).toEqual(["in-sync", "in-sync", "source-changed"]);
    const model = derivedSheetModel(tableOf(d), d)!;
    expect(model.rows.map((r) => [r.status, r.label, r.canUpdate])).toEqual([
      ["in-sync", linkStatusLabel("in-sync"), false],
      ["in-sync", linkStatusLabel("in-sync"), false],
      ["source-changed", linkStatusLabel("source-changed"), true],
    ]);
    seed(d);
    const html = render(d);
    expect((html.match(/data-row-status="/g) ?? []).length).toBe(3);
    expect((html.match(/data-row-status="source-changed"/g) ?? []).length).toBe(1);
    expect((html.match(/Update row/g) ?? []).length).toBe(1);
  });

  it("an edited row is marked edited and gets no Update row while its source is unchanged", () => {
    const d = editRowCell(makeDerivedDoc(2, 3), 0, 1, "my own words");
    seed(d);
    const model = derivedSheetModel(tableOf(d), d)!;
    expect(model.rows[0]).toMatchObject({ status: "edited", edited: true, canUpdate: false });
    const html = render(d);
    expect(html).toContain('data-row-status="edited"');
    expect(html).not.toContain("Update row");
  });

  it("an edited row whose source also changed can be updated, after review and confirmation", () => {
    const d = editRowCell(changed(), 2, 1, "my own words");
    const row = derivedSheetModel(tableOf(d), d)!.rows[2];
    expect(row).toMatchObject({ status: "edited-and-source-changed", edited: true, canUpdate: true });
  });

  it("mapping broken: banner and warning, no row status, no row action, no Update from text", () => {
    const d = brokenShape(changed());
    seed(d);
    const model = derivedSheetModel(tableOf(d), d)!;
    expect(model.mappingBroken).toBe(true);
    expect(model.canUpdateFromText).toBe(false);
    expect(model.rows.every((r) => r.key === null && r.status === null && !r.canUpdate)).toBe(true);
    const html = render(d);
    expect(html).toContain("Mapping broken");
    expect(html).not.toContain("Update row");
    expect(html).not.toContain("data-row-status=");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Update from text<\/button>/);
  });
});

describe("banner actions use the same store paths as the NodeInspector", () => {
  it("Update from text builds the same Proposal as the inspector, and changes no document", async () => {
    const d = changed();
    seed(d);
    const before = JSON.stringify(d);
    const out = await runSheetAction("update", tableOf(d), { gridDraftPending: false });
    expect(out.kind).toBe("proposal");
    expect(JSON.stringify(cur())).toBe(before);
    expect(saveDocument).not.toHaveBeenCalled();
    const [fromSheet] = Object.values(useProposalStore.getState().proposals);

    useProposalStore.getState().clear();
    const viaInspector = await runUpdateFromText(tableOf(d), { view: "grid", gridDraftPending: false });
    expect(viaInspector.kind).toBe("proposal");
    const [fromInspector] = Object.values(useProposalStore.getState().proposals);
    expect(fromSheet.update!.blocks.map((b) => [b.blockId, b.after])).toEqual(fromInspector.update!.blocks.map((b) => [b.blockId, b.after]));
    expect(fromSheet.update!.requiresConfirmation).toBe(fromInspector.update!.requiresConfirmation);
  });

  it("Update from text on a table with nothing to update is refused with the inspector's message", async () => {
    const d = makeDerivedDoc(2, 3);
    seed(d);
    const viaSheet = await runSheetAction("update", tableOf(d), { gridDraftPending: false });
    const viaInspector = await runUpdateFromText(tableOf(d), { view: "grid" });
    expect(viaSheet.kind).toBe("message");
    expect(viaInspector.kind).toBe("refused");
    expect(viaSheet.kind === "message" && viaInspector.kind === "refused" && viaSheet.message === viaInspector.message).toBe(true);
    expect(Object.keys(useProposalStore.getState().proposals)).toEqual([]);
  });

  it("Update from text is refused while a Grid draft is open", async () => {
    const d = changed();
    seed(d);
    const out = await runSheetAction("update", tableOf(d), { gridDraftPending: true });
    expect(out).toMatchObject({ kind: "message" });
    expect(Object.keys(useProposalStore.getState().proposals)).toEqual([]);
  });

  it("Open source asks the navigation store for the same source block as the inspector", async () => {
    const d = changed();
    seed(d);
    expect(inspectorModel(tableOf(d), d)!.canOpenSource).toBe(true);
    await runSheetAction("open", tableOf(d), { gridDraftPending: false });
    const viaSheet = useNavigationStore.getState().openSourceRequest;
    expect(viaSheet?.blockId).toBe("G1");
    useNavigationStore.getState().clearOpenSource();
    expect(runOpenSource(tableOf(d))).toBe(true);
    expect(useNavigationStore.getState().openSourceRequest?.blockId).toBe(viaSheet?.blockId);
    expect(JSON.stringify(cur())).toBe(JSON.stringify(d)); // navigation writes nothing
  });

  it("Detach cuts the link through the store, like the inspector, and keeps the table content", async () => {
    const d = changed();
    seed(d);
    const rowsBefore = (tableOf(d).content as { rows: string[][] }).rows;
    const out = await runSheetAction("detach", tableOf(d), { gridDraftPending: false });
    expect(out).toEqual({ kind: "message", message: "Detached from the text." });
    const after = cur().blocks.find((b) => b.id === tableOf(d).id)!;
    expect(after.origin?.detached).toBe(true);
    expect((after.content as { rows: string[][] }).rows).toEqual(rowsBefore);
    expect(inspectorModel(after, cur())).toMatchObject({ detached: true, canDetach: false, canUpdateFromText: false });
    // The same second call fails the same way for both paths.
    expect((await runDetach(after.id)).ok).toBe(false);
  });
});

describe("rendering never writes and nothing refreshes by itself", () => {
  it("rendering the banner, indicators and a broken mapping leaves the document, Proposals, undo log, navigation and storage alone", () => {
    for (const d of [changed(), editRowCell(changed(), 0, 1, "mine"), brokenShape(changed())]) {
      seed(d);
      const snapshot = JSON.stringify(d);
      derivedSheetModel(tableOf(d), d);
      render(d);
      render(d);
      expect(cur()).toBe(d);
      expect(JSON.stringify(cur())).toBe(snapshot);
      expect(Object.keys(useProposalStore.getState().proposals)).toEqual([]);
      expect(useDocumentStore.getState().undoLog).toEqual([]);
      expect(useNavigationStore.getState().openSourceRequest).toBeNull();
      expect(saveDocument).not.toHaveBeenCalled();
    }
  });
});
