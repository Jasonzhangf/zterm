// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useWorkspaceEditor } from './useWorkspaceEditor';
import { closeQuadPane, setQuadLayout } from '../lib/workspace-split-tree';
import type { WorkspaceBookPage } from '../lib/types';
const page: WorkspaceBookPage = { id: 'one', title: 'work', layout: { activePaneId: 'A',
  panes: [{ id: 'A', size: 1, activeTabId: 'a', tabs: [{ id: 'a', sessionId: 'a',
    content: { kind: 'stream', connectionRef: 'one', targetRef: 'app1' } }] }] } };

it.each(['existing', 'new'])('loads a saved grid with one action into the %s tab only', async mode => {
  const commit = vi.fn();
  const { result } = renderHook(() => useWorkspaceEditor(page, commit));
  const send = (...args: Parameters<typeof result.current.send>) => act(() => result.current.send(...args));
  const grid = setQuadLayout(page.layout, 'left');
  const last = grid.panes[3]!;
  last.tabs = [{ id: 'v', sessionId: 'v', content: { kind: 'stream', connectionRef: 'one', targetRef: 'app4' } }];
  last.activeTabId = 'v';
  grid.activePaneId = last.id;
  send('edit', mode === 'new' ? { page: { ...page, id: 'new' } } : {});
  send('load', { layout: grid });
  const attempt = result.current.editor!.attempt!.id;
  expect(commit).not.toHaveBeenCalled();
  send('prepared', { attempt, group: 'A', control: { commit: async () => {}, cancel: async () => {} } });
  send('ready', { attempt, group: 'A' });
  await act(async () => {});
  expect(commit).toHaveBeenCalledOnce();
  expect(commit).toHaveBeenCalledWith(grid, mode === 'new' ? 'new' : undefined);
  expect(page.layout.panes).toHaveLength(1);
});

it('loads a saved single-screen draft without turning the unused slots into a split', () => {
  const commit = vi.fn();
  const { result } = renderHook(() => useWorkspaceEditor(page, commit));
  act(() => result.current.send('edit'));
  const saved = result.current.editor!.layout;
  expect(saved.panes).toHaveLength(4);
  act(() => result.current.send('load', { layout: saved }));
  expect(commit.mock.calls[0][0].panes).toHaveLength(1);
  expect(commit.mock.calls[0][0].quadLayout).toBeUndefined();
});

it('commits a four-window layout with a browser from one host acknowledgement', async () => {
  const commit = vi.fn();
  const { result } = renderHook(() => useWorkspaceEditor(page, commit));
  const send = (...args: Parameters<typeof result.current.send>) => act(() => result.current.send(...args));
  send('edit');
  const panes = result.current.editor!.layout.panes;
  for (const pane of panes.slice(1)) {
    send('choose', { pane: pane.id });
    send('bind', { content: { kind: pane === panes[1] ? 'host-browser' : 'stream', connectionRef: 'one', targetRef: pane.id } });
  }
  send('apply');
  const attempt = result.current.editor!.attempt!.id;
  expect([...result.current.editor!.attempt!.pending]).toEqual(['A']);
  const control = { commit: vi.fn(async () => {}), cancel: vi.fn(async () => {}) };
  send('prepared', { attempt, group: 'A', control });
  expect(control.commit).not.toHaveBeenCalled();
  send('ready', { attempt, group: 'A' });
  await act(async () => {});
  expect(control.commit).toHaveBeenCalledOnce();
  expect(commit).toHaveBeenCalledOnce();
});

