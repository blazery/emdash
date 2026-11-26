import { describe, expect, it, vi } from 'vitest';
import type { LinkedIssue } from '@core/primitives/linked-issues/api';
import {
  DEFAULT_TASK_GRAPH_SETTINGS,
  EMPTY_TASK_GRAPH_RUN_STATE,
  type TaskGraph,
  type TaskGraphRunState,
} from '@core/primitives/task-graphs/api/task-graph';
import type { CreateTaskParams } from '@core/primitives/tasks/api';
import {
  branchSlugForIssue,
  ISSUE_CACHE_TTL_MS,
  TaskGraphScheduler,
  taskNameForIssue,
  type TaskGraphSchedulerDependencies,
} from './scheduler';

function issue(identifier: string, status: string): LinkedIssue {
  return {
    provider: 'jira',
    identifier,
    url: `https://example.atlassian.net/browse/${identifier}`,
    title: `Build the ${identifier} feature`,
    status,
  };
}

function makeGraph(overrides: Partial<TaskGraph> = {}): TaskGraph {
  return {
    id: 'graph-1',
    projectId: 'project-1',
    name: 'Graph',
    nodes: [
      { id: 'a', issue: issue('PROJ-1', 'Done'), position: { x: 0, y: 0 } },
      { id: 'b', issue: issue('PROJ-2', 'To Do'), position: { x: 0, y: 0 } },
      { id: 'c', issue: issue('PROJ-3', 'To Do'), position: { x: 0, y: 0 } },
    ],
    edges: [
      { id: 'e1', from: 'a', to: 'b' },
      { id: 'e2', from: 'b', to: 'c' },
    ],
    settings: {
      ...DEFAULT_TASK_GRAPH_SETTINGS,
      fromBranch: { type: 'local', branch: 'main' },
      agentProvider: 'claude',
    },
    schedulerEnabled: true,
    runState: EMPTY_TASK_GRAPH_RUN_STATE,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

function setup(graph: TaskGraph, overrides: Partial<TaskGraphSchedulerDependencies> = {}) {
  let current = graph;
  let clock = 1_000_000;
  const created: CreateTaskParams[] = [];
  const deps: TaskGraphSchedulerDependencies = {
    repo: {
      listSchedulerEnabled: () => (current.schedulerEnabled ? [current] : []),
      require: () => current,
      updateRunState: (_id: string, update: (state: TaskGraphRunState) => TaskGraphRunState) => {
        current = { ...current, runState: update(current.runState) };
        return current;
      },
    },
    existingTaskIds: (ids) => new Set(ids.filter((id) => created.some((p) => p.id === id))),
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never,
    createTask: vi.fn(async (params: CreateTaskParams) => {
      created.push(params);
      return { success: true as const };
    }),
    provisionTask: vi.fn(async () => ({ success: true })),
    fetchIssue: vi.fn(async (_projectId: string, value: LinkedIssue) => value),
    resolveRepositoryUrl: vi.fn(async () => 'https://github.com/acme/app'),
    getPullRequestsForBranch: vi.fn(async () => []),
    getBranchPrefix: vi.fn(async () => ({ branchPrefix: 'emdash', appendRandomSuffix: false })),
    now: () => clock,
    ...overrides,
  };
  return {
    scheduler: new TaskGraphScheduler(deps),
    deps,
    created,
    graph: () => current,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe('TaskGraphScheduler', () => {
  it('creates a task only for nodes whose dependencies are developed', async () => {
    const { scheduler, created, graph } = setup(makeGraph());

    const status = await scheduler.run('graph-1', { startTasks: true });

    // a was closed outside emdash, so b is the only ready node; c stays blocked on b.
    expect(created).toHaveLength(1);
    const params = created[0];
    expect(params.taskConfig.linkedIssue?.identifier).toBe('PROJ-2');
    expect(params.taskConfig.initialConversation).toMatchObject({
      provider: 'claude',
      type: 'pty',
    });
    expect(params.taskConfig.initialConversation?.initialPrompt).toContain('PROJ-2');
    expect(params.workspaceConfig).toMatchObject({
      version: '2',
      git: {
        kind: 'create-branch',
        branchName: 'emdash/proj-2-build-the-proj-2-feature',
        fromBranch: { type: 'local', branch: 'main' },
      },
      workspace: { kind: 'new-worktree' },
    });
    expect(graph().runState.nodes.b?.taskId).toBe(params.id);
    expect(status.nodes.map((node) => [node.nodeId, node.state])).toEqual([
      ['a', 'done'],
      ['b', 'running'],
      ['c', 'blocked'],
    ]);
  });

  it('does not start a node twice across sweeps', async () => {
    const { scheduler, created } = setup(makeGraph());
    await scheduler.sweep();
    await scheduler.sweep();
    expect(created).toHaveLength(1);
  });

  it('starts dependents once the PR is merged and the issue closed', async () => {
    const statuses: Record<string, string> = { 'PROJ-2': 'To Do' };
    const { scheduler, created, advance } = setup(makeGraph(), {
      fetchIssue: vi.fn(async (_projectId: string, value: LinkedIssue) => ({
        ...value,
        status: statuses[value.identifier] ?? value.status,
      })),
      getPullRequestsForBranch: vi.fn(async () =>
        statuses['PROJ-2'] === 'Done'
          ? [{ url: 'https://github.com/acme/app/pull/7', status: 'merged' }]
          : []
      ),
    });

    await scheduler.run('graph-1', { startTasks: true });
    expect(created.map((p) => p.taskConfig.linkedIssue?.identifier)).toEqual(['PROJ-2']);

    statuses['PROJ-2'] = 'Done';
    advance(ISSUE_CACHE_TTL_MS);
    const status = await scheduler.run('graph-1', { startTasks: true });
    expect(created.map((p) => p.taskConfig.linkedIssue?.identifier)).toEqual(['PROJ-2', 'PROJ-3']);
    expect(status.nodes.find((node) => node.nodeId === 'b')).toMatchObject({
      state: 'done',
      prUrl: 'https://github.com/acme/app/pull/7',
    });
  });

  it('does not start an issue closed outside emdash, even without dependents', async () => {
    const { scheduler, created } = setup(makeGraph({ edges: [] }), {
      fetchIssue: vi.fn(async (_projectId: string, value: LinkedIssue) =>
        value.identifier === 'PROJ-3' ? { ...value, status: 'closed', closed: true } : value
      ),
    });
    const status = await scheduler.run('graph-1', { startTasks: true });
    expect(created.map((p) => p.taskConfig.linkedIssue?.identifier)).toEqual(['PROJ-2']);
    expect(status.nodes.find((node) => node.nodeId === 'c')?.state).toBe('done');
  });

  it('does not start nodes whose issue lookup fails', async () => {
    const { scheduler, created } = setup(makeGraph(), {
      fetchIssue: vi.fn(async () => null),
    });
    await scheduler.run('graph-1', { startTasks: true });
    expect(created).toHaveLength(0);
  });

  it('reuses recent issue snapshots and bypasses them on refresh', async () => {
    const fetchIssue = vi.fn(async (_projectId: string, value: LinkedIssue) => value);
    const { scheduler, advance } = setup(makeGraph(), { fetchIssue });

    await scheduler.run('graph-1', { startTasks: false });
    await scheduler.run('graph-1', { startTasks: false });
    expect(fetchIssue).toHaveBeenCalledTimes(3);

    await scheduler.run('graph-1', { startTasks: false, refresh: true });
    expect(fetchIssue).toHaveBeenCalledTimes(6);

    advance(ISSUE_CACHE_TTL_MS);
    await scheduler.run('graph-1', { startTasks: false });
    expect(fetchIssue).toHaveBeenCalledTimes(9);
  });

  it('forces a PR sync on refresh when tasks are running', async () => {
    const refreshPullRequests = vi.fn(async () => undefined);
    const { scheduler } = setup(makeGraph(), { refreshPullRequests });
    await scheduler.run('graph-1', { startTasks: true });
    await scheduler.run('graph-1', { startTasks: false, refresh: true });
    expect(refreshPullRequests).toHaveBeenCalledWith('https://github.com/acme/app', true);
  });

  it('keeps a node running when only provisioning failed', async () => {
    const { scheduler, graph } = setup(makeGraph(), {
      provisionTask: vi.fn(async () => ({ success: false, message: 'Prepare timed out' })),
    });
    await scheduler.run('graph-1', { startTasks: true });
    await vi.waitFor(() => expect(graph().runState.nodes.b?.error).toBe('Prepare timed out'));
    const status = await scheduler.run('graph-1', { startTasks: false });
    expect(status.nodes.find((node) => node.nodeId === 'b')).toMatchObject({
      state: 'running',
      warning: 'Prepare timed out',
    });
  });

  it('never starts tasks for status-only evaluation', async () => {
    const { scheduler, created } = setup(makeGraph());
    const status = await scheduler.run('graph-1', { startTasks: false });
    expect(created).toHaveLength(0);
    expect(status.nodes.find((node) => node.nodeId === 'b')?.state).toBe('ready');
  });

  it('records a failure when task creation fails', async () => {
    const { scheduler, graph } = setup(makeGraph(), {
      createTask: vi.fn(async () => ({
        success: false as const,
        error: { type: 'branch-not-found' as const, branch: 'main' },
      })),
    });
    const status = await scheduler.run('graph-1', { startTasks: true });
    expect(graph().runState.nodes.b?.error).toContain('branch-not-found');
    expect(status.nodes.find((node) => node.nodeId === 'b')?.state).toBe('failed');
    expect(graph().runState.lastError).toContain('branch-not-found');
  });

  it('refuses to start tasks without a base branch', async () => {
    const graph = makeGraph();
    const {
      scheduler,
      created,
      graph: current,
    } = setup({
      ...graph,
      settings: { ...graph.settings, fromBranch: null },
    });
    await scheduler.run('graph-1', { startTasks: true });
    expect(created).toHaveLength(0);
    expect(current().runState.lastError).toContain('base branch');
  });

  it('respects the concurrency limit', async () => {
    const graph = makeGraph({ edges: [] });
    const { scheduler, created } = setup({
      ...graph,
      settings: { ...graph.settings, maxConcurrent: 1 },
    });
    await scheduler.run('graph-1', { startTasks: true });
    expect(created).toHaveLength(1);
  });
});

describe('naming helpers', () => {
  it('builds readable task and branch names', () => {
    const value = issue('PROJ-12', 'To Do');
    expect(taskNameForIssue(value)).toBe('PROJ-12 Build the PROJ-12 feature');
    expect(branchSlugForIssue({ ...value, title: 'Fix: the *weird* bug!!' })).toBe(
      'proj-12-fix-the-weird-bug'
    );
  });
});
