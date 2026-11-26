import type { Scope } from '@emdash/shared/concurrency';
import { createController, type Controller } from '@emdash/wire/rpc';
import { and, inArray, isNull } from 'drizzle-orm';
import { startPeriodicSweep } from '@core/primitives/periodic-sweep/node/periodic-sweep';
import type { AppDb } from '@core/services/app-db/node/db';
import { tasks } from '@core/services/app-db/node/schema';
import { taskGraphsContract } from '../api/contract';
import { TaskGraphRepository } from './repo';
import { TaskGraphScheduler, type TaskGraphSchedulerDependencies } from './scheduler';

/**
 * How often enabled graphs are re-evaluated. Each sweep re-reads the status of
 * dependency and in-flight issues from their providers, so keep this modest to
 * stay well clear of Jira/GitHub rate limits.
 */
export const TASK_GRAPH_SWEEP_INTERVAL_MS = 2 * 60 * 1000;

export type CreateTaskGraphsWireControllerOptions = Omit<
  TaskGraphSchedulerDependencies,
  'repo' | 'existingTaskIds'
> & {
  db: AppDb;
  scope: Scope;
  sweepIntervalMs?: number;
};

export function createTaskGraphsWireController(
  options: CreateTaskGraphsWireControllerOptions
): Controller {
  const { db, scope, sweepIntervalMs = TASK_GRAPH_SWEEP_INTERVAL_MS, ...dependencies } = options;
  const repo = new TaskGraphRepository(db);
  const scheduler = new TaskGraphScheduler({
    ...dependencies,
    repo,
    existingTaskIds: (taskIds) =>
      new Set(
        db
          .select({ id: tasks.id })
          .from(tasks)
          .where(and(inArray(tasks.id, taskIds), isNull(tasks.deletedAt)))
          .all()
          .map((row) => row.id)
      ),
  });

  const sweep = startPeriodicSweep({
    scope,
    intervalMs: sweepIntervalMs,
    run: () => scheduler.sweep(),
    onError: (error) => dependencies.logger.warn('Task graph scheduler sweep failed', { error }),
  });

  return createController(taskGraphsContract, {
    listGraphs: ({ projectId }) => repo.list(projectId),
    getGraph: ({ graphId }) => repo.get(graphId),
    createGraph: (input) => repo.create(input),
    saveGraph: (input) => repo.saveDefinition(input),
    deleteGraph: ({ graphId }) => repo.delete(graphId),
    setSchedulerEnabled: ({ graphId, enabled }) => {
      const graph = repo.setSchedulerEnabled(graphId, enabled);
      // Enabling should act promptly rather than waiting for the next interval.
      if (enabled) void sweep.runNow().catch(() => undefined);
      return graph;
    },
    resetNodeRun: ({ graphId, nodeId }) =>
      repo.updateRunState(graphId, (current) => {
        const { [nodeId]: _removed, ...nodes } = current.nodes;
        return { ...current, nodes };
      }),
    getGraphStatus: ({ graphId, refresh }) =>
      scheduler.run(graphId, { startTasks: false, refresh: refresh ?? false }),
    runSchedulerNow: ({ graphId }) => scheduler.run(graphId, { startTasks: true }),
  });
}
