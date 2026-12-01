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
  type Relationship,
} from "../../core/document";
import { linkedBlockIds } from "../../core/views";
import { useDocumentStore } from "../../store/documentStore";
import { useSelectionStore } from "../../store/selectionStore";
import { blockLabel, blockTypeClass, isInlineEditable } from "../shared/blockUtils";
import { isNodeClick, selectNodeFromGesture, clearSelectionOnEscape } from "./selectionHandlers";
import "../shared/selection.css";
import { WelcomePanel } from "../shell/WelcomePanel";
import { EmptyViewState } from "../shared/EmptyViewState";
import { ExtractButton, ExtractProposalPanel } from "../shared/ExtractProposalPanel";
import { improveWithAI, runExtraction } from "../../store/extractActions";
import { addManually } from "../shared/emptyViewActions";
import { useNodeEdit } from "../shared/useNodeEdit";
import { SvgLinkBadge } from "../shared/LinkStatusBadge";
import { NodeInspector } from "../shared/NodeInspector";
import { parseInline, renderSvg, toPlain } from "../../core/format/inline";
import { linkStatus } from "../../core/views/linkStatus";
import {
  computeMindMapLayout,
  wrapFormattedLabel,
  MM_NODE_H as NODE_H,
  MM_NODE_W as NODE_W,
  type MindMapPos as NodePos,
} from "./mindmapModel";
import { addChildNode, clearMindMapPositions, deleteMindMapNode } from "./mindmapActions";
import { routeEdges } from "./edgeRouting";
// Same draft and commit logic as Flowchart edge labels (pending-edit registry, updateRelationship).
import { useEdgeLabelEdit } from "../flowchart/useEdgeLabelEdit";
import { isMindMapLabelEditable, labelEditorBox } from "./mindmapEdgeLabels";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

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

const MIN_CANVAS_W = 1200;
const MIN_CANVAS_H = 800;
const CANVAS_PAD = 24;
const LINE_H = 14;
// Relationship labels on Mind Map links (kiroween-demo-readiness R3.3: at least 11 px).
const EDGE_LABEL_PX = 12;

// Relationship types the Mind Map offers and shows as primary (others are kept, dimmed)
const PRIMARY_TYPES = new Set<Relationship["type"]>(connectTypes("mindmap"));

// ---------------------------------------------------------------------------
// SVG edge path (cubic bezier). Tree edges leave the right side and enter the left side.
// ---------------------------------------------------------------------------

