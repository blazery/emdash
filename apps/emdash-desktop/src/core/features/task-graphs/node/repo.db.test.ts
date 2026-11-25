import { openFixture } from '@tooling/utils/db';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_TASK_GRAPH_SETTINGS } from '@core/primitives/task-graphs/api/task-graph';
import { TaskGraphRepository } from './repo';

const issue = {
  provider: 'jira' as const,
  identifier: 'PROJ-1',
  url: 'https://example.atlassian.net/browse/PROJ-1',
  title: 'First issue',
};

describe('TaskGraphRepository', () => {
  let fixture: Awaited<ReturnType<typeof openFixture>>;
  let repo: TaskGraphRepository;

  beforeEach(async () => {
    fixture = await openFixture('empty');
    fixture.sqlite
      .prepare(
        `INSERT INTO projects (id, name, created_at, updated_at)
         VALUES ('project-1', 'Project', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
      )
      .run();
    repo = new TaskGraphRepository(fixture.db);
  });

  afterEach(() => {
    fixture.close();
  });

  it('creates, lists, and saves graph definitions', () => {
    const created = repo.create({ projectId: 'project-1', name: 'Release plan' });
    expect(created.nodes).toEqual([]);
    expect(created.settings).toEqual(DEFAULT_TASK_GRAPH_SETTINGS);
    expect(created.schedulerEnabled).toBe(false);

    const saved = repo.saveDefinition({
      graphId: created.id,
      name: 'Renamed',
      nodes: [
        { id: 'a', issue, position: { x: 1, y: 2 } },
        { id: 'b', issue: { ...issue, identifier: 'PROJ-2' }, position: { x: 3, y: 4 } },
      ],
      edges: [
        { id: 'e1', from: 'a', to: 'b' },
        // Dropped: duplicate, dangling, and self-loop edges.
        { id: 'e2', from: 'a', to: 'b' },
        { id: 'e3', from: 'a', to: 'missing' },
        { id: 'e4', from: 'b', to: 'b' },
      ],
      settings: { ...DEFAULT_TASK_GRAPH_SETTINGS, maxConcurrent: 5 },
    });
    expect(saved.name).toBe('Renamed');
    expect(saved.edges.map((edge) => edge.id)).toEqual(['e1']);

    expect(repo.list('project-1')).toEqual([
      expect.objectContaining({ id: created.id, name: 'Renamed', nodeCount: 2 }),
    ]);
    expect(repo.get(created.id)?.settings.maxConcurrent).toBe(5);
  });

  it('keeps run state independent from definition saves', () => {
    const graph = repo.create({ projectId: 'project-1', name: 'Graph' });
    repo.updateRunState(graph.id, (state) => ({
      ...state,
      nodes: { a: { taskId: 'task-1', branchName: 'branch-a', startedAt: 1 } },
    }));
    repo.saveDefinition({
      graphId: graph.id,
      name: 'Graph',
      nodes: [{ id: 'a', issue, position: { x: 0, y: 0 } }],
      edges: [],
      settings: DEFAULT_TASK_GRAPH_SETTINGS,
    });
    expect(repo.require(graph.id).runState.nodes.a?.taskId).toBe('task-1');
  });

  it('toggles the scheduler and lists enabled graphs', () => {
    const graph = repo.create({ projectId: 'project-1', name: 'Graph' });
    expect(repo.listSchedulerEnabled()).toEqual([]);
    repo.setSchedulerEnabled(graph.id, true);
    expect(repo.listSchedulerEnabled().map((g) => g.id)).toEqual([graph.id]);
  });

  it('deletes graphs', () => {
    const graph = repo.create({ projectId: 'project-1', name: 'Graph' });
    repo.delete(graph.id);
    expect(repo.get(graph.id)).toBeNull();
    expect(() => repo.require(graph.id)).toThrow();
  });
});
