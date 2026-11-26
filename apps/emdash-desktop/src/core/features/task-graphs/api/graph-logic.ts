import type {
  TaskGraphEdge,
  TaskGraphNode,
  TaskGraphNodeStatus,
  TaskGraphRunState,
} from '@core/primitives/task-graphs/api/task-graph';

const CLOSED_ISSUE_STATUSES = new Set([
  'done',
  'closed',
  'completed',
  'complete',
  'resolved',
  'fixed',
  'merged',
  'released',
  'shipped',
]);

/**
 * Whether a provider-reported issue status means the issue is closed. Providers
 * report free-form workflow names (GitHub `closed`, Jira `Done`, Linear `Done`),
 * so this normalizes the common terminal "completed" names. Cancelled-style
 * statuses are deliberately not treated as developed.
 */
export function isClosedIssueStatus(status: string | undefined | null): boolean {
  if (!status) return false;
  return CLOSED_ISSUE_STATUSES.has(status.trim().toLowerCase());
}

/** Ids of the nodes `nodeId` depends on (edge sources pointing at it). */
export function dependenciesOf(edges: readonly TaskGraphEdge[], nodeId: string): string[] {
  return edges.filter((edge) => edge.to === nodeId).map((edge) => edge.from);
}

/**
 * Whether adding `from → to` would make the graph cyclic (or is a self-loop).
 * True when `from` is already reachable from `to`.
 */
export function wouldCreateCycle(
  edges: readonly TaskGraphEdge[],
  from: string,
  to: string
): boolean {
  if (from === to) return true;
  const outgoing = new Map<string, string[]>();
  for (const edge of edges) {
    const list = outgoing.get(edge.from) ?? [];
    list.push(edge.to);
    outgoing.set(edge.from, list);
  }
  const stack = [to];
  const seen = new Set<string>();
  while (stack.length > 0) {
    const current = stack.pop() as string;
    if (current === from) return true;
    if (seen.has(current)) continue;
    seen.add(current);
    stack.push(...(outgoing.get(current) ?? []));
  }
  return false;
}

/** Whether an edge between the two nodes (in that direction) already exists. */
export function hasEdge(edges: readonly TaskGraphEdge[], from: string, to: string): boolean {
  return edges.some((edge) => edge.from === from && edge.to === to);
}

/**
 * Longest-path layer of every node: roots are layer 0 and every node sits one
 * layer after its deepest dependency. Edges referencing missing nodes are ignored.
 */
export function computeLayers(
  nodes: readonly Pick<TaskGraphNode, 'id'>[],
  edges: readonly TaskGraphEdge[]
): Map<string, number> {
  const ids = new Set(nodes.map((node) => node.id));
  const valid = edges.filter((edge) => ids.has(edge.from) && ids.has(edge.to));
  const layers = new Map<string, number>();
  const visiting = new Set<string>();

  const layerOf = (id: string): number => {
    const known = layers.get(id);
    if (known !== undefined) return known;
    // Defensive: a cycle should be impossible, but never recurse forever.
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const deps = valid.filter((edge) => edge.to === id).map((edge) => edge.from);
    const layer = deps.length === 0 ? 0 : Math.max(...deps.map(layerOf)) + 1;
    visiting.delete(id);
    layers.set(id, layer);
    return layer;
  };

  for (const node of nodes) layerOf(node.id);
  return layers;
}

export const LAYOUT_COLUMN_WIDTH = 300;
export const LAYOUT_ROW_HEIGHT = 120;
const LAYOUT_ORIGIN = 40;

/** Left-to-right layered layout: one column per dependency depth. */
export function autoLayout(
  nodes: readonly TaskGraphNode[],
  edges: readonly TaskGraphEdge[]
): TaskGraphNode[] {
  const layers = computeLayers(nodes, edges);
  const rowsUsed = new Map<number, number>();
  return nodes.map((node) => {
    const layer = layers.get(node.id) ?? 0;
    const row = rowsUsed.get(layer) ?? 0;
    rowsUsed.set(layer, row + 1);
    return {
      ...node,
      position: {
        x: LAYOUT_ORIGIN + layer * LAYOUT_COLUMN_WIDTH,
        y: LAYOUT_ORIGIN + row * LAYOUT_ROW_HEIGHT,
      },
    };
  });
}

/** Observed external facts about one node, gathered by the scheduler. */
export type TaskGraphNodeFacts = {
  issueStatus?: string;
  /** Provider-reported closed flag; preferred over matching status names when present. */
  issueClosed?: boolean;
  /** False when the issue provider could not be reached for a fresh status. */
  issueStatusKnown: boolean;
  prMerged: boolean;
  prUrl?: string;
  /** Only meaningful when the node has a run: whether its task row still exists. */
  taskExists: boolean;
};

