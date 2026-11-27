/**
 * Phase 3: what the user sees before choosing Apply or Discard. Headless markup tests.
 */
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ChangeSet } from "@shared/assistant";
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

import { ProposalCardView } from "../components/chat/ProposalCard";
import { ChatPanel } from "../components/chat/ChatPanel";
import { captureFreshness } from "../core/document";
import { useChatStore } from "../store/chatStore";
import { useDocumentStore } from "../store/documentStore";
import { useProposalStore, type Proposal } from "../store/proposalStore";

// Use the live snapshot as the server snapshot so renders reflect preset store state.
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

const base: OmniDocument = {
  id: "d1",
  title: "Tea",
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks: [
    { id: "p1", type: "paragraph", content: "Tea is a drink." },
    { id: "p2", type: "paragraph", content: "It is made from leaves." },
    { id: "c1", type: "concept", content: "Idea", origin: { method: "ai-new", refs: [] } },
  ],
  relationships: [],
  views: {},
};

const snap = (id: string) => {
  const b = base.blocks.find((x) => x.id === id)!;
  return { type: b.type, content: b.content };
};

function proposal(changeSet: ChangeSet, over: Partial<Proposal> = {}): Proposal {
  return {
    id: "pr1",
    kind: "changes",
    source: "assistant",
    documentId: "d1",
    baseDocument: base,
    freshness: captureFreshness(base, changeSet),
    reply: "Done.",
    changeSet,
    warnings: [],
    selectedBlockIds: [],
    createdAt: 0,
    status: "pending",
    ...over,
  };
}

const additive: ChangeSet = { operations: [{ op: "addBlock", block: { id: "n1", type: "concept", content: "Leaves" } }] };
const rewrite: ChangeSet = { operations: [{ op: "updateBlock", id: "p1", expected: snap("p1"), changes: { content: "Tea is a hot drink." } }] };
const removal: ChangeSet = { operations: [{ op: "deleteBlock", id: "p2", expected: snap("p2") }] };

function render(p: Proposal, extra: Record<string, unknown> = {}): string {
  return renderToStaticMarkup(createElement(ProposalCardView, { proposal: p, onApply: () => undefined, onDiscard: () => undefined, ...extra }));
}

/** The opening tag and label of the button with this label, or null. */
function button(html: string, label: string): string | null {
  const match = html.match(new RegExp(`<button[^>]*>${label}</button>`));
  return match ? match[0] : null;
}
const disabled = (tag: string | null) => !!tag && /\bdisabled=""/.test(tag);

describe("a pending Proposal", () => {
  it("says nothing has changed yet and offers Apply and Discard", () => {
    const html = render(proposal(additive));
    expect(html).toContain("Nothing has been changed yet");
    expect(html).toContain("Waiting for your review");
    expect(button(html, "Apply")).not.toBeNull();
    expect(button(html, "Discard")).not.toBeNull();
    expect(disabled(button(html, "Apply"))).toBe(false); // additive: no extra approval
    expect(html).not.toContain('type="checkbox"');
    expect(html).toContain("Only adds new content");
  });

  it("shows counts and what will be added", () => {
    const html = render(proposal(additive));
    expect(html).toContain("1 block added");
    expect(html).toContain("+ concept: Leaves");
  });

  it("shows the before and after text of a rewrite, and requires the approval checkbox before Apply", () => {
    const html = render(proposal(rewrite));
    expect(html).toContain("Tea is a drink. → Tea is a hot drink.");
    expect(html).toContain("Changes your original text");
    expect(html).toContain("Rewrites 1 original text block");
    expect(html).toContain('type="checkbox"');
    expect(html).toContain("I approve changing or deleting my original text");
    expect(disabled(button(html, "Apply"))).toBe(true);
    expect(disabled(button(html, "Discard"))).toBe(false);
  });

  it("shows what will be deleted and also requires approval", () => {
    const html = render(proposal(removal));
    expect(html).toContain("- paragraph: It is made from leaves.");
    expect(html).toContain("Deletes 1 original text block");
    expect(html).toContain('data-risk="destructive"');
    expect(disabled(button(html, "Apply"))).toBe(true);
  });

  it("lists server warnings that are not already shown", () => {
    const html = render(proposal(additive, { warnings: ["Take care with the heading."] }));
    expect(html).toContain("Take care with the heading.");
  });

  it("shows the selection and the reason for a change outside it", () => {
    const outside: ChangeSet = {
      operations: [
        { op: "updateBlock", id: "p1", expected: snap("p1"), changes: { content: "x" } },
        { op: "updateBlock", id: "p2", expected: snap("p2"), changes: { content: "y" } },
      ],
    };
    const html = render(
      proposal(outside, { selectedBlockIds: ["p1"], scopeExpansion: { targets: ["p2"], userRequestQuote: "also the second one" } }),
    );
    expect(html).toContain("You selected 1 block.");
    expect(html).toContain("also changes 1 block outside your selection because you asked");
    expect(html).toContain("also the second one");
  });

  it("shows text from the AI as text, never as markup", () => {
    const hostile: ChangeSet = { operations: [{ op: "addBlock", block: { id: "x", type: "paragraph", content: "<img src=x onerror=alert(1)>" } }] };
    const html = render(proposal(hostile));
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });
});

