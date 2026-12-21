/**
 * Pure zero-IO FSM operator for zterm remote-window network connection & route selection.
 *
 * Single truth source shared by Mac and Android clients:
 * 1. enabledNetworkRouteOperations(memory, ctx) -> EnabledNetworkRouteOp[]
 * 2. evaluateNetworkRouteTransition(memory, event, ctx) -> TransitionPlan | Refusal
 * 3. applyNetworkRouteEvent(memory, event, ctx) -> deterministic immutable state fold
 * 4. selectBestRouteCandidate(memory, candidates) -> LAN > P2P > Tailscale > Relay
 */

import {
  computePathQualityScore,
  createInitialPathHealth,
  createPostSwitchGuard,
  evaluatePostSwitchHealth,
  recordActivePathTelemetry,
  type PostSwitchGuardState,
} from '../connection/traversal/multi-path-prober';
import {
  decideRow,
  evaluateEnabledOpsTable,
  evaluateFsmTable,
  type FsmEnabledOpRow,
  type FsmTransitionRow,
} from '../fsm/table-engine';
import {
  NETWORK_ROUTE_CANDIDATE_SELECTION_CHIPS,
  NETWORK_ROUTE_CANDIDATE_SELECTION_COLD_SLOT,
  NETWORK_ROUTE_ICE_POLICY_CHIPS,
  NETWORK_ROUTE_ICE_POLICY_TABLE,
  NETWORK_ROUTE_PATH_LABEL_CLASSIFY_CHIPS,
  NETWORK_ROUTE_PATH_CLASSIFY_TABLE,
  NETWORK_ROUTE_TRANSITION_PLAN_CHIPS,
  NETWORK_ROUTE_TRANSITION_PLAN_COLD_SLOT,
} from './network-route-fsm-chips';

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
  return NETWORK_ROUTE_ICE_POLICY_CHIPS.run(NETWORK_ROUTE_ICE_POLICY_TABLE, {
    state: memory.state,
    userPolicy: memory.userPolicy,
  }).iceTransportPolicy;
}

export function deriveEffectiveRoutePolicy(
  memory: NetworkRouteMemory,
): 'auto' | 'direct-only' | 'lan-direct' | 'tailscale' | 'relay-only' {
  return NETWORK_ROUTE_ICE_POLICY_CHIPS.run(NETWORK_ROUTE_ICE_POLICY_TABLE, {
    state: memory.state,
    userPolicy: memory.userPolicy,
  }).effectivePolicy;
}

export function classifyPathKindFromLabel(label: string | null | undefined): NetworkRoutePathKind {
  return NETWORK_ROUTE_PATH_LABEL_CLASSIFY_CHIPS.run(NETWORK_ROUTE_PATH_CLASSIFY_TABLE, label);
}

export const NETWORK_ROUTE_ENABLED_OPS_TABLE: readonly FsmEnabledOpRow<
  NetworkRouteState,
  NetworkRouteMemory,
  NetworkRouteOp,
  NetworkRouteEvalContext
>[] = [
  {
    op: 'start',
    allowedStates: ['IDLE', 'FAILED_EXHAUSTED', 'MANUAL_LOCKED'],
    guard: (m) => m.state !== 'MANUAL_LOCKED' || m.activePath === null,
    disabledReason: (m) => `cannot start in state ${m.state}`,
  },
  {
    op: 'manualSwitchPolicy',
    allowedStates: '*',
    disabledReason: 'manual policy switch disabled',
  },
  {
    op: 'autoFallbackToRelay',
    allowedStates: ['PROBING_DIRECT_FIRST', 'DEGRADED_OBSERVING'],
    guard: (m, ctx) =>
      m.userPolicy === 'auto'
      && ctx.relayAvailable !== false
      && (
        (m.state === 'PROBING_DIRECT_FIRST' && m.attemptInPhase >= NETWORK_ROUTE_CONSTANTS.DIRECT_MAX_ATTEMPTS_BEFORE_RELAY)
        || (m.state === 'DEGRADED_OBSERVING' && m.degradedStreak >= NETWORK_ROUTE_CONSTANTS.DEGRADED_STREAK_CONFIRM_THRESHOLD)
      ),
    disabledReason: (m, ctx) => (
      m.userPolicy !== 'auto'
        ? 'manual policy locked'
        : ctx.relayAvailable === false
          ? 'relay unavailable'
          : `fallback threshold not met in ${m.state}`
    ),
  },
  {
    op: 'autoRecoverToDirect',
    allowedStates: ['FALLBACK_RELAY'],
    guard: (m, ctx) =>
      m.userPolicy === 'auto'
      && ctx.nowMs - m.enteredStateAtMs >= NETWORK_ROUTE_CONSTANTS.RELAY_RECOVERY_INTERVAL_MS
      && ctx.nowMs >= m.relayRecoveryCooldownUntilMs
      && !ctx.diagnosticsProvedDirectDead,
    disabledReason: (m, ctx) => (
      m.userPolicy !== 'auto'
        ? 'manual policy locked'
        : m.state !== 'FALLBACK_RELAY'
          ? `not in FALLBACK_RELAY (${m.state})`
          : ctx.diagnosticsProvedDirectDead
            ? 'diagnostics proved direct path dead'
            : 'recovery interval or cooldown active'
    ),
  },
  {
    op: 'rollbackSwitch',
    allowedStates: ['POST_SWITCH_VERIFY'],
    guard: (m) => m.userPolicy === 'auto' && m.postSwitchGuard !== null,
    disabledReason: (m) => `rollback only allowed in POST_SWITCH_VERIFY (${m.state})`,
  },
  {
    op: 'stop',
    allowedStates: [
      'PROBING_DIRECT_FIRST',
      'CONNECTED_DIRECT',
      'DEGRADED_OBSERVING',
      'FALLBACK_RELAY',
      'RECOVERY_PROBING',
      'POST_SWITCH_VERIFY',
      'MANUAL_LOCKED',
      'FAILED_EXHAUSTED',
    ],
    disabledReason: 'already IDLE',
  },
];

/**
 * Single truth source for allowed operations in the current FSM state.
 * Consumed by both evaluateNetworkRouteTransition() and UI controls.
 */