function edgePath(src: NodePos, tgt: NodePos): string {
  if (tgt.x >= src.x + NODE_W) {
    const sx = src.x + NODE_W;
    const sy = src.y + NODE_H / 2;
    const tx = tgt.x;
    const ty = tgt.y + NODE_H / 2;
    const mx = (sx + tx) / 2;
    return `M ${sx} ${sy} C ${mx} ${sy}, ${mx} ${ty}, ${tx} ${ty}`;
  }
  const sx = src.x + NODE_W / 2;
  const sy = src.y + NODE_H / 2;
  const tx = tgt.x + NODE_W / 2;
  const ty = tgt.y + NODE_H / 2;
  const mx = (sx + tx) / 2;
  return `M ${sx} ${sy} Q ${mx} ${sy} ${tx} ${ty}`;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function MindMapView() {
  const document = useDocumentStore((s) => s.document);
  const documents = useDocumentStore((s) => s.documents);
  const addRelationship = useDocumentStore((s) => s.addRelationship);
  const deleteRelationship = useDocumentStore((s) => s.deleteRelationship);
  const setNodePositionStore = useDocumentStore((s) => s.setNodePosition);

  const isDocumentSaved = documents.some((d) => d.id === document.id);
  const selectedBlockIds = useSelectionStore((s) => s.selectedBlockIds);

  // This view shows the concept nodes, and the links between them. Blocks that other views own
  // (text, tables, steps) are kept in the document and are not drawn here.
  const nodes = useMemo(() => blocksForView(document, "mindmap"), [document]);
  const edges = useMemo(() => relationshipsForView(document, "mindmap"), [document]);
  const hiddenLinks = useMemo(() => hiddenLinkCount(document, "mindmap"), [document]);
  const hiddenBlocks = hiddenBlockCount(document, "mindmap");
  const linked = useMemo(() => linkedBlockIds(selectedBlockIds, document), [selectedBlockIds, document]);
  // Link statuses are computed from the document each time and never stored.
  const statuses = useMemo(() => new Map(nodes.map((b) => [b.id, linkStatus(b, document)] as const)), [nodes, document]);
  const inspected = selectedBlockIds.length === 1 ? nodes.find((b) => b.id === selectedBlockIds[0] && b.origin) : undefined;
  const selectedNode = selectedBlockIds.length === 1 ? nodes.find((b) => b.id === selectedBlockIds[0]) : undefined;

  // Collapsed subtrees are UI state only. Nothing is written to the document.
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  // Position of the node being dragged. It is saved when the drag ends.
  const [dragPos, setDragPos] = useState<{ id: string; x: number; y: number } | null>(null);

  const savedPositions = document.views.mindMap?.nodePositions;
  const layout = useMemo(
    () =>
      computeMindMapLayout(
        nodes.map((b) => b.id),
        edges.filter((r) => r.type === "parent-child"),
        savedPositions,
        collapsed
      ),
    [nodes, edges, savedPositions, collapsed]
  );
  const positions = useMemo(
    () => (dragPos && layout.positions[dragPos.id] ? { ...layout.positions, [dragPos.id]: { x: dragPos.x, y: dragPos.y } } : layout.positions),
    [layout, dragPos]
  );
  const positionsRef = useRef<Record<string, NodePos>>(positions);
  useEffect(() => {
    positionsRef.current = positions;
  }, [positions]);

  const visibleNodes = useMemo(() => nodes.filter((b) => positions[b.id]), [nodes, positions]);

  // Link routing (design "Mind Map sibling-link routing"). A link between two nodes of the same
  // column is drawn as a bracket on the right of the column, with its label beside its own lane,
  // so links and labels never run through a name. Only links move; node positions never change.
  const routing = useMemo(
    () =>
      routeEdges(
        visibleNodes.map((b) => ({ id: b.id, x: positions[b.id].x, y: positions[b.id].y, width: NODE_W, height: NODE_H })),
        edges.map((rel) => ({
          id: rel.id,
          sourceId: rel.sourceBlockId,
          targetId: rel.targetBlockId,
          ...(rel.label ? { label: toPlain(rel.label) } : {}),
        })),
        { fontPx: EDGE_LABEL_PX }
      ),
    [edges, positions, visibleNodes]
  );

  const canvasW = Math.max(
    MIN_CANVAS_W,
    routing.extentX + CANVAS_PAD * 2,
    ...Object.values(positions).map((p) => p.x + NODE_W + CANVAS_PAD * 2)
  );
  const canvasH = Math.max(
    MIN_CANVAS_H,
    routing.extentY + CANVAS_PAD * 2,
    ...Object.values(positions).map((p) => p.y + NODE_H + CANVAS_PAD * 2)
  );

  // ---------------------------------------------------------------------------
  // Local UI state
  // ---------------------------------------------------------------------------

  const [connectState, setConnectState] = useState<ConnectState>({ phase: "idle" });
  const [connectType, setConnectType] = useState<Relationship["type"]>("related");
  const [connectLabel, setConnectLabel] = useState("");
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const dragRef = useRef<DragState | null>(null);

  // Node text edits live in the pending-edit registry, like Text drafts.
  const { editingId, editDraft, startEdit, setEditDraft, commitEdit, cancelEdit } = useNodeEdit(
    "mindmap",
    document.id,
    setLocalError
  );
  const edgeEdit = useEdgeLabelEdit(document.id, setLocalError);
  const cancelEdgeEdit = edgeEdit.cancelEdit;
  const selectedEdge = selectedEdgeId ? edges.find((r) => r.id === selectedEdgeId) : undefined;

  // ---------------------------------------------------------------------------
  // Reset connect/edit/selection/collapse state when the document ID changes.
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
      setCollapsed(new Set());
      setDragPos(null);
      dragRef.current = null;
    }
  }, [document.id, cancelEdit, cancelEdgeEdit]);

  const toggleCollapsed = useCallback((id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  // ---------------------------------------------------------------------------
  // Drag handlers
  // ---------------------------------------------------------------------------

  const onNodePointerDown = useCallback(
    (e: React.PointerEvent<SVGGElement>, blockId: string) => {
      if (connectState.phase !== "idle") return;
      // Don't start a drag when an inline edit is active.
      if (editingId !== null || useDocumentStore.getState().isLoading) return;
      if ((e.target as Element).closest(".graph-node__delete-btn, .mm-collapse-btn")) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      const pos = positionsRef.current[blockId] ?? { x: 0, y: 0 };
      dragRef.current = {
        blockId,
        startMouseX: e.clientX,
        startMouseY: e.clientY,
        startNodeX: pos.x,
        startNodeY: pos.y,
      };
    },
    [connectState.phase, editingId]
  );

  const onPointerMove = useCallback((e: React.PointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    setDragPos({
      id: drag.blockId,
      x: drag.startNodeX + (e.clientX - drag.startMouseX),
      y: drag.startNodeY + (e.clientY - drag.startMouseY),
    });
  }, []);

  const onPointerUp = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      const drag = dragRef.current;
      if (!drag) return;
      dragRef.current = null;
      const moved = Math.hypot(e.clientX - drag.startMouseX, e.clientY - drag.startMouseY);
      if (isNodeClick(moved)) {
        // A click, not a drag: apply the selection gesture. No position is saved.
        setDragPos(null);
        selectNodeFromGesture(drag.blockId, {
          shift: e.shiftKey,
          ctrlOrMeta: e.ctrlKey || e.metaKey,
        });
        return;
      }
      // Only a dragged node gets a saved position.
      const pos = positionsRef.current[drag.blockId];
      if (pos && isDocumentSaved) {
        setNodePositionStore("mindMap", drag.blockId, pos).catch((error: unknown) => {
          setLocalError(error instanceof Error ? error.message : "Failed to save position.");
        });
      }
      setDragPos(null);
    },
    [isDocumentSaved, setNodePositionStore]
  );

  // ---------------------------------------------------------------------------
  // Add child / add node
  // ---------------------------------------------------------------------------

  const handleAddChild = async () => {
    if (!isDocumentSaved) return;
    if (!selectedNode) {
      setLocalError("Select one node first, then choose Add child.");
      return;
    }
    const result = await addChildNode(selectedNode.id);
    if (!result.ok) {
      setLocalError(result.error);
      return;
    }
    // Show the new child: a collapsed parent is expanded.
    setCollapsed((prev) => {
      if (!prev.has(selectedNode.id)) return prev;
      const next = new Set(prev);
      next.delete(selectedNode.id);
      return next;
    });
  };

  // ---------------------------------------------------------------------------
  // Delete a node. Its children are attached to its parent first, so the map stays connected.
  // Only the node itself is removed: original text and blocks of other views are never touched.
  // ---------------------------------------------------------------------------

  const handleDeleteNode = async (blockId: string) => {
    const result = await deleteMindMapNode(blockId);
    if (!result.ok) setLocalError(result.error);
  };

  // ---------------------------------------------------------------------------
  // Connect flow (two-step: pick source → pick target)
  // ---------------------------------------------------------------------------

  const handleNodeClick = async (blockId: string) => {
    if (connectState.phase === "idle") return;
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
        sourceNode && targetNode ? canConnect(sourceNode, targetNode, connectType, "mindmap") : null;
      if (!allowed || !allowed.ok) {
        setConnectState({ phase: "idle" });
        setLocalError(
          allowed && allowed.reason === "type-not-offered"
            ? "The Mind Map does not offer that connection type."
            : "Only Mind Map nodes can be connected here."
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
  // Keyboard shortcuts
  // - Escape always fires (global reset).
  // - Delete/Backspace is guarded against editable targets so it doesn't
  //   fire while typing in toolbar inputs or the inline node editor.
  // ---------------------------------------------------------------------------

  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (clearSelectionOnEscape(e.key)) {
        setConnectState({ phase: "idle" });
        cancelEdit();
        cancelEdgeEdit();
        setSelectedEdgeId(null);
        return;
      }

      const tag = (e.target as HTMLElement).tagName.toLowerCase();
      const isEditable =
        tag === "input" ||
        tag === "textarea" ||
        tag === "select" ||
        (e.target as HTMLElement).isContentEditable;

      if (isEditable) return;

      if (e.key === "Delete" || e.key === "Backspace") {
        if (selectedEdgeId) {
          deleteRelationship(selectedEdgeId).catch((err: unknown) => {
            setLocalError(
              err instanceof Error ? err.message : "Failed to delete edge."
            );
          });
          setSelectedEdgeId(null);
        }
      }
    },
    [selectedEdgeId, deleteRelationship, cancelEdit, cancelEdgeEdit]
  );

  useEffect(() => {
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [handleKeyDown]);

  // ---------------------------------------------------------------------------
  // Auto-layout: removes the saved positions of the Mind Map nodes. The tree layout shows again.
  // ---------------------------------------------------------------------------

  const handleAutoLayout = async () => {
    setDragPos(null);
    if (!isDocumentSaved) return;
    const result = await clearMindMapPositions();
    if (!result.ok) setLocalError(result.error);
  };

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  if (!isDocumentSaved) {
    return (
      <WelcomePanel viewName="Mind Map" />
    );
  }

  if (nodes.length === 0) {
    return (
      <>
        <EmptyViewState
          view="mindmap"
          document={document}
          onExtract={() => runExtraction("mindmap")}
          onImproveWithAI={() => void improveWithAI("mindmap")}
          onAddManually={() => {
            addManually("mindmap").catch((error: unknown) => {
              setLocalError(error instanceof Error ? error.message : "Failed to save node.");
            });
          }}
        />
        <ExtractProposalPanel view="mindmap" />
      </>
    );
  }

  return (
    <div className="mindmap-view">
      {/* Toolbar */}
      <div className="graph-toolbar">
        <button
          className="btn btn--sm"
          title="Add a child under the selected node"
          onClick={() => void handleAddChild()}
        >
          + Add child
        </button>
        <button
          className="btn btn--sm"
          onClick={() => {
            addManually("mindmap").catch((error: unknown) => {
              setLocalError(error instanceof Error ? error.message : "Failed to save node.");
            });
          }}
        >
          + Add node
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
                {connectTypes("mindmap").map((type) => (
                  <option key={type} value={type}>
                    {type === "parent-child" ? "Parent → Child" : "Related"}
                  </option>
                ))}
              </select>
            </label>
            {connectType === "branch" && (
              <input
                className="toolbar-input"
                placeholder="Branch label…"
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

        <ExtractButton view="mindmap" />
        <button className="btn btn--sm btn--ghost" onClick={() => void handleAutoLayout()}>
          Auto-layout
        </button>

        {selectedEdge && isMindMapLabelEditable(selectedEdge) && edgeEdit.editingId !== selectedEdge.id && (
          <button
            className="btn btn--sm"
            title="Edit the label of the selected Related link"
            onClick={() => edgeEdit.startEdit(selectedEdge.id, selectedEdge.label)}
          >
            {selectedEdge.label ? "Edit label" : "Add label"}
          </button>
        )}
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

      <ExtractProposalPanel view="mindmap" />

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
            ? "Click the SOURCE node…"
            : "Source selected. Now click the TARGET node."}
        </div>
      )}

      {/* SVG Canvas. It sits inside its own scroll area: an <svg> is not a scroll container,
          so styling the svg itself to scroll let the flex layout shrink it and clip the
          lower nodes (kiroween-demo-readiness R2). */}
      <div className="graph-scroll" data-view="mindmap">
      <svg
        className="graph-canvas"
        width={canvasW}
        height={canvasH}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onClick={() => {
          setSelectedEdgeId(null);
          useSelectionStore.getState().clearSelection();
        }}
      >
        <defs>
          <marker
            id="arrowhead-mm"
            markerWidth="8"
            markerHeight="6"
            refX="8"
            refY="3"
            orient="auto"
          >
            <polygon points="0 0, 8 3, 0 6" fill="#6366f1" />
          </marker>
          <marker
            id="arrowhead-mm-dim"
            markerWidth="8"
            markerHeight="6"
            refX="8"
            refY="3"
            orient="auto"
          >
            <polygon points="0 0, 8 3, 0 6" fill="#c7c8f5" />
          </marker>
        </defs>

        <g transform={`translate(${CANVAS_PAD}, ${CANVAS_PAD})`}>
        {/* Edges */}
        {edges.map((rel) => {
          const src = positions[rel.sourceBlockId];
          const tgt = positions[rel.targetBlockId];
          if (!src || !tgt) return null;

          const isPrimary = PRIMARY_TYPES.has(rel.type);
          const isSelected = selectedEdgeId === rel.id;

          const midX =
            (src.x + NODE_W / 2 + tgt.x + NODE_W / 2) / 2;
          const midY =
            (src.y + NODE_H / 2 + tgt.y + NODE_H / 2) / 2;
          const route = routing.edges.get(rel.id);
          const d = route?.path ?? edgePath(src, tgt);
          const labelPos = route?.label ?? { x: midX, y: midY, anchor: "middle" as const };
          const isLabelEditable = isMindMapLabelEditable(rel);
          const isEditingLabel = edgeEdit.editingId === rel.id;
          const editBox = isEditingLabel ? labelEditorBox(route, { x: midX, y: midY }) : null;

          return (
            <g
              key={rel.id}
              className={`graph-edge${isPrimary ? "" : " graph-edge--dim"}${
                isSelected ? " graph-edge--selected" : ""
              }`}
              data-edge-id={rel.id}
              data-edge-type={rel.type}
              onClick={(e) => {
                e.stopPropagation();
                setSelectedEdgeId(
                  rel.id === selectedEdgeId ? null : rel.id
                );
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                if (!isLabelEditable) return;
                setSelectedEdgeId(rel.id);
                edgeEdit.startEdit(rel.id, rel.label);
              }}
            >
              {/* Wide invisible hit area */}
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
                  isSelected ? "#f59e0b" : isPrimary ? "#6366f1" : "#c7c8f5"
                }
                strokeWidth={isSelected ? 2.5 : 1.5}
                fill="none"
                markerEnd={
                  isPrimary
                    ? "url(#arrowhead-mm)"
                    : "url(#arrowhead-mm-dim)"
                }
              />
              {editBox && (
                <foreignObject x={editBox.x} y={editBox.y} width={editBox.width} height={editBox.height}>
                  <input
                    // @ts-expect-error – xmlns needed for SVG foreignObject
                    xmlns="http://www.w3.org/1999/xhtml"
                    className="graph-node__edit-input graph-edge__edit-input"
                    aria-label="Link label"
                    placeholder="Link label…"
                    autoFocus
                    value={edgeEdit.draftText}
                    onClick={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => e.stopPropagation()}
                    onPointerDown={(e) => e.stopPropagation()}
                    onChange={(e) => edgeEdit.setEditDraft(e.target.value)}
                    onBlur={edgeEdit.commitEdit}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") edgeEdit.commitEdit();
                      if (e.key === "Escape") edgeEdit.cancelEdit();
                    }}
                  />
                </foreignObject>
              )}
              {rel.label && !isEditingLabel && (
                <text
                  x={labelPos.x}
                  y={labelPos.y}
                  className={`graph-edge-label graph-edge-label--mindmap${labelPos.anchor === "start" ? " graph-edge-label--side" : ""}`}
                  data-edge-label={rel.id}
                >
                  {renderSvg(parseInline(rel.label))}
                </text>
              )}
            </g>
          );
        })}

        {/* Nodes */}
        {visibleNodes.map((block) => {
          const pos = positions[block.id];

          const isEditing = editingId === block.id;
          const isConnectSource =
            connectState.phase === "selectTarget" &&
            connectState.sourceId === block.id;
          const isConnecting = connectState.phase !== "idle";
          // blockLabel shortens long text for display; wrapping and hover use the full string.
          const fullLabel = typeof block.content === "string" ? block.content : blockLabel(block);
          const lines = wrapFormattedLabel(fullLabel);
          const firstY = NODE_H / 2 - ((lines.length - 1) * LINE_H) / 2 - 2;
          const canCollapse = layout.hasChildren.has(block.id);
          const hiddenUnder = layout.hiddenCounts.get(block.id) ?? 0;

          return (
            <g
              key={block.id}
              className={`graph-node ${blockTypeClass(block.type)}${
                selectedBlockIds.includes(block.id) ? " is-block-selected" : ""
              }${linked.has(block.id) ? " is-block-linked" : ""}${
                isConnectSource ? " graph-node--connect-source" : ""
              }${isConnecting ? " graph-node--connectable" : ""}`}
              transform={`translate(${pos.x}, ${pos.y})`}
              onPointerDown={(e) => onNodePointerDown(e, block.id)}
              onClick={(e) => {
                e.stopPropagation();
                handleNodeClick(block.id);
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
              <rect
                width={NODE_W}
                height={NODE_H}
                rx={8}
                className="graph-node__rect"
              />

              {isEditing ? (
                <foreignObject
                  x={4}
                  y={4}
                  width={NODE_W - 8}
                  height={NODE_H - 8}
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
                  y={firstY}
                  textAnchor="middle"
                  className="graph-node__label"
                >
                  {lines.map((line, i) => (
                    <tspan key={i} x={NODE_W / 2} dy={i === 0 ? 0 : LINE_H}>
                      {renderSvg(line)}
                    </tspan>
                  ))}
                </text>
              )}

              <g
                className="graph-node__delete-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  void handleDeleteNode(block.id);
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

              {canCollapse && (
                <g
                  className="mm-collapse-btn"
                  style={{ cursor: "pointer" }}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleCollapsed(block.id);
                  }}
                >
                  <title>{hiddenUnder > 0 ? `Expand (${hiddenUnder} hidden)` : "Collapse"}</title>
                  <circle cx={NODE_W} cy={NODE_H / 2} r={10} fill="#fff" stroke="#6366f1" />
                  <text
                    x={NODE_W}
                    y={NODE_H / 2}
                    dominantBaseline="middle"
                    textAnchor="middle"
                    fontSize={10}
                    fill="#6366f1"
                  >
                    {hiddenUnder > 0 ? `+${hiddenUnder}` : "−"}
                  </text>
                </g>
              )}

              <SvgLinkBadge status={statuses.get(block.id) ?? "authored"} x={NODE_W - 6} y={NODE_H - 5} />

              {/* Block type badge */}
              <text x={6} y={NODE_H - 5} className="graph-node__type-badge">
                {block.type}
              </text>
            </g>
          );
        })}
        </g>
      </svg>
      </div>

      {inspected && <NodeInspector blockId={inspected.id} view="mindmap" />}

      <p className="graph-hint-footer">
        Drag to move · Double-click to edit text nodes · Select a node and "Add child" · "Connect nodes" to draw edges · Double-click a Related link to label it · Delete removes selected edge
      </p>
      {(hiddenLinks > 0 || hiddenBlocks > 0) && (
        <p className="graph-hint-footer mindmap-hidden-note">
          {hiddenBlocks > 0 && `${hiddenBlocks} other block${hiddenBlocks === 1 ? "" : "s"} (text, tables, steps) kept in their own views. `}
          {hiddenLinks > 0 && `${hiddenLinks} link${hiddenLinks === 1 ? "" : "s"} to other views hidden here.`}
        </p>
      )}
    </div>
  );
}
