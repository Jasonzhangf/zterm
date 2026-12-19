import { describe, expect, it } from 'vitest';
import {
  buildSplitTreeFromPanes,
  createSplitTreeWorkspace,
  closeSplitTreePane,
  listSplitTreePaneIds,
  moveTabBetweenTreePanes,
  resizeSplitTreeNode,
  splitTreePane,
  type SplitTreeLeafNode,
  type SplitTreeNode,
} from './split-tree-workspace';

function leafTab(id: string) {
  return { id: `tab-${id}` };
}

function findLeaf(tree: ReturnType<typeof createSplitTreeWorkspace<{ id: string }>>['tree'], paneId: string): SplitTreeLeafNode<{ id: string }> | null {
  if (tree.type === 'leaf') return tree.pane.id === paneId ? tree : null;
  return findLeaf(tree.first, paneId) ?? findLeaf(tree.second, paneId);
}

describe('split-tree workspace iTerm2 semantics', () => {
  it.each([3, 4])('migrates %i panes with equal widths and original identities', (count) => {
    const tabs = Array.from({ length: count }, (_, i) => leafTab(String(i)));
    const ids = tabs.map((_, i) => `pane-${i}`);
    const state = buildSplitTreeFromPanes(tabs, ids, (i) => tabs[i].id)!;
    const widths = (node: SplitTreeNode, width = 1): number[] => node.type === 'leaf'
      ? [width]
      : [...widths(node.first, width * node.ratio), ...widths(node.second, width * (1 - node.ratio))];
    for (const width of widths(state.tree)) expect(width).toBeCloseTo(1 / count);
    expect(listSplitTreePaneIds(state.tree)).toEqual(ids);
    expect(state.activePaneId).toBe(ids[0]);
    ids.forEach((id, i) => {
      expect(findLeaf(state.tree, id)?.pane.tabs[0]).toBe(tabs[i]);
      expect(findLeaf(state.tree, id)?.pane.activeTabId).toBe(tabs[i].id);
    });
  });

  it.each([[], ['a'], ['a', 'b', 'c'], ['a', ''], ['a', 'a']].map((ids) => ({ ids })))('rejects invalid pane mappings $ids without emitting fake leaves', ({ ids }) => {
    let calls = 0;
    expect(buildSplitTreeFromPanes([leafTab('a'), leafTab('b')], ids, () => { calls++; return ''; })).toBeNull();
    expect(calls).toBe(0);
  });

  it('preserves tabs, untouched branches and focus across consecutive split, resize and close', () => {
    const a = { ...leafTab('a'), draft: 'input', metadata: new Map([['key', 'value']]) };
    const b = { ...leafTab('b'), draft: '', metadata: new Map<string, string>() };
    const c = { ...leafTab('c'), draft: '', metadata: new Map<string, string>() };
    const initial = createSplitTreeWorkspace(a);
    const pair = splitTreePane(initial, initial.activePaneId, 'right', b, 'pane-b');
    if (pair.tree.type !== 'split') throw new Error('expected split');
    expect(pair.tree.first).toBe(initial.tree);
    const nested = splitTreePane(pair, 'pane-b', 'down', c, 'pane-c');
    if (nested.tree.type !== 'split' || nested.tree.second.type !== 'split') throw new Error('expected nested split');
    expect(nested.tree.first).toBe(pair.tree.first);
    expect(nested.tree.second.first).toBe(pair.tree.second);
    const resized = resizeSplitTreeNode(nested, nested.tree.second.id, 0.7);
    if (resized.tree.type !== 'split' || resized.tree.second.type !== 'split') throw new Error('expected nested split');
    expect(resized.tree.first).toBe(nested.tree.first);
    expect(resized.tree.second.first).toBe(nested.tree.second.first);
    expect(resized.tree.second.second).toBe(nested.tree.second.second);
    expect(nested.tree.second.ratio).toBe(0.5);
    expect(resized.activePaneId).toBe('pane-c');
    const closed = closeSplitTreePane(resized, 'pane-c', { fallbackPaneId: 'pane-b' });
    if (closed.tree.type !== 'split') throw new Error('expected split');
    expect(closed.tree.first).toBe(pair.tree.first);
    expect(closed.tree.second).toBe(pair.tree.second);
    expect(closed.activePaneId).toBe('pane-b');
    expect(findLeaf(closed.tree, initial.activePaneId)?.pane.tabs[0]).toBe(a);
    expect(findLeaf(closed.tree, 'pane-b')?.pane.tabs[0]).toBe(b);
    expect(closeSplitTreePane(closed, initial.activePaneId).tree).toBe(closed.tree.second);
    expect(closeSplitTreePane(closed, initial.activePaneId).activePaneId).toBe('pane-b');
    expect(splitTreePane(closed, 'missing', 'up', c)).toBe(closed);
    expect(resizeSplitTreeNode(closed, 'missing', 0.2)).toBe(closed);
    expect(resizeSplitTreeNode(closed, closed.tree.id, closed.tree.ratio)).toBe(closed);
    expect(closeSplitTreePane(closed, 'missing')).toBe(closed);
    expect(listSplitTreePaneIds(initial.tree)).toEqual([initial.activePaneId]);
    expect(a.metadata.get('key')).toBe('value');
  });

  it('splits active pane to the right as a row split node', () => {
    const initial = createSplitTreeWorkspace(leafTab('a'));
    const next = splitTreePane(initial, initial.activePaneId, 'right', leafTab('b'));
    expect(next.tree.type).toBe('split');
    if (next.tree.type !== 'split') return;
    expect(next.tree.direction).toBe('row');
    expect(next.tree.ratio).toBe(0.5);
    expect(next.activePaneId).not.toBe(initial.activePaneId);
    expect(listSplitTreePaneIds(next.tree)).toHaveLength(2);
  });

  it('splits active pane downward as a column split nested inside existing row', () => {
    let state = createSplitTreeWorkspace(leafTab('a'));
    state = splitTreePane(state, state.activePaneId, 'right', leafTab('b'));
    const leftPaneId = listSplitTreePaneIds(state.tree)[0];
    state = splitTreePane(state, leftPaneId, 'down', leafTab('c'));
    expect(state.tree.type).toBe('split');
    if (state.tree.type !== 'split') return;
    expect(state.tree.direction).toBe('row');
    expect(state.tree.first.type).toBe('split');
    if (state.tree.first.type !== 'split') return;
    expect(state.tree.first.direction).toBe('column');
    expect(listSplitTreePaneIds(state.tree)).toHaveLength(3);
  });

  it('resizes only the targeted split node ratio', () => {
    let state = createSplitTreeWorkspace(leafTab('a'));
    state = splitTreePane(state, state.activePaneId, 'right', leafTab('b'));
    const rootId = state.tree.id;
    const next = resizeSplitTreeNode(state, rootId, 0.72);
    expect(next.tree.type).toBe('split');
    if (next.tree.type !== 'split') return;
    expect(next.tree.ratio).toBe(0.72);
  });

  it('closes a leaf and collapses its parent split', () => {
    let state = createSplitTreeWorkspace(leafTab('a'));
    const firstPaneId = state.activePaneId;
    state = splitTreePane(state, firstPaneId, 'right', leafTab('b'));
    const secondPaneId = state.activePaneId;
    state = closeSplitTreePane(state, secondPaneId);
    expect(state.tree.type).toBe('leaf');
    expect(listSplitTreePaneIds(state.tree)).toEqual([firstPaneId]);
    expect(state.activePaneId).toBe(firstPaneId);
  });

  it('preserves pane tabs inside split tree leaves', () => {
    const initial = createSplitTreeWorkspace(leafTab('a'));
    const next = splitTreePane(initial, initial.activePaneId, 'down', leafTab('b'));
    const panes = listSplitTreePaneIds(next.tree);
    expect(findLeaf(next.tree, panes[0])?.pane.tabs[0]?.id).toBe('tab-a');
    expect(findLeaf(next.tree, panes[1])?.pane.tabs[0]?.id).toBe('tab-b');
  });

  it('moveTabBetweenTreePanes shares untouched branches and tab references without JSON cloning', () => {
    const tabA = { ...leafTab('a'), meta: new Map([['k', 'v']]) };
    const tabB = leafTab('b');
    const tabC = leafTab('c');
    let state = createSplitTreeWorkspace<{ id: string; meta?: Map<string, string> }>(tabA);
    state = splitTreePane(state, state.activePaneId, 'right', tabB, 'pane-b');
    state = splitTreePane(state, 'pane-b', 'down', tabC, 'pane-c');
    const origLeft = state.tree.type === 'split' ? state.tree.first : null;
    const origTabA = origLeft?.type === 'leaf' ? origLeft.pane.tabs[0] : null;
    const moved = moveTabBetweenTreePanes(state, 'pane-b', tabB.id, 'pane-c', () => 'empty-1');
    expect(moved.tree.type).toBe('split');
    if (moved.tree.type !== 'split') return;
    expect(moved.tree.first).toBe(origLeft);
    expect(origTabA).toBe(tabA);
    expect(findLeaf(moved.tree, 'pane-c')?.pane.tabs.map((t) => t.id)).toEqual(['tab-c', 'tab-b']);
    expect(findLeaf(moved.tree, 'pane-b')?.pane.tabs.map((t) => t.id)).toEqual(['empty-1']);
    expect(tabA.meta.get('k')).toBe('v');
  });
});
