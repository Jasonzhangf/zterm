/**
 * Pure zero-IO FSM operator for zterm Mac & Android OTA update lifecycle.
 * Prevents duplicate concurrent downloads, enforces explicit RESTARTING transition,
 * and drives both runtime guards and UI update buttons from one enabledOps table.
 */

import type { FsmEnabledOp } from './index';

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

export type EnabledAppUpdateOtaOp = FsmEnabledOp<AppUpdateOtaOp>;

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
  const s = memory.state;
  const checkEnabled = s === 'IDLE' || s === 'UP_TO_DATE' || s === 'UPDATE_AVAILABLE' || s === 'ERROR';
  const downloadEnabled = s === 'UPDATE_AVAILABLE' && Boolean(memory.packageUrl);
  const cancelEnabled = s === 'CHECKING' || s === 'DOWNLOADING';
  const retryEnabled = s === 'ERROR';

  return [
    { op: 'check', enabled: checkEnabled, ...(checkEnabled ? {} : { reason: `update busy in ${s}` }) },
    { op: 'downloadAndInstall', enabled: downloadEnabled, ...(downloadEnabled ? {} : { reason: `no installable update in ${s}` }) },
    { op: 'cancel', enabled: cancelEnabled, ...(cancelEnabled ? {} : { reason: `cannot cancel in ${s}` }) },
    { op: 'retry', enabled: retryEnabled, ...(retryEnabled ? {} : { reason: `not in ERROR (${s})` }) },
  ];
}

function gateOp(ops: readonly EnabledAppUpdateOtaOp[], op: AppUpdateOtaOp): EnabledAppUpdateOtaOp {
  return ops.find((e) => e.op === op) ?? { op, enabled: false, reason: `unknown op ${op}` };
}

function makePlan(
  memory: AppUpdateOtaMemory,
  nextMemory: AppUpdateOtaMemory,
  eventType: AppUpdateOtaEvent['type'],
  reason: string,
  opts?: { shouldForceRelaunch?: boolean; shouldReleaseLock?: boolean },
): AppUpdateOtaTransitionResult {
  return {
    ok: true,
    plan: {
      fromState: memory.state,
      nextState: nextMemory.state,
      eventType,
      shouldForceRelaunch: Boolean(opts?.shouldForceRelaunch),
      shouldReleaseLock: Boolean(opts?.shouldReleaseLock),
      reason,
      nextMemory: {
        ...nextMemory,
        lastTransitionReason: reason,
      },
    },
  };
}

