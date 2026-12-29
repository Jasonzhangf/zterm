import { describe, expect, it } from 'vitest';
import {
  computeSyncedLayoutContentHash,
  type SyncedWindowGroup,
} from '@zterm/shared/workspace/synced-layout';
import {
  createConnectionTab,
  createInitialWorkbenchState,
  ensureAppTabs,
  openConnectionInWorkbench,
  splitActivePaneRight,
} from '../workbench';
import {
  applyMacLayoutProfileToWorkbench,
  mergeMacFloatingLayoutsIntoWorkbench,
  renameMacLayoutProfile,
  updateMacLayoutProfilePresentation,
  upsertMacLayoutProfile,
} from './layout-profile-operator';
import {
  getMacProfileSyncStatus,
  macLayoutProfileToSyncedDraft,
  syncedGroupToMacLayoutProfile,
} from './layout-sync-operator';
import { openDedicatedRemoteStreamTab, openRemoteStreamAsAppTab } from './pane-dock-operator';

const STUDIO_HOST = {
  id: 'local-studio-uuid',
  daemonHostId: 'daemon-studio-1',
  relayDeviceId: 'dev-studio-1',
  name: 'Studio',
  bridgeHost: '100.77.0.10',
  bridgePort: 3333,
  sessionName: 'main',
  authToken: 'tok',
  authType: 'password' as const,
  tags: [],
  pinned: false,
};

