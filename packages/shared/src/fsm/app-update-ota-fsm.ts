/**
 * Pure zero-IO declarative table-driven FSM operator for zterm Mac & Android OTA update lifecycle.
 * Prevents duplicate concurrent downloads, enforces explicit RESTARTING transition,
 * and drives both runtime guards and UI update buttons from one enabledOps table.
 */

import {
  decideRow,
  evaluateEnabledOpsTable,
  evaluateFsmTable,
  type FsmEnabledOpRow,
  type FsmTransitionRow,
} from './table-engine.js';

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
  return decideRow(
    table,
    (row) =>
      row.trigger === facts.trigger
      && (row.suppressed === undefined || row.suppressed === facts.suppressed)
      && (row.hasStagedReadyPackage === undefined || row.hasStagedReadyPackage === facts.hasStagedReadyPackage)
      && (row.updateAvailable === undefined || row.updateAvailable === facts.updateAvailable)
      && (row.alreadyDownloading === undefined || row.alreadyDownloading === facts.alreadyDownloading),
  ).action;
}

export type AppUpdateDownloadCompletionAction =
  | 'stage-for-next-startup'
  | 'prompt-install-immediately';

export interface AppUpdateDownloadCompletionPolicyRow {
  readonly initiatedSilently: boolean;
  readonly action: AppUpdateDownloadCompletionAction;
}

// @table:decisions object=AppUpdateDeliveryPolicy module=app-update-ota-fsm
export const APP_UPDATE_DOWNLOAD_COMPLETION_POLICY_TABLE: readonly AppUpdateDownloadCompletionPolicyRow[] = Object.freeze([
  { initiatedSilently: true, action: 'stage-for-next-startup' },
  { initiatedSilently: false, action: 'prompt-install-immediately' },
]);

