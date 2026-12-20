import { describe, expect, it } from 'vitest';
import { closeQuadPane, reconcileWorkspaceSplitTree, setQuadLayout } from './workspace-split-tree';

const pane = (id: string) => ({ id, size: 1, activeTabId: id, tabs: [{ id, sessionId: id }] });

describe('quad layout', () => {
  it('switches the main slot and orientation without padding empty slots or keeping dividers', () => {
    const initial = reconcileWorkspaceSplitTree({ panes: [pane('a'), pane('b')], activePaneId: 'b' });
    const left = setQuadLayout(initial, 'left');
    expect(left.panes).toHaveLength(2);
    expect(left.panes.map(item => item.id)).toEqual(['a', 'b']);
    expect(left.activePaneId).toBe('b');
    expect(left.splitTree).toBeUndefined();
    const bottom = setQuadLayout({ ...left, activePaneId: 'a' }, 'bottom');
    expect(bottom.panes).toEqual(left.panes);
    expect(bottom.activePaneId).toBe('a');
    expect(bottom.quadLayout).toBe('bottom');
    expect(reconcileWorkspaceSplitTree(bottom, initial.splitTree)).toBe(bottom);
  });

  it('removes the closed slot together with its content and promotes a neighbor', () => {
    const quad = setQuadLayout({ panes: [pane('a'), pane('b'), pane('c')], activePaneId: 'b' }, 'left');
    const next = closeQuadPane(quad, 'b');
    expect(next.panes.map(p => p.activeTabId)).toEqual(['a', 'c']);
    expect(next.activePaneId).toBe('c');
    expect(quad.panes[1]?.activeTabId).toBe('b');
    expect(closeQuadPane(next, 'a')).toEqual({ activePaneId: 'c', panes: [pane('c')] });
    expect(closeQuadPane(next, 'stale')).toBe(next);
  });

  it('collapses to a single empty pane when closing the last slot', () => {
    const quad = setQuadLayout({ panes: [pane('kept')], activePaneId: 'kept' }, 'bottom');
    const empty = closeQuadPane(quad, 'kept');
    expect(empty.panes).toHaveLength(1);
    expect(empty.panes[0]?.tabs).toEqual([]);
    expect(empty.quadLayout).toBeUndefined();
  });
});
