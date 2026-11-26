import { defineContract, procedure } from '@emdash/wire/rpc';
import { z } from 'zod';
import {
  taskGraphEdgeSchema,
  taskGraphNodeSchema,
  taskGraphSettingsSchema,
  type TaskGraph,
  type TaskGraphStatus,
  type TaskGraphSummary,
} from '@core/primitives/task-graphs/api/task-graph';

export const taskGraphsDomain = 'taskGraphs' as const;

const graphIdInput = z.object({ graphId: z.string().min(1) });

export const taskGraphsContract = defineContract({
  listGraphs: procedure({
    input: z.object({ projectId: z.string().min(1) }),
    output: z.custom<TaskGraphSummary[]>(),
  }),
  getGraph: procedure({
    input: graphIdInput,
    output: z.custom<TaskGraph | null>(),
  }),
  createGraph: procedure({
    input: z.object({
      projectId: z.string().min(1),
      name: z.string().trim().min(1).max(200),
      settings: taskGraphSettingsSchema.optional(),
    }),
    output: z.custom<TaskGraph>(),
  }),
  /** Replaces the authored definition (name, nodes, edges, settings). Never touches run state. */
  saveGraph: procedure({
    input: z.object({
      graphId: z.string().min(1),
      name: z.string().trim().min(1).max(200),
      nodes: z.array(taskGraphNodeSchema),
      edges: z.array(taskGraphEdgeSchema),
      settings: taskGraphSettingsSchema,
    }),
    output: z.custom<TaskGraph>(),
  }),
  deleteGraph: procedure({
    input: graphIdInput,
    output: z.void(),
  }),
  setSchedulerEnabled: procedure({
    input: z.object({ graphId: z.string().min(1), enabled: z.boolean() }),
    output: z.custom<TaskGraph>(),
  }),
  /** Clears a node's run record (e.g. after a failure) so the scheduler can retry it. */
  resetNodeRun: procedure({
    input: z.object({ graphId: z.string().min(1), nodeId: z.string().min(1) }),
    output: z.custom<TaskGraph>(),
  }),
  /**
   * Evaluates readiness without starting any tasks. Issue snapshots are reused for a short
   * window; `refresh` bypasses that and forces a PR sync.
   */
  getGraphStatus: procedure({
    input: z.object({ graphId: z.string().min(1), refresh: z.boolean().optional() }),
    output: z.custom<TaskGraphStatus>(),
  }),
  /** Evaluates the graph and starts tasks for ready nodes immediately. */
  runSchedulerNow: procedure({
    input: graphIdInput,
    output: z.custom<TaskGraphStatus>(),
  }),
});
