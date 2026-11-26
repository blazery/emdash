import { hostRef, LOCAL_HOST_REF, type HostRef } from '@emdash/core/primitives/host/api';
import { Button, Input, Select, Spinner, Switch, toast } from '@emdash/ui/react/primitives';
import { LayoutGrid, Play, Plus, RefreshCw, Trash2, Workflow } from 'lucide-react';
import { observer } from 'mobx-react-lite';
import { useCallback, useMemo, useState } from 'react';
import {
  asAvailableProject,
  getProjectStore,
} from '@core/features/projects/api/browser/stores/project-selectors';
import { useAppSettingsKey } from '@core/features/settings/api/browser/use-app-settings-key';
import { getGitRepositoryStore } from '@core/features/source-control/api/browser/stores/source-control-selectors';
import { taskViewDef } from '@core/features/tasks/contributions/views';
import { openExternal } from '@core/primitives/desktop-host/browser/host-client';
import type { LinkedIssue } from '@core/primitives/linked-issues/api';
import { useNavigate } from '@core/primitives/navigation/browser/navigation-hooks';
import {
  DEFAULT_TASK_GRAPH_SETTINGS,
  type TaskGraph,
  type TaskGraphNodeStatus,
  type TaskGraphSettings,
} from '@core/primitives/task-graphs/api/task-graph';
import { GraphCanvas } from '../../browser/graph-canvas';
import { GraphSettingsPopover } from '../../browser/graph-settings-popover';
import { IssuePalette } from '../../browser/issue-palette';
import { issueKey, useGraphEditor, type SaveState } from '../../browser/use-graph-editor';
import {
  useTaskGraph,
  useTaskGraphList,
  useTaskGraphMutations,
  useTaskGraphStatus,
} from '../../browser/use-task-graphs';

const SAVE_LABEL: Record<SaveState, string> = {
  saved: 'Saved',
  pending: 'Unsaved changes',
  saving: 'Saving…',
  error: 'Save failed — retrying on next change',
};

type ProjectContextInfo = {
  projectPath?: string;
  repositoryUrl?: string;
  repositoryProvider?: string;
  host: HostRef;
  defaultSettings: TaskGraphSettings;
};

function useProjectContextInfo(projectId: string): ProjectContextInfo {
  const project = asAvailableProject(getProjectStore(projectId))?.project;
  const repository = getGitRepositoryStore(projectId);
  const { value: defaultAgent } = useAppSettingsKey('defaultAgent');
  const { value: projectSettings } = useAppSettingsKey('project');
  const host = project?.type === 'ssh' ? hostRef('remote', project.connectionId) : LOCAL_HOST_REF;
  return {
    projectPath: project?.path,
    repositoryUrl:
      repository?.canonicalRepositoryUrl ?? repository?.pullRequestRepositoryUrl ?? undefined,
    repositoryProvider: repository?.providerRepository?.provider,
    host,
    defaultSettings: {
      ...DEFAULT_TASK_GRAPH_SETTINGS,
      fromBranch: repository?.defaultBranchRef ?? null,
      agentProvider: defaultAgent ?? null,
      pushBranch: projectSettings?.pushOnCreate ?? DEFAULT_TASK_GRAPH_SETTINGS.pushBranch,
    },
  };
}

