/**
 * Pure zero-IO declarative table-driven FSM operator for zterm Mac & Android OTA update lifecycle.
 * Prevents duplicate concurrent downloads, enforces explicit RESTARTING transition,
 * and drives both runtime guards and UI update buttons from one enabledOps table.
 */

import {
  evaluateEnabledOpsTable,
  evaluateFsmTable,
  type FsmEnabledOpRow,
  type FsmTransitionRow,
} from './table-engine.js';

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

// @table:transitions object=AppUpdateOta module=app-update-ota-fsm initial=OTA_IDLE terminal=OTA_RESTARTING
export const APP_UPDATE_OTA_TRANSITION_SPEC = [
  { from: 'OTA_IDLE', op: 'CHECK_STARTED', guard: '-', to: 'OTA_CHECKING', emit: 'fetch_manifest' },
  { from: 'OTA_CHECKING', op: 'CHECK_UP_TO_DATE', guard: '-', to: 'UP_TO_DATE', emit: 'up_to_date' },
  { from: 'UP_TO_DATE', op: 'CHECK_STARTED', guard: '-', to: 'OTA_CHECKING', emit: 'fetch_manifest' },
  { from: 'OTA_CHECKING', op: 'CHECK_AVAILABLE', guard: '-', to: 'UPDATE_AVAILABLE', emit: 'offer_upgrade' },
  { from: 'UPDATE_AVAILABLE', op: 'DOWNLOAD_STARTED', guard: '-', to: 'OTA_DOWNLOADING', emit: 'stream_bundle' },
  { from: 'OTA_DOWNLOADING', op: 'VERIFY_STARTED', guard: '-', to: 'VERIFYING_AND_EXTRACTING', emit: 'verify_sha256' },
  { from: 'VERIFYING_AND_EXTRACTING', op: 'INSTALL_STARTED', guard: '-', to: 'OTA_INSTALLING', emit: 'apply_bundle' },
  { from: 'OTA_INSTALLING', op: 'RESTART_TRIGGERED', guard: '-', to: 'OTA_RESTARTING', emit: 'relaunch_app' },
  { from: 'OTA_CHECKING', op: 'UPDATE_FAILED', guard: '-', to: 'OTA_ERROR', emit: 'record_error' },
  { from: 'OTA_DOWNLOADING', op: 'UPDATE_FAILED', guard: '-', to: 'OTA_ERROR', emit: 'record_error' },
  { from: 'VERIFYING_AND_EXTRACTING', op: 'UPDATE_FAILED', guard: '-', to: 'OTA_ERROR', emit: 'record_error' },
  { from: 'OTA_INSTALLING', op: 'UPDATE_FAILED', guard: '-', to: 'OTA_ERROR', emit: 'record_error' },
  { from: 'OTA_ERROR', op: 'CHECK_STARTED', guard: '-', to: 'OTA_CHECKING', emit: 'retry_manifest' },
] as const;

export const APP_UPDATE_OTA_TRANSITION_TABLE: readonly FsmTransitionRow<
  AppUpdateOtaState,
  AppUpdateOtaMemory,
  AppUpdateOtaEvent,
  AppUpdateOtaEvalContext,
  AppUpdateTableAction
