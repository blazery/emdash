import { describe, expect, it } from 'vitest';
import {
  EMPTY_TASK_GRAPH_RUN_STATE,
  type TaskGraphEdge,
  type TaskGraphNode,
  type TaskGraphRunState,
} from '@core/primitives/task-graphs/api/task-graph';
import {
  autoLayout,
  computeLayers,
  deriveNodeStatuses,
  isClosedIssueStatus,
  selectNodesToStart,
  wouldCreateCycle,
  type TaskGraphNodeFacts,
} from './graph-logic';

function node(id: string, status = 'To Do'): TaskGraphNode {
  return {
    id,
    position: { x: 0, y: 0 },
    issue: {
      provider: 'jira',
      identifier: id.toUpperCase(),
      url: `https://example.atlassian.net/browse/${id.toUpperCase()}`,
      title: `Issue ${id}`,
      status,
    },
  };
}

function edge(from: string, to: string): TaskGraphEdge {
  return { id: `${from}-${to}`, from, to };
}

function facts(entries: Record<string, Partial<TaskGraphNodeFacts>>) {
  return new Map(
    Object.entries(entries).map(([id, fact]) => [
      id,
      { issueStatusKnown: true, prMerged: false, taskExists: true, ...fact },
    ])
  );
}

function withRuns(runs: Record<string, Partial<TaskGraphRunState['nodes'][string]>>) {
  return {
    ...EMPTY_TASK_GRAPH_RUN_STATE,
    nodes: Object.fromEntries(
      Object.entries(runs).map(([id, run]) => [
        id,
        { taskId: `task-${id}`, branchName: `branch-${id}`, startedAt: 1, ...run },
      ])
    ),
  };
}

describe('isClosedIssueStatus', () => {
  it('recognizes terminal statuses across providers', () => {
    expect(isClosedIssueStatus('closed')).toBe(true);
    expect(isClosedIssueStatus('Done')).toBe(true);
    expect(isClosedIssueStatus(' Resolved ')).toBe(true);
    expect(isClosedIssueStatus('In Progress')).toBe(false);
    expect(isClosedIssueStatus('Cancelled')).toBe(false);
    expect(isClosedIssueStatus(undefined)).toBe(false);
  });
});

describe('wouldCreateCycle', () => {
  const edges = [edge('a', 'b'), edge('b', 'c')];

  it('rejects self loops and back edges', () => {
    expect(wouldCreateCycle(edges, 'a', 'a')).toBe(true);
    expect(wouldCreateCycle(edges, 'c', 'a')).toBe(true);
    expect(wouldCreateCycle(edges, 'b', 'a')).toBe(true);
  });

  it('allows forward and unrelated edges', () => {
    expect(wouldCreateCycle(edges, 'a', 'c')).toBe(false);
    expect(wouldCreateCycle(edges, 'd', 'a')).toBe(false);
  });
});

describe('computeLayers and autoLayout', () => {
  it('places each node one layer after its deepest dependency', () => {
    const nodes = [node('a'), node('b'), node('c'), node('d')];
    const edges = [edge('a', 'b'), edge('b', 'c'), edge('a', 'c')];
    const layers = computeLayers(nodes, edges);
    expect(Object.fromEntries(layers)).toEqual({ a: 0, b: 1, c: 2, d: 0 });

    const laidOut = autoLayout(nodes, edges);
    const a = laidOut.find((n) => n.id === 'a');
    const c = laidOut.find((n) => n.id === 'c');
    const d = laidOut.find((n) => n.id === 'd');
    expect(c?.position.x).toBeGreaterThan(a?.position.x ?? 0);
    expect(d?.position.x).toBe(a?.position.x);
    expect(d?.position.y).not.toBe(a?.position.y);
  });
});