/** The project overview's Graph section: author issue dependency graphs and auto-run them. */
export const TaskGraphPanel = observer(function TaskGraphPanel({
  projectId,
}: {
  projectId: string;
}) {
  const info = useProjectContextInfo(projectId);
  const list = useTaskGraphList(projectId);
  const mutations = useTaskGraphMutations(projectId);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const graphs = useMemo(() => list.data ?? [], [list.data]);
  const activeId =
    selectedId && graphs.some((graph) => graph.id === selectedId)
      ? selectedId
      : (graphs[0]?.id ?? null);
  const graphQuery = useTaskGraph(activeId);

  const createGraph = useCallback(() => {
    const name = `Graph ${graphs.length + 1}`;
    mutations.create.mutate(
      { name, settings: info.defaultSettings },
      {
        onSuccess: (graph) => setSelectedId(graph.id),
        onError: (error) => toast.error(`Could not create graph: ${String(error)}`),
      }
    );
  }, [graphs.length, info.defaultSettings, mutations.create]);

  const deleteGraph = useCallback(() => {
    if (!activeId) return;
    const graph = graphs.find((candidate) => candidate.id === activeId);
    if (!window.confirm(`Delete "${graph?.name ?? 'this graph'}"? Created tasks are kept.`)) return;
    mutations.remove.mutate(activeId, { onSuccess: () => setSelectedId(null) });
  }, [activeId, graphs, mutations.remove]);

  if (list.isLoading) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <Spinner />
      </div>
    );
  }

  if (graphs.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
        <Workflow className="size-10 text-foreground-passive" />
        <div className="flex flex-col gap-1">
          <p className="text-sm font-medium text-foreground">No task graphs yet</p>
          <p className="max-w-md text-sm text-foreground-muted">
            Pick issues from Jira, GitHub or any connected tracker, connect them into a dependency
            graph, and let the scheduler start a task for each issue once its dependencies are
            merged and closed.
          </p>
        </div>
        <Button variant="primary" onClick={createGraph} disabled={mutations.create.isPending}>
          <Plus className="size-3.5" />
          New graph
        </Button>
      </div>
    );
  }

  const picker = (
    <div className="flex items-center gap-1.5">
      <Select.Root
        value={activeId ?? ''}
        onValueChange={(value) => value && setSelectedId(String(value))}
      >
        <Select.Trigger aria-label="Task graph" className="min-w-0 flex-1">
          <Select.Value>
            {graphs.find((graph) => graph.id === activeId)?.name ?? 'Select a graph'}
          </Select.Value>
        </Select.Trigger>
        <Select.Content>
          {graphs.map((graph) => (
            <Select.Item key={graph.id} value={graph.id}>
              <span className="truncate">{graph.name}</span>
              <span className="ml-auto text-xs text-foreground-passive">
                {graph.nodeCount} {graph.nodeCount === 1 ? 'issue' : 'issues'}
                {graph.schedulerEnabled ? ' · auto' : ''}
              </span>
            </Select.Item>
          ))}
        </Select.Content>
      </Select.Root>
      <Button
        variant="ghost"
        size="sm"
        icon
        aria-label="New graph"
        title="New graph"
        onClick={createGraph}
      >
        <Plus className="size-3.5" />
      </Button>
      <Button
        variant="ghost"
        size="sm"
        icon
        aria-label="Delete graph"
        title="Delete graph"
        onClick={deleteGraph}
        disabled={!activeId}
      >
        <Trash2 className="size-3.5" />
      </Button>
    </div>
  );

  if (!graphQuery.data) {
    return (
      <div className="flex min-h-0 flex-1 gap-4">
        <aside className="flex w-72 shrink-0 flex-col gap-3">{picker}</aside>
        <div className="flex flex-1 items-center justify-center">
          {graphQuery.isLoading ? <Spinner /> : <p className="text-sm">Graph not found.</p>}
        </div>
      </div>
    );
  }

  return (
    <GraphEditorPane
      key={graphQuery.data.id}
      graph={graphQuery.data}
      projectId={projectId}
      info={info}
      picker={picker}
      mutations={mutations}
    />
  );
});