describe("a stale Proposal (status and reasons come from the store)", () => {
  const reasons = [{ kind: "target-changed" as const, id: "p1", message: 'The target block "p1" changed after this proposal was made.' }];
  const stale = (changeSet: ChangeSet, over: Partial<Proposal> = {}) =>
    proposal(changeSet, { status: "stale", staleReasons: reasons, requestMessageId: "u1", ...over });

  it("cannot be applied: it says Out of date, names what changed, and Apply is disabled", () => {
    const html = render(stale(additive), { onRegenerate: () => undefined });
    expect(html).toContain("Out of date");
    expect(html).toContain('role="alert"');
    expect(html).toContain("The target block &quot;p1&quot; changed after this proposal was made.");
    expect(disabled(button(html, "Apply"))).toBe(true);
    expect(button(html, "Discard")).not.toBeNull();
    expect(html).not.toContain("Nothing has been changed yet");
  });

  it("disables the approval checkbox as well as Apply", () => {
    const html = render(stale(rewrite), { onRegenerate: () => undefined });
    expect(html).toMatch(/<input[^>]*type="checkbox"[^>]*disabled=""|<input[^>]*disabled=""[^>]*type="checkbox"/);
    expect(disabled(button(html, "Apply"))).toBe(true);
    // The pending version of the same Proposal has an enabled checkbox.
    expect(render(proposal(rewrite))).not.toMatch(/<input[^>]*disabled=""/);
  });

  it("offers Regenerate, only when the owner supplies the hook, and disables it while a request is running", () => {
    expect(button(render(stale(rewrite), { onRegenerate: () => undefined }), "Regenerate")).not.toBeNull();
    expect(button(render(stale(rewrite)), "Regenerate")).toBeNull();
    const busy = render(stale(rewrite), { chatBusy: true, onRegenerate: () => undefined });
    expect(disabled(button(busy, "Regenerate"))).toBe(true);
  });

  it("a pending Proposal never shows Regenerate", () => {
    expect(button(render(proposal(rewrite), { onRegenerate: () => undefined }), "Regenerate")).toBeNull();
  });

  it("a pending Proposal for another open document cannot be applied", () => {
    const other = render(proposal(additive), { currentDocumentId: "d2" });
    expect(other).toContain("different document");
    expect(disabled(button(other, "Apply"))).toBe(true);
  });
});

