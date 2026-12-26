// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useWorkspaceEditor } from './useWorkspaceEditor';
import { closeQuadPane, setQuadLayout } from '../lib/workspace-split-tree';
import type { WorkspaceBookPage, WorkspaceContent } from '../lib/types';
const page: WorkspaceBookPage = { id: 'one', title: 'work', layout: { activePaneId: 'A',
  panes: [{ id: 'A', size: 1, activeTabId: 'a', tabs: [{ id: 'a', sessionId: 'a',
    content: { kind: 'stream', connectionRef: 'one', targetRef: 'app1' } }] }] } };

const windowTarget = { kind: 'stream' as const, connectionRef: 'one', targetRef: 'app-window:11:1',
  appBundleId: 'org.editor', ownerName: 'Editor', title: 'Before' };

function editWindows(...windows: WorkspaceContent[]) {
  const layout = setQuadLayout({ activePaneId: 'A', panes: [
    ...page.layout.panes, ...windows.map((content, index) => ({
      id: 'slot' + index, size: 1, activeTabId: 'active',
      tabs: [{ id: 'hidden', sessionId: 'hidden' }, { id: 'active', sessionId: 'saved', content }],
    })),
  ] }, 'left');
  const commit = vi.fn();
  const { result } = renderHook(() => useWorkspaceEditor({ ...page, layout }, commit));
  const send = (...args: Parameters<typeof result.current.send>) => act(() => result.current.send(...args));
  return { layout, commit, result, send };
}

it.each(['apply', 'back'] as const)('refreshes the exact sibling in place and preserves the edited pane on %s', event => {
  const target = { ...windowTarget, targetRef: 'app-window:22:2' };
  const { layout, commit, result, send } = editWindows(windowTarget, target);
  const original = structuredClone(layout);
  const content = { ...target, title: 'After' };
  send('choose', { pane: 'A' });
  send('bind', { content, catalog: [content] });
  const draft = result.current.editor!.layout;
  expect(result.current.editor!.pane).toBeUndefined();
  expect(draft.activePaneId).toBe('slot1');
  expect(draft.panes.slice(0, 2)).toEqual(original.panes.slice(0, 2));
  expect(draft.panes[2]!.tabs).toEqual([original.panes[2]!.tabs[0], { id: 'active', sessionId: 'saved', content }]);
  expect(commit).not.toHaveBeenCalled();
  send(event);
  expect(result.current.editor).toBeUndefined();
  if (event === 'apply') expect(commit).toHaveBeenCalledWith(draft, undefined);
  else expect(commit).not.toHaveBeenCalled();
  expect(layout).toEqual(original);
});

it.each(['apply', 'back'] as const)('refreshes a reopened app only in its missing slot and handles %s', async event => {
  const saved = event === 'apply' ? { ...windowTarget, title: 'Old doc' } : { ...windowTarget, appBundleId: undefined };
  const { layout, commit, result, send } = editWindows(saved);
  const original = structuredClone(layout);
  const content = { ...windowTarget, targetRef: 'app-window:22:2', title: 'After' };
  send('choose', { pane: 'A' });
  send('bind', { content, catalog: [content] });
  send('apply');
  const attempt = result.current.editor!.attempt!;
  expect(commit).not.toHaveBeenCalled();
  expect(attempt.layout.activePaneId).toBe('slot0');
  expect(attempt.layout.panes[0]).toEqual(original.panes[0]);
  expect(attempt.layout.panes[1]!.tabs[1]!.content).toEqual(content);
  const control = { commit: vi.fn(async () => {}), cancel: vi.fn(async () => {}) };
  send('prepared', { attempt: attempt.id, group: 'A', control });
  if (event === 'back') send('back');
  send('ready', { attempt: attempt.id, group: 'A' });
  await act(async () => {});
  if (event === 'apply') {
    expect(control.commit).toHaveBeenCalledOnce();
    expect(commit).toHaveBeenCalledWith(attempt.layout, undefined);
  } else {
    expect(control.cancel).toHaveBeenCalledOnce();
    expect(control.commit).not.toHaveBeenCalled();
    send('back');
    expect(result.current.editor).toBeUndefined();
    expect(commit).not.toHaveBeenCalled();
  }
  expect(layout).toEqual(original);
});

