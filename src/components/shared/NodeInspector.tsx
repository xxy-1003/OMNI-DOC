import { useMemo, useState } from "react";
import { useStore } from "zustand";

import type { OwnerView } from "../../core/document/ownership";
import type { PushPlanOk } from "../../core/views/push";
import { useDocumentStore } from "../../store/documentStore";
import { applyProposal, discardProposal } from "../../store/proposalActions";
import { useProposalStore } from "../../store/proposalStore";
import { regenerateUpdate } from "../../store/updateActions";
import { LinkStatusBadge } from "./LinkStatusBadge";
import {
  inspectorModel,
  runChooseSource,
  runDetach,
  runKeepMine,
  runOpenSource,
  runPush,
  runUpdateFromText,
  type ActionResult,
} from "./nodeInspectorModel";
import { PushConfirmDialog } from "./PushConfirmDialog";
import { UpdateConfirmView } from "./UpdateConfirmPanel";
import "./nodeInspector.css";

/**
 * Details and explicit actions for one derived node (design §8.2, §10.3): status, source excerpt,
 * Open source, Update from text, Keep mine, Detach, Choose source and Update text to match.
 * Every action is a button. Nothing refreshes a block by itself, and nothing here writes Text
 * except the confirmed push, which passes the plan its dialog displayed.
 */
export function NodeInspector({ blockId, view }: { blockId: string; view?: OwnerView }) {
  const document = useDocumentStore((s) => s.document);
  const block = document.blocks.find((b) => b.id === blockId);
  const model = useMemo(() => (block ? inspectorModel(block, document) : null), [block, document]);

  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [proposalId, setProposalId] = useState<string | null>(null);
  const [pushShown, setPushShown] = useState<PushPlanOk | null>(null);
  const [pushError, setPushError] = useState<string | null>(null);
  const proposal = useStore(useProposalStore, (s) => (proposalId ? s.proposals[proposalId] : undefined));

  if (!block || !model) return null;

  const guarded = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };
  const report = (r: ActionResult, done: string) => setMessage(r.ok ? done : r.error);

  const onUpdate = () =>
    void guarded(async () => {
      setMessage(null);
      const r = await runUpdateFromText(block, view ? { view } : {});
      if (r.kind === "proposal") {
        setProposalId(r.proposalId);
      } else if (r.kind === "requested") {
        setMessage("Asked the assistant for an update. Review its proposal in the chat.");
      } else {
        setMessage(r.message);
      }
    });

  const onConfirmPush = (shown: PushPlanOk) =>
    void guarded(async () => {
      const r = await runPush(block.id, shown);
      if (r.ok) {
        setPushShown(null);
        setPushError(null);
        setMessage(r.saveError ? `The text was updated, but saving failed: ${r.saveError}` : "The text was updated. You can undo this.");
      } else {
        setPushError(r.message);
      }
    });

  const live = model.canUpdateFromText;
  const stale = proposal?.status === "stale";

  return (
    <section className="node-inspector" aria-label="Node details" data-block-id={block.id} data-link-status={model.status}>
      <header className="node-inspector__header">
        <strong>Source</strong>
        {model.detached ? <span className="node-inspector__state">detached</span> : null}
        {model.status === "ai-new" ? <span className="node-inspector__state">written by the AI, no source</span> : null}
        <LinkStatusBadge status={model.status} />
        {model.status === "edited" ? <span className="node-inspector__state">{model.statusLabel}</span> : null}
        {model.baselineUnknown ? <span className="node-inspector__state">original unknown</span> : null}
      </header>

      <ul className="node-inspector__excerpts" aria-label="Source text">
        {model.excerpts.map((x) => (
          <li key={x.refIndex} data-ref-kind={x.kind}>
            {x.text === "" ? <em>(empty)</em> : x.text}
          </li>
        ))}
      </ul>

      {model.baselineUnknown ? (
        <p className="node-inspector__message">
          There is no record of what this block was made from. Update from text will ask you to confirm before it overwrites the block.
        </p>
      ) : null}

      <div className="node-inspector__actions">
        <button type="button" className="btn btn--sm" disabled={busy || !model.canOpenSource} onClick={() => runOpenSource(block)}>
          Open source
        </button>
        <button type="button" className="btn btn--sm" disabled={busy || !live} onClick={onUpdate}>
          Update from text
        </button>
        <button
          type="button"
          className="btn btn--sm"
          disabled={busy || !model.canKeepMine}
          onClick={() => void guarded(async () => report(await runKeepMine(block.id), "Kept as it is."))}
        >
          Keep mine
        </button>
        <button
          type="button"
          className="btn btn--sm"
          disabled={busy || !model.canDetach}
          onClick={() => void guarded(async () => report(await runDetach(block.id), "Detached from the text."))}
        >
          Detach
        </button>
        <button
          type="button"
          className="btn btn--sm"
          disabled={busy || !live || !model.push?.ok}
          title={model.push && !model.push.ok ? model.push.message : undefined}
          onClick={() => {
            if (model.push?.ok) {
              setPushError(null);
              setPushShown(model.push);
            }
          }}
        >
          Update text to match
        </button>
      </div>

      {model.choices.map((c) => (
        <div key={c.refIndex} className="node-inspector__choose" role="group" aria-label="Choose source">
          <p>{c.state === "missing" ? "This source is missing." : "This source is unclear."} Choose where it comes from:</p>
          {c.candidates.length === 0 ? <p><em>No similar text was found.</em></p> : null}
          <ul>
            {c.candidates.map((cand) => (
              <li key={`${cand.blockId}:${cand.itemIndex ?? ""}`}>
                <span>{cand.text}</span>{" "}
                <button
                  type="button"
                  className="btn btn--sm"
                  disabled={busy}
                  onClick={() => void guarded(async () => report(await runChooseSource(block.id, c.refIndex, cand), "Source chosen."))}
                >
                  Use this
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}

      {pushShown ? (
        <PushConfirmDialog plan={pushShown} busy={busy} error={pushError} onConfirm={onConfirmPush} onCancel={() => setPushShown(null)} />
      ) : null}

      {proposal && proposal.update && (proposal.status === "pending" || proposal.status === "stale") ? (
        <UpdateConfirmView
          proposal={proposal}
          currentDocumentId={document.id}
          busy={busy}
          onApply={(confirmed) =>
            void guarded(async () => {
              await applyProposal(proposal.id, { confirmed });
            })
          }
          onDiscard={() => {
            discardProposal(proposal.id);
            setProposalId(null);
          }}
          onRegenerate={
            stale
              ? () => {
                  const r = regenerateUpdate(proposal.id, view ? { view } : {});
                  if (r?.ok) setProposalId(r.proposal.id);
                  else setMessage("Nothing to update any more.");
                }
              : undefined
          }
        />
      ) : null}
      {proposal?.status === "applied" ? <p className="node-inspector__message">Updated. You can undo this.</p> : null}

      {message ? (
        <p className="node-inspector__message" role="status">
          {message}
        </p>
      ) : null}
    </section>
  );
}