export function decideAppUpdateDownloadCompletionAction(
  initiatedSilently: boolean,
  table: readonly AppUpdateDownloadCompletionPolicyRow[] = APP_UPDATE_DOWNLOAD_COMPLETION_POLICY_TABLE,
): AppUpdateDownloadCompletionAction {
  return decideRow(table, (row) => row.initiatedSilently === initiatedSilently).action;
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

type AppUpdateTableAction = {
  readonly reason: string;
  readonly shouldForceRelaunch: boolean;
  readonly shouldReleaseLock: boolean;
};

export const APP_UPDATE_OTA_ENABLED_OPS_TABLE: readonly FsmEnabledOpRow<
  AppUpdateOtaState,
  AppUpdateOtaMemory,
  AppUpdateOtaOp
>[] = [
  {
    op: 'check',
    allowedStates: ['IDLE', 'UP_TO_DATE', 'UPDATE_AVAILABLE', 'ERROR'],
    disabledReason: (m) => `update busy in ${m.state}`,
  },
  {
    op: 'downloadAndInstall',
    allowedStates: ['UPDATE_AVAILABLE'],
    guard: (m) => Boolean(m.packageUrl),
    disabledReason: (m) => `no installable update in ${m.state}`,
  },
  {
    op: 'cancel',
    allowedStates: ['CHECKING', 'DOWNLOADING'],
    disabledReason: (m) => `cannot cancel in ${m.state}`,
  },
  {
    op: 'retry',
    allowedStates: ['ERROR'],
    disabledReason: (m) => `not in ERROR (${m.state})`,
  },
];

type UpdateRow = FsmTransitionRow<AppUpdateOtaState, AppUpdateOtaMemory, AppUpdateOtaEvent, AppUpdateOtaEvalContext, AppUpdateTableAction>;
type UpdateRule = Omit<UpdateRow, 'on' | 'actions'> & {
  op: AppUpdateOtaEvent['type'];
  shouldReleaseLock: boolean;
  shouldForceRelaunch?: boolean;
};

const check: UpdateRow['reduce'] = (m, _e, ctx, state) => ({
  ...m, state, enteredStateAtMs: ctx.nowMs, errorMessage: null, lastTransitionReason: '检查最新版本中',
});
const cancel: UpdateRow['reduce'] = (m, _e, ctx, state) => ({
  ...m, state, downloadPercent: 0, enteredStateAtMs: ctx.nowMs, lastTransitionReason: '已取消更新操作',
});
const fail: UpdateRow['reduce'] = (m, e, ctx, state) => {
  const message = e.type === 'FAIL' ? e.message : 'update failed';
  return { ...m, state, enteredStateAtMs: ctx.nowMs, errorMessage: message, lastTransitionReason: message };
};
const hasVersion = (m: AppUpdateOtaMemory) => Boolean(m.availableVersion);
const noVersion = (m: AppUpdateOtaMemory) => !hasVersion(m);

// @table:transitions object=AppUpdateOta module=app-update-ota-fsm initial=IDLE terminal=RESTARTING
const updateRows: readonly UpdateRule[] = [
  { from: 'IDLE', op: 'CHECK_START', to: 'CHECKING', reduce: check, shouldReleaseLock: false },
  { from: 'UP_TO_DATE', op: 'CHECK_START', to: 'CHECKING', reduce: check, shouldReleaseLock: false },
  { from: 'UPDATE_AVAILABLE', op: 'CHECK_START', to: 'CHECKING', reduce: check, shouldReleaseLock: false },
  { from: 'ERROR', op: 'CHECK_START', to: 'CHECKING', reduce: check, shouldReleaseLock: false },
  {
    from: 'CHECKING', op: 'CHECK_UP_TO_DATE', to: 'UP_TO_DATE', shouldReleaseLock: true,
    reduce: (m, _e, ctx, state) => ({
      ...m, state, availableVersion: null, availableVersionCode: null, packageUrl: null,
      enteredStateAtMs: ctx.nowMs, errorMessage: null, lastTransitionReason: '当前已是最新版本',
    }),
  },
  {
    from: 'CHECKING', op: 'CHECK_AVAILABLE', to: 'UPDATE_AVAILABLE', shouldReleaseLock: true,
    reduce: (m, e, ctx, state) => {
      if (e.type !== 'CHECK_AVAILABLE') return m;
      return {
        ...m, state, availableVersion: e.versionName, availableVersionCode: e.versionCode, packageUrl: e.packageUrl,
        downloadPercent: 0, enteredStateAtMs: ctx.nowMs, errorMessage: null,
        lastTransitionReason: `发现新版本 ${e.versionName}`,
      };
    },
  },
  {
    from: 'UPDATE_AVAILABLE', op: 'DOWNLOAD_START', to: 'DOWNLOADING', shouldReleaseLock: false,
    guard: m => Boolean(m.packageUrl),
    reduce: (m, _e, ctx, state) => ({
      ...m, state, downloadPercent: 0, enteredStateAtMs: ctx.nowMs,
      errorMessage: null, lastTransitionReason: `开始下载 ${m.availableVersion}`,
    }),
  },
  {
    from: 'DOWNLOADING', op: 'DOWNLOAD_PROGRESS', to: 'DOWNLOADING', shouldReleaseLock: false,
    reduce: (m, e, _ctx, state) => {
      const percent = e.type === 'DOWNLOAD_PROGRESS' ? Math.max(0, Math.min(100, Math.round(e.percent))) : m.downloadPercent;
      return { ...m, state, downloadPercent: percent, lastTransitionReason: `下载进度 ${percent}%` };
    },
  },
  {
    from: 'DOWNLOADING', op: 'DOWNLOAD_COMPLETE', to: 'VERIFYING_AND_EXTRACTING', shouldReleaseLock: false,
    reduce: (m, _e, ctx, state) => ({
      ...m, state, downloadPercent: 100, enteredStateAtMs: ctx.nowMs, lastTransitionReason: '校验并解压安装包',
    }),
  },
  {
    from: 'VERIFYING_AND_EXTRACTING', op: 'EXTRACT_COMPLETE', to: 'INSTALLING', shouldReleaseLock: false,
    reduce: (m, _e, ctx, state) => ({ ...m, state, enteredStateAtMs: ctx.nowMs, lastTransitionReason: '安装新版本应用中' }),
  },
  {
    from: 'INSTALLING', op: 'INSTALL_COMPLETE', to: 'RESTARTING', shouldReleaseLock: true, shouldForceRelaunch: true,
    reduce: (m, _e, ctx, state) => ({
      ...m, state, enteredStateAtMs: ctx.nowMs, lastTransitionReason: '安装完成，强制重启到新版本',
    }),
  },
  { from: 'CHECKING', op: 'CANCEL', guard: hasVersion, to: 'UPDATE_AVAILABLE', reduce: cancel, shouldReleaseLock: true },
  { from: 'CHECKING', op: 'CANCEL', guard: noVersion, to: 'IDLE', reduce: cancel, shouldReleaseLock: true },
  { from: 'DOWNLOADING', op: 'CANCEL', guard: hasVersion, to: 'UPDATE_AVAILABLE', reduce: cancel, shouldReleaseLock: true },
  { from: 'DOWNLOADING', op: 'CANCEL', guard: noVersion, to: 'IDLE', reduce: cancel, shouldReleaseLock: true },
  { from: 'CHECKING', op: 'FAIL', to: 'ERROR', reduce: fail, shouldReleaseLock: true },
  { from: 'UP_TO_DATE', op: 'FAIL', to: 'ERROR', reduce: fail, shouldReleaseLock: true },
  { from: 'UPDATE_AVAILABLE', op: 'FAIL', to: 'ERROR', reduce: fail, shouldReleaseLock: true },
  { from: 'DOWNLOADING', op: 'FAIL', to: 'ERROR', reduce: fail, shouldReleaseLock: true },
  { from: 'VERIFYING_AND_EXTRACTING', op: 'FAIL', to: 'ERROR', reduce: fail, shouldReleaseLock: true },
  { from: 'INSTALLING', op: 'FAIL', to: 'ERROR', reduce: fail, shouldReleaseLock: true },
  { from: 'ERROR', op: 'FAIL', to: 'ERROR', reduce: fail, shouldReleaseLock: true },
];

export const APP_UPDATE_OTA_TRANSITION_TABLE: readonly UpdateRow[] = updateRows.map(
  ({ op, shouldReleaseLock, shouldForceRelaunch = false, ...row }) => ({
    ...row, on: op, actions: next => [{ reason: next.lastTransitionReason!, shouldReleaseLock, shouldForceRelaunch }],
  }),
);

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
  return evaluateEnabledOpsTable(APP_UPDATE_OTA_ENABLED_OPS_TABLE, memory, undefined);
}

