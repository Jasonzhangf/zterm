/**
 * Pure zero-IO declarative table-driven FSM operator for resumable file upload/download transfers.
 * Strictly separates active resume (PAUSED -> TRANSFERRING) from error retry
 * (ERROR -> TRANSFERRING) and enforces terminal immutability on DONE / CANCELLED.
 */

import type { FsmEnabledOp } from './index';
import {
  evaluateEnabledOpsTable,
  evaluateFsmTable,
  type FsmEnabledOpRow,
  type FsmTransitionRow,
} from './table-engine';

export type FileTransferState =
  | 'IDLE'
  | 'TRANSFERRING'
  | 'PAUSED'
  | 'SAVING'
  | 'DONE'
  | 'CANCELLED'
  | 'ERROR';

export type FileTransferOp = 'start' | 'pause' | 'resume' | 'retry' | 'cancel';

export type EnabledFileTransferOp = FsmEnabledOp<FileTransferOp>;

export interface FileTransferMemory {
  state: FileTransferState;
  transferId: string;
  direction: 'upload' | 'download';
  bytesTransferred: number;
  totalBytes: number;
  enteredStateAtMs: number;
  errorMessage: string | null;
  lastTransitionReason: string | null;
}

export interface FileTransferEvalContext {
  nowMs: number;
}

export type FileTransferEvent =
  | { type: 'START'; totalBytes: number }
  | { type: 'CHUNK_PROGRESS'; bytesTransferred: number }
  | { type: 'PAUSE' }
  | { type: 'RESUME' }
  | { type: 'RETRY' }
  | { type: 'BEGIN_SAVE' }
  | { type: 'COMPLETE' }
  | { type: 'CANCEL' }
  | { type: 'FAIL'; message: string };

export interface FileTransferTransitionPlan {
  fromState: FileTransferState;
  nextState: FileTransferState;
  eventType: FileTransferEvent['type'];
  shouldFinalizeHandle: boolean;
  reason: string;
  nextMemory: FileTransferMemory;
}

export type FileTransferTransitionResult =
  | { ok: true; plan: FileTransferTransitionPlan }
  | { ok: false; reason: string };

type FileTransferTableAction = {
  readonly reason: string;
  readonly shouldFinalizeHandle: boolean;
};

export const FILE_TRANSFER_ENABLED_OPS_TABLE: readonly FsmEnabledOpRow<
  FileTransferState,
  FileTransferMemory,
  FileTransferOp
>[] = [
  { op: 'start', allowedStates: ['IDLE'], disabledReason: (m) => `cannot start in ${m.state}` },
  { op: 'pause', allowedStates: ['TRANSFERRING'], disabledReason: (m) => `pause only allowed while TRANSFERRING (${m.state})` },
  { op: 'resume', allowedStates: ['PAUSED'], disabledReason: (m) => `resume only allowed while PAUSED (${m.state})` },
  { op: 'retry', allowedStates: ['ERROR'], disabledReason: (m) => `retry only allowed while ERROR (${m.state})` },
  { op: 'cancel', allowedStates: ['TRANSFERRING', 'PAUSED', 'ERROR'], disabledReason: (m) => `cannot cancel in ${m.state}` },
];

