import { describe, expect, it } from 'vitest';
import { createInitialWorkbenchState, createRemoteStreamTab, openConnectionInWorkbench } from '../workbench';
import {
  applyMacLayoutProfileToWorkbench,
  computeMacAdaptivePaneArrangement,
  computeRestorableLayoutSignature,
  DEFAULT_MAC_APP_PREFERENCES,
  deleteMacLayoutProfile,
  extractRestorableItems,
  loadMacAppPreferences,
  resolveDefaultMacLayoutProfile,
  resolvePausedTabIds,
  saveMacAppPreferences,
  setDefaultMacLayoutProfile,
  shouldPromptStartupRestore,
  shouldUnpauseAllOnLocalProfileRestore,
  summarizeMacLayoutProfile,
  upsertMacLayoutProfile,
} from './layout-profile-operator';
import { openRemoteStreamAsAppTab } from './pane-dock-operator';

const SAMPLE_HOST = {
  id: 'h1',
  name: 'Mac Studio',
  bridgeHost: '100.64.0.1',
  bridgePort: 3333,
  sessionName: 'main',
  authToken: 'tok',
  authType: 'password' as const,
  tags: [],
  pinned: false,
};

describe('layout-profile-operator', () => {
  it('saves multiple layout profiles, switches default, and restores workbench tabs', () => {
    let wb = createInitialWorkbenchState();
    wb = openConnectionInWorkbench(wb, SAMPLE_HOST, { persistedHostId: 'h1' });
    const first = upsertMacLayoutProfile([], '默认开发', wb);
    expect(first.profiles).toHaveLength(1);
    expect(first.saved.isDefault).toBe(true);

    const wb2 = openRemoteStreamAsAppTab(wb, SAMPLE_HOST, [SAMPLE_HOST], 'h1');
    const second = upsertMacLayoutProfile(first.profiles, '串流双标签', wb2);
    expect(second.profiles).toHaveLength(2);
    expect(second.profiles[1]!.appTabs).toHaveLength(2);

    const switched = setDefaultMacLayoutProfile(second.profiles, second.saved.id);
    const resolved = resolveDefaultMacLayoutProfile(switched, DEFAULT_MAC_APP_PREFERENCES);
    expect(resolved?.id).toBe(second.saved.id);

    const restored = applyMacLayoutProfileToWorkbench(createInitialWorkbenchState(), resolved!);
    expect(restored.appTabs).toHaveLength(2);

    const afterDelete = deleteMacLayoutProfile(switched, second.saved.id);
    expect(afterDelete).toHaveLength(1);
    expect(afterDelete[0]!.isDefault).toBe(true);
  });

  it('extracts restorable TUI and stream items with per-type and remembered defaults', () => {
    let wb = createInitialWorkbenchState();
    wb = openConnectionInWorkbench(wb, SAMPLE_HOST, { persistedHostId: 'h1' });
    wb = openRemoteStreamAsAppTab(wb, SAMPLE_HOST, [SAMPLE_HOST], 'h1');

    const items = extractRestorableItems(wb, [SAMPLE_HOST], DEFAULT_MAC_APP_PREFERENCES);
    expect(items).toHaveLength(2);
    const tui = items.find((i) => i.kind === 'connection')!;
    const stream = items.find((i) => i.kind === 'remote-stream')!;
    expect(DEFAULT_MAC_APP_PREFERENCES.startupRestoreMode).toBe('auto');
    expect(DEFAULT_MAC_APP_PREFERENCES.autoRestoreStream).toBe(true);
    expect(tui.defaultChecked).toBe(true);
    expect(stream.defaultChecked).toBe(true);

    const paused = resolvePausedTabIds(items, new Set([tui.tabId]));
    expect(paused.has(tui.tabId)).toBe(false);
    expect(paused.has(stream.tabId)).toBe(true);

    const streamTab = createRemoteStreamTab(SAMPLE_HOST, 'h1');
    expect(streamTab.kind).toBe('remote-stream');

    // Default auto mode skips startup prompt automatically
    expect(shouldPromptStartupRestore(items, DEFAULT_MAC_APP_PREFERENCES)).toBe(false);
    // Explicit prompt mode prompts until confirmed
    const promptPrefs = { ...DEFAULT_MAC_APP_PREFERENCES, startupRestoreMode: 'prompt' as const };
    expect(shouldPromptStartupRestore(items, promptPrefs)).toBe(true);
    const sig = computeRestorableLayoutSignature(items);
    const confirmedPrefs = { ...promptPrefs, lastConfirmedLayoutSignature: sig };
    expect(shouldPromptStartupRestore(items, confirmedPrefs)).toBe(false);
    // If layout changes (e.g. only 1 item now) -> prompts again
    expect(shouldPromptStartupRestore([tui], confirmedPrefs)).toBe(true);
  });

  it('migrates legacy v1 preferences to v2 with auto-restore enabled while preserving theme and manual choice', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
      clear: () => { store.clear(); },
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      get length() { return store.size; },
    } as Storage;

    store.set('zterm:mac-app-preferences:v1', JSON.stringify({
      startupRestoreMode: 'prompt',
      autoRestoreTui: true,
      autoRestoreStream: false,
      themeMode: 'black',
    }));
    const migrated = loadMacAppPreferences(storage);
    expect(migrated.startupRestoreMode).toBe('auto');
    expect(migrated.autoRestoreStream).toBe(true);
    expect(migrated.themeMode).toBe('black');
    expect(store.get('zterm:mac-app-preferences:v2')).toBeTruthy();

    store.clear();
    store.set('zterm:mac-app-preferences:v1', JSON.stringify({
      startupRestoreMode: 'manual',
      autoRestoreTui: true,
      autoRestoreStream: false,
    }));
    const migratedManual = loadMacAppPreferences(storage);
    expect(migratedManual.startupRestoreMode).toBe('manual');
    expect(migratedManual.autoRestoreStream).toBe(true);
  });

  it('persists light, black, and system theme modes and falls back safely on invalid stored values', () => {
    expect(DEFAULT_MAC_APP_PREFERENCES.themeMode).toBe('system');
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
      clear: () => { store.clear(); },
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      get length() { return store.size; },
    } as Storage;

    expect(loadMacAppPreferences(storage).themeMode).toBe('system');
    saveMacAppPreferences({ ...DEFAULT_MAC_APP_PREFERENCES, themeMode: 'light' }, storage);
    expect(loadMacAppPreferences(storage).themeMode).toBe('light');
    saveMacAppPreferences({ ...DEFAULT_MAC_APP_PREFERENCES, themeMode: 'black' }, storage);
    expect(loadMacAppPreferences(storage).themeMode).toBe('black');

    store.set('zterm:mac-app-preferences:v2', JSON.stringify({ themeMode: 'invalid-skin' }));
    expect(loadMacAppPreferences(storage).themeMode).toBe('system');
  });

  it('deep-clones, summarizes multi-host workspace snapshots, and unpauses all tabs on restore', () => {
    const winHost = {
      id: 'h2',
      name: 'Windows PC',
      bridgeHost: '100.75.122.121',
      bridgePort: 3333,
      sessionName: 'main',
      authToken: 'tok',
      authType: 'token' as const,
      tags: [],
      pinned: false,
      createdAt: 1,
      lastConnected: 1,
    };
    const macStream = createRemoteStreamTab(SAMPLE_HOST, SAMPLE_HOST.id, {
      appTitle: 'Chrome',
      sourceKind: 'standalone',
    });
    const winStream = createRemoteStreamTab(winHost, winHost.id, {
      appTitle: 'WeChat',
      sourceKind: 'standalone',
    });
    const expectedMacTitle = macStream.title;
    const expectedWinTitle = winStream.title;
    const wb = openRemoteStreamAsAppTab(createInitialWorkbenchState(), winHost, winHost.id);
    const nextAppTabs = wb.appTabs.map((tab) => ({
      ...tab,
      workspace: {
        ...tab.workspace,
        panes: [
          ...tab.workspace.panes,
          { id: 'p-mac', size: 0.5, tabs: [macStream], activeTabId: macStream.id },
        ],
      },
    }));
    const activeTab = nextAppTabs.find((t) => t.id === wb.activeAppTabId) ?? nextAppTabs[0]!;
    const macWb = {
      ...wb,
      workspace: activeTab.workspace,
      appTabs: nextAppTabs,
    };
    const { saved } = upsertMacLayoutProfile([], '多机组合', macWb);
    macStream.title = 'MUTATED';
    expect(saved.appTabs.some((t) => t.workspace.panes.some((p) => p.tabs.some((x) => x.title === expectedMacTitle)))).toBe(true);
    const summary = summarizeMacLayoutProfile(saved, [SAMPLE_HOST, winHost]);
    expect(summary.hostLabels).toEqual(expect.arrayContaining(['Mac Studio', 'Windows PC']));
    expect(summary.streamCount).toBeGreaterThanOrEqual(2);
    expect(expectedWinTitle).toContain('WeChat');
    expect(shouldUnpauseAllOnLocalProfileRestore(true)).toBe(true);
    expect(shouldUnpauseAllOnLocalProfileRestore(false)).toBe(false);
  });

  it('arranges Mac panes by container aspect and target aspects', () => {
    const p1 = { id: 'p1', size: 0.5, activeTabId: 't1', tabs: [{ id: 't1', title: 'A', kind: 'connection' as const }] };
    const p2 = { id: 'p2', size: 0.5, activeTabId: 't2', tabs: [{ id: 't2', title: 'B', kind: 'connection' as const }] };
    const tallHalfScreen = computeMacAdaptivePaneArrangement({
      panes: [p1, p2],
      targetAspects: [1.6, 1.6],
      containerWidth: 720,
      containerHeight: 875,
    });
    expect(tallHalfScreen?.type).toBe('split');
    if (tallHalfScreen?.type === 'split') expect(tallHalfScreen.direction).toBe('column');

    const wideScreen = computeMacAdaptivePaneArrangement({
      panes: [p1, p2],
      targetAspects: [1.6, 0.8],
      containerWidth: 1440,
      containerHeight: 875,
    });
    expect(wideScreen?.type).toBe('split');
    if (wideScreen?.type === 'split') {
      expect(wideScreen.direction).toBe('row');
      expect(wideScreen.ratio).toBeGreaterThan(0.5);
    }
  });
});