export function enabledNetworkRouteOperations(
  memory: NetworkRouteMemory,
  ctx: NetworkRouteEvalContext,
): EnabledNetworkRouteOp[] {
  return evaluateEnabledOpsTable(NETWORK_ROUTE_ENABLED_OPS_TABLE, memory, ctx);
}

function isOpEnabled(ops: readonly EnabledNetworkRouteOp[], op: NetworkRouteOp): EnabledNetworkRouteOp {
  return ops.find((item) => item.op === op) ?? { op, enabled: false, reason: `unknown op ${op}` };
}

function updatePathScore(
  scores: Partial<Record<NetworkRoutePathKind, NetworkRoutePathScore>>,
  kind: NetworkRoutePathKind,
  sample: { rttMs?: number | null; lossPct?: number; bandwidthBps?: number; ok: boolean; nowMs: number },
): Partial<Record<NetworkRoutePathKind, NetworkRoutePathScore>> {
  const prev = scores[kind];
  const rtt = typeof sample.rttMs === 'number' && Number.isFinite(sample.rttMs)
    ? sample.rttMs
    : (prev?.ewmaRttMs ?? 30);
  const loss = typeof sample.lossPct === 'number' && Number.isFinite(sample.lossPct)
    ? sample.lossPct
    : (prev?.ewmaLossPct ?? 0);
  const bw = typeof sample.bandwidthBps === 'number' && Number.isFinite(sample.bandwidthBps)
    ? sample.bandwidthBps
    : (prev?.bandwidthBps ?? 0);
  const next: NetworkRoutePathScore = {
    ewmaRttMs: prev ? prev.ewmaRttMs * 0.7 + rtt * 0.3 : rtt,
    ewmaLossPct: prev ? prev.ewmaLossPct * 0.7 + loss * 0.3 : loss,
    bandwidthBps: prev ? prev.bandwidthBps * 0.7 + bw * 0.3 : bw,
    lastOkAtMs: sample.ok ? sample.nowMs : (prev?.lastOkAtMs ?? 0),
    lastFailAtMs: sample.ok ? (prev?.lastFailAtMs ?? 0) : sample.nowMs,
  };
  return { ...scores, [kind]: next };
}

interface NetworkRoutePlanAction {
  reconnectControlTransport?: boolean;
  restartStream?: boolean;
  retryDelayMs?: number;
  offerTimeoutMs?: number;
  watchdogTimeoutMs?: number;
  reason: string;
}

function buildTelemetryLiveHealth(
  memory: NetworkRouteMemory,
  event: Extract<NetworkRouteEvent, { type: 'TELEMETRY_SAMPLE' }>,
  nowMs: number,
) {
  const activeKind: NetworkRoutePathKind = memory.activePath?.kind
    ?? (memory.state === 'FALLBACK_RELAY' ? 'relay' : 'p2p');
  const nextScores = updatePathScore(memory.pathScores, activeKind, {
    rttMs: event.rttMs,
    lossPct: event.lossPct,
    bandwidthBps: event.bandwidthBps,
    ok: !event.routeDegraded,
    nowMs,
  });
  const liveHealth = recordActivePathTelemetry(
    createInitialPathHealth({
      id: activeKind === 'relay' ? 'relay-only' : 'direct',
      kind: activeKind === 'relay' ? 'relay' : 'webrtc-p2p',
      label: memory.activePath?.label || activeKind,
      url: activeKind,
    }),
    {
      rttMs: event.rttMs,
      bandwidthBps: event.bandwidthBps,
      lossPct: event.lossPct,
    },
    nowMs,
  );
  const liveScore = computePathQualityScore(liveHealth, 'direct-preferred');
  return { nextScores, liveHealth, liveScore };
}

export const NETWORK_ROUTE_TRANSITION_TABLE: readonly FsmTransitionRow<
  NetworkRouteState,
  NetworkRouteMemory,
  NetworkRouteEvent,
  NetworkRouteEvalContext,
  NetworkRoutePlanAction
