// @policy-table
/**
 * Pure zero-IO OTA update delivery, download completion, and lifecycle FSM operator
 * for zterm Mac & Android updates. Runtime truth is owned by the pure Rust
 * circuit module `zterm_network::app_update` through zero-import `network_wasm`;
 * the exported row types describe optional cold-table override inputs, while the
 * canonical tables live only in Rust.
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


export function decideAppUpdateDeliveryAction(
  facts: AppUpdateDeliveryFacts,
  table?: readonly AppUpdateDeliveryPolicyRow[],
): AppUpdateDeliveryAction {
  const request = { ...facts, ...(table && { table }) };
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


export function decideAppUpdateDownloadCompletionAction(
  initiatedSilently: boolean,
  table?: readonly AppUpdateDownloadCompletionPolicyRow[],
): AppUpdateDownloadCompletionAction {
  const request = { initiatedSilently, ...(table && { table }) };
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
  const valid = Boolean(outcome.ok && outcome.nextMemory);
  const nextMem = outcome.nextMemory ?? memory;
  const resultByValid: Record<'true' | 'false', AppUpdateOtaTransitionResult> = {
    false: {
      ok: false,
      reason: outcome.refusalReason || `${event.type} invalid in ${memory.state}`,
    },
    true: {
      ok: true,
      plan: {
        fromState: memory.state,
        nextState: nextMem.state,
        eventType: event.type,
        shouldForceRelaunch: outcome.shouldForceRelaunch,
        shouldReleaseLock: outcome.shouldReleaseLock,
        reason: outcome.reason,
        nextMemory: nextMem,
      },
    },
  };
  return resultByValid[String(valid) as 'true' | 'false'];
}

export function applyAppUpdateOtaEvent(
  memory: AppUpdateOtaMemory,
  event: AppUpdateOtaEvent,
  ctx: AppUpdateOtaEvalContext,
): { memory: AppUpdateOtaMemory; plan?: AppUpdateOtaTransitionPlan; refusedReason?: string } {
  const result = evaluateAppUpdateOtaTransition(memory, event, ctx);
  const okOut = result.ok && { memory: result.plan.nextMemory, plan: result.plan };
  const errOut = !result.ok && { memory, refusedReason: result.reason };
  return okOut || errOut || { memory };
}
