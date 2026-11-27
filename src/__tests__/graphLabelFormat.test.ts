/**
 * T9.3: graph labels render inline formatting as <tspan> when not edited (design §11, §10.3, §10.4).
 * Wrapping works on plain text, hover shows the stored string, the edit input shows the markers.
 * Requirements NR11.1, NR11.3, NR11.4, NR11.8.
 */
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { OmniDocument } from "@shared/document";

vi.mock("../services/api", () => ({
  saveDocument: async (d: OmniDocument) => d,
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

import { OmniDocumentSchema } from "../core/document";
import { useDocumentStore } from "../store/documentStore";
import { useSelectionStore } from "../store/selectionStore";
import { MindMapView } from "../components/mindmap/MindMapView";
import { FlowchartView } from "../components/flowchart/FlowchartView";
import { wrapFormattedLabel } from "../components/mindmap/mindmapModel";
import { flowchartFormattedLines } from "../components/flowchart/flowchartLabel";
import { nodeEditValue } from "../components/shared/useNodeEdit";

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

const MAP_LABEL = "**Bold** and *soft* with `code`";
const XSS = '<img src=x onerror=alert(1)> **b**';

function seed(doc: OmniDocument) {
  useDocumentStore.setState({ document: doc, documents: [doc], isLoading: false, isSaving: false, error: null, undoLog: [] });
  useSelectionStore.getState().clearSelection();
}
function makeDoc(blocks: unknown[], relationships: unknown[] = []): OmniDocument {
  return OmniDocumentSchema.parse({
    id: "doc-1",
    title: "T",
    schemaVersion: 1,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    blocks,
    relationships,
    views: {},
  });
}
const renderMap = () => renderToStaticMarkup(createElement(MindMapView));
const renderFlow = () => renderToStaticMarkup(createElement(FlowchartView));
const textOf = (html: string) => html.replace(/<title>[\s\S]*?<\/title>/g, "").replace(/<[^>]*>/g, "");

beforeEach(() => {
  seed(makeDoc([{ id: "c1", type: "concept", content: MAP_LABEL }, { id: "c2", type: "concept", content: XSS }], [
    { id: "e1", sourceBlockId: "c1", targetBlockId: "c2", type: "related", label: "**why**" },
  ]));
});

describe("Mind Map labels", () => {
  it("render bold, italic and code as tspans and hide the markers", () => {
    const out = renderMap();
    expect(out).toMatch(/<tspan[^>]*font-weight="700"[^>]*>Bold<\/tspan>/);
    expect(out).toMatch(/<tspan[^>]*font-style="italic"[^>]*>soft<\/tspan>/);
    expect(out).toMatch(/<tspan[^>]*font-family="monospace"[^>]*>code<\/tspan>/);
    const text = textOf(out);
    expect(text).not.toContain("**Bold**");
    expect(text).not.toContain("`code`");
  });

  it("keeps the stored string in the hover title and renders edge labels with formatting", () => {
    const out = renderMap();
    expect(out).toContain(`<title>${MAP_LABEL}</title>`);
    expect(out).toMatch(/<tspan[^>]*font-weight="700"[^>]*>why<\/tspan>/);
  });

  it("keeps HTML-like text escaped", () => {
    const out = renderMap();
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;img");
  });
});

describe("Flowchart labels", () => {
  beforeEach(() => {
    seed(
      makeDoc(
        [
          { id: "a", type: "process", content: MAP_LABEL },
          { id: "d", type: "decision", content: XSS },
        ],
        [{ id: "r1", sourceBlockId: "a", targetBlockId: "d", type: "branch", label: "*Yes*" }],
      ),
    );
  });

  it("render bold, italic and code as tspans without markers", () => {
    const out = renderFlow();
    expect(out).toMatch(/<tspan[^>]*font-weight="700"[^>]*>Bold<\/tspan>/);
    expect(out).toMatch(/<tspan[^>]*font-style="italic"[^>]*>soft<\/tspan>/);
    expect(out).toMatch(/<tspan[^>]*font-family="monospace"[^>]*>code<\/tspan>/);
    expect(textOf(out)).not.toContain("**Bold**");
  });

  it("shows the stored string on hover and formats edge labels", () => {
    const out = renderFlow();
    expect(out).toContain(`<title>${MAP_LABEL}</title>`);
    expect(out).toMatch(/<tspan[^>]*font-style="italic"[^>]*>Yes<\/tspan>/);
  });

  it("keeps HTML-like text escaped", () => {
    const out = renderFlow();
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;");
  });
});

describe("edit input and wrapping", () => {
  it("the node edit input starts from the stored string with its markers", () => {
    expect(nodeEditValue({ id: "c1", type: "concept", content: MAP_LABEL } as never)).toBe(MAP_LABEL);
    for (const file of ["mindmap/MindMapView.tsx", "flowchart/FlowchartView.tsx"]) {
      expect(readFileSync(`src/components/${file}`, "utf8")).toContain("value={editDraft}");
    }
  });

  it("wraps on plain text, so markers take no width, and keeps formatting on each line", () => {
    const stored = "**aaaa bbbb cccc** dddd eeee";
    const lines = wrapFormattedLabel(stored, 20, 3);
    expect(lines).toHaveLength(2); // 'aaaa bbbb cccc dddd' is 19 plain characters
    const plain = lines.map((l) => flat(null, l));
    expect(plain[0]).toBe("aaaa bbbb cccc dddd");
    expect(plain[1]).toBe("eeee");
    expect(lines[0][0].type).toBe("strong");
  });

  it("ends in an ellipsis on plain text when the label is too long, with formatting kept", () => {
    const lines = flowchartFormattedLines("**one two three four five six seven eight nine ten eleven twelve thirteen fourteen**", false);
    expect(lines).toHaveLength(2);
    const last = flat({ type: "text", value: "" }, lines[1]);
    expect(last.endsWith("…")).toBe(true);
    expect(lines[1][0].type).toBe("strong");
  });
});

function flat(n: unknown, list?: unknown[]): string {
  if (list) return list.map((x) => flat(x)).join("");
  const node = n as { value?: string; children?: unknown[] };
  if (node.value !== undefined) return node.value;
  return (node.children ?? []).map((c) => flat(c)).join("");
}
