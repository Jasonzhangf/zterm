// @policy-table
/**
 * Pure zero-IO OTA update delivery, download completion, and lifecycle FSM operator
 * for zterm Mac & Android updates. Runtime truth is owned by the pure Rust
 * circuit module `zterm_network::app_update` through zero-import `network_wasm`;
 * exported tables below are compatibility/audit manifests and optional cold
 * table override inputs.
 */

import { evalNetworkWasm } from '../remote-window/zterm-network-wasm.js';

export const APP_UPDATE_PERIODIC_CHECK_INTERVAL_MS = 30 * 60 * 1000;

export type AppUpdateCheckTrigger = 'startup' | 'periodic-background' | 'manual';

export type AppUpdateDeliveryAction =
  | 'prompt-staged-upgrade'
  | 'silent-background-download'
  | 'prompt-manual-update'
  | 'none';

export interface AppUpdateDeliveryFacts {
  readonly trigger: AppUpdateCheckTrigger;
  readonly suppressed: boolean;
  readonly hasStagedReadyPackage: boolean;
  readonly updateAvailable: boolean;
  readonly alreadyDownloading: boolean;
}

export interface AppUpdateDeliveryPolicyRow {
  readonly trigger: AppUpdateCheckTrigger;
  readonly suppressed: boolean | undefined;
  readonly hasStagedReadyPackage: boolean | undefined;
  readonly updateAvailable: boolean | undefined;
  readonly alreadyDownloading: boolean | undefined;
  readonly action: AppUpdateDeliveryAction;
}

// @table:decisions object=AppUpdateDeliveryPolicy module=app-update-ota-fsm
export const APP_UPDATE_GLOBAL_DELIVERY_POLICY_TABLE: readonly AppUpdateDeliveryPolicyRow[] = Object.freeze([
  { trigger: 'manual', suppressed: undefined, hasStagedReadyPackage: true, updateAvailable: true, alreadyDownloading: undefined, action: 'prompt-staged-upgrade' },
  { trigger: 'manual', suppressed: undefined, hasStagedReadyPackage: false, updateAvailable: true, alreadyDownloading: undefined, action: 'prompt-manual-update' },
  { trigger: 'manual', suppressed: undefined, hasStagedReadyPackage: undefined, updateAvailable: false, alreadyDownloading: undefined, action: 'none' },
  { trigger: 'startup', suppressed: true, hasStagedReadyPackage: undefined, updateAvailable: undefined, alreadyDownloading: undefined, action: 'none' },
  { trigger: 'startup', suppressed: false, hasStagedReadyPackage: true, updateAvailable: undefined, alreadyDownloading: undefined, action: 'prompt-staged-upgrade' },
  { trigger: 'startup', suppressed: false, hasStagedReadyPackage: false, updateAvailable: true, alreadyDownloading: false, action: 'silent-background-download' },
  { trigger: 'startup', suppressed: false, hasStagedReadyPackage: false, updateAvailable: true, alreadyDownloading: true, action: 'none' },
  { trigger: 'startup', suppressed: false, hasStagedReadyPackage: false, updateAvailable: false, alreadyDownloading: undefined, action: 'none' },
  { trigger: 'periodic-background', suppressed: true, hasStagedReadyPackage: undefined, updateAvailable: undefined, alreadyDownloading: undefined, action: 'none' },
  { trigger: 'periodic-background', suppressed: false, hasStagedReadyPackage: true, updateAvailable: undefined, alreadyDownloading: undefined, action: 'none' },
  { trigger: 'periodic-background', suppressed: false, hasStagedReadyPackage: false, updateAvailable: true, alreadyDownloading: false, action: 'silent-background-download' },
  { trigger: 'periodic-background', suppressed: false, hasStagedReadyPackage: false, updateAvailable: true, alreadyDownloading: true, action: 'none' },
  { trigger: 'periodic-background', suppressed: false, hasStagedReadyPackage: false, updateAvailable: false, alreadyDownloading: undefined, action: 'none' },
]);

export function decideAppUpdateDeliveryAction(
  facts: AppUpdateDeliveryFacts,
  table: readonly AppUpdateDeliveryPolicyRow[] = APP_UPDATE_GLOBAL_DELIVERY_POLICY_TABLE,
): AppUpdateDeliveryAction {
  const request = table === APP_UPDATE_GLOBAL_DELIVERY_POLICY_TABLE
    ? { ...facts }
    : { ...facts, table };
  return evalNetworkWasm<typeof request, { action: AppUpdateDeliveryAction }>(
    'app_update_delivery_decide',
    request,
  ).action;
}

export type AppUpdateDownloadCompletionAction =
  | 'stage-for-next-startup'
  | 'prompt-install-immediately';

