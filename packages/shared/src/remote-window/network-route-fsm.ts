// @policy-table
/**
 * Thin synchronous WASM delegator for zterm remote-window network connection &
 * route selection. All decision tables, FSM transitions, candidate scoring, and
 * media stall recovery execute exclusively inside Rust `zterm-network`
 * (pure zero-branch chip circuit) via zero-import synchronous `wasm32-unknown-unknown`.
 */

import type { PostSwitchGuardState } from '../connection/traversal/multi-path-prober';
import { evalNetworkWasm } from './zterm-network-wasm';

export type NetworkRouteState =
  | 'IDLE'
  | 'PROBING_DIRECT_FIRST'
  | 'CONNECTED_DIRECT'
  | 'DEGRADED_OBSERVING'
  | 'FALLBACK_RELAY'
  | 'RECOVERY_PROBING'
  | 'POST_SWITCH_VERIFY'
  | 'MANUAL_LOCKED'
  | 'FAILED_EXHAUSTED';

export type NetworkRouteUserPolicy =
  | 'auto'
  | 'direct-only'
  | 'lan-direct'
  | 'tailscale'
  | 'relay-only';

export type NetworkRoutePathKind = 'lan' | 'p2p' | 'tailscale' | 'relay';

export type NetworkRouteFailureCause =
  | 'control-drop'
  | 'offer-timeout'
  | 'ice-direct-failed'
  | 'relay-failed'
  | 'link-degraded';

export interface NetworkRouteActivePath {
  kind: NetworkRoutePathKind;
  label: string;
  localIp?: string;
  remoteIp?: string;
  rttMs?: number;
}

export interface NetworkRoutePathScore {
  ewmaRttMs: number;
  ewmaLossPct: number;
  bandwidthBps: number;
  lastOkAtMs: number;
  lastFailAtMs: number;
}

export interface NetworkRouteMemory {
  state: NetworkRouteState;
  userPolicy: NetworkRouteUserPolicy;
  activePath: NetworkRouteActivePath | null;
  enteredStateAtMs: number;
  attemptInPhase: number;
  degradedStreak: number;
  lastFailureCause: NetworkRouteFailureCause | null;
  pathScores: Partial<Record<NetworkRoutePathKind, NetworkRoutePathScore>>;
  postSwitchGuard: PostSwitchGuardState | null;
  relayRecoveryCooldownUntilMs: number;
  lastTransitionReason: string | null;
}

export type NetworkRouteOp =
  | 'start'
  | 'manualSwitchPolicy'
  | 'autoFallbackToRelay'
  | 'autoRecoverToDirect'
  | 'rollbackSwitch'
  | 'stop';

export interface EnabledNetworkRouteOp {
  op: NetworkRouteOp;
  enabled: boolean;
  reason?: string;
}

export interface NetworkRouteEvalContext {
  nowMs: number;
  /** True only when a recent diagnostics probe explicitly proved direct UDP is dead. */
  diagnosticsProvedDirectDead?: boolean;
  /** True when Relay TURN is available as a fallback. Defaults to true. */
  relayAvailable?: boolean;
  /** True when the remote host address is on a private RFC1918 LAN subnet. */
  hostIsLan?: boolean;
}

export type NetworkRouteEvent =
  | { type: 'USER_START'; policy?: NetworkRouteUserPolicy }
  | { type: 'USER_STOP' }
  | { type: 'USER_SET_POLICY'; policy: NetworkRouteUserPolicy }
  | { type: 'USER_RETRY' }
  | { type: 'ICE_CONNECTED'; path: NetworkRouteActivePath }
  | { type: 'CONTROL_DROP'; reason?: string }
  | { type: 'OFFER_TIMEOUT'; reason?: string }
  | { type: 'ICE_FAILED'; reason?: string }
  | { type: 'NETWORK_CHANGED'; reason?: string }
  | {
      type: 'TELEMETRY_SAMPLE';
      rttMs: number | null;
      lossPct: number;
      bandwidthBps: number;
      routeDegraded: boolean;
      mediaStalled?: boolean;
    };

