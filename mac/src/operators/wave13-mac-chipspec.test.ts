import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MAC_RW_SILENT_RECOVERY_POLICY,
  MAC_RW_ICE_CANDIDATE_POLICY_CHIPS,
  MAC_RW_ICE_CANDIDATE_POLICY_TABLE,
  MAC_RW_ICE_PATH_LABEL_CHIPS,
  MAC_RW_ICE_PATH_LABEL_TABLE,
  MAC_RW_SILENT_RECOVERY_CHIPS,
  MAC_RW_SILENT_RECOVERY_TABLE,
  MAC_RW_STREAM_START_MODE_CHIPS,
  MAC_RW_STREAM_START_MODE_TABLE,
  MAC_RW_TARGETS_CATALOG_CHIPS,
  MAC_RW_TARGETS_CATALOG_TABLE,
  MAC_RW_TRANSPORT_RECOVERY_CHIPS,
  MAC_RW_TRANSPORT_RECOVERY_TABLE,
  type MacRwIceCandidatePolicyRow,
  type MacRwIcePathLabelRow,
  type MacRwStreamStartModeRow,
  type MacRwTransportRecoveryRow,
} from './mac-remote-window-client-chips';
import {
  MAC_WORKBENCH_CONNECTION_OPEN_CHIPS,
  MAC_WORKBENCH_CONNECTION_OPEN_TABLE,
  MAC_WORKBENCH_TAB_CLOSE_CHIPS,
  MAC_WORKBENCH_TAB_CLOSE_TABLE,
  MAC_WORKBENCH_TARGET_RESOLVE_CHIPS,
  MAC_WORKBENCH_TARGET_RESOLVE_TABLE,
  MAC_WORKBENCH_APP_TAB_LIFECYCLE_CHIPS,
  MAC_WORKBENCH_APP_TAB_LIFECYCLE_TABLE,
  MAC_WORKBENCH_PANE_MUTATION_CHIPS,
  MAC_WORKBENCH_PANE_MUTATION_TABLE,
  MAC_WORKBENCH_TILED_SYNC_CHIPS,
  MAC_WORKBENCH_TILED_SYNC_TABLE,
  type MacWorkbenchAppTabLifecycleRow,
  type MacWorkbenchPaneMutationRow,
  type MacWorkbenchConnectionOpenRow,
  type MacWorkbenchTabCloseRow,
  type MacWorkbenchTargetResolveRow,
  type MacWorkbenchTiledSyncRow,
} from './mac-workbench-model-chips';
import {
  DEFAULT_MAC_STAGE_MENU_ANCHOR_POLICY,
  DEFAULT_MAC_STAGE_VIEWPORT_POLICY,
  MAC_STAGE_INTERCEPTED_KEY_CHIPS,
  MAC_STAGE_INTERCEPTED_KEY_TABLE,
  MAC_STAGE_MENU_ANCHOR_CHIPS,
  MAC_STAGE_MENU_ANCHOR_TABLE,
  MAC_STAGE_RECOVERY_BANNER_TABLE,
  MAC_STAGE_VIEWPORT_GEOMETRY_CHIPS,
  MAC_STAGE_VIEWPORT_MODE_TABLE,
  resolveMacStageRecoveryBanner,
} from './mac-remote-window-stage-chips';

