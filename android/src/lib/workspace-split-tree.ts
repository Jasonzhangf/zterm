import { closeSplitTreePane, listSplitTreeLeaves, splitTreePane, type SplitTreeNode, type SplitTreeWorkspace, type SplitTreeLeafNode } from '@zterm/shared';
import type { AndroidWorkspaceState, AndroidWorkspaceTab } from './types';

/** Existing flat consumers are a projection of the same owner's tree leaves. */
export function reconcileWorkspaceSplitTree(
  next: AndroidWorkspaceState,
  previousTree?: SplitTreeNode<AndroidWorkspaceTab>,
): AndroidWorkspaceState {
  if (!next.panes.length) throw new Error('workspace tree requires at least one pane');
  let tree = next.splitTree ?? previousTree;
  if (tree) {
    for (const leaf of listSplitTreeLeaves(tree)) {
      if (!next.panes.some((pane) => pane.id === leaf.pane.id)) {
        const closed: SplitTreeWorkspace<AndroidWorkspaceTab> = closeSplitTreePane({ tree, activePaneId: next.activePaneId }, leaf.pane.id);
        if (closed.tree === tree) tree = undefined;
        else tree = closed.tree;
        if (!tree) break;
      }
    }
  }
  if (!tree) tree = { id: `leaf-${next.panes[0].id}`, type: 'leaf', pane: next.panes[0] };
  for (const pane of next.panes) {
    if (listSplitTreeLeaves(tree).some((leaf) => leaf.pane.id === pane.id)) continue;
    const target: SplitTreeLeafNode<AndroidWorkspaceTab> = listSplitTreeLeaves(tree).at(-1)!;
    const structuralTab = pane.tabs[0] ?? next.panes.flatMap((candidate) => candidate.tabs)[0];
    if (!structuralTab) throw new Error('Cannot expand workspace tree without an attached session');
    tree = splitTreePane({ tree, activePaneId: next.activePaneId }, target.pane.id, 'right',
      structuralTab, pane.id).tree;
  }
  const project = (node: SplitTreeNode<AndroidWorkspaceTab>): SplitTreeNode<AndroidWorkspaceTab> => {
    if (node.type === 'leaf') {
      const pane = next.panes.find((candidate) => candidate.id === node.pane.id);
      if (!pane) throw new Error(`workspace tree references missing pane ${node.pane.id}`);
      return { ...node, pane };
    }
    return { ...node, first: project(node.first), second: project(node.second) };
  };
  const splitTree = project(tree);
  return { ...next, splitTree, panes: listSplitTreeLeaves(splitTree).map(({ pane }) => ({ ...pane, size: next.panes.find((p) => p.id === pane.id)!.size })) };
}
