// @policy-table
import { createStorageSchemaTable } from '@zterm/shared';
import { decideWorkspaceOrdered } from '@zterm/shared/workspace/workspace-policy-wasm';
import type {
  AndroidHostStartOptions,
  AndroidHostStatus,
  AndroidHostTier,
} from '../../plugins/AndroidDaemonHostPlugin';
import type { TraversalRelayAccountState } from '../../lib/traversal-relay-client';

export interface AndroidHostLocalPreferences {
  portDraft: string;
  deviceNameDraft: string;
  useRelayAccount: boolean;
  unattendedDirectConnect: boolean;
  remoteShellEnabled: boolean;
  fullFsEnabled: boolean;
}

export const HOST_PREFERENCES_STORAGE_KEY = 'zterm:android-host-preferences:v1';
export const MIN_ANDROID_HOST_API_LEVEL = 29;
export const DEFAULT_ANDROID_HOST_PORT = 3333;

export const DEFAULT_ANDROID_HOST_PREFERENCES: AndroidHostLocalPreferences = Object.freeze({
  portDraft: String(DEFAULT_ANDROID_HOST_PORT),
  deviceNameDraft: '',
  useRelayAccount: true,
  unattendedDirectConnect: true,
  remoteShellEnabled: true,
  fullFsEnabled: false,
});

export const SHELL_BACKEND_BY_TIER: Record<AndroidHostTier, string> = Object.freeze({
  standard: 'sh',
  'shizuku-adb': 'shell',
  root: 'su',
});

function parseAndroidHostPreferences(raw: string | null): AndroidHostLocalPreferences {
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

export type HostStartGateCode =
  | 'no-status'
  | 'unsupported'
  | 'api-below-min'
  | 'api-unknown'
  | 'missing-binary'
  | 'allowed';

export interface HostStartGateRule {
  readonly hasStatus?: boolean;
  readonly supported?: boolean;
  readonly apiLevelZero?: boolean;
  readonly apiLevelBelowMin?: boolean;
  readonly binaryPresent?: boolean;
  readonly code: HostStartGateCode;
}

export const HOST_START_GATE_RULES: readonly HostStartGateRule[] = Object.freeze([
  { hasStatus: false, code: 'no-status' },
  { supported: false, code: 'unsupported' },
  { apiLevelBelowMin: true, code: 'api-below-min' },
  { apiLevelZero: true, code: 'api-unknown' },
  { binaryPresent: false, code: 'missing-binary' },
  { code: 'allowed' },
]);

export function decideHostStartGateReasonCode(
  facts: {
    readonly hasStatus: boolean;
    readonly supported: boolean;
    readonly apiLevelZero: boolean;
    readonly apiLevelBelowMin: boolean;
    readonly binaryPresent: boolean;
  },
  rules: readonly HostStartGateRule[] = HOST_START_GATE_RULES,
): HostStartGateCode {
  return decideWorkspaceOrdered(rules, facts).code;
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

export type PortDraftValidationCode = 'empty-ok' | 'invalid-format' | 'out-of-range' | 'valid';

export interface PortDraftValidationRule {
  readonly isEmpty?: boolean;
  readonly isDigitsOnly?: boolean;
  readonly inRange?: boolean;
  readonly code: PortDraftValidationCode;
}

export const PORT_DRAFT_VALIDATION_RULES: readonly PortDraftValidationRule[] = Object.freeze([
  { isEmpty: true, code: 'empty-ok' },
  { isDigitsOnly: false, code: 'invalid-format' },
  { inRange: false, code: 'out-of-range' },
  { code: 'valid' },
]);

export function decidePortDraftValidation(
  facts: {
    readonly isEmpty: boolean;
    readonly isDigitsOnly: boolean;
    readonly inRange: boolean;
  },
  rules: readonly PortDraftValidationRule[] = PORT_DRAFT_VALIDATION_RULES,
): PortDraftValidationCode {
  return decideWorkspaceOrdered(rules, facts).code;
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

function normalizeAndroidHostId(deviceId: string | undefined): string | undefined {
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
