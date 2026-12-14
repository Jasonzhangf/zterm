import { expect, it } from 'vitest';
import type { AndroidWorkspacePane, AndroidWorkspaceState } from './types';
import { workspaceComposition } from './workspace-composition';

function pane(id: string, targetRef?: string, connectionRef = 'mac', kind: 'stream' | 'host-browser' = 'stream'): AndroidWorkspacePane {
  return { id, size: 0.25, activeTabId: id, tabs: [{ id, sessionId: id,
    content: targetRef ? { kind, connectionRef, targetRef } : undefined }] };
}
const a = pane('a', 'one');
const b = pane('b');
const c = { ...pane('c'), tabs: [], activeTabId: '' };
const d = pane('d', 'two');
const layout: AndroidWorkspaceState = { activePaneId: 'd', quadLayout: 'left', panes: [a, b, c, d] };

it('groups active remote windows by host without renumbering gaps or counting background tabs', () => {
  const hidden = { ...b, tabs: [...b.tabs, ...a.tabs] };
  expect(workspaceComposition({ ...layout, panes: [a, hidden, c, d] }).groups).toEqual([
    { id: 'a', primary: 'd', members: [
      { paneId: 'a', slot: 1, targetRef: 'one', kind: 'stream' }, { paneId: 'd', slot: 4, targetRef: 'two', kind: 'stream' },
    ] },
  ]);
});

it('groups an exact host browser with applications, retaining gaps, remote hosts and non-quad boundaries', () => {
  const panes = [a, pane('b', 'one', 'other'), pane('c', 'three', 'mac', 'host-browser'), d];
  expect(workspaceComposition({ ...layout, panes }).groups.map(g => [g.id, g.primary])).toEqual([
    ['a', 'd'], ['b', 'b'],
  ]);
  const browser = workspaceComposition({ ...layout, panes, activePaneId: 'c' });
  expect(browser.signature).toBe(workspaceComposition({ ...layout, panes }).signature);
  expect(browser.groups[0]).toEqual({ id: 'a', primary: 'c', members: [
    { paneId: 'a', slot: 1, targetRef: 'one', kind: 'stream' },
    { paneId: 'c', slot: 3, targetRef: 'three', kind: 'host-browser' },
    { paneId: 'd', slot: 4, targetRef: 'two', kind: 'stream' },
  ] });
  expect(workspaceComposition({ ...layout, panes: [a, pane('c', 'one', 'mac', 'host-browser')] }).error).toMatch(/1.*2/);
  expect(workspaceComposition({ ...layout, panes, quadLayout: undefined }).groups.map(g => g.id)).toEqual(['a', 'b', 'c', 'd']);
});

it('rejects a repeated host target with both slots and no executable group', () => {
  const result = workspaceComposition({ ...layout, panes: [a, b, c, pane('d', 'one')] });
  expect(result.groups).toEqual([]);
  expect(result.error).toMatch(/1.*4/);
});

it('keeps display-only changes out of the remote signature', () => {
  const { signature } = workspaceComposition(layout);
  const renamed = { ...a, tabs: [{ id: 'a', sessionId: 'new', content: { kind: 'stream' as const,
    connectionRef: 'mac', targetRef: 'one', title: 'renamed' } }] };
  const moved = workspaceComposition({ ...layout, activePaneId: 'b', quadLayout: 'bottom', panes: [renamed, b, c, d] });
  expect(moved.signature).toBe(signature);
  expect(moved.groups[0]?.primary).toBe('a');
  const solo = { ...layout, panes: [a, b, c], activePaneId: 'a' };
  expect(workspaceComposition(solo).signature).toBe(workspaceComposition({ ...solo, quadLayout: undefined }).signature);
  expect(workspaceComposition({ ...layout, quadLayout: undefined }).signature).not.toBe(signature);
  for (const panes of [[a, b, d, c], [a, b, c], [a, b, c, pane('e', 'two')], [a, b, c, pane('d', 'new')],
    [a, b, c, pane('d', 'two', 'other')], [a, b, c, pane('d', 'two', 'mac', 'host-browser')]]) {
    expect(workspaceComposition({ ...layout, panes }).signature).not.toBe(signature);
  }
});
