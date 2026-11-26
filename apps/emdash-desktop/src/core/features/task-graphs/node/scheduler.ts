import type { Logger } from '@emdash/shared/logger';
import { buildIssueContextText } from '@core/primitives/issues/api';
import { linkedIssueDisplayIdentifier, type LinkedIssue } from '@core/primitives/linked-issues/api';
import type {
  TaskGraph,
  TaskGraphNode,
  TaskGraphNodeRun,
  TaskGraphStatus,
} from '@core/primitives/task-graphs/api/task-graph';
import type { CreateTaskError, CreateTaskParams } from '@core/primitives/tasks/api';
import { resolveTaskBranchName } from '@core/primitives/tasks/api';
import {
  computeLayers,
  deriveNodeStatuses,
  selectNodesToStart,
  type TaskGraphNodeFacts,
} from '../api/graph-logic';
import type { TaskGraphRepository } from './repo';

/** Minimal pull request facts the scheduler needs. */
export type TaskGraphPullRequest = { url: string; status: string };

export type TaskGraphSchedulerDependencies = {
  repo: Pick<TaskGraphRepository, 'listSchedulerEnabled' | 'require' | 'updateRunState'>;
  /** Which of the given task ids still exist (not deleted). */
  existingTaskIds(taskIds: string[]): Set<string>;
  logger: Logger;
  createTask(
    params: CreateTaskParams
  ): Promise<{ success: true } | { success: false; error: CreateTaskError }>;
  provisionTask(taskId: string): Promise<{ success: boolean; message?: string }>;
  /** Fetches a fresh snapshot of an issue from its provider; null when unavailable. */
  fetchIssue(projectId: string, issue: LinkedIssue): Promise<LinkedIssue | null>;
  /** The project's base remote URL, used to look up PRs by branch. */
  resolveRepositoryUrl(projectId: string): Promise<string | null>;
  getPullRequestsForBranch(repositoryUrl: string, branch: string): Promise<TaskGraphPullRequest[]>;
  /**
   * Asks the PR cache to sync the repository so merges are noticed. `force` bypasses the
   * cache's freshness window. Optional; failures are ignored.
   */
  refreshPullRequests?(repositoryUrl: string, force: boolean): Promise<void>;
  /** Clock override for tests. */
  now?(): number;
  getBranchPrefix(): Promise<{ branchPrefix: string; appendRandomSuffix: boolean }>;
};

/**
 * How long a fetched issue snapshot is reused. Status polls and sweeps both read issues, so
 * this keeps provider traffic to roughly one request per node per window.
 */
export const ISSUE_CACHE_TTL_MS = 45_000;

export type TaskGraphEvaluateOptions = {
  startTasks: boolean;
  /** Bypass cached issue snapshots and force a PR sync (manual refresh). */
  refresh?: boolean;
};

const TASK_NAME_MAX = 80;
const BRANCH_SLUG_MAX = 48;

function issueLabel(issue: LinkedIssue): string {
  return linkedIssueDisplayIdentifier(issue) ?? issue.identifier;
}

export function taskNameForIssue(issue: LinkedIssue): string {
  const name = `${issueLabel(issue)} ${issue.title}`.replace(/\s+/g, ' ').trim();
  return name.length > TASK_NAME_MAX ? name.slice(0, TASK_NAME_MAX).trimEnd() : name;
}

