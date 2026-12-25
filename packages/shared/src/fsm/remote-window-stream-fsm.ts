// @policy-table
/**
 * Pure zero-IO declarative table-driven FSM operator for zterm remote-window streaming session lifecycle.
 * Unifies MacRemoteWindowSessionSnapshot.phase and Android RemoteWindowOverlayState/StageStatus.
 */

import type { FsmEnabledOp } from './index';
import { evalNetworkWasm } from '../remote-window/zterm-network-wasm';

export type RemoteWindowStreamState =
  | 'IDLE'
  | 'LOADING_TARGETS'
  | 'CONNECTING'
  | 'AWAITING_FIRST_FRAME'
  | 'STREAMING'
  | 'SWITCHING_TARGET'
  | 'STOPPING'
  | 'CLEANUP_PENDING'
  | 'OCCUPIED'
  | 'ERROR';

export type RemoteWindowStreamOp =
  | 'loadTargets'
  | 'startStream'
  | 'switchTarget'
  | 'takeover'
  | 'stopStream'
  | 'confirmCleanup'
  | 'retry';

export type EnabledRemoteWindowStreamOp = FsmEnabledOp<RemoteWindowStreamOp>;

export interface RemoteWindowStreamMemory {
  state: RemoteWindowStreamState;
  activeTargetId: string | null;
  streamId: string | null;
  enteredStateAtMs: number;
  occupiedByOther: boolean;
  errorMessage: string | null;
  lastTransitionReason: string | null;
}

export interface RemoteWindowStreamEvalContext {
  nowMs: number;
  hasTarget: boolean;
}

export type RemoteWindowStreamEvent =
  | { type: 'LOAD_TARGETS' }
  | { type: 'TARGETS_LOADED' }
  | { type: 'START_STREAM'; targetId: string; streamId: string; takeover?: boolean }
  | { type: 'OFFER_ACCEPTED' }
  | { type: 'FIRST_FRAME_RENDERED' }
  | { type: 'SWITCH_TARGET'; targetId: string; streamId: string }
  | { type: 'STREAM_OCCUPIED'; message?: string }
  | { type: 'STREAM_ERROR'; message: string }
  | { type: 'STOP_REQUESTED'; awaitCleanup?: boolean }
  | { type: 'CLEANUP_CONFIRMED' }
  | { type: 'CLEANUP_TIMEOUT' }
  | { type: 'RETRY'; targetId: string; streamId: string };

export interface RemoteWindowStreamTransitionPlan {
  fromState: RemoteWindowStreamState;
  nextState: RemoteWindowStreamState;
  eventType: RemoteWindowStreamEvent['type'];
  shouldFinalizeResources: boolean;
  reason: string;
  nextMemory: RemoteWindowStreamMemory;
}

export type RemoteWindowStreamTransitionResult =
  | { ok: true; plan: RemoteWindowStreamTransitionPlan }
  | { ok: false; reason: string };

// Canonical state names are shared by extraction and execution; no audit-only aliases.
// One row is one executable edge; guard and emit keys bind pure operators below.
// STOPPING remains a supported input for API compatibility, but has no known production
// entry or incoming transition.

export function createInitialRemoteWindowStreamMemory(nowMs = Date.now()): RemoteWindowStreamMemory {
  return {
    state: 'IDLE',
    activeTargetId: null,
    streamId: null,
    enteredStateAtMs: nowMs,
    occupiedByOther: false,
    errorMessage: null,
    lastTransitionReason: null,
  };
}

export function enabledRemoteWindowStreamOperations(
  memory: RemoteWindowStreamMemory,
  ctx: RemoteWindowStreamEvalContext,
): EnabledRemoteWindowStreamOp[] {
  const outcome = evalNetworkWasm<
    { memory: RemoteWindowStreamMemory; hasTarget: boolean },
    { operations: EnabledRemoteWindowStreamOp[] }
  >('window_stream_enabled_ops', { memory, hasTarget: ctx.hasTarget });
  return outcome.operations;
}

export function evaluateRemoteWindowStreamTransition(
  memory: RemoteWindowStreamMemory,
  event: RemoteWindowStreamEvent,
  ctx: RemoteWindowStreamEvalContext,
): RemoteWindowStreamTransitionResult {
  const outcome = evalNetworkWasm<
    {
      memory: RemoteWindowStreamMemory;
      event: RemoteWindowStreamEvent;
      ctx: RemoteWindowStreamEvalContext;
    },
    {
      ok: boolean;
      refusalReason: string | null;
      nextMemory: RemoteWindowStreamMemory | null;
      reason: string;
      shouldFinalizeResources: boolean;
    }
  >('window_stream_transition', { memory, event, ctx });
  return (!outcome.ok || !outcome.nextMemory)
    ? {
        ok: false,
        reason: outcome.refusalReason || `${event.type} invalid in ${memory.state}`,
      }
    : (() => {
        const nextMemory = outcome.nextMemory;
        return {
          ok: true,
          plan: {
            fromState: memory.state,
            nextState: nextMemory.state,
            eventType: event.type,
            shouldFinalizeResources: outcome.shouldFinalizeResources,
            reason: outcome.reason,
            nextMemory,
          },
        };
      })();
}

export function applyRemoteWindowStreamEvent(
  memory: RemoteWindowStreamMemory,
  event: RemoteWindowStreamEvent,
  ctx: RemoteWindowStreamEvalContext,
): { memory: RemoteWindowStreamMemory; plan?: RemoteWindowStreamTransitionPlan; refusedReason?: string } {
  const result = evaluateRemoteWindowStreamTransition(memory, event, ctx);
  return result.ok
    ? { memory: result.plan.nextMemory, plan: result.plan }
    : { memory, refusedReason: result.reason };
}

export function mapRemoteWindowStreamStateToLegacyPhase(
  state: RemoteWindowStreamState,
): 'idle' | 'loading-targets' | 'connecting' | 'streaming' | 'stopping' | 'cleanup-pending' | 'stopped' | 'error' {
  const outcome = evalNetworkWasm<{ state: RemoteWindowStreamState }, { phase: string }>(
    'window_stream_legacy_phase',
    { state },
  );
  return outcome.phase as ReturnType<typeof mapRemoteWindowStreamStateToLegacyPhase>;
}