export interface NetworkRouteTransitionPlan {
  fromState: NetworkRouteState;
  nextState: NetworkRouteState;
  eventType: NetworkRouteEvent['type'];
  iceTransportPolicy: 'all' | 'relay';
  reconnectControlTransport: boolean;
  restartStream: boolean;
  retryDelayMs: number;
  offerTimeoutMs: number;
  watchdogTimeoutMs: number;
  reason: string;
  nextMemory: NetworkRouteMemory;
}

export type NetworkRouteTransitionResult =
  | { ok: true; plan: NetworkRouteTransitionPlan }
  | { ok: false; reason: string };

export interface RouteCandidateInput {
  id: string;
  kind: NetworkRoutePathKind;
  rttMs?: number | null;
  lossPct?: number | null;
  available: boolean;
}

export const NETWORK_ROUTE_CONSTANTS = {
  DIRECT_MAX_ATTEMPTS_BEFORE_RELAY: 2,
  RELAY_MAX_ATTEMPTS_BEFORE_EXHAUSTED: 2,
  DEGRADED_STREAK_CONFIRM_THRESHOLD: 8,
  DEGRADED_RTT_FLOOR_MS: 350,
  RELAY_RECOVERY_INTERVAL_MS: 20_000,
  RELAY_RECOVERY_FAIL_COOLDOWN_MS: 60_000,
  POST_SWITCH_ROLLBACK_COOLDOWN_MS: 180_000,
  /** Continuous stall/disconnect duration before showing recovery popup UI (10s). */
  RECOVERY_OVERLAY_DELAY_MS: 10_000,
} as const;

export function createInitialNetworkRouteMemory(
  userPolicy: NetworkRouteUserPolicy = 'auto',
  nowMs = Date.now(),
): NetworkRouteMemory {
  return {
    state: 'IDLE',
    userPolicy,
    activePath: null,
    enteredStateAtMs: nowMs,
    attemptInPhase: 0,
    degradedStreak: 0,
    lastFailureCause: null,
    pathScores: {},
    postSwitchGuard: null,
    relayRecoveryCooldownUntilMs: 0,
    lastTransitionReason: null,
  };
}

export function deriveIceTransportPolicy(memory: NetworkRouteMemory): 'all' | 'relay' {
  return evalNetworkWasm<NetworkRouteMemory, 'all' | 'relay'>('route_derive_ice_transport', memory);
}

export function deriveEffectiveRoutePolicy(
  memory: NetworkRouteMemory,
): 'auto' | 'direct-only' | 'lan-direct' | 'tailscale' | 'relay-only' {
  return evalNetworkWasm<NetworkRouteMemory, NetworkRouteUserPolicy>(
    'route_derive_effective_policy',
    memory,
  );
}

export function classifyPathKindFromLabel(label: string | null | undefined): NetworkRoutePathKind {
  return evalNetworkWasm<{ label: string | null }, NetworkRoutePathKind>('route_path_classify', {
    label: label ?? null,
  });
}

/**
 * Single truth source for allowed operations in the current FSM state.
 * Executed exclusively by Rust `zterm-network::client_route`.
 */
export function enabledNetworkRouteOperations(
  memory: NetworkRouteMemory,
  ctx: NetworkRouteEvalContext,
): EnabledNetworkRouteOp[] {
  return evalNetworkWasm<
    { memory: NetworkRouteMemory; ctx: NetworkRouteEvalContext },
    EnabledNetworkRouteOp[]
  >('route_enabled_ops', { memory, ctx });
}

/**
 * Pure Rust `zterm-network` transition evaluator. Returns an explicit
 * fail-closed refusal on illegal transitions.
 */
export function evaluateNetworkRouteTransition(
  memory: NetworkRouteMemory,
  event: NetworkRouteEvent,
  ctx: NetworkRouteEvalContext,
): NetworkRouteTransitionResult {
  return evalNetworkWasm<
    { memory: NetworkRouteMemory; event: NetworkRouteEvent; ctx: NetworkRouteEvalContext },
    NetworkRouteTransitionResult
  >('route_evaluate_transition', { memory, event, ctx });
}

