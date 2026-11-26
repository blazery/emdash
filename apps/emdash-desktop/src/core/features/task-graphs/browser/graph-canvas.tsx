import { Workflow } from 'lucide-react';
import type * as React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { LinkedIssue } from '@core/primitives/linked-issues/api';
import { cn } from '@core/primitives/styling/browser/cn';
import type {
  TaskGraphEdge,
  TaskGraphNode,
  TaskGraphNodeStatus,
} from '@core/primitives/task-graphs/api/task-graph';
import { GraphNodeCard, NODE_HEIGHT, NODE_WIDTH } from './graph-node-card';

/** MIME type used to drag issues from the palette onto the canvas. */
export const ISSUE_DRAG_MIME = 'application/x-emdash-issue';

type Point = { x: number; y: number };

type Selection = { kind: 'node' | 'edge'; id: string } | null;

type Interaction =
  | { kind: 'idle' }
  | { kind: 'pan'; startClient: Point; startPan: Point }
  | { kind: 'move'; nodeId: string; offset: Point; position: Point; moved: boolean }
  | { kind: 'connect'; fromId: string; pointer: Point; hoverId: string | null };

const MIN_ZOOM = 0.4;
const MAX_ZOOM = 1.6;

export type GraphCanvasProps = {
  nodes: TaskGraphNode[];
  edges: TaskGraphEdge[];
  statuses: ReadonlyMap<string, TaskGraphNodeStatus>;
  onDropIssue(issue: LinkedIssue, position: Point): void;
  onMoveNode(nodeId: string, position: Point): void;
  onConnect(from: string, to: string): void;
  onRemoveNode(nodeId: string): void;
  onRemoveEdge(edgeId: string): void;
  onOpenTask(taskId: string): void;
  onOpenUrl(url: string): void;
  onRetryNode(nodeId: string): void;
};

function edgePath(from: Point, to: Point): string {
  const dx = Math.max(40, Math.abs(to.x - from.x) / 2);
  return `M ${from.x} ${from.y} C ${from.x + dx} ${from.y}, ${to.x - dx} ${to.y}, ${to.x} ${to.y}`;
}

function outPort(position: Point): Point {
  return { x: position.x + NODE_WIDTH, y: position.y + NODE_HEIGHT / 2 };
}

function inPort(position: Point): Point {
  return { x: position.x, y: position.y + NODE_HEIGHT / 2 };
}

function nodeIdAt(clientX: number, clientY: number): string | null {
  const element = document.elementFromPoint(clientX, clientY);
  const nodeElement = element?.closest<HTMLElement>('[data-graph-node-id]');
  return nodeElement?.dataset.graphNodeId ?? null;
}

