/**
 * T3.7 verify: ProposalCard coverage that proposalCard.test.ts does not already have.
 * Known gaps (reported, not implemented here): struck-through removals and an "AI-written" label.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ChangeSet } from "@shared/assistant";
import type { OmniDocument } from "@shared/document";
import { ProposalCardView } from "../components/chat/ProposalCard";
import { createProposalStore, type Proposal } from "../store/proposalStore";

const base: OmniDocument = {
  id: "d1",
  title: "Tea",
  schemaVersion: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  blocks: [
    { id: "p1", type: "paragraph", content: "Tea is a drink." },
    { id: "p2", type: "paragraph", content: "It is made from leaves." },
  ],
  relationships: [],
  views: {},
};
const snap = (id: string) => {
  const b = base.blocks.find((x) => x.id === id)!;
  return { type: b.type, content: b.content };
};

const mixed: ChangeSet = {
  operations: [
    { op: "addBlock", block: { id: "n1", type: "concept", content: "Leaves" } },
    { op: "updateBlock", id: "p1", expected: snap("p1"), changes: { content: "Tea is hot." } },
    { op: "deleteBlock", id: "p2", expected: snap("p2") },
  ],
};

function make(changeSet: ChangeSet, over: Partial<Proposal> = {}): Proposal {
  const store = createProposalStore();
  const p = store.getState().add({ kind: "changes", source: "assistant", documentId: "d1", baseDocument: base, reply: "r", changeSet });
  return { ...p, ...over };
}
const render = (p: Proposal) =>
  renderToStaticMarkup(createElement(ProposalCardView, { proposal: p, current: base, onApply: () => undefined, onDiscard: () => undefined }));

describe("ProposalCard coverage (T3.7)", () => {
  it("counts added, updated and deleted blocks together and lists each kind", () => {
    const html = render(make(mixed));
    expect(html).toContain("1 block added");
    expect(html).toContain("1 block updated");
    expect(html).toContain("1 block deleted");
    expect(html).toContain('aria-label="Blocks to add"');
    expect(html).toContain('aria-label="Blocks to update"');
    expect(html).toContain('aria-label="Blocks to delete"');
    expect(html).toContain("Tea is a drink. → Tea is hot.");
  });

  it("second confirmation: the checkbox starts unchecked and Apply starts disabled", () => {
    const html = render(make(mixed));
    expect(html).toMatch(/<input type="checkbox"(?![^>]*checked)[^>]*>/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Apply<\/button>/);
  });

  it("shows warnings only while pending", () => {
    const warned = make(mixed, { warnings: ["Check the leaves claim."] });
    expect(render(warned)).toContain("Check the leaves claim.");
    expect(render({ ...warned, status: "applied" })).not.toContain("Check the leaves claim.");
  });

  it("does not repeat a server warning that equals a risk note", () => {
    const html = render(make(mixed));
    const note = html.match(/aria-label="Original content affected"><li>([^<]+)<\/li>/)?.[1];
    expect(note).toBeTruthy();
    const withDup = render(make(mixed, { warnings: [note!.replace(/&amp;/g, "&")] }));
    expect(withDup.split(note!).length).toBe(html.split(note!).length);
  });

  it("caps long lists at five and says how many more", () => {
    const many: ChangeSet = {
      operations: Array.from({ length: 7 }, (_, i) => ({ op: "addBlock" as const, block: { id: `n${i}`, type: "concept" as const, content: `C${i}` } })),
    };
    const html = render(make(many));
    expect(html).toContain("7 blocks added");
    expect(html).toContain("…and 2 more");
  });

  it.todo("GAP: removals are rendered struck through (currently plain '- type: text', no <del> or line-through)");
  it.todo("GAP: an explicit AI-written label on proposed content (none exists in ProposalCard.tsx)");
});
