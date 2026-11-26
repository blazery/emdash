import { defineVersionedSchema } from '@emdash/core/primitives/versioned-schema/api';
import { z } from 'zod';
import { linkedIssueSchema } from '@core/primitives/linked-issues/api';

// ---------------------------------------------------------------------------
// Graph definition — authored in the Graph view, stored in `task_graphs.definition`
// ---------------------------------------------------------------------------

const positionSchema = z.object({ x: z.number(), y: z.number() });

export const taskGraphNodeSchema = z.object({
  id: z.string().min(1),
  /** Issue snapshot captured when the issue was dropped onto the canvas. */
  issue: linkedIssueSchema,
  position: positionSchema,
});

/**
 * A directed dependency: `from` must be developed (issue closed and PR merged)
 * before `to` becomes ready for execution.
 */
export const taskGraphEdgeSchema = z.object({
  id: z.string().min(1),
  from: z.string().min(1),
  to: z.string().min(1),
});

const remoteSchema = z.object({ name: z.string(), url: z.string() });

const branchRefSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('local'), branch: z.string(), remote: remoteSchema.optional() }),
  z.object({ type: z.literal('remote'), branch: z.string(), remote: remoteSchema }),
]);

/** How the auto scheduler launches tasks for ready nodes. */
export const taskGraphSettingsSchema = z.object({
  /** Branch new task worktrees are created from. Null until the user picks one. */
  fromBranch: branchRefSchema.nullable(),
  pushBranch: z.boolean(),
  /** Agent provider started in each created task. Null creates tasks without an agent. */
  agentProvider: z.string().nullable(),
  agentTransport: z.enum(['pty', 'acp']),
  autoApprove: z.boolean(),
  /** Extra instructions appended after the issue context in the agent prompt. */
  extraPrompt: z.string(),
  /** Upper bound on tasks the scheduler keeps in flight for this graph. */
  maxConcurrent: z.number().int().min(1).max(20),
});

const definitionV1Schema = z.object({
  version: z.literal('1'),
  nodes: z.array(taskGraphNodeSchema),
  edges: z.array(taskGraphEdgeSchema),
  settings: taskGraphSettingsSchema,
});

export const taskGraphDefinition = defineVersionedSchema().initial('1', definitionV1Schema).build();

export type TaskGraphNode = z.infer<typeof taskGraphNodeSchema>;
export type TaskGraphEdge = z.infer<typeof taskGraphEdgeSchema>;
export type TaskGraphSettings = z.infer<typeof taskGraphSettingsSchema>;
export type TaskGraphDefinition = typeof taskGraphDefinition.Type;

export const DEFAULT_TASK_GRAPH_SETTINGS: TaskGraphSettings = {
  fromBranch: null,
  pushBranch: true,
  agentProvider: null,
  agentTransport: 'pty',
  autoApprove: false,
  extraPrompt: '',
  maxConcurrent: 3,
};

// ---------------------------------------------------------------------------
// Run state — written only by the scheduler, stored in `task_graphs.run_state`
// so editor saves never clobber what the scheduler recorded.
// ---------------------------------------------------------------------------

export const taskGraphNodeRunSchema = z.object({
  taskId: z.string(),
  branchName: z.string(),
  startedAt: z.number(),
  /** Set when creating or provisioning the task failed. Provisioning errors on a task that
   *  still exists are surfaced as warnings, since the agent often keeps working. */
  error: z.string().optional(),
});

const runStateV1Schema = z.object({
  version: z.literal('1'),
  nodes: z.record(z.string(), taskGraphNodeRunSchema),
  lastEvaluatedAt: z.number().nullable(),
  lastError: z.string().nullable(),
});

export const taskGraphRunState = defineVersionedSchema().initial('1', runStateV1Schema).build();

export type TaskGraphNodeRun = z.infer<typeof taskGraphNodeRunSchema>;
export type TaskGraphRunState = typeof taskGraphRunState.Type;

export const EMPTY_TASK_GRAPH_RUN_STATE: TaskGraphRunState = {
  version: '1',
  nodes: {},
  lastEvaluatedAt: null,
  lastError: null,
};

// ---------------------------------------------------------------------------
// Wire DTOs
// ---------------------------------------------------------------------------

export type TaskGraph = {
  id: string;
  projectId: string;
  name: string;
  nodes: TaskGraphNode[];
  edges: TaskGraphEdge[];
  settings: TaskGraphSettings;
  schedulerEnabled: boolean;
  runState: TaskGraphRunState;
  createdAt: number;
  updatedAt: number;
};

export type TaskGraphSummary = Pick<
  TaskGraph,
  'id' | 'projectId' | 'name' | 'schedulerEnabled' | 'updatedAt'
> & { nodeCount: number };

/**
 * Derived execution state of a node.
 * - `blocked`: at least one dependency is not developed yet.
 * - `ready`: all dependencies are developed; the scheduler will create a task.
 * - `running`: an emdash task exists and the node is not developed yet.
 * - `done`: the issue is closed and (when emdash ran it) its PR is merged.
 * - `failed`: the scheduler could not create or provision the task.
 */
export type TaskGraphNodeState = 'blocked' | 'ready' | 'running' | 'done' | 'failed';

export type TaskGraphNodeStatus = {
  nodeId: string;
  state: TaskGraphNodeState;
  /** Human-readable explanation shown on the node card. */
  reason: string;
  issueStatus?: string;
  issueClosed: boolean;
  /** Whether `issueStatus` was freshly read from the provider in this evaluation. */
  issueStatusKnown: boolean;
  prMerged: boolean;
  /** A non-fatal problem on a running task, e.g. a setup step that timed out. */
  warning?: string;
  taskId?: string;
  prUrl?: string;
};

export type TaskGraphStatus = {
  graphId: string;
  evaluatedAt: number;
  nodes: TaskGraphNodeStatus[];
};
