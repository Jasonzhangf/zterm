// @policy-table
import { decideWorkspaceRange } from '@zterm/shared/workspace/workspace-policy-wasm';
import { closeSplitTreePane, distributeEvenPaneSizes, listSplitTreeLeaves, splitTreePane, type SplitTreeNode, type SplitTreeWorkspace, type SplitTreeLeafNode } from '@zterm/shared';
import type { AndroidWorkspaceState, AndroidWorkspaceTab } from './types';

export const MIN_QUAD_PANES = 2;
export const QUAD_PANE_COUNT = 4;
export const MAX_QUAD_PANES = 16;

function compactOccupiedPanes(panes: AndroidWorkspaceState['panes'], preferredActivePaneId: string) {
  const occupied = panes.filter((pane) => pane.tabs.length > 0);
  return occupied.length > 0
    ? {
      panes: occupied,
      activePaneId: occupied.some((pane) => pane.id === preferredActivePaneId)
        ? preferredActivePaneId
        : occupied[0]!.id,
    }
    : (() => {
      const single = panes.find((pane) => pane.id === preferredActivePaneId) ?? panes[0]!;
      return { panes: [single], activePaneId: single.id };
    })();
}

export function setQuadLayout(
  layout: AndroidWorkspaceState, mode: NonNullable<AndroidWorkspaceState['quadLayout']>,
): AndroidWorkspaceState {
  !layout.panes.length || layout.panes.length > MAX_QUAD_PANES
    ? (() => {
      throw new Error(`多格布局仅支持 1 至 ${MAX_QUAD_PANES} 个面板`);
    })()
    : undefined;
  const compacted = compactOccupiedPanes(layout.panes, layout.activePaneId);
  return layout.quadLayout === mode
    && compacted.panes.length === layout.panes.length
    && compacted.activePaneId === layout.activePaneId
    ? layout
    : {
      quadLayout: mode,
      ...(layout.quadFlip ? { quadFlip: true } : {}),
      panes: distributeEvenPaneSizes(compacted.panes),
      activePaneId: compacted.activePaneId,
    };
}

// @table:decisions object=QuadPane module=workspace_split_tree
const CLOSE_QUAD_ROWS = [
  { minRemaining: 0, maxRemaining: 0, op: 'empty' },
  { minRemaining: 1, maxRemaining: 1, op: 'maximize' },
  { minRemaining: 2, maxRemaining: MAX_QUAD_PANES, op: 'retain-grid' },
] as const;

export function closeQuadPane(layout: AndroidWorkspaceState, id: string, draft = false): AndroidWorkspaceState {
  const closedIndex = layout.panes.findIndex((pane) => pane.id === id);
  const closed = closedIndex >= 0 ? layout.panes[closedIndex] : undefined;
  return (!layout.quadLayout && !draft) || !closed ? layout : (() => {
    const remaining = layout.panes.filter((pane) => pane.id !== id && pane.tabs.length > 0);
    const plan = decideWorkspaceRange(CLOSE_QUAD_ROWS, {}, remaining.length, 'minRemaining', 'maxRemaining');
    const nextActiveId = (list: AndroidWorkspaceState['panes']) =>
      list.some((pane) => pane.id === layout.activePaneId)
        ? layout.activePaneId
        : list[Math.min(closedIndex, list.length - 1)]!.id;
    return plan.op === 'empty'
      ? (() => {
        const emptyPane = { id: closed!.id, size: 1, tabs: [], activeTabId: '' };
        return draft
          ? { ...layout, panes: [emptyPane], activePaneId: emptyPane.id }
          : { panes: [emptyPane], activePaneId: emptyPane.id };
      })()
      : plan.op === 'maximize'
        ? (() => {
          const [only] = remaining;
          return draft
            ? { ...layout, panes: [{ ...only!, size: 1 }], activePaneId: only!.id }
            : { panes: [{ ...only!, size: 1 }], activePaneId: only!.id };
        })()
        : {
          ...layout,
          panes: distributeEvenPaneSizes(remaining),
          activePaneId: nextActiveId(remaining),
        };
  })();
}

/** Existing flat consumers are a projection of the same owner's tree leaves. */
export function reconcileWorkspaceSplitTree(
  next: AndroidWorkspaceState,
  previousTree?: SplitTreeNode<AndroidWorkspaceTab>,
): AndroidWorkspaceState {
  !next.panes.length
    ? (() => {
      throw new Error('workspace tree requires at least one pane');
    })()
    : undefined;
  // Quad slots are stable. The primary position follows activePaneId without
  // mutating the slots or manufacturing draggable split edges.
  return next.quadLayout ? setQuadLayout(next, next.quadLayout) : (() => {
    let tree = next.splitTree ?? previousTree;
    const initialLeaves = tree ? listSplitTreeLeaves(tree) : [];
    for (const leaf of initialLeaves) tree && !next.panes.some((pane) => pane.id === leaf.pane.id)
        ? (() => {
          const closed: SplitTreeWorkspace<AndroidWorkspaceTab> = closeSplitTreePane(
            { tree: tree!, activePaneId: next.activePaneId },
            leaf.pane.id,
          );
          tree = closed.tree === tree ? undefined : closed.tree;
        })()
        : undefined;
    tree = tree ?? { id: `leaf-${next.panes[0].id}`, type: 'leaf', pane: next.panes[0] };
    for (const pane of next.panes) listSplitTreeLeaves(tree).some((leaf) => leaf.pane.id === pane.id)
        ? undefined
        : (() => {
          const target: SplitTreeLeafNode<AndroidWorkspaceTab> = listSplitTreeLeaves(tree!).at(-1)!;
          tree = splitTreePane({ tree: tree!, activePaneId: next.activePaneId }, target.pane.id, 'right',
            pane.tabs[0] ?? null, pane.id).tree;
        })();
    const project = (node: SplitTreeNode<AndroidWorkspaceTab>): SplitTreeNode<AndroidWorkspaceTab> => node.type === 'leaf' ? (() => {
        const pane = next.panes.find((candidate) => candidate.id === node.pane.id);
        return pane ? { ...node, pane } : (() => {
          throw new Error(`workspace tree references missing pane ${node.pane.id}`);
        })();
      })() : { ...node, first: project(node.first), second: project(node.second) };
    const splitTree = project(tree);
    return {
      ...next,
      splitTree,
      panes: listSplitTreeLeaves(splitTree).map(({ pane }) => ({
        ...pane,
        size: next.panes.find((p) => p.id === pane.id)!.size,
      })),
    };
  })();
}
