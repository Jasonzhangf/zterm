import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HOST_MAX_ATLAS_SLOTS,
  LayoutSyncValidationError,
  RelayLayoutSyncClient,
  RelayLayoutSyncError,
  SYNCED_LAYOUT_DELETE_CLOUD_CHIP,
  SYNCED_LAYOUT_DOWNLOAD_CHIP,
  SYNCED_LAYOUT_RENAME_CLOUD_CHIP,
  SYNCED_LAYOUT_UPLOAD_CHIP,
  computeSyncedLayoutContentHash,
  computeSyncedLayoutSyncStatus,
  decideSyncedLayoutDownloadAction,
  decideSyncedLayoutUploadAction,
  parseSyncedWindowGroup,
  parseSyncedWindowGroupDraft,
  planDesktopGroupArrangement,
  resolveAdaptiveStagePresentation,
  resolveHostForSyncedRef,
  resolveWorkspaceAtlasGrid,
  selectActivePhoneWindowPool,
  type SyncedWindowGroup,
  type SyncedWindowGroupDraft,
} from './synced-layout';
import { listSplitTreePaneIds } from './split-tree-workspace';

function makeDraft(count = 4, name = 'Team Dev'): SyncedWindowGroupDraft {
  const items = Array.from({ length: count }, (_, idx) => ({
    id: `w${idx + 1}`,
    host: {
      daemonHostId: 'daemon-studio-1',
      deviceId: 'dev-studio-1',
      hostname: 'MacStudio.local',
      displayName: 'Studio',
    },
    target: {
      kind: 'window' as const,
      appBundleId: 'com.apple.Terminal',
      appName: 'Terminal',
      windowTitle: `Shell ${idx + 1}`,
    },
  }));
  return {
    name,
    primaryItemId: items[0]?.id ?? 'w1',
    items,
  };
}

