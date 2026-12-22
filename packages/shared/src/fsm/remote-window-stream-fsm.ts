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
// entry or incoming transition. Keep that reachability gap visible to the audit.
// @table:transitions object=RemoteWindowStream module=remote-window-stream-fsm initial=IDLE,STOPPING
export const REMOTE_WINDOW_STREAM_TRANSITION_SPEC = [
  { from: 'IDLE', op: 'LOAD_TARGETS', guard: '-', to: 'LOADING_TARGETS', emit: 'catalog_loading' },
  { from: 'LOADING_TARGETS', op: 'LOAD_TARGETS', guard: '-', to: 'LOADING_TARGETS', emit: 'catalog_loading' },
  { from: 'CONNECTING', op: 'LOAD_TARGETS', guard: '-', to: 'LOADING_TARGETS', emit: 'catalog_loading' },
  { from: 'AWAITING_FIRST_FRAME', op: 'LOAD_TARGETS', guard: '-', to: 'LOADING_TARGETS', emit: 'catalog_loading' },
  { from: 'STREAMING', op: 'LOAD_TARGETS', guard: '-', to: 'LOADING_TARGETS', emit: 'catalog_loading' },
  { from: 'SWITCHING_TARGET', op: 'LOAD_TARGETS', guard: '-', to: 'LOADING_TARGETS', emit: 'catalog_loading' },
  { from: 'OCCUPIED', op: 'LOAD_TARGETS', guard: '-', to: 'LOADING_TARGETS', emit: 'catalog_loading' },
  { from: 'ERROR', op: 'LOAD_TARGETS', guard: '-', to: 'LOADING_TARGETS', emit: 'catalog_loading' },
  { from: 'LOADING_TARGETS', op: 'TARGETS_LOADED', guard: '-', to: 'IDLE', emit: 'catalog_ready' },
  { from: 'OCCUPIED', op: 'START_STREAM', guard: 'takeover_and_hasTarget', to: 'CONNECTING', emit: 'takeover_requested' },
  { from: 'IDLE', op: 'START_STREAM', guard: 'ordinary_and_hasTarget', to: 'CONNECTING', emit: 'offer_sent' },
  { from: 'LOADING_TARGETS', op: 'START_STREAM', guard: 'ordinary_and_hasTarget', to: 'CONNECTING', emit: 'offer_sent' },
  { from: 'ERROR', op: 'START_STREAM', guard: 'ordinary_and_hasTarget', to: 'CONNECTING', emit: 'offer_sent' },
  { from: 'STREAMING', op: 'SWITCH_TARGET', guard: 'hasTarget', to: 'SWITCHING_TARGET', emit: 'target_switching' },
  { from: 'AWAITING_FIRST_FRAME', op: 'SWITCH_TARGET', guard: 'hasTarget', to: 'SWITCHING_TARGET', emit: 'target_switching' },
  { from: 'CONNECTING', op: 'SWITCH_TARGET', guard: 'hasTarget', to: 'SWITCHING_TARGET', emit: 'target_switching' },
  { from: 'OCCUPIED', op: 'SWITCH_TARGET', guard: 'hasTarget', to: 'SWITCHING_TARGET', emit: 'target_switching' },
  { from: 'CONNECTING', op: 'OFFER_ACCEPTED', guard: '-', to: 'AWAITING_FIRST_FRAME', emit: 'rtc_negotiated' },
  { from: 'SWITCHING_TARGET', op: 'OFFER_ACCEPTED', guard: '-', to: 'AWAITING_FIRST_FRAME', emit: 'rtc_negotiated' },
  { from: 'CONNECTING', op: 'FIRST_FRAME_RENDERED', guard: '-', to: 'STREAMING', emit: 'video_live' },
  { from: 'AWAITING_FIRST_FRAME', op: 'FIRST_FRAME_RENDERED', guard: '-', to: 'STREAMING', emit: 'video_live' },
  { from: 'SWITCHING_TARGET', op: 'FIRST_FRAME_RENDERED', guard: '-', to: 'STREAMING', emit: 'video_live' },
  { from: 'LOADING_TARGETS', op: 'STREAM_OCCUPIED', guard: '-', to: 'OCCUPIED', emit: 'occupied_notice' },
  { from: 'CONNECTING', op: 'STREAM_OCCUPIED', guard: '-', to: 'OCCUPIED', emit: 'occupied_notice' },
  { from: 'AWAITING_FIRST_FRAME', op: 'STREAM_OCCUPIED', guard: '-', to: 'OCCUPIED', emit: 'occupied_notice' },
  { from: 'STREAMING', op: 'STREAM_OCCUPIED', guard: '-', to: 'OCCUPIED', emit: 'occupied_notice' },
  { from: 'SWITCHING_TARGET', op: 'STREAM_OCCUPIED', guard: '-', to: 'OCCUPIED', emit: 'occupied_notice' },
  { from: 'OCCUPIED', op: 'STREAM_OCCUPIED', guard: '-', to: 'OCCUPIED', emit: 'occupied_notice' },
  { from: 'ERROR', op: 'STREAM_OCCUPIED', guard: '-', to: 'OCCUPIED', emit: 'occupied_notice' },
  { from: 'LOADING_TARGETS', op: 'STREAM_ERROR', guard: '-', to: 'ERROR', emit: 'stream_failed' },
  { from: 'CONNECTING', op: 'STREAM_ERROR', guard: '-', to: 'ERROR', emit: 'stream_failed' },
  { from: 'AWAITING_FIRST_FRAME', op: 'STREAM_ERROR', guard: '-', to: 'ERROR', emit: 'stream_failed' },
  { from: 'STREAMING', op: 'STREAM_ERROR', guard: '-', to: 'ERROR', emit: 'stream_failed' },
  { from: 'SWITCHING_TARGET', op: 'STREAM_ERROR', guard: '-', to: 'ERROR', emit: 'stream_failed' },
  { from: 'OCCUPIED', op: 'STREAM_ERROR', guard: '-', to: 'ERROR', emit: 'stream_failed' },
  { from: 'ERROR', op: 'STREAM_ERROR', guard: '-', to: 'ERROR', emit: 'stream_failed' },
  { from: 'LOADING_TARGETS', op: 'STOP_REQUESTED', guard: 'awaitCleanup', to: 'CLEANUP_PENDING', emit: 'stop_resources' },
  { from: 'CONNECTING', op: 'STOP_REQUESTED', guard: 'awaitCleanup', to: 'CLEANUP_PENDING', emit: 'stop_resources' },
  { from: 'AWAITING_FIRST_FRAME', op: 'STOP_REQUESTED', guard: 'awaitCleanup', to: 'CLEANUP_PENDING', emit: 'stop_resources' },
  { from: 'STREAMING', op: 'STOP_REQUESTED', guard: 'awaitCleanup', to: 'CLEANUP_PENDING', emit: 'stop_resources' },
  { from: 'SWITCHING_TARGET', op: 'STOP_REQUESTED', guard: 'awaitCleanup', to: 'CLEANUP_PENDING', emit: 'stop_resources' },
  { from: 'OCCUPIED', op: 'STOP_REQUESTED', guard: 'awaitCleanup', to: 'CLEANUP_PENDING', emit: 'stop_resources' },
  { from: 'ERROR', op: 'STOP_REQUESTED', guard: 'awaitCleanup', to: 'CLEANUP_PENDING', emit: 'stop_resources' },
  { from: 'LOADING_TARGETS', op: 'STOP_REQUESTED', guard: 'immediate', to: 'IDLE', emit: 'stop_resources' },
  { from: 'CONNECTING', op: 'STOP_REQUESTED', guard: 'immediate', to: 'IDLE', emit: 'stop_resources' },
  { from: 'AWAITING_FIRST_FRAME', op: 'STOP_REQUESTED', guard: 'immediate', to: 'IDLE', emit: 'stop_resources' },
  { from: 'STREAMING', op: 'STOP_REQUESTED', guard: 'immediate', to: 'IDLE', emit: 'stop_resources' },
  { from: 'SWITCHING_TARGET', op: 'STOP_REQUESTED', guard: 'immediate', to: 'IDLE', emit: 'stop_resources' },
  { from: 'OCCUPIED', op: 'STOP_REQUESTED', guard: 'immediate', to: 'IDLE', emit: 'stop_resources' },
  { from: 'ERROR', op: 'STOP_REQUESTED', guard: 'immediate', to: 'IDLE', emit: 'stop_resources' },
  { from: 'STOPPING', op: 'CLEANUP_CONFIRMED', guard: '-', to: 'IDLE', emit: 'cleanup_resources' },
  { from: 'CLEANUP_PENDING', op: 'CLEANUP_CONFIRMED', guard: '-', to: 'IDLE', emit: 'cleanup_resources' },
  { from: 'STOPPING', op: 'CLEANUP_TIMEOUT', guard: '-', to: 'IDLE', emit: 'cleanup_resources' },
  { from: 'CLEANUP_PENDING', op: 'CLEANUP_TIMEOUT', guard: '-', to: 'IDLE', emit: 'cleanup_resources' },
  { from: 'CONNECTING', op: 'RETRY', guard: 'hasTarget_and_unoccupied', to: 'CONNECTING', emit: 'retry_offer' },
  { from: 'AWAITING_FIRST_FRAME', op: 'RETRY', guard: 'hasTarget_and_unoccupied', to: 'CONNECTING', emit: 'retry_offer' },
  { from: 'SWITCHING_TARGET', op: 'RETRY', guard: 'hasTarget_and_unoccupied', to: 'CONNECTING', emit: 'retry_offer' },
  { from: 'STOPPING', op: 'RETRY', guard: 'hasTarget_and_unoccupied', to: 'CONNECTING', emit: 'retry_offer' },
  { from: 'CLEANUP_PENDING', op: 'RETRY', guard: 'hasTarget_and_unoccupied', to: 'CONNECTING', emit: 'retry_offer' },
  { from: 'ERROR', op: 'RETRY', guard: 'hasTarget_and_unoccupied', to: 'CONNECTING', emit: 'retry_offer' },
] as const;

/**
 * Compatibility view of the executable transition spec. Runtime evaluation is
 * owned by the pure Rust circuit module `zterm_network::remote_window_stream`
 * through `network_wasm`; this export only preserves the edge manifest shape.
 */
export const REMOTE_WINDOW_STREAM_TRANSITION_TABLE = REMOTE_WINDOW_STREAM_TRANSITION_SPEC.map((row) => ({
  from: row.from,
  on: row.op,
  to: row.to,
}));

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
