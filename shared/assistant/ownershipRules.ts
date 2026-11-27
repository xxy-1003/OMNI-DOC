/**
 * Validator V1: AI output must respect which view owns which content.
 *
 *   - A block the AI adds must be of a type the target view owns.
 *   - A block is never changed into a type that another view owns.
 *   - A relationship the AI adds joins two blocks the target view owns, and has a type that view offers.
 *
 * Pure. Shared by the server pipeline (which asks the model to try again) and the tests.
 */
import { CONNECT_TYPES, ownerOf, type OwnerView } from "../document/ownership";
import { describeCrossOwnerRelationship, findCrossOwnerRelationships } from "../document/relationshipRules";
import type { ContentBlock, OmniDocument } from "../document/types";
import type { ChangeSet } from "./changeSet";

const VIEW_NAME: Record<OwnerView, string> = {
  text: "Text",
  grid: "Grid",
  mindmap: "Mind Map",
  flowchart: "Flowchart",
};

export function validateOwnership(
  changeSet: ChangeSet,
  /** The document before the change. */
  before: Pick<OmniDocument, "blocks">,
  /** The document after the change. */
  after: Pick<OmniDocument, "blocks">,
  targetView: OwnerView,
): string[] {
  const violations: string[] = [];
  // V7 first, so the message names the cross-owner cause (NR3.7, NR3.8).
  const crossOwner = findCrossOwnerRelationships(
    { blocks: before.blocks, relationships: (before as Partial<OmniDocument>).relationships ?? [] },
    changeSet.operations,
  );
  for (const c of crossOwner) {
    violations.push(
      `${describeCrossOwnerRelationship(c)} In this answer it must join two ${VIEW_NAME[targetView]} blocks.`,
    );
  }
  const crossIds = new Set(crossOwner.map((c) => c.relationshipId));
  const priorType = new Map<string, ContentBlock["type"]>(before.blocks.map((b) => [b.id, b.type]));
  const finalType = new Map<string, ContentBlock["type"]>(after.blocks.map((b) => [b.id, b.type]));

  for (const op of changeSet.operations) {
    switch (op.op) {
      case "addBlock": {
        const owner = ownerOf(op.block.type);
        if (owner !== targetView) {
          violations.push(
            `A ${op.block.type} block belongs to the ${VIEW_NAME[owner]} view, but this answer is for the ${VIEW_NAME[targetView]} view. ` +
              `Add only ${VIEW_NAME[targetView]} blocks.`,
          );
        }
        break;
      }
      case "updateBlock": {
        const was = priorType.get(op.id);
        const becomes = op.changes.type;
        if (was && becomes && ownerOf(becomes) !== ownerOf(was)) {
          violations.push(
            `Block "${op.id}" is a ${was} block of the ${VIEW_NAME[ownerOf(was)]} view and cannot be turned into a ${becomes} block ` +
              `of the ${VIEW_NAME[ownerOf(becomes)]} view. Leave it as it is and add a new block instead.`,
          );
        }
        break;
      }
      case "addRelationship": {
        const a = finalType.get(op.relationship.sourceBlockId);
        const b = finalType.get(op.relationship.targetBlockId);
        if (!a || !b || crossIds.has(op.relationship.id)) break; // the change could not be applied; that is reported elsewhere
        const joined = ownerOf(a) === ownerOf(b) ? ownerOf(a) : null;
        if (joined !== targetView) {
          violations.push(
            `Relationship "${op.relationship.id}" must join two ${VIEW_NAME[targetView]} blocks, ` +
              `but it joins a ${a} block and a ${b} block.`,
          );
        } else if (!CONNECT_TYPES[targetView].includes(op.relationship.type)) {
          const offered = CONNECT_TYPES[targetView];
          violations.push(
            `The ${VIEW_NAME[targetView]} view does not use "${op.relationship.type}" relationships` +
              (offered.length > 0 ? ` (it uses: ${offered.join(", ")}).` : " (it has no relationships)."),
          );
        }
        break;
      }
      default:
        break;
    }
  }
  return violations;
}
