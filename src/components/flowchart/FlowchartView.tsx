import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  blocksForView,
  canConnect,
  connectTypes,
  hiddenBlockCount,
  hiddenLinkCount,
  relationshipsForView,
  type ContentBlock,
  type Relationship,
} from "../../core/document";
import { linkedBlockIds } from "../../core/views";
import { useDocumentStore } from "../../store/documentStore";
import { useSelectionStore } from "../../store/selectionStore";
import { blockLabel, isInlineEditable } from "../shared/blockUtils";
import { isSelected } from "../shared/selectionModel";
import { selectFlowchartNode, toggleFlowchartEdge, flowchartKeyAction } from "./selectionHandlers";
import "../shared/selection.css";
import { WelcomePanel } from "../shell/WelcomePanel";
import { EmptyViewState } from "../shared/EmptyViewState";
import { ExtractButton, ExtractProposalPanel } from "../shared/ExtractProposalPanel";
import { improveWithAI, runExtraction } from "../../store/extractActions";
import { addManually } from "../shared/emptyViewActions";
import { useNodeEdit } from "../shared/useNodeEdit";
import { SvgLinkBadge } from "../shared/LinkStatusBadge";
import { NodeInspector } from "../shared/NodeInspector";
import { parseInline, renderSvg } from "../../core/format/inline";
import { linkStatus } from "../../core/views/linkStatus";
import { layoutLayers } from "../../core/layout/layers";
import { flowchartCanvasSize } from "./flowchartCanvas";
import { useEdgeLabelEdit } from "./useEdgeLabelEdit";
import { flowchartFormattedLines } from "./flowchartLabel";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface NodePos {
  x: number;
  y: number;
}

interface DragState {
  blockId: string;
  startMouseX: number;
  startMouseY: number;
  startNodeX: number;
  startNodeY: number;
}

type ConnectState =
  | { phase: "idle" }
  | { phase: "selectSource" }
  | { phase: "selectTarget"; sourceId: string };

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const NODE_W = 160;
const PROCESS_H = 48;
const DECISION_H = 60;
const CANVAS_W = 1200;
const CANVAS_H = 900;
// Pointer travel (px) beyond which a press counts as a drag, not a click.
const DRAG_THRESHOLD = 4;

// Relationship types the Flowchart offers and shows as primary (others are kept, dimmed)
const PRIMARY_TYPES = new Set<Relationship["type"]>(connectTypes("flowchart"));

// ---------------------------------------------------------------------------
// Layered layout (src/core/layout/layers.ts). Only dragged nodes have saved positions.
// ---------------------------------------------------------------------------

// Space around the layout for start terminals above and back edges on the right.
const PAD_X = 40;
const PAD_Y = 50;
const LABEL_LINE_H = 14;
const TERMINAL_W = 56;
const TERMINAL_H = 22;
const TERMINAL_GAP = 14;

