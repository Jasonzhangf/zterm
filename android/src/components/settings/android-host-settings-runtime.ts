// Runtime/projection helpers for Android host settings; decision tables live in android-host-settings-policy.ts.
import { createStorageSchemaTable } from '@zterm/shared';
import type {
  AndroidHostStartOptions,
  AndroidHostStatus,
} from '../../plugins/AndroidDaemonHostPlugin';
import type { TraversalRelayAccountState } from '../../lib/traversal-relay-client';
import {
  DEFAULT_ANDROID_HOST_PREFERENCES,
  HOST_PREFERENCES_STORAGE_KEY,
  HOST_START_GATE_RULES,
  MIN_ANDROID_HOST_API_LEVEL,
  PORT_DRAFT_VALIDATION_RULES,
  SHELL_BACKEND_BY_TIER,
  decideHostStartGateReasonCode,
  decidePortDraftValidation,
  type AndroidHostLocalPreferences,
  type HostStartGateCode,
  type HostStartGateRule,
  type PortDraftValidationCode,
  type PortDraftValidationRule,
} from './android-host-settings-policy';

export function parseAndroidHostPreferences(raw: string | null): AndroidHostLocalPreferences {
  try {
    const parsed = raw ? JSON.parse(raw) as Partial<AndroidHostLocalPreferences> : null;
    const src = parsed && typeof parsed === 'object' ? parsed : {};
    return {
      portDraft: typeof src.portDraft === 'string' ? src.portDraft : DEFAULT_ANDROID_HOST_PREFERENCES.portDraft,
      deviceNameDraft: typeof src.deviceNameDraft === 'string'
        ? src.deviceNameDraft
        : DEFAULT_ANDROID_HOST_PREFERENCES.deviceNameDraft,
      useRelayAccount: typeof src.useRelayAccount === 'boolean'
        ? src.useRelayAccount
        : DEFAULT_ANDROID_HOST_PREFERENCES.useRelayAccount,
      unattendedDirectConnect: typeof src.unattendedDirectConnect === 'boolean'
        ? src.unattendedDirectConnect
        : DEFAULT_ANDROID_HOST_PREFERENCES.unattendedDirectConnect,
      remoteShellEnabled: typeof src.remoteShellEnabled === 'boolean'
        ? src.remoteShellEnabled
        : DEFAULT_ANDROID_HOST_PREFERENCES.remoteShellEnabled,
      fullFsEnabled: typeof src.fullFsEnabled === 'boolean'
        ? src.fullFsEnabled
        : DEFAULT_ANDROID_HOST_PREFERENCES.fullFsEnabled,
    };
  } catch {
    return DEFAULT_ANDROID_HOST_PREFERENCES;
  }
}

export const ANDROID_HOST_PREFERENCES_STORAGE = createStorageSchemaTable({
  prefs: {
    kind: 'custom',
    key: HOST_PREFERENCES_STORAGE_KEY,
    fallback: DEFAULT_ANDROID_HOST_PREFERENCES,
    parse: parseAndroidHostPreferences,
    serialize: (value: AndroidHostLocalPreferences) => JSON.stringify(value),
  },
});

export function readAndroidHostLocalPreferences(): AndroidHostLocalPreferences {
  return ANDROID_HOST_PREFERENCES_STORAGE.prefs.read();
}

export function writeAndroidHostLocalPreferences(prefs: AndroidHostLocalPreferences): void {
  ANDROID_HOST_PREFERENCES_STORAGE.prefs.write(prefs);
}

export interface HostStartGateResult {
  readonly allowed: boolean;
  readonly reason: string | null;
}

const HOST_START_GATE_PROJECTION: Record<HostStartGateCode, (status: AndroidHostStatus | null) => HostStartGateResult> = {
  'no-status': () => ({ allowed: false, reason: null }),
  unsupported: (status) => ({
    allowed: false,
    reason: status?.errorMessage || '当前平台不支持 Android 被控端 / Daemon 模式。',
  }),
  'api-below-min': (status) => ({
    allowed: false,
    reason: '当前系统版本为 API ' + String(status?.apiLevel ?? 0) + '，被控端模式要求 Android 10+（API ' + String(MIN_ANDROID_HOST_API_LEVEL) + '+）；旧版本仅可作为主控端使用。',
  }),
  'api-unknown': () => ({
    allowed: false,
    reason: '无法确认 Android API 版本，被控端模式要求 Android 10+（API ' + String(MIN_ANDROID_HOST_API_LEVEL) + '+）。',
  }),
  'missing-binary': () => ({
    allowed: false,
    reason: '未检测到 libzterm_daemon_lite.so 运行时二进制文件，请使用包含 Daemon 的 APK 构建。',
  }),
  allowed: () => ({ allowed: true, reason: null }),
};

