import { describe, expect, it } from 'vitest';
import { closeQuadPane, reconcileWorkspaceSplitTree, setQuadLayout } from './workspace-split-tree';

const pane = (id: string) => ({ id, size: 1, activeTabId: id, tabs: [{ id, sessionId: id }] });

describe('quad layout', () => {
  it('switches the main slot and orientation without reassigning content or keeping dividers', () => {
    const initial = reconcileWorkspaceSplitTree({ panes: [pane('a'), pane('b')], activePaneId: 'b' });
    const left = setQuadLayout(initial, 'left');
    expect(left.panes).toHaveLength(4);
    expect(new Set(left.panes.map(item => item.id)).size).toBe(4);
    expect(left.activePaneId).toBe('b');
    expect(left.splitTree).toBeUndefined();
    const bottom = setQuadLayout({ ...left, activePaneId: 'a' }, 'bottom');
    expect(bottom.panes).toEqual(left.panes);
    expect(bottom.activePaneId).toBe('a');
    expect(bottom.quadLayout).toBe('bottom');
    expect(reconcileWorkspaceSplitTree(bottom, initial.splitTree)).toBe(bottom);
  });

  it('clears only the chosen pane and maximizes the final populated pane', () => {
    const quad = setQuadLayout({ panes: [pane('a'), pane('b'), pane('c')], activePaneId: 'b' }, 'left');
    const next = closeQuadPane(quad, 'b');
    expect(next.panes.map(p => p.activeTabId)).toEqual(['a', '', 'c', '']);
    // Keep the cleared slot unassigned until the user chooses the next focus.
    expect(next.activePaneId).toBe('b');
    expect(next.panes[1]?.id).toBe('b');
    expect(quad.panes[1]?.activeTabId).toBe('b');
    expect(closeQuadPane(next, 'a')).toEqual({ activePaneId: 'c', panes: [pane('c')] });
    expect(closeQuadPane(next, 'stale')).toBe(next);
  });

  it('can exit an unused split without closing its content', () => {
    const quad = setQuadLayout({ panes: [pane('kept')], activePaneId: 'kept' }, 'bottom');
    expect(closeQuadPane(quad, quad.panes[2]!.id)).toEqual({ activePaneId: 'kept', panes: [pane('kept')] });
    const empty = closeQuadPane(quad, 'kept');
    expect(empty.panes).toHaveLength(1);
    expect(empty.panes[0]?.tabs).toEqual([]);
    expect(empty.quadLayout).toBeUndefined();
  });
});