export function branchSlugForIssue(issue: LinkedIssue): string {
  const slug = `${issueLabel(issue)}-${issue.title}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, BRANCH_SLUG_MAX)
    .replace(/-+$/g, '');
  return slug || 'task';
}

export function buildAgentPrompt(issue: LinkedIssue, extraPrompt: string): string {
  const parts = [
    buildIssueContextText(issue),
    'Implement this issue. When the work is complete, commit it on the current branch, ' +
      'push it, and open a pull request that references the issue.',
  ];
  if (extraPrompt.trim()) parts.push(extraPrompt.trim());
  return parts.join('\n\n');
}

export function formatCreateTaskError(error: CreateTaskError): string {
  if ('message' in error && error.message) return error.message;
  if ('branch' in error) return `Task creation failed (${error.type}: ${error.branch})`;
  return `Task creation failed (${error.type})`;
}

/**
 * Evaluates task graphs against live issue and PR state and creates emdash
 * tasks for nodes whose dependencies have been developed.
 */
export class TaskGraphScheduler {
  /** Graphs currently being evaluated; prevents overlapping runs per graph. */
  private readonly inFlight = new Map<string, Promise<TaskGraphStatus>>();
  /** Recent issue snapshots keyed by provider + identifier. */
  private readonly issueCache = new Map<
    string,
    { fetchedAt: number; issue: Promise<LinkedIssue | null> }
  >();

  constructor(private readonly deps: TaskGraphSchedulerDependencies) {}

  /** Evaluates every scheduler-enabled graph and starts ready nodes. */
  async sweep(): Promise<void> {
    for (const graph of this.deps.repo.listSchedulerEnabled()) {
      try {
        await this.run(graph.id, { startTasks: true });
      } catch (error) {
        this.deps.logger.warn('Task graph scheduler sweep failed', { graphId: graph.id, error });
      }
    }
  }

  /**
   * Evaluates a graph. With `startTasks`, also creates tasks for ready nodes.
   * Concurrent calls for the same graph share one evaluation.
   */
  run(graphId: string, options: TaskGraphEvaluateOptions): Promise<TaskGraphStatus> {
    // Status-only reads never write run records, so only starting runs must be
    // serialized against each other. A forced refresh must not piggyback on a cached read.
    const key = `${graphId}:${options.startTasks ? 'start' : options.refresh ? 'refresh' : 'status'}`;
    const existing = this.inFlight.get(key);
    if (existing) return existing;
    const promise = this.evaluate(graphId, options).finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, promise);
    return promise;
  }

  private async evaluate(
    graphId: string,
    options: TaskGraphEvaluateOptions
  ): Promise<TaskGraphStatus> {
    let graph = this.deps.repo.require(graphId);
    const facts = await this.gatherFacts(graph, options.refresh ?? false);
    let statuses = deriveNodeStatuses({ ...graph, facts });

    if (options.startTasks) {
      const layers = computeLayers(graph.nodes, graph.edges);
      const toStart = selectNodesToStart(statuses, layers, graph.settings.maxConcurrent);
      let lastError: string | null = null;
      if (toStart.length > 0 && !graph.settings.fromBranch) {
        lastError = 'Choose a base branch in the graph settings before running the scheduler.';
      } else {
        for (const nodeId of toStart) {
          const node = graph.nodes.find((candidate) => candidate.id === nodeId);
          if (!node) continue;
          const error = await this.startNode(graph, node);
          if (error) lastError = error;
        }
      }
      graph = this.deps.repo.updateRunState(graph.id, (current) => ({
        ...current,
        lastEvaluatedAt: Date.now(),
        lastError,
      }));
      if (toStart.length > 0) {
        statuses = deriveNodeStatuses({ ...graph, facts: await this.gatherFacts(graph, false) });
      }
    }

    return { graphId: graph.id, evaluatedAt: Date.now(), nodes: statuses };
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Fetches an issue, reusing a recent snapshot unless `refresh` is set. */
  private fetchIssue(projectId: string, issue: LinkedIssue, refresh: boolean) {
    const key = `${projectId}:${issue.provider}:${issue.accountId ?? ''}:${issue.identifier}`;
    const cached = this.issueCache.get(key);
    if (!refresh && cached && this.now() - cached.fetchedAt < ISSUE_CACHE_TTL_MS) {
      return cached.issue;
    }
    const pending = this.deps.fetchIssue(projectId, issue).catch(() => null);
    this.issueCache.set(key, { fetchedAt: this.now(), issue: pending });
    // Failed lookups should be retried on the next evaluation, not cached.
    void pending.then((result) => {
      if (result === null && this.issueCache.get(key)?.issue === pending) {
        this.issueCache.delete(key);
      }
    });
    return pending;
  }

  /**
   * Collects fresh facts for every node: its issue status (a node closed outside
   * emdash is done and must never be started) and, for nodes with a run, its PR.
   */
  private async gatherFacts(
    graph: TaskGraph,
    refresh: boolean
  ): Promise<Map<string, TaskGraphNodeFacts>> {
    const facts = new Map<string, TaskGraphNodeFacts>();
    const runs = graph.runState.nodes;
    const runTaskIds = Object.values(runs).map((run: TaskGraphNodeRun) => run.taskId);
    const existingTaskIds =
      runTaskIds.length > 0 ? this.deps.existingTaskIds(runTaskIds) : new Set<string>();
    const needsRepositoryUrl = graph.nodes.some((node) => runs[node.id] !== undefined);
    const repositoryUrl = needsRepositoryUrl
      ? await this.deps.resolveRepositoryUrl(graph.projectId).catch(() => null)
      : null;
    if (repositoryUrl && this.deps.refreshPullRequests) {
      await this.deps.refreshPullRequests(repositoryUrl, refresh).catch(() => undefined);
    }

    await Promise.all(
      graph.nodes.map(async (node) => {
        const run = runs[node.id];
        const fresh = await this.fetchIssue(graph.projectId, node.issue, refresh);
        let prMerged = false;
        let prUrl: string | undefined;
        if (run && repositoryUrl) {
          const prs = await this.deps
            .getPullRequestsForBranch(repositoryUrl, run.branchName)
            .catch(() => []);
          const merged = prs.find((pr) => pr.status === 'merged');
          prMerged = merged !== undefined;
          prUrl = (merged ?? prs[0])?.url;
        }
        facts.set(node.id, {
          issueStatus: fresh?.status ?? node.issue.status,
          ...(fresh?.closed !== undefined && { issueClosed: fresh.closed }),
          issueStatusKnown: fresh !== null,
          prMerged,
          ...(prUrl && { prUrl }),
          taskExists: run ? existingTaskIds.has(run.taskId) : false,
        });
      })
    );
    return facts;
  }

  /** Creates and provisions the task for one ready node. Returns an error message on failure. */
  private async startNode(graph: TaskGraph, node: TaskGraphNode): Promise<string | null> {
    const { settings } = graph;
    const fromBranch = settings.fromBranch;
    if (!fromBranch) return 'No base branch configured';

    const taskId = crypto.randomUUID();
    const prefix = await this.deps
      .getBranchPrefix()
      .catch(() => ({ branchPrefix: '', appendRandomSuffix: true }));
    const branchName = resolveTaskBranchName({
      rawBranch: branchSlugForIssue(node.issue),
      branchPrefix: prefix.branchPrefix,
      suffix: taskId.slice(0, 4),
      appendRandomSuffix: prefix.appendRandomSuffix,
      linkedIssue: node.issue,
    });

    // Record the run before creating the task so a crash mid-creation can never
    // produce a second task for the same node on the next sweep.
    this.deps.repo.updateRunState(graph.id, (current) => ({
      ...current,
      nodes: {
        ...current.nodes,
        [node.id]: { taskId, branchName, startedAt: Date.now() },
      },
    }));

    const prompt = buildAgentPrompt(node.issue, settings.extraPrompt);
    const params: CreateTaskParams = {
      id: taskId,
      projectId: graph.projectId,
      taskConfig: {
        version: '1',
        name: taskNameForIssue(node.issue),
        linkedIssue: node.issue,
        initialStatus: 'in_progress',
        ...(settings.agentProvider && {
          initialConversation: {
            id: crypto.randomUUID(),
            provider: settings.agentProvider,
            type: settings.agentTransport,
            autoApprove: settings.agentTransport === 'pty' ? settings.autoApprove : false,
            ...(settings.agentTransport === 'acp'
              ? { initialQueue: [{ text: prompt }] }
              : { initialPrompt: prompt }),
          },
        }),
      },
      workspaceConfig: {
        version: '2',
        git: {
          kind: 'create-branch',
          branchName,
          fromBranch,
          pushBranch: settings.pushBranch,
        },
        workspace: { kind: 'new-worktree' },
      },
    };

    const markFailed = (message: string) => {
      this.deps.repo.updateRunState(graph.id, (current) => {
        const run = current.nodes[node.id];
        if (!run || run.taskId !== taskId) return current;
        return { ...current, nodes: { ...current.nodes, [node.id]: { ...run, error: message } } };
      });
      return message;
    };

    try {
      const created = await this.deps.createTask(params);
      if (!created.success) {
        return markFailed(formatCreateTaskError(created.error));
      }
    } catch (error) {
      return markFailed(error instanceof Error ? error.message : String(error));
    }

    this.deps.logger.info('Task graph scheduler created task', {
      graphId: graph.id,
      nodeId: node.id,
      taskId,
    });

    // Provisioning creates the worktree and starts the agent; it can take a
    // while, so let it finish in the background and only record failures.
    void this.deps
      .provisionTask(taskId)
      .then((result) => {
        if (!result.success) markFailed(result.message ?? 'Workspace provisioning failed');
      })
      .catch((error: unknown) =>
        markFailed(error instanceof Error ? error.message : 'Workspace provisioning failed')
      );
    return null;
  }
}