// @table:transitions object=FileTransferSession module=file-transfer-fsm initial=TRANSFER_IDLE terminal=TRANSFER_DONE,TRANSFER_CANCELLED
export const FILE_TRANSFER_TRANSITION_SPEC = [
  { from: 'TRANSFER_IDLE', op: 'START', guard: '-', to: 'TRANSFERRING', emit: 'pump_chunks' },
  { from: 'TRANSFERRING', op: 'PAUSE', guard: '-', to: 'TRANSFER_PAUSED', emit: 'halt_chunks' },
  { from: 'TRANSFER_PAUSED', op: 'RESUME', guard: '-', to: 'TRANSFERRING', emit: 'resume_chunks' },
  { from: 'TRANSFERRING', op: 'BEGIN_SAVE', guard: '-', to: 'TRANSFER_SAVING', emit: 'commit_file' },
  { from: 'TRANSFER_SAVING', op: 'COMPLETE', guard: '-', to: 'TRANSFER_DONE', emit: 'finalize_success' },
  { from: 'TRANSFERRING', op: 'FAIL', guard: '-', to: 'TRANSFER_ERROR', emit: 'record_fault' },
  { from: 'TRANSFER_SAVING', op: 'FAIL', guard: '-', to: 'TRANSFER_ERROR', emit: 'record_fault' },
  { from: 'TRANSFER_ERROR', op: 'RETRY', guard: '-', to: 'TRANSFERRING', emit: 'retry_from_offset' },
  { from: 'TRANSFERRING', op: 'CANCEL', guard: '-', to: 'TRANSFER_CANCELLED', emit: 'abort_cleanup' },
  { from: 'TRANSFER_PAUSED', op: 'CANCEL', guard: '-', to: 'TRANSFER_CANCELLED', emit: 'abort_cleanup' },
  { from: 'TRANSFER_ERROR', op: 'CANCEL', guard: '-', to: 'TRANSFER_CANCELLED', emit: 'abort_cleanup' },
] as const;

export const FILE_TRANSFER_TRANSITION_TABLE: readonly FsmTransitionRow<
  FileTransferState,
  FileTransferMemory,
  FileTransferEvent,
  FileTransferEvalContext,
  FileTransferTableAction
>[] = [
  {
    from: 'IDLE',
    on: 'START',
    to: 'TRANSFERRING',
    reduce: (m, e, ctx, to) => ({
      ...m,
      state: to,
      totalBytes: e.type === 'START' ? Math.max(0, Math.round(e.totalBytes)) : m.totalBytes,
      bytesTransferred: 0,
      enteredStateAtMs: ctx.nowMs,
      errorMessage: null,
      lastTransitionReason: '开始文件传输',
    }),
    actions: [{ reason: '开始文件传输', shouldFinalizeHandle: false }],
  },
  {
    from: 'TRANSFERRING',
    on: 'CHUNK_PROGRESS',
    to: 'TRANSFERRING',
    reduce: (m, e) => ({
      ...m,
      bytesTransferred: e.type === 'CHUNK_PROGRESS'
        ? Math.max(m.bytesTransferred, Math.round(e.bytesTransferred))
        : m.bytesTransferred,
      lastTransitionReason: '传输进度推进',
    }),
    actions: [{ reason: '传输进度推进', shouldFinalizeHandle: false }],
  },
  {
    from: 'TRANSFERRING',
    on: 'PAUSE',
    to: 'PAUSED',
    reduce: (m, _e, ctx, to) => ({
      ...m,
      state: to,
      enteredStateAtMs: ctx.nowMs,
      lastTransitionReason: '已暂停传输',
    }),
    actions: [{ reason: '已暂停传输', shouldFinalizeHandle: false }],
  },
  {
    from: 'PAUSED',
    on: 'RESUME',
    to: 'TRANSFERRING',
    reduce: (m, _e, ctx, to) => ({
      ...m,
      state: to,
      enteredStateAtMs: ctx.nowMs,
      errorMessage: null,
      lastTransitionReason: '从暂停位置续传',
    }),
    actions: [{ reason: '从暂停位置续传', shouldFinalizeHandle: false }],
  },
  {
    from: 'ERROR',
    on: 'RETRY',
    to: 'TRANSFERRING',
    reduce: (m, _e, ctx, to) => ({
      ...m,
      state: to,
      enteredStateAtMs: ctx.nowMs,
      errorMessage: null,
      lastTransitionReason: '从错误态断点重试',
    }),
    actions: [{ reason: '从错误态断点重试', shouldFinalizeHandle: false }],
  },
  {
    from: 'TRANSFERRING',
    on: 'BEGIN_SAVE',
    to: 'SAVING',
    reduce: (m, _e, ctx, to) => ({
      ...m,
      state: to,
      enteredStateAtMs: ctx.nowMs,
      lastTransitionReason: '传输完成，落盘校验中',
    }),
    actions: [{ reason: '传输完成，落盘校验中', shouldFinalizeHandle: false }],
  },
  {
    from: ['TRANSFERRING', 'SAVING'],
    on: 'COMPLETE',
    to: 'DONE',
    reduce: (m, _e, ctx, to) => ({
      ...m,
      state: to,
      bytesTransferred: Math.max(m.bytesTransferred, m.totalBytes),
      enteredStateAtMs: ctx.nowMs,
      errorMessage: null,
      lastTransitionReason: '文件传输完成',
    }),
    actions: [{ reason: '文件传输完成', shouldFinalizeHandle: true }],
  },
  {
    from: ['TRANSFERRING', 'PAUSED', 'ERROR'],
    on: 'CANCEL',
    to: 'CANCELLED',
    reduce: (m, _e, ctx, to) => ({
      ...m,
      state: to,
      enteredStateAtMs: ctx.nowMs,
      lastTransitionReason: '用户取消传输',
    }),
    actions: [{ reason: '用户取消传输', shouldFinalizeHandle: true }],
  },
  {
    from: ['TRANSFERRING', 'SAVING'],
    on: 'FAIL',
    to: 'ERROR',
    reduce: (m, e, ctx, to) => {
      const msg = e.type === 'FAIL' ? e.message : 'transfer failed';
      return {
        ...m,
        state: to,
        enteredStateAtMs: ctx.nowMs,
        errorMessage: msg,
        lastTransitionReason: msg,
      };
    },
    actions: (_m, e) => [{ reason: e.type === 'FAIL' ? e.message : 'transfer failed', shouldFinalizeHandle: true }],
  },
];