describe('deriveNodeStatuses', () => {
  it('marks roots ready and dependents blocked', () => {
    const statuses = deriveNodeStatuses({
      nodes: [node('a'), node('b')],
      edges: [edge('a', 'b')],
      runState: EMPTY_TASK_GRAPH_RUN_STATE,
      facts: facts({ a: { issueStatus: 'To Do' } }),
    });
    expect(statuses.map((s) => [s.nodeId, s.state])).toEqual([
      ['a', 'ready'],
      ['b', 'blocked'],
    ]);
    expect(statuses[1].reason).toContain('A');
  });

  it('requires both a closed issue and a merged PR for nodes emdash ran', () => {
    const graph = { nodes: [node('a'), node('b')], edges: [edge('a', 'b')] };

    const closedOnly = deriveNodeStatuses({
      ...graph,
      runState: withRuns({ a: {} }),
      facts: facts({ a: { issueStatus: 'Done', prMerged: false } }),
    });
    expect(closedOnly.map((s) => s.state)).toEqual(['running', 'blocked']);

    const mergedOnly = deriveNodeStatuses({
      ...graph,
      runState: withRuns({ a: {} }),
      facts: facts({ a: { issueStatus: 'In Review', prMerged: true } }),
    });
    expect(mergedOnly.map((s) => s.state)).toEqual(['running', 'blocked']);

    const developed = deriveNodeStatuses({
      ...graph,
      runState: withRuns({ a: {} }),
      facts: facts({ a: { issueStatus: 'Done', prMerged: true } }),
    });
    expect(developed.map((s) => s.state)).toEqual(['done', 'ready']);
  });

  it('treats issues closed outside emdash as developed', () => {
    const statuses = deriveNodeStatuses({
      nodes: [node('a'), node('b')],
      edges: [edge('a', 'b')],
      runState: EMPTY_TASK_GRAPH_RUN_STATE,
      facts: facts({ a: { issueStatus: 'closed' } }),
    });
    expect(statuses.map((s) => s.state)).toEqual(['done', 'ready']);
  });

  it('only unblocks a node once every dependency is developed', () => {
    const statuses = deriveNodeStatuses({
      nodes: [node('a'), node('b'), node('c')],
      edges: [edge('a', 'c'), edge('b', 'c')],
      runState: EMPTY_TASK_GRAPH_RUN_STATE,
      facts: facts({ a: { issueStatus: 'Done' }, b: { issueStatus: 'To Do' } }),
    });
    expect(statuses.find((s) => s.nodeId === 'c')?.state).toBe('blocked');
  });

  it('fails nodes whose task never got created or was deleted', () => {
    const statuses = deriveNodeStatuses({
      nodes: [node('a'), node('b')],
      edges: [],
      runState: withRuns({ a: { error: 'branch exists' }, b: {} }),
      facts: facts({ a: { taskExists: false }, b: { taskExists: false } }),
    });
    expect(statuses.map((s) => [s.state, s.reason])).toEqual([
      ['failed', 'branch exists'],
      ['failed', 'The task for this issue was deleted'],
    ]);
  });

  it('keeps a task running with a warning when only setup failed', () => {
    const [status] = deriveNodeStatuses({
      nodes: [node('a')],
      edges: [],
      runState: withRuns({ a: { error: 'Prepare script timed out' } }),
      facts: facts({ a: { taskExists: true } }),
    });
    expect(status).toMatchObject({ state: 'running', warning: 'Prepare script timed out' });
  });

  it('still reports done when setup failed but the work landed', () => {
    const [status] = deriveNodeStatuses({
      nodes: [node('a')],
      edges: [],
      runState: withRuns({ a: { error: 'Prepare script timed out' } }),
      facts: facts({ a: { issueStatus: 'closed', prMerged: true } }),
    });
    expect(status.state).toBe('done');
  });

  it('prefers the provider closed flag over the status name', () => {
    const statuses = deriveNodeStatuses({
      nodes: [node('a'), node('b')],
      edges: [],
      runState: EMPTY_TASK_GRAPH_RUN_STATE,
      facts: facts({
        a: { issueStatus: 'Released to prod', issueClosed: true },
        b: { issueStatus: 'Done', issueClosed: false },
      }),
    });
    expect(statuses.map((s) => s.state)).toEqual(['done', 'ready']);
  });

  it('marks a standalone issue closed outside emdash as done', () => {
    const [status] = deriveNodeStatuses({
      nodes: [node('a', 'open')],
      edges: [],
      runState: EMPTY_TASK_GRAPH_RUN_STATE,
      facts: facts({ a: { issueStatus: 'closed', issueClosed: true } }),
    });
    expect(status.state).toBe('done');
  });
});

describe('selectNodesToStart', () => {
  it('respects concurrency and prefers shallower layers', () => {
    const nodes = [node('a'), node('b'), node('c'), node('d')];
    const edges = [edge('a', 'd')];
    const statuses = deriveNodeStatuses({
      nodes,
      edges,
      runState: withRuns({ a: {} }),
      facts: facts({ a: { issueStatus: 'Done', prMerged: true }, b: {}, c: {}, d: {} }),
    });
    const layers = computeLayers(nodes, edges);
    // a is done; b, c (layer 0) and d (layer 1) are ready.
    expect(selectNodesToStart(statuses, layers, 2)).toEqual(['b', 'c']);
  });

  it('counts running tasks against the limit', () => {
    const nodes = [node('a'), node('b')];
    const statuses = deriveNodeStatuses({
      nodes,
      edges: [],
      runState: withRuns({ a: {} }),
      facts: facts({ a: { issueStatus: 'To Do' } }),
    });
    expect(selectNodesToStart(statuses, computeLayers(nodes, []), 1)).toEqual([]);
  });

  it('never starts a node whose issue status could not be refreshed', () => {
    const nodes = [node('a'), node('b')];
    const statuses = deriveNodeStatuses({
      nodes,
      edges: [],
      runState: EMPTY_TASK_GRAPH_RUN_STATE,
      facts: facts({ a: { issueStatusKnown: false }, b: {} }),
    });
    expect(statuses[0].state).toBe('ready');
    expect(selectNodesToStart(statuses, computeLayers(nodes, []), 5)).toEqual(['b']);
  });
});
