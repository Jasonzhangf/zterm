import { describe, expect, it } from 'vitest';
import type { AndroidHostStatus } from '../../plugins/AndroidDaemonHostPlugin';
import {
  DEFAULT_ANDROID_HOST_PREFERENCES,
  HOST_START_GATE_RULES,
  PORT_DRAFT_VALIDATION_RULES,
} from './android-host-settings-policy';
import {
  buildAndroidHostStartOptions,
  parseAndroidHostPortDraft,
  readAndroidHostLocalPreferences,
  resolveAndroidHostStartGate,
  writeAndroidHostLocalPreferences,
} from './android-host-settings-runtime';

function makeStatus(overrides: Partial<AndroidHostStatus> = {}): AndroidHostStatus {
  return {
    supported: true,
    apiLevel: 35,
    state: 'stopped',
    tier: 'standard',
    preferredMode: 'standard',
    hostId: 'android-host-1',
    port: 3333,
    pid: null,
    restartCount: 0,
    errorMessage: null,
    binaryPresent: true,
    relayConfigured: true,
    mediaProjectionGranted: false,
    accessibilityEnabled: false,
    localPaused: false,
    activeStreams: 0,
    activeInputLeaseHolder: null,
    privilegedWorkerConnected: false,
    privacyScreenOffActive: false,
    privacyScreenOffSupported: false,
    rootAvailable: false,
    magiskModuleInstalled: false,
    unlockCircuitBroken: false,
    unlockConsecutiveFailures: 0,
    unlockMaxAttempts: 3,
    hasSavedUnlockCredential: false,
    ...overrides,
  };
}

describe('android-host-settings-policy', () => {
  it('enforces start gate rules and reacts to swapped rules', () => {
    expect(resolveAndroidHostStartGate(null)).toEqual({ allowed: false, reason: null });
    expect(resolveAndroidHostStartGate(makeStatus())).toEqual({ allowed: true, reason: null });
    expect(resolveAndroidHostStartGate(makeStatus({ supported: false, errorMessage: 'no host' })))
      .toEqual({ allowed: false, reason: 'no host' });
    expect(resolveAndroidHostStartGate(makeStatus({ apiLevel: 28 })).allowed).toBe(false);
    expect(resolveAndroidHostStartGate(makeStatus({ apiLevel: 0 })).reason).toContain('无法确认');
    expect(resolveAndroidHostStartGate(makeStatus({ binaryPresent: false })).reason).toContain('libzterm_daemon_lite.so');

    const swapped = HOST_START_GATE_RULES.map((row) => (
      row.binaryPresent === false ? { ...row, code: 'allowed' as const } : row
    ));
    expect(resolveAndroidHostStartGate(makeStatus({ binaryPresent: false }), swapped))
      .toEqual({ allowed: true, reason: null });
  });

  it('validates port drafts and reacts to swapped rules', () => {
    expect(parseAndroidHostPortDraft('   ')).toEqual({ ok: true });
    expect(parseAndroidHostPortDraft('abc')).toEqual({ ok: false, error: '本地端口必须是 1 到 65535 之间的整数。' });
    expect(parseAndroidHostPortDraft('70000')).toEqual({ ok: false, error: '本地端口必须在 1 到 65535 之间。' });
    expect(parseAndroidHostPortDraft('3333')).toEqual({ ok: true, port: 3333 });

    const swapped = PORT_DRAFT_VALIDATION_RULES.map((row) => (
      row.inRange === false ? { ...row, code: 'valid' as const } : row
    ));
    expect(parseAndroidHostPortDraft('70000', swapped)).toEqual({ ok: true, port: 70000 });
  });

  it('builds start options declaratively with relay identity normalization', () => {
    const opts = buildAndroidHostStartOptions(
      makeStatus({ tier: 'root' }),
      {
        ...DEFAULT_ANDROID_HOST_PREFERENCES,
        deviceNameDraft: '',
        fullFsEnabled: true,
        remoteShellEnabled: true,
      },
      4444,
      {
        deviceId: 'phone-42',
        deviceName: 'Pixel',
        relayBaseUrl: 'https://relay.example',
        username: 'alice',
        password: 'pw',
        accessToken: 'tok',
      },
    );
    expect(opts).toEqual({
      tier: 'root',
      shellBackend: 'su',
      fullFsEnabled: true,
      disableRelay: false,
      port: 4444,
      deviceName: 'Pixel',
      hostId: 'android-host-phone-42',
      relayUrl: 'https://relay.example',
      relayUsername: 'alice',
      relayPassword: 'pw',
      relayAccessToken: 'tok',
    });

    const disabledRelayOpts = buildAndroidHostStartOptions(
      makeStatus({ tier: 'standard' }),
      { ...DEFAULT_ANDROID_HOST_PREFERENCES, useRelayAccount: false, remoteShellEnabled: false },
      undefined,
      {
        deviceId: 'android-host-9',
        deviceName: 'Ignored',
        relayBaseUrl: 'https://relay.example',
        username: 'alice',
        password: 'pw',
        accessToken: 'tok',
      },
    );
    expect(disabledRelayOpts).toEqual({
      tier: 'standard',
      shellBackend: 'none',
      fullFsEnabled: false,
      disableRelay: true,
    });
  });

  it('persists and reads local preferences via storage schema table', () => {
    writeAndroidHostLocalPreferences({
      ...DEFAULT_ANDROID_HOST_PREFERENCES,
      portDraft: '4567',
      deviceNameDraft: 'LabPhone',
    });
    expect(readAndroidHostLocalPreferences().portDraft).toBe('4567');
    expect(readAndroidHostLocalPreferences().deviceNameDraft).toBe('LabPhone');
  });
});