export function resolveAndroidHostStartGate(
  status: AndroidHostStatus | null,
  rules: readonly HostStartGateRule[] = HOST_START_GATE_RULES,
): HostStartGateResult {
  const code = decideHostStartGateReasonCode({
    hasStatus: Boolean(status),
    supported: Boolean(status?.supported),
    apiLevelZero: Boolean(status && status.apiLevel === 0),
    apiLevelBelowMin: Boolean(status && status.apiLevel > 0 && status.apiLevel < MIN_ANDROID_HOST_API_LEVEL),
    binaryPresent: Boolean(status?.binaryPresent),
  }, rules);
  return HOST_START_GATE_PROJECTION[code](status);
}

export type ParsedPortDraft = { ok: true; port?: number } | { ok: false; error: string };

const PORT_DRAFT_PROJECTION: Record<PortDraftValidationCode, (port: number) => ParsedPortDraft> = {
  'empty-ok': () => ({ ok: true }),
  'invalid-format': () => ({ ok: false, error: '本地端口必须是 1 到 65535 之间的整数。' }),
  'out-of-range': () => ({ ok: false, error: '本地端口必须在 1 到 65535 之间。' }),
  valid: (port) => ({ ok: true, port }),
};

export function parseAndroidHostPortDraft(
  raw: string,
  rules: readonly PortDraftValidationRule[] = PORT_DRAFT_VALIDATION_RULES,
): ParsedPortDraft {
  const trimmed = raw.trim();
  const port = Number(trimmed);
  const code = decidePortDraftValidation({
    isEmpty: trimmed.length === 0,
    isDigitsOnly: /^\d+$/.test(trimmed),
    inRange: Number.isInteger(port) && port >= 1 && port <= 65535,
  }, rules);
  return PORT_DRAFT_PROJECTION[code](port);
}

export function normalizeAndroidHostId(deviceId: string | undefined): string | undefined {
  const trimmed = deviceId?.trim() ?? '';
  return trimmed
    ? (trimmed.startsWith('android-host-') ? trimmed : 'android-host-' + trimmed)
    : undefined;
}

export function buildAndroidHostStartOptions(
  status: AndroidHostStatus,
  prefs: AndroidHostLocalPreferences,
  port: number | undefined,
  relayAccount: Pick<
    TraversalRelayAccountState,
    'deviceId' | 'deviceName' | 'relayBaseUrl' | 'username' | 'password' | 'accessToken'
  > | null,
): AndroidHostStartOptions {
  const activeRelay = prefs.useRelayAccount ? relayAccount : null;
  const resolvedDeviceName = prefs.deviceNameDraft.trim() || activeRelay?.deviceName?.trim() || '';
  const optionalEntries: ReadonlyArray<readonly [string, unknown]> = [
    ['port', typeof port === 'number' ? port : undefined],
    ['deviceName', resolvedDeviceName || undefined],
    ['hostId', normalizeAndroidHostId(activeRelay?.deviceId)],
    ['relayUrl', activeRelay?.relayBaseUrl?.trim() || undefined],
    ['relayUsername', activeRelay?.username?.trim() || undefined],
    ['relayPassword', activeRelay?.password || undefined],
    ['relayAccessToken', activeRelay?.accessToken?.trim() || undefined],
  ];
  return {
    tier: status.tier,
    shellBackend: prefs.remoteShellEnabled ? SHELL_BACKEND_BY_TIER[status.tier] : 'none',
    fullFsEnabled: status.tier === 'root' && prefs.fullFsEnabled,
    disableRelay: !prefs.useRelayAccount,
    ...Object.fromEntries(optionalEntries.filter(([, value]) => value !== undefined)),
  } as AndroidHostStartOptions;
}