it.each([
  { name: 'another live window', selection: { targetRef: 'app-window:11:2' }, catalog: [windowTarget.targetRef, 'app-window:11:2'] },
  { name: 'an unknown catalog', selection: { targetRef: 'app-window:22:2' }, catalog: undefined },
  { name: 'a stale catalog', selection: { targetRef: 'app-window:22:2' }, catalog: ['app1'] },
  { name: 'a different host', selection: { connectionRef: 'two' }, catalog: [windowTarget.targetRef] },
  { name: 'a display', selection: { targetRef: 'app-window:0:display:1' }, catalog: ['app-window:0:display:1'] },
  { name: 'a conflicting bundle', selection: { targetRef: 'other', appBundleId: 'org.other', ownerName: 'Other' }, catalog: ['other'] },
])('binds $name to the requested pane without taking over the original window', ({ catalog, selection }) => {
  const { layout, result, send } = editWindows(windowTarget);
  const content = { ...windowTarget, ...selection };
  send('choose', { pane: 'A' });
  send('bind', { content, catalog: catalog?.map(targetRef => ({ ...content, targetRef })) });
  expect(result.current.editor!.layout.panes[0]!.tabs[0]!.content).toEqual(content);
  expect(result.current.editor!.layout.panes[1]).toEqual(layout.panes[1]);
});

it('keeps ambiguous old windows separate and appends a new window directly without empty slots', () => {
  const { layout, result, send } = editWindows(windowTarget, { ...windowTarget, targetRef: 'app-window:11:2' });
  const content = { ...windowTarget, targetRef: 'app-window:22:3' };
  send('choose', { pane: '__append__' });
  send('bind', { content, catalog: [content] });
  const draft = result.current.editor!.layout;
  expect(draft.panes.slice(0, 3).map((p) => ({ id: p.id, tabs: p.tabs }))).toEqual(
    layout.panes.slice(0, 3).map((p) => ({ id: p.id, tabs: p.tabs })),
  );
  expect(draft.panes[3]!.tabs[0]!.content).toEqual(content);
});

it('does not merge unrelated apps that both report an unknown bundle ID', () => {
  const saved = { ...windowTarget, appBundleId: 'unknown-app' };
  const { layout, result, send } = editWindows(saved);
  const content = { ...saved, targetRef: 'app-window:22:3', ownerName: 'Browser' };
  send('choose', { pane: 'A' });
  send('bind', { content, catalog: [content] });
  expect(result.current.editor!.layout.panes[1]).toEqual(layout.panes[1]);
  expect(result.current.editor!.layout.panes[0]!.tabs[0]!.content).toEqual(content);
});

it('prepares a new receiver when another application reused the same locator in the same slot', () => {
  const { result, send, commit } = editWindows(windowTarget);
  const content = { ...windowTarget, appBundleId: 'org.other', ownerName: 'Other' };
  send('choose', { pane: 'slot0' });
  send('bind', { content, catalog: [content] });
  send('apply');
  expect(result.current.editor!.attempt?.layout.panes[1].tabs[0].content).toEqual(content);
  expect(commit).not.toHaveBeenCalled();
});

it('preserves the saved app when its former window ID now belongs to another app', () => {
  const other = { ...windowTarget, ownerName: 'Other', appBundleId: 'org.other' };
  const reopened = { ...windowTarget, targetRef: 'app-window:44:8' };
  for (const content of [other, reopened]) {
    const { result, send } = editWindows(windowTarget);
    send('choose', { pane: 'A' });
    send('bind', { content, catalog: [other, reopened] });
    const draft = result.current.editor!.layout;
    const saved = draft.panes[1]!.tabs[1]!.content;
    expect(saved).toMatchObject({ appBundleId: 'org.editor' });
    if (content === reopened) {
      expect(saved).toEqual(reopened);
      expect(draft.activePaneId).toBe('slot0');
    } else {
      expect(saved).not.toMatchObject({ targetRef: other.targetRef });
      expect(draft.panes[0]!.tabs[0]!.content).toEqual(other);
    }
  }
});

