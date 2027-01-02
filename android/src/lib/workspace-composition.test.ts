import { expect, it } from 'vitest';
import type { AndroidWorkspacePane, AndroidWorkspaceState, Host } from './types';
import { replaceHostGroupInWorkspaceLayout, syncHostGroupRemovalInWorkspaceLayout, workspaceComposition } from './workspace-composition';

function pane(id: string, targetRef?: string, connectionRef = 'mac', kind: 'stream' | 'host-browser' = 'stream'): AndroidWorkspacePane {
  return { id, size: 0.25, activeTabId: id, tabs: [{ id, sessionId: id,
    content: targetRef ? { kind, connectionRef, targetRef } : undefined }] };
}
const a = pane('a', 'one');
const b = pane('b');
const c = { ...pane('c'), tabs: [], activeTabId: '' };
const d = pane('d', 'two');
const layout: AndroidWorkspaceState = { activePaneId: 'd', quadLayout: 'left', panes: [a, b, c, d] };

it('groups active remote windows by host with stable canonical slots regardless of visual order or background tabs', () => {
  const hidden = { ...b, tabs: [...b.tabs, ...a.tabs] };
  expect(workspaceComposition({ ...layout, panes: [a, hidden, c, d] }).groups).toEqual([
    { id: 'a', primary: 'd', members: [
      { paneId: 'a', slot: 1, targetRef: 'one', kind: 'stream' }, { paneId: 'd', slot: 2, targetRef: 'two', kind: 'stream' },
    ] },
  ]);
});

it('groups an exact host browser with applications with stable canonical slots, remote hosts and non-quad boundaries', () => {
  const panes = [a, pane('b', 'one', 'other'), pane('c', 'three', 'mac', 'host-browser'), d];
  expect(workspaceComposition({ ...layout, panes }).groups.map(g => [g.id, g.primary])).toEqual([
    ['a', 'd'], ['b', 'b'],
  ]);
  const browser = workspaceComposition({ ...layout, panes, activePaneId: 'c' });
  expect(browser.signature).toBe(workspaceComposition({ ...layout, panes }).signature);
  expect(browser.groups[0]).toEqual({ id: 'a', primary: 'c', members: [
    { paneId: 'a', slot: 1, targetRef: 'one', kind: 'stream' },
    { paneId: 'c', slot: 2, targetRef: 'three', kind: 'host-browser' },
    { paneId: 'd', slot: 3, targetRef: 'two', kind: 'stream' },
  ] });
  expect(workspaceComposition({ ...layout, panes: [a, pane('c', 'one', 'mac', 'host-browser')] }).error).toMatch(/1.*2/);
  expect(workspaceComposition({ ...layout, panes, quadLayout: undefined }).groups.map(g => g.id)).toEqual(['a', 'b']);
});

it('rejects a repeated host target with both slots and no executable group', () => {
  const result = workspaceComposition({ ...layout, panes: [a, b, c, pane('d', 'one')] });
  expect(result.groups).toEqual([]);
  expect(result.error).toMatch(/1.*4/);
});

it('keeps display-only and visual reorder changes out of the remote signature', () => {
  const { signature, groupSignatures } = workspaceComposition(layout);
  const renamed = { ...a, tabs: [{ id: 'a', sessionId: 'new', content: { kind: 'stream' as const,
    connectionRef: 'mac', targetRef: 'one', title: 'renamed' } }] };
  const moved = workspaceComposition({ ...layout, activePaneId: 'b', quadLayout: 'bottom', panes: [renamed, b, c, d] });
  expect(moved.signature).toBe(signature);
  expect(moved.groups[0]?.primary).toBe('a');
  const reordered = workspaceComposition({ ...layout, panes: [d, b, c, a] });
  expect(reordered.groups[0]?.id).toBe('a');
  expect(reordered.signature).toBe(signature);
  expect(reordered.groupSignatures).toEqual(groupSignatures);
  const reorderedGaps = workspaceComposition({ ...layout, panes: [a, b, d, c] });
  expect(reorderedGaps.signature).toBe(signature);
  expect(reorderedGaps.groupSignatures).toEqual(groupSignatures);
  const solo = { ...layout, panes: [a, b, c], activePaneId: 'a' };
  expect(workspaceComposition(solo).signature).toBe(workspaceComposition({ ...solo, quadLayout: undefined }).signature);
  expect(workspaceComposition({ ...layout, quadLayout: undefined }).signature).toBe(signature);
  for (const panes of [[a, b, c], [a, b, c, pane('e', 'two')], [a, b, c, pane('d', 'new')],
    [a, b, c, pane('d', 'two', 'other')], [a, b, c, pane('d', 'two', 'mac', 'host-browser')]]) {
    expect(workspaceComposition({ ...layout, panes }).signature).not.toBe(signature);
  }
});