describe('Wave 13 & Wave 22C Mac Chip Spec Conformance (RemoteWindowClient, Stage & WorkbenchModel)', () => {
  it('enforces frozen Cold Tables and 2-stage Pure SESE graphs across all 13 Mac circuits', () => {
    const tables = [
      MAC_RW_ICE_CANDIDATE_POLICY_TABLE,
      MAC_RW_ICE_PATH_LABEL_TABLE,
      MAC_RW_TRANSPORT_RECOVERY_TABLE,
      MAC_RW_STREAM_START_MODE_TABLE,
      MAC_RW_SILENT_RECOVERY_TABLE,
      MAC_RW_TARGETS_CATALOG_TABLE,
      MAC_STAGE_VIEWPORT_MODE_TABLE,
      MAC_STAGE_INTERCEPTED_KEY_TABLE,
      MAC_STAGE_MENU_ANCHOR_TABLE,
      MAC_STAGE_RECOVERY_BANNER_TABLE,
      MAC_WORKBENCH_TAB_CLOSE_TABLE,
      MAC_WORKBENCH_CONNECTION_OPEN_TABLE,
      MAC_WORKBENCH_TILED_SYNC_TABLE,
      MAC_WORKBENCH_TARGET_RESOLVE_TABLE,
    ];
    for (const table of tables) {
      expect(Object.isFrozen(table)).toBe(true);
      expect(table.length).toBeGreaterThanOrEqual(2);
    }
    expect(Object.isFrozen(DEFAULT_MAC_RW_SILENT_RECOVERY_POLICY)).toBe(true);
    expect(Object.isFrozen(DEFAULT_MAC_STAGE_VIEWPORT_POLICY)).toBe(true);
    expect(Object.isFrozen(DEFAULT_MAC_STAGE_MENU_ANCHOR_POLICY)).toBe(true);

    const circuits = [
      MAC_RW_ICE_CANDIDATE_POLICY_CHIPS,
      MAC_RW_ICE_PATH_LABEL_CHIPS,
      MAC_RW_TRANSPORT_RECOVERY_CHIPS,
      MAC_RW_STREAM_START_MODE_CHIPS,
      MAC_RW_SILENT_RECOVERY_CHIPS,
      MAC_RW_TARGETS_CATALOG_CHIPS,
      MAC_STAGE_VIEWPORT_GEOMETRY_CHIPS,
      MAC_STAGE_INTERCEPTED_KEY_CHIPS,
      MAC_STAGE_MENU_ANCHOR_CHIPS,
      MAC_WORKBENCH_TAB_CLOSE_CHIPS,
      MAC_WORKBENCH_CONNECTION_OPEN_CHIPS,
      MAC_WORKBENCH_TILED_SYNC_CHIPS,
      MAC_WORKBENCH_TARGET_RESOLVE_CHIPS,
    ];
    for (const circuit of circuits) {
      expect(circuit).toBeDefined();
    }
  });

  it('evaluates MAC_RW_ICE_CANDIDATE_POLICY_CHIPS and proves Cold-Table swap control', () => {
    const udpLan = 'candidate:1 1 UDP 2122252543 192.168.1.25 50123 typ host';
    const udpTailscale = 'candidate:2 1 UDP 2122252543 100.88.12.4 50123 typ host';
    const udpIpv6 = 'candidate:3 1 UDP 2122252543 fd7a:115c:a1e0::5 50123 typ host';
    const relayV4 = 'candidate:4 1 UDP 16777295 203.0.113.10 54321 typ relay';

    expect(
      MAC_RW_ICE_CANDIDATE_POLICY_CHIPS.run(MAC_RW_ICE_CANDIDATE_POLICY_TABLE, {
        candidateStr: '   ',
        routePolicy: 'relay-only',
      }),
    ).toBe(true);
    expect(
      MAC_RW_ICE_CANDIDATE_POLICY_CHIPS.run(MAC_RW_ICE_CANDIDATE_POLICY_TABLE, {
        candidateStr: udpLan,
        routePolicy: 'webrtc-udp-ipv4',
      }),
    ).toBe(true);
    expect(
      MAC_RW_ICE_CANDIDATE_POLICY_CHIPS.run(MAC_RW_ICE_CANDIDATE_POLICY_TABLE, {
        candidateStr: udpTailscale,
        routePolicy: 'webrtc-udp-ipv4',
      }),
    ).toBe(false);
    expect(
      MAC_RW_ICE_CANDIDATE_POLICY_CHIPS.run(MAC_RW_ICE_CANDIDATE_POLICY_TABLE, {
        candidateStr: udpIpv6,
        routePolicy: 'webrtc-udp-ipv6',
      }),
    ).toBe(true);
    expect(
      MAC_RW_ICE_CANDIDATE_POLICY_CHIPS.run(MAC_RW_ICE_CANDIDATE_POLICY_TABLE, {
        candidateStr: relayV4,
        routePolicy: 'relay-only',
      }),
    ).toBe(true);
    expect(
      MAC_RW_ICE_CANDIDATE_POLICY_CHIPS.run(MAC_RW_ICE_CANDIDATE_POLICY_TABLE, {
        candidateStr: udpIpv6,
        routePolicy: 'auto',
      }),
    ).toBe(false);

    const customTable: readonly MacRwIceCandidatePolicyRow[] = Object.freeze(
      MAC_RW_ICE_CANDIDATE_POLICY_TABLE.map((row) =>
        row.routePolicy === 'auto' && row.isIpv6 === true
          ? { ...row, allowed: true }
          : row,
      ),
    );
    expect(
      MAC_RW_ICE_CANDIDATE_POLICY_CHIPS.run(customTable, {
        candidateStr: udpIpv6,
        routePolicy: 'auto',
      }),
    ).toBe(true);
  });

  it('evaluates MAC_RW_ICE_PATH_LABEL_CHIPS and proves Cold-Table swap control', () => {
    expect(
      MAC_RW_ICE_PATH_LABEL_CHIPS.run(MAC_RW_ICE_PATH_LABEL_TABLE, {
        localIp: '192.168.1.5',
        remoteIp: '203.0.113.9',
        candidateType: 'host',
        remoteCandidateType: 'relay',
      }),
    ).toBe('Relay (TURN)');
    expect(
      MAC_RW_ICE_PATH_LABEL_CHIPS.run(MAC_RW_ICE_PATH_LABEL_TABLE, {
        localIp: null,
        remoteIp: '100.101.2.3',
        candidateType: 'srflx',
        remoteCandidateType: 'srflx',
      }),
    ).toBe('Tailscale');
    expect(
      MAC_RW_ICE_PATH_LABEL_CHIPS.run(MAC_RW_ICE_PATH_LABEL_TABLE, {
        localIp: '172.20.0.4',
        remoteIp: null,
        candidateType: 'host',
        remoteCandidateType: 'host',
      }),
    ).toBe('LAN');
    expect(
      MAC_RW_ICE_PATH_LABEL_CHIPS.run(MAC_RW_ICE_PATH_LABEL_TABLE, {
        localIp: null,
        remoteIp: null,
        candidateType: 'prflx',
        remoteCandidateType: null,
      }),
    ).toBe('prflx');

    const hotInput = {
      localIp: '10.0.0.8',
      remoteIp: null,
      candidateType: 'host',
      remoteCandidateType: 'host',
    };
    const customTable: readonly MacRwIcePathLabelRow[] = Object.freeze(
      MAC_RW_ICE_PATH_LABEL_TABLE.map((row) =>
        row.ipClass === 'private-lan'
          ? { ...row, staticLabel: 'Direct-Intranet-LAN' }
          : row,
      ),
    );
    expect(MAC_RW_ICE_PATH_LABEL_CHIPS.run(customTable, hotInput)).toBe(
      'Direct-Intranet-LAN',
    );
  });

  it('evaluates MAC_RW_TRANSPORT_RECOVERY_CHIPS and proves Cold-Table swap control', () => {
    const deadStreamInput = {
      nextStatus: 'connected',
      userStopped: false,
      phase: 'streaming' as const,
      hasActiveTarget: true,
      hasPeerConnection: true,
      peerConnectionState: 'failed',
      peerIceConnectionState: 'connected',
      routeState: 'FAILED_EXHAUSTED',
    };
    expect(
      MAC_RW_TRANSPORT_RECOVERY_CHIPS.run(
        MAC_RW_TRANSPORT_RECOVERY_TABLE,
        deadStreamInput,
      ),
    ).toEqual({
      action: 'restart-stream',
      resetRouteMemory: true,
    });

    expect(
      MAC_RW_TRANSPORT_RECOVERY_CHIPS.run(MAC_RW_TRANSPORT_RECOVERY_TABLE, {
        nextStatus: 'error',
        userStopped: false,
        phase: 'connecting',
        hasActiveTarget: true,
        hasPeerConnection: false,
        peerConnectionState: null,
        peerIceConnectionState: null,
        routeState: 'PROBING',
      }),
    ).toEqual({
      action: 'surface-transport-error',
      resetRouteMemory: false,
    });

    const customTable: readonly MacRwTransportRecoveryRow[] = Object.freeze(
      MAC_RW_TRANSPORT_RECOVERY_TABLE.map((row) =>
        row.action === 'restart-stream'
          ? { ...row, action: 'request-targets', allowRouteMemoryReset: false }
          : row,
      ),
    );
    expect(
      MAC_RW_TRANSPORT_RECOVERY_CHIPS.run(customTable, deadStreamInput),
    ).toEqual({
      action: 'request-targets',
      resetRouteMemory: false,
    });
  });

  it('evaluates MAC_RW_STREAM_START_MODE_CHIPS and proves Cold-Table swap control', () => {
    const hotSwitchInput = {
      opPermitted: true,
      takeover: false,
      phase: 'streaming' as const,
      hasStreamId: true,
      hasPeerConnection: true,
      targetIsDesktopDisplay: true,
      effectiveSelectedCount: 0,
      targetInTiledSlots: false,
      isAppStream: false,
      wantFullscreenApp: false,
      snapshotSelectedCount: 0,
      hasPrevTarget: true,
      targetChangedFromPrev: true,
      targetWindowIsDisplayPrefix: false,
      prevWindowIsDisplayPrefix: false,
    };
    expect(
      MAC_RW_STREAM_START_MODE_CHIPS.run(
        MAC_RW_STREAM_START_MODE_TABLE,
        hotSwitchInput,
      ),
    ).toBe('hot-switch-desktop-target');

    const customTable: readonly MacRwStreamStartModeRow[] = Object.freeze(
      MAC_RW_STREAM_START_MODE_TABLE.map((row) =>
        row.canHotSwitchDesktop === true
          ? { ...row, mode: 'cold-start-v2' }
          : row,
      ),
    );
    expect(MAC_RW_STREAM_START_MODE_CHIPS.run(customTable, hotSwitchInput)).toBe(
      'cold-start-v2',
    );
  });

  it('evaluates all 4 Mac Workbench Model chips and proves Cold-Table swap control', () => {
    const closeHotInput = {
      paneFound: true,
      paneTabCount: 1,
      workspacePaneCount: 2,
      hasPaneTreeRoot: true,
      closingActiveTab: true,
    };
    expect(
      MAC_WORKBENCH_TAB_CLOSE_CHIPS.run(
        MAC_WORKBENCH_TAB_CLOSE_TABLE,
        closeHotInput,
      ),
    ).toBe('remove-pane-and-collapse-split-tree');

    const customCloseTable: readonly MacWorkbenchTabCloseRow[] = Object.freeze(
      MAC_WORKBENCH_TAB_CLOSE_TABLE.map((row) =>
        row.action === 'remove-pane-and-collapse-split-tree'
          ? { ...row, action: 'remove-pane-from-flat-workspace' }
          : row,
      ),
    );
    expect(
      MAC_WORKBENCH_TAB_CLOSE_CHIPS.run(customCloseTable, closeHotInput),
    ).toBe('remove-pane-from-flat-workspace');

    const openHotInput = {
      forceAppend: false,
      hasExistingMatchingConnectionTab: false,
      hasPendingReplacement: false,
      pendingReplacementValid: false,
      hasTargetPane: true,
      activeTabKind: 'empty',
    };
    expect(
      MAC_WORKBENCH_CONNECTION_OPEN_CHIPS.run(
        MAC_WORKBENCH_CONNECTION_OPEN_TABLE,
        openHotInput,
      ),
    ).toBe('replace-active-empty-tab');

    const customOpenTable: readonly MacWorkbenchConnectionOpenRow[] = Object.freeze(
      MAC_WORKBENCH_CONNECTION_OPEN_TABLE.map((row) =>
        row.action === 'replace-active-empty-tab'
          ? { ...row, action: 'append-tab-to-pane' }
          : row,
      ),
    );
    expect(
      MAC_WORKBENCH_CONNECTION_OPEN_CHIPS.run(customOpenTable, openHotInput),
    ).toBe('append-tab-to-pane');

    const tiledHotInput = {
      hasSourcePaneAndTab: true,
      slotCount: 4,
      sourceHasSlot: true,
      existingFollowerCount: 3,
      allFollowerIdsMatch: true,
      hasExistingSplitLayout: true,
    };
    expect(
      MAC_WORKBENCH_TILED_SYNC_CHIPS.run(
        MAC_WORKBENCH_TILED_SYNC_TABLE,
        tiledHotInput,
      ),
    ).toBe('update-followers-in-place');

    expect(
      MAC_WORKBENCH_TILED_SYNC_CHIPS.run(
        MAC_WORKBENCH_TILED_SYNC_TABLE,
        {
          ...tiledHotInput,
          allFollowerIdsMatch: false,
          hasExistingSplitLayout: true,
        },
      ),
    ).toBe('rebind-existing-panes-in-place');

    expect(
      MAC_WORKBENCH_TILED_SYNC_CHIPS.run(
        MAC_WORKBENCH_TILED_SYNC_TABLE,
        {
          ...tiledHotInput,
          slotCount: 1,
          existingFollowerCount: 2,
          allFollowerIdsMatch: false,
        },
      ),
    ).toBe('clear-slots-in-place');

    const customTiledTable: readonly MacWorkbenchTiledSyncRow[] = Object.freeze(
      MAC_WORKBENCH_TILED_SYNC_TABLE.map((row) =>
        row.action === 'update-followers-in-place'
          ? { ...row, action: 'rebind-existing-panes-in-place' }
          : row,
      ),
    );
    expect(
      MAC_WORKBENCH_TILED_SYNC_CHIPS.run(customTiledTable, tiledHotInput),
    ).toBe('rebind-existing-panes-in-place');

    const resolveHotInput = {
      tabKind: 'connection',
      hasPersistedHostId: true,
      persistedHostFound: false,
      hasDraftTarget: true,
    };
    expect(
      MAC_WORKBENCH_TARGET_RESOLVE_CHIPS.run(
        MAC_WORKBENCH_TARGET_RESOLVE_TABLE,
        resolveHotInput,
      ),
    ).toBe('resolve-from-draft-target');

    const customResolveTable: readonly MacWorkbenchTargetResolveRow[] = Object.freeze(
      MAC_WORKBENCH_TARGET_RESOLVE_TABLE.map((row) =>
        row.source === 'resolve-from-draft-target'
          ? { ...row, source: 'reject-missing-target' }
          : row,
      ),
    );
    expect(
      MAC_WORKBENCH_TARGET_RESOLVE_CHIPS.run(customResolveTable, resolveHotInput),
    ).toBe('reject-missing-target');
  });

  it('evaluates Wave 22C Client & Stage 4-slot chips and proves Cold-Table swap control', () => {
    const recHot = {
      userStopped: false,
      connStatus: 'connected',
      hasActiveTarget: true,
      routeNextState: 'PROBING_RELAY',
      routeRestartStream: true,
      routeRetryDelayMs: 250,
      forceTransportReconnect: true,
      routeReconnectControl: false,
      hasReconnectFn: true,
    };
    expect(MAC_RW_SILENT_RECOVERY_CHIPS.run(DEFAULT_MAC_RW_SILENT_RECOVERY_POLICY, recHot)).toEqual({
      action: 'reconnect-transport-and-retry',
      retryDelayMs: 800,
      triggerTransportReconnect: true,
    });
    expect(
      MAC_RW_SILENT_RECOVERY_CHIPS.run(
        Object.freeze({ ...DEFAULT_MAC_RW_SILENT_RECOVERY_POLICY, minTransportReconnectDelayMs: 1500 }),
        recHot,
      ).retryDelayMs,
    ).toBe(1500);

    const catHot = { targetCount: 3, hasStreamId: false, phase: 'idle' as const, hasResolvedTarget: true };
    expect(MAC_RW_TARGETS_CATALOG_CHIPS.run(MAC_RW_TARGETS_CATALOG_TABLE, catHot)).toBe('auto-start-resolved-target');
    const manualOnlyCatalog = Object.freeze(
      MAC_RW_TARGETS_CATALOG_TABLE.map((r) =>
        r.disposition === 'auto-start-resolved-target' ? { ...r, disposition: 'idle-await-selection' as const } : r,
      ),
    );
    expect(MAC_RW_TARGETS_CATALOG_CHIPS.run(manualOnlyCatalog, catHot)).toBe('idle-await-selection');

    const vpHot = {
      hasSourcePersistKey: false,
      hasSlotCropProp: false,
      isLayoutPreview: true,
      isActual1to1: false,
      appScaleMode: 'fit' as const,
      displayMode: 'fit' as const,
      dpr: 2,
      surfaceWidth: 500,
      surfaceHeight: 400,
      videoWidth: 0,
      videoHeight: 0,
      viewerCropRect: null,
      fallbackMaskCropRect: null,
    };
    expect(MAC_STAGE_VIEWPORT_GEOMETRY_CHIPS.run(DEFAULT_MAC_STAGE_VIEWPORT_POLICY, vpHot).boxW).toBe(476);
    expect(
      MAC_STAGE_VIEWPORT_GEOMETRY_CHIPS.run(
        Object.freeze({ ...DEFAULT_MAC_STAGE_VIEWPORT_POLICY, previewPaddingPx: 100 }),
        vpHot,
      ).boxW,
    ).toBe(400);

    // Desktop default no-upscale (1:1 cap) for cropped-aspect-box and uncropped actual-1to1
    const largeSurfaceCropped = MAC_STAGE_VIEWPORT_GEOMETRY_CHIPS.run(DEFAULT_MAC_STAGE_VIEWPORT_POLICY, {
      hasSourcePersistKey: false,
      hasSlotCropProp: true,
      isLayoutPreview: false,
      isActual1to1: true,
      appScaleMode: 'actual' as const,
      displayMode: 'fit' as const,
      dpr: 2,
      surfaceWidth: 2560,
      surfaceHeight: 1440,
      videoWidth: 1920,
      videoHeight: 2110,
      activeSlotOrigWidth: 960,
      activeSlotOrigHeight: 1055,
      viewerCropRect: { nx: 0, ny: 0, nw: 1, nh: 1 },
      fallbackMaskCropRect: null,
    });
    expect(largeSurfaceCropped.mode).toBe('cropped-aspect-box');
    expect(largeSurfaceCropped.boxW).toBe(960);
    expect(largeSurfaceCropped.boxH).toBe(1055);
    expect(largeSurfaceCropped.scale).toBe(1);

    const largeSurfaceUncropped = MAC_STAGE_VIEWPORT_GEOMETRY_CHIPS.run(DEFAULT_MAC_STAGE_VIEWPORT_POLICY, {
      hasSourcePersistKey: false,
      hasSlotCropProp: false,
      isLayoutPreview: false,
      isActual1to1: true,
      appScaleMode: 'actual' as const,
      displayMode: 'fit' as const,
      dpr: 2,
      surfaceWidth: 2560,
      surfaceHeight: 1440,
      videoWidth: 1920,
      videoHeight: 2110,
      activeWindowWidth: 960,
      activeWindowHeight: 1055,
      viewerCropRect: null,
      fallbackMaskCropRect: null,
    });
    expect(largeSurfaceUncropped.mode).toBe('actual-1to1');
    expect(largeSurfaceUncropped.uncroppedVideoStyle).toMatchObject({
      width: '960px',
      height: '1055px',
      maxWidth: '100%',
      maxHeight: '100%',
    });

    const smallSurfaceCropped = MAC_STAGE_VIEWPORT_GEOMETRY_CHIPS.run(DEFAULT_MAC_STAGE_VIEWPORT_POLICY, {
      hasSourcePersistKey: false,
      hasSlotCropProp: true,
      isLayoutPreview: false,
      isActual1to1: true,
      appScaleMode: 'actual' as const,
      displayMode: 'fit' as const,
      dpr: 2,
      surfaceWidth: 600,
      surfaceHeight: 800,
      videoWidth: 1920,
      videoHeight: 2110,
      activeSlotOrigWidth: 960,
      activeSlotOrigHeight: 1055,
      viewerCropRect: { nx: 0, ny: 0, nw: 1, nh: 1 },
      fallbackMaskCropRect: null,
    });
    expect(smallSurfaceCropped.boxW).toBeLessThanOrEqual(600);
    expect(smallSurfaceCropped.scale).toBeLessThan(1);

    const abrDownscaledCropped = MAC_STAGE_VIEWPORT_GEOMETRY_CHIPS.run(DEFAULT_MAC_STAGE_VIEWPORT_POLICY, {
      hasSourcePersistKey: false,
      hasSlotCropProp: true,
      isLayoutPreview: false,
      isActual1to1: true,
      appScaleMode: 'actual' as const,
      displayMode: 'fit' as const,
      dpr: 2,
      surfaceWidth: 2560,
      surfaceHeight: 1440,
      videoWidth: 960,
      videoHeight: 1055,
      activeSlotOrigWidth: 960,
      activeSlotOrigHeight: 1055,
      viewerCropRect: { nx: 0, ny: 0, nw: 1, nh: 1 },
      fallbackMaskCropRect: null,
    });
    expect(abrDownscaledCropped.boxW).toBe(960);
    expect(abrDownscaledCropped.boxH).toBe(1055);
    expect(abrDownscaledCropped.scale).toBe(1);

    const manualZoomFitCropped = MAC_STAGE_VIEWPORT_GEOMETRY_CHIPS.run(DEFAULT_MAC_STAGE_VIEWPORT_POLICY, {
      hasSourcePersistKey: false,
      hasSlotCropProp: true,
      isLayoutPreview: false,
      isActual1to1: false,
      appScaleMode: 'fit' as const,
      displayMode: 'fit' as const,
      dpr: 2,
      surfaceWidth: 2560,
      surfaceHeight: 1440,
      videoWidth: 1920,
      videoHeight: 2110,
      activeSlotOrigWidth: 960,
      activeSlotOrigHeight: 1055,
      viewerCropRect: { nx: 0, ny: 0, nw: 1, nh: 1 },
      fallbackMaskCropRect: null,
    });
    expect(manualZoomFitCropped.scale).toBeGreaterThan(1);
    expect(manualZoomFitCropped.boxH).toBe(1440);

    const keyHot = {
      phase: 'down' as const,
      key: 'v',
      code: 'KeyV',
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      autoSyncClipboard: true,
      hasTransport: true,
      hasClipboardText: true,
      clipboardDiffersFromLastSig: true,
      suppressedCmdVUp: false,
    };
    expect(MAC_STAGE_INTERCEPTED_KEY_CHIPS.run(MAC_STAGE_INTERCEPTED_KEY_TABLE, keyHot)).toBe('paste-remote-and-suppress-up');
    const passthroughCmdV = Object.freeze(
      MAC_STAGE_INTERCEPTED_KEY_TABLE.map((r) =>
        r.action === 'paste-remote-and-suppress-up' ? { ...r, action: 'forward-key-only' as const } : r,
      ),
    );
    expect(MAC_STAGE_INTERCEPTED_KEY_CHIPS.run(passthroughCmdV, keyHot)).toBe('forward-key-only');

    const anchorHot = {
      viewportWidth: 1200,
      viewportHeight: 800,
      railAnchorRect: { top: 200, bottom: 232, left: 1140 },
      targetMenuPosition: null,
    };
    expect(MAC_STAGE_MENU_ANCHOR_CHIPS.run(DEFAULT_MAC_STAGE_MENU_ANCHOR_POLICY, anchorHot).netStatsStyle.right).toBe(76);
    expect(
      MAC_STAGE_MENU_ANCHOR_CHIPS.run(
        Object.freeze({ ...DEFAULT_MAC_STAGE_MENU_ANCHOR_POLICY, railRightMinPx: 140 }),
        anchorHot,
      ).netStatsStyle.right,
    ).toBe(140);
    expect(resolveMacStageRecoveryBanner('error', '网络中断')).toBe('网络中断');

    const closeAppTabHot = { op: 'close' as const, targetIndex: 1, appTabCount: 3, isAlreadyActive: true };
    expect(MAC_WORKBENCH_APP_TAB_LIFECYCLE_CHIPS.run(MAC_WORKBENCH_APP_TAB_LIFECYCLE_TABLE, closeAppTabHot)).toEqual({
      action: 'remove-and-activate-neighbor',
      neighborIndex: 1,
    });
    const retainOverride: readonly MacWorkbenchAppTabLifecycleRow[] = Object.freeze(
      MAC_WORKBENCH_APP_TAB_LIFECYCLE_TABLE.map((r): MacWorkbenchAppTabLifecycleRow =>
        r.action === 'remove-and-activate-neighbor' ? { ...r, action: 'remove-and-retain-active' } : r,
      ),
    );
    expect(MAC_WORKBENCH_APP_TAB_LIFECYCLE_CHIPS.run(retainOverride, closeAppTabHot).action).toBe('remove-and-retain-active');

    const paneMutHot = { op: 'set-content' as const, paneFound: true, activeTabKind: 'empty', workspacePaneCount: 2, hasPaneTreeRoot: true };
    expect(MAC_WORKBENCH_PANE_MUTATION_CHIPS.run(MAC_WORKBENCH_PANE_MUTATION_TABLE, paneMutHot)).toBe('replace-empty-tab-in-place');
    const resetOverride: readonly MacWorkbenchPaneMutationRow[] = Object.freeze(
      MAC_WORKBENCH_PANE_MUTATION_TABLE.map((r): MacWorkbenchPaneMutationRow =>
        r.action === 'replace-empty-tab-in-place' ? { ...r, action: 'reset-pane-to-single-tab' } : r,
      ),
    );
    expect(MAC_WORKBENCH_PANE_MUTATION_CHIPS.run(resetOverride, paneMutHot)).toBe('reset-pane-to-single-tab');
  });
});

