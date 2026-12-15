import { describe, expect, it } from 'vitest';
import {
  TMUX_PICKER_CREATE_ADMISSION_CHIPS,
  TMUX_PICKER_REFRESH_ADMISSION_CHIPS,
  TMUX_PICKER_RENAME_ROUTE_CHIPS,
  TMUX_PICKER_ROW_PROJECTION_CHIPS,
} from '../components/tmux/tmux-session-picker-chips';
import {
  SETTINGS_DIAG_UPLOAD_TARGET_CHIPS,
  SETTINGS_LIVE_PREVIEW_RECONCILE_CHIPS,
  SETTINGS_SAVE_COMMIT_RESULT_CHIPS,
  SETTINGS_UPDATE_MANIFEST_SYNC_CHIPS,
} from './settings-page-chips';
import {
  FILE_ENTRY_OPEN_INTENT_CHIPS,
  FILE_LOCAL_PANEL_STATE_CHIPS,
  FILE_REMOTE_PANEL_STATE_CHIPS,
  FILE_VERIFICATION_FAST_PATH_CHIPS,
} from '../components/terminal/file-transfer-sheet-chips';

describe('Wave 11 Android sheets & SettingsPage compile-time CompositeChip circuits', () => {
  it('compiles all 12 client sheet & settings CompositeChips with deterministic linear SESE topologies', () => {
    const circuits = [
      TMUX_PICKER_REFRESH_ADMISSION_CHIPS,
      TMUX_PICKER_CREATE_ADMISSION_CHIPS,
      TMUX_PICKER_RENAME_ROUTE_CHIPS,
      TMUX_PICKER_ROW_PROJECTION_CHIPS,
      SETTINGS_DIAG_UPLOAD_TARGET_CHIPS,
      SETTINGS_UPDATE_MANIFEST_SYNC_CHIPS,
      SETTINGS_LIVE_PREVIEW_RECONCILE_CHIPS,
      SETTINGS_SAVE_COMMIT_RESULT_CHIPS,
      FILE_ENTRY_OPEN_INTENT_CHIPS,
      FILE_VERIFICATION_FAST_PATH_CHIPS,
      FILE_REMOTE_PANEL_STATE_CHIPS,
      FILE_LOCAL_PANEL_STATE_CHIPS,
    ];

    const ids = circuits.map((circuit) => {
      const inspection = circuit.inspect();
      expect(inspection.graph.nodes.length).toBeGreaterThanOrEqual(2);
      expect(inspection.execution.length).toBe(inspection.graph.nodes.length);
      expect(inspection.execution[0]?.input).toBe(inspection.graph.entry);
      expect(inspection.execution.at(-1)?.output).toBe(inspection.graph.exit);
      return inspection.graph.id;
    });

    expect(new Set(ids).size).toBe(12);
    expect(ids).toEqual([
      'tmux_picker.refresh_admission.chips',
      'tmux_picker.create_admission.chips',
      'tmux_picker.rename_route.chips',
      'tmux_picker.row_projection.chips',
      'settings.diag_upload_target.chips',
      'settings.update_manifest_sync.chips',
      'settings.live_preview_reconcile.chips',
      'settings.save_commit_result.chips',
      'file_sheet.entry_open_intent.chips',
      'file_sheet.verification_fast_path.chips',
      'file_sheet.remote_panel_state.chips',
      'file_sheet.local_panel_state.chips',
    ]);
  });

  it('evaluates TmuxSessionPickerSheet refresh, create, rename, and row projection chips', () => {
    expect(
      TMUX_PICKER_REFRESH_ADMISSION_CHIPS.run(undefined, {
        bridgeHost: '  ',
        authToken: '',
        relayEnabled: true,
        canUseRelayTransport: false,
      }),
    ).toEqual({
      action: 'reject-missing-host-relay-hint',
      errorMessage: '先输入 Tailscale IP / bridge host，或选择带 relay-rtc 的在线 daemon。',
      allowed: false,
    });

    expect(
      TMUX_PICKER_REFRESH_ADMISSION_CHIPS.run(undefined, {
        bridgeHost: '100.64.0.10',
        authToken: '',
        relayEnabled: false,
        canUseRelayTransport: false,
      }),
    ).toEqual({
      action: 'reject-missing-auth-token',
      errorMessage: '先填写 bridge auth token，再点击 Connect。',
      allowed: false,
    });

    expect(
      TMUX_PICKER_REFRESH_ADMISSION_CHIPS.run(undefined, {
        bridgeHost: '',
        authToken: '',
        relayEnabled: true,
        canUseRelayTransport: true,
      }).allowed,
    ).toBe(true);

    expect(
      TMUX_PICKER_CREATE_ADMISSION_CHIPS.run(undefined, {
        bridgeHost: '100.64.0.10',
        canUseRelayTransport: false,
        rawSessionName: '  agent-herdr  ',
        backend: 'herdr',
      }),
    ).toEqual({
      action: 'create-and-open-herdr',
      sessionName: 'agent-herdr',
      errorMessage: null,
    });

    expect(
      TMUX_PICKER_RENAME_ROUTE_CHIPS.run(undefined, {
        target: { kind: 'openTab', sessionId: 'tab-1', currentName: 'dev' },
        rawNextName: ' dev ',
      }),
    ).toEqual({
      action: 'dismiss-unchanged-open-tab',
      normalizedName: 'dev',
    });

    expect(
      TMUX_PICKER_RENAME_ROUTE_CHIPS.run(undefined, {
        target: { kind: 'remote', sessionName: 'dev' },
        rawNextName: 'dev-v2',
      }),
    ).toEqual({
      action: 'execute-remote-session-rename',
      normalizedName: 'dev-v2',
    });

    expect(
      TMUX_PICKER_ROW_PROJECTION_CHIPS.run(undefined, {
        remotePresent: true,
        hasOpenTab: true,
        isActiveTab: true,
      }),
    ).toEqual({
      missingRemote: false,
      openStatus: 'Open tab · Active',
      showCheckbox: false,
      clickMode: 'switch-and-close-open-tab',
      primaryAction: 'enter-open-tab',
    });
  });

  it('evaluates SettingsPage diagnostics upload, manifest auto-sync, live preview, and save commit chips', () => {
    const relayUploadPlan = SETTINGS_DIAG_UPLOAD_TARGET_CHIPS.run(undefined, {
      reportServerUploadUrl: null,
      primaryDaemonCandidateUrl: '',
      defaultServerAuthToken: 'daemon-tok',
      targetAuthToken: 'fallback-tok',
      traversalRelay: {
        relayBaseUrl: '/relay-api',
        wsDevicesUrl: '/relay-ws/devices',
        accessToken: 'relay-tok',
        deviceId: 'dev-1',
        deviceName: 'Pixel',
      } as never,
    });
    expect(relayUploadPlan).toEqual({
      plan: 'upload-to-relay-with-ws-fallback',
      serverBaseUrl: '/relay-api',
      authToken: 'relay-tok',
      relayWs: {
        wsDevicesUrl: '/relay-ws/devices',
        accessToken: 'relay-tok',
        deviceId: 'dev-1',
        deviceName: 'Pixel',
      },
    });

    const basePrefs = {
      manifestUrl: '',
      manifestSource: 'default',
      explicitlySelected: false,
    } as never;
    const synced = SETTINGS_UPDATE_MANIFEST_SYNC_CHIPS.run(undefined, {
      currentDraft: basePrefs,
      propsPreferences: basePrefs,
      userEditedInSession: false,
      tailscaleCandidate: {
        id: 'ts-1',
        label: 'Tailscale',
        manifestUrl: '/tailscale/latest.json',
        manifestSource: 'tailscale-auto',
      } as never,
      relayCandidate: {
        id: 'relay-1',
        label: 'Relay',
        manifestUrl: '/relay/updates/latest.json',
        manifestSource: 'relay-injected',
      } as never,
    });
    expect(synced.action).toBe('apply-tailscale-candidate');
    expect(synced.nextDraft.manifestUrl).toBe('/tailscale/latest.json');

    expect(
      SETTINGS_LIVE_PREVIEW_RECONCILE_CHIPS.run(undefined, {
        hasLivePreviewPatch: true,
      }),
    ).toEqual({
      action: 'patch-appearance-fields-only',
    });

    expect(
      SETTINGS_SAVE_COMMIT_RESULT_CHIPS.run(undefined, {
        bridgeSaveOk: true,
        updateSaveOk: false,
      }),
    ).toEqual({
      outcome: 'update-preferences-save-failed',
      nextSaveState: 'error',
    });
  });

  it('evaluates FileTransferSheet entry open, verification fast-path, and panel state projection chips', () => {
    expect(
      FILE_ENTRY_OPEN_INTENT_CHIPS.run(undefined, {
        isDirectory: false,
        canPreviewText: false,
        browserMode: true,
      }),
    ).toEqual({
      intent: 'unsupported-browser-preview',
    });

    expect(
      FILE_VERIFICATION_FAST_PATH_CHIPS.run(undefined, {
        open: true,
        fastPathTarget: { remotePath: '/workspace', fileName: 'report.pdf' },
        daemonFileScopeId: 'scope-1',
        currentRemotePath: '/workspace',
        remoteEntries: [{ name: 'report.pdf', type: 'file', size: 4096 }],
      }),
    ).toEqual({
      action: 'download-matched-remote-entry',
      downloadSpec: {
        fileName: 'report.pdf',
        size: 4096,
        remoteDir: '/workspace',
      },
      retryDelayMs: 350,
    });

    expect(
      FILE_REMOTE_PANEL_STATE_CHIPS.run(undefined, {
        remoteLoading: false,
        remoteError: 'permission denied',
        visibleEntryCount: 0,
      }),
    ).toEqual({
      viewState: 'error',
      errorText: '远程目录读取失败：permission denied',
    });

    expect(
      FILE_LOCAL_PANEL_STATE_CHIPS.run(undefined, {
        localLoading: false,
        localPermissionGranted: false,
        localPermissionError: null,
        localListError: null,
        visibleEntryCount: 0,
      }),
    ).toEqual({
      viewState: 'permission-denied',
      statusMessage: '本地文件同步需要先授权存储权限。',
    });
  });
});