export interface AppUpdateDownloadCompletionPolicyRow {
  readonly initiatedSilently: boolean;
  readonly action: AppUpdateDownloadCompletionAction;
}

// @table:decisions object=AppUpdateDownloadCompletionPolicy module=app-update-ota-fsm
export const APP_UPDATE_DOWNLOAD_COMPLETION_POLICY_TABLE: readonly AppUpdateDownloadCompletionPolicyRow[] = Object.freeze([
  { initiatedSilently: true, action: 'stage-for-next-startup' },
  { initiatedSilently: false, action: 'prompt-install-immediately' },
]);

export function decideAppUpdateDownloadCompletionAction(
  initiatedSilently: boolean,
  table: readonly AppUpdateDownloadCompletionPolicyRow[] = APP_UPDATE_DOWNLOAD_COMPLETION_POLICY_TABLE,
): AppUpdateDownloadCompletionAction {
  const request = table === APP_UPDATE_DOWNLOAD_COMPLETION_POLICY_TABLE
    ? { initiatedSilently }
    : { initiatedSilently, table };
  return evalNetworkWasm<typeof request, { action: AppUpdateDownloadCompletionAction }>(
    'app_update_download_completion_decide',
    request,
  ).action;
}

export type AppUpdateOtaState =
  | 'IDLE'
  | 'CHECKING'
  | 'UP_TO_DATE'
  | 'UPDATE_AVAILABLE'
  | 'DOWNLOADING'
  | 'VERIFYING_AND_EXTRACTING'
  | 'INSTALLING'
  | 'RESTARTING'
  | 'ERROR';

export type AppUpdateOtaOp = 'check' | 'downloadAndInstall' | 'cancel' | 'retry';

export interface EnabledAppUpdateOtaOp {
  op: AppUpdateOtaOp;
  enabled: boolean;
  reason?: string;
}

export interface AppUpdateOtaMemory {
  state: AppUpdateOtaState;
  currentVersion: string;
  availableVersion: string | null;
  availableVersionCode: number | null;
  packageUrl: string | null;
  downloadPercent: number;
  enteredStateAtMs: number;
  errorMessage: string | null;
  lastTransitionReason: string | null;
}

export interface AppUpdateOtaEvalContext {
  nowMs: number;
}

export type AppUpdateOtaEvent =
  | { type: 'CHECK_START' }
  | { type: 'CHECK_UP_TO_DATE' }
  | { type: 'CHECK_AVAILABLE'; versionName: string; versionCode: number; packageUrl: string }
  | { type: 'DOWNLOAD_START' }
  | { type: 'DOWNLOAD_PROGRESS'; percent: number }
  | { type: 'DOWNLOAD_COMPLETE' }
  | { type: 'EXTRACT_COMPLETE' }
  | { type: 'INSTALL_COMPLETE' }
  | { type: 'CANCEL' }
  | { type: 'FAIL'; message: string };

export interface AppUpdateOtaTransitionPlan {
  fromState: AppUpdateOtaState;
  nextState: AppUpdateOtaState;
  eventType: AppUpdateOtaEvent['type'];
  shouldForceRelaunch: boolean;
  shouldReleaseLock: boolean;
  reason: string;
  nextMemory: AppUpdateOtaMemory;
}

export type AppUpdateOtaTransitionResult =
  | { ok: true; plan: AppUpdateOtaTransitionPlan }
  | { ok: false; reason: string };

export const APP_UPDATE_OTA_ENABLED_OPS_TABLE: readonly {
  readonly op: AppUpdateOtaOp;
  readonly allowedStates: readonly AppUpdateOtaState[];
}[] = Object.freeze([
  { op: 'check', allowedStates: ['IDLE', 'UP_TO_DATE', 'UPDATE_AVAILABLE', 'ERROR'] },
  { op: 'downloadAndInstall', allowedStates: ['UPDATE_AVAILABLE'] },
  { op: 'cancel', allowedStates: ['CHECKING', 'DOWNLOADING'] },
  { op: 'retry', allowedStates: ['ERROR'] },
]);

