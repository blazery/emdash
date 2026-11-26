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

- Every evaluation re-reads each node's issue through the provider's `getIssue`. A provider's
  `closed` flag (GitHub `state`, Jira's `done` status category) wins over matching status names
  with `isClosedIssueStatus`. Providers without `getIssue` keep the snapshot taken when the issue
  was added to the graph.
- A node is **done** when its issue is closed and, if emdash created a task for it, a PR for that
  task's branch is merged. Issues closed outside emdash count as done, including nodes that
  nothing depends on.
- A node is **ready** when it has no run and every dependency is done. The scheduler only starts
  ready nodes whose issue status was read fresh in this evaluation, never from a stale snapshot.
- The scheduler starts ready nodes in layer order, never exceeding the graph's `maxConcurrent`.
- If task creation failed, or the task was deleted, the node is **failed**. A provisioning error on
  a task that still exists (for example a prepare script timing out) keeps the node **running** with
  a `warning`, because the agent usually keeps working. `resetNodeRun` clears a run so the node is
  retried.

## Rate limits

Issue snapshots are cached for `ISSUE_CACHE_TTL_MS` (45s) and shared by status polls and sweeps,
so a graph costs about one provider request per node per window. Sweeps run every 2 minutes for
graphs with Auto-run on. The renderer polls status every 60 seconds while the Graph view is open.
Each evaluation that has running tasks asks the PR cache to sync the repository `if-stale`.
The toolbar's **Refresh** (`getGraphStatus({ refresh: true })`) bypasses the issue cache and
forces a PR sync. Keep these cadences conservative.
