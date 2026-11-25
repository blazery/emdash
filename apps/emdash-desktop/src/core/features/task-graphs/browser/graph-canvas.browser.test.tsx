import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_TASK_GRAPH_SETTINGS,
  EMPTY_TASK_GRAPH_RUN_STATE,
  type TaskGraph,
} from '@core/primitives/task-graphs/api/task-graph';
import { GraphCanvas } from './graph-canvas';
import { useGraphEditor, type GraphEditor } from './use-graph-editor';

vi.mock('@core/features/integrations/contributions/browser/integration-icon', () => ({
  IntegrationIcon: () => <span data-testid="icon" />,
}));

const issue = (identifier: string) => ({
  provider: 'jira' as const,
  identifier,
  url: `https://example.atlassian.net/browse/${identifier}`,
  title: `Issue ${identifier}`,
  status: 'To Do',
});

const graph: TaskGraph = {
  id: 'graph-1',
  projectId: 'project-1',
  name: 'Graph',
  nodes: [
    { id: 'a', issue: issue('PROJ-1'), position: { x: 20, y: 20 } },
    { id: 'b', issue: issue('PROJ-2'), position: { x: 400, y: 20 } },
  ],
  edges: [],
  settings: DEFAULT_TASK_GRAPH_SETTINGS,
  schedulerEnabled: false,
  runState: EMPTY_TASK_GRAPH_RUN_STATE,
  createdAt: 0,
  updatedAt: 0,
};

let editor: GraphEditor | undefined;
const persist = vi.fn(async () => undefined);

function Harness() {
  editor = useGraphEditor(graph, persist);
  return (
    <div style={{ width: 900, height: 500, display: 'flex' }}>
      <GraphCanvas
        nodes={editor.draft.nodes}
        edges={editor.draft.edges}
        statuses={new Map()}
        onDropIssue={editor.addNode}
        onMoveNode={editor.moveNode}
        onConnect={editor.connect}
        onRemoveNode={editor.removeNode}
        onRemoveEdge={editor.removeEdge}
        onOpenTask={() => undefined}
        onOpenUrl={() => undefined}
        onRetryNode={() => undefined}
      />
    </div>
  );
}

function pointer(type: string, target: EventTarget, x: number, y: number) {
  target.dispatchEvent(
    new PointerEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0, pointerId: 1 })
  );
}

function center(element: Element) {
  const rect = element.getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

beforeAll(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});

describe('GraphCanvas', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root.render(<Harness />));
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    editor = undefined;
  });

  it('renders a card per node', () => {
    const cards = host.querySelectorAll('[data-graph-node-id]');
    expect(cards).toHaveLength(2);
    expect(host.textContent).toContain('Issue PROJ-1');
    expect(host.textContent).toContain('PROJ-2');
  });

  it('connects nodes by dragging from the output port onto another node', () => {
    const port = host.querySelector('[data-graph-node-id="a"] button[aria-label^="Drag"]');
    const target = host.querySelector('[data-graph-node-id="b"]');
    if (!port || !target) throw new Error('missing elements');
    const from = center(port);
    const to = center(target);

    act(() => pointer('pointerdown', port, from.x, from.y));
    act(() => pointer('pointermove', window, to.x, to.y));
    act(() => pointer('pointerup', window, to.x, to.y));

    expect(editor?.draft.edges).toEqual([expect.objectContaining({ from: 'a', to: 'b' })]);
    // Two paths per edge: the visible stroke and its wider hit area.
    expect(host.querySelectorAll('svg path[stroke-width="14"]')).toHaveLength(1);
  });

  it('rejects connections that would create a cycle', () => {
    let result: string | null = null;
    act(() => {
      editor?.connect('a', 'b');
    });
    act(() => {
      result = editor?.connect('b', 'a') ?? null;
    });
    expect(result).toBe('cycle');
    expect(editor?.draft.edges).toHaveLength(1);
  });

  it('removes the selected node and its edges with the Delete key', () => {
    act(() => {
      editor?.connect('a', 'b');
    });
    const card = host.querySelector('[data-graph-node-id="a"]');
    const canvas = host.querySelector('[aria-label="Task graph canvas"]');
    if (!card || !canvas) throw new Error('missing elements');
    const point = center(card);
    act(() => pointer('pointerdown', card, point.x, point.y));
    act(() => pointer('pointerup', window, point.x, point.y));
    act(() => {
      canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    });

    expect(editor?.draft.nodes.map((node) => node.id)).toEqual(['b']);
    expect(editor?.draft.edges).toEqual([]);
  });

  it('refuses to add the same issue twice', () => {
    let added = true;
    act(() => {
      added = editor?.addNode(issue('PROJ-1'), { x: 0, y: 0 }) ?? true;
    });
    expect(added).toBe(false);
    expect(editor?.draft.nodes).toHaveLength(2);
  });
});
