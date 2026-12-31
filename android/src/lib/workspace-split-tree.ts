// @policy-table
import { decideWorkspaceRange } from '@zterm/shared/workspace/workspace-policy-wasm';
import { closeSplitTreePane, distributeEvenPaneSizes, listSplitTreeLeaves, splitTreePane, type SplitTreeNode, type SplitTreeLeafNode } from '@zterm/shared';
import type { AndroidWorkspaceState, AndroidWorkspaceTab } from './types';
import { buildQuadMetaFields } from './workspace-split-meta';

export const MIN_QUAD_PANES = 2;
export const QUAD_PANE_COUNT = 4;
export const MAX_QUAD_PANES = 16;

function failMissingPane(id: string): never {
  throw new Error(`workspace tree references missing pane ${id}`);
}

function failEmptyWorkspaceTree(): never {
  throw new Error('workspace tree requires at least one pane');
}

function failInvalidQuadCount(): never {
  throw new Error(`多格布局仅支持 1 至 ${MAX_QUAD_PANES} 个面板`);
}

function compactOccupiedPanes(panes: AndroidWorkspaceState['panes'], preferredActivePaneId: string) {
  const occupied = panes.filter((pane) => pane.tabs.length > 0);
  const single = occupied.length > 0 ? null : (panes.find((pane) => pane.id === preferredActivePaneId) ?? panes[0]!);
  return single
    ? { panes: [single], activePaneId: single.id }
    : {
      panes: occupied,
      activePaneId: occupied.some((pane) => pane.id === preferredActivePaneId)
        ? preferredActivePaneId
        : occupied[0]!.id,
    };
}

export function setQuadLayout(
  layout: AndroidWorkspaceState, mode: NonNullable<AndroidWorkspaceState['quadLayout']>,
): AndroidWorkspaceState {
  const invalid = !layout.panes.length || layout.panes.length > MAX_QUAD_PANES;
  void (invalid && failInvalidQuadCount());
  const compacted = compactOccupiedPanes(layout.panes, layout.activePaneId);
  return layout.quadLayout === mode
    && compacted.panes.length === layout.panes.length
    && compacted.activePaneId === layout.activePaneId
    ? layout
    : {
      quadLayout: mode,
      ...buildQuadMetaFields(layout, compacted.panes),
      panes: distributeEvenPaneSizes(compacted.panes),
      activePaneId: compacted.activePaneId,
    };
}

// @table:decisions id=workspace_split_tree.close_quad_rows object=WorkspaceLayout module=workspace_split_tree
const CLOSE_QUAD_ROWS = [
  { minRemaining: 0, maxRemaining: 0, op: 'empty' },
  { minRemaining: 1, maxRemaining: 1, op: 'maximize' },
  { minRemaining: 2, maxRemaining: MAX_QUAD_PANES, op: 'retain-grid' },
] as const;

function buildSinglePaneLayout(
  layout: AndroidWorkspaceState,
  pane: AndroidWorkspaceState['panes'][number],
  draft: boolean,
): AndroidWorkspaceState {
  return draft
    ? { ...layout, panes: [pane], activePaneId: pane.id }
    : { panes: [pane], activePaneId: pane.id };
}

function applyCloseQuadPlan(
  layout: AndroidWorkspaceState,
  closed: AndroidWorkspaceState['panes'][number],
  closedIndex: number,
  draft: boolean,
): AndroidWorkspaceState {
  const remaining = layout.panes.filter((pane) => pane.id !== closed.id && pane.tabs.length > 0);
  const plan = decideWorkspaceRange(CLOSE_QUAD_ROWS, {}, remaining.length, 'minRemaining', 'maxRemaining');
  const nextActiveId = remaining.some((pane) => pane.id === layout.activePaneId)
    ? layout.activePaneId
    : remaining[Math.min(closedIndex, remaining.length - 1)]?.id ?? closed.id;
  const emptyPane = { id: closed.id, size: 1, tabs: [], activeTabId: '' };
  return plan.op === 'empty'
    ? buildSinglePaneLayout(layout, emptyPane, draft)
    : plan.op === 'maximize'
      ? buildSinglePaneLayout(layout, { ...remaining[0]!, size: 1 }, draft)
      : {
        ...layout,
        panes: distributeEvenPaneSizes(remaining),
        activePaneId: nextActiveId,
      };
}

