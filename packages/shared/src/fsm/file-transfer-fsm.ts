/**
 * Pure zero-IO FSM operator for resumable file upload/download transfers.
 * Strictly separates active resume (PAUSED -> TRANSFERRING) from error retry
 * (ERROR -> TRANSFERRING) and enforces terminal immutability on DONE / CANCELLED.
 */

import type { FsmEnabledOp } from './index';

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
  const s = memory.state;
  const start = s === 'IDLE';
  const pause = s === 'TRANSFERRING';
  const resume = s === 'PAUSED';
  const retry = s === 'ERROR';
  const cancel = s === 'TRANSFERRING' || s === 'PAUSED' || s === 'ERROR';

  return [
    { op: 'start', enabled: start, ...(start ? {} : { reason: `cannot start in ${s}` }) },
    { op: 'pause', enabled: pause, ...(pause ? {} : { reason: `pause only allowed while TRANSFERRING (${s})` }) },
    { op: 'resume', enabled: resume, ...(resume ? {} : { reason: `resume only allowed while PAUSED (${s})` }) },
    { op: 'retry', enabled: retry, ...(retry ? {} : { reason: `retry only allowed while ERROR (${s})` }) },
    { op: 'cancel', enabled: cancel, ...(cancel ? {} : { reason: `cannot cancel in ${s}` }) },
  ];
}

function gateOp(ops: readonly EnabledFileTransferOp[], op: FileTransferOp): EnabledFileTransferOp {
  return ops.find((e) => e.op === op) ?? { op, enabled: false, reason: `unknown op ${op}` };
}

function makePlan(
  memory: FileTransferMemory,
  nextMemory: FileTransferMemory,
  eventType: FileTransferEvent['type'],
  reason: string,
  shouldFinalizeHandle = false,
): FileTransferTransitionResult {
  return {
    ok: true,
    plan: {
      fromState: memory.state,
      nextState: nextMemory.state,
      eventType,
      shouldFinalizeHandle,
      reason,
      nextMemory: {
        ...nextMemory,
        lastTransitionReason: reason,
      },
    },
  };
}

export function evaluateFileTransferTransition(
  memory: FileTransferMemory,
  event: FileTransferEvent,
  ctx: FileTransferEvalContext,
): FileTransferTransitionResult {
  const ops = enabledFileTransferOperations(memory);
  const nowMs = ctx.nowMs;

  switch (event.type) {
    case 'START': {
      const gate = gateOp(ops, 'start');
      if (!gate.enabled) return { ok: false, reason: gate.reason || 'start disabled' };
      return makePlan(
        memory,
        {
          ...memory,
          state: 'TRANSFERRING',
          totalBytes: Math.max(0, Math.round(event.totalBytes)),
          bytesTransferred: 0,
          enteredStateAtMs: nowMs,
          errorMessage: null,
        },
        'START',
        '开始文件传输',
      );
    }

    case 'CHUNK_PROGRESS': {
      if (memory.state !== 'TRANSFERRING') {
        return { ok: false, reason: `CHUNK_PROGRESS invalid in ${memory.state}` };
      }
      const nextBytes = Math.max(memory.bytesTransferred, Math.round(event.bytesTransferred));
      return makePlan(
        memory,
        { ...memory, bytesTransferred: nextBytes },
        'CHUNK_PROGRESS',
        '传输进度推进',
      );
    }

    case 'PAUSE': {
      const gate = gateOp(ops, 'pause');
      if (!gate.enabled) return { ok: false, reason: gate.reason || 'pause disabled' };
      return makePlan(
        memory,
        { ...memory, state: 'PAUSED', enteredStateAtMs: nowMs },
        'PAUSE',
        '已暂停传输',
      );
    }

    case 'RESUME': {
      const gate = gateOp(ops, 'resume');
      if (!gate.enabled) return { ok: false, reason: gate.reason || 'resume disabled' };
      return makePlan(
        memory,
        { ...memory, state: 'TRANSFERRING', enteredStateAtMs: nowMs, errorMessage: null },
        'RESUME',
        '从暂停位置续传',
      );
    }

    case 'RETRY': {
      const gate = gateOp(ops, 'retry');
      if (!gate.enabled) return { ok: false, reason: gate.reason || 'retry disabled' };
      return makePlan(
        memory,
        { ...memory, state: 'TRANSFERRING', enteredStateAtMs: nowMs, errorMessage: null },
        'RETRY',
        '从错误态断点重试',
      );
    }

    case 'BEGIN_SAVE': {
      if (memory.state !== 'TRANSFERRING') {
        return { ok: false, reason: `BEGIN_SAVE invalid in ${memory.state}` };
      }
      return makePlan(
        memory,
        { ...memory, state: 'SAVING', enteredStateAtMs: nowMs },
        'BEGIN_SAVE',
        '传输完成，落盘校验中',
      );
    }

    case 'COMPLETE': {
      if (memory.state !== 'TRANSFERRING' && memory.state !== 'SAVING') {
        return { ok: false, reason: `COMPLETE invalid in ${memory.state}` };
      }
      return makePlan(
        memory,
        {
          ...memory,
          state: 'DONE',
          bytesTransferred: Math.max(memory.bytesTransferred, memory.totalBytes),
          enteredStateAtMs: nowMs,
          errorMessage: null,
        },
        'COMPLETE',
        '文件传输完成',
        true,
      );
    }

    case 'CANCEL': {
      const gate = gateOp(ops, 'cancel');
      if (!gate.enabled) return { ok: false, reason: gate.reason || 'cancel disabled' };
      return makePlan(
        memory,
        { ...memory, state: 'CANCELLED', enteredStateAtMs: nowMs },
        'CANCEL',
        '用户取消传输',
        true,
      );
    }

    case 'FAIL': {
      if (memory.state !== 'TRANSFERRING' && memory.state !== 'SAVING') {
        return { ok: false, reason: `FAIL invalid in ${memory.state}` };
      }
      return makePlan(
        memory,
        { ...memory, state: 'ERROR', enteredStateAtMs: nowMs, errorMessage: event.message },
        'FAIL',
        event.message,
        true,
      );
    }
  }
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