describe('synced-layout shared contract and operators', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('validates 1..16 items, trims names, and rejects invalid drafts', () => {
    const valid = parseSyncedWindowGroupDraft(makeDraft(16, '  Studio 16  '));
    expect(valid.name).toBe('Studio 16');
    expect(valid.items).toHaveLength(16);

    expect(() => parseSyncedWindowGroupDraft(makeDraft(0))).toThrow(LayoutSyncValidationError);
    expect(() => parseSyncedWindowGroupDraft(makeDraft(17))).toThrow(LayoutSyncValidationError);
    expect(() =>
      parseSyncedWindowGroupDraft({
        ...makeDraft(2),
        primaryItemId: 'missing',
      }),
    ).toThrow(LayoutSyncValidationError);
    expect(() =>
      parseSyncedWindowGroupDraft({
        name: 'Bad Host',
        primaryItemId: 'w1',
        items: [{ id: 'w1', host: { displayName: 'Only display' }, target: { kind: 'terminal' } }],
      }),
    ).toThrow(LayoutSyncValidationError);
  });

  it('computes deterministic SHA-256 content hashes independent of host display noise when identical', () => {
    const draftA = makeDraft(3, 'Research');
    const draftB = makeDraft(3, 'Research');
    expect(computeSyncedLayoutContentHash(draftA)).toBe(computeSyncedLayoutContentHash(draftB));
    expect(computeSyncedLayoutContentHash(draftA)).toHaveLength(64);

    const changed = makeDraft(3, 'Research 2');
    expect(computeSyncedLayoutContentHash(changed)).not.toBe(computeSyncedLayoutContentHash(draftA));
  });

  it('validates optional desktopSplitTree without altering cross-device contentHash', () => {
    const base = makeDraft(2, 'Split Pair');
    const withTree: SyncedWindowGroupDraft = {
      ...base,
      desktopSplitTree: {
        type: 'split',
        direction: 'row',
        ratio: 0.38,
        first: { type: 'leaf', itemId: 'w1' },
        second: { type: 'leaf', itemId: 'w2' },
      },
    };
    const parsed = parseSyncedWindowGroupDraft(withTree);
    expect(parsed.desktopSplitTree).toEqual(withTree.desktopSplitTree);
    expect(computeSyncedLayoutContentHash(parsed)).toBe(computeSyncedLayoutContentHash(base));
    expect(() =>
      parseSyncedWindowGroupDraft({
        ...base,
        desktopSplitTree: { type: 'leaf', itemId: 'nonexistent' },
      }),
    ).toThrow(LayoutSyncValidationError);
  });

  it('validates v2 tab-window layout with floating role and hashes it without syncing geometry', () => {
    const base = makeDraft(3, 'Multi Window');
    const withWindows: SyncedWindowGroupDraft = {
      ...base,
      windows: [
        { id: 'win-main', title: 'Main', itemIds: ['w1', 'w2'], activeItemId: 'w2' },
        { id: 'win-float', title: 'Float', floating: true, itemIds: ['w3'], activeItemId: 'w3' },
      ],
    };
    const parsed = parseSyncedWindowGroupDraft(withWindows);
    expect(parsed.windows).toEqual(withWindows.windows);
    const tree = { type: 'split', direction: 'column', ratio: 0.37,
      first: { type: 'leaf', itemId: 'w2' }, second: { type: 'leaf', itemId: 'w1' } } as const;
    const withTree = (desktopSplitTree: unknown) => parseSyncedWindowGroupDraft({
      ...base, windows: [{ ...parsed.windows![0], desktopSplitTree }, parsed.windows![1]],
    });
    expect(withTree(tree).windows?.[0]?.desktopSplitTree).toEqual(tree);
    expect(() => withTree({ ...tree, first: { type: 'leaf', itemId: 'w3' } })).toThrow(LayoutSyncValidationError);
    expect(() => withTree({ ...tree, first: tree.second })).toThrow(LayoutSyncValidationError);
    expect(() => withTree(tree.first)).toThrow(LayoutSyncValidationError);
    expect(computeSyncedLayoutContentHash(parsed)).not.toBe(computeSyncedLayoutContentHash(base));
    expect(computeSyncedLayoutContentHash({ ...parsed, desktopSplitTree: undefined }))
      .toBe(computeSyncedLayoutContentHash(parsed));

    expect(() => parseSyncedWindowGroupDraft({
      ...base,
      windows: [
        { id: 'a', itemIds: ['w1', 'w2'] },
        { id: 'b', itemIds: ['w2', 'w3'] },
      ],
    })).toThrow(LayoutSyncValidationError);
    expect(() => parseSyncedWindowGroupDraft({
      ...base,
      windows: [{ id: 'a', itemIds: ['w1'] }],
    })).toThrow(LayoutSyncValidationError);
    expect(() => parseSyncedWindowGroupDraft({
      ...base,
      windows: [{ id: 'a', itemIds: ['w1', 'w2', 'w3'], activeItemId: 'missing' }],
    })).toThrow(LayoutSyncValidationError);
  });

  it('plans desktop arrangement and caps phone active stream pool at 4 while centering focused window', () => {
    expect(planDesktopGroupArrangement(1, 'auto')).toEqual({ arrangement: 'grid', rows: 1, cols: 1 });
    expect(planDesktopGroupArrangement(3, 'auto')).toEqual({ arrangement: 'columns', rows: 1, cols: 3 });
    expect(planDesktopGroupArrangement(4, 'auto')).toEqual({ arrangement: 'grid', rows: 2, cols: 2 });
    expect(planDesktopGroupArrangement(6, 'auto')).toEqual({ arrangement: 'grid', rows: 2, cols: 3 });
    expect(planDesktopGroupArrangement(10, 'columns')).toEqual({ arrangement: 'columns', rows: 1, cols: 10 });
    expect(planDesktopGroupArrangement(10, 'tabs')).toEqual({ arrangement: 'tabs', rows: 1, cols: 1 });

    const tenItems = makeDraft(10).items;
    const poolStart = selectActivePhoneWindowPool(tenItems, 'w1', 4);
    expect(poolStart.map(item => item.id)).toEqual(['w1', 'w2', 'w3', 'w4']);

    const poolMid = selectActivePhoneWindowPool(tenItems, 'w7', 4);
    expect(poolMid.map(item => item.id)).toEqual(['w6', 'w7', 'w8', 'w9']);

    const poolEnd = selectActivePhoneWindowPool(tenItems, 'w10', 4);
    expect(poolEnd.map(item => item.id)).toEqual(['w7', 'w8', 'w9', 'w10']);

    expect(HOST_MAX_ATLAS_SLOTS).toBe(9);
    expect(resolveWorkspaceAtlasGrid(1)).toEqual({ cols: 2, rows: 2 });
    expect(resolveWorkspaceAtlasGrid(4)).toEqual({ cols: 2, rows: 2 });
    expect(resolveWorkspaceAtlasGrid(5)).toEqual({ cols: 3, rows: 2 });
    expect(resolveWorkspaceAtlasGrid(6)).toEqual({ cols: 3, rows: 2 });
    expect(resolveWorkspaceAtlasGrid(7)).toEqual({ cols: 4, rows: 2 });
    expect(resolveWorkspaceAtlasGrid(8)).toEqual({ cols: 4, rows: 2 });
    expect(resolveWorkspaceAtlasGrid(9)).toEqual({ cols: 3, rows: 3 });
    expect(resolveWorkspaceAtlasGrid(0)).toBeNull();
    expect(resolveWorkspaceAtlasGrid(10)).toBeNull();
  });

  it('resolves local host by daemonHostId, deviceId, then case-insensitive hostname', () => {
    const hosts = [
      { id: 'local-1', daemonHostId: 'dh-1', deviceId: 'dev-1', hostname: 'Alpha.local' },
      { id: 'local-2', daemonHostId: 'dh-2', deviceId: 'dev-2', hostname: 'Beta.local' },
    ];
    expect(resolveHostForSyncedRef({ daemonHostId: 'dh-2', hostname: 'Alpha.local' }, hosts)?.id).toBe('local-2');
    expect(resolveHostForSyncedRef({ deviceId: 'dev-1' }, hosts)?.id).toBe('local-1');
    expect(resolveHostForSyncedRef({ hostname: 'alpha.local' }, hosts)?.id).toBe('local-1');
    expect(resolveHostForSyncedRef({ daemonHostId: 'missing', hostname: 'unknown' }, hosts)).toBeNull();
  });

  it('exposes inspect() topology and executes upload/download/rename/delete via AsyncCompositeChip', async () => {
    expect(SYNCED_LAYOUT_UPLOAD_CHIP.inspect().execution.map(s => [s.chip, s.effect])).toEqual([
      ['validate_upload_draft', 'Pure'],
      ['inspect_cloud_and_decide_upload', 'Read'],
      ['commit_cloud_upload', 'External'],
    ]);
    expect(SYNCED_LAYOUT_DOWNLOAD_CHIP.inspect().graph.nodes).toEqual([
      'fetch_cloud_layout',
      'evaluate_download_policy',
    ]);

    const draft = makeDraft(2, 'ChipSync');
    const created: SyncedWindowGroup = {
      schemaVersion: 1,
      id: 'chip-cloud-1',
      ...draft,
      version: 1,
      contentHash: computeSyncedLayoutContentHash(draft),
      updatedAt: 1000,
    };
    const renamed: SyncedWindowGroup = { ...created, name: 'ChipSync2', version: 2 };
    let storeList: SyncedWindowGroup[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const method = init?.method ?? 'GET';
      const target = String(url);
      if (method === 'GET' && target.endsWith('/api/layouts')) {
        return new Response(JSON.stringify({ ok: true, layouts: storeList }), { status: 200 });
      }
      if (method === 'POST' && target.endsWith('/api/layouts')) {
        storeList = [created];
        return new Response(JSON.stringify({ ok: true, layout: created }), { status: 201 });
      }
      if (method === 'GET' && target.endsWith(`/api/layouts/${created.id}`)) {
        return new Response(JSON.stringify({ ok: true, layout: storeList[0] }), { status: 200 });
      }
      if (method === 'PUT' && target.endsWith(`/api/layouts/${created.id}`)) {
        storeList = [renamed];
        return new Response(JSON.stringify({ ok: true, layout: renamed }), { status: 200 });
      }
      if (method === 'DELETE' && target.includes(`/api/layouts/${created.id}`)) {
        storeList = [];
        return new Response(JSON.stringify({ ok: true, deletedId: created.id }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });

    const client = new RelayLayoutSyncClient({
      relayBaseUrl: 'https://relay.example.com/relay/',
      accessToken: 'tok-chip',
    });
    const up = await SYNCED_LAYOUT_UPLOAD_CHIP.run(
      { client, deviceId: 'mac-1' },
      { draft, forceOverwrite: false },
    );
    expect(up.kind).toBe('uploaded');
    if (up.kind !== 'uploaded') throw new Error('expected upload');
    expect(up.cloud.id).toBe(created.id);

    const conflictDown = await SYNCED_LAYOUT_DOWNLOAD_CHIP.run(
      { client },
      {
        cloudId: created.id,
        forceOverwrite: false,
        matchLocal: () => ({ existingName: 'ChipSync', localHash: 'dirty-local', binding: up.binding }),
      },
    );
    expect(conflictDown.kind).toBe('conflict');

    const readyDown = await SYNCED_LAYOUT_DOWNLOAD_CHIP.run(
      { client },
      {
        cloudId: created.id,
        forceOverwrite: true,
        matchLocal: () => ({ existingName: 'ChipSync', localHash: 'dirty-local', binding: up.binding }),
      },
    );
    expect(readyDown.kind).toBe('ready');

    const outRenamed = await SYNCED_LAYOUT_RENAME_CLOUD_CHIP.run(
      { client, deviceId: 'mac-1' },
      { cloud: created, nextName: 'ChipSync2' },
    );
    expect(outRenamed.name).toBe('ChipSync2');

    const outDeleted = await SYNCED_LAYOUT_DELETE_CLOUD_CHIP.run(
      { client },
      { cloudId: created.id, expectedVersion: outRenamed.version },
    );
    expect(outDeleted.deletedId).toBe(created.id);
  });

  it('evaluates sync status, upload decisions, and download decisions cleanly via decision tables', () => {
    const baseDraft = makeDraft(2, 'Sync');
    const baseHash = computeSyncedLayoutContentHash(baseDraft);
    const cloud: SyncedWindowGroup = {
      schemaVersion: 1,
      id: 'cloud-1',
      ...baseDraft,
      version: 2,
      contentHash: baseHash,
      updatedAt: 1000,
    };

    expect(computeSyncedLayoutSyncStatus({ localHash: baseHash })).toBe('local-only');
    expect(
      computeSyncedLayoutSyncStatus({
        localHash: baseHash,
        binding: { cloudId: 'cloud-1', lastSyncedVersion: 2, lastSyncedHash: baseHash, syncedAt: 900 },
      }),
    ).toBe('cloud-deleted');
    expect(
      computeSyncedLayoutSyncStatus({
        localHash: baseHash,
        binding: { cloudId: 'cloud-1', lastSyncedVersion: 2, lastSyncedHash: baseHash, syncedAt: 900 },
        cloud,
      }),
    ).toBe('synced');
    expect(
      computeSyncedLayoutSyncStatus({
        localHash: 'changed-local',
        binding: { cloudId: 'cloud-1', lastSyncedVersion: 2, lastSyncedHash: baseHash, syncedAt: 900 },
        cloud,
      }),
    ).toBe('ahead-local');
    expect(
      computeSyncedLayoutSyncStatus({
        localHash: 'older',
        binding: { cloudId: 'cloud-1', lastSyncedVersion: 1, lastSyncedHash: 'older', syncedAt: 900 },
        cloud,
      }),
    ).toBe('behind-cloud');
    expect(
      computeSyncedLayoutSyncStatus({
        localHash: 'changed-local',
        binding: { cloudId: 'cloud-1', lastSyncedVersion: 1, lastSyncedHash: 'older', syncedAt: 900 },
        cloud,
      }),
    ).toBe('diverged');

    expect(
      decideSyncedLayoutUploadAction({
        hasBinding: false,
        cloudExistsById: false,
        cloudExistsByName: false,
        status: 'local-only',
        forceOverwrite: false,
      }),
    ).toBe('create-cloud');
    expect(
      decideSyncedLayoutUploadAction({
        hasBinding: true,
        cloudExistsById: true,
        cloudExistsByName: true,
        status: 'diverged',
        forceOverwrite: false,
      }),
    ).toBe('confirm-overwrite-cloud');
    expect(
      decideSyncedLayoutUploadAction({
        hasBinding: false,
        cloudExistsById: false,
        cloudExistsByName: true,
        status: 'diverged',
        forceOverwrite: false,
      }),
    ).toBe('confirm-replace-same-name');
    expect(
      decideSyncedLayoutUploadAction({
        hasBinding: true,
        cloudExistsById: false,
        cloudExistsByName: false,
        status: 'cloud-deleted',
        forceOverwrite: false,
      }),
    ).toBe('confirm-recreate-deleted-cloud');

    expect(
      decideSyncedLayoutDownloadAction({ hasLocalMatch: false, localDirty: false, forceOverwrite: false }),
    ).toBe('create-local');
    expect(
      decideSyncedLayoutDownloadAction({ hasLocalMatch: true, localDirty: true, forceOverwrite: false }),
    ).toBe('confirm-overwrite-local');
    expect(
      decideSyncedLayoutDownloadAction({ hasLocalMatch: true, localDirty: true, forceOverwrite: true }),
    ).toBe('overwrite-local');
  });

  it('surfaces Relay 409 conflict with parsed current cloud snapshot in RelayLayoutSyncClient', async () => {
    const cloud = parseSyncedWindowGroup({
      schemaVersion: 1,
      id: 'lay-1',
      ...makeDraft(1, 'Ops'),
      version: 5,
      contentHash: computeSyncedLayoutContentHash(makeDraft(1, 'Ops')),
      updatedAt: 2000,
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: false,
          error: { code: 'version_conflict', message: 'Layout changed on cloud' },
          current: cloud,
        }),
        { status: 409, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    const client = new RelayLayoutSyncClient({
      relayBaseUrl: 'https://relay.example.com/relay/',
      accessToken: 'tok-123',
    });
    await expect(
      client.updateLayout('lay-1', { draft: makeDraft(1, 'Ops'), expectedVersion: 4 }),
    ).rejects.toMatchObject({
      name: 'RelayLayoutSyncError',
      statusCode: 409,
      code: 'version_conflict',
      currentCloud: cloud,
    } satisfies Partial<RelayLayoutSyncError>);
  });

  it('preserves explicit savedQuadLayout across phone, foldable/tablet, and desktop viewports and keeps savedSplitTree otherwise', () => {
    const panes = ['p1', 'p2', 'p3', 'p4'].map(id => ({ id, tabs: [{ id: `t-${id}` }], activeTabId: `t-${id}` }));
    const phonePortrait = resolveAdaptiveStagePresentation({
      viewportWidth: 390,
      viewportHeight: 844,
      panes,
      savedQuadLayout: 'bottom',
    });
    expect(phonePortrait.platform).toBe('phone');
    expect(phonePortrait.quadLayout).toBe('bottom');
    expect(phonePortrait.tiledFromQuad).toBe(false);
    expect(phonePortrait.splitTree).toBeUndefined();

    const phoneLandscape = resolveAdaptiveStagePresentation({
      viewportWidth: 740,
      viewportHeight: 360,
      panes,
      savedQuadLayout: 'bottom',
    });
    expect(phoneLandscape.platform).toBe('phone');
    expect(phoneLandscape.quadLayout).toBe('bottom');
    expect(phoneLandscape.tiledFromQuad).toBe(false);
    expect(phoneLandscape.splitTree).toBeUndefined();

    const tablet = resolveAdaptiveStagePresentation({
      viewportWidth: 800,
      viewportHeight: 1280,
      panes,
      savedQuadLayout: 'bottom',
    });
    expect(tablet.platform).toBe('tablet');
    expect(tablet.quadLayout).toBe('bottom');
    expect(tablet.tiledFromQuad).toBe(false);
    expect(tablet.splitTree).toBeUndefined();

    const foldableWide = resolveAdaptiveStagePresentation({
      viewportWidth: 720,
      viewportHeight: 480,
      panes,
      savedQuadLayout: 'bottom',
    });
    expect(foldableWide.platform).toBe('tablet');
    expect(foldableWide.quadLayout).toBe('bottom');
    expect(foldableWide.tiledFromQuad).toBe(false);
    expect(foldableWide.splitTree).toBeUndefined();

    const desktop = resolveAdaptiveStagePresentation({
      viewportWidth: 1280,
      viewportHeight: 800,
      panes,
      savedQuadLayout: 'bottom',
    });
    expect(desktop.platform).toBe('desktop');
    expect(desktop.quadLayout).toBe('bottom');
    expect(desktop.tiledFromQuad).toBe(false);
    expect(desktop.splitTree).toBeUndefined();

    const leftMode = resolveAdaptiveStagePresentation({
      viewportWidth: 1280,
      viewportHeight: 800,
      panes,
      savedQuadLayout: 'left',
    });
    expect(leftMode.platform).toBe('desktop');
    expect(leftMode.quadLayout).toBe('left');
    expect(leftMode.tiledFromQuad).toBe(false);
    expect(leftMode.splitTree).toBeUndefined();

    const savedTree = { id: 'leaf-p1', type: 'leaf' as const, pane: panes[0]! };
    const noQuad = resolveAdaptiveStagePresentation({
      viewportWidth: 1280,
      viewportHeight: 800,
      panes,
      savedSplitTree: savedTree,
    });
    expect(noQuad.quadLayout).toBeUndefined();
    expect(noQuad.splitTree).toEqual(savedTree);
    expect(noQuad.tiledFromQuad).toBe(false);

    const autoPortrait = resolveAdaptiveStagePresentation({
      viewportWidth: 420,
      viewportHeight: 900,
      panes,
      savedQuadLayout: 'auto',
    });
    expect(autoPortrait.quadLayout).toBe('bottom');
    const autoPortraitFlipped = resolveAdaptiveStagePresentation({
      viewportWidth: 420,
      viewportHeight: 900,
      panes,
      savedQuadLayout: 'auto',
      quadFlip: true,
    });
    expect(autoPortraitFlipped.quadLayout).toBe('top');

    const autoLandscape = resolveAdaptiveStagePresentation({
      viewportWidth: 1100,
      viewportHeight: 700,
      panes,
      savedQuadLayout: 'auto',
    });
    expect(autoLandscape.quadLayout).toBe('left');
    const autoLandscapeFlipped = resolveAdaptiveStagePresentation({
      viewportWidth: 1100,
      viewportHeight: 700,
      panes,
      savedQuadLayout: 'auto',
      quadFlip: true,
    });
    expect(autoLandscapeFlipped.quadLayout).toBe('right');

    const narrowPortraitLeft = resolveAdaptiveStagePresentation({
      viewportWidth: 410,
      viewportHeight: 920,
      panes,
      savedQuadLayout: 'left',
    });
    expect(narrowPortraitLeft.quadLayout).toBe('bottom');

    const narrowPortraitRight = resolveAdaptiveStagePresentation({
      viewportWidth: 410,
      viewportHeight: 920,
      panes,
      savedQuadLayout: 'right',
    });
    expect(narrowPortraitRight.quadLayout).toBe('top');

    const squareFoldableAuto = resolveAdaptiveStagePresentation({
      viewportWidth: 720,
      viewportHeight: 760,
      panes,
      savedQuadLayout: 'auto',
    });
    expect(squareFoldableAuto.quadLayout).toBe('left');
  });

  it('round-trips stable display target ids and fullscreen-app mode without changing legacy hashes', () => {
    const legacy = makeDraft(2, 'Legacy Two');
    const legacyHash = computeSyncedLayoutContentHash(legacy);

    const withStableTargets: SyncedWindowGroupDraft = {
      ...legacy,
      items: [
        {
          id: 'display-item',
          host: legacy.items[0]!.host,
          target: { kind: 'display', displayName: 'Studio · 显示器', targetId: 'display:1' },
        },
        {
          id: 'fullscreen-app-item',
          host: legacy.items[0]!.host,
          target: {
            kind: 'window',
            appName: 'Safari',
            appBundleId: 'com.apple.Safari',
            windowTitle: 'Docs',
            targetId: 'app-window:123:456',
            mode: 'fullscreen-app',
          },
        },
      ],
      primaryItemId: 'display-item',
    };
    const parsed = parseSyncedWindowGroupDraft(withStableTargets);
    expect(parsed.items[0]!.target).toEqual({
      kind: 'display',
      displayName: 'Studio · 显示器',
      targetId: 'display:1',
    });
    expect(parsed.items[1]!.target).toEqual({
      kind: 'window',
      appName: 'Safari',
      appBundleId: 'com.apple.Safari',
      windowTitle: 'Docs',
      targetId: 'app-window:123:456',
      mode: 'fullscreen-app',
    });
    expect(computeSyncedLayoutContentHash(parsed)).toBe(computeSyncedLayoutContentHash(withStableTargets));
    expect(computeSyncedLayoutContentHash(legacy)).toBe(legacyHash);
    expect(() => parseSyncedWindowGroupDraft({
      ...withStableTargets,
      items: [{
        ...withStableTargets.items[1]!,
        target: { ...withStableTargets.items[1]!.target, mode: 'windowed' },
      }],
    })).toThrow(LayoutSyncValidationError);
  });
});
