// @policy-table
import { decideWorkspaceOrdered } from '@zterm/shared/workspace/workspace-policy-wasm';
import type { AndroidHostTier } from '../../plugins/AndroidDaemonHostPlugin';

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

export {
  ANDROID_HOST_PREFERENCES_STORAGE,
  buildAndroidHostStartOptions,
  normalizeAndroidHostId,
  parseAndroidHostPortDraft,
  parseAndroidHostPreferences,
  readAndroidHostLocalPreferences,
  resolveAndroidHostStartGate,
  writeAndroidHostLocalPreferences,
} from './android-host-settings-runtime';
export type { HostStartGateResult, ParsedPortDraft } from './android-host-settings-runtime';
