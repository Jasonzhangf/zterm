import { describe, expect, it } from 'vitest';
import {
  evalV3ChipCold,
  getV3ChipWasmDiagnostics,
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

  it('fails closed on unknown op names and updates diagnostics', () => {
    expect(() => evalV3ChipCold('nonexistent_op' as V3ChipColdOp, {})).toThrow(
      'ZTERM_V3_CHIP_WASM_UNKNOWN_OP:nonexistent_op',
    );
    const diag = getV3ChipWasmDiagnostics();
    expect(diag.callCount).toBeGreaterThanOrEqual(17);
    expect(diag.lastOp).toBe('app_update_check_projection');
  });
});