describe("fresh, stale and recovered, driven by the real stores", () => {
  // c1 is not original text, so the Proposal needs no approval and Apply is enabled when fresh.
  const renameConcept: ChangeSet = { operations: [{ op: "updateBlock", id: "c1", expected: snap("c1"), changes: { content: "Renamed" } }] };
  const editBlock = (id: string, content: string): OmniDocument => ({
    ...base,
    blocks: base.blocks.map((b) => (b.id === id ? { ...b, content } : b)),
  });
  const renderStored = (id: string) => {
    const p = useProposalStore.getState().get(id)!;
    return render(p, { currentDocumentId: "d1", onRegenerate: () => undefined });
  };

  it("pending, then stale after a relevant manual edit, then pending again when the edit is undone", () => {
    useDocumentStore.setState({ document: base, documents: [base] });
    useProposalStore.getState().clear();
    const { id } = useProposalStore.getState().add({
      kind: "changes",
      source: "assistant",
      documentId: "d1",
      baseDocument: base,
      reply: "Renamed.",
      changeSet: renameConcept,
    });

    const fresh = renderStored(id);
    expect(fresh).toContain("Waiting for your review");
    expect(disabled(button(fresh, "Apply"))).toBe(false);
    expect(button(fresh, "Regenerate")).toBeNull();

    useDocumentStore.setState({ document: editBlock("p1", "elsewhere") }); // unrelated edit
    expect(useProposalStore.getState().get(id)?.status).toBe("pending");

    useDocumentStore.setState({ document: editBlock("c1", "Typed by hand") }); // relevant edit
    const stale = renderStored(id);
    expect(useProposalStore.getState().get(id)?.status).toBe("stale");
    expect(stale).toContain("Out of date");
    expect(stale).toContain("c1");
    expect(disabled(button(stale, "Apply"))).toBe(true);
    expect(button(stale, "Regenerate")).not.toBeNull();

    useDocumentStore.setState({ document: base }); // undo
    const recovered = renderStored(id);
    expect(useProposalStore.getState().get(id)?.status).toBe("pending");
    expect(recovered).toContain("Waiting for your review");
    expect(recovered).not.toContain("Out of date");
    expect(disabled(button(recovered, "Apply"))).toBe(false);
    expect(button(recovered, "Regenerate")).toBeNull();
    useProposalStore.getState().clear();
  });
});
describe("a Proposal that is no longer pending", () => {
  it("applied: no buttons", () => {
    const html = render(proposal(additive, { status: "applied" }));
    expect(html).toContain("Applied");
    expect(button(html, "Apply")).toBeNull();
    expect(button(html, "Discard")).toBeNull();
  });

  it("discarded: says the document was not changed", () => {
    const html = render(proposal(additive, { status: "discarded" }));
    expect(html).toContain("Discarded. Your document was not changed.");
    expect(button(html, "Apply")).toBeNull();
  });

  it("failed: shows why", () => {
    const html = render(proposal(additive, { status: "failed", note: "The proposal refers to blocks that do not exist. Nothing was changed." }));
    expect(html).toContain("Could not be applied");
    expect(html).toContain("do not exist. Nothing was changed.");
    expect(button(html, "Apply")).toBeNull();
  });

  it("shows the last refusal while it stays pending", () => {
    const html = render(proposal(rewrite, { lastError: "This change edits or deletes original content and needs your explicit approval. Nothing was applied." }));
    expect(html).toContain("needs your explicit approval");
  });
});

describe("a Proposal for a new document", () => {
  it("offers Create document and names the document; it needs no approval", () => {
    const html = render(proposal(additive, { kind: "new-document", source: "legacy-generate", newDocumentTitle: "Generated tea" }));
    expect(html).toContain("Proposed new document: Generated tea");
    expect(button(html, "Create document")).not.toBeNull();
    expect(disabled(button(html, "Create document"))).toBe(false);
  });
});

describe("in the chat panel", () => {
  it("a message with a proposal shows its card, with nothing applied", () => {
    useProposalStore.getState().clear();
    const p = useProposalStore.getState().add({
      kind: "changes",
      source: "assistant",
      documentId: "d1",
      baseDocument: base,
      reply: "Here is a change.",
      changeSet: rewrite,
    });
    useChatStore.setState({
      expanded: true,
      messages: [{ id: "m1", role: "assistant", text: "Here is a change.", createdAt: "2026-01-01T00:00:00.000Z", proposalId: p.id }],
    });
    const html = renderToStaticMarkup(createElement(ChatPanel));
    expect(html).toContain("Here is a change.");
    expect(html).toContain("Proposed changes");
    expect(html).toContain("Nothing has been changed yet");
    expect(html).not.toContain("Undo this change");
    useChatStore.setState({ messages: [] });
    useProposalStore.getState().clear();
  });
});