export function evaluateAppUpdateOtaTransition(
  memory: AppUpdateOtaMemory,
  event: AppUpdateOtaEvent,
  ctx: AppUpdateOtaEvalContext,
): AppUpdateOtaTransitionResult {
  const ops = enabledAppUpdateOtaOperations(memory);
  const nowMs = ctx.nowMs;

  switch (event.type) {
    case 'CHECK_START': {
      const gate = gateOp(ops, 'check');
      if (!gate.enabled) return { ok: false, reason: gate.reason || 'check disabled' };
      return makePlan(
        memory,
        {
          ...memory,
          state: 'CHECKING',
          enteredStateAtMs: nowMs,
          errorMessage: null,
        },
        'CHECK_START',
        '检查最新版本中',
      );
    }

    case 'CHECK_UP_TO_DATE': {
      if (memory.state !== 'CHECKING') return { ok: false, reason: `CHECK_UP_TO_DATE invalid in ${memory.state}` };
      return makePlan(
        memory,
        {
          ...memory,
          state: 'UP_TO_DATE',
          availableVersion: null,
          availableVersionCode: null,
          packageUrl: null,
          enteredStateAtMs: nowMs,
          errorMessage: null,
        },
        'CHECK_UP_TO_DATE',
        '当前已是最新版本',
        { shouldReleaseLock: true },
      );
    }

    case 'CHECK_AVAILABLE': {
      if (memory.state !== 'CHECKING') return { ok: false, reason: `CHECK_AVAILABLE invalid in ${memory.state}` };
      return makePlan(
        memory,
        {
          ...memory,
          state: 'UPDATE_AVAILABLE',
          availableVersion: event.versionName,
          availableVersionCode: event.versionCode,
          packageUrl: event.packageUrl,
          downloadPercent: 0,
          enteredStateAtMs: nowMs,
          errorMessage: null,
        },
        'CHECK_AVAILABLE',
        `发现新版本 ${event.versionName}`,
        { shouldReleaseLock: true },
      );
    }

    case 'DOWNLOAD_START': {
      const gate = gateOp(ops, 'downloadAndInstall');
      if (!gate.enabled) return { ok: false, reason: gate.reason || 'downloadAndInstall disabled' };
      return makePlan(
        memory,
        {
          ...memory,
          state: 'DOWNLOADING',
          downloadPercent: 0,
          enteredStateAtMs: nowMs,
          errorMessage: null,
        },
        'DOWNLOAD_START',
        `开始下载 ${memory.availableVersion}`,
      );
    }

    case 'DOWNLOAD_PROGRESS': {
      if (memory.state !== 'DOWNLOADING') return { ok: false, reason: `DOWNLOAD_PROGRESS invalid in ${memory.state}` };
      const percent = Math.max(0, Math.min(100, Math.round(event.percent)));
      return makePlan(
        memory,
        { ...memory, downloadPercent: percent },
        'DOWNLOAD_PROGRESS',
        `下载进度 ${percent}%`,
      );
    }

    case 'DOWNLOAD_COMPLETE': {
      if (memory.state !== 'DOWNLOADING') return { ok: false, reason: `DOWNLOAD_COMPLETE invalid in ${memory.state}` };
      return makePlan(
        memory,
        {
          ...memory,
          state: 'VERIFYING_AND_EXTRACTING',
          downloadPercent: 100,
          enteredStateAtMs: nowMs,
        },
        'DOWNLOAD_COMPLETE',
        '校验并解压安装包',
      );
    }

    case 'EXTRACT_COMPLETE': {
      if (memory.state !== 'VERIFYING_AND_EXTRACTING') {
        return { ok: false, reason: `EXTRACT_COMPLETE invalid in ${memory.state}` };
      }
      return makePlan(
        memory,
        {
          ...memory,
          state: 'INSTALLING',
          enteredStateAtMs: nowMs,
        },
        'EXTRACT_COMPLETE',
        '安装新版本应用中',
      );
    }

    case 'INSTALL_COMPLETE': {
      if (memory.state !== 'INSTALLING') return { ok: false, reason: `INSTALL_COMPLETE invalid in ${memory.state}` };
      return makePlan(
        memory,
        {
          ...memory,
          state: 'RESTARTING',
          enteredStateAtMs: nowMs,
        },
        'INSTALL_COMPLETE',
        '安装完成，强制重启到新版本',
        { shouldForceRelaunch: true, shouldReleaseLock: true },
      );
    }

    case 'CANCEL': {
      const gate = gateOp(ops, 'cancel');
      if (!gate.enabled) return { ok: false, reason: gate.reason || 'cancel disabled' };
      return makePlan(
        memory,
        {
          ...memory,
          state: memory.availableVersion ? 'UPDATE_AVAILABLE' : 'IDLE',
          downloadPercent: 0,
          enteredStateAtMs: nowMs,
        },
        'CANCEL',
        '已取消更新操作',
        { shouldReleaseLock: true },
      );
    }

    case 'FAIL': {
      if (memory.state === 'IDLE' || memory.state === 'RESTARTING') {
        return { ok: false, reason: `FAIL invalid in ${memory.state}` };
      }
      return makePlan(
        memory,
        {
          ...memory,
          state: 'ERROR',
          enteredStateAtMs: nowMs,
          errorMessage: event.message,
        },
        'FAIL',
        event.message,
        { shouldReleaseLock: true },
      );
    }
  }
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