/**
 * Derives each node's execution state from the graph, the scheduler's run
 * records, and freshly observed facts.
 *
 * A node is developed (`done`) when its issue is closed and, if emdash ran it,
 * the run's PR is merged. Issues closed without an emdash task count as
 * developed externally. A node is `ready` when every dependency is developed.
 */
export function deriveNodeStatuses(input: {
  nodes: readonly TaskGraphNode[];
  edges: readonly TaskGraphEdge[];
  runState: TaskGraphRunState;
  facts: ReadonlyMap<string, TaskGraphNodeFacts>;
}): TaskGraphNodeStatus[] {
  const { nodes, edges, runState, facts } = input;
  const developed = new Map<string, boolean>();

  for (const node of nodes) {
    const fact = facts.get(node.id);
    const run = runState.nodes[node.id];
    const issueClosed = resolveIssueClosed(node, fact);
    const prMerged = fact?.prMerged ?? false;
    developed.set(node.id, issueClosed && (run === undefined || prMerged));
  }

  return nodes.map((node): TaskGraphNodeStatus => {
    const fact = facts.get(node.id);
    const run = runState.nodes[node.id];
    const issueStatus = fact?.issueStatus ?? node.issue.status;
    const issueClosed = resolveIssueClosed(node, fact);
    const prMerged = fact?.prMerged ?? false;
    const base = {
      nodeId: node.id,
      issueStatus,
      issueClosed,
      issueStatusKnown: fact?.issueStatusKnown ?? false,
      prMerged,
      ...(run && { taskId: run.taskId }),
      ...(fact?.prUrl && { prUrl: fact.prUrl }),
    };

    if (developed.get(node.id)) {
      return {
        ...base,
        state: 'done',
        reason: run ? 'Issue closed and PR merged' : 'Issue closed outside emdash',
      };
    }

    if (run) {
      const taskExists = fact?.taskExists ?? true;
      if (!taskExists) {
        return {
          ...base,
          state: 'failed',
          reason: run.error ?? 'The task for this issue was deleted',
        };
      }
      const waiting = [
        ...(prMerged ? [] : ['PR merge']),
        ...(issueClosed ? [] : ['issue close']),
      ].join(' and ');
      // Setup steps (e.g. a prepare script timing out) can fail while the task and its
      // agent keep working, so an error on an existing task is a warning, not a failure.
      return {
        ...base,
        state: 'running',
        reason: `Task running — waiting for ${waiting}`,
        ...(run.error && { warning: run.error }),
      };
    }

    const pending = dependenciesOf(edges, node.id).filter((id) => !developed.get(id));
    if (pending.length > 0) {
      const names = pending
        .map((id) => nodes.find((candidate) => candidate.id === id))
        .filter((candidate): candidate is TaskGraphNode => candidate !== undefined)
        .map((candidate) => candidate.issue.displayIdentifier ?? candidate.issue.identifier);
      return {
        ...base,
        state: 'blocked',
        reason: `Waiting on ${names.length > 0 ? names.join(', ') : 'dependencies'}`,
      };
    }

    if (!base.issueStatusKnown) {
      return {
        ...base,
        state: 'ready',
        reason: 'Dependencies done — waiting for a fresh issue status before starting',
      };
    }
    return { ...base, state: 'ready', reason: 'Ready to be picked up' };
  });
}

function resolveIssueClosed(node: TaskGraphNode, fact: TaskGraphNodeFacts | undefined): boolean {
  if (fact?.issueStatusKnown && fact.issueClosed !== undefined) return fact.issueClosed;
  if (fact?.issueStatus !== undefined) return isClosedIssueStatus(fact.issueStatus);
  return node.issue.closed ?? isClosedIssueStatus(node.issue.status);
}

/**
 * Which ready nodes the scheduler should start now, in layer order, without
 * exceeding `maxConcurrent` tasks in flight.
 */
export function selectNodesToStart(
  statuses: readonly TaskGraphNodeStatus[],
  layers: ReadonlyMap<string, number>,
  maxConcurrent: number
): string[] {
  const running = statuses.filter((status) => status.state === 'running').length;
  const capacity = Math.max(0, maxConcurrent - running);
  return (
    statuses
      // Never start from a stale snapshot: the issue may have been closed meanwhile.
      .filter((status) => status.state === 'ready' && status.issueStatusKnown)
      .sort((a, b) => (layers.get(a.nodeId) ?? 0) - (layers.get(b.nodeId) ?? 0))
      .slice(0, capacity)
      .map((status) => status.nodeId)
  );
}