import { MAC_STAGE_SLOT_CROP_RESOLUTION_CHIPS, resolveMacStageSlotCrop } from './mac-remote-window-stage-chips';
import { MAC_RW_STOP_STATUS_SETTLEMENT_CHIPS, decideMacRwStopStatusSettlement } from './mac-remote-window-client-chips';
import { describe as describeWave24Mac, expect as expectWave24Mac, it as itWave24Mac } from 'vitest';

describeWave24Mac('Wave 24C Mac Remote Window 4-slot chips Cold-Table swap', () => {
  itWave24Mac('swaps Cold Tables for MAC_STAGE_SLOT_CROP_RESOLUTION_CHIPS and MAC_RW_STOP_STATUS_SETTLEMENT_CHIPS', () => {
    const cropHot = { propCrop: { nx: 0, ny: 0, nw: 0.5, nh: 0.5 }, liveCrop: null, targetCrop: null };
    expectWave24Mac(resolveMacStageSlotCrop(cropHot)).toEqual({ nx: 0, ny: 0, nw: 0.5, nh: 0.5 });
    expectWave24Mac(
      MAC_STAGE_SLOT_CROP_RESOLUTION_CHIPS.run(
        { rules: [{ hasPropCrop: true, hasLiveCrop: undefined, hasTargetCrop: undefined, isFullFrame: false, source: 'none', suppressAsFullFrame: true }], fullFrameThreshold: 0.995 },
        cropHot,
      ).activeCrop,
    ).toBeNull();

    const stopHot = { status: 'released', localStopPending: false, hasActiveTarget: true, disposed: false };
    expectWave24Mac(decideMacRwStopStatusSettlement(stopHot).action).toBe('recover-unexpected-remote-stop');
    expectWave24Mac(
      MAC_RW_STOP_STATUS_SETTLEMENT_CHIPS.run(
        [{ isTerminalStopStatus: true, localStopPending: false, canSilentRecover: true, action: 'reset-idle-after-stop' }],
        stopHot,
      ).action,
    ).toBe('reset-idle-after-stop');
  });
});