// @table:transitions object=AppUpdateOta module=app-update-ota-fsm initial=IDLE terminal=RESTARTING
export const APP_UPDATE_OTA_TRANSITION_SPEC = [
  { from: 'IDLE', op: 'CHECK_START', to: 'CHECKING' },
  { from: 'UP_TO_DATE', op: 'CHECK_START', to: 'CHECKING' },
  { from: 'UPDATE_AVAILABLE', op: 'CHECK_START', to: 'CHECKING' },
  { from: 'ERROR', op: 'CHECK_START', to: 'CHECKING' },
  { from: 'CHECKING', op: 'CHECK_UP_TO_DATE', to: 'UP_TO_DATE' },
  { from: 'CHECKING', op: 'CHECK_AVAILABLE', to: 'UPDATE_AVAILABLE' },
  { from: 'UPDATE_AVAILABLE', op: 'DOWNLOAD_START', to: 'DOWNLOADING' },
  { from: 'DOWNLOADING', op: 'DOWNLOAD_PROGRESS', to: 'DOWNLOADING' },
  { from: 'DOWNLOADING', op: 'DOWNLOAD_COMPLETE', to: 'VERIFYING_AND_EXTRACTING' },
  { from: 'VERIFYING_AND_EXTRACTING', op: 'EXTRACT_COMPLETE', to: 'INSTALLING' },
  { from: 'INSTALLING', op: 'INSTALL_COMPLETE', to: 'RESTARTING' },
  { from: 'CHECKING', op: 'CANCEL', to: 'UPDATE_AVAILABLE', guard: 'hasVersion' },
  { from: 'CHECKING', op: 'CANCEL', to: 'IDLE', guard: 'noVersion' },
  { from: 'DOWNLOADING', op: 'CANCEL', to: 'UPDATE_AVAILABLE', guard: 'hasVersion' },
  { from: 'DOWNLOADING', op: 'CANCEL', to: 'IDLE', guard: 'noVersion' },
  { from: 'CHECKING', op: 'FAIL', to: 'ERROR' },
  { from: 'UP_TO_DATE', op: 'FAIL', to: 'ERROR' },
  { from: 'UPDATE_AVAILABLE', op: 'FAIL', to: 'ERROR' },
  { from: 'DOWNLOADING', op: 'FAIL', to: 'ERROR' },
  { from: 'VERIFYING_AND_EXTRACTING', op: 'FAIL', to: 'ERROR' },
  { from: 'INSTALLING', op: 'FAIL', to: 'ERROR' },
  { from: 'ERROR', op: 'FAIL', to: 'ERROR' },
] as const;

export const APP_UPDATE_OTA_TRANSITION_TABLE = APP_UPDATE_OTA_TRANSITION_SPEC.map(({ op, ...row }) => ({
  ...row,
  on: op,
}));

export function createInitialAppUpdateOtaMemory(
  currentVersion: string,
  nowMs = Date.now(),
): AppUpdateOtaMemory {
  return {
    state: 'IDLE',
    currentVersion,
    availableVersion: null,
    availableVersionCode: null,
    packageUrl: null,
    downloadPercent: 0,
    enteredStateAtMs: nowMs,
    errorMessage: null,
    lastTransitionReason: null,
  };
}

export function enabledAppUpdateOtaOperations(
  memory: AppUpdateOtaMemory,
): EnabledAppUpdateOtaOp[] {
  const outcome = evalNetworkWasm<
    { memory: AppUpdateOtaMemory },
    { operations: EnabledAppUpdateOtaOp[] }
  >('app_update_ota_enabled_ops', { memory });
  return outcome.operations;
}

export function evaluateAppUpdateOtaTransition(
  memory: AppUpdateOtaMemory,
  event: AppUpdateOtaEvent,
  ctx: AppUpdateOtaEvalContext,
): AppUpdateOtaTransitionResult {
  const outcome = evalNetworkWasm<
    { memory: AppUpdateOtaMemory; event: AppUpdateOtaEvent; ctx: AppUpdateOtaEvalContext },
    {
      ok: boolean;
      refusalReason: string | null;
      nextMemory: AppUpdateOtaMemory | null;
      reason: string;
      shouldForceRelaunch: boolean;
      shouldReleaseLock: boolean;
    }
  >('app_update_ota_transition', { memory, event, ctx });
  return (!outcome.ok || !outcome.nextMemory)
    ? {
        ok: false,
        reason: outcome.refusalReason || `${event.type} invalid in ${memory.state}`,
      }
    : {
        ok: true,
        plan: {
          fromState: memory.state,
          nextState: outcome.nextMemory.state,
          eventType: event.type,
          shouldForceRelaunch: outcome.shouldForceRelaunch,
          shouldReleaseLock: outcome.shouldReleaseLock,
          reason: outcome.reason,
          nextMemory: outcome.nextMemory,
        },
      };
}

export function applyAppUpdateOtaEvent(
  memory: AppUpdateOtaMemory,
  event: AppUpdateOtaEvent,
  ctx: AppUpdateOtaEvalContext,
): { memory: AppUpdateOtaMemory; plan?: AppUpdateOtaTransitionPlan; refusedReason?: string } {
  const result = evaluateAppUpdateOtaTransition(memory, event, ctx);
  return result.ok
    ? { memory: result.plan.nextMemory, plan: result.plan }
    : { memory, refusedReason: result.reason };
}