describe('Mac layout sync & presentation operators', () => {
  it('converts Mac profiles cleanly to portable drafts without local UUIDs or geometry', () => {
    let wb = createInitialWorkbenchState();
    wb = openConnectionInWorkbench(wb, STUDIO_HOST, { persistedHostId: STUDIO_HOST.id });
    wb = splitActivePaneRight(wb);
    const wbWithStream = openRemoteStreamAsAppTab(wb, STUDIO_HOST, [STUDIO_HOST], STUDIO_HOST.id);
    const { saved } = upsertMacLayoutProfile([], 'Dev + Stream', wbWithStream);

    const draft = macLayoutProfileToSyncedDraft(saved, [STUDIO_HOST]);
    expect(draft.name).toBe('Dev + Stream');
    expect(draft.items.length).toBeGreaterThanOrEqual(1);
    const serialized = JSON.stringify(draft);
    expect(serialized).not.toContain('local-studio-uuid');
    expect(serialized).toContain('daemon-studio-1');
  });

  it('interprets a 4-window synced group locally under grid, columns, and tabs presentations', () => {
    const items = Array.from({ length: 4 }, (_, idx) => ({
      id: `item-${idx + 1}`,
      host: { daemonHostId: 'daemon-studio-1', deviceId: 'dev-studio-1', hostname: '100.77.0.10', displayName: 'Studio' },
      target: { kind: 'window' as const, appName: `App ${idx + 1}` },
    }));
    const cloudGroup: SyncedWindowGroup = {
      schemaVersion: 1,
      id: 'cloud-quad-1',
      name: 'Quad Apps',
      primaryItemId: 'item-1',
      items,
      version: 3,
      contentHash: computeSyncedLayoutContentHash({
        name: 'Quad Apps',
        primaryItemId: 'item-1',
        items,
      }),
      updatedAt: 5000,
    };

    const profile = syncedGroupToMacLayoutProfile(cloudGroup, [STUDIO_HOST]);
    expect(profile.syncBinding?.cloudId).toBe('cloud-quad-1');
    expect(profile.appTabs[0]!.workspace.panes).toHaveLength(4);
    expect(profile.appTabs[0]!.paneTreeRoot?.type).toBe('split');
    expect((profile.appTabs[0]!.paneTreeRoot as { direction: string }).direction).toBe('column');

    const columnsProfile = updateMacLayoutProfilePresentation([profile], profile.id, 'columns')[0]!;
    const wbColumns = applyMacLayoutProfileToWorkbench(createInitialWorkbenchState(), columnsProfile);
    expect(wbColumns.paneTreeRoot?.type).toBe('split');
    expect((wbColumns.paneTreeRoot as { direction: string }).direction).toBe('row');
    expect(wbColumns.workspace.panes).toHaveLength(4);

    const tabsProfile = updateMacLayoutProfilePresentation([columnsProfile], profile.id, 'tabs')[0]!;
    const wbTabs = applyMacLayoutProfileToWorkbench(createInitialWorkbenchState(), tabsProfile);
    expect(wbTabs.paneTreeRoot).toBeUndefined();
    expect(wbTabs.workspace.panes).toHaveLength(1);
    expect(wbTabs.workspace.panes[0]!.tabs).toHaveLength(4);

    expect(getMacProfileSyncStatus(profile, [STUDIO_HOST], [cloudGroup]).status).toBe('synced');

    // Same-host window items are linked as 1 primary + 3 followers so restore never shows 4 disconnected pickers.
    const restoredTabs = profile.appTabs[0]!.workspace.panes.map((p) => p.tabs[0]!);
    const primaryTab = restoredTabs.find((t) => t.id === 'item-1')!;
    expect(primaryTab.remoteStreamSelectedApps).toHaveLength(4);
    expect(primaryTab.remoteStreamSourceKey).toBeUndefined();
    for (const follower of restoredTabs.filter((t) => t.id !== 'item-1')) {
      expect(follower.remoteStreamSourceKey).toBe('item-1');
    }

    // Optional desktopSplitTree restores exact direction and ratio under auto presentation without changing contentHash.
    const cloudWithTree: SyncedWindowGroup = {
      ...cloudGroup,
      desktopSplitTree: {
        type: 'split',
        direction: 'row',
        ratio: 0.35,
        first: { type: 'leaf', itemId: 'item-1' },
        second: {
          type: 'split',
          direction: 'column',
          ratio: 0.4,
          first: { type: 'leaf', itemId: 'item-2' },
          second: {
            type: 'split',
            direction: 'row',
            ratio: 0.5,
            first: { type: 'leaf', itemId: 'item-3' },
            second: { type: 'leaf', itemId: 'item-4' },
          },
        },
      },
    };
    const windowed = { ...cloudGroup, windows: [{ id: 'dock', itemIds: items.map(item => item.id), desktopSplitTree: cloudWithTree.desktopSplitTree }] };
    const imported = syncedGroupToMacLayoutProfile(windowed, [STUDIO_HOST]);
    const base = createInitialWorkbenchState();
    const floatingOnly = { ...imported, appTabs: imported.appTabs.map(tab => ({ ...tab, floating: true })) };
    expect(applyMacLayoutProfileToWorkbench(base, floatingOnly)).toBe(base);
    expect(applyMacLayoutProfileToWorkbench(base, imported).paneTreeRoot).toMatchObject({ direction: 'row', ratio: 0.35 });
    const roundTrip = macLayoutProfileToSyncedDraft(imported, [STUDIO_HOST]);
    expect(roundTrip.windows?.[0]?.desktopSplitTree).toMatchObject({ direction: 'row', ratio: 0.35, second: { ratio: 0.4 } });
    expect(computeSyncedLayoutContentHash(windowed)).not.toBe(computeSyncedLayoutContentHash({ ...windowed, windows: [{ id: 'dock', itemIds: windowed.windows[0]!.itemIds }] }));
    const profileWithTree = syncedGroupToMacLayoutProfile(cloudWithTree, [STUDIO_HOST]);
    expect(profileWithTree.appTabs[0]!.paneTreeRoot?.type).toBe('split');
    if (profileWithTree.appTabs[0]!.paneTreeRoot?.type === 'split') {
      expect(profileWithTree.appTabs[0]!.paneTreeRoot.direction).toBe('row');
      expect(profileWithTree.appTabs[0]!.paneTreeRoot.ratio).toBeCloseTo(0.35, 3);
    }
    expect(getMacProfileSyncStatus(profileWithTree, [STUDIO_HOST], [cloudGroup]).status).toBe('synced');
  });

  it('syncs all tabs, all TAB windows, floating role and multi-host sources without syncing geometry', () => {
    const LAPTOP_HOST = {
      ...STUDIO_HOST,
      id: 'local-laptop-uuid',
      daemonHostId: 'daemon-laptop-1',
      relayDeviceId: 'dev-laptop-1',
      name: 'Laptop',
      bridgeHost: '100.77.0.20',
    };
    let wb = createInitialWorkbenchState();
    wb = openConnectionInWorkbench(wb, STUDIO_HOST, { persistedHostId: STUDIO_HOST.id });
    const inactiveTab = createConnectionTab(
      { ...STUDIO_HOST, sessionName: 'logs' },
      STUDIO_HOST.id,
    );
    const withTabs = ensureAppTabs(wb);
    const modifiedAppTabs = withTabs.appTabs.map((appTab, index) => index !== 0 ? appTab : {
      ...appTab,
      title: 'Studio Main',
      floating: true,
      workspace: {
        ...appTab.workspace,
        panes: appTab.workspace.panes.map((pane, paneIndex) => paneIndex !== 0 ? pane : {
          ...pane,
          tabs: [...pane.tabs, inactiveTab],
        }),
      },
    });
    wb = {
      ...wb,
      ...withTabs,
      appTabs: modifiedAppTabs,
      workspace: modifiedAppTabs[0]!.workspace,
      paneTreeRoot: modifiedAppTabs[0]!.paneTreeRoot,
      activeAppTabId: modifiedAppTabs[0]!.id,
    };
    wb = openRemoteStreamAsAppTab(wb, LAPTOP_HOST, [STUDIO_HOST, LAPTOP_HOST], LAPTOP_HOST.id);
    const { saved } = upsertMacLayoutProfile([], '多机浮窗布局', wb);

    const draft = macLayoutProfileToSyncedDraft(saved, [STUDIO_HOST, LAPTOP_HOST]);
    expect(draft.items).toHaveLength(3);
    expect(draft.items.some((item) => item.host.daemonHostId === 'daemon-laptop-1' && item.target.kind === 'display')).toBe(true);
    expect(draft.windows).toHaveLength(2);
    expect(draft.windows![0]).toEqual(expect.objectContaining({
      id: saved.appTabs[0]!.id,
      floating: true,
    }));
    expect(saved.appTabs).toHaveLength(2);
    expect(draft.windows![0]!.itemIds).toHaveLength(2);
    expect(draft.windows![0]!.itemIds).toContain(inactiveTab.id);
    expect(draft.windows![1]!.floating).toBeUndefined();
    expect(draft.desktopSplitTree).toBeUndefined();
    expect(JSON.stringify(draft)).not.toContain('split');
    expect(JSON.stringify(draft)).not.toContain('ratio');

    const cloudGroup: SyncedWindowGroup = {
      schemaVersion: 2,
      id: 'cloud-multi-host-float',
      ...draft,
      version: 1,
      contentHash: computeSyncedLayoutContentHash(draft),
      updatedAt: 9000,
    };
    const restored = syncedGroupToMacLayoutProfile(cloudGroup, [STUDIO_HOST, LAPTOP_HOST]);
    expect(restored.appTabs).toHaveLength(2);
    expect(restored.appTabs[0]!.floating).toBe(true);
    expect(restored.appTabs[0]!.workspace.panes).toHaveLength(2);
    expect(restored.appTabs[1]!.floating).toBeUndefined();
    expect(restored.appTabs[1]!.workspace.panes).toHaveLength(1);
    expect(restored.activeAppTabId).toBe(restored.appTabs[1]!.id);
  });

  it('merges saved floating window layouts into profile sync with floating role', () => {
    let mainWorkbench = createInitialWorkbenchState();
    mainWorkbench = openConnectionInWorkbench(mainWorkbench, STUDIO_HOST, { persistedHostId: STUDIO_HOST.id });
    const mainTabs = ensureAppTabs(mainWorkbench);
    mainWorkbench = { ...mainWorkbench, ...mainTabs };

    const LAPTOP_HOST = {
      ...STUDIO_HOST,
      id: 'local-laptop-uuid',
      daemonHostId: 'daemon-laptop-1',
      relayDeviceId: 'dev-laptop-1',
      name: 'Laptop',
      bridgeHost: '100.77.0.20',
    };
    let floatWorkbench = createInitialWorkbenchState();
    floatWorkbench = openRemoteStreamAsAppTab(floatWorkbench, LAPTOP_HOST, [LAPTOP_HOST], LAPTOP_HOST.id);
    const floatTabs = ensureAppTabs(floatWorkbench);
    const merged = mergeMacFloatingLayoutsIntoWorkbench(mainWorkbench, [{
      windowId: 'floating-window-1',
      layout: { appTabs: floatTabs.appTabs, activeAppTabId: floatTabs.activeAppTabId },
    }]);
    expect(merged.appTabs).toHaveLength(mainTabs.appTabs.length + floatTabs.appTabs.length);
    expect(merged.appTabs!.slice(0, mainTabs.appTabs.length).every((tab) => tab.floating === undefined)).toBe(true);
    expect(merged.appTabs!.slice(mainTabs.appTabs.length).every((tab) => tab.floating === true)).toBe(true);
    expect(merged.activeAppTabId).toBe(mainTabs.activeAppTabId);

    const { saved } = upsertMacLayoutProfile([], '含浮窗布局', merged);
    const draft = macLayoutProfileToSyncedDraft(saved, [STUDIO_HOST, LAPTOP_HOST]);
    expect(draft.windows!.length).toBeGreaterThanOrEqual(2);
    expect(draft.windows!.slice(mainTabs.appTabs.length).every((win) => win.floating === true)).toBe(true);
    expect(draft.items.some((item) => item.host.daemonHostId === 'daemon-laptop-1')).toBe(true);
  });

  it('renames local profiles while rejecting blank or duplicate names', () => {
    let wb = createInitialWorkbenchState();
    wb = openConnectionInWorkbench(wb, STUDIO_HOST, { persistedHostId: STUDIO_HOST.id });
    const first = upsertMacLayoutProfile([], 'Alpha', wb);
    const second = upsertMacLayoutProfile(first.profiles, 'Beta', wb);

    const { profiles, renamed } = renameMacLayoutProfile(second.profiles, first.saved.id, '  Gamma  ');
    expect(renamed.name).toBe('Gamma');
    expect(profiles[0]!.name).toBe('Gamma');

    expect(() => renameMacLayoutProfile(profiles, first.saved.id, 'beta')).toThrow();
    expect(() => renameMacLayoutProfile(profiles, first.saved.id, '   ')).toThrow();
  });

  it('restores fullscreen desktop and fullscreen-app tabs with their stable target identity', () => {
    let wb = createInitialWorkbenchState();
    wb = openDedicatedRemoteStreamTab(wb, STUDIO_HOST, [STUDIO_HOST], {
      persistedHostId: STUDIO_HOST.id,
      mode: 'desktop',
    });
    wb = openDedicatedRemoteStreamTab(wb, STUDIO_HOST, [STUDIO_HOST], {
      persistedHostId: STUDIO_HOST.id,
      mode: 'fullscreen-app',
      targetId: 'app-window:123:456',
      appTitle: 'Safari',
    });
    const displayTab = wb.appTabs.flatMap((tab) => tab.workspace.panes.flatMap((pane) => pane.tabs))
      .find((tab) => tab.remoteStreamMode === 'desktop')!;
    displayTab.remoteStreamTargetId = 'display:1';
    const { saved } = upsertMacLayoutProfile([], 'Fullscreen Layout', wb);

    const draft = macLayoutProfileToSyncedDraft(saved, [STUDIO_HOST]);
    const displayItem = draft.items.find((item) => item.target.kind === 'display')!;
    expect(displayItem.target).toEqual({
      kind: 'display',
      displayName: expect.any(String),
      targetId: 'display:1',
    });
    const fullscreenAppItem = draft.items.find((item) => item.target.kind === 'window' && item.target.mode === 'fullscreen-app')!;
    expect(fullscreenAppItem.target).toEqual(expect.objectContaining({
      kind: 'window',
      appName: 'Safari',
      targetId: 'app-window:123:456',
      mode: 'fullscreen-app',
    }));

    const cloudGroup: SyncedWindowGroup = {
      schemaVersion: 2,
      id: 'cloud-fullscreen-restore',
      ...draft,
      version: 1,
      contentHash: computeSyncedLayoutContentHash(draft),
      updatedAt: 9100,
    };
    const restored = syncedGroupToMacLayoutProfile(cloudGroup, [STUDIO_HOST]);
    const restoredTabs = restored.appTabs.flatMap((tab) => tab.workspace.panes.flatMap((pane) => pane.tabs));
    const restoredDisplay = restoredTabs.find((tab) => tab.id === displayItem.id)!;
    expect(restoredDisplay.remoteStreamSourceKind).toBe('fullscreen');
    expect(restoredDisplay.remoteStreamMode).toBe('desktop');
    expect(restoredDisplay.remoteStreamTargetId).toBe('display:1');
    expect(restoredDisplay.remoteStreamIsolation).toBe('standalone');

    const restoredFullscreenApp = restoredTabs.find((tab) => tab.id === fullscreenAppItem.id)!;
    expect(restoredFullscreenApp.remoteStreamSourceKind).toBe('standalone');
    expect(restoredFullscreenApp.remoteStreamMode).toBe('fullscreen-app');
    expect(restoredFullscreenApp.remoteStreamTargetId).toBe('app-window:123:456');
    expect(restoredFullscreenApp.remoteStreamAppName).toBe('Safari');
    expect(restoredFullscreenApp.remoteStreamIsolation).toBe('standalone');
    expect(restoredFullscreenApp.remoteStreamSelectedApps).toBeUndefined();
  });
});