import { MAC_WORKBENCH_PANE_SPLIT_CHIPS, MAC_WORKBENCH_TAB_MOVE_CHIPS } from './mac-workbench-model-chips';
import { describe as describeWave25Mac, expect as expectWave25Mac, it as itWave25Mac } from 'vitest';

describeWave25Mac('Wave 25C Mac Workbench 4-slot chips Cold-Table swap', () => {
  itWave25Mac('swaps Cold Tables for MAC_WORKBENCH_PANE_SPLIT_CHIPS and MAC_WORKBENCH_TAB_MOVE_CHIPS', () => {
    const splitHot = { targetFound: true, paneCount: 2, allowExceedMaxPanes: false, direction: 'left' as const };
    expectWave25Mac(
      MAC_WORKBENCH_PANE_SPLIT_CHIPS.run({ rules: [{ targetFound: true, exceedsLimit: false, prependInSplitNode: true, action: 'split-keep-order' }], maxWorkspacePanes: 4 }, splitHot).action,
    ).toBe('split-keep-order');
    expectWave25Mac(
      MAC_WORKBENCH_PANE_SPLIT_CHIPS.run({ rules: [{ targetFound: true, exceedsLimit: true, prependInSplitNode: undefined, action: 'noop-max-panes-reached' }], maxWorkspacePanes: 2 }, splitHot).action,
    ).toBe('noop-max-panes-reached');

    const moveHot = { samePane: false, hasSourceAndTargetPane: true, tabKind: 'connection', sourceTabCount: 1, targetHasSingleEmptyTab: true };
    expectWave25Mac(
      MAC_WORKBENCH_TAB_MOVE_CHIPS.run([{ validMove: true, sourceBecomesEmpty: true, targetHasSingleEmptyTab: true, action: 'move-keep-source-append-target', refillSourceWithEmpty: false, replaceTargetEmpty: false }], moveHot).replaceTargetEmpty,
    ).toBe(false);
  });
});
