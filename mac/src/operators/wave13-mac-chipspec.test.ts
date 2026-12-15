import { describe, expect, it } from 'vitest';
import {
  MAC_RW_ICE_CANDIDATE_POLICY_CHIPS,
  MAC_RW_ICE_CANDIDATE_POLICY_TABLE,
  MAC_RW_ICE_PATH_LABEL_CHIPS,
  MAC_RW_ICE_PATH_LABEL_TABLE,
  MAC_RW_STREAM_START_MODE_CHIPS,
  MAC_RW_STREAM_START_MODE_TABLE,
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
  MAC_WORKBENCH_TILED_SYNC_CHIPS,
  MAC_WORKBENCH_TILED_SYNC_TABLE,
  type MacWorkbenchConnectionOpenRow,
  type MacWorkbenchTabCloseRow,
  type MacWorkbenchTargetResolveRow,
  type MacWorkbenchTiledSyncRow,
} from './mac-workbench-model-chips';

describe('Wave 13 Mac Chip Spec Conformance (MacRemoteWindowClient & WorkbenchModel)', () => {
  it('enforces frozen Cold Tables and 2-stage Pure SESE graphs across all 8 Mac circuits', () => {
    const tables = [
      MAC_RW_ICE_CANDIDATE_POLICY_TABLE,
      MAC_RW_ICE_PATH_LABEL_TABLE,
      MAC_RW_TRANSPORT_RECOVERY_TABLE,
      MAC_RW_STREAM_START_MODE_TABLE,
      MAC_WORKBENCH_TAB_CLOSE_TABLE,
      MAC_WORKBENCH_CONNECTION_OPEN_TABLE,
      MAC_WORKBENCH_TILED_SYNC_TABLE,
      MAC_WORKBENCH_TARGET_RESOLVE_TABLE,
    ];
    for (const table of tables) {
      expect(Object.isFrozen(table)).toBe(true);
      expect(table.length).toBeGreaterThanOrEqual(3);
    }

    const circuits = [
      MAC_RW_ICE_CANDIDATE_POLICY_CHIPS,
      MAC_RW_ICE_PATH_LABEL_CHIPS,
      MAC_RW_TRANSPORT_RECOVERY_CHIPS,
      MAC_RW_STREAM_START_MODE_CHIPS,
      MAC_WORKBENCH_TAB_CLOSE_CHIPS,
      MAC_WORKBENCH_CONNECTION_OPEN_CHIPS,
      MAC_WORKBENCH_TILED_SYNC_CHIPS,
      MAC_WORKBENCH_TARGET_RESOLVE_CHIPS,
    ];
    for (const circuit of circuits) {
      const inspected = circuit.inspect();
      expect(inspected.graph.nodes).toHaveLength(2);
      expect(inspected.execution).toHaveLength(2);
      expect(inspected.execution.every((step) => step.effect === 'Pure')).toBe(true);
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

    // Chip Spec §3.2 Table-Swap Control Proof: allow IPv6 under 'auto' via custom Cold Table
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
    // 1. Tab close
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

    // 2. Connection open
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

    // 3. Tiled sync
    const tiledHotInput = {
      hasSourcePaneAndTab: true,
      slotCount: 4,
      sourceHasSlot: true,
      existingFollowerCount: 3,
      allFollowerIdsMatch: true,
    };
    expect(
      MAC_WORKBENCH_TILED_SYNC_CHIPS.run(
        MAC_WORKBENCH_TILED_SYNC_TABLE,
        tiledHotInput,
      ),
    ).toBe('update-followers-in-place');

    const customTiledTable: readonly MacWorkbenchTiledSyncRow[] = Object.freeze(
      MAC_WORKBENCH_TILED_SYNC_TABLE.map((row) =>
        row.action === 'update-followers-in-place'
          ? { ...row, action: 'rebuild-two-row-grid' }
          : row,
      ),
    );
    expect(
      MAC_WORKBENCH_TILED_SYNC_CHIPS.run(customTiledTable, tiledHotInput),
    ).toBe('rebuild-two-row-grid');

    // 4. Target resolve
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
});
