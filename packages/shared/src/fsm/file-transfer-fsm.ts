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

type TransferRow = FsmTransitionRow<FileTransferState, FileTransferMemory, FileTransferEvent, FileTransferEvalContext, FileTransferTableAction>;

const complete: TransferRow['reduce'] = (m, _e, ctx, state) => ({
  ...m, state, bytesTransferred: Math.max(m.bytesTransferred, m.totalBytes), enteredStateAtMs: ctx.nowMs,
  errorMessage: null, lastTransitionReason: '文件传输完成',
});
const cancel: TransferRow['reduce'] = (m, _e, ctx, state) => ({
  ...m, state, enteredStateAtMs: ctx.nowMs, lastTransitionReason: '用户取消传输',
});
const fail: TransferRow['reduce'] = (m, e, ctx, state) => {
  const message = e.type === 'FAIL' ? e.message : 'transfer failed';
  return { ...m, state, enteredStateAtMs: ctx.nowMs, errorMessage: message, lastTransitionReason: message };
};

// @table:transitions object=FileTransferSession module=file-transfer-fsm initial=IDLE terminal=DONE,CANCELLED
const transferRows: readonly {
  from: FileTransferState;
  op: FileTransferEvent['type'];
  to: FileTransferState;
  reduce: NonNullable<TransferRow['reduce']>;
  shouldFinalizeHandle: boolean;
}[] = [
  {
    from: 'IDLE', op: 'START', to: 'TRANSFERRING', shouldFinalizeHandle: false,
    reduce: (m, e, ctx, state) => ({
      ...m, state, enteredStateAtMs: ctx.nowMs,
      totalBytes: e.type === 'START' ? Math.max(0, Math.round(e.totalBytes)) : m.totalBytes,
      bytesTransferred: 0, errorMessage: null, lastTransitionReason: '开始文件传输',
    }),
  },
  {
    from: 'TRANSFERRING', op: 'CHUNK_PROGRESS', to: 'TRANSFERRING', shouldFinalizeHandle: false,
    reduce: (m, e, _ctx, state) => ({
      ...m, state,
      bytesTransferred: e.type === 'CHUNK_PROGRESS'
        ? Math.max(m.bytesTransferred, Math.round(e.bytesTransferred)) : m.bytesTransferred,
      lastTransitionReason: '传输进度推进',
    }),
  },
  {
    from: 'TRANSFERRING', op: 'PAUSE', to: 'PAUSED', shouldFinalizeHandle: false,
    reduce: (m, _e, ctx, state) => ({ ...m, state, enteredStateAtMs: ctx.nowMs, lastTransitionReason: '已暂停传输' }),
  },
  {
    from: 'PAUSED', op: 'RESUME', to: 'TRANSFERRING', shouldFinalizeHandle: false,
    reduce: (m, _e, ctx, state) => ({
      ...m, state, enteredStateAtMs: ctx.nowMs, errorMessage: null, lastTransitionReason: '从暂停位置续传',
    }),
  },
  {
    from: 'ERROR', op: 'RETRY', to: 'TRANSFERRING', shouldFinalizeHandle: false,
    reduce: (m, _e, ctx, state) => ({
      ...m, state, enteredStateAtMs: ctx.nowMs, errorMessage: null, lastTransitionReason: '从错误态断点重试',
    }),
  },
  {
    from: 'TRANSFERRING', op: 'BEGIN_SAVE', to: 'SAVING', shouldFinalizeHandle: false,
    reduce: (m, _e, ctx, state) => ({ ...m, state, enteredStateAtMs: ctx.nowMs, lastTransitionReason: '传输完成，落盘校验中' }),
  },
  { from: 'TRANSFERRING', op: 'COMPLETE', to: 'DONE', reduce: complete, shouldFinalizeHandle: true },
  { from: 'SAVING', op: 'COMPLETE', to: 'DONE', reduce: complete, shouldFinalizeHandle: true },
  { from: 'TRANSFERRING', op: 'CANCEL', to: 'CANCELLED', reduce: cancel, shouldFinalizeHandle: true },
  { from: 'PAUSED', op: 'CANCEL', to: 'CANCELLED', reduce: cancel, shouldFinalizeHandle: true },
  { from: 'ERROR', op: 'CANCEL', to: 'CANCELLED', reduce: cancel, shouldFinalizeHandle: true },
  { from: 'TRANSFERRING', op: 'FAIL', to: 'ERROR', reduce: fail, shouldFinalizeHandle: true },
  { from: 'SAVING', op: 'FAIL', to: 'ERROR', reduce: fail, shouldFinalizeHandle: true },
];

export const FILE_TRANSFER_TRANSITION_TABLE: readonly TransferRow[] = transferRows.map(
  ({ op, shouldFinalizeHandle, ...row }) => ({
    ...row, on: op, actions: next => [{ reason: next.lastTransitionReason!, shouldFinalizeHandle }],
  }),
);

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