>[] = [
  // USER_START / USER_RETRY: fail-closed when start op disabled
  {
    from: '*',
    on: ['USER_START', 'USER_RETRY'],
    guard: (m, _e, ctx) => !isOpEnabled(enabledNetworkRouteOperations(m, ctx), 'start').enabled,
    refuse: (m, _e, ctx) => isOpEnabled(enabledNetworkRouteOperations(m, ctx), 'start').reason || 'start disabled',
  },
  {
    from: '*',
    on: ['USER_START', 'USER_RETRY'],
    to: (m, e) => {
      const policy = e.type === 'USER_START' && e.policy ? e.policy : m.userPolicy;
      return policy === 'auto' ? 'PROBING_DIRECT_FIRST' : 'MANUAL_LOCKED';
    },
    reduce: (m, e, ctx, nextState) => {
      const policy = e.type === 'USER_START' && e.policy ? e.policy : m.userPolicy;
      return {
        ...m,
        state: nextState,
        userPolicy: policy,
        activePath: null,
        enteredStateAtMs: ctx.nowMs,
        attemptInPhase: 0,
        degradedStreak: 0,
        lastFailureCause: null,
        postSwitchGuard: null,
      };
    },
    actions: (next) => [{
      restartStream: true,
      reason: next.state === 'MANUAL_LOCKED'
        ? `手动锁定通道 ${next.userPolicy} 启动建链`
        : '自动模式优先局域网/直连建链（icePolicy=all）',
    }],
  },

  // USER_STOP: fail-closed in IDLE
  {
    from: 'IDLE',
    on: 'USER_STOP',
    refuse: 'already IDLE',
  },
  {
    from: '*',
    on: 'USER_STOP',
    to: 'IDLE',
    reduce: (m, _e, ctx) => ({
      ...m,
      state: 'IDLE',
      activePath: null,
      enteredStateAtMs: ctx.nowMs,
      attemptInPhase: 0,
      degradedStreak: 0,
      postSwitchGuard: null,
    }),
    actions: [{ reason: '用户主动停止串流' }],
  },

  // USER_SET_POLICY
  {
    from: '*',
    on: 'USER_SET_POLICY',
    to: (m, e) => {
      const nextPolicy = (e as Extract<NetworkRouteEvent, { type: 'USER_SET_POLICY' }>).policy;
      return m.state === 'IDLE'
        ? 'IDLE'
        : nextPolicy === 'auto'
          ? 'PROBING_DIRECT_FIRST'
          : 'MANUAL_LOCKED';
    },
    reduce: (m, e, ctx, nextState) => {
      const nextPolicy = (e as Extract<NetworkRouteEvent, { type: 'USER_SET_POLICY' }>).policy;
      return {
        ...m,
        state: nextState,
        userPolicy: nextPolicy,
        activePath: nextState === 'IDLE' ? null : m.activePath,
        enteredStateAtMs: ctx.nowMs,
        attemptInPhase: 0,
        degradedStreak: 0,
        postSwitchGuard: null,
        relayRecoveryCooldownUntilMs: 0,
      };
    },
    actions: (next) => [{
      restartStream: next.state !== 'IDLE',
      reason: next.userPolicy === 'auto'
        ? '切换为自动选路（优先局域网/直连）'
        : `手动切换为 ${next.userPolicy}`,
    }],
  },

  // ICE_CONNECTED: manual policy
  {
    from: '*',
    on: 'ICE_CONNECTED',
    guard: (m) => m.userPolicy !== 'auto',
    to: 'MANUAL_LOCKED',
    reduce: (m, e, ctx) => {
      const ev = e as Extract<NetworkRouteEvent, { type: 'ICE_CONNECTED' }>;
      return {
        ...m,
        state: 'MANUAL_LOCKED',
        activePath: ev.path,
        enteredStateAtMs: ctx.nowMs,
        attemptInPhase: 0,
        degradedStreak: 0,
        pathScores: updatePathScore(m.pathScores, ev.path.kind, { rttMs: ev.path.rttMs, ok: true, nowMs: ctx.nowMs }),
      };
    },
    actions: (_next, e) => {
      const ev = e as Extract<NetworkRouteEvent, { type: 'ICE_CONNECTED' }>;
      return [{ reason: `手动模式已连通：${ev.path.label}` }];
    },
  },
  // ICE_CONNECTED: RECOVERY_PROBING fell back to relay
  {
    from: 'RECOVERY_PROBING',
    on: 'ICE_CONNECTED',
    guard: (_m, e) => (e as Extract<NetworkRouteEvent, { type: 'ICE_CONNECTED' }>).path.kind === 'relay',
    to: 'FALLBACK_RELAY',
    reduce: (m, e, ctx) => {
      const ev = e as Extract<NetworkRouteEvent, { type: 'ICE_CONNECTED' }>;
      return {
        ...m,
        state: 'FALLBACK_RELAY',
        activePath: ev.path,
        enteredStateAtMs: ctx.nowMs,
        attemptInPhase: 0,
        degradedStreak: 0,
        pathScores: updatePathScore(m.pathScores, ev.path.kind, { rttMs: ev.path.rttMs, ok: true, nowMs: ctx.nowMs }),
        postSwitchGuard: null,
        relayRecoveryCooldownUntilMs: ctx.nowMs + NETWORK_ROUTE_CONSTANTS.RELAY_RECOVERY_FAIL_COOLDOWN_MS,
      };
    },
    actions: [{ reason: '回切试探仍落回 Relay，60s 后再试探直连' }],
  },
  // ICE_CONNECTED: RECOVERY_PROBING succeeded on direct -> POST_SWITCH_VERIFY
  {
    from: 'RECOVERY_PROBING',
    on: 'ICE_CONNECTED',
    to: 'POST_SWITCH_VERIFY',
    reduce: (m, e, ctx) => {
      const ev = e as Extract<NetworkRouteEvent, { type: 'ICE_CONNECTED' }>;
      return {
        ...m,
        state: 'POST_SWITCH_VERIFY',
        activePath: ev.path,
        enteredStateAtMs: ctx.nowMs,
        attemptInPhase: 0,
        degradedStreak: 0,
        pathScores: updatePathScore(m.pathScores, ev.path.kind, { rttMs: ev.path.rttMs, ok: true, nowMs: ctx.nowMs }),
      };
    },
    actions: (_next, e) => {
      const ev = e as Extract<NetworkRouteEvent, { type: 'ICE_CONNECTED' }>;
      return [{ reason: `已回切至 ${ev.path.label}，进入切后质量验证` }];
    },
  },
  // ICE_CONNECTED: auto mode normal connect (direct or relay)
  {
    from: '*',
    on: 'ICE_CONNECTED',
    to: (_m, e) => ((e as Extract<NetworkRouteEvent, { type: 'ICE_CONNECTED' }>).path.kind === 'relay'
      ? 'FALLBACK_RELAY'
      : 'CONNECTED_DIRECT'),
    reduce: (m, e, ctx, nextState) => {
      const ev = e as Extract<NetworkRouteEvent, { type: 'ICE_CONNECTED' }>;
      return {
        ...m,
        state: nextState,
        activePath: ev.path,
        enteredStateAtMs: ctx.nowMs,
        attemptInPhase: 0,
        degradedStreak: 0,
        lastFailureCause: null,
        pathScores: updatePathScore(m.pathScores, ev.path.kind, { rttMs: ev.path.rttMs, ok: true, nowMs: ctx.nowMs }),
      };
    },
    actions: (next, e) => {
      const ev = e as Extract<NetworkRouteEvent, { type: 'ICE_CONNECTED' }>;
      return [{
        reason: next.state === 'FALLBACK_RELAY'
          ? `已通过 Relay 连通（30s 后将自动试探直连回切）：${ev.path.label}`
          : `已建立直连通道：${ev.path.label}`,
      }];
    },
  },

  // CONTROL_DROP / OFFER_TIMEOUT: refused in IDLE
  {
    from: 'IDLE',
    on: ['CONTROL_DROP', 'OFFER_TIMEOUT'],
    refuse: 'ignore control drop in IDLE',
  },
  // CONTROL_DROP / OFFER_TIMEOUT: exhausted
  {
    from: '*',
    on: ['CONTROL_DROP', 'OFFER_TIMEOUT'],
    guard: (m) => m.attemptInPhase + 1 > NETWORK_ROUTE_CONSTANTS.DIRECT_MAX_ATTEMPTS_BEFORE_RELAY + 2,
    to: 'FAILED_EXHAUSTED',
    reduce: (m, e, ctx) => ({
      ...m,
      state: 'FAILED_EXHAUSTED',
      activePath: null,
      enteredStateAtMs: ctx.nowMs,
      attemptInPhase: 0,
      lastFailureCause: e.type === 'CONTROL_DROP' ? 'control-drop' : 'offer-timeout',
      postSwitchGuard: null,
    }),
    actions: (_next, e) => [{
      reason: (e as Extract<NetworkRouteEvent, { type: 'CONTROL_DROP' | 'OFFER_TIMEOUT' }>).reason || '控制面重连多次无响应',
    }],
  },
  // CONTROL_DROP / OFFER_TIMEOUT: keep direct-first (never force relay-only)
  {
    from: '*',
    on: ['CONTROL_DROP', 'OFFER_TIMEOUT'],
    to: (m) => (m.userPolicy === 'auto' ? 'PROBING_DIRECT_FIRST' : 'MANUAL_LOCKED'),
    reduce: (m, e, ctx, nextState) => ({
      ...m,
      state: nextState,
      activePath: null,
      enteredStateAtMs: ctx.nowMs,
      attemptInPhase: m.attemptInPhase + 1,
      degradedStreak: 0,
      lastFailureCause: e.type === 'CONTROL_DROP' ? 'control-drop' : 'offer-timeout',
      postSwitchGuard: null,
    }),
    actions: (next) => [{
      reconnectControlTransport: true,
      restartStream: true,
      retryDelayMs: 150,
      reason: `控制面中断/daemon 重启（第 ${next.attemptInPhase} 次），重建传输并保持局域网/直连优先`,
    }],
  },

  // ICE_FAILED: refused in IDLE
  {
    from: 'IDLE',
    on: 'ICE_FAILED',
    refuse: 'ignore ICE_FAILED in IDLE',
  },
  // ICE_FAILED: RECOVERY_PROBING -> FALLBACK_RELAY with 60s cooldown
  {
    from: 'RECOVERY_PROBING',
    on: 'ICE_FAILED',
    to: 'FALLBACK_RELAY',
    reduce: (m, _e, ctx) => ({
      ...m,
      state: 'FALLBACK_RELAY',
      activePath: null,
      enteredStateAtMs: ctx.nowMs,
      attemptInPhase: 0,
      lastFailureCause: 'ice-direct-failed',
      postSwitchGuard: null,
      relayRecoveryCooldownUntilMs: ctx.nowMs + NETWORK_ROUTE_CONSTANTS.RELAY_RECOVERY_FAIL_COOLDOWN_MS,
    }),
    actions: [{
      restartStream: true,
      retryDelayMs: 120,
      reason: '直连回切试探失败，退回 Relay 并冷却 60s',
    }],
  },
  // ICE_FAILED: manual policy exhausted (>= 3)
  {
    from: '*',
    on: 'ICE_FAILED',
    guard: (m) => m.userPolicy !== 'auto' && m.attemptInPhase + 1 >= 3,
    to: 'FAILED_EXHAUSTED',
    reduce: (m, _e, ctx) => ({
      ...m,
      state: 'FAILED_EXHAUSTED',
      activePath: null,
      enteredStateAtMs: ctx.nowMs,
      attemptInPhase: 0,
      lastFailureCause: m.userPolicy === 'relay-only' ? 'relay-failed' : 'ice-direct-failed',
    }),
    actions: (next, e) => [{
      reason: (e as Extract<NetworkRouteEvent, { type: 'ICE_FAILED' }>).reason || `手动锁定模式 ${next.userPolicy} 建链失败`,
    }],
  },
  // ICE_FAILED: manual policy retry
  {
    from: '*',
    on: 'ICE_FAILED',
    guard: (m) => m.userPolicy !== 'auto',
    to: 'MANUAL_LOCKED',
    reduce: (m, _e, ctx) => ({
      ...m,
      state: 'MANUAL_LOCKED',
      activePath: null,
      enteredStateAtMs: ctx.nowMs,
      attemptInPhase: m.attemptInPhase + 1,
      lastFailureCause: m.userPolicy === 'relay-only' ? 'relay-failed' : 'ice-direct-failed',
    }),
    actions: (next) => [{
      reconnectControlTransport: next.attemptInPhase >= 1,
      restartStream: true,
      retryDelayMs: 120,
      reason: `手动模式 ${next.userPolicy} 重试 #${next.attemptInPhase}`,
    }],
  },
  // ICE_FAILED: FALLBACK_RELAY exhausted
  {
    from: 'FALLBACK_RELAY',
    on: 'ICE_FAILED',
    guard: (m) => m.attemptInPhase + 1 >= NETWORK_ROUTE_CONSTANTS.RELAY_MAX_ATTEMPTS_BEFORE_EXHAUSTED,
    to: 'FAILED_EXHAUSTED',
    reduce: (m, _e, ctx) => ({
      ...m,
      state: 'FAILED_EXHAUSTED',
      activePath: null,
      enteredStateAtMs: ctx.nowMs,
      attemptInPhase: 0,
      lastFailureCause: 'relay-failed',
      postSwitchGuard: null,
    }),
    actions: (_next, e) => [{
      reason: (e as Extract<NetworkRouteEvent, { type: 'ICE_FAILED' }>).reason || '已穷尽直连与 Relay 中继路径',
    }],
  },
  // ICE_FAILED: FALLBACK_RELAY retry
  {
    from: 'FALLBACK_RELAY',
    on: 'ICE_FAILED',
    to: 'FALLBACK_RELAY',
    reduce: (m, _e, ctx) => ({
      ...m,
      state: 'FALLBACK_RELAY',
      activePath: null,
      enteredStateAtMs: ctx.nowMs,
      attemptInPhase: m.attemptInPhase + 1,
      lastFailureCause: 'relay-failed',
    }),
    actions: (next) => [{
      reconnectControlTransport: true,
      restartStream: true,
      retryDelayMs: 200,
      reason: `Relay 中继重连 #${next.attemptInPhase}`,
    }],
  },
  // ICE_FAILED: mid-stream Tailscale drop -> immediate FALLBACK_RELAY (avoid burning 3 retries on dead DERP)
  {
    from: 'CONNECTED_DIRECT',
    on: 'ICE_FAILED',
    guard: (m) => m.userPolicy === 'auto' && m.activePath?.kind === 'tailscale',
    to: 'FALLBACK_RELAY',
    reduce: (m, _e, ctx) => ({
      ...m,
      state: 'FALLBACK_RELAY',
      activePath: null,
      enteredStateAtMs: ctx.nowMs,
      attemptInPhase: 0,
      degradedStreak: 0,
      lastFailureCause: 'ice-direct-failed',
      postSwitchGuard: null,
    }),
    actions: [{
      restartStream: true,
      retryDelayMs: 120,
      reason: 'Tailscale 媒体链路中断，立即切换 Relay 中继（20s 后自动试探回切）',
    }],
  },
  // ICE_FAILED: auto direct reached fallback threshold -> FALLBACK_RELAY
  {
    from: '*',
    on: 'ICE_FAILED',
    guard: (m, _e, ctx) => isOpEnabled(
      enabledNetworkRouteOperations({ ...m, state: 'PROBING_DIRECT_FIRST', attemptInPhase: m.attemptInPhase + 1 }, ctx),
      'autoFallbackToRelay',
    ).enabled,
    to: 'FALLBACK_RELAY',
    reduce: (m, _e, ctx) => ({
      ...m,
      state: 'FALLBACK_RELAY',
      activePath: null,
      enteredStateAtMs: ctx.nowMs,
      attemptInPhase: 0,
      degradedStreak: 0,
      lastFailureCause: 'ice-direct-failed',
      postSwitchGuard: null,
    }),
    actions: (_next, _e, _ctx) => [{
      restartStream: true,
      retryDelayMs: 120,
      reason: `直连路径连续 ${NETWORK_ROUTE_CONSTANTS.DIRECT_MAX_ATTEMPTS_BEFORE_RELAY} 次失败，降级为兜底 Relay（20s 后自动试探回切）`,
    }],
  },
  // ICE_FAILED: auto direct retry (keep direct-first)
  {
    from: '*',
    on: 'ICE_FAILED',
    to: 'PROBING_DIRECT_FIRST',
    reduce: (m, _e, ctx) => ({
      ...m,
      state: 'PROBING_DIRECT_FIRST',
      activePath: null,
      enteredStateAtMs: ctx.nowMs,
      attemptInPhase: m.attemptInPhase + 1,
      degradedStreak: 0,
      lastFailureCause: 'ice-direct-failed',
      postSwitchGuard: null,
    }),
    actions: (next) => [{
      reconnectControlTransport: next.attemptInPhase === 1,
      restartStream: true,
      retryDelayMs: 120,
      watchdogTimeoutMs: next.attemptInPhase >= 2 ? 6_500 : 4_500,
      reason: `直连/自动路径第 ${next.attemptInPhase} 次重试（继续保留局域网与直连候选）`,
    }],
  },

  // NETWORK_CHANGED: ignore in IDLE
  {
    from: 'IDLE',
    on: 'NETWORK_CHANGED',
    refuse: 'ignore network change in IDLE',
  },
  // NETWORK_CHANGED: immediate direct re-upgrade from FALLBACK_RELAY (auto policy)
  {
    from: 'FALLBACK_RELAY',
    on: 'NETWORK_CHANGED',
    guard: (m) => m.userPolicy === 'auto',
    to: 'RECOVERY_PROBING',
    reduce: (m, _e, ctx) => ({
      ...m,
      state: 'RECOVERY_PROBING',
      enteredStateAtMs: ctx.nowMs,
      attemptInPhase: 0,
      degradedStreak: 0,
      relayRecoveryCooldownUntilMs: 0,
    }),
    actions: [{
      restartStream: true,
      retryDelayMs: 100,
      reason: '网络切换，立即试探直连/局域网回切',
    }],
  },
  // NETWORK_CHANGED: immediate reset & reconnect from FAILED_EXHAUSTED
  {
    from: 'FAILED_EXHAUSTED',
    on: 'NETWORK_CHANGED',
    to: (m) => (m.userPolicy === 'auto' ? 'PROBING_DIRECT_FIRST' : 'MANUAL_LOCKED'),
    reduce: (m, _e, ctx, nextState) => ({
      ...m,
      state: nextState,
      activePath: null,
      enteredStateAtMs: ctx.nowMs,
      attemptInPhase: 0,
      degradedStreak: 0,
      relayRecoveryCooldownUntilMs: 0,
    }),
    actions: [{
      reconnectControlTransport: true,
      restartStream: true,
      retryDelayMs: 100,
      reason: '网络切换，立即重置并重连',
    }],
  },
  // NETWORK_CHANGED: clear recovery cooldown in other active states
  {
    from: '*',
    on: 'NETWORK_CHANGED',
    reduce: (m) => ({
      ...m,
      relayRecoveryCooldownUntilMs: 0,
    }),
    actions: [{ reason: '网络变化已记录，清除回切冷却' }],
  },

  // TELEMETRY_SAMPLE: POST_SWITCH_VERIFY confirmed -> CONNECTED_DIRECT
  {
    from: 'POST_SWITCH_VERIFY',
    on: 'TELEMETRY_SAMPLE',
    guard: (m, e, ctx) => {
      if (!m.postSwitchGuard) return false;
      const { liveHealth } = buildTelemetryLiveHealth(m, e as Extract<NetworkRouteEvent, { type: 'TELEMETRY_SAMPLE' }>, ctx.nowMs);
      return evaluatePostSwitchHealth(m.postSwitchGuard, liveHealth, 'direct-preferred').verdict === 'confirmed';
    },
    to: 'CONNECTED_DIRECT',
    reduce: (m, e, ctx) => {
      const { nextScores } = buildTelemetryLiveHealth(m, e as Extract<NetworkRouteEvent, { type: 'TELEMETRY_SAMPLE' }>, ctx.nowMs);
      return {
        ...m,
        state: 'CONNECTED_DIRECT',
        enteredStateAtMs: ctx.nowMs,
        postSwitchGuard: null,
        degradedStreak: 0,
        pathScores: nextScores,
      };
    },
    actions: [{ reason: '切后质量验证通过，稳定运行在直连通道' }],
  },
  // TELEMETRY_SAMPLE: POST_SWITCH_VERIFY rollback -> FALLBACK_RELAY (with rollback gate check)
  {
    from: 'POST_SWITCH_VERIFY',
    on: 'TELEMETRY_SAMPLE',
    guard: (m, e, ctx) => {
      if (!m.postSwitchGuard) return false;
      const { liveHealth } = buildTelemetryLiveHealth(m, e as Extract<NetworkRouteEvent, { type: 'TELEMETRY_SAMPLE' }>, ctx.nowMs);
      return evaluatePostSwitchHealth(m.postSwitchGuard, liveHealth, 'direct-preferred').verdict === 'rollback'
        && !isOpEnabled(enabledNetworkRouteOperations(m, ctx), 'rollbackSwitch').enabled;
    },
    refuse: (m, _e, ctx) => isOpEnabled(enabledNetworkRouteOperations(m, ctx), 'rollbackSwitch').reason || 'rollback disabled',
  },
  {
    from: 'POST_SWITCH_VERIFY',
    on: 'TELEMETRY_SAMPLE',
    guard: (m, e, ctx) => {
      if (!m.postSwitchGuard) return false;
      const { liveHealth } = buildTelemetryLiveHealth(m, e as Extract<NetworkRouteEvent, { type: 'TELEMETRY_SAMPLE' }>, ctx.nowMs);
      return evaluatePostSwitchHealth(m.postSwitchGuard, liveHealth, 'direct-preferred').verdict === 'rollback';
    },
    to: 'FALLBACK_RELAY',
    reduce: (m, e, ctx) => {
      const { nextScores } = buildTelemetryLiveHealth(m, e as Extract<NetworkRouteEvent, { type: 'TELEMETRY_SAMPLE' }>, ctx.nowMs);
      return {
        ...m,
        state: 'FALLBACK_RELAY',
        activePath: null,
        enteredStateAtMs: ctx.nowMs,
        attemptInPhase: 0,
        degradedStreak: 0,
        postSwitchGuard: null,
        pathScores: nextScores,
        relayRecoveryCooldownUntilMs: ctx.nowMs + NETWORK_ROUTE_CONSTANTS.POST_SWITCH_ROLLBACK_COOLDOWN_MS,
      };
    },
    actions: (_next, e, _ctx) => {
      const ev = e as Extract<NetworkRouteEvent, { type: 'TELEMETRY_SAMPLE' }>;
      return [{
        restartStream: true,
        reason: ev.lossPct > 0
          ? '回切直连后质量更差，自动回滚至 Relay 并冷却 180s'
          : '回切直连后质量更差，自动回滚至 Relay 并冷却 180s',
      }];
    },
  },
  // TELEMETRY_SAMPLE: POST_SWITCH_VERIFY still observing
  {
    from: 'POST_SWITCH_VERIFY',
    on: 'TELEMETRY_SAMPLE',
    guard: (m) => m.postSwitchGuard !== null,
    to: 'POST_SWITCH_VERIFY',
    reduce: (m, e, ctx) => {
      const { nextScores, liveHealth } = buildTelemetryLiveHealth(m, e as Extract<NetworkRouteEvent, { type: 'TELEMETRY_SAMPLE' }>, ctx.nowMs);
      const verdict = evaluatePostSwitchHealth(m.postSwitchGuard!, liveHealth, 'direct-preferred');
      return {
        ...m,
        postSwitchGuard: verdict.verdict === 'observing' ? verdict.guard : m.postSwitchGuard,
        pathScores: nextScores,
      };
    },
    actions: [{ reason: '切后质量观察中' }],
  },
  // TELEMETRY_SAMPLE: FALLBACK_RELAY recovery probe.
  // - Always probe direct return when Relay media stalled with zero throughput.
  // - Always probe back to LAN when the host is on a private LAN (never stay trapped on TURN).
  // - Probe direct return when Relay is losing packets/degraded and a prior direct path existed
  //   (POST_SWITCH_VERIFY automatically rolls back if direct is worse).
  // Healthy non-LAN Relay streams continue without thrashing.
  {
    from: 'FALLBACK_RELAY',
    on: 'TELEMETRY_SAMPLE',
    guard: (m, e, ctx) => {
      const ev = e as Extract<NetworkRouteEvent, { type: 'TELEMETRY_SAMPLE' }>;
      if (!isOpEnabled(enabledNetworkRouteOperations(m, ctx), 'autoRecoverToDirect').enabled) {
        return false;
      }
      const stalled = ev.mediaStalled === true && ev.bandwidthBps <= 0;
      const lanHost = ctx.hostIsLan === true || m.pathScores.lan !== undefined;
      const degradedWithPriorDirect = (ev.lossPct >= 5 || ev.routeDegraded)
        && (m.pathScores.p2p !== undefined || m.pathScores.tailscale !== undefined);
      return stalled || lanHost || degradedWithPriorDirect;
    },
    to: 'RECOVERY_PROBING',
    reduce: (m, e, ctx) => {
      const ev = e as Extract<NetworkRouteEvent, { type: 'TELEMETRY_SAMPLE' }>;
      const { nextScores, liveScore } = buildTelemetryLiveHealth(m, ev, ctx.nowMs);
      return {
        ...m,
        state: 'RECOVERY_PROBING',
        enteredStateAtMs: ctx.nowMs,
        attemptInPhase: 0,
        degradedStreak: 0,
        pathScores: nextScores,
        postSwitchGuard: createPostSwitchGuard({
          previousPathId: 'relay-only',
          previousScore: liveScore,
          previousLossPct: ev.lossPct,
          newPathId: 'direct',
          nowMs: ctx.nowMs,
        }),
      };
    },
    actions: (_next, e, ctx) => {
      const ev = e as Extract<NetworkRouteEvent, { type: 'TELEMETRY_SAMPLE' }>;
      const reason = ctx.hostIsLan === true
        ? '局域网主机停留在 Relay，尝试回切局域网直连'
        : ev.mediaStalled === true && ev.bandwidthBps <= 0
          ? 'Relay 媒体停流且已满冷却，尝试回切直连保活'
          : 'Relay 链路丢包/劣化，尝试回切更优直连路径';
      return [{
        restartStream: true,
        reason,
      }];
    },
  },
  // TELEMETRY_SAMPLE: FALLBACK_RELAY alive -> keep alive without disconnecting
  {
    from: 'FALLBACK_RELAY',
    on: 'TELEMETRY_SAMPLE',
    guard: () => true,
    to: 'FALLBACK_RELAY',
    reduce: (m, e, ctx) => {
      const { nextScores } = buildTelemetryLiveHealth(m, e as Extract<NetworkRouteEvent, { type: 'TELEMETRY_SAMPLE' }>, ctx.nowMs);
      return {
        ...m,
        pathScores: nextScores,
      };
    },
    actions: [{ reason: 'Relay 保活出流中，保持当前链路不主动断流' }],
  },
  // TELEMETRY_SAMPLE: CONNECTED_DIRECT / DEGRADED_OBSERVING keep-alive tick -> CONNECTED_DIRECT
  // Keep-alive first: if frames/bytes are still flowing (bandwidthBps > 0), NEVER tear down
  // the live stream for high RTT; let QoS/ABR lower quality to keep motion continuous.
  {
    from: ['CONNECTED_DIRECT', 'DEGRADED_OBSERVING'],
    on: 'TELEMETRY_SAMPLE',
    guard: (m, e) => {
      if (m.userPolicy !== 'auto') return false;
      const ev = e as Extract<NetworkRouteEvent, { type: 'TELEMETRY_SAMPLE' }>;
      if (ev.mediaStalled) return false;
      if (ev.bandwidthBps > 0 || !ev.routeDegraded) return true;
      const highRtt = typeof ev.rttMs === 'number' && ev.rttMs >= NETWORK_ROUTE_CONSTANTS.DEGRADED_RTT_FLOOR_MS;
      return !(ev.routeDegraded && highRtt);
    },
    to: 'CONNECTED_DIRECT',
    reduce: (m, e, ctx) => {
      const { nextScores } = buildTelemetryLiveHealth(m, e as Extract<NetworkRouteEvent, { type: 'TELEMETRY_SAMPLE' }>, ctx.nowMs);
      return {
        ...m,
        state: 'CONNECTED_DIRECT',
        degradedStreak: 0,
        pathScores: nextScores,
      };
    },
    actions: (_next, e) => {
      const ev = e as Extract<NetworkRouteEvent, { type: 'TELEMETRY_SAMPLE' }>;
      return [{
        reason: ev.routeDegraded && ev.bandwidthBps > 0
          ? '直连高延迟但仍在出流，保活优先不断流（交由 QoS 降码率保流畅）'
          : '直连链路健康',
      }];
    },
  },
  // TELEMETRY_SAMPLE: CONNECTED_DIRECT / DEGRADED_OBSERVING confirmed degraded -> FALLBACK_RELAY
  {
    from: ['CONNECTED_DIRECT', 'DEGRADED_OBSERVING'],
    on: 'TELEMETRY_SAMPLE',
    guard: (m, _e, ctx) => m.userPolicy === 'auto' && isOpEnabled(
      enabledNetworkRouteOperations({ ...m, state: 'DEGRADED_OBSERVING', degradedStreak: m.degradedStreak + 1 }, ctx),
      'autoFallbackToRelay',
    ).enabled,
    to: 'FALLBACK_RELAY',
    reduce: (m, e, ctx) => {
      const { nextScores } = buildTelemetryLiveHealth(m, e as Extract<NetworkRouteEvent, { type: 'TELEMETRY_SAMPLE' }>, ctx.nowMs);
      return {
        ...m,
        state: 'FALLBACK_RELAY',
        activePath: null,
        enteredStateAtMs: ctx.nowMs,
        attemptInPhase: 0,
        degradedStreak: 0,
        lastFailureCause: 'link-degraded',
        postSwitchGuard: null,
        pathScores: nextScores,
      };
    },
    actions: (_next, e) => {
      const ev = e as Extract<NetworkRouteEvent, { type: 'TELEMETRY_SAMPLE' }>;
      return [{
        restartStream: true,
        reason: `直连持续劣化（${NETWORK_ROUTE_CONSTANTS.DEGRADED_STREAK_CONFIRM_THRESHOLD} 个样本，RTT ${Math.round(ev.rttMs ?? 0)}ms），降级至 Relay`,
      }];
    },
  },
  // TELEMETRY_SAMPLE: CONNECTED_DIRECT / DEGRADED_OBSERVING observing degradation
  {
    from: ['CONNECTED_DIRECT', 'DEGRADED_OBSERVING'],
    on: 'TELEMETRY_SAMPLE',
    guard: (m) => m.userPolicy === 'auto',
    to: 'DEGRADED_OBSERVING',
    reduce: (m, e, ctx) => {
      const { nextScores } = buildTelemetryLiveHealth(m, e as Extract<NetworkRouteEvent, { type: 'TELEMETRY_SAMPLE' }>, ctx.nowMs);
      return {
        ...m,
        state: 'DEGRADED_OBSERVING',
        degradedStreak: m.degradedStreak + 1,
        pathScores: nextScores,
      };
    },
    actions: (next) => [{
      reason: `直连劣化观察中（${next.degradedStreak}/${NETWORK_ROUTE_CONSTANTS.DEGRADED_STREAK_CONFIRM_THRESHOLD}）`,
    }],
  },
  // TELEMETRY_SAMPLE: default memory score update in any other state
  {
    from: '*',
    on: 'TELEMETRY_SAMPLE',
    reduce: (m, e, ctx) => {
      const { nextScores } = buildTelemetryLiveHealth(m, e as Extract<NetworkRouteEvent, { type: 'TELEMETRY_SAMPLE' }>, ctx.nowMs);
      return {
        ...m,
        pathScores: nextScores,
      };
    },
    actions: [{ reason: '更新链路遥测记忆' }],
  },
];

