// @policy-table
/**
 * Pure zero-IO declarative lifecycle FSM for resumable file upload/download transfers.
 * Strictly separates active resume (PAUSED -> TRANSFERRING) from error retry
 * (ERROR -> TRANSFERRING) and enforces terminal immutability on DONE / CANCELLED.
 *
 * Runtime truth is owned by the pure Rust circuit module
 * `zterm_network::file_transfer` through zero-import `network_wasm`.
 */

import type { FsmEnabledOp } from './index';
import { evalNetworkWasm } from '../remote-window/zterm-network-wasm';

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
  const outcome = evalNetworkWasm<
    { memory: FileTransferMemory },
    { operations: EnabledFileTransferOp[] }
  >('file_transfer_enabled_ops', { memory });
  return outcome.operations;
}

export function evaluateFileTransferTransition(
  memory: FileTransferMemory,
  event: FileTransferEvent,
  ctx: FileTransferEvalContext,
): FileTransferTransitionResult {
  const outcome = evalNetworkWasm<
    {
      memory: FileTransferMemory;
      event: FileTransferEvent;
      ctx: FileTransferEvalContext;
    },
    {
      ok: boolean;
      refusalReason: string | null;
      nextMemory: FileTransferMemory | null;
      reason: string;
      shouldFinalizeHandle: boolean;
    }
  >('file_transfer_transition', { memory, event, ctx });
  const valid = Boolean(outcome.ok && outcome.nextMemory);
  const nextMem = outcome.nextMemory ?? memory;
  const resultByValid: Record<'true' | 'false', FileTransferTransitionResult> = {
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
        shouldFinalizeHandle: outcome.shouldFinalizeHandle,
        reason: outcome.reason,
        nextMemory: nextMem,
      },
    },
  };
  return resultByValid[String(valid) as 'true' | 'false'];
}

export function applyFileTransferEvent(
  memory: FileTransferMemory,
  event: FileTransferEvent,
  ctx: FileTransferEvalContext,
): { memory: FileTransferMemory; plan?: FileTransferTransitionPlan; refusedReason?: string } {
  const result = evaluateFileTransferTransition(memory, event, ctx);
  const okOut = result.ok && { memory: result.plan.nextMemory, plan: result.plan };
  const errOut = !result.ok && { memory, refusedReason: result.reason };
  return okOut || errOut || { memory };
}
