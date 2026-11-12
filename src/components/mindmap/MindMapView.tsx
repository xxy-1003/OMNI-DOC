import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ContentBlock, Relationship } from "../../core/document";
import { useDocumentStore } from "../../store/documentStore";
import { blockLabel, blockTypeClass, isInlineEditable } from "../shared/blockUtils";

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

const NODE_W = 140;
const NODE_H = 44;
const CANVAS_W = 1200;
const CANVAS_H = 800;

// Relationship types shown as primary in Mind Map (others preserved, dimmed)
const PRIMARY_TYPES = new Set<Relationship["type"]>(["parent-child", "related"]);

// ---------------------------------------------------------------------------
// Auto-layout: radial around the first block
// ---------------------------------------------------------------------------

function radialLayout(
  blockIds: string[],
  existing: Record<string, NodePos>
): Record<string, NodePos> {
  const positions: Record<string, NodePos> = {};
  let unplaced = blockIds.filter((id) => !existing[id]);

  for (const id of blockIds) {
    if (existing[id]) positions[id] = existing[id];
  }

  if (unplaced.length === 0) return positions;

  const cx = CANVAS_W / 2;
  const cy = CANVAS_H / 2;

  const root = unplaced[0];
  unplaced = unplaced.slice(1);
  positions[root] = { x: cx - NODE_W / 2, y: cy - NODE_H / 2 };

  const RING_RADIUS = [180, 340, 500];
  const perRing = [6, 10, 16];
  let ring = 0;
  let placed = 0;

  for (const id of unplaced) {
    const r = RING_RADIUS[Math.min(ring, RING_RADIUS.length - 1)];
    const count = perRing[Math.min(ring, perRing.length - 1)];
    const angle = (placed % count) * ((2 * Math.PI) / count);
    positions[id] = {
      x: cx + r * Math.cos(angle) - NODE_W / 2,
      y: cy + r * Math.sin(angle) - NODE_H / 2,
    };
    placed++;
    if (placed % count === 0) {
      ring++;
      placed = 0;
    }
  }

  return positions;
}

// ---------------------------------------------------------------------------
// SVG edge path (quadratic bezier)
// ---------------------------------------------------------------------------