/**
 * Pure table-driven transition evaluator. Delegates to evaluateFsmTable() and
 * returns an explicit Fail-Closed Refusal on illegal transitions.
 */
export function evaluateNetworkRouteTransition(
  memory: NetworkRouteMemory,
  event: NetworkRouteEvent,
  ctx: NetworkRouteEvalContext,
): NetworkRouteTransitionResult {
  // Specific route changes precede the generic telemetry update.
  const result = evaluateFsmTable(NETWORK_ROUTE_TRANSITION_TABLE, memory, event, ctx, undefined, 'ordered');
  return NETWORK_ROUTE_TRANSITION_PLAN_CHIPS.run(NETWORK_ROUTE_TRANSITION_PLAN_COLD_SLOT, {
    fromState: memory.state,
    eventType: event.type,
    matched: result.matched,
    refusedReason: result.refusedReason,
    reducedMemory: result.memory,
    firstAction: result.actions[0],
  });
}

/**
 * Deterministic zero-IO event folder. On refusal, returns original memory unchanged.
 */
export function applyNetworkRouteEvent(
  memory: NetworkRouteMemory,
  event: NetworkRouteEvent,
  ctx: NetworkRouteEvalContext,
): { memory: NetworkRouteMemory; plan?: NetworkRouteTransitionPlan; refusedReason?: string } {
  const result = evaluateNetworkRouteTransition(memory, event, ctx);
  if (!result.ok) {
    return { memory, refusedReason: result.reason };
  }
  return { memory: result.plan.nextMemory, plan: result.plan };
}