export function closeQuadPane(layout: AndroidWorkspaceState, id: string, draft = false): AndroidWorkspaceState {
  const closedIndex = layout.panes.findIndex((pane) => pane.id === id);
  const closed = closedIndex >= 0 ? layout.panes[closedIndex] : undefined;
  return (!layout.quadLayout && !draft) || !closed
    ? layout
    : applyCloseQuadPlan(layout, closed, closedIndex, draft);
}

function rebuildSplitTree(
  next: AndroidWorkspaceState,
  previousTree?: SplitTreeNode<AndroidWorkspaceTab>,
): AndroidWorkspaceState {
  const initialTree = next.splitTree ?? previousTree;
  const initialLeaves = initialTree ? listSplitTreeLeaves(initialTree) : [];
  const nextPaneIds = new Set(next.panes.map((pane) => pane.id));
  const prunedTree = initialLeaves.reduce<SplitTreeNode<AndroidWorkspaceTab> | undefined>((acc, leaf) => {
    const shouldClose = Boolean(acc) && !nextPaneIds.has(leaf.pane.id);
    const closed = shouldClose
      ? closeSplitTreePane({ tree: acc!, activePaneId: next.activePaneId }, leaf.pane.id)
      : null;
    return closed ? (closed.tree === acc ? undefined : closed.tree) : acc;
  }, initialTree);
  const seededTree: SplitTreeNode<AndroidWorkspaceTab> = prunedTree
    ?? { id: `leaf-${next.panes[0]!.id}`, type: 'leaf', pane: next.panes[0]! };
  const tree = next.panes.reduce<SplitTreeNode<AndroidWorkspaceTab>>((acc, pane) => {
    const leaves = listSplitTreeLeaves(acc);
    const exists = leaves.some((leaf) => leaf.pane.id === pane.id);
    const target: SplitTreeLeafNode<AndroidWorkspaceTab> = leaves.at(-1)!;
    return exists
      ? acc
      : splitTreePane({ tree: acc, activePaneId: next.activePaneId }, target.pane.id, 'right',
        pane.tabs[0] ?? null, pane.id).tree;
  }, seededTree);
  const project = (node: SplitTreeNode<AndroidWorkspaceTab>): SplitTreeNode<AndroidWorkspaceTab> => {
    const pane = node.type === 'leaf'
      ? next.panes.find((candidate) => candidate.id === node.pane.id) ?? failMissingPane(node.pane.id)
      : null;
    return node.type === 'leaf'
      ? { ...node, pane: pane! }
      : { ...node, first: project(node.first), second: project(node.second) };
  };
  const splitTree = project(tree);
  return {
    ...next,
    splitTree,
    panes: listSplitTreeLeaves(splitTree).map(({ pane }) => ({
      ...pane,
      size: next.panes.find((p) => p.id === pane.id)!.size,
    })),
  };
}

/** Existing flat consumers are a projection of the same owner's tree leaves. */
export function reconcileWorkspaceSplitTree(
  next: AndroidWorkspaceState,
  previousTree?: SplitTreeNode<AndroidWorkspaceTab>,
): AndroidWorkspaceState {
  void (!next.panes.length && failEmptyWorkspaceTree());
  // Quad slots are stable. The primary position follows activePaneId without
  // mutating the slots or manufacturing draggable split edges.
  return next.quadLayout ? setQuadLayout(next, next.quadLayout) : rebuildSplitTree(next, previousTree);
}