function GraphEditorPane({
  graph,
  projectId,
  info,
  picker,
  mutations,
}: {
  graph: TaskGraph;
  projectId: string;
  info: ProjectContextInfo;
  picker: React.ReactNode;
  mutations: ReturnType<typeof useTaskGraphMutations>;
}) {
  const { navigate } = useNavigate();
  const { mutateAsync: saveGraph } = mutations.save;
  const persist = useCallback(
    (draft: {
      name: string;
      nodes: TaskGraph['nodes'];
      edges: TaskGraph['edges'];
      settings: TaskGraphSettings;
    }) =>
      saveGraph({
        graphId: graph.id,
        ...draft,
        name: draft.name.trim() || 'Untitled graph',
      }),
    [graph.id, saveGraph]
  );
  const editor = useGraphEditor(graph, persist);
  const { draft } = editor;
  const statusQuery = useTaskGraphStatus(graph.id, graph.nodes.length);

  const statuses = useMemo(() => {
    const map = new Map<string, TaskGraphNodeStatus>();
    for (const status of statusQuery.data?.nodes ?? []) map.set(status.nodeId, status);
    return map;
  }, [statusQuery.data]);

  const usedIssueKeys = useMemo(
    () => new Set(draft.nodes.map((node) => issueKey(node.issue))),
    [draft.nodes]
  );

  const addIssue = useCallback(
    (issue: LinkedIssue, position?: { x: number; y: number }) => {
      const index = draft.nodes.length;
      const added = editor.addNode(
        issue,
        position ?? { x: 40 + (index % 3) * 300, y: 40 + Math.floor(index / 3) * 120 }
      );
      if (!added) toast.error('That issue is already in this graph.');
    },
    [draft.nodes.length, editor]
  );

  const connect = useCallback(
    (from: string, to: string) => {
      const error = editor.connect(from, to);
      if (error === 'cycle') {
        toast.error('That dependency would create a cycle.');
      } else if (error === 'duplicate') {
        toast.error('Those issues are already connected.');
      }
    },
    [editor]
  );

  const runNow = async () => {
    await editor.flush();
    mutations.runNow.mutate(graph.id, {
      onSuccess: (status) => {
        const running = status.nodes.filter((node) => node.state === 'running').length;
        const ready = status.nodes.filter((node) => node.state === 'ready').length;
        toast.success(
          `Scheduler ran: ${running} running${ready > 0 ? `, ${ready} ready but waiting for capacity` : ''}.`
        );
      },
      onError: (error) => toast.error(`Scheduler failed: ${String(error)}`),
    });
  };

  const refresh = () =>
    mutations.refreshStatus.mutate(graph.id, {
      onError: (error) => toast.error(`Refresh failed: ${String(error)}`),
    });

  const counts = useMemo(() => {
    const result = { done: 0, running: 0, ready: 0, blocked: 0, failed: 0 };
    for (const status of statuses.values()) result[status.state] += 1;
    return result;
  }, [statuses]);

  const missingBranch = !draft.settings.fromBranch;
  const lastError = graph.runState.lastError;

  return (
    <div className="flex min-h-0 flex-1 gap-4">
      <aside className="flex min-h-0 w-72 shrink-0 flex-col gap-3">
        {picker}
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-foreground-muted">Issues</span>
          <span className="text-[11px] text-foreground-passive">Drag onto the canvas</span>
        </div>
        <IssuePalette
          projectId={projectId}
          projectPath={info.projectPath}
          repositoryUrl={info.repositoryUrl}
          repositoryProvider={info.repositoryProvider}
          usedIssueKeys={usedIssueKeys}
          onAddIssue={(issue) => addIssue(issue)}
        />
      </aside>
      <section className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={draft.name}
            onChange={(event) => editor.setName(event.target.value)}
            aria-label="Graph name"
            className="w-56"
          />
          <span
            className={
              editor.saveState === 'error'
                ? 'text-xs text-foreground-error'
                : 'text-xs text-foreground-passive'
            }
          >
            {SAVE_LABEL[editor.saveState]}
          </span>
          <div className="ml-auto flex items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={editor.layout}
              disabled={draft.nodes.length === 0}
            >
              <LayoutGrid className="size-3.5" />
              Auto-layout
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={refresh}
              disabled={draft.nodes.length === 0 || mutations.refreshStatus.isPending}
              title="Re-read issue and pull request status now"
            >
              {mutations.refreshStatus.isPending ? <Spinner /> : <RefreshCw className="size-3.5" />}
              Refresh
            </Button>
            <GraphSettingsPopover
              settings={draft.settings}
              host={info.host}
              onChange={editor.setSettings}
            />
            <label
              className="flex items-center gap-1.5 text-xs text-foreground"
              title={
                missingBranch
                  ? 'Choose a base branch in Launch settings first'
                  : 'Automatically start tasks for ready issues every few minutes'
              }
            >
              <Switch
                size="sm"
                checked={graph.schedulerEnabled}
                disabled={missingBranch || mutations.setSchedulerEnabled.isPending}
                onCheckedChange={async (enabled) => {
                  await editor.flush();
                  mutations.setSchedulerEnabled.mutate({ graphId: graph.id, enabled });
                }}
              />
              Auto-run
            </label>
            <Button
              variant="primary"
              size="sm"
              onClick={() => void runNow()}
              disabled={missingBranch || draft.nodes.length === 0 || mutations.runNow.isPending}
            >
              {mutations.runNow.isPending ? <Spinner /> : <Play className="size-3.5" />}
              Run now
            </Button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs text-foreground-muted">
          {statuses.size > 0 && (
            <span>
              {counts.done} done · {counts.running} running · {counts.ready} ready ·{' '}
              {counts.blocked} blocked
              {counts.failed > 0 ? ` · ${counts.failed} failed` : ''}
            </span>
          )}
          {statusQuery.isFetching && <span className="text-foreground-passive">Checking…</span>}
          {missingBranch && (
            <span className="text-foreground-warning">
              Set a base branch in Launch settings to enable the scheduler.
            </span>
          )}
          {lastError && <span className="text-foreground-error">{lastError}</span>}
          <span className="ml-auto flex gap-3 text-foreground-passive">
            {statusQuery.data && (
              <span>
                Status checked {new Date(statusQuery.data.evaluatedAt).toLocaleTimeString()}
              </span>
            )}
            {graph.runState.lastEvaluatedAt && (
              <span>
                Last scheduler run {new Date(graph.runState.lastEvaluatedAt).toLocaleTimeString()}
              </span>
            )}
          </span>
        </div>
        <GraphCanvas
          nodes={draft.nodes}
          edges={draft.edges}
          statuses={statuses}
          onDropIssue={addIssue}
          onMoveNode={editor.moveNode}
          onConnect={connect}
          onRemoveNode={editor.removeNode}
          onRemoveEdge={editor.removeEdge}
          onOpenTask={(taskId) => navigate(taskViewDef({ projectId, taskId }))}
          onOpenUrl={(url) => void openExternal(url)}
          onRetryNode={(nodeId) =>
            mutations.resetNodeRun.mutate(
              { graphId: graph.id, nodeId },
              { onError: (error) => toast.error(`Could not reset: ${String(error)}`) }
            )
          }
        />
      </section>
    </div>
  );
}