export function GraphCanvas({
  nodes,
  edges,
  statuses,
  onDropIssue,
  onMoveNode,
  onConnect,
  onRemoveNode,
  onRemoveEdge,
  onOpenTask,
  onOpenUrl,
  onRetryNode,
}: GraphCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [pan, setPan] = useState<Point>({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [selection, setSelection] = useState<Selection>(null);
  const [interaction, setInteraction] = useState<Interaction>({ kind: 'idle' });
  const [dropActive, setDropActive] = useState(false);

  const toWorld = useCallback(
    (clientX: number, clientY: number): Point => {
      const rect = containerRef.current?.getBoundingClientRect();
      const left = rect?.left ?? 0;
      const top = rect?.top ?? 0;
      return { x: (clientX - left - pan.x) / zoom, y: (clientY - top - pan.y) / zoom };
    },
    [pan, zoom]
  );

  // Window-level tracking keeps drags working when the pointer leaves the canvas.
  useEffect(() => {
    if (interaction.kind === 'idle') return;
    const handleMove = (event: PointerEvent) => {
      if (interaction.kind === 'pan') {
        setPan({
          x: interaction.startPan.x + event.clientX - interaction.startClient.x,
          y: interaction.startPan.y + event.clientY - interaction.startClient.y,
        });
      } else if (interaction.kind === 'move') {
        const world = toWorld(event.clientX, event.clientY);
        setInteraction({
          ...interaction,
          moved: true,
          position: {
            x: Math.round(world.x - interaction.offset.x),
            y: Math.round(world.y - interaction.offset.y),
          },
        });
      } else if (interaction.kind === 'connect') {
        const hoverId = nodeIdAt(event.clientX, event.clientY);
        setInteraction({
          ...interaction,
          pointer: toWorld(event.clientX, event.clientY),
          hoverId: hoverId && hoverId !== interaction.fromId ? hoverId : null,
        });
      }
    };
    const handleUp = (event: PointerEvent) => {
      if (interaction.kind === 'move' && interaction.moved) {
        onMoveNode(interaction.nodeId, interaction.position);
      }
      if (interaction.kind === 'connect') {
        const target = nodeIdAt(event.clientX, event.clientY);
        if (target && target !== interaction.fromId) onConnect(interaction.fromId, target);
      }
      setInteraction({ kind: 'idle' });
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };
  }, [interaction, onConnect, onMoveNode, toWorld]);

  // Pointer drags that leave the canvas would otherwise select text across the page
  // (palette, toolbar). Disable selection document-wide for the duration of a drag.
  const dragging = interaction.kind !== 'idle';
  useEffect(() => {
    if (!dragging) return;
    const { style } = document.body;
    const previous = style.userSelect;
    style.userSelect = 'none';
    window.getSelection()?.removeAllRanges();
    return () => {
      style.userSelect = previous;
    };
  }, [dragging]);

  const positionOf = (node: TaskGraphNode): Point =>
    interaction.kind === 'move' && interaction.nodeId === node.id
      ? interaction.position
      : node.position;

  const handleBackgroundPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    // Prevent the browser from starting a text selection; focus manually instead.
    event.preventDefault();
    containerRef.current?.focus();
    setSelection(null);
    setInteraction({
      kind: 'pan',
      startClient: { x: event.clientX, y: event.clientY },
      startPan: pan,
    });
  };

  const handleWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    if (event.ctrlKey || event.metaKey) {
      const rect = containerRef.current?.getBoundingClientRect();
      const cx = event.clientX - (rect?.left ?? 0);
      const cy = event.clientY - (rect?.top ?? 0);
      const nextZoom = Math.min(
        MAX_ZOOM,
        Math.max(MIN_ZOOM, zoom * (event.deltaY < 0 ? 1.1 : 0.9))
      );
      // Keep the world point under the cursor fixed while zooming.
      setPan({
        x: cx - ((cx - pan.x) / zoom) * nextZoom,
        y: cy - ((cy - pan.y) / zoom) * nextZoom,
      });
      setZoom(nextZoom);
      return;
    }
    setPan({ x: pan.x - event.deltaX, y: pan.y - event.deltaY });
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!selection || (event.key !== 'Delete' && event.key !== 'Backspace')) return;
    event.preventDefault();
    if (selection.kind === 'node') onRemoveNode(selection.id);
    else onRemoveEdge(selection.id);
    setSelection(null);
  };

  const handleDragOver = (event: React.DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes(ISSUE_DRAG_MIME)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setDropActive(true);
  };

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    setDropActive(false);
    const raw = event.dataTransfer.getData(ISSUE_DRAG_MIME);
    if (!raw) return;
    event.preventDefault();
    try {
      const issue = JSON.parse(raw) as LinkedIssue;
      const world = toWorld(event.clientX, event.clientY);
      onDropIssue(issue, {
        x: Math.round(world.x - NODE_WIDTH / 2),
        y: Math.round(world.y - NODE_HEIGHT / 2),
      });
    } catch {
      // Ignore payloads that are not issues.
    }
  };

  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  const connectFrom =
    interaction.kind === 'connect' ? nodesById.get(interaction.fromId) : undefined;

  return (
    <div
      ref={containerRef}
      tabIndex={0}
      aria-label="Task graph canvas"
      className={cn(
        'relative min-h-0 flex-1 overflow-hidden rounded-lg border bg-background outline-none select-none',
        dropActive ? 'border-border-info' : 'border-border',
        interaction.kind === 'pan' && 'cursor-grabbing'
      )}
      style={{
        backgroundImage: 'radial-gradient(circle, var(--color-border) 1px, transparent 1px)',
        backgroundSize: `${20 * zoom}px ${20 * zoom}px`,
        backgroundPosition: `${pan.x}px ${pan.y}px`,
      }}
      onPointerDown={handleBackgroundPointerDown}
      onWheel={handleWheel}
      onKeyDown={handleKeyDown}
      onDragOver={handleDragOver}
      onDragLeave={() => setDropActive(false)}
      onDrop={handleDrop}
    >
      {nodes.length === 0 && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 text-center text-foreground-muted">
          <Workflow className="size-8 text-foreground-passive" />
          <p className="text-sm">Drag issues here from the list on the left.</p>
          <p className="max-w-sm text-xs text-foreground-passive">
            Then drag from an issue&apos;s right-hand handle onto another issue to make the second
            one depend on the first.
          </p>
        </div>
      )}
      <div
        className="absolute top-0 left-0 origin-top-left"
        style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
      >
        <svg
          className="pointer-events-none absolute top-0 left-0 overflow-visible"
          width={1}
          height={1}
        >
          <defs>
            <marker
              id="task-graph-arrow"
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto-start-reverse"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" className="fill-foreground-muted" />
            </marker>
            <marker
              id="task-graph-arrow-active"
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto-start-reverse"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" className="fill-foreground-info" />
            </marker>
          </defs>
          {edges.map((edge) => {
            const from = nodesById.get(edge.from);
            const to = nodesById.get(edge.to);
            if (!from || !to) return null;
            const d = edgePath(outPort(positionOf(from)), inPort(positionOf(to)));
            const selected = selection?.kind === 'edge' && selection.id === edge.id;
            const done = statuses.get(edge.from)?.state === 'done';
            return (
              <g key={edge.id}>
                {/* Wide transparent hit area so thin edges are easy to click. */}
                <path
                  d={d}
                  className="cursor-pointer fill-none stroke-transparent"
                  style={{ pointerEvents: 'stroke' }}
                  strokeWidth={14}
                  onPointerDown={(event) => {
                    event.stopPropagation();
                    containerRef.current?.focus();
                    setSelection({ kind: 'edge', id: edge.id });
                  }}
                />
                <path
                  d={d}
                  className={cn(
                    'fill-none',
                    selected
                      ? 'stroke-foreground-info'
                      : done
                        ? 'stroke-foreground-success'
                        : 'stroke-foreground-muted'
                  )}
                  strokeWidth={selected ? 2.5 : 1.5}
                  strokeDasharray={done || selected ? undefined : '6 4'}
                  markerEnd={`url(#${selected ? 'task-graph-arrow-active' : 'task-graph-arrow'})`}
                />
              </g>
            );
          })}
          {connectFrom && interaction.kind === 'connect' && (
            <path
              d={edgePath(outPort(positionOf(connectFrom)), interaction.pointer)}
              className="fill-none stroke-foreground-info"
              strokeWidth={2}
              markerEnd="url(#task-graph-arrow-active)"
            />
          )}
        </svg>
        {nodes.map((node) => (
          <GraphNodeCard
            key={node.id}
            node={node}
            status={statuses.get(node.id)}
            position={positionOf(node)}
            selected={selection?.kind === 'node' && selection.id === node.id}
            connectTarget={interaction.kind === 'connect' && interaction.hoverId === node.id}
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              event.stopPropagation();
              event.preventDefault();
              containerRef.current?.focus();
              setSelection({ kind: 'node', id: node.id });
              const world = toWorld(event.clientX, event.clientY);
              setInteraction({
                kind: 'move',
                nodeId: node.id,
                offset: { x: world.x - node.position.x, y: world.y - node.position.y },
                position: node.position,
                moved: false,
              });
            }}
            onPortPointerDown={(event) => {
              if (event.button !== 0) return;
              event.stopPropagation();
              event.preventDefault();
              setInteraction({
                kind: 'connect',
                fromId: node.id,
                pointer: toWorld(event.clientX, event.clientY),
                hoverId: null,
              });
            }}
            onOpenTask={onOpenTask}
            onOpenUrl={onOpenUrl}
            onRetry={() => onRetryNode(node.id)}
            onRemove={() => onRemoveNode(node.id)}
          />
        ))}
      </div>
      <div className="pointer-events-none absolute right-2 bottom-2 rounded bg-background-1 px-1.5 py-0.5 text-[11px] text-foreground-passive">
        {Math.round(zoom * 100)}% · Ctrl+scroll to zoom · Delete removes selection
      </div>
    </div>
  );
}