function prepare() {
  const commit = vi.fn();
  const { result } = renderHook(() => useWorkspaceEditor(page, commit));
  const send = (...args: Parameters<typeof result.current.send>) => act(() => result.current.send(...args));
  send('edit');
  const pane = result.current.editor!.layout.panes[3]!.id;
  send('choose', { pane });
  send('bind', { content: { kind: 'stream', connectionRef: 'two', targetRef: 'app2' } });
  send('apply');
  const attempt = result.current.editor!.attempt!.id;
  const control = { commit: vi.fn(async () => {}), cancel: vi.fn(async () => {}) };
  for (const group of [pane, 'A']) send('prepared', { attempt, group, control });
  return { send, result, commit, attempt, pane, control };
}
it('waits for both hosts, ignores duplicate readiness and promotes the same attempt', async () => {
  const { send, result, commit, attempt, pane } = prepare();
  send('ready', { attempt, group: pane });
  send('ready', { attempt, group: pane });
  expect(commit).not.toHaveBeenCalled();
  send('ready', { attempt, group: 'A' });
  expect(commit).not.toHaveBeenCalled();
  await act(async () => {});
  expect(commit).toHaveBeenCalledOnce();
  expect(commit.mock.calls[0][0].activePaneId).toBe('A');
  expect(commit.mock.calls[0][0].panes[3].id).toBe(pane);
  expect(result.current.liveKey).toBe(attempt);
  expect(result.current.editor).toBeUndefined();
});
it.each(['back','failed'] as const)('preserves live page and discards previous callbacks after %s', async event => {
  const { send, result, commit, attempt, pane, control } = prepare();
  send('ready', { attempt, group: 'A' });
  send(event, { attempt });
  send('ready', { attempt, group: pane });
  expect(control.commit).not.toHaveBeenCalled();
  await act(async () => {});
  expect(control.cancel).toHaveBeenCalledTimes(2);
  expect(result.current.editor!.layout.panes[3].id).toBe(pane);
  send('apply');
  send('ready', { attempt, group: 'A' });
  send('ready', { attempt, group: pane });
  send('failed', { attempt, error: 'late' });
  expect(result.current.editor!.attempt!.pending.size).toBe(2);
  send('back');
  await act(async () => {});
  send('back');
  expect(commit).not.toHaveBeenCalled();
  expect(result.current.editor).toBeUndefined();
  expect(page.layout.panes).toHaveLength(1);
});
it('keeps the old layout until a changed group from a close has been confirmed', () => {
  const commit = vi.fn();
  const { result } = renderHook(() => useWorkspaceEditor(page, commit));
  const changed = structuredClone(page.layout);
  changed.panes[0]!.tabs[0]!.content = { kind: 'stream', connectionRef: 'one', targetRef: 'app2' };
  act(() => result.current.changeLayout(changed));
  expect(commit).not.toHaveBeenCalled();
  expect(result.current.editor?.attempt?.pending.has('A')).toBe(true);
});
it('reports partial host commit without adopting an unconfirmed layout', async () => {
  const { send, commit, result, control, attempt, pane } = prepare();
  control.commit.mockRejectedValueOnce(new Error('拒绝布局'));
  send('ready', { attempt, group: 'A' });
  send('ready', { attempt, group: pane });
  await act(async () => {});
  expect(commit).not.toHaveBeenCalled();
  expect(result.current.editor?.error).toContain('部分主机已提交');
});

it.each([1, 2])('requires confirmation after closing the focused terminal with %i streams left', count => {
  const terminal = { id: 'T', size: 1, activeTabId: 's', tabs: [{ id: 's', sessionId: 's' }] };
  const streams = Array.from({ length: count }, (_, i) => ({
    id: 'v' + i, size: 1, activeTabId: 'v', tabs: [{ id: 'v', sessionId: 'v',
      content: { kind: 'stream' as const, connectionRef: 'one', targetRef: 'app' + i } }],
  }));
  const layout = setQuadLayout({ panes: [terminal, ...streams], activePaneId: 'T' }, 'left');
  const commit = vi.fn();
  const { result } = renderHook(() => useWorkspaceEditor({ ...page, layout }, commit));
  act(() => result.current.changeLayout(closeQuadPane(layout, 'T')));
  expect(commit).not.toHaveBeenCalled();
  const draft = result.current.editor!.layout;
  expect(draft.panes).toHaveLength(4);
  if (count === 2) {
    expect(draft.activePaneId).toBe('T');
    act(() => result.current.send('apply'));
    expect(commit).not.toHaveBeenCalled();
    act(() => result.current.send('change', { layout: { ...draft, activePaneId: 'v1' } }));
  }
  act(() => result.current.send('apply'));
  const applied = result.current.editor?.attempt?.layout ?? commit.mock.calls[0][0];
  expect(applied.activePaneId).toBe('v' + (count - 1));
  expect(applied.panes).toHaveLength(count === 1 ? 1 : 4);
});

it('blocks native callbacks while editing and rejects the previous terminal after focus changes', () => {
  const terminal = (id: string) => ({ id, size: 1, activeTabId: id, tabs: [{ id, sessionId: id }] });
  const layout = setQuadLayout({ panes: [terminal('T'), terminal('U')], activePaneId: 'T' }, 'left');
  const { result, rerender } = renderHook((activePaneId: string) =>
    useWorkspaceEditor({ ...page, layout: { ...layout, activePaneId } }, vi.fn()), { initialProps: 'T' });
  const target = result.current.terminalTarget;
  expect(target()).toBe('T');
  act(() => result.current.send('edit'));
  expect(target('T')).toBeUndefined();
  act(() => result.current.send('back'));
  expect(target('T')).toBe('T');
  rerender('U');
  expect(target('T')).toBeUndefined();
  expect(result.current.terminalTarget()).toBe('U');
});

it('explains back while a host acknowledgement is outstanding', async () => {
  const { send, commit, result, control, attempt, pane } = prepare();
  let release!: () => void;
  control.commit.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
  send('ready', { attempt, group: 'A' });
  send('ready', { attempt, group: pane });
  send('back');
  expect(result.current.editor?.notice).toContain('无法撤销');
  expect(control.cancel).not.toHaveBeenCalled();
  expect(commit).not.toHaveBeenCalled();
  await act(async () => release());
  expect(commit).toHaveBeenCalledOnce();
});