/**
 * Deterministic zero-IO event folder. On refusal, returns the exact original
 * `memory` reference unchanged.
 */
export function applyNetworkRouteEvent(
  memory: NetworkRouteMemory,
  event: NetworkRouteEvent,
  ctx: NetworkRouteEvalContext,
): { memory: NetworkRouteMemory; plan?: NetworkRouteTransitionPlan; refusedReason?: string } {
const result = evaluateNetworkRouteTransition(memory, event, ctx);
return (!result.ok) ? (() => {
    return { memory, refusedReason: result.reason };
  })() : (() => {
return { memory: result.plan.nextMemory, plan: result.plan };
})();
}

export type TraversalCandidatePathKey =
  | 'lan'
  | 'rtc-direct'
  | 'tailscale'
  | 'ipv6'
  | 'ipv4'
  | 'rtc-relay';

export type RouteProbeReachability = 'reachable' | 'unknown' | 'unreachable';

export const ROUTE_REACHABILITY_PRIORITY_TABLE: Readonly<Record<RouteProbeReachability, number>> = {
  reachable: 0,
  unknown: 1,
  unreachable: 2,
};

export const TRAVERSAL_ROUTE_PRIORITY_TABLE: Readonly<Record<TraversalCandidatePathKey, number>> = {
  lan: 1,
  'rtc-direct': 2,
  tailscale: 3,
  ipv6: 4,
  ipv4: 5,
  'rtc-relay': 6,
};

export interface RankableTraversalCandidate {
  id: string;
  path: TraversalCandidatePathKey;
  host?: string;
  reachability?: RouteProbeReachability;
  rttMs?: number | null;
}

/**
 * Single deterministic route selector delegated to Rust `zterm-network`.
 * Maps returned indices back onto the original generic candidate references.
 */
export function rankTraversalCandidates<T extends RankableTraversalCandidate>(
  candidates: readonly T[],
): T[] {
  const indices = evalNetworkWasm<
    {
      candidates: ReadonlyArray<{
        path: TraversalCandidatePathKey;
        reachability?: RouteProbeReachability;
        rttMs?: number | null;
      }>;
    },
    number[]
  >('route_rank_traversal_candidates', {
    candidates: candidates.map((c) => ({
      path: c.path,
      reachability: c.reachability,
      rttMs: typeof c.rttMs === 'number' && Number.isFinite(c.rttMs) ? c.rttMs : null,
    })),
  });
  return indices.map((idx) => candidates[idx]!);
}

export function selectBestRouteCandidate(
  memory: NetworkRouteMemory,
  candidates: readonly RouteCandidateInput[],
): RouteCandidateInput | null {
  return evalNetworkWasm<
    {
      pathScores: Partial<Record<NetworkRoutePathKind, NetworkRoutePathScore>>;
      candidates: readonly RouteCandidateInput[];
    },
    RouteCandidateInput | null
  >('route_select_best_candidate', {
    pathScores: memory.pathScores,
    candidates,
  });
}

export type MediaStallRecoveryAction =
  | 'ResetStall'
  | 'StaticVfrHealthy'
  | 'Observe'
  | 'RequestLowBitrateKeyframe'
  | 'ReconnectTakeover';

export interface MediaStallRecoveryInput {
  readonly framesDecodedDelta: number;
  readonly pliDelta: number;
  readonly freezeDelta: number;
  readonly stalledTicks: number;
}

export interface MediaStallRecoveryDecision {
  readonly action: MediaStallRecoveryAction;
  readonly nextStalledTicks: number;
  readonly mediaStalled: boolean;
}

export function evaluateMediaStallRecovery(input: MediaStallRecoveryInput): MediaStallRecoveryDecision {
  return evalNetworkWasm<MediaStallRecoveryInput, MediaStallRecoveryDecision>(
    'route_media_stall_recovery',
    input,
  );
}