it('finds an exact browser target in the current draft even without an application identity or catalog', () => {
  const { layout, result, send } = editWindows();
  const content = { kind: 'stream' as const, connectionRef: 'one', targetRef: 'browser' };
  send('choose', { pane: '__append__' });
  send('bind', { content });
  const appendedId = result.current.editor!.layout.panes[1]!.id;
  send('choose', { pane: 'A' });
  send('bind', { content: { ...content, kind: 'host-browser' } });
  send('apply');
  const applied = result.current.editor!.attempt!.layout;
  expect(applied.activePaneId).toBe(appendedId);
  expect(applied.panes[0]).toEqual({ ...layout.panes[0]!, size: 0.5 });
  expect(applied.panes[1]!.tabs[0]!.content).toEqual({ ...content, kind: 'host-browser' });
});

it.each(['existing', 'new'])('loads a saved grid with one action into the %s tab only', async mode => {
  const commit = vi.fn();
  const { result } = renderHook(() => useWorkspaceEditor(page, commit));
  const send = (...args: Parameters<typeof result.current.send>) => act(() => result.current.send(...args));
  const fourthPane = {
    id: 'pane-4',
    size: 0.5,
    activeTabId: 'v',
    tabs: [{ id: 'v', sessionId: 'v', content: { kind: 'stream' as const, connectionRef: 'one', targetRef: 'app4' } }],
  };
  const grid = { ...setQuadLayout({ ...page.layout, panes: [...page.layout.panes, fourthPane] }, 'left'), activePaneId: fourthPane.id };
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

it('loads a saved single-screen draft without turning unused slots into a split', () => {
  const commit = vi.fn();
  const { result } = renderHook(() => useWorkspaceEditor(page, commit));
  act(() => result.current.send('edit'));
  const saved = result.current.editor!.layout;
  expect(saved.panes).toHaveLength(1);
  act(() => result.current.send('load', { layout: saved }));
  expect(commit.mock.calls[0][0].panes).toHaveLength(1);
  expect(commit.mock.calls[0][0].quadLayout).toBeUndefined();
});

it('commits a four-window layout with a browser from one host acknowledgement', async () => {
  const commit = vi.fn();
  const { result } = renderHook(() => useWorkspaceEditor(page, commit));
  const send = (...args: Parameters<typeof result.current.send>) => act(() => result.current.send(...args));
  send('edit');
  for (let i = 1; i <= 3; i += 1) {
    send('choose', { pane: '__append__' });
    send('bind', { content: { kind: i === 1 ? 'host-browser' : 'stream', connectionRef: 'one', targetRef: `app-${i}` } });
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
  send('choose', { pane: 'A' });
  send('bind', { content: { kind: 'stream', connectionRef: 'one', targetRef: 'app1-next' } });
  send('choose', { pane: '__append__' });
  send('bind', { content: { kind: 'stream', connectionRef: 'two', targetRef: 'app2' } });
  const pane = result.current.editor!.layout.panes[1]!.id;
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
  expect(commit.mock.calls[0][0].panes[1].id).toBe(pane);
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
  expect(result.current.editor!.layout.panes[1].id).toBe(pane);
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

it.each([1, 2])('removes the closed focused terminal and promotes a neighbor with %i streams left', count => {
  const terminal = { id: 'T', size: 1, activeTabId: 's', tabs: [{ id: 's', sessionId: 's' }] };
  const streams = Array.from({ length: count }, (_, i) => ({
    id: 'v' + i, size: 1, activeTabId: 'v', tabs: [{ id: 'v', sessionId: 'v',
      content: { kind: 'stream' as const, connectionRef: 'one', targetRef: 'app' + i } }],
  }));
  const layout = setQuadLayout({ panes: [terminal, ...streams], activePaneId: 'T' }, 'left');
  const commit = vi.fn();
  const { result } = renderHook(() => useWorkspaceEditor({ ...page, layout }, commit));
  act(() => result.current.changeLayout(closeQuadPane(layout, 'T')));
  const applied = result.current.editor?.attempt?.layout ?? commit.mock.calls[0]?.[0] ?? result.current.editor!.layout;
  expect(applied.panes).toHaveLength(count);
  expect(applied.activePaneId).toBe('v0');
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

it('binds a 5th pane slot (第 5 格) in overview without throwing and applies cleanly', () => {
  const panes = [0, 1, 2, 3].map(i => ({
    id: 'p' + i,
    size: 0.25,
    activeTabId: 't' + i,
    tabs: [{ id: 't' + i, sessionId: 's' + i }],
  }));
  const empty5 = { id: 'p4', size: 0.2, activeTabId: '', tabs: [] };
  const layout5 = { quadLayout: 'bottom' as const, activePaneId: 'p0', panes: [...panes.map(p => ({ ...p, size: 0.2 })), empty5] };
  const commit = vi.fn();
  const { result } = renderHook(() => useWorkspaceEditor({ ...page, layout: panesToLayout(panes) }, commit));
  function panesToLayout(base: typeof panes) {
    return { quadLayout: 'bottom' as const, activePaneId: 'p0', panes: base };
  }
  act(() => result.current.send('choose', { page: { ...page, layout: layout5 }, pane: '__append__' }));
  act(() => result.current.send('bind', { content: { kind: 'tui', sessionId: 's4', connectionRef: 'hostA' } }));
  expect(result.current.editor?.pane).toBeUndefined();
  expect(result.current.editor?.layout.panes[4].tabs[0].sessionId).toBe('s4');
  act(() => result.current.send('apply'));
  expect(commit).toHaveBeenCalledOnce();
  expect(commit.mock.calls[0][0].panes).toHaveLength(5);
});

it('decouples an untouched remote virtual display on Machine B when merging/editing Machine A windows', async () => {
  const baseLayout = {
    quadLayout: 'bottom' as const,
    activePaneId: 'p5',
    panes: [
      {
        id: 'p1',
        size: 0.2,
        activeTabId: 't1',
        tabs: [{ id: 't1', sessionId: 't1', content: { kind: 'stream' as const, connectionRef: 'mac-studio', targetRef: 'app-window:1:10' } }],
      },
      {
        id: 'p2',
        size: 0.2,
        activeTabId: 't2',
        tabs: [{ id: 't2', sessionId: 't2', content: { kind: 'stream' as const, connectionRef: 'mac-studio', targetRef: 'app-window:2:20' } }],
      },
      {
        id: 'p3',
        size: 0.2,
        activeTabId: 't3',
        tabs: [],
      },
      {
        id: 'p4',
        size: 0.2,
        activeTabId: 't4',
        tabs: [],
      },
      {
        id: 'p5',
        size: 0.2,
        activeTabId: 't5',
        tabs: [{
          id: 't5',
          sessionId: 't5',
          content: {
            kind: 'stream' as const,
            connectionRef: 'jason-hw-desktop',
            targetRef: 'app-window:0:display:virtual:1280x800',
            streamIsolation: 'solo' as const,
          },
        }],
      },
    ],
  };
  const commit = vi.fn();
  const { result } = renderHook(() => useWorkspaceEditor({ ...page, layout: baseLayout }, commit));
  const initialLiveKey = result.current.liveKey;
  const send = (...args: Parameters<typeof result.current.send>) => act(() => result.current.send(...args));

  send('edit');
  send('choose', { pane: '__append__' });
  send('bind', { content: { kind: 'stream', connectionRef: 'mac-studio', targetRef: 'app-window:3:30' } });
  send('apply');

  const attempt = result.current.editor?.attempt;
  expect(attempt).toBeDefined();
  expect([...attempt!.pending]).toEqual(['p1']);
  expect([...attempt!.candidateGroupIds]).toEqual(['p1']);
  expect(attempt!.unchangedGroupCount).toBe(1);

  const controlA = { commit: vi.fn(async () => {}), cancel: vi.fn(async () => {}) };
  send('prepared', { attempt: attempt!.id, group: 'p1', control: controlA });
  send('ready', { attempt: attempt!.id, group: 'p1' });
  await act(async () => {});

  expect(controlA.commit).toHaveBeenCalledOnce();
  expect(commit).toHaveBeenCalledOnce();
  expect(result.current.liveKey).toBe(initialLiveKey);
  expect(result.current.groupRevisions['p1']).toBe(attempt!.id);
  expect(result.current.groupRevisions['p5']).toBeUndefined();
});

it('keeps only the primary error on withdraw even if host cancel rejects', async () => {
  const { send, result, control, attempt } = prepare();
  control.cancel.mockRejectedValueOnce(new Error('workspace_restore_failed'));
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    send('failed', { attempt, error: '无法打开所选来源。请刷新来源列表。' });
    await act(async () => {});
    expect(result.current.editor?.error).toBe('无法打开所选来源。请刷新来源列表。');
    expect(result.current.editor?.error).not.toContain('主机未确认撤销');
    expect(result.current.editor?.error).not.toContain('workspace_restore_failed');
  } finally {
    warnSpy.mockRestore();
  }
});

it('keeps untouched Host B solo virtual display reuse-live even when Host A pane insertion shifts Host B slot index', async () => {
  const hostBSoloPane = {
    id: 'p5',
    size: 0.25,
    activeTabId: 't5',
    tabs: [{
      id: 't5',
      sessionId: 't5',
      content: {
        kind: 'stream' as const,
        connectionRef: 'jason-hw-desktop',
        targetRef: 'app-window:0:display:virtual:1280x800',
        streamIsolation: 'solo' as const,
      },
    }],
  };
  const baseLayout = {
    quadLayout: 'bottom' as const,
    activePaneId: 'p5',
    panes: [
      {
        id: 'p1',
        size: 0.25,
        activeTabId: 't1',
        tabs: [{ id: 't1', sessionId: 't1', content: { kind: 'stream' as const, connectionRef: 'mac-studio', targetRef: 'app-window:1:10' } }],
      },
      {
        id: 'p2',
        size: 0.25,
        activeTabId: 't2',
        tabs: [{ id: 't2', sessionId: 't2', content: { kind: 'stream' as const, connectionRef: 'mac-studio', targetRef: 'app-window:2:20' } }],
      },
      {
        id: 'p3',
        size: 0.25,
        activeTabId: 't3',
        tabs: [],
      },
      hostBSoloPane,
    ],
  };
  const commit = vi.fn();
  const { result } = renderHook(() => useWorkspaceEditor({ ...page, layout: baseLayout }, commit));
  const initialLiveKey = result.current.liveKey;
  const send = (...args: Parameters<typeof result.current.send>) => act(() => result.current.send(...args));

  // Insert an extra empty pane before p5 so Host B shifts from slot 4 to slot 5 while binding p3 on Host A
  const shiftedLayout = {
    ...baseLayout,
    panes: [baseLayout.panes[0]!, baseLayout.panes[1]!, baseLayout.panes[2]!, { id: 'p-extra', size: 0.2, activeTabId: '', tabs: [] }, hostBSoloPane],
  };
  send('edit');
  send('change', { layout: shiftedLayout });
  send('choose', { pane: '__append__' });
  send('bind', { content: { kind: 'stream', connectionRef: 'mac-studio', targetRef: 'app-window:3:30' } });
  send('apply');

  const attempt = result.current.editor?.attempt;
  expect(attempt).toBeDefined();
  expect([...attempt!.pending]).toEqual(['p1']);
  expect([...attempt!.candidateGroupIds]).toEqual(['p1']);
  expect(attempt!.unchangedGroupCount).toBe(1);

  const controlA = { commit: vi.fn(async () => {}), cancel: vi.fn(async () => {}) };
  send('prepared', { attempt: attempt!.id, group: 'p1', control: controlA });
  send('ready', { attempt: attempt!.id, group: 'p1' });
  await act(async () => {});

  expect(controlA.commit).toHaveBeenCalledOnce();
  expect(commit).toHaveBeenCalledOnce();
  expect(result.current.liveKey).toBe(initialLiveKey);
  expect(result.current.groupRevisions['p1']).toBe(attempt!.id);
  expect(result.current.groupRevisions['p5']).toBeUndefined();
});

it('fills multiple empty slots in one bind-batch operation and supports direct autoApply', async () => {
  const commit = vi.fn();
  const emptyPage: WorkspaceBookPage = {
    id: 'home-empty',
    title: '空工作区',
    layout: setQuadLayout({ activePaneId: 'p1', panes: [{ id: 'p1', size: 1, activeTabId: '', tabs: [] }] }, 'bottom'),
  };
  const { result } = renderHook(() => useWorkspaceEditor(emptyPage, commit));
  const send = (...args: Parameters<typeof result.current.send>) => act(() => result.current.send(...args));

  send('choose', { pane: 'p1' });
  send('bind-batch', {
    contents: [
      { kind: 'tui', sessionId: 's1', connectionRef: 'host-a' },
      { kind: 'tui', sessionId: 's2', connectionRef: 'host-a' },
      { kind: 'tui', sessionId: 's3', connectionRef: 'host-a' },
    ],
    autoApply: false,
  });
  expect(result.current.editor?.pane).toBeUndefined();
  expect(result.current.editor?.layout.quadLayout).toBe('bottom');
  expect(result.current.editor?.layout.panes.filter((p) => p.tabs.length > 0)).toHaveLength(3);
  expect(commit).not.toHaveBeenCalled();

  send('choose', { pane: '__append__' });
  send('bind-batch', {
    contents: [{ kind: 'tui', sessionId: 's4', connectionRef: 'host-a' }],
    autoApply: true,
  });
  await act(async () => {});
  expect(commit).toHaveBeenCalledOnce();
  const committed = commit.mock.calls[0]![0];
  expect(committed.quadLayout).toBe('bottom');
  expect(committed.panes.filter((p: { tabs: unknown[] }) => p.tabs.length > 0)).toHaveLength(4);
});

it('loads and applies a layout directly from live state', () => {
  const commit = vi.fn();
  const { result } = renderHook(() => useWorkspaceEditor(page, commit));
  const tuiQuad = setQuadLayout({
    activePaneId: 't1',
    panes: [
      { id: 't1', size: 0.5, activeTabId: 'tab1', tabs: [{ id: 'tab1', sessionId: 'main', content: { kind: 'tui', sessionId: 'main', connectionRef: 'host-a' } }] },
      { id: 't2', size: 0.5, activeTabId: 'tab2', tabs: [{ id: 'tab2', sessionId: 'dev', content: { kind: 'tui', sessionId: 'dev', connectionRef: 'host-a' } }] },
    ],
  }, 'bottom');
  act(() => result.current.send('load', { page: { ...page, id: 'cloud-tab', title: 'Cloud' }, layout: tuiQuad }));
  expect(commit).toHaveBeenCalledOnce();
  expect(commit.mock.calls[0]![0].quadLayout).toBe('bottom');
  expect(commit.mock.calls[0]![1]).toBe('cloud-tab');
});

it('discards straight to live when backing out of add-pane picker, returns to overview for new-tab, and auto-applies single bind', () => {
  const commit = vi.fn();
  const { result } = renderHook(() => useWorkspaceEditor(page, commit));
  const send = (...args: Parameters<typeof result.current.send>) => act(() => result.current.send(...args));

  send('choose', { pane: '__append__', mode: 'add-pane' });
  expect(result.current.editor?.mode).toBe('add-pane');
  send('back');
  expect(result.current.editor).toBeUndefined();

  send('edit', { mode: 'new-tab' });
  send('choose', { pane: page.layout.activePaneId, mode: 'new-tab' });
  expect(result.current.editor?.pane).toBe(page.layout.activePaneId);
  send('back');
  expect(result.current.editor?.pane).toBeUndefined();
  expect(result.current.editor?.mode).toBe('new-tab');

  send('choose', { pane: page.layout.activePaneId, mode: 'new-tab' });
  send('bind', {
    content: { kind: 'tui', sessionId: 'single-tui', connectionRef: 'host-a' },
    autoApply: true,
  });
  expect(commit).toHaveBeenCalledOnce();
  expect(result.current.editor).toBeUndefined();
});

it('commits stream layout immediately without creating a candidate attempt or bumping liveKey when directCommit is true', () => {
  const commit = vi.fn();
  const { result } = renderHook(() => useWorkspaceEditor(page, commit, undefined, { directCommit: true }));
  const initialLiveKey = result.current.liveKey;
  const send = (...args: Parameters<typeof result.current.send>) => act(() => result.current.send(...args));

  send('choose', { pane: '__append__', mode: 'add-pane' });
  send('bind', {
    content: { kind: 'stream', connectionRef: 'host-a', targetRef: 'app-window:1:10', title: 'App' },
    autoApply: true,
  });

  expect(commit).toHaveBeenCalledOnce();
  expect(result.current.editor).toBeUndefined();
  expect(result.current.liveKey).toBe(initialLiveKey);
});