/**
 * Ranks available candidates by static priority (LAN > P2P > Tailscale > Relay)
 * adjusted by historical EWMA quality scores from NetworkRouteMemory.
 */
export type TraversalCandidatePathKey =
  | 'lan'
  | 'rtc-direct'
  | 'tailscale'
  | 'ipv6'
  | 'ipv4'
  | 'rtc-relay';

export type RouteProbeReachability = 'reachable' | 'unknown' | 'unreachable';

/**
 * Single declarative route priority table shared by Mac, Android, and traversal planners.
 * Lower rank wins within the same reachability bucket:
 *   reachable (0) < unknown (1) < unreachable (2)
 *   lan (1) < rtc-direct/P2P (2) < tailscale (3) < ipv6 (4) < ipv4 (5) < rtc-relay (6)
 */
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
 * Single-table deterministic route selector:
 * Always prefers known-reachable paths over untested paths, and NEVER picks a
 * known-unreachable path ahead of a reachable or untested path.
 */
export function rankTraversalCandidates<T extends RankableTraversalCandidate>(
  candidates: readonly T[],
): T[] {
  return [...candidates].sort((a, b) => {
    const reachA = ROUTE_REACHABILITY_PRIORITY_TABLE[a.reachability ?? 'unknown'];
    const reachB = ROUTE_REACHABILITY_PRIORITY_TABLE[b.reachability ?? 'unknown'];
    if (reachA !== reachB) return reachA - reachB;

    const prioA = TRAVERSAL_ROUTE_PRIORITY_TABLE[a.path] ?? 99;
    const prioB = TRAVERSAL_ROUTE_PRIORITY_TABLE[b.path] ?? 99;
    if (prioA !== prioB) return prioA - prioB;

    const rttA = typeof a.rttMs === 'number' && Number.isFinite(a.rttMs) ? a.rttMs : Number.POSITIVE_INFINITY;
    const rttB = typeof b.rttMs === 'number' && Number.isFinite(b.rttMs) ? b.rttMs : Number.POSITIVE_INFINITY;
    if (rttA !== rttB) return rttA - rttB;
    return 0;
  });
}

