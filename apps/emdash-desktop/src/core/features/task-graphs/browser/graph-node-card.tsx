import { Badge, type BadgeTone } from '@emdash/ui/react/primitives';
import {
  ExternalLink,
  GitPullRequest,
  RotateCcw,
  SquareArrowOutUpRight,
  TriangleAlert,
  X,
} from 'lucide-react';
import type * as React from 'react';
import { IntegrationIcon } from '@core/features/integrations/contributions/browser/integration-icon';
import { linkedIssueDisplayIdentifier } from '@core/primitives/linked-issues/api';
import { cn } from '@core/primitives/styling/browser/cn';
import type {
  TaskGraphNode,
  TaskGraphNodeState,
  TaskGraphNodeStatus,
} from '@core/primitives/task-graphs/api/task-graph';

export const NODE_WIDTH = 248;
export const NODE_HEIGHT = 96;

const STATE_META: Record<TaskGraphNodeState, { label: string; tone: BadgeTone; ring: string }> = {
  blocked: { label: 'Blocked', tone: 'neutral', ring: 'border-border' },
  ready: { label: 'Ready', tone: 'info', ring: 'border-border-info' },
  running: { label: 'Running', tone: 'warning', ring: 'border-border-warning' },
  done: { label: 'Done', tone: 'success', ring: 'border-border-success' },
  failed: { label: 'Failed', tone: 'error', ring: 'border-border-destructive' },
};

export type GraphNodeCardProps = {
  node: TaskGraphNode;
  status: TaskGraphNodeStatus | undefined;
  position: { x: number; y: number };
  selected: boolean;
  connectTarget: boolean;
  onPointerDown(event: React.PointerEvent<HTMLDivElement>): void;
  onPortPointerDown(event: React.PointerEvent<HTMLButtonElement>): void;
  onOpenTask(taskId: string): void;
  onOpenUrl(url: string): void;
  onRetry(): void;
  onRemove(): void;
};

function IconAction({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick(): void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className="flex size-5 items-center justify-center rounded text-foreground-muted hover:bg-background-2 hover:text-foreground"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
    >
      {children}
    </button>
  );
}

export function GraphNodeCard({
  node,
  status,
  position,
  selected,
  connectTarget,
  onPointerDown,
  onPortPointerDown,
  onOpenTask,
  onOpenUrl,
  onRetry,
  onRemove,
}: GraphNodeCardProps) {
  const meta = status ? STATE_META[status.state] : undefined;
  const identifier = linkedIssueDisplayIdentifier(node.issue);

  return (
    <div
      data-graph-node-id={node.id}
      role="group"
      aria-label={`${identifier ?? ''} ${node.issue.title}`.trim()}
      className={cn(
        'group absolute flex cursor-grab flex-col gap-1.5 rounded-lg border bg-background-1 p-2.5 shadow-sm select-none active:cursor-grabbing',
        meta?.ring ?? 'border-border',
        selected && 'ring-2 ring-foreground-info',
        connectTarget && 'ring-2 ring-foreground-success'
      )}
      style={{
        left: position.x,
        top: position.y,
        width: NODE_WIDTH,
        height: NODE_HEIGHT,
      }}
      onPointerDown={onPointerDown}
    >
      {/* Input port: dependencies arrive here. */}
      <span
        aria-hidden
        className="absolute top-1/2 -left-1.5 size-3 -translate-y-1/2 rounded-full border border-border-2 bg-background"
      />
      <div className="flex min-w-0 items-center gap-1.5">
        <IntegrationIcon provider={node.issue.provider} size={14} />
        {identifier && (
          <span className="shrink-0 text-xs font-medium text-foreground-muted">{identifier}</span>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
          {status?.taskId && (
            <IconAction label="Open task" onClick={() => onOpenTask(status.taskId as string)}>
              <SquareArrowOutUpRight className="size-3" />
            </IconAction>
          )}
          {status?.prUrl && (
            <IconAction label="Open pull request" onClick={() => onOpenUrl(status.prUrl as string)}>
              <GitPullRequest className="size-3" />
            </IconAction>
          )}
          {node.issue.url && (
            <IconAction label="Open issue" onClick={() => onOpenUrl(node.issue.url)}>
              <ExternalLink className="size-3" />
            </IconAction>
          )}
          {status?.state === 'failed' && (
            <IconAction label="Retry" onClick={onRetry}>
              <RotateCcw className="size-3" />
            </IconAction>
          )}
          <IconAction label="Remove from graph" onClick={onRemove}>
            <X className="size-3" />
          </IconAction>
        </div>
      </div>
      <p className="line-clamp-2 text-sm leading-snug text-foreground" title={node.issue.title}>
        {node.issue.title}
      </p>
      <div className="mt-auto flex min-w-0 items-center gap-1.5">
        {meta ? (
          <Badge tone={meta.tone}>{meta.label}</Badge>
        ) : (
          <Badge tone="neutral" variant="outline">
            {node.issue.status ?? 'Unknown'}
          </Badge>
        )}
        {status?.warning && (
          <span
            role="img"
            aria-label={`Warning: ${status.warning}`}
            title={`Setup reported a problem, but the task kept running: ${status.warning}`}
            className="shrink-0 text-foreground-warning"
          >
            <TriangleAlert className="size-3.5" />
          </span>
        )}
        {status && (
          <span className="truncate text-xs text-foreground-passive" title={status.reason}>
            {status.reason}
          </span>
        )}
      </div>
      {/* Output port: drag from here onto another node to make it depend on this one. */}
      <button
        type="button"
        aria-label="Drag to a dependent issue"
        title="Drag onto an issue that depends on this one"
        className="absolute top-1/2 -right-2 size-4 -translate-y-1/2 cursor-crosshair rounded-full border-2 border-foreground-info bg-background hover:scale-125"
        onPointerDown={onPortPointerDown}
      />
    </div>
  );
}
