import { describe, expect, it } from 'vitest';
import {
  evalV3ChipCold,
  getV3ChipWasmDiagnostics,
  makeV3Chip,
  type V3ChipColdOp,
} from './v3-chip-wasm';

describe('v3-chip-wasm zero-import bridge', () => {
  it('loads with zero host imports and authoritative protocol metadata', () => {
    const diag = getV3ChipWasmDiagnostics();
    expect(diag.abiVersion).toBe(1);
    expect(diag.importCount).toBe(0);
    expect(diag.protocolMajor).toBe(3);
    expect(diag.rexApiRevision).toBe(24);
  });

  it('evaluates all 13 Domain 1 (l1-file-hub) cold ops', () => {
    expect(
      evalV3ChipCold<unknown, { outcome: string }>('external_drop_outcome', {
        has_active_remote_panel: true,
        choice: 'open-remote',
      }),
    ).toEqual({ outcome: 'upload-and-open-remote' });

    expect(
      evalV3ChipCold<unknown, { disposition: string; is_executable: boolean }>(
        'remote_file_open_disposition',
        { file_name: 'payload.apk' },
      ),
    ).toEqual({ disposition: 'reveal-in-manager', is_executable: true });

    expect(
      evalV3ChipCold<unknown, { file_name: string }>('collision_free_file_name', {
        existing_names: ['archive.tar.gz'],
        file_name: 'archive.tar.gz',
      }),
    ).toEqual({ file_name: 'archive (2).tar.gz' });

    expect(
      evalV3ChipCold<unknown, { indices: number[] }>('file_hub_audience_indices', {
        item_targets: [['phone'], ['desktop'], []],
        current_device_keys: ['phone'],
        show_all: false,
      }),
    ).toEqual({ indices: [0, 2] });

    expect(
      evalV3ChipCold<unknown, { primary: string; sign: number }>('file_hub_sort_rule', {
        field: 'time',
        direction: 'asc',
      }),
    ).toEqual({ primary: 'time', sign: 1 });

    expect(
      evalV3ChipCold<unknown, { intent: string }>('file_entry_open_intent', {
        is_directory: true,
        can_preview_text: false,
        browser_mode: false,
      }),
    ).toEqual({ intent: 'enter-directory' });

    expect(
      evalV3ChipCold<unknown, { action: string; retry_delay_ms: number }>(
        'file_verification_fast_path',
        {
          open: true,
          fast_path_target: { remote_path: '/a', file_name: 'miss.txt', size: null },
          daemon_file_scope_id: 'scope-1',
          current_remote_path: '/a',
          remote_entries: [],
        },
      ),
    ).toMatchObject({ action: 'schedule-remote-list-retry', retry_delay_ms: 350 });

    expect(
      evalV3ChipCold<unknown, { view_state: string; error_text: string }>('remote_panel_state', {
        remote_loading: false,
        remote_error: null,
        visible_entry_count: 3,
      }),
    ).toEqual({ view_state: 'entries', error_text: '' });

    expect(
      evalV3ChipCold<unknown, { view_state: string }>('local_panel_state', {
        local_loading: false,
        local_permission_granted: true,
        visible_entry_count: 0,
      }),
    ).toMatchObject({ view_state: 'empty' });

    expect(
      evalV3ChipCold<unknown, { action: string }>('download_start_admission', {
        disposed: false,
        probe_generation: 2,
        open_download_generation: 1,
        intent_scope_id: 's',
        session_scope_id: 's',
        has_resolved_destination: true,
        binary_download_enabled: true,
        has_fetch_binary_file: true,
      }),
    ).toEqual({ action: 'reject-generation-changed' });

    expect(
      evalV3ChipCold<unknown, { action: string; chunk_byte_length: number }>(
        'preview_chunk_admission',
        { chunk_index: 0, total_chunks: 1, data_base64: 'aGVsbG8=' },
      ),
    ).toMatchObject({ action: 'accept-preview-chunk', chunk_byte_length: 5 });

    expect(
      evalV3ChipCold<unknown, { action: string; chunk_byte_length: number }>(
        'download_chunk_admission',
        {
          has_active_assembly: true,
          chunk_index: 0,
          total_chunks: 1,
          data_base64: 'aGVsbG8=',
          expected_chunks: 1,
          existing_chunk_data: null,
        },
      ),
    ).toEqual({ action: 'accept-download-chunk', chunk_byte_length: 5 });

    expect(
      evalV3ChipCold<unknown, { outcome: string; error_message: string | null }>(
        'download_completion_policy',
        {
          expected_chunks: 1,
          ordered_chunks: ['aGVsbG8='],
          tracked_total_bytes: 5,
          tracked_received_bytes: 5,
          reported_total_bytes: 5,
        },
      ),
    ).toEqual({ outcome: 'integrity-ok', error_message: null });
  });

  it('evaluates all 4 Domain 6 (app_update_policy) cold ops', () => {
    expect(
      evalV3ChipCold<unknown, { source: string; ota_state: string }>(
        'app_update_ota_state_resolve',
        {
          stage_ota_state: 'IDLE',
          installing: true,
          checking: false,
          has_available_manifest: false,
        },
      ),
    ).toMatchObject({ source: 'active-installing', ota_state: 'DOWNLOADING' });

    expect(
      evalV3ChipCold<unknown, { network_class: string; rank: number }>(
        'app_update_candidate_priority',
        { manifest_url: 'http://192.168.1.5:3333/latest.json', manifest_source: 'server-connected' },
      ),
    ).toMatchObject({ network_class: 'lan-direct-priority', rank: 0 });

    expect(
      evalV3ChipCold<unknown, { source: string; resolved_url: string }>(
        'app_update_route_manifest',
        {
          persisted_url: 'http://saved/latest.json',
          manifest_source: 'user-saved',
          route_resolved_path: 'rtc-relay',
          tailscale_candidate_url: '',
          relay_candidate_url: 'http://relay/latest.json',
          exact_endpoint_candidate_url: '',
          explicitly_selected: true,
          has_active_route: true,
          has_candidates: true,
        },
      ),
    ).toMatchObject({ source: 'persisted-pinned-url', resolved_url: 'http://saved/latest.json' });

    expect(
      evalV3ChipCold<unknown, { available_disposition: string; update_available: boolean }>(
        'app_update_check_projection',
        {
          suppressed_reason: 'none',
          manifest_version_code: 3861,
          runtime_version_code: 3860,
          rollback_source_version_code: null,
          manual_check: true,
        },
      ),
    ).toMatchObject({ available_disposition: 'expose-resolved-manifest', update_available: true });
  });

  it('evaluates all 13 Wave A2 transport and terminal cold ops via makeV3Chip', () => {
    const liveness = makeV3Chip<unknown, { action: string; tailscaleUsable: boolean; recordFailure: boolean }>(
      'tailscale_liveness_verdict',
    );
    expect(
      liveness({
        hasTailscaleIp: true,
        probeResponded: false,
        probeTimeoutMs: 1500,
        webrtcAvailable: true,
      }),
    ).toEqual({
      tailscaleUsable: false,
      action: 'fallback-to-webrtc',
      recordFailure: true,
      effectiveTimeoutMs: 1500,
    });

    expect(
      evalV3ChipCold<unknown, { action: string; holdMs: number }>('route_commit_preference', {
        candidateRank: 3,
        highestInFlightRank: 4,
        webrtcInFlight: true,
        holdElapsedMs: 200,
      }),
    ).toEqual({ action: 'hold-for-higher-rank', holdMs: 1000 });

    expect(
      evalV3ChipCold<unknown, { graceMs: number }>('traversal_rtc_disconnected_grace', {
        signalOpen: false,
      }),
    ).toEqual({ graceMs: 1500 });

    expect(
      evalV3ChipCold<unknown, { delayMs: number }>('traversal_reconnect_delay', { attempt: 3 }),
    ).toEqual({ delayMs: 2400 });

    expect(
      evalV3ChipCold<unknown, { timeoutMs: number }>('traversal_candidate_timeout', {
        kind: 'rtc',
        path: 'rtc-direct',
        healthStatus: 'failure',
      }),
    ).toEqual({ timeoutMs: 3000 });

    expect(
      evalV3ChipCold<unknown, { action: string; category: string }>(
        'traversal_initial_failure_classify',
        { kind: 'ws-close', numericCode: 4001 },
      ),
    ).toMatchObject({ action: 'terminate', category: 'auth' });

    expect(
      evalV3ChipCold<unknown, { allowed: boolean; isTailscale: boolean }>(
        'traversal_ice_candidate_eval',
        { candidate: 'candidate:1 1 UDP 1 100.64.0.9 9 typ host', address: '100.64.0.9' },
      ),
    ).toMatchObject({ allowed: false, isTailscale: true });

    expect(
      evalV3ChipCold<unknown, { sdp: string }>('traversal_strip_rtc_direct_sdp', {
        sdp: 'v=0\r\na=candidate:1 1 UDP 1 100.64.0.9 9 typ host\r\na=candidate:2 1 UDP 1 192.168.1.9 9 typ host\r\n',
      }).sdp,
    ).toContain('192.168.1.9');

    expect(
      evalV3ChipCold<unknown, { applied: boolean; snapshot: { phase: string } }>(
        'foreground_resume_step',
        { snapshot: { phase: 'idle' }, eventKind: 'start', nowMs: 1000 },
      ),
    ).toMatchObject({ applied: true, snapshot: { phase: 'probing-ws' } });

    expect(
      evalV3ChipCold<unknown, { mode: string; axis: string }>('terminal_layout_profile_resolve', {
        viewportWidth: 390,
        viewportHeight: 844,
        rawMode: 'vertical',
        splitVisible: false,
        sessionGroupVisible: true,
      }),
    ).toMatchObject({ mode: 'vertical', axis: 'vertical' });

    expect(
      evalV3ChipCold<unknown, { label: string }>('terminal_quickbar_mic_label', {
        virtualMicActive: false,
        virtualMicPending: true,
      }),
    ).toEqual({ label: '麦…' });

    expect(
      evalV3ChipCold<unknown, { op: string; primaryAction: string }>('tmux_picker_policy_eval', {
        op: 'row-view',
        remotePresent: true,
        hasOpenTab: true,
      }),
    ).toMatchObject({ op: 'row-view', primaryAction: 'enter-open-tab' });

    expect(
      evalV3ChipCold<unknown, { op: string; ansiSequence: string }>(
        'live_tui_runtime_policy_eval',
        { op: 'tool-action-route', primary: 'scroll-down' },
      ),
    ).toMatchObject({ op: 'tool-action-route', ansiSequence: '\u001b[6~' });
  });

  it('evaluates all 8 Wave A3 remote window cold ops (39..=46)', () => {
    expect(
      evalV3ChipCold<unknown, { spec: { ctrlKey: boolean } }>('virtual_controls_eval', {
        op: 'parse-key-expression',
        raw: 'Ctrl+C',
      }).spec.ctrlKey,
    ).toBe(true);

    expect(
      evalV3ChipCold<unknown, { source: string }>('host_stream_control_eval', {
        op: 'resolve',
        liveControl: null,
        relayHostControl: null,
      }).source,
    ).toBe('none');

    expect(
      evalV3ChipCold<unknown, { action: string }>('webrtc_diagnostics_eval', {
        op: 'peer-state-action',
        connectionState: 'disconnected',
      }).action,
    ).toBe('start-grace');

    expect(
      evalV3ChipCold<unknown, { pixels: { width: number; height: number } }>(
        'remote_window_stage_misc_eval',
        { op: 'compute-display-pixels', screenW: 390, screenH: 844, devicePixelRatio: 2 },
      ).pixels,
    ).toEqual({ width: 780, height: 1688 });

    expect(
      evalV3ChipCold<unknown, { value: number }>('remote_window_overlay_geometry_eval', {
        op: 'clamp-float',
        value: 20,
        min: 0,
        max: 10,
      }).value,
    ).toBe(10);

    expect(
      evalV3ChipCold<unknown, { order: string }>('remote_window_bottom_docks_eval', {
        op: 'quick-strip-order',
        imeOpen: true,
      }).order,
    ).toBe('user-first');

    expect(
      evalV3ChipCold<unknown, { mode: string }>('remote_window_overlay_helpers_eval', {
        op: 'locked-mode',
        phase: 'targetLocked',
        mode: 'floating',
      }).mode,
    ).toBe('locked-floating');

    expect(
      evalV3ChipCold<unknown, { allowed: boolean }>('remote_window_message_misc_eval', {
        op: 'can-pipeline-reliable-input',
        inFlightKinds: ['key'],
        nextKind: 'key',
        sameScope: true,
      }).allowed,
    ).toBe(true);
    expect(
      evalV3ChipCold<unknown, { allowed: boolean }>('remote_window_message_misc_eval', {
        op: 'can-pipeline-reliable-input',
        inFlightKinds: ['text'],
        nextKind: 'text',
        sameScope: true,
      }).allowed,
    ).toBe(true);
    expect(
      evalV3ChipCold<unknown, { allowed: boolean }>('remote_window_message_misc_eval', {
        op: 'can-pipeline-reliable-input',
        inFlightKinds: ['key', 'text'],
        nextKind: 'text',
        sameScope: true,
      }).allowed,
    ).toBe(true);
    expect(
      evalV3ChipCold<unknown, { allowed: boolean }>('remote_window_message_misc_eval', {
        op: 'can-pipeline-reliable-input',
        inFlightKinds: ['key', 'text'],
        nextKind: 'key',
        sameScope: true,
      }).allowed,
    ).toBe(true);
    expect(
      evalV3ChipCold<unknown, { allowed: boolean }>('remote_window_message_misc_eval', {
        op: 'can-pipeline-reliable-input',
        inFlightKinds: ['text'],
        nextKind: 'click',
        sameScope: true,
      }).allowed,
    ).toBe(false);
  });

  it('evaluates all 8 Wave A4 remote window and workspace cold ops (47..=54)', () => {
    expect(
      evalV3ChipCold<unknown, { command: string }>('remote_audio_eval', {
        op: 'command',
        streaming: true,
        desiredEnabled: true,
        active: false,
        routeChanged: false,
        needsInitialStop: false,
      }).command,
    ).toBe('start');

    expect(
      evalV3ChipCold<unknown, { cols: number; rows: number }>('atlas_view_eval', {
        op: 'near-square-grid',
        windowCount: 4,
        cellW: 10,
        cellH: 12,
      }),
    ).toEqual({ cols: 2, rows: 2 });

    expect(
      evalV3ChipCold<unknown, { isTarget: boolean }>('touch_host_controls_eval', {
        op: 'is-target',
        videoKind: 'android-display',
      }).isTarget,
    ).toBe(true);

    expect(
      evalV3ChipCold<unknown, { isTouch: boolean }>('touch_host_controls_eval', {
        op: 'is-touch-host-or-target',
        hostCapabilities: ['android-host'],
      }).isTouch,
    ).toBe(true);

    expect(
      evalV3ChipCold<unknown, { capBps: number }>('video_quality_eval', {
        op: 'resolve-cap-bps',
        mbps: 8,
      }).capBps,
    ).toBe(8_000_000);

    expect(
      evalV3ChipCold<unknown, { plan: { activePaneId: string; paneIds: string[] } }>(
        'workspace_split_eval',
        {
          op: 'set-quad-layout',
          panes: [
            { id: 'p1', tabCount: 1 },
            { id: 'p2', tabCount: 0 },
          ],
          preferredActiveId: 'p2',
        },
      ).plan,
    ).toMatchObject({ activePaneId: 'p1', paneIds: ['p1'] });

    expect(
      evalV3ChipCold<unknown, { action: string }>('workspace_stream_target_eval', {
        op: 'resolve-target',
        exactCount: 1,
        exactOffScreen: true,
        canonicalAvailable: true,
      }).action,
    ).toBe('rebind');

    expect(
      evalV3ChipCold<unknown, { badge: string }>('connections_home_eval', {
        op: 'host-badge',
        hasRelayRtcCandidate: false,
        tagsLower: '',
        endpoint: '100.66.1.82:3333',
      }).badge,
    ).toBe('Tailscale 线路');

    expect(
      evalV3ChipCold<unknown, { action: string }>('preview_rail_eval', {
        op: 'clipboard-idempotent-sync',
        contentHash: 'abc',
        lastAppliedFromHubHash: 'abc',
      }).action,
    ).toBe('ignore-hub-echo');
  });

  it('evaluates all 6 Wave A5 cold ops (55..=60)', () => {
    expect(
      evalV3ChipCold<unknown, { isIpLiteral: boolean }>('diagnostics_session_eval', {
        op: 'is-ip-literal',
        host: '100.77.11.8',
      }).isIpLiteral,
    ).toBe(true);

    expect(
      evalV3ChipCold<unknown, { status: string }>('session_stores_eval', {
        op: 'repair-step',
        status: 'pending',
        repairOp: 'record-dispatch',
      }).status,
    ).toBe('dispatched');

    expect(
      evalV3ChipCold<unknown, { health: string }>('rw_semantics_misc_eval', {
        op: 'receiver-peer-health',
        connectionState: 'connected',
        iceConnectionState: 'failed',
      }).health,
    ).toBe('dead');

    expect(
      evalV3ChipCold<unknown, { action: string }>('rw_touch_gestures_eval', {
        op: 'batch-download-action',
        hasOriginalUrl: false,
        canFetch: true,
      }).action,
    ).toBe('fetch-original');

    expect(
      evalV3ChipCold<unknown, { outcome: string }>('superhub_drop_eval', {
        op: 'route',
        hasActiveRemoteWindow: true,
        choice: 'direct-remote',
      }).outcome,
    ).toBe('dispatch-remote-paste');

    expect(
      evalV3ChipCold<unknown, { value: number }>('config_form_eval', {
        op: 'clamp-number',
        rawInput: '  450px',
        fallback: 1000,
        min: 200,
        max: 3000,
      }).value,
    ).toBe(450);
  });

  it('evaluates all 3 Wave A6 cross-platform cold ops (61..=63)', () => {
    expect(
      evalV3ChipCold<unknown, { definitiveRejection: boolean; resolvedCode: string }>(
        'cli_policy_eval',
        {
          op: 'account-slot-server-error',
          isJsonContentType: true,
          isErrorEnvelope: true,
          rawServerCode: 'auth_invalid',
          httpStatus: 401,
        },
      ),
    ).toEqual({ definitiveRejection: true, resolvedCode: 'auth_invalid' });

    expect(
      evalV3ChipCold<unknown, { kind: string; admitted: boolean }>(
        'desktop_gateway_policy_eval',
        {
          op: 'command-admission',
          wireValid: true,
          commandType: 'session.open',
          commandId: 'c1',
          generation: 2,
          generationIsSafeInt: true,
          currentGeneration: 1,
          hasExecutor: true,
        },
      ),
    ).toMatchObject({ kind: 'admit', admitted: true });

    expect(
      evalV3ChipCold<unknown, { verdict: string }>('ios_win_policy_eval', {
        op: 'admit-native-bridges',
        hasBridge: true,
        hasTransport: true,
        hasLifecycle: true,
        hasPermissions: true,
        hasIme: true,
      }).verdict,
    ).toBe('admitted');
  });

  it('evaluates both Wave A7 desktop cold ops (64..=65)', () => {
    expect(
      evalV3ChipCold<unknown, { kind: string }>('mac_workspace_eval', {
        op: 'classify-target-kind',
        isEmpty: false,
        isRemoteStream: true,
        isDisplayTarget: true,
      }).kind,
    ).toBe('remote-display');

    expect(
      evalV3ChipCold<unknown, { nextPhase: string }>('mac_workspace_eval', {
        op: 'step-panel-screenshot',
        phase: 'idle',
        shotOp: 'edit',
      }).nextPhase,
    ).toBe('edit');

    expect(
      evalV3ChipCold<unknown, { disposition: string; closeSocket: boolean }>('mac_ops_eval', {
        op: 'bridge-error-recovery',
        code: 'unauthorized',
        isAuthFailureHint: false,
      }),
    ).toMatchObject({ disposition: 'fatal-error', closeSocket: true });

    expect(
      evalV3ChipCold<unknown, { action: string }>('mac_ops_eval', {
        op: 'stage-context-menu-action',
        isOverlayTarget: false,
        isShiftKey: false,
        hasRenderedMediaRect: true,
        isInsideRenderedMedia: true,
      }).action,
    ).toBe('remote-passthrough');
  });

  it('fails closed on unknown op names and updates diagnostics', () => {
    expect(() => evalV3ChipCold('nonexistent_op' as V3ChipColdOp, {})).toThrow(
      'ZTERM_V3_CHIP_WASM_UNKNOWN_OP:nonexistent_op',
    );
    const diag = getV3ChipWasmDiagnostics();
    expect(diag.callCount).toBeGreaterThanOrEqual(59);
    expect(diag.lastOp).toBe('mac_ops_eval');
  });
});
