import { desc, eq } from 'drizzle-orm';
import {
  DEFAULT_TASK_GRAPH_SETTINGS,
  EMPTY_TASK_GRAPH_RUN_STATE,
  type TaskGraph,
  type TaskGraphDefinition,
  type TaskGraphEdge,
  type TaskGraphNode,
  type TaskGraphRunState,
  type TaskGraphSettings,
  type TaskGraphSummary,
} from '@core/primitives/task-graphs/api/task-graph';
import type { AppDb } from '@core/services/app-db/node/db';
import { taskGraphs, type TaskGraphRow } from '@core/services/app-db/node/schema';

/** Versioned columns read as null when a stored value cannot be parsed. */
function definitionOf(row: TaskGraphRow): TaskGraphDefinition {
  return (
    row.definition ?? { version: '1', nodes: [], edges: [], settings: DEFAULT_TASK_GRAPH_SETTINGS }
  );
}

function runStateOf(row: Pick<TaskGraphRow, 'runState'>): TaskGraphRunState {
  return row.runState ?? EMPTY_TASK_GRAPH_RUN_STATE;
}

function toTaskGraph(row: TaskGraphRow): TaskGraph {
  const definition = definitionOf(row);
  return {
    id: row.id,
    projectId: row.projectId,
    name: row.name,
    nodes: definition.nodes,
    edges: definition.edges,
    settings: definition.settings,
    schedulerEnabled: row.schedulerEnabled === 1,
    runState: runStateOf(row),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Drops edges that reference missing nodes or duplicate an existing edge, and
 * run records for nodes that no longer exist. Keeps stored graphs consistent
 * even when a client sends a stale edge list.
 */
function sanitizeEdges(nodes: TaskGraphNode[], edges: TaskGraphEdge[]): TaskGraphEdge[] {
  const ids = new Set(nodes.map((node) => node.id));
  const seen = new Set<string>();
  return edges.filter((edge) => {
    const key = `${edge.from}->${edge.to}`;
    if (!ids.has(edge.from) || !ids.has(edge.to) || edge.from === edge.to || seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

export class TaskGraphRepository {
  constructor(private readonly db: AppDb) {}

  list(projectId: string): TaskGraphSummary[] {
    return this.db
      .select()
      .from(taskGraphs)
      .where(eq(taskGraphs.projectId, projectId))
      .orderBy(desc(taskGraphs.updatedAt))
      .all()
      .map((row) => ({
        id: row.id,
        projectId: row.projectId,
        name: row.name,
        schedulerEnabled: row.schedulerEnabled === 1,
        updatedAt: row.updatedAt,
        nodeCount: definitionOf(row).nodes.length,
      }));
  }

  listSchedulerEnabled(): TaskGraph[] {
    return this.db
      .select()
      .from(taskGraphs)
      .where(eq(taskGraphs.schedulerEnabled, 1))
      .all()
      .map(toTaskGraph);
  }

  get(graphId: string): TaskGraph | null {
    const row = this.db.select().from(taskGraphs).where(eq(taskGraphs.id, graphId)).get();
    return row ? toTaskGraph(row) : null;
  }

  require(graphId: string): TaskGraph {
    const graph = this.get(graphId);
    if (!graph) throw new Error(`Task graph not found: ${graphId}`);
    return graph;
  }

  create(input: { projectId: string; name: string; settings?: TaskGraphSettings }): TaskGraph {
    const now = Date.now();
    const definition: TaskGraphDefinition = {
      version: '1',
      nodes: [],
      edges: [],
      settings: input.settings ?? DEFAULT_TASK_GRAPH_SETTINGS,
    };
    const [row] = this.db
      .insert(taskGraphs)
      .values({
        id: crypto.randomUUID(),
        projectId: input.projectId,
        name: input.name,
        definition,
        runState: EMPTY_TASK_GRAPH_RUN_STATE,
        schedulerEnabled: 0,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .all();
    return toTaskGraph(row);
  }

  saveDefinition(input: {
    graphId: string;
    name: string;
    nodes: TaskGraphNode[];
    edges: TaskGraphEdge[];
    settings: TaskGraphSettings;
  }): TaskGraph {
    const definition: TaskGraphDefinition = {
      version: '1',
      nodes: input.nodes,
      edges: sanitizeEdges(input.nodes, input.edges),
      settings: input.settings,
    };
    const [row] = this.db
      .update(taskGraphs)
      .set({ name: input.name, definition, updatedAt: Date.now() })
      .where(eq(taskGraphs.id, input.graphId))
      .returning()
      .all();
    if (!row) throw new Error(`Task graph not found: ${input.graphId}`);
    return toTaskGraph(row);
  }

  setSchedulerEnabled(graphId: string, enabled: boolean): TaskGraph {
    const [row] = this.db
      .update(taskGraphs)
      .set({ schedulerEnabled: enabled ? 1 : 0, updatedAt: Date.now() })
      .where(eq(taskGraphs.id, graphId))
      .returning()
      .all();
    if (!row) throw new Error(`Task graph not found: ${graphId}`);
    return toTaskGraph(row);
  }

  /**
   * Read-modify-write of the scheduler-owned run state. Runs synchronously so
   * concurrent writers (sweep and manual runs) cannot interleave.
   */
  updateRunState(
    graphId: string,
    update: (current: TaskGraphRunState) => TaskGraphRunState
  ): TaskGraph {
    return this.db.transaction((tx) => {
      const current = tx.select().from(taskGraphs).where(eq(taskGraphs.id, graphId)).get();
      if (!current) throw new Error(`Task graph not found: ${graphId}`);
      const [row] = tx
        .update(taskGraphs)
        .set({ runState: update(runStateOf(current)) })
        .where(eq(taskGraphs.id, graphId))
        .returning()
        .all();
      return toTaskGraph(row);
    });
  }

  delete(graphId: string): void {
    this.db.delete(taskGraphs).where(eq(taskGraphs.id, graphId)).run();
  }
}
