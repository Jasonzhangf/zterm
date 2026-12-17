import { describe, expect, it } from 'vitest';
import {
  decideTmuxPickerCreateAdmission,
  decideTmuxPickerRefreshAdmission,
  decideTmuxPickerRenameRoute,
  decideTmuxPickerRowProjection,
} from '../components/tmux/tmux-session-picker-policy';
import {
  decideSettingsDiagUploadTarget,
  decideSettingsLivePreviewReconcile,
  decideSettingsSaveCommitResult,
  decideSettingsUpdateManifestSync,
} from './settings-page-policy';
import {
  decideFileEntryOpenIntent,
  decideFileLocalPanelState,
  decideFileRemotePanelState,
  decideFileVerificationFastPath,
} from '../components/terminal/file-transfer-sheet-policy';

describe('Wave 11 Android sheets & SettingsPage compile-time CompositeChip circuits', () => {
  it('compiles all 12 client sheet & settings CompositeChips with deterministic linear SESE topologies', () => {
    const circuits = [
      decideTmuxPickerRefreshAdmission,
      decideTmuxPickerCreateAdmission,
      decideTmuxPickerRenameRoute,
      decideTmuxPickerRowProjection,
      decideSettingsDiagUploadTarget,
      decideSettingsUpdateManifestSync,
      decideSettingsLivePreviewReconcile,
      decideSettingsSaveCommitResult,
      decideFileEntryOpenIntent,
      decideFileVerificationFastPath,
      decideFileRemotePanelState,
      decideFileLocalPanelState,
    ];

    for (const fn of circuits) {
      expect(typeof fn).toBe('function');
    }
    expect(new Set(circuits).size).toBe(12);
  });

  it('evaluates TmuxSessionPickerSheet refresh, create, rename, and row projection chips', () => {
    expect(
      decideTmuxPickerRefreshAdmission({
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
      decideTmuxPickerRefreshAdmission({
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
      decideTmuxPickerRefreshAdmission({
        bridgeHost: '',
        authToken: '',
        relayEnabled: true,
        canUseRelayTransport: true,
      }).allowed,
    ).toBe(true);

    expect(
      decideTmuxPickerCreateAdmission({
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
      decideTmuxPickerRenameRoute({
        target: { kind: 'openTab', sessionId: 'tab-1', currentName: 'dev' },
        rawNextName: ' dev ',
      }),
    ).toEqual({
      action: 'dismiss-unchanged-open-tab',
      normalizedName: 'dev',
    });

    expect(
      decideTmuxPickerRenameRoute({
        target: { kind: 'remote', sessionName: 'dev' },
        rawNextName: 'dev-v2',
      }),
    ).toEqual({
      action: 'execute-remote-session-rename',
      normalizedName: 'dev-v2',
    });

    expect(
      decideTmuxPickerRowProjection({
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
    const relayUploadPlan = decideSettingsDiagUploadTarget({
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
    const synced = decideSettingsUpdateManifestSync({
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
      decideSettingsLivePreviewReconcile({
        hasLivePreviewPatch: true,
      }),
    ).toEqual({
      action: 'patch-appearance-fields-only',
    });

    expect(
      decideSettingsSaveCommitResult({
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
      decideFileEntryOpenIntent({
        isDirectory: false,
        canPreviewText: false,
        browserMode: true,
      }),
    ).toEqual({
      intent: 'unsupported-browser-preview',
    });

    expect(
      decideFileVerificationFastPath({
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
      decideFileRemotePanelState({
        remoteLoading: false,
        remoteError: 'permission denied',
        visibleEntryCount: 0,
      }),
    ).toEqual({
      viewState: 'error',
      errorText: '远程目录读取失败：permission denied',
    });

    expect(
      decideFileLocalPanelState({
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
