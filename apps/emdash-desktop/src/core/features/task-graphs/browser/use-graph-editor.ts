import { useCallback, useEffect, useRef, useState } from 'react';
import type { LinkedIssue } from '@core/primitives/linked-issues/api';
import type {
  TaskGraph,
  TaskGraphEdge,
  TaskGraphNode,
  TaskGraphSettings,
} from '@core/primitives/task-graphs/api/task-graph';
import { autoLayout, hasEdge, wouldCreateCycle } from '../api/graph-logic';

export type GraphDraft = {
  name: string;
  nodes: TaskGraphNode[];
  edges: TaskGraphEdge[];
  settings: TaskGraphSettings;
};

export type SaveState = 'saved' | 'pending' | 'saving' | 'error';

const SAVE_DEBOUNCE_MS = 600;

export function issueKey(issue: Pick<LinkedIssue, 'provider' | 'identifier' | 'url'>): string {
  return `${issue.provider}:${issue.url || issue.identifier}`;
}

/** Why a connection was refused, or null when it was added. */
export type ConnectError = 'self' | 'duplicate' | 'cycle';

/**
 * Local, optimistic editing state for one graph. Every change is applied
 * immediately and persisted after a short debounce; pending changes are
 * flushed when the editor unmounts. Mount one instance per graph id.
 */
export function useGraphEditor(graph: TaskGraph, persist: (draft: GraphDraft) => Promise<unknown>) {
  const [draft, setDraft] = useState<GraphDraft>(() => ({
    name: graph.name,
    nodes: graph.nodes,
    edges: graph.edges,
    settings: graph.settings,
  }));
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const dirty = useRef(false);
  const latest = useRef(draft);
  const persistRef = useRef(persist);
  persistRef.current = persist;
  latest.current = draft;

  const flush = useCallback(async () => {
    if (!dirty.current) return;
    dirty.current = false;
    setSaveState('saving');
    try {
      await persistRef.current(latest.current);
      setSaveState(dirty.current ? 'pending' : 'saved');
    } catch {
      dirty.current = true;
      setSaveState('error');
    }
  }, []);

  useEffect(() => {
    if (!dirty.current) return;
    const timer = setTimeout(() => void flush(), SAVE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [draft, flush]);

  useEffect(() => () => void flush(), [flush]);

  const update = useCallback((change: (current: GraphDraft) => GraphDraft) => {
    dirty.current = true;
    setSaveState('pending');
    setDraft(change);
  }, []);

  const addNode = useCallback(
    (issue: LinkedIssue, position: { x: number; y: number }): boolean => {
      if (latest.current.nodes.some((node) => issueKey(node.issue) === issueKey(issue))) {
        return false;
      }
      update((current) => ({
        ...current,
        nodes: [...current.nodes, { id: crypto.randomUUID(), issue, position }],
      }));
      return true;
    },
    [update]
  );

  const moveNode = useCallback(
    (nodeId: string, position: { x: number; y: number }) =>
      update((current) => ({
        ...current,
        nodes: current.nodes.map((node) => (node.id === nodeId ? { ...node, position } : node)),
      })),
    [update]
  );

  const removeNode = useCallback(
    (nodeId: string) =>
      update((current) => ({
        ...current,
        nodes: current.nodes.filter((node) => node.id !== nodeId),
        edges: current.edges.filter((edge) => edge.from !== nodeId && edge.to !== nodeId),
      })),
    [update]
  );

  const connect = useCallback(
    (from: string, to: string): ConnectError | null => {
      const { edges } = latest.current;
      if (from === to) return 'self';
      if (hasEdge(edges, from, to)) return 'duplicate';
      if (wouldCreateCycle(edges, from, to)) return 'cycle';
      update((current) => ({
        ...current,
        edges: [...current.edges, { id: crypto.randomUUID(), from, to }],
      }));
      return null;
    },
    [update]
  );

  const removeEdge = useCallback(
    (edgeId: string) =>
      update((current) => ({
        ...current,
        edges: current.edges.filter((edge) => edge.id !== edgeId),
      })),
    [update]
  );

  const setName = useCallback(
    (name: string) => update((current) => ({ ...current, name })),
    [update]
  );

  const setSettings = useCallback(
    (patch: Partial<TaskGraphSettings>) =>
      update((current) => ({ ...current, settings: { ...current.settings, ...patch } })),
    [update]
  );

  const layout = useCallback(
    () => update((current) => ({ ...current, nodes: autoLayout(current.nodes, current.edges) })),
    [update]
  );

  return {
    draft,
    saveState,
    flush,
    addNode,
    moveNode,
    removeNode,
    connect,
    removeEdge,
    setName,
    setSettings,
    layout,
  };
}

export type GraphEditor = ReturnType<typeof useGraphEditor>;