export function selectBestRouteCandidate(
  memory: NetworkRouteMemory,
  candidates: readonly RouteCandidateInput[],
): RouteCandidateInput | null {
  return NETWORK_ROUTE_CANDIDATE_SELECTION_CHIPS.run(NETWORK_ROUTE_CANDIDATE_SELECTION_COLD_SLOT, {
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

export interface MediaStallRecoveryRule {
  readonly when: (facts: MediaStallRecoveryInput) => boolean;
  readonly action: MediaStallRecoveryAction;
}

// @table:decisions module=network_route_fsm object=NetworkRoute
export const MEDIA_STALL_RECOVERY_RULES: readonly MediaStallRecoveryRule[] = Object.freeze([
  {
    when: (f) => f.framesDecodedDelta > 0,
    action: 'ResetStall',
  },
  {
    when: (f) => f.pliDelta === 0 && f.freezeDelta === 0 && f.stalledTicks === 0,
    action: 'StaticVfrHealthy',
  },
  {
    when: (f) => f.pliDelta === 0 && f.freezeDelta === 0 && f.stalledTicks > 0,
    action: 'StaticVfrHealthy',
  },
  {
    when: (f) => (f.pliDelta > 0 || f.freezeDelta > 0) && f.stalledTicks + 1 >= 4,
    action: 'ReconnectTakeover',
  },
  {
    when: (f) => (f.pliDelta > 0 || f.freezeDelta > 0) && f.stalledTicks + 1 >= 2,
    action: 'RequestLowBitrateKeyframe',
  },
  {
    when: () => true,
    action: 'Observe',
  },
]);

export function evaluateMediaStallRecovery(input: MediaStallRecoveryInput): MediaStallRecoveryDecision {
  const row = decideRow(MEDIA_STALL_RECOVERY_RULES, (candidate) => candidate.when(input), 'ordered');
  if (row.action === 'ResetStall' || row.action === 'StaticVfrHealthy') {
    return { action: row.action, nextStalledTicks: 0, mediaStalled: false };
  }
  const nextStalledTicks = input.stalledTicks + 1;
  return {
    action: row.action,
    nextStalledTicks,
    mediaStalled: nextStalledTicks >= 2,
  };
}