export function evaluateAppUpdateOtaTransition(
  memory: AppUpdateOtaMemory,
  event: AppUpdateOtaEvent,
  ctx: AppUpdateOtaEvalContext,
): AppUpdateOtaTransitionResult {
  const result = evaluateFsmTable(
    APP_UPDATE_OTA_TRANSITION_TABLE,
    memory,
    event,
    ctx,
    (m, e) => `${e.type} invalid in ${m.state}`,
  );
  if (!result.matched || result.refusedReason !== undefined) {
    return { ok: false, reason: result.refusedReason || `${event.type} invalid in ${memory.state}` };
  }
  const meta = result.actions[0] ?? { reason: '', shouldForceRelaunch: false, shouldReleaseLock: false };
  return {
    ok: true,
    plan: {
      fromState: memory.state,
      nextState: result.memory.state,
      eventType: event.type,
      shouldForceRelaunch: meta.shouldForceRelaunch,
      shouldReleaseLock: meta.shouldReleaseLock,
      reason: meta.reason,
      nextMemory: result.memory,
    },
  };
}

export function applyAppUpdateOtaEvent(
  memory: AppUpdateOtaMemory,
  event: AppUpdateOtaEvent,
  ctx: AppUpdateOtaEvalContext,
): { memory: AppUpdateOtaMemory; plan?: AppUpdateOtaTransitionPlan; refusedReason?: string } {
  const result = evaluateAppUpdateOtaTransition(memory, event, ctx);
  if (!result.ok) return { memory, refusedReason: result.reason };
  return { memory: result.plan.nextMemory, plan: result.plan };
}
