// @policy-table
/**
 * Pure zero-IO declarative lifecycle FSM for resumable file upload/download transfers.
 * Strictly separates active resume (PAUSED -> TRANSFERRING) from error retry
 * (ERROR -> TRANSFERRING) and enforces terminal immutability on DONE / CANCELLED.
 *
 * Runtime truth is owned by the pure Rust circuit module
 * `zterm_network::file_transfer` through zero-import `network_wasm`; the
 * exported tables below are compatibility/audit manifests only.
 */

import type { FsmEnabledOp } from './index';
import type { FsmEnabledOpRow } from './table-engine';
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
  { from: 'IDLE', op: 'START', to: 'TRANSFERRING' },
  { from: 'TRANSFERRING', op: 'CHUNK_PROGRESS', to: 'TRANSFERRING' },
  { from: 'TRANSFERRING', op: 'PAUSE', to: 'PAUSED' },
  { from: 'PAUSED', op: 'RESUME', to: 'TRANSFERRING' },
  { from: 'ERROR', op: 'RETRY', to: 'TRANSFERRING' },
  { from: 'TRANSFERRING', op: 'BEGIN_SAVE', to: 'SAVING' },
  { from: 'TRANSFERRING', op: 'COMPLETE', to: 'DONE' },
  { from: 'SAVING', op: 'COMPLETE', to: 'DONE' },
  { from: 'TRANSFERRING', op: 'CANCEL', to: 'CANCELLED' },
  { from: 'PAUSED', op: 'CANCEL', to: 'CANCELLED' },
  { from: 'ERROR', op: 'CANCEL', to: 'CANCELLED' },
  { from: 'TRANSFERRING', op: 'FAIL', to: 'ERROR' },
  { from: 'SAVING', op: 'FAIL', to: 'ERROR' },
] as const;

/**
 * Compatibility view of the executable transition manifest. Runtime evaluation
 * is owned by the pure Rust circuit module `zterm_network::file_transfer`
 * through `network_wasm`.
 */
export const FILE_TRANSFER_TRANSITION_TABLE = FILE_TRANSFER_TRANSITION_SPEC.map(({ op, ...row }) => ({
  ...row,
  on: op,
}));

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
          shouldFinalizeHandle: outcome.shouldFinalizeHandle,
          reason: outcome.reason,
          nextMemory: outcome.nextMemory,
        },
      };
}

export function applyFileTransferEvent(
  memory: FileTransferMemory,
  event: FileTransferEvent,
  ctx: FileTransferEvalContext,
): { memory: FileTransferMemory; plan?: FileTransferTransitionPlan; refusedReason?: string } {
  const result = evaluateFileTransferTransition(memory, event, ctx);
  return result.ok
    ? { memory: result.plan.nextMemory, plan: result.plan }
    : { memory, refusedReason: result.reason };
}