function edgePath(src: NodePos, tgt: NodePos): string {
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
  const addContentBlock = useDocumentStore((s) => s.addContentBlock);
  const updateContentBlock = useDocumentStore((s) => s.updateContentBlock);
  const deleteContentBlock = useDocumentStore((s) => s.deleteContentBlock);
  const addRelationship = useDocumentStore((s) => s.addRelationship);
  const deleteRelationship = useDocumentStore((s) => s.deleteRelationship);
  const setNodePositionStore = useDocumentStore((s) => s.setNodePosition);
  const setViewNodePositions = useDocumentStore((s) => s.setViewNodePositions);

  const isDocumentSaved = documents.some((d) => d.id === document.id);

  // ---------------------------------------------------------------------------
  // Position state: computed from saved data + auto-layout.
  //
  // We use a "version" state derived from the doc key. When the doc key
  // changes, `basePositions` changes (new useMemo result), and we reset
  // `positions` using the useState initialiser pattern via a key on the
  // component — but since we cannot use a key on the hook itself, we
  // instead store a `posVersion` that tracks the last docKey we synced,
  // and use the useState functional updater inside an effect to sync.
  //
  // The effect is intentionally synchronised to `basePositions` (not docKey)
  // so we always use the most-recently computed layout.
  // ---------------------------------------------------------------------------

  const docKey = `${document.id}:${document.blocks.length}`;

  const basePositions = useMemo(() => {
    const saved = document.views.mindMap?.nodePositions ?? {};
    return radialLayout(
      document.blocks.map((b) => b.id),
      saved
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docKey]);

  const [positions, setPositions] = useState<Record<string, NodePos>>(basePositions);
  const positionsRef = useRef<Record<string, NodePos>>(basePositions);

  // Sync positions when the document identity or block count changes.
  // Using useEffect here is correct: positions are derived from props/state
  // and are updated after the commit phase to avoid cascading renders.
  const syncedDocKey = useRef(docKey);
  useEffect(() => {
    if (syncedDocKey.current !== docKey) {
      syncedDocKey.current = docKey;
      setPositions(basePositions);
      positionsRef.current = basePositions;
    }
  }, [docKey, basePositions]);

  // Keep ref current for drag handler
  useEffect(() => {
    positionsRef.current = positions;
  }, [positions]);

  // ---------------------------------------------------------------------------
  // Local UI state
  // ---------------------------------------------------------------------------

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [connectState, setConnectState] = useState<ConnectState>({ phase: "idle" });
  const [connectType, setConnectType] = useState<Relationship["type"]>("related");
  const [connectLabel, setConnectLabel] = useState("");
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const dragRef = useRef<DragState | null>(null);

  // ---------------------------------------------------------------------------
  // Drag handlers
  // ---------------------------------------------------------------------------

  const onNodePointerDown = useCallback(
    (e: React.PointerEvent<SVGGElement>, blockId: string) => {
      if (connectState.phase !== "idle") return;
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
    [connectState.phase]
  );

  const onPointerMove = useCallback((e: React.PointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = e.clientX - drag.startMouseX;
    const dy = e.clientY - drag.startMouseY;
    setPositions((prev) => ({
      ...prev,
      [drag.blockId]: { x: drag.startNodeX + dx, y: drag.startNodeY + dy },
    }));
  }, []);

  const onPointerUp = useCallback(() => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    const pos = positionsRef.current[drag.blockId];
    if (pos && isDocumentSaved) {
      setNodePositionStore("mindMap", drag.blockId, pos);
    }
  }, [isDocumentSaved, setNodePositionStore]);

  // ---------------------------------------------------------------------------
  // Add block
  // ---------------------------------------------------------------------------

  const handleAddNode = async () => {
    if (!isDocumentSaved) return;
    await addContentBlock("concept", "New concept");
  };

  // ---------------------------------------------------------------------------
  // Edit block (inline; string content only)
  // ---------------------------------------------------------------------------

  const startEdit = (block: ContentBlock) => {
    if (!isInlineEditable(block)) return;
    setEditingId(block.id);
    setEditDraft(typeof block.content === "string" ? block.content : "");
  };

  const commitEdit = async () => {
    if (editingId && editDraft.trim()) {
      await updateContentBlock(editingId, { content: editDraft });
    }
    setEditingId(null);
    setEditDraft("");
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
      const result = await addRelationship(
        connectState.sourceId,
        blockId,
        connectType,
        connectLabel.trim() || undefined
      );
      setConnectState({ phase: "idle" });
      setConnectLabel("");
      if (!result.ok) setLocalError(result.error);
    }
  };

  // ---------------------------------------------------------------------------
  // Keyboard shortcuts
  // ---------------------------------------------------------------------------

  const handleKeyDown = useCallback(
    async (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setConnectState({ phase: "idle" });
        setEditingId(null);
        setSelectedEdgeId(null);
        return;
      }
      if ((e.key === "Delete" || e.key === "Backspace") && editingId === null) {
        if (selectedEdgeId) {
          await deleteRelationship(selectedEdgeId);
          setSelectedEdgeId(null);
        }
      }
    },
    [selectedEdgeId, editingId, deleteRelationship]
  );

  useEffect(() => {
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [handleKeyDown]);

  // ---------------------------------------------------------------------------
  // Auto-layout reset
  // ---------------------------------------------------------------------------

  const handleAutoLayout = async () => {
    const freshPositions = radialLayout(
      document.blocks.map((b) => b.id),
      {}
    );
    setPositions(freshPositions);
    positionsRef.current = freshPositions;
    if (isDocumentSaved) {
      await setViewNodePositions("mindMap", freshPositions);
    }
  };

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  if (!isDocumentSaved) {
    return (
      <div className="view-empty">
        <p>Create or open a document to use Mind Map view.</p>
      </div>
    );
  }

  if (document.blocks.length === 0) {
    return (
      <div className="view-empty">
        <p>No blocks yet.</p>
        <button className="btn" onClick={handleAddNode}>
          Add first node
        </button>
      </div>
    );
  }

  return (
    <div className="mindmap-view">
      {/* Toolbar */}
      <div className="graph-toolbar">
        <button className="btn btn--sm" onClick={handleAddNode}>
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
                <option value="parent-child">Parent → Child</option>
                <option value="related">Related</option>
                <option value="next">Next</option>
                <option value="branch">Branch</option>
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
                if (document.blocks.length < 2) {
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

        <button className="btn btn--sm btn--ghost" onClick={handleAutoLayout}>
          Auto-layout
        </button>

        {selectedEdgeId && (
          <button
            className="btn btn--sm btn--danger"
            onClick={async () => {
              await deleteRelationship(selectedEdgeId);
              setSelectedEdgeId(null);
            }}
          >
            Delete edge
          </button>
        )}
      </div>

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

      {/* SVG Canvas */}
      <svg
        className="graph-canvas"
        width={CANVAS_W}
        height={CANVAS_H}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onClick={() => setSelectedEdgeId(null)}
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

        {/* Edges */}
        {document.relationships.map((rel) => {
          const src = positions[rel.sourceBlockId];
          const tgt = positions[rel.targetBlockId];
          if (!src || !tgt) return null;

          const isPrimary = PRIMARY_TYPES.has(rel.type);
          const isSelected = selectedEdgeId === rel.id;

          const midX =
            (src.x + NODE_W / 2 + tgt.x + NODE_W / 2) / 2;
          const midY =
            (src.y + NODE_H / 2 + tgt.y + NODE_H / 2) / 2;

          return (
            <g
              key={rel.id}
              className={`graph-edge${isPrimary ? "" : " graph-edge--dim"}${
                isSelected ? " graph-edge--selected" : ""
              }`}
              onClick={(e) => {
                e.stopPropagation();
                setSelectedEdgeId(
                  rel.id === selectedEdgeId ? null : rel.id
                );
              }}
            >
              {/* Wide invisible hit area */}
              <path
                d={edgePath(src, tgt)}
                stroke="transparent"
                strokeWidth={12}
                fill="none"
                style={{ cursor: "pointer" }}
              />
              <path
                d={edgePath(src, tgt)}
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
              {rel.label && (
                <text
                  x={midX}
                  y={midY}
                  className="graph-edge-label"
                >
                  {rel.label}
                </text>
              )}
            </g>
          );
        })}

        {/* Nodes */}
        {document.blocks.map((block) => {
          const pos = positions[block.id];
          if (!pos) return null;

          const isEditing = editingId === block.id;
          const isConnectSource =
            connectState.phase === "selectTarget" &&
            connectState.sourceId === block.id;
          const isConnecting = connectState.phase !== "idle";

          return (
            <g
              key={block.id}
              className={`graph-node ${blockTypeClass(block.type)}${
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
                      if (e.key === "Escape") {
                        setEditingId(null);
                        setEditDraft("");
                      }
                    }}
                  />
                </foreignObject>
              ) : (
                <text
                  x={NODE_W / 2}
                  y={NODE_H / 2}
                  dominantBaseline="middle"
                  textAnchor="middle"
                  className="graph-node__label"
                >
                  {blockLabel(block)}
                </text>
              )}

              {/* Delete button (visible on hover via CSS) */}
              <g
                className="graph-node__delete-btn"
                onClick={async (e) => {
                  e.stopPropagation();
                  await deleteContentBlock(block.id);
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

              {/* Block type badge */}
              <text x={6} y={NODE_H - 5} className="graph-node__type-badge">
                {block.type}
              </text>

              {/* Tooltip for structured-content blocks */}
              {!isInlineEditable(block) && (
                <title>{`${block.type} — structured content (not inline-editable)`}</title>
              )}
            </g>
          );
        })}
      </svg>

      <p className="graph-hint-footer">
        Drag to move · Double-click to edit text nodes · "Connect nodes" to draw edges · Delete removes selected edge
      </p>
    </div>
  );
}
