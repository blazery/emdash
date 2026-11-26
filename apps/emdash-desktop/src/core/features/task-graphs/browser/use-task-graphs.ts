import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  TaskGraph,
  TaskGraphEdge,
  TaskGraphNode,
  TaskGraphSettings,
  TaskGraphStatus,
  TaskGraphSummary,
} from '@core/primitives/task-graphs/api/task-graph';
import { getTaskGraphsClient } from '../api/browser/client';

const listKey = (projectId: string) => ['taskGraphs', 'list', projectId] as const;
const graphKey = (graphId: string) => ['taskGraphs', 'graph', graphId] as const;
const statusKey = (graphId: string) => ['taskGraphs', 'status', graphId] as const;

/** Status polls re-read issue state from providers; keep the cadence gentle. */
const STATUS_REFETCH_MS = 60_000;

export function useTaskGraphList(projectId: string) {
  return useQuery<TaskGraphSummary[]>({
    queryKey: listKey(projectId),
    queryFn: async () => (await getTaskGraphsClient()).listGraphs({ projectId }),
  });
}

export function useTaskGraph(graphId: string | null) {
  return useQuery<TaskGraph | null>({
    queryKey: graphKey(graphId ?? ''),
    enabled: !!graphId,
    queryFn: async () => (graphId ? (await getTaskGraphsClient()).getGraph({ graphId }) : null),
    // Run state changes as the scheduler works; refresh it alongside status.
    refetchInterval: STATUS_REFETCH_MS,
  });
}

export function useTaskGraphStatus(graphId: string | null, nodeCount: number) {
  return useQuery<TaskGraphStatus>({
    queryKey: statusKey(graphId ?? ''),
    enabled: !!graphId && nodeCount > 0,
    queryFn: async () => (await getTaskGraphsClient()).getGraphStatus({ graphId: graphId ?? '' }),
    refetchInterval: STATUS_REFETCH_MS,
    refetchOnWindowFocus: false,
  });
}

export function useTaskGraphMutations(projectId: string) {
  const queryClient = useQueryClient();

  const applyGraph = (graph: TaskGraph) => {
    queryClient.setQueryData(graphKey(graph.id), graph);
    void queryClient.invalidateQueries({ queryKey: listKey(projectId) });
  };

  const create = useMutation({
    mutationFn: async (input: { name: string; settings?: TaskGraphSettings }) =>
      (await getTaskGraphsClient()).createGraph({ projectId, ...input }),
    onSuccess: applyGraph,
  });

  const save = useMutation({
    mutationFn: async (input: {
      graphId: string;
      name: string;
      nodes: TaskGraphNode[];
      edges: TaskGraphEdge[];
      settings: TaskGraphSettings;
    }) => (await getTaskGraphsClient()).saveGraph(input),
    onSuccess: (graph) => {
      applyGraph(graph);
      void queryClient.invalidateQueries({ queryKey: statusKey(graph.id) });
    },
  });

  const remove = useMutation({
    mutationFn: async (graphId: string) => (await getTaskGraphsClient()).deleteGraph({ graphId }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: listKey(projectId) }),
  });

  const setSchedulerEnabled = useMutation({
    mutationFn: async (input: { graphId: string; enabled: boolean }) =>
      (await getTaskGraphsClient()).setSchedulerEnabled(input),
    onSuccess: applyGraph,
  });

  const resetNodeRun = useMutation({
    mutationFn: async (input: { graphId: string; nodeId: string }) =>
      (await getTaskGraphsClient()).resetNodeRun(input),
    onSuccess: (graph) => {
      applyGraph(graph);
      void queryClient.invalidateQueries({ queryKey: statusKey(graph.id) });
    },
  });

  const refreshStatus = useMutation({
    mutationFn: async (graphId: string) =>
      (await getTaskGraphsClient()).getGraphStatus({ graphId, refresh: true }),
    onSuccess: (status) => {
      queryClient.setQueryData(statusKey(status.graphId), status);
      void queryClient.invalidateQueries({ queryKey: graphKey(status.graphId) });
    },
  });

  const runNow = useMutation({
    mutationFn: async (graphId: string) =>
      (await getTaskGraphsClient()).runSchedulerNow({ graphId }),
    onSuccess: (status) => {
      queryClient.setQueryData(statusKey(status.graphId), status);
      void queryClient.invalidateQueries({ queryKey: graphKey(status.graphId) });
    },
  });

  return { create, save, remove, setSchedulerEnabled, resetNodeRun, refreshStatus, runNow };
}