it('merges up to 5 same-host windows into one atlas group and caps >4 independent decoder groups', () => {
  const fivePanes = Array.from({ length: 5 }, (_, idx) => pane(`p${idx + 1}`, `target-${idx + 1}`));
  const fiveMerged = workspaceComposition({
    activePaneId: 'p5',
    quadLayout: 'bottom',
    panes: fivePanes,
  });
  expect(fiveMerged.error).toBeUndefined();
  expect(fiveMerged.groups).toHaveLength(1);
  expect(fiveMerged.groups[0]?.primary).toBe('p5');
  expect(fiveMerged.groups[0]?.members.map(m => [m.paneId, m.slot])).toEqual([
    ['p1', 1], ['p2', 2], ['p3', 3], ['p4', 4], ['p5', 5],
  ]);

  const tenPanes = Array.from({ length: 10 }, (_, idx) => pane(`p${idx + 1}`, `target-${idx + 1}`));
  const firstPool = workspaceComposition({
    activePaneId: 'p1',
    quadLayout: 'bottom',
    panes: tenPanes,
  });
  expect(firstPool.error).toBeUndefined();
  expect(firstPool.groups).toHaveLength(1);
  expect(firstPool.groups[0]?.primary).toBe('p1');
  expect(firstPool.groups[0]?.members.map(m => m.paneId)).toEqual(['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9']);
  expect(firstPool.groups[0]?.members.map(m => m.slot)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);

  const shiftedPool = workspaceComposition({
    activePaneId: 'p10',
    quadLayout: 'bottom',
    panes: tenPanes,
  });
  expect(shiftedPool.groups[0]?.primary).toBe('p10');
  expect(shiftedPool.groups[0]?.members.map(m => m.paneId)).toEqual(['p10', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9']);
  expect(shiftedPool.groups[0]?.members.map(m => m.slot)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  expect(shiftedPool.signature).not.toBe(firstPool.signature);

  const sixIndependentHosts = Array.from({ length: 6 }, (_, idx) => pane(`h${idx + 1}`, `target-${idx + 1}`, `host-${idx + 1}`));
  const independentPool = workspaceComposition({
    activePaneId: 'h5',
    quadLayout: 'bottom',
    panes: sixIndependentHosts,
  });
  expect(independentPool.groups).toHaveLength(4);
  expect(independentPool.groups.map(g => g.id)).toEqual(['h3', 'h4', 'h5', 'h6']);
});

it('unifies legacy IP and canonical host refs onto one atlas group when hosts are provided', () => {
  const hosts = [{
    id: 'relay-device:mac-studio:mac-studio',
    createdAt: 1,
    name: 'Mac Studio',
    bridgeHost: '192.168.0.3',
    bridgePort: 3333,
    daemonHostId: 'mac-studio',
    tailscaleHost: '100.66.1.82',
    sessionName: '',
    authType: 'password' as const,
    tags: [],
    pinned: false,
  }];
  const mixed = {
    activePaneId: 'p2',
    quadLayout: 'bottom' as const,
    panes: [
      pane('p1', 'app-1', 'relay-device:mac-studio:mac-studio'),
      pane('p2', 'app-2', '100.66.1.82'),
    ],
  };
  const grouped = workspaceComposition(mixed, hosts);
  expect(grouped.groups).toHaveLength(1);
  expect(grouped.groups[0]).toEqual({
    id: 'p1',
    primary: 'p2',
    members: [
      { paneId: 'p1', slot: 1, targetRef: 'app-1', kind: 'stream' },
      { paneId: 'p2', slot: 2, targetRef: 'app-2', kind: 'stream' },
    ],
  });
});

it('merges same-host preset and saved host card refs (such as Antigravity + iTerm2) into one atlas group', () => {
  const hosts = [
    {
      id: 'tui-card-mac-studio',
      name: 'Mac Studio',
      bridgeHost: '100.66.1.82',
      bridgePort: 3333,
      daemonHostId: 'mac-studio',
      sessionName: 'humanagent-pi-93',
      authToken: '',
      createdAt: 1,
    },
  ] as unknown as Host[];
  const state = {
    panes: [
      pane('p1', 'app-window:99676:27887', 'bridge-preset:100.66.1.82:3333::daemon:mac-studio'),
      pane('p2', 'app-window:466:71', 'tui-card-mac-studio'),
    ],
    activePaneId: 'p1',
    quadLayout: 'bottom' as const,
  };
  const grouped = workspaceComposition(state, hosts);
  expect(grouped.groups).toHaveLength(1);
  expect(grouped.groups[0]).toEqual({
    id: 'p1',
    primary: 'p1',
    members: [
      { paneId: 'p1', slot: 1, targetRef: 'app-window:99676:27887', kind: 'stream' },
      { paneId: 'p2', slot: 2, targetRef: 'app-window:466:71', kind: 'stream' },
    ],
  });
});

it('keeps display and virtual-display fullscreen panes solo while keeping app windows merged on the same host', () => {
  const hosts = [
    {
      id: 'tui-card-mac-studio',
      name: 'Mac Studio',
      bridgeHost: '100.66.1.82',
      bridgePort: 3333,
      daemonHostId: 'mac-studio',
      sessionName: 'humanagent-pi-93',
      authToken: '',
      createdAt: 1,
    },
  ] as unknown as Host[];
  const state: AndroidWorkspaceState = {
    panes: [
      pane('p1', 'app-window:99676:27887', 'bridge-preset:100.66.1.82:3333::daemon:mac-studio'),
      pane('p2', 'app-window:466:71', 'tui-card-mac-studio'),
      pane('p3', 'app-window:0:display:8', 'tui-card-mac-studio'),
      pane('p4', 'app-window:0:display:virtual:1280x800', 'tui-card-mac-studio'),
    ],
    activePaneId: 'p1',
    quadLayout: 'bottom',
  };
  const grouped = workspaceComposition(state, hosts);
  expect(grouped.error).toBeUndefined();
  expect(grouped.groups).toEqual([
    {
      id: 'p1',
      primary: 'p1',
      members: [
        { paneId: 'p1', slot: 1, targetRef: 'app-window:99676:27887', kind: 'stream' },
        { paneId: 'p2', slot: 2, targetRef: 'app-window:466:71', kind: 'stream' },
      ],
    },
    {
      id: 'p3',
      primary: 'p3',
      members: [{ paneId: 'p3', slot: 3, targetRef: 'app-window:0:display:8', kind: 'stream' }],
    },
    {
      id: 'p4',
      primary: 'p4',
      members: [{ paneId: 'p4', slot: 4, targetRef: 'app-window:0:display:virtual:1280x800', kind: 'stream' }],
    },
  ]);
});

it('keeps solo-isolated app streams independent and deduplicates adaptedAppRef against raw app windows', () => {
  const hosts = [
    {
      id: 'win-host',
      name: 'Windows',
      bridgeHost: '100.75.122.121',
      bridgePort: 3333,
      daemonHostId: 'jason-hw-desktop',
      sessionName: 'main',
      authToken: '',
      createdAt: 1,
    },
  ] as unknown as Host[];
  const isolated = workspaceComposition({
    activePaneId: 'p1',
    quadLayout: 'bottom',
    panes: [
      { id: 'p1', size: 1, activeTabId: 't1', tabs: [{ id: 't1', sessionId: 's1', content: { kind: 'stream', connectionRef: 'win-host', targetRef: 'app-window:10:101', streamIsolation: 'solo' } }] },
      { id: 'p2', size: 1, activeTabId: 't2', tabs: [{ id: 't2', sessionId: 's2', content: { kind: 'stream', connectionRef: 'win-host', targetRef: 'app-window:10:102' } }] },
    ],
  }, hosts);
  expect(isolated.error).toBeUndefined();
  expect(isolated.groups).toHaveLength(2);

  const dup = workspaceComposition({
    activePaneId: 'p1',
    quadLayout: 'bottom',
    panes: [
      { id: 'p1', size: 1, activeTabId: 't1', tabs: [{ id: 't1', sessionId: 's1', content: { kind: 'stream', connectionRef: 'win-host', targetRef: 'app-window:0:display:virtual:900x1950', adaptedAppRef: 'app-window:10:101' } }] },
      { id: 'p2', size: 1, activeTabId: 't2', tabs: [{ id: 't2', sessionId: 's2', content: { kind: 'stream', connectionRef: 'win-host', targetRef: 'app-window:10:101' } }] },
    ],
  }, hosts);
  expect(dup.error).toContain('重复选择了同一目标');
});

it('replaces a conflicting host group with the accepted supported members while preserving TUI and other hosts', () => {
  const layoutState: AndroidWorkspaceState = {
    activePaneId: 'p6',
    panes: [
      pane('tui-1'),
      pane('p1', 'app-window:1:1', 'mac'),
      pane('p2', 'app-window:2:2', 'mac'),
      pane('p3', 'app-window:3:3', 'mac'),
      pane('p4', 'app-window:4:4', 'mac'),
      pane('p5', 'app-window:5:5', 'mac'),
      pane('p6', 'app-window:6:6', 'mac'),
      pane('other-1', 'app-window:9:9', 'win'),
    ],
  };
  const next = replaceHostGroupInWorkspaceLayout(
    layoutState,
    'mac',
    undefined,
    [
      { targetId: 'app-window:1:1', pid: 1, windowId: '1', title: 'Chrome' },
      { targetId: 'app-window:2:2', pid: 2, windowId: '2', title: 'iTerm2' },
      { targetId: 'app-window:7:7', pid: 7, windowId: '7', title: 'Finder' },
    ],
  );
  expect(next.panes.map((p) => p.tabs[0]?.content && 'targetRef' in p.tabs[0].content ? p.tabs[0].content.targetRef : p.id)).toEqual([
    'tui-1',
    'app-window:1:1',
    'app-window:2:2',
    'app-window:7:7',
    'app-window:9:9',
  ]);
  expect(next.activePaneId).toBe('p1');
});

it('syncHostGroupRemovalInWorkspaceLayout drops removed pane, advances focus to next, and leaves additions untouched', () => {
  const layoutState: AndroidWorkspaceState = {
    activePaneId: 'p2',
    panes: [
      pane('tui-1'),
      pane('p1', 'app-window:1:1', 'mac'),
      pane('p2', 'app-window:2:2', 'mac'),
      pane('p3', 'app-window:3:3', 'mac'),
      pane('other-1', 'app-window:9:9', 'win'),
    ],
  };
  const removed = syncHostGroupRemovalInWorkspaceLayout(
    layoutState,
    'mac',
    undefined,
    [
      { targetId: 'app-window:1:1', pid: 1, windowId: '1', title: 'Chrome' },
      { targetId: 'app-window:3:3', pid: 3, windowId: '3', title: 'Finder' },
    ],
  );
  expect(removed.panes.map((p) => p.id)).toEqual(['tui-1', 'p1', 'p3', 'other-1']);
  expect(removed.activePaneId).toBe('p3');

  const added = syncHostGroupRemovalInWorkspaceLayout(
    layoutState,
    'mac',
    undefined,
    [
      { targetId: 'app-window:1:1', pid: 1, windowId: '1', title: 'Chrome' },
      { targetId: 'app-window:2:2', pid: 2, windowId: '2', title: 'iTerm2' },
      { targetId: 'app-window:3:3', pid: 3, windowId: '3', title: 'Finder' },
      { targetId: 'app-window:4:4', pid: 4, windowId: '4', title: 'Notes' },
    ],
  );
  expect(added).toBe(layoutState);
});

it('syncHostGroupRemovalInWorkspaceLayout keeps restarted apps matched via catalogTargets instead of collapsing to Chrome-only', () => {
  const makeAppPane = (id: string, targetRef: string, appBundleId: string, ownerName: string): AndroidWorkspacePane => ({
    id,
    size: 0.25,
    activeTabId: id,
    tabs: [{ id, sessionId: id, content: { kind: 'stream', connectionRef: 'mac', targetRef, appBundleId, ownerName } }],
  });
  const layoutState: AndroidWorkspaceState = {
    activePaneId: 'p-chrome',
    panes: [
      makeAppPane('p-gemini', 'app-window:10:101', 'com.google.GeminiMacOS', 'Gemini'),
      makeAppPane('p-chrome', 'app-window:468:3856', 'com.google.Chrome', 'Google Chrome'),
      makeAppPane('p-agy', 'app-window:20:202', 'com.google.antigravity', 'Antigravity'),
      makeAppPane('p-iterm', 'app-window:30:303', 'com.googlecode.iterm2', 'iTerm'),
    ],
  };
  const catalogTargets = [
    { streamTargetId: 'app-window:483:110', videoTarget: { pid: 483, windowId: '110', appBundleId: 'com.google.GeminiMacOS', ownerName: 'Gemini', title: 'Gemini' } },
    { streamTargetId: 'app-window:468:3856', videoTarget: { pid: 468, windowId: '3856', appBundleId: 'com.google.Chrome', ownerName: 'Google Chrome', title: 'Chrome' } },
    { streamTargetId: 'app-window:476:66', videoTarget: { pid: 476, windowId: '66', appBundleId: 'com.google.antigravity', ownerName: 'Antigravity', title: 'Antigravity' } },
    { streamTargetId: 'app-window:470:95', videoTarget: { pid: 470, windowId: '95', appBundleId: 'com.googlecode.iterm2', ownerName: 'iTerm', title: 'iTerm' } },
    { streamTargetId: 'app-window:478:113', videoTarget: { pid: 478, windowId: '113', appBundleId: 'com.work.pc.doubao', ownerName: '豆包工作', title: '豆包工作' } },
  ] as unknown as import('./types').RemoteWindowStreamTargetManifest[];

  // Pure addition by another device with restarted PIDs: must NOT collapse to Chrome-only.
  const addedResult = syncHostGroupRemovalInWorkspaceLayout(
    layoutState,
    'mac',
    undefined,
    [
      { targetId: 'app-window:483:110', pid: 483, windowId: '110', title: 'Gemini' },
      { targetId: 'app-window:468:3856', pid: 468, windowId: '3856', title: 'Chrome' },
      { targetId: 'app-window:476:66', pid: 476, windowId: '66', title: 'Antigravity' },
      { targetId: 'app-window:470:95', pid: 470, windowId: '95', title: 'iTerm' },
      { targetId: 'app-window:478:113', pid: 478, windowId: '113', title: '豆包工作' },
    ],
    catalogTargets,
  );
  expect(addedResult).toBe(layoutState);

  // Genuine removal of iTerm while Gemini/Antigravity have stale targetRefs:
  // only iTerm is dropped and the surviving 3 panes remain intact with refreshed targetRefs.
  const removedResult = syncHostGroupRemovalInWorkspaceLayout(
    layoutState,
    'mac',
    undefined,
    [
      { targetId: 'app-window:483:110', pid: 483, windowId: '110', title: 'Gemini' },
      { targetId: 'app-window:468:3856', pid: 468, windowId: '3856', title: 'Chrome' },
      { targetId: 'app-window:476:66', pid: 476, windowId: '66', title: 'Antigravity' },
    ],
    catalogTargets,
  );
  expect(removedResult.panes.map((p) => p.id)).toEqual(['p-gemini', 'p-chrome', 'p-agy']);
  expect(removedResult.panes.map((p) => (p.tabs[0]!.content as { targetRef: string }).targetRef)).toEqual([
    'app-window:483:110',
    'app-window:468:3856',
    'app-window:476:66',
  ]);
});

it('merges same-host windows into one stable Atlas group with identical signature across activePaneId switches after clearing solo', () => {
  const hosts = [
    {
      id: 'mac-host',
      name: 'Mac Studio',
      bridgeHost: '192.168.0.3',
      bridgePort: 3333,
      daemonHostId: 'mac-studio',
      sessionName: 'main',
      authToken: '',
      createdAt: 1,
    },
  ] as unknown as Host[];

  const mergedA = workspaceComposition({
    activePaneId: 'p1',
    quadLayout: 'bottom',
    panes: [
      { id: 'p1', size: 0.5, activeTabId: 't1', tabs: [{ id: 't1', sessionId: 's1', content: { kind: 'stream', connectionRef: 'mac-host', targetRef: 'app-window:10:101' } }] },
      { id: 'p2', size: 0.5, activeTabId: 't2', tabs: [{ id: 't2', sessionId: 's2', content: { kind: 'stream', connectionRef: 'mac-host', targetRef: 'app-window:20:202' } }] },
    ],
  }, hosts);
  const mergedB = workspaceComposition({
    activePaneId: 'p2',
    quadLayout: 'bottom',
    panes: [
      { id: 'p1', size: 0.5, activeTabId: 't1', tabs: [{ id: 't1', sessionId: 's1', content: { kind: 'stream', connectionRef: 'mac-host', targetRef: 'app-window:10:101' } }] },
      { id: 'p2', size: 0.5, activeTabId: 't2', tabs: [{ id: 't2', sessionId: 's2', content: { kind: 'stream', connectionRef: 'mac-host', targetRef: 'app-window:20:202' } }] },
    ],
  }, hosts);

  expect(mergedA.error).toBeUndefined();
  expect(mergedA.groups).toHaveLength(1);
  expect(mergedA.groups[0]!.members).toHaveLength(2);
  expect(mergedA.groups[0]!.primary).toBe('p1');
  expect(mergedB.groups[0]!.primary).toBe('p2');
  expect(mergedA.signature).toBe(mergedB.signature);
});

it('keeps all 6 same-host windows in one stable Atlas group without pool eviction across Antigravity <-> iTerm switches', () => {
  const hosts = [
    {
      id: 'mac-host',
      name: 'Mac Studio',
      bridgeHost: '192.168.0.3',
      bridgePort: 3333,
      daemonHostId: 'mac-studio',
      sessionName: 'main',
      authToken: '',
      createdAt: 1,
    },
  ] as unknown as Host[];

  const panes = [
    { id: 'p1', size: 1 / 6, activeTabId: 't1', tabs: [{ id: 't1', sessionId: 's1', content: { kind: 'stream' as const, connectionRef: 'mac-host', targetRef: 'app-window:10:101', ownerName: 'Gemini' } }] },
    { id: 'p2', size: 1 / 6, activeTabId: 't2', tabs: [{ id: 't2', sessionId: 's2', content: { kind: 'stream' as const, connectionRef: 'mac-host', targetRef: 'app-window:20:202', ownerName: 'Google Chrome' } }] },
    { id: 'p3', size: 1 / 6, activeTabId: 't3', tabs: [{ id: 't3', sessionId: 's3', content: { kind: 'stream' as const, connectionRef: 'mac-host', targetRef: 'app-window:30:303', ownerName: 'Antigravity' } }] },
    { id: 'p4', size: 1 / 6, activeTabId: 't4', tabs: [{ id: 't4', sessionId: 's4', content: { kind: 'stream' as const, connectionRef: 'mac-host', targetRef: 'app-window:40:404', ownerName: 'iTerm' } }] },
    { id: 'p5', size: 1 / 6, activeTabId: 't5', tabs: [{ id: 't5', sessionId: 's5', content: { kind: 'stream' as const, connectionRef: 'mac-host', targetRef: 'app-window:50:505', ownerName: 'DeepSeek Harness' } }] },
    { id: 'p6', size: 1 / 6, activeTabId: 't6', tabs: [{ id: 't6', sessionId: 's6', content: { kind: 'stream' as const, connectionRef: 'mac-host', targetRef: 'app-window:60:606', ownerName: '豆包工作' } }] },
  ];

  const snapshots = panes.map((target) => workspaceComposition({ activePaneId: target.id, quadLayout: 'bottom', panes }, hosts));
  const baseline = snapshots[0]!;
  for (const [index, snapshot] of snapshots.entries()) {
    expect(snapshot.error).toBeUndefined();
    expect(snapshot.groups).toHaveLength(1);
    expect(snapshot.groups[0]!.members).toHaveLength(6);
    expect(snapshot.groups[0]!.members.map((m) => m.slot)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(snapshot.groups[0]!.id).toBe(baseline.groups[0]!.id);
    expect(snapshot.signature).toBe(baseline.signature);
    expect(snapshot.groups[0]!.primary).toBe(panes[index]!.id);
  }
});