export function createInitialFileTransferMemory(
  transferId: string,
  direction: 'upload' | 'download',
  nowMs = Date.now(),
): FileTransferMemory {
  return {
    state: 'IDLE',
    transferId,
    direction,
    bytesTransferred: 0,
    totalBytes: 0,
    enteredStateAtMs: nowMs,
    errorMessage: null,
    lastTransitionReason: null,
  };
}

export function enabledFileTransferOperations(
  memory: FileTransferMemory,
): EnabledFileTransferOp[] {
  return evaluateEnabledOpsTable(FILE_TRANSFER_ENABLED_OPS_TABLE, memory, undefined);
}

export function evaluateFileTransferTransition(
  memory: FileTransferMemory,
  event: FileTransferEvent,
  ctx: FileTransferEvalContext,
): FileTransferTransitionResult {
  const result = evaluateFsmTable(
    FILE_TRANSFER_TRANSITION_TABLE,
    memory,
    event,
    ctx,
    (m, e) => `${e.type} invalid in ${m.state}`,
  );
  if (!result.matched || result.refusedReason !== undefined) {
    return { ok: false, reason: result.refusedReason || `${event.type} invalid in ${memory.state}` };
  }
  const meta = result.actions[0] ?? { reason: '', shouldFinalizeHandle: false };
  return {
    ok: true,
    plan: {
      fromState: memory.state,
      nextState: result.memory.state,
      eventType: event.type,
      shouldFinalizeHandle: meta.shouldFinalizeHandle,
      reason: meta.reason,
      nextMemory: result.memory,
    },
  };
}

export function applyFileTransferEvent(
  memory: FileTransferMemory,
  event: FileTransferEvent,
  ctx: FileTransferEvalContext,
): { memory: FileTransferMemory; plan?: FileTransferTransitionPlan; refusedReason?: string } {
  const result = evaluateFileTransferTransition(memory, event, ctx);
  if (!result.ok) return { memory, refusedReason: result.reason };
  return { memory: result.plan.nextMemory, plan: result.plan };
}