>[] = [
  {
    from: ['IDLE', 'UP_TO_DATE', 'UPDATE_AVAILABLE', 'ERROR'],
    on: 'CHECK_START',
    to: 'CHECKING',
    reduce: (m, _e, ctx, to) => ({
      ...m,
      state: to,
      enteredStateAtMs: ctx.nowMs,
      errorMessage: null,
      lastTransitionReason: '检查最新版本中',
    }),
    actions: [{ reason: '检查最新版本中', shouldForceRelaunch: false, shouldReleaseLock: false }],
  },
  {
    from: 'CHECKING',
    on: 'CHECK_UP_TO_DATE',
    to: 'UP_TO_DATE',
    reduce: (m, _e, ctx, to) => ({
      ...m,
      state: to,
      availableVersion: null,
      availableVersionCode: null,
      packageUrl: null,
      enteredStateAtMs: ctx.nowMs,
      errorMessage: null,
      lastTransitionReason: '当前已是最新版本',
    }),
    actions: [{ reason: '当前已是最新版本', shouldForceRelaunch: false, shouldReleaseLock: true }],
  },
  {
    from: 'CHECKING',
    on: 'CHECK_AVAILABLE',
    to: 'UPDATE_AVAILABLE',
    reduce: (m, e, ctx, to) => {
      if (e.type !== 'CHECK_AVAILABLE') return m;
      const reason = `发现新版本 ${e.versionName}`;
      return {
        ...m,
        state: to,
        availableVersion: e.versionName,
        availableVersionCode: e.versionCode,
        packageUrl: e.packageUrl,
        downloadPercent: 0,
        enteredStateAtMs: ctx.nowMs,
        errorMessage: null,
        lastTransitionReason: reason,
      };
    },
    actions: (_m, e) => [{
      reason: e.type === 'CHECK_AVAILABLE' ? `发现新版本 ${e.versionName}` : '发现新版本',
      shouldForceRelaunch: false,
      shouldReleaseLock: true,
    }],
  },
  {
    from: 'UPDATE_AVAILABLE',
    on: 'DOWNLOAD_START',
    guard: (m) => Boolean(m.packageUrl),
    to: 'DOWNLOADING',
    reduce: (m, _e, ctx, to) => ({
      ...m,
      state: to,
      downloadPercent: 0,
      enteredStateAtMs: ctx.nowMs,
      errorMessage: null,
      lastTransitionReason: `开始下载 ${m.availableVersion}`,
    }),
    actions: (m) => [{ reason: `开始下载 ${m.availableVersion}`, shouldForceRelaunch: false, shouldReleaseLock: false }],
  },
  {
    from: 'DOWNLOADING',
    on: 'DOWNLOAD_PROGRESS',
    to: 'DOWNLOADING',
    reduce: (m, e) => {
      const percent = e.type === 'DOWNLOAD_PROGRESS' ? Math.max(0, Math.min(100, Math.round(e.percent))) : m.downloadPercent;
      return {
        ...m,
        downloadPercent: percent,
        lastTransitionReason: `下载进度 ${percent}%`,
      };
    },
    actions: (m) => [{ reason: `下载进度 ${m.downloadPercent}%`, shouldForceRelaunch: false, shouldReleaseLock: false }],
  },
  {
    from: 'DOWNLOADING',
    on: 'DOWNLOAD_COMPLETE',
    to: 'VERIFYING_AND_EXTRACTING',
    reduce: (m, _e, ctx, to) => ({
      ...m,
      state: to,
      downloadPercent: 100,
      enteredStateAtMs: ctx.nowMs,
      lastTransitionReason: '校验并解压安装包',
    }),
    actions: [{ reason: '校验并解压安装包', shouldForceRelaunch: false, shouldReleaseLock: false }],
  },
  {
    from: 'VERIFYING_AND_EXTRACTING',
    on: 'EXTRACT_COMPLETE',
    to: 'INSTALLING',
    reduce: (m, _e, ctx, to) => ({
      ...m,
      state: to,
      enteredStateAtMs: ctx.nowMs,
      lastTransitionReason: '安装新版本应用中',
    }),
    actions: [{ reason: '安装新版本应用中', shouldForceRelaunch: false, shouldReleaseLock: false }],
  },
  {
    from: 'INSTALLING',
    on: 'INSTALL_COMPLETE',
    to: 'RESTARTING',
    reduce: (m, _e, ctx, to) => ({
      ...m,
      state: to,
      enteredStateAtMs: ctx.nowMs,
      lastTransitionReason: '安装完成，强制重启到新版本',
    }),
    actions: [{ reason: '安装完成，强制重启到新版本', shouldForceRelaunch: true, shouldReleaseLock: true }],
  },
  {
    from: ['CHECKING', 'DOWNLOADING'],
    on: 'CANCEL',
    to: (m) => (m.availableVersion ? 'UPDATE_AVAILABLE' : 'IDLE'),
    reduce: (m, _e, ctx, to) => ({
      ...m,
      state: to,
      downloadPercent: 0,
      enteredStateAtMs: ctx.nowMs,
      lastTransitionReason: '已取消更新操作',
    }),
    actions: [{ reason: '已取消更新操作', shouldForceRelaunch: false, shouldReleaseLock: true }],
  },
  {
    from: ['CHECKING', 'UP_TO_DATE', 'UPDATE_AVAILABLE', 'DOWNLOADING', 'VERIFYING_AND_EXTRACTING', 'INSTALLING', 'ERROR'],
    on: 'FAIL',
    to: 'ERROR',
    reduce: (m, e, ctx, to) => {
      const msg = e.type === 'FAIL' ? e.message : 'update failed';
      return {
        ...m,
        state: to,
        enteredStateAtMs: ctx.nowMs,
        errorMessage: msg,
        lastTransitionReason: msg,
      };
    },
    actions: (_m, e) => [{
      reason: e.type === 'FAIL' ? e.message : 'update failed',
      shouldForceRelaunch: false,
      shouldReleaseLock: true,
    }],
  },
];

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
