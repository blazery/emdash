# Task Graphs

A project's **Graph** section (first tab in the project overview) lets users drag issues from any
connected issue integration (Jira, GitHub, Linear, …) onto a canvas and connect them into a
directed dependency graph. A per-graph auto scheduler creates and starts emdash tasks for issues
whose dependencies have been developed.

## Files

- `src/core/primitives/task-graphs/api/task-graph.ts` — versioned schemas for the graph
  definition and scheduler run state, plus wire DTOs. Lives in primitives so the app-db schema can
  import it.
- `src/core/features/task-graphs/api/graph-logic.ts` — pure logic: cycle detection, layering and
  auto-layout, readiness derivation (`deriveNodeStatuses`), and start selection.
- `src/core/features/task-graphs/api/contract.ts` — the `taskGraphs` Wire contract.
- `src/core/features/task-graphs/node/` — repository (`task_graphs` table), scheduler, and the Wire
  controller that also starts the periodic sweep. Ports for issue lookups, PR lookups, and task
  creation are wired in `src/core/manifests/node/controllers.ts`.
- `src/core/features/task-graphs/browser/` and `contributions/browser/task-graph-panel.tsx` —
  canvas, issue palette, launch settings, and the panel mounted by `active-project.tsx`.

## Storage

`task_graphs` keeps the authored `definition` (nodes, edges, launch settings) and the
scheduler-owned `run_state` (node → task id + branch) in separate versioned JSON columns, so editor
saves can never overwrite what the scheduler recorded. The scheduler records a run *before* calling
`createTask` so a crash cannot produce a duplicate task on the next sweep.

## Readiness rules

- A node is **done** when its issue status is closed (`isClosedIssueStatus`) and, if emdash
  created a task for it, a PR for that task's branch is merged. Issues closed outside emdash count
  as done.
- A node is **ready** when it has no run and every dependency is done.
- The scheduler starts ready nodes in layer order, never exceeding the graph's `maxConcurrent`.
- Failed creations/provisions and deleted tasks surface as **failed**; `resetNodeRun` clears the
  run so the node is retried.

## Rate limits

Each sweep (every 2 minutes, only for graphs with Auto-run enabled) re-fetches issue status only
for nodes that matter (nodes with runs, and nodes that others depend on). The renderer status poll
runs every 60 seconds while the Graph view is open. Keep these cadences conservative.