function pointsPath(points: NodePos[]): string {
  return points.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x} ${p.y}`).join(" ");
}

/** Edge points after some endpoints were dragged away from the computed layout. */
function adjustedPoints(
  points: NodePos[],
  back: boolean,
  srcDelta: NodePos,
  tgtDelta: NodePos
): NodePos[] {
  if (srcDelta.x === 0 && srcDelta.y === 0 && tgtDelta.x === 0 && tgtDelta.y === 0) return points;
  const s = (p: NodePos) => ({ x: p.x + srcDelta.x, y: p.y + srcDelta.y });
  const t = (p: NodePos) => ({ x: p.x + tgtDelta.x, y: p.y + tgtDelta.y });
  if (back) {
    const [p0, p1, p2, p3] = points;
    const rx = Math.max(s(p1).x, t(p2).x);
    return [s(p0), { x: rx, y: s(p1).y }, { x: rx, y: t(p2).y }, t(p3)];
  }
  const [p0, , , p3] = points;
  const a = s(p0);
  const b = t(p3);
  const my = (a.y + b.y) / 2;
  return [a, { x: a.x, y: my }, { x: b.x, y: my }, b];
}

// ---------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------

function nodeHeight(block: ContentBlock): number {
  return block.type === "decision" ? DECISION_H : PROCESS_H;
}

function elbowPath(src: NodePos, srcH: number, tgt: NodePos): string {
  const sx = src.x + NODE_W / 2;
  const sy = src.y + srcH;
  const tx = tgt.x + NODE_W / 2;
  const ty = tgt.y;
  const my = (sy + ty) / 2;
  return `M ${sx} ${sy} L ${sx} ${my} L ${tx} ${my} L ${tx} ${ty}`;
}

function diamondPath(x: number, y: number, w: number, h: number): string {
  const mx = x + w / 2;
  const my = y + h / 2;
  return `M ${mx} ${y} L ${x + w} ${my} L ${mx} ${y + h} L ${x} ${my} Z`;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function FlowchartView() {
  const document = useDocumentStore((s) => s.document);
  const documents = useDocumentStore((s) => s.documents);
  const addContentBlock = useDocumentStore((s) => s.addContentBlock);
  const deleteContentBlock = useDocumentStore((s) => s.deleteContentBlock);
  const addRelationship = useDocumentStore((s) => s.addRelationship);
  const deleteRelationship = useDocumentStore((s) => s.deleteRelationship);
  const setNodePositionStore = useDocumentStore((s) => s.setNodePosition);
  const setViewNodePositions = useDocumentStore((s) => s.setViewNodePositions);

  const selectedBlockIds = useSelectionStore((s) => s.selectedBlockIds);
  const clearSelection = useSelectionStore((s) => s.clearSelection);

  const isDocumentSaved = documents.some((d) => d.id === document.id);

  // This view shows the process and decision nodes, and the links between them. Blocks that other
  // views own (text, tables, concepts) are kept in the document and are not drawn here.
  const nodes = useMemo(() => blocksForView(document, "flowchart"), [document]);
  const edges = useMemo(() => relationshipsForView(document, "flowchart"), [document]);
  const hiddenLinks = useMemo(() => hiddenLinkCount(document, "flowchart"), [document]);
  const hiddenBlocks = hiddenBlockCount(document, "flowchart");
  const linked = useMemo(() => linkedBlockIds(selectedBlockIds, document), [selectedBlockIds, document]);
  // Link statuses are computed from the document each time and never stored.
  const statuses = useMemo(() => new Map(nodes.map((b) => [b.id, linkStatus(b, document)] as const)), [nodes, document]);
  const inspected = selectedBlockIds.length === 1 ? nodes.find((b) => b.id === selectedBlockIds[0] && b.origin) : undefined;

  // ---------------------------------------------------------------------------
  // Fix 6: Use actual block IDs in docKey.
  // ---------------------------------------------------------------------------
  const docKey = `${document.id}:${nodes.map((b) => b.id).join(",")}:${JSON.stringify(document.views.flowchart?.nodePositions ?? {})}`;

  // Saved positions exist only for nodes the user dragged. Everything else comes from the layout.
  const basePositions = useMemo(() => {
    const saved = document.views.flowchart?.nodePositions ?? {};
    const own: Record<string, NodePos> = {};
    for (const b of nodes) if (saved[b.id]) own[b.id] = { x: saved[b.id].x, y: saved[b.id].y };
    return own;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docKey]);

  const [dragged, setDragged] = useState<Record<string, NodePos>>(basePositions);
  const positionsRef = useRef<Record<string, NodePos>>(basePositions);

  const syncedDocKey = useRef(docKey);
  useEffect(() => {
    if (syncedDocKey.current !== docKey) {
      syncedDocKey.current = docKey;
      setDragged(basePositions);
      positionsRef.current = basePositions;
    }
  }, [docKey, basePositions]);

  const layoutKey = `${nodes.map((b) => `${b.id}:${b.type}`).join(",")}|${edges
    .filter((r) => PRIMARY_TYPES.has(r.type))
    .map((r) => `${r.id}:${r.sourceBlockId}>${r.targetBlockId}:${r.type}`)
    .join(",")}`;
  const layout = useMemo(
    () =>
      layoutLayers(
        nodes.map((b) => ({ id: b.id, kind: b.type === "decision" ? ("decision" as const) : ("process" as const) })),
        edges
          .filter((r) => r.type === "next" || r.type === "branch")
          .map((r) => ({ id: r.id, source: r.sourceBlockId, target: r.targetBlockId, type: r.type as "next" | "branch", label: r.label }))
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [layoutKey]
  );
  const layoutById = useMemo(() => new Map(layout.nodes.map((n) => [n.id, n] as const)), [layout]);

  // Effective position of every node: dragged position if saved, else the computed one.
  const positions = useMemo(() => {
    const out: Record<string, NodePos> = {};
    for (const n of layout.nodes) out[n.id] = dragged[n.id] ?? { x: n.x + PAD_X, y: n.y + PAD_Y };
    return out;
  }, [layout, dragged]);
  const effectiveRef = useRef(positions);
  useEffect(() => {
    effectiveRef.current = positions;
  }, [positions]);
  // The canvas covers every node where it is drawn, including dragged ones, and each End pill
  // (kiroween-demo-readiness R2, design Property 1).
  const { width: canvasW, height: canvasH } = useMemo(
    () =>
      flowchartCanvasSize(
        { width: layout.width, height: layout.height },
        layout.nodes.flatMap((n) => {
          const p = positions[n.id];
          return p ? [{ x: p.x, y: p.y, width: n.width, height: n.height, isEnd: n.isEnd }] : [];
        }),
        { minWidth: CANVAS_W, minHeight: CANVAS_H, pad: PAD_Y, terminalGap: TERMINAL_GAP, terminalHeight: TERMINAL_H }
      ),
    [layout, positions]
  );

  // ---------------------------------------------------------------------------
  // Local UI state
  // ---------------------------------------------------------------------------

  const [connectState, setConnectState] = useState<ConnectState>({ phase: "idle" });
  const [connectType, setConnectType] = useState<Relationship["type"]>("next");
  const [connectLabel, setConnectLabel] = useState("");
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const dragMovedRef = useRef(false);

  // Node text edits live in the pending-edit registry, like Text drafts.
  const { editingId, editDraft, startEdit, setEditDraft, commitEdit, cancelEdit } = useNodeEdit(
    "flowchart",
    document.id,
    setLocalError
  );

  // Edge label edits also live in the pending-edit registry and commit through updateRelationship.
  const edgeEdit = useEdgeLabelEdit(document.id, setLocalError);
  const cancelEdgeEdit = edgeEdit.cancelEdit;

  // ---------------------------------------------------------------------------
  // Fix 6: Reset connect/edit/selection state when the document ID changes.
  // ---------------------------------------------------------------------------
  const prevDocId = useRef(document.id);
  useEffect(() => {
    if (prevDocId.current !== document.id) {
      prevDocId.current = document.id;
      setConnectState({ phase: "idle" });
      cancelEdit();
      cancelEdgeEdit();
      setSelectedEdgeId(null);
      setLocalError(null);
      setConnectLabel("");
      dragRef.current = null;
    }
  }, [document.id, cancelEdit, cancelEdgeEdit]);

  // ---------------------------------------------------------------------------
  // Drag
  // ---------------------------------------------------------------------------

  const onNodePointerDown = useCallback(
    (e: React.PointerEvent<SVGGElement>, blockId: string) => {
      if (connectState.phase !== "idle") return;
      // Fix 6: Don't start a drag when an inline edit is active on this node.
      if (editingId !== null || edgeEdit.editingId !== null || useDocumentStore.getState().isLoading) return;
      if ((e.target as Element).closest(".graph-node__delete-btn")) return;
      dragMovedRef.current = false;
      e.currentTarget.setPointerCapture(e.pointerId);
      const pos = effectiveRef.current[blockId] ?? { x: 0, y: 0 };
      dragRef.current = {
        blockId,
        startMouseX: e.clientX,
        startMouseY: e.clientY,
        startNodeX: pos.x,
        startNodeY: pos.y,
      };
    },
    [connectState.phase, editingId, edgeEdit.editingId]
  );

  const onPointerMove = useCallback((e: React.PointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = e.clientX - drag.startMouseX;
    const dy = e.clientY - drag.startMouseY;
    // Below the threshold the press is a click: nothing moves and nothing is saved.
    if (!dragMovedRef.current && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    dragMovedRef.current = true;
    const next = {
      ...positionsRef.current,
      [drag.blockId]: { x: drag.startNodeX + dx, y: drag.startNodeY + dy },
    };
    positionsRef.current = next;
    setDragged(next);
  }, []);

  const onPointerUp = useCallback(() => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    if (!dragMovedRef.current) return; // a click never saves a position
    const pos = positionsRef.current[drag.blockId];
    if (pos && isDocumentSaved) {
      setNodePositionStore("flowchart", drag.blockId, pos).catch((error: unknown) => {
        setLocalError(error instanceof Error ? error.message : "Failed to save position.");
      });
    }
  }, [isDocumentSaved, setNodePositionStore]);

  // ---------------------------------------------------------------------------
  // Fix 5: Keyboard shortcuts
  // - Escape always fires (global reset).
  // - Delete/Backspace is guarded against editable targets.
  // - Handler is not async; promise errors are caught via .catch().
  // ---------------------------------------------------------------------------

  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      const action = flowchartKeyAction(e.key, selectedEdgeId);
      if (action?.type === "escape") {
        setConnectState({ phase: "idle" });
        cancelEdit();
        cancelEdgeEdit();
        setSelectedEdgeId(null);
        clearSelection();
        return;
      }

      // Guard: don't intercept Delete/Backspace while typing in any input
      const tag = (e.target as HTMLElement).tagName.toLowerCase();
      const isEditable =
        tag === "input" ||
        tag === "textarea" ||
        tag === "select" ||
        (e.target as HTMLElement).isContentEditable;

      if (isEditable) return;

      if (action?.type === "delete-edge") {
        deleteRelationship(action.edgeId).catch((err: unknown) => {
          setLocalError(
            err instanceof Error ? err.message : "Failed to delete edge."
          );
        });
        setSelectedEdgeId(null);
      }
    },
    [selectedEdgeId, deleteRelationship, clearSelection, cancelEdit, cancelEdgeEdit]
  );

  useEffect(() => {
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [handleKeyDown]);

  // ---------------------------------------------------------------------------
  // Add nodes
  // ---------------------------------------------------------------------------

  const handleAddProcess = async () => {
    if (!isDocumentSaved) return;
    await addContentBlock("process", "New process").catch((error: unknown) => {
      setLocalError(error instanceof Error ? error.message : "Failed to save node.");
    });
  };

  const handleAddDecision = async () => {
    if (!isDocumentSaved) return;
    await addContentBlock("decision", "Decision?").catch((error: unknown) => {
      setLocalError(error instanceof Error ? error.message : "Failed to save node.");
    });
  };

  // ---------------------------------------------------------------------------
  // Edit (inline; string content only)
  // ---------------------------------------------------------------------------

  // Editing (startEdit, commitEdit, cancelEdit) comes from useNodeEdit above. A second commit
  // (blur after Enter) finds no draft and does nothing.

  // ---------------------------------------------------------------------------
  // Connect flow (two-step)
  // ---------------------------------------------------------------------------

  const handleNodeClick = async (e: React.MouseEvent, blockId: string) => {
    if (connectState.phase === "idle") {
      // A drag is not a selection gesture.
      if (dragMovedRef.current) {
        dragMovedRef.current = false;
        return;
      }
      setSelectedEdgeId(null);
      selectFlowchartNode(
        blockId,
        nodes.map((b) => b.id),
        { shift: e.shiftKey, ctrlOrMeta: e.ctrlKey || e.metaKey }
      );
      return;
    }
    if (connectState.phase === "selectSource") {
      setConnectState({ phase: "selectTarget", sourceId: blockId });
      return;
    }
    if (connectState.phase === "selectTarget") {
      if (blockId === connectState.sourceId) {
        setConnectState({ phase: "idle" });
        setLocalError("Cannot connect a node to itself.");
        return;
      }
      const sourceNode = nodes.find((b) => b.id === connectState.sourceId);
      const targetNode = nodes.find((b) => b.id === blockId);
      const allowed =
        sourceNode && targetNode ? canConnect(sourceNode, targetNode, connectType, "flowchart") : null;
      if (!allowed || !allowed.ok) {
        setConnectState({ phase: "idle" });
        setLocalError(
          allowed && allowed.reason === "type-not-offered"
            ? "The Flowchart does not offer that connection type."
            : "Only Flowchart steps and decisions can be connected here."
        );
        return;
      }
      const result = await addRelationship(
        connectState.sourceId,
        blockId,
        connectType,
        connectLabel.trim() || undefined
      ).catch((error: unknown) => ({
        ok: false as const,
        error: error instanceof Error ? error.message : "Failed to save connection.",
      }));
      setConnectState({ phase: "idle" });
      setConnectLabel("");
      if (!result.ok) setLocalError(result.error);
    }
  };

  // ---------------------------------------------------------------------------
  // Auto-layout reset
  // ---------------------------------------------------------------------------

  const handleAutoLayout = async () => {
    setDragged({});
    positionsRef.current = {};
    // Clear saved positions of this view's nodes, only if there are any. Other entries are kept.
    const saved = document.views.flowchart?.nodePositions ?? {};
    const ownIds = new Set(nodes.map((b) => b.id));
    if (isDocumentSaved && Object.keys(saved).some((id) => ownIds.has(id))) {
      const rest = Object.fromEntries(Object.entries(saved).filter(([id]) => !ownIds.has(id)));
      await setViewNodePositions("flowchart", rest).catch((error: unknown) => {
        setLocalError(error instanceof Error ? error.message : "Failed to save layout.");
      });
    }
  };

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  if (!isDocumentSaved) {
    return (
      <WelcomePanel viewName="Flowchart" />
    );
  }

  if (nodes.length === 0) {
    return (
      <>
        <EmptyViewState
          view="flowchart"
          document={document}
          onExtract={() => runExtraction("flowchart")}
          onImproveWithAI={() => void improveWithAI("flowchart")}
          onAddManually={() => {
            addManually("flowchart").catch((error: unknown) => {
              setLocalError(error instanceof Error ? error.message : "Failed to save node.");
            });
          }}
        />
        <ExtractProposalPanel view="flowchart" />
      </>
    );
  }

  return (
    <div className="flowchart-view">
      {/* Toolbar */}
      <div className="graph-toolbar">
        <button className="btn btn--sm" onClick={handleAddProcess}>
          + Process
        </button>
        <button className="btn btn--sm" onClick={handleAddDecision}>
          ◇ Decision
        </button>

        <span className="toolbar-divider" />

        {connectState.phase === "idle" ? (
          <>
            <label className="toolbar-label">
              Type:
              <select
                value={connectType}
                onChange={(e) =>
                  setConnectType(e.target.value as Relationship["type"])
                }
                className="toolbar-select"
              >
                {connectTypes("flowchart").map((type) => (
                  <option key={type} value={type}>
                    {type === "next" ? "Next" : "Branch"}
                  </option>
                ))}
              </select>
            </label>
            {connectType === "branch" && (
              <input
                className="toolbar-input"
                placeholder="Branch label (Yes / No / …)"
                value={connectLabel}
                onChange={(e) => setConnectLabel(e.target.value)}
              />
            )}
            <button
              className="btn btn--sm"
              onClick={() => {
                if (nodes.length < 2) {
                  setLocalError("Need at least 2 nodes to connect.");
                  return;
                }
                setConnectState({ phase: "selectSource" });
                setLocalError(null);
              }}
            >
              Connect nodes
            </button>
          </>
        ) : (
          <span className="toolbar-hint">
            {connectState.phase === "selectSource" && "Click the SOURCE node…"}
            {connectState.phase === "selectTarget" &&
              "Source selected. Click the TARGET node."}
            <button
              className="btn btn--sm btn--ghost"
              onClick={() => setConnectState({ phase: "idle" })}
            >
              Cancel
            </button>
          </span>
        )}

        <span className="toolbar-divider" />
        <ExtractButton view="flowchart" />
        <button className="btn btn--sm btn--ghost" onClick={handleAutoLayout}>
          Auto-layout
        </button>

        {/* Fix 5: Use .catch() instead of async onClick to handle errors. */}
        {selectedEdgeId && (
          <button
            className="btn btn--sm btn--danger"
            onClick={() => {
              const edgeId = selectedEdgeId;
              setSelectedEdgeId(null);
              deleteRelationship(edgeId).catch((err: unknown) => {
                setLocalError(
                  err instanceof Error ? err.message : "Failed to delete edge."
                );
              });
            }}
          >
            Delete edge
          </button>
        )}
      </div>

      <ExtractProposalPanel view="flowchart" />

      {localError && (
        <div className="graph-error" role="alert">
          {localError}
          <button
            className="btn btn--sm btn--ghost"
            onClick={() => setLocalError(null)}
          >
            ✕
          </button>
        </div>
      )}

      {(connectState.phase === "selectSource" ||
        connectState.phase === "selectTarget") && (
        <div className="graph-hint" role="status">
          {connectState.phase === "selectSource"
            ? "Click the SOURCE node to draw an arrow from."
            : "Source selected. Click the TARGET node."}
        </div>
      )}

      {/* SVG Canvas. It sits inside its own scroll area: an <svg> is not a scroll container,
          so styling the svg itself to scroll let the flex layout shrink it and clip the
          lower nodes (kiroween-demo-readiness R2). */}
      <div className="graph-scroll" data-view="flowchart">
      <svg
        className="graph-canvas"
        width={canvasW}
        height={canvasH}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onClick={() => {
          setSelectedEdgeId(null);
          clearSelection();
        }}
      >
        <defs>
          <marker
            id="arrow-fc"
            markerWidth="8"
            markerHeight="6"
            refX="8"
            refY="3"
            orient="auto"
          >
            <polygon points="0 0, 8 3, 0 6" fill="#0ea5e9" />
          </marker>
          <marker
            id="arrow-fc-dim"
            markerWidth="8"
            markerHeight="6"
            refX="6"
            refY="3"
            orient="auto"
          >
            <polygon points="0 0, 6 3, 0 6" fill="#b0d4f1" />
          </marker>
        </defs>

        {/* Edges */}
        {edges.map((rel) => {
          const src = positions[rel.sourceBlockId];
          const tgt = positions[rel.targetBlockId];
          if (!src || !tgt) return null;

          const srcBlock = nodes.find(
            (b) => b.id === rel.sourceBlockId
          );
          const srcH = srcBlock ? nodeHeight(srcBlock) : PROCESS_H;
          const isPrimary = PRIMARY_TYPES.has(rel.type);
          const isSelected = selectedEdgeId === rel.id;

          // Next and branch edges use the routing from the layout (back edges leave on the right).
          // An edge whose end was dragged keeps its layout shape, moved with that end.
          const routed = layout.edges.find((le) => le.id === rel.id);
          const srcL = layoutById.get(rel.sourceBlockId);
          const tgtL = layoutById.get(rel.targetBlockId);
          let d: string;
          let midX: number;
          let midY: number;
          if (routed && srcL && tgtL) {
            const pts = adjustedPoints(
              routed.points.map((p) => ({ x: p.x + PAD_X, y: p.y + PAD_Y })),
              routed.back,
              { x: src.x - (srcL.x + PAD_X), y: src.y - (srcL.y + PAD_Y) },
              { x: tgt.x - (tgtL.x + PAD_X), y: tgt.y - (tgtL.y + PAD_Y) }
            );
            d = pointsPath(pts);
            midX = (pts[1].x + pts[2].x) / 2;
            midY = (pts[1].y + pts[2].y) / 2;
          } else {
            d = elbowPath(src, srcH, tgt);
            midX = (src.x + NODE_W / 2 + tgt.x + NODE_W / 2) / 2;
            midY = (src.y + srcH + tgt.y) / 2;
          }
          const isBack = routed?.back ?? false;
          const isLabelEditable = rel.type === "branch" || rel.type === "next";
          const isEditingLabel = edgeEdit.editingId === rel.id;

          return (
            <g
              key={rel.id}
              className={`graph-edge${isPrimary ? "" : " graph-edge--dim"}${
                isSelected ? " graph-edge--selected" : ""
              }${isBack ? " graph-edge--back" : ""}`}
              data-edge-type={rel.type}
              onClick={(e) => {
                e.stopPropagation();
                setSelectedEdgeId(toggleFlowchartEdge(selectedEdgeId, rel.id));
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                if (isLabelEditable) edgeEdit.startEdit(rel.id, rel.label);
              }}
            >
              <path
                d={d}
                stroke="transparent"
                strokeWidth={12}
                fill="none"
                style={{ cursor: "pointer" }}
              />
              <path
                d={d}
                stroke={
                  isSelected ? "#f59e0b" : isPrimary ? "#0ea5e9" : "#b0d4f1"
                }
                strokeWidth={isSelected ? 2.5 : 1.5}
                strokeDasharray={isBack ? "6 4" : undefined}
                fill="none"
                markerEnd={
                  isPrimary ? "url(#arrow-fc)" : "url(#arrow-fc-dim)"
                }
              />
              {/* Edge label (double-click to edit) */}
              {isEditingLabel ? (
                <foreignObject x={midX - 45} y={midY - 22} width={90} height={24}>
                  <input
                    // @ts-expect-error – xmlns needed for SVG foreignObject
                    xmlns="http://www.w3.org/1999/xhtml"
                    className="graph-node__edit-input graph-edge__edit-input"
                    aria-label="Edge label"
                    autoFocus
                    value={edgeEdit.draftText}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => edgeEdit.setEditDraft(e.target.value)}
                    onBlur={edgeEdit.commitEdit}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") edgeEdit.commitEdit();
                      if (e.key === "Escape") edgeEdit.cancelEdit();
                    }}
                  />
                </foreignObject>
              ) : (
                rel.label && (
                  <text x={midX} y={midY - 6} className="graph-edge-label">
                    {renderSvg(parseInline(rel.label))}
                  </text>
                )
              )}
              {/* Type label for non-primary edges */}
              {!isPrimary && (
                <text
                  x={midX}
                  y={midY + 10}
                  className="graph-edge-label graph-edge-label--dim"
                >
                  {rel.type}
                </text>
              )}
            </g>
          );
        })}

        {/* Start and end terminals: computed from the layout, never stored. */}
        {layout.nodes.map((n) => {
          const pos = positions[n.id];
          const connected = layout.edges.some((le) => le.source === n.id || le.target === n.id);
          if (!pos || !connected || (n.isStart && n.isEnd)) return null;
          const cx = pos.x + n.width / 2;
          if (n.isStart) {
            const ty = pos.y - TERMINAL_GAP - TERMINAL_H;
            return (
              <g key={`start-${n.id}`} className="flowchart-terminal flowchart-terminal--start" data-terminal="start">
                <rect x={cx - TERMINAL_W / 2} y={ty} width={TERMINAL_W} height={TERMINAL_H} rx={TERMINAL_H / 2} className="graph-node__rect" />
                <text x={cx} y={ty + TERMINAL_H / 2} dominantBaseline="middle" textAnchor="middle" className="graph-node__label">
                  Start
                </text>
                <path d={`M ${cx} ${ty + TERMINAL_H} L ${cx} ${pos.y}`} stroke="#0ea5e9" strokeWidth={1.5} fill="none" markerEnd="url(#arrow-fc)" />
              </g>
            );
          }
          if (!n.isEnd) return null;
          const by = pos.y + n.height + TERMINAL_GAP;
          return (
            <g key={`end-${n.id}`} className="flowchart-terminal flowchart-terminal--end" data-terminal="end">
              <path d={`M ${cx} ${pos.y + n.height} L ${cx} ${by}`} stroke="#0ea5e9" strokeWidth={1.5} fill="none" markerEnd="url(#arrow-fc)" />
              <rect x={cx - TERMINAL_W / 2} y={by} width={TERMINAL_W} height={TERMINAL_H} rx={TERMINAL_H / 2} className="graph-node__rect" />
              <text x={cx} y={by + TERMINAL_H / 2} dominantBaseline="middle" textAnchor="middle" className="graph-node__label">
                End
              </text>
            </g>
          );
        })}

        {/* Nodes */}
        {nodes.map((block) => {
          const pos = positions[block.id];
          if (!pos) return null;

          const isDecision = block.type === "decision";
          const h = nodeHeight(block);
          // blockLabel shortens long text for display; wrapping and hover use the full string.
          const fullLabel = typeof block.content === "string" ? block.content : blockLabel(block);
          const lines = flowchartFormattedLines(fullLabel, isDecision);
          const isEditing = editingId === block.id;
          const isConnectSource =
            connectState.phase === "selectTarget" &&
            connectState.sourceId === block.id;
          const isConnecting = connectState.phase !== "idle";
          const isBlockSelected = isSelected(selectedBlockIds, block.id);

          return (
            <g
              key={block.id}
              className={`graph-node graph-node--flowchart block-type-${block.type}${
                isConnectSource ? " graph-node--connect-source" : ""
              }${isConnecting ? " graph-node--connectable" : ""}${
                isBlockSelected ? " is-block-selected" : ""
              }${linked.has(block.id) ? " is-block-linked" : ""}`}
              aria-selected={isBlockSelected}
              transform={`translate(${pos.x}, ${pos.y})`}
              onPointerDown={(e) => onNodePointerDown(e, block.id)}
              onClick={(e) => {
                e.stopPropagation();
                handleNodeClick(e, block.id);
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                startEdit(block);
              }}
              style={{ cursor: isConnecting ? "crosshair" : "grab" }}
            >
              {/* Full text on hover; structured blocks add a note. */}
              <title>
                {isInlineEditable(block)
                  ? fullLabel
                  : `${fullLabel}\n${block.type} — structured content (not inline-editable)`}
              </title>
              {isDecision ? (
                <path
                  d={diamondPath(0, 0, NODE_W, h)}
                  className="graph-node__rect"
                />
              ) : (
                <rect
                  width={NODE_W}
                  height={h}
                  rx={6}
                  className="graph-node__rect"
                />
              )}

              {isEditing ? (
                <foreignObject
                  x={8}
                  y={h / 2 - 14}
                  width={NODE_W - 16}
                  height={28}
                >
                  <input
                    // @ts-expect-error – xmlns needed for SVG foreignObject
                    xmlns="http://www.w3.org/1999/xhtml"
                    className="graph-node__edit-input"
                    autoFocus
                    value={editDraft}
                    onChange={(e) => setEditDraft(e.target.value)}
                    onBlur={commitEdit}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") commitEdit();
                      if (e.key === "Escape") cancelEdit();
                    }}
                  />
                </foreignObject>
              ) : (
                <text
                  x={NODE_W / 2}
                  y={h / 2 - ((lines.length - 1) * LABEL_LINE_H) / 2}
                  dominantBaseline="middle"
                  textAnchor="middle"
                  className="graph-node__label"
                >
                  {lines.map((line, i) => (
                    <tspan key={i} x={NODE_W / 2} dy={i === 0 ? 0 : LABEL_LINE_H}>
                      {renderSvg(line)}
                    </tspan>
                  ))}
                </text>
              )}

              {/* Fix 5: Delete button uses .catch() instead of async onClick */}
              <g
                className="graph-node__delete-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  deleteContentBlock(block.id).catch((err: unknown) => {
                    setLocalError(
                      err instanceof Error ? err.message : "Failed to delete node."
                    );
                  });
                }}
              >
                <circle
                  cx={NODE_W - 8}
                  cy={8}
                  r={8}
                  className="graph-node__delete-bg"
                />
                <text
                  x={NODE_W - 8}
                  y={8}
                  dominantBaseline="middle"
                  textAnchor="middle"
                  className="graph-node__delete-icon"
                >
                  ✕
                </text>
              </g>

              <SvgLinkBadge status={statuses.get(block.id) ?? "authored"} x={NODE_W - 6} y={h - 4} />


            </g>
          );
        })}
      </svg>
      </div>

      {inspected && <NodeInspector blockId={inspected.id} view="flowchart" />}

      <p className="graph-hint-footer">
        Drag to move · Double-click to edit text nodes · Connect button draws arrows · Delete removes selected edge
      </p>
      {(hiddenLinks > 0 || hiddenBlocks > 0) && (
        <p className="graph-hint-footer flowchart-hidden-note">
          {hiddenBlocks > 0 && `${hiddenBlocks} other block${hiddenBlocks === 1 ? "" : "s"} (text, tables, ideas) kept in their own views. `}
          {hiddenLinks > 0 && `${hiddenLinks} link${hiddenLinks === 1 ? "" : "s"} to other views hidden here.`}
        </p>
      )}
    </div>
  );
}
