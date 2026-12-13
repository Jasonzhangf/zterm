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

// @table:transitions object=FileTransferSession module=file-transfer-fsm initial=IDLE terminal=DONE,CANCELLED
export const FILE_TRANSFER_TRANSITION_SPEC = [
  { from: 'IDLE', op: 'START', guard: 'validSize', to: 'TRANSFERRING', emit: 'pump_chunks' },
  { from: 'TRANSFERRING', op: 'CHUNK_PROGRESS', guard: 'validProgress', to: 'TRANSFERRING', emit: 'record_progress' },
  { from: 'TRANSFERRING', op: 'PAUSE', guard: '-', to: 'PAUSED', emit: 'halt_chunks' },
  { from: 'PAUSED', op: 'RESUME', guard: '-', to: 'TRANSFERRING', emit: 'resume_chunks' },
  { from: 'TRANSFERRING', op: 'BEGIN_SAVE', guard: 'downloadReady', to: 'SAVING', emit: 'commit_file' },
  { from: 'SAVING', op: 'COMPLETE', guard: 'downloadReady', to: 'DONE', emit: 'finalize_success' },
  { from: 'TRANSFERRING', op: 'COMPLETE', guard: 'uploadReady', to: 'DONE', emit: 'finalize_success' },
  { from: 'TRANSFERRING', op: 'FAIL', guard: '-', to: 'ERROR', emit: 'record_fault' },
  { from: 'PAUSED', op: 'FAIL', guard: '-', to: 'ERROR', emit: 'record_fault' },
  { from: 'SAVING', op: 'FAIL', guard: '-', to: 'ERROR', emit: 'record_fault' },
  { from: 'ERROR', op: 'RETRY', guard: '-', to: 'TRANSFERRING', emit: 'retry_from_offset' },
  { from: 'TRANSFERRING', op: 'CANCEL', guard: '-', to: 'CANCELLED', emit: 'abort_cleanup' },
  { from: 'PAUSED', op: 'CANCEL', guard: '-', to: 'CANCELLED', emit: 'abort_cleanup' },
  { from: 'ERROR', op: 'CANCEL', guard: '-', to: 'CANCELLED', emit: 'abort_cleanup' },
] as const;

type TransferEdge = typeof FILE_TRANSFER_TRANSITION_SPEC[number];
type TransferRow = FsmTransitionRow<
  FileTransferState, FileTransferMemory, FileTransferEvent, FileTransferEvalContext, FileTransferTableAction
>;

const guards: Record<TransferEdge['guard'], TransferRow['guard']> = {
  '-': undefined,
  validSize: (_, e) => e.type === 'START' && Number.isSafeInteger(e.totalBytes) && e.totalBytes >= 0,
  validProgress: (m, e) => e.type === 'CHUNK_PROGRESS' && Number.isSafeInteger(e.bytesTransferred)
    && e.bytesTransferred >= 0 && e.bytesTransferred <= m.totalBytes,
  downloadReady: m => m.direction === 'download' && m.bytesTransferred === m.totalBytes,
  uploadReady: m => m.direction === 'upload' && m.bytesTransferred === m.totalBytes,
};

const effects: Record<TransferEdge['emit'], FileTransferTableAction> = {
  pump_chunks: { reason: '开始文件传输', shouldFinalizeHandle: false },
  record_progress: { reason: '传输进度推进', shouldFinalizeHandle: false },
  halt_chunks: { reason: '已暂停传输', shouldFinalizeHandle: false },
  resume_chunks: { reason: '从暂停位置续传', shouldFinalizeHandle: false },
  retry_from_offset: { reason: '从错误态断点重试', shouldFinalizeHandle: false },
  commit_file: { reason: '传输完成，落盘校验中', shouldFinalizeHandle: false },
  finalize_success: { reason: '文件传输完成', shouldFinalizeHandle: true },
  abort_cleanup: { reason: '用户取消传输', shouldFinalizeHandle: true },
  record_fault: { reason: '文件传输失败', shouldFinalizeHandle: true },
};

export const FILE_TRANSFER_TRANSITION_TABLE: readonly TransferRow[] =
  FILE_TRANSFER_TRANSITION_SPEC.map<TransferRow>(({ from, op, guard, to, emit }) => {
    const action = effects[emit];
    const reason = (event: FileTransferEvent) => event.type === 'FAIL' ? event.message : action.reason;
    return {
      from, on: op, guard: guards[guard], to,
      reduce: (m, e, ctx) => ({
        ...m,
        state: to,
        totalBytes: e.type === 'START' ? e.totalBytes : m.totalBytes,
        bytesTransferred: e.type === 'CHUNK_PROGRESS' ? Math.max(m.bytesTransferred, e.bytesTransferred) : m.bytesTransferred,
        enteredStateAtMs: from === to ? m.enteredStateAtMs : ctx.nowMs,
        errorMessage: e.type === 'FAIL' ? e.message : null,
        lastTransitionReason: reason(e),
      }),
      actions: (_, e) => [{ ...action, reason: reason(e) }],
    };
  });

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
