// @vitest-environment jsdom
import { describe, expect, it, beforeEach } from 'vitest';
import { createInitialWorkbenchState, createRemoteStreamTab, openConnectionInWorkbench } from '../workbench';
import type { Host } from '@zterm/shared';
import {
  buildRemoteStreamInstanceTargetKey,
  collectActiveWindowTargetKeys,
  collectPausedDuplicateStreamTabIds,
  findExistingFullscreenTabInWorkbench,
  findOtherActiveWindowForTarget,
  hasOtherLiveMacWindows,
  readOtherActiveWindowTargets,
  registerActiveWindowTargets,
  resolveMacWindowInitialRestorePolicy,
  unregisterActiveWindowTargets,
} from './window-instance-guard';

function makeHost(id = 'host-win'): Host {
  return {
    id,
    name: 'Windows Desktop',
    bridgeHost: '192.168.99.120',
    bridgePort: 3333,
    sessionName: 'main',
    authType: 'token',
    authToken: 'tok',
    tags: [],
    pinned: false,
    lastConnected: 0,
  };
}

describe('window-instance-guard', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('applies default profile only on cold main startup and keeps secondary multi-screen windows fresh', () => {
    expect(resolveMacWindowInitialRestorePolicy({
      hasOwnSavedTabs: false,
      hasLastSessionTabs: false,
      hasInitialDisplayLayout: false,
      hasOtherLiveWindow: false,
    })).toBe('apply-default-profile');

    expect(resolveMacWindowInitialRestorePolicy({
      hasOwnSavedTabs: false,
      hasLastSessionTabs: true,
      hasInitialDisplayLayout: false,
      hasOtherLiveWindow: false,
    })).toBe('restore-last-session');

    expect(resolveMacWindowInitialRestorePolicy({
      hasOwnSavedTabs: false,
      hasLastSessionTabs: true,
      hasInitialDisplayLayout: false,
      hasOtherLiveWindow: true,
    })).toBe('fresh-empty-window');

    expect(resolveMacWindowInitialRestorePolicy({
      hasOwnSavedTabs: false,
      hasLastSessionTabs: true,
      hasInitialDisplayLayout: true,
      hasOtherLiveWindow: false,
    })).toBe('fresh-empty-window');

    expect(resolveMacWindowInitialRestorePolicy({
      hasOwnSavedTabs: true,
      hasLastSessionTabs: true,
      hasInitialDisplayLayout: true,
      hasOtherLiveWindow: true,
    })).toBe('restore-own-tabs');
  });

  it('tracks live window stream targets and pauses duplicate auto-restore in secondary windows until unregistered', () => {
    const host = makeHost('host-win');
    let wb1 = createInitialWorkbenchState();
    const tab1 = createRemoteStreamTab({
      name: host.name,
      bridgeHost: host.bridgeHost,
      bridgePort: host.bridgePort,
      sessionName: host.sessionName,
      authType: host.authType,
      authToken: host.authToken,
    }, host.id);
    wb1 = openConnectionInWorkbench(wb1, host, host.id);
    wb1.workspace.panes[0]!.tabs = [tab1];
    wb1.workspace.panes[0]!.activeTabId = tab1.id;

    const activeKeys = collectActiveWindowTargetKeys(wb1, [host], new Set());
    expect(activeKeys).toEqual(['remote-stream:host-win:group']);

    const fullscreenTab = createRemoteStreamTab({
      name: host.name,
      bridgeHost: host.bridgeHost,
      bridgePort: host.bridgePort,
      sessionName: host.sessionName,
      authType: host.authType,
      authToken: host.authToken,
    }, host.id, { sourceKind: 'fullscreen', targetId: 'app-window:0:display:1' });
    expect(buildRemoteStreamInstanceTargetKey(fullscreenTab, [host])).toBe('remote-stream:host-win:fullscreen');

    registerActiveWindowTargets('win-1', activeKeys, window.localStorage, 1_000);
    expect(hasOtherLiveMacWindows('win-2', window.localStorage, 2_000)).toBe(true);
    const otherTargets = readOtherActiveWindowTargets('win-2', window.localStorage, 2_000);
    expect(otherTargets.has(buildRemoteStreamInstanceTargetKey(tab1, [host])!)).toBe(true);

    let wb2 = createInitialWorkbenchState();
    const tab2 = createRemoteStreamTab({
      name: host.name,
      bridgeHost: host.bridgeHost,
      bridgePort: host.bridgePort,
      sessionName: host.sessionName,
      authType: host.authType,
      authToken: host.authToken,
    }, host.id);
    wb2.workspace.panes[0]!.tabs = [tab2];
    wb2.workspace.panes[0]!.activeTabId = tab2.id;

    expect(collectPausedDuplicateStreamTabIds(wb2, [host], otherTargets)).toEqual(new Set([tab2.id]));

    // Once win-1 closes or TTL expires, win-2 does not block restore.
    unregisterActiveWindowTargets('win-1', window.localStorage, 2_500);
    expect(hasOtherLiveMacWindows('win-2', window.localStorage, 2_600)).toBe(false);
    expect(readOtherActiveWindowTargets('win-2', window.localStorage, 2_600).size).toBe(0);
  });

  it('finds existing fullscreen tab in workbench while ignoring standalone app tabs, and locates live other windows', () => {
    const host = makeHost('host-mac');
    const standaloneTab = createRemoteStreamTab({
      name: host.name,
      bridgeHost: host.bridgeHost,
      bridgePort: host.bridgePort,
      sessionName: host.sessionName,
      authType: host.authType,
      authToken: host.authToken,
    }, host.id, { sourceKind: 'standalone' });
    const fullscreenTab = createRemoteStreamTab({
      name: host.name,
      bridgeHost: host.bridgeHost,
      bridgePort: host.bridgePort,
      sessionName: host.sessionName,
      authType: host.authType,
      authToken: host.authToken,
    }, host.id, { sourceKind: 'fullscreen' });

    const wb = createInitialWorkbenchState();
    wb.workspace.panes[0]!.tabs = [standaloneTab];
    wb.workspace.panes[0]!.activeTabId = standaloneTab.id;
    expect(findExistingFullscreenTabInWorkbench(wb, host, [host])).toBeNull();

    wb.workspace.panes[0]!.tabs = [standaloneTab, fullscreenTab];
    const match = findExistingFullscreenTabInWorkbench(wb, host, [host]);
    expect(match?.tabId).toBe(fullscreenTab.id);

    const fsKey = buildRemoteStreamInstanceTargetKey(fullscreenTab, [host])!;
    registerActiveWindowTargets('win-a', [fsKey], window.localStorage, 5_000);
    expect(findOtherActiveWindowForTarget('win-b', fsKey, new Set(['win-a', 'win-b']), window.localStorage, 5_500)).toBe('win-a');
    expect(findOtherActiveWindowForTarget('win-b', fsKey, new Set(['win-b']), window.localStorage, 5_500)).toBeNull();
  });
});
