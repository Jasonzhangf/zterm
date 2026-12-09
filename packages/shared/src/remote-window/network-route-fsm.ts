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
  | {
      type: 'TELEMETRY_SAMPLE';
      rttMs: number | null;
      lossPct: number;
      bandwidthBps: number;
      routeDegraded: boolean;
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
  DIRECT_MAX_ATTEMPTS_BEFORE_RELAY: 3,
  RELAY_MAX_ATTEMPTS_BEFORE_EXHAUSTED: 2,
  DEGRADED_STREAK_CONFIRM_THRESHOLD: 8,
  DEGRADED_RTT_FLOOR_MS: 350,
  RELAY_RECOVERY_INTERVAL_MS: 30_000,
  RELAY_RECOVERY_FAIL_COOLDOWN_MS: 60_000,
  POST_SWITCH_ROLLBACK_COOLDOWN_MS: 180_000,
} as const;

const PATH_PRIORITY: Record<NetworkRoutePathKind, number> = {
  lan: 100,
  p2p: 80,
  tailscale: 60,
  relay: 10,
};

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
  if (memory.state === 'FALLBACK_RELAY') return 'relay';
  if (memory.state === 'MANUAL_LOCKED' && memory.userPolicy === 'relay-only') return 'relay';
  if (memory.userPolicy === 'relay-only') return 'relay';
  return 'all';
}

export function deriveEffectiveRoutePolicy(
  memory: NetworkRouteMemory,
): 'auto' | 'direct-only' | 'lan-direct' | 'tailscale' | 'relay-only' {
  if (memory.userPolicy !== 'auto') return memory.userPolicy;
  return memory.state === 'FALLBACK_RELAY' ? 'relay-only' : 'auto';
}

export function classifyPathKindFromLabel(label: string | null | undefined): NetworkRoutePathKind {
  const lower = (label || '').toLowerCase();
  if (lower.includes('relay') || lower.includes('turn')) return 'relay';
  if (lower.includes('tailscale') || /100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(lower)) {
    return 'tailscale';
  }
  if (
    lower.includes('lan')
    || lower.includes('局域网')
    || /\b(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(lower)
  ) {
    return 'lan';
  }
  return 'p2p';
}

/**
 * Single truth source for allowed operations in the current FSM state.
 * Consumed by both evaluateNetworkRouteTransition() and UI controls.
 */
export function enabledNetworkRouteOperations(
  memory: NetworkRouteMemory,
  ctx: NetworkRouteEvalContext,
): EnabledNetworkRouteOp[] {
  const { state, userPolicy, attemptInPhase, degradedStreak, enteredStateAtMs, relayRecoveryCooldownUntilMs } = memory;
  const relayAvailable = ctx.relayAvailable !== false;
  const isAuto = userPolicy === 'auto';

  const startEnabled =
    state === 'IDLE'
    || state === 'FAILED_EXHAUSTED'
    || (state === 'MANUAL_LOCKED' && memory.activePath === null);

  const autoFallbackEnabled =
    isAuto
    && relayAvailable
    && (
      (state === 'PROBING_DIRECT_FIRST' && attemptInPhase >= NETWORK_ROUTE_CONSTANTS.DIRECT_MAX_ATTEMPTS_BEFORE_RELAY)
      || (state === 'DEGRADED_OBSERVING' && degradedStreak >= NETWORK_ROUTE_CONSTANTS.DEGRADED_STREAK_CONFIRM_THRESHOLD)
    );

  const autoRecoverEnabled =
    isAuto
    && state === 'FALLBACK_RELAY'
    && ctx.nowMs - enteredStateAtMs >= NETWORK_ROUTE_CONSTANTS.RELAY_RECOVERY_INTERVAL_MS
    && ctx.nowMs >= relayRecoveryCooldownUntilMs
    && !ctx.diagnosticsProvedDirectDead;

  const rollbackEnabled = isAuto && state === 'POST_SWITCH_VERIFY' && memory.postSwitchGuard !== null;
  const stopEnabled = state !== 'IDLE';

  return [
    {
      op: 'start',
      enabled: startEnabled,
      ...(startEnabled ? {} : { reason: `cannot start in state ${state}` }),
    },
    {
      op: 'manualSwitchPolicy',
      enabled: true,
    },
    {
      op: 'autoFallbackToRelay',
      enabled: autoFallbackEnabled,
      ...(autoFallbackEnabled
        ? {}
        : {
            reason: !isAuto
              ? 'manual policy locked'
              : !relayAvailable
                ? 'relay unavailable'
                : `fallback threshold not met in ${state}`,
          }),
    },
    {
      op: 'autoRecoverToDirect',
      enabled: autoRecoverEnabled,
      ...(autoRecoverEnabled
        ? {}
        : {
            reason: !isAuto
              ? 'manual policy locked'
              : state !== 'FALLBACK_RELAY'
                ? `not in FALLBACK_RELAY (${state})`
                : ctx.diagnosticsProvedDirectDead
                  ? 'diagnostics proved direct path dead'
                  : 'recovery interval or cooldown active',
          }),
    },
    {
      op: 'rollbackSwitch',
      enabled: rollbackEnabled,
      ...(rollbackEnabled ? {} : { reason: `rollback only allowed in POST_SWITCH_VERIFY (${state})` }),
    },
    {
      op: 'stop',
      enabled: stopEnabled,
      ...(stopEnabled ? {} : { reason: 'already IDLE' }),
    },
  ];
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

function makePlan(
  memory: NetworkRouteMemory,
  nextMemory: NetworkRouteMemory,
  eventType: NetworkRouteEvent['type'],
  options: {
    reconnectControlTransport?: boolean;
    restartStream?: boolean;
    retryDelayMs?: number;
    offerTimeoutMs?: number;
    watchdogTimeoutMs?: number;
    reason: string;
  },
): NetworkRouteTransitionResult {
  const iceTransportPolicy = deriveIceTransportPolicy(nextMemory);
  return {
    ok: true,
    plan: {
      fromState: memory.state,
      nextState: nextMemory.state,
      eventType,
      iceTransportPolicy,
      reconnectControlTransport: Boolean(options.reconnectControlTransport),
      restartStream: Boolean(options.restartStream),
      retryDelayMs: options.retryDelayMs ?? 0,
      offerTimeoutMs: options.offerTimeoutMs ?? (iceTransportPolicy === 'relay' ? 5_000 : 4_000),
      watchdogTimeoutMs: options.watchdogTimeoutMs ?? (iceTransportPolicy === 'relay' ? 8_000 : 6_000),
      reason: options.reason,
      nextMemory: {
        ...nextMemory,
        lastTransitionReason: options.reason,
      },
    },
  };
}

/**
 * Pure transition evaluator. Checks enabledNetworkRouteOperations() before any
 * state change and returns an explicit Refusal on illegal transitions.
 */
export function evaluateNetworkRouteTransition(
  memory: NetworkRouteMemory,
  event: NetworkRouteEvent,
  ctx: NetworkRouteEvalContext,
): NetworkRouteTransitionResult {
  const ops = enabledNetworkRouteOperations(memory, ctx);
  const nowMs = ctx.nowMs;

  switch (event.type) {
    case 'USER_START':
    case 'USER_RETRY': {
      const gate = isOpEnabled(ops, 'start');
      if (!gate.enabled) {
        return { ok: false, reason: gate.reason || 'start disabled' };
      }
      const policy = event.type === 'USER_START' && event.policy ? event.policy : memory.userPolicy;
      const nextState: NetworkRouteState = policy === 'auto' ? 'PROBING_DIRECT_FIRST' : 'MANUAL_LOCKED';
      return makePlan(
        memory,
        {
          ...memory,
          state: nextState,
          userPolicy: policy,
          activePath: null,
          enteredStateAtMs: nowMs,
          attemptInPhase: 0,
          degradedStreak: 0,
          lastFailureCause: null,
          postSwitchGuard: null,
        },
        event.type,
        {
          restartStream: true,
          reason: nextState === 'MANUAL_LOCKED'
            ? `手动锁定通道 ${policy} 启动建链`
            : '自动模式优先局域网/直连建链（icePolicy=all）',
        },
      );
    }

    case 'USER_STOP': {
      const gate = isOpEnabled(ops, 'stop');
      if (!gate.enabled) {
        return { ok: false, reason: gate.reason || 'stop disabled' };
      }
      return makePlan(
        memory,
        {
          ...memory,
          state: 'IDLE',
          activePath: null,
          enteredStateAtMs: nowMs,
          attemptInPhase: 0,
          degradedStreak: 0,
          postSwitchGuard: null,
        },
        'USER_STOP',
        { reason: '用户主动停止串流' },
      );
    }

    case 'USER_SET_POLICY': {
      const nextPolicy = event.policy;
      const nextState: NetworkRouteState =
        memory.state === 'IDLE'
          ? 'IDLE'
          : nextPolicy === 'auto'
            ? 'PROBING_DIRECT_FIRST'
            : 'MANUAL_LOCKED';
      return makePlan(
        memory,
        {
          ...memory,
          state: nextState,
          userPolicy: nextPolicy,
          activePath: nextState === 'IDLE' ? null : memory.activePath,
          enteredStateAtMs: nowMs,
          attemptInPhase: 0,
          degradedStreak: 0,
          postSwitchGuard: null,
          relayRecoveryCooldownUntilMs: 0,
        },
        'USER_SET_POLICY',
        {
          restartStream: memory.state !== 'IDLE',
          reason: nextPolicy === 'auto'
            ? '切换为自动选路（优先局域网/直连）'
            : `手动切换为 ${nextPolicy}`,
        },
      );
    }

    case 'ICE_CONNECTED': {
      const kind = event.path.kind;
      const nextScores = updatePathScore(memory.pathScores, kind, {
        rttMs: event.path.rttMs,
        ok: true,
        nowMs,
      });
      if (memory.userPolicy !== 'auto') {
        return makePlan(
          memory,
          {
            ...memory,
            state: 'MANUAL_LOCKED',
            activePath: event.path,
            enteredStateAtMs: nowMs,
            attemptInPhase: 0,
            degradedStreak: 0,
            pathScores: nextScores,
          },
          'ICE_CONNECTED',
          { reason: `手动模式已连通：${event.path.label}` },
        );
      }
      if (memory.state === 'RECOVERY_PROBING') {
        if (kind === 'relay') {
          return makePlan(
            memory,
            {
              ...memory,
              state: 'FALLBACK_RELAY',
              activePath: event.path,
              enteredStateAtMs: nowMs,
              attemptInPhase: 0,
              degradedStreak: 0,
              pathScores: nextScores,
              postSwitchGuard: null,
              relayRecoveryCooldownUntilMs: nowMs + NETWORK_ROUTE_CONSTANTS.RELAY_RECOVERY_FAIL_COOLDOWN_MS,
            },
            'ICE_CONNECTED',
            { reason: '回切试探仍落回 Relay，60s 后再试探直连' },
          );
        }
        return makePlan(
          memory,
          {
            ...memory,
            state: 'POST_SWITCH_VERIFY',
            activePath: event.path,
            enteredStateAtMs: nowMs,
            attemptInPhase: 0,
            degradedStreak: 0,
            pathScores: nextScores,
          },
          'ICE_CONNECTED',
          { reason: `已回切至 ${event.path.label}，进入切后质量验证` },
        );
      }
      const nextState: NetworkRouteState = kind === 'relay' ? 'FALLBACK_RELAY' : 'CONNECTED_DIRECT';
      return makePlan(
        memory,
        {
          ...memory,
          state: nextState,
          activePath: event.path,
          enteredStateAtMs: nowMs,
          attemptInPhase: 0,
          degradedStreak: 0,
          lastFailureCause: null,
          pathScores: nextScores,
        },
        'ICE_CONNECTED',
        {
          reason: nextState === 'FALLBACK_RELAY'
            ? `已通过 Relay 连通（30s 后将自动试探直连回切）：${event.path.label}`
            : `已建立直连通道：${event.path.label}`,
        },
      );
    }

    case 'CONTROL_DROP':
    case 'OFFER_TIMEOUT': {
      // Control-plane drop / daemon restart MUST NEVER force relay-only!
      // Always reset back to PROBING_DIRECT_FIRST (icePolicy=all) in auto mode.
      if (memory.state === 'IDLE') {
        return { ok: false, reason: 'ignore control drop in IDLE' };
      }
      const cause: NetworkRouteFailureCause = event.type === 'CONTROL_DROP' ? 'control-drop' : 'offer-timeout';
      const nextState: NetworkRouteState =
        memory.userPolicy === 'auto' ? 'PROBING_DIRECT_FIRST' : 'MANUAL_LOCKED';
      const nextAttempt = memory.attemptInPhase + 1;
      if (nextAttempt > NETWORK_ROUTE_CONSTANTS.DIRECT_MAX_ATTEMPTS_BEFORE_RELAY + 2) {
        return makePlan(
          memory,
          {
            ...memory,
            state: 'FAILED_EXHAUSTED',
            activePath: null,
            enteredStateAtMs: nowMs,
            attemptInPhase: 0,
            lastFailureCause: cause,
            postSwitchGuard: null,
          },
          event.type,
          { reason: event.reason || '控制面重连多次无响应' },
        );
      }
      return makePlan(
        memory,
        {
          ...memory,
          state: nextState,
          activePath: null,
          enteredStateAtMs: nowMs,
          attemptInPhase: nextAttempt,
          degradedStreak: 0,
          lastFailureCause: cause,
          postSwitchGuard: null,
        },
        event.type,
        {
          reconnectControlTransport: true,
          restartStream: true,
          retryDelayMs: 300,
          reason: `控制面中断/daemon 重启（第 ${nextAttempt} 次），重建传输并保持局域网/直连优先`,
        },
      );
    }

    case 'ICE_FAILED': {
      if (memory.state === 'IDLE') {
        return { ok: false, reason: 'ignore ICE_FAILED in IDLE' };
      }
      if (memory.state === 'RECOVERY_PROBING') {
        return makePlan(
          memory,
          {
            ...memory,
            state: 'FALLBACK_RELAY',
            activePath: null,
            enteredStateAtMs: nowMs,
            attemptInPhase: 0,
            lastFailureCause: 'ice-direct-failed',
            postSwitchGuard: null,
            relayRecoveryCooldownUntilMs: nowMs + NETWORK_ROUTE_CONSTANTS.RELAY_RECOVERY_FAIL_COOLDOWN_MS,
          },
          'ICE_FAILED',
          {
            restartStream: true,
            retryDelayMs: 250,
            reason: '直连回切试探失败，退回 Relay 并冷却 60s',
          },
        );
      }
      if (memory.userPolicy !== 'auto') {
        const nextAttempt = memory.attemptInPhase + 1;
        if (nextAttempt >= 3) {
          return makePlan(
            memory,
            {
              ...memory,
              state: 'FAILED_EXHAUSTED',
              activePath: null,
              enteredStateAtMs: nowMs,
              attemptInPhase: 0,
              lastFailureCause: memory.userPolicy === 'relay-only' ? 'relay-failed' : 'ice-direct-failed',
            },
            'ICE_FAILED',
            { reason: event.reason || `手动锁定模式 ${memory.userPolicy} 建链失败` },
          );
        }
        return makePlan(
          memory,
          {
            ...memory,
            state: 'MANUAL_LOCKED',
            activePath: null,
            enteredStateAtMs: nowMs,
            attemptInPhase: nextAttempt,
            lastFailureCause: memory.userPolicy === 'relay-only' ? 'relay-failed' : 'ice-direct-failed',
          },
          'ICE_FAILED',
          {
            reconnectControlTransport: nextAttempt >= 1,
            restartStream: true,
            retryDelayMs: 250,
            reason: `手动模式 ${memory.userPolicy} 重试 #${nextAttempt}`,
          },
        );
      }

      if (memory.state === 'FALLBACK_RELAY') {
        const nextAttempt = memory.attemptInPhase + 1;
        if (nextAttempt >= NETWORK_ROUTE_CONSTANTS.RELAY_MAX_ATTEMPTS_BEFORE_EXHAUSTED) {
          return makePlan(
            memory,
            {
              ...memory,
              state: 'FAILED_EXHAUSTED',
              activePath: null,
              enteredStateAtMs: nowMs,
              attemptInPhase: 0,
              lastFailureCause: 'relay-failed',
              postSwitchGuard: null,
            },
            'ICE_FAILED',
            { reason: event.reason || '已穷尽直连与 Relay 中继路径' },
          );
        }
        return makePlan(
          memory,
          {
            ...memory,
            state: 'FALLBACK_RELAY',
            activePath: null,
            enteredStateAtMs: nowMs,
            attemptInPhase: nextAttempt,
            lastFailureCause: 'relay-failed',
          },
          'ICE_FAILED',
          {
            reconnectControlTransport: true,
            restartStream: true,
            retryDelayMs: 400,
            reason: `Relay 中继重连 #${nextAttempt}`,
          },
        );
      }

      // Auto mode in PROBING_DIRECT_FIRST / CONNECTED_DIRECT / DEGRADED_OBSERVING / POST_SWITCH_VERIFY:
      const nextAttempt = memory.attemptInPhase + 1;
      const candidateForGate: NetworkRouteMemory = {
        ...memory,
        state: 'PROBING_DIRECT_FIRST',
        attemptInPhase: nextAttempt,
      };
      const fallbackGate = isOpEnabled(
        enabledNetworkRouteOperations(candidateForGate, ctx),
        'autoFallbackToRelay',
      );
      if (fallbackGate.enabled) {
        return makePlan(
          memory,
          {
            ...memory,
            state: 'FALLBACK_RELAY',
            activePath: null,
            enteredStateAtMs: nowMs,
            attemptInPhase: 0,
            degradedStreak: 0,
            lastFailureCause: 'ice-direct-failed',
            postSwitchGuard: null,
          },
          'ICE_FAILED',
          {
            restartStream: true,
            retryDelayMs: 250,
            reason: `直连路径连续 ${nextAttempt} 次失败，降级为兜底 Relay（30s 后自动试探回切）`,
          },
        );
      }
      return makePlan(
        memory,
        {
          ...memory,
          state: 'PROBING_DIRECT_FIRST',
          activePath: null,
          enteredStateAtMs: nowMs,
          attemptInPhase: nextAttempt,
          degradedStreak: 0,
          lastFailureCause: 'ice-direct-failed',
          postSwitchGuard: null,
        },
        'ICE_FAILED',
        {
          reconnectControlTransport: nextAttempt === 1,
          restartStream: true,
          retryDelayMs: 250,
          watchdogTimeoutMs: nextAttempt >= 2 ? 8_000 : 6_000,
          reason: `直连/自动路径第 ${nextAttempt} 次重试（继续保留局域网与直连候选）`,
        },
      );
    }

    case 'TELEMETRY_SAMPLE': {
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

      // 1. POST_SWITCH_VERIFY: confirm upgrade or roll back to FALLBACK_RELAY
      if (memory.state === 'POST_SWITCH_VERIFY' && memory.postSwitchGuard) {
        const verdict = evaluatePostSwitchHealth(memory.postSwitchGuard, liveHealth, 'direct-preferred');
        if (verdict.verdict === 'confirmed') {
          return makePlan(
            memory,
            {
              ...memory,
              state: 'CONNECTED_DIRECT',
              enteredStateAtMs: nowMs,
              postSwitchGuard: null,
              degradedStreak: 0,
              pathScores: nextScores,
            },
            'TELEMETRY_SAMPLE',
            { reason: '切后质量验证通过，稳定运行在直连通道' },
          );
        }
        if (verdict.verdict === 'rollback') {
          const rollbackGate = isOpEnabled(ops, 'rollbackSwitch');
          if (!rollbackGate.enabled) {
            return { ok: false, reason: rollbackGate.reason || 'rollback disabled' };
          }
          return makePlan(
            memory,
            {
              ...memory,
              state: 'FALLBACK_RELAY',
              activePath: null,
              enteredStateAtMs: nowMs,
              attemptInPhase: 0,
              degradedStreak: 0,
              postSwitchGuard: null,
              pathScores: nextScores,
              relayRecoveryCooldownUntilMs: nowMs + NETWORK_ROUTE_CONSTANTS.POST_SWITCH_ROLLBACK_COOLDOWN_MS,
            },
            'TELEMETRY_SAMPLE',
            {
              restartStream: true,
              reason: verdict.reason || '回切直连后质量更差，自动回滚至 Relay 并冷却 180s',
            },
          );
        }
        return makePlan(
          memory,
          {
            ...memory,
            postSwitchGuard: verdict.guard,
            pathScores: nextScores,
          },
          'TELEMETRY_SAMPLE',
          { reason: '切后质量观察中' },
        );
      }

      // 2. FALLBACK_RELAY: automatic 30s recovery probe back to direct/LAN
      const recoverGate = isOpEnabled(ops, 'autoRecoverToDirect');
      if (recoverGate.enabled) {
        return makePlan(
          memory,
          {
            ...memory,
            state: 'RECOVERY_PROBING',
            enteredStateAtMs: nowMs,
            attemptInPhase: 0,
            degradedStreak: 0,
            pathScores: nextScores,
            postSwitchGuard: createPostSwitchGuard({
              previousPathId: 'relay-only',
              previousScore: liveScore,
              previousLossPct: event.lossPct,
              newPathId: 'direct',
              nowMs,
            }),
          },
          'TELEMETRY_SAMPLE',
          {
            restartStream: true,
            reason: 'Relay 已运行满 30s，自动试探回切局域网/直连路径',
          },
        );
      }

      // 3. CONNECTED_DIRECT / DEGRADED_OBSERVING: sustained degradation check
      if (
        memory.userPolicy === 'auto'
        && (memory.state === 'CONNECTED_DIRECT' || memory.state === 'DEGRADED_OBSERVING')
      ) {
        const highRtt = typeof event.rttMs === 'number'
          && event.rttMs >= NETWORK_ROUTE_CONSTANTS.DEGRADED_RTT_FLOOR_MS;
        const isDegradedTick = event.routeDegraded && highRtt;
        const nextStreak = isDegradedTick ? memory.degradedStreak + 1 : 0;
        if (nextStreak === 0) {
          return makePlan(
            memory,
            {
              ...memory,
              state: 'CONNECTED_DIRECT',
              degradedStreak: 0,
              pathScores: nextScores,
            },
            'TELEMETRY_SAMPLE',
            { reason: '直连链路健康' },
          );
        }
        const observingMem: NetworkRouteMemory = {
          ...memory,
          state: 'DEGRADED_OBSERVING',
          degradedStreak: nextStreak,
          pathScores: nextScores,
        };
        const fallbackGate = isOpEnabled(
          enabledNetworkRouteOperations(observingMem, ctx),
          'autoFallbackToRelay',
        );
        if (fallbackGate.enabled) {
          return makePlan(
            memory,
            {
              ...observingMem,
              state: 'FALLBACK_RELAY',
              activePath: null,
              enteredStateAtMs: nowMs,
              attemptInPhase: 0,
              degradedStreak: 0,
              lastFailureCause: 'link-degraded',
              postSwitchGuard: null,
            },
            'TELEMETRY_SAMPLE',
            {
              restartStream: true,
              reason: `直连持续劣化（${nextStreak} 个样本，RTT ${Math.round(event.rttMs ?? 0)}ms），降级至 Relay`,
            },
          );
        }
        return makePlan(memory, observingMem, 'TELEMETRY_SAMPLE', {
          reason: `直连劣化观察中（${nextStreak}/${NETWORK_ROUTE_CONSTANTS.DEGRADED_STREAK_CONFIRM_THRESHOLD}）`,
        });
      }

      return makePlan(
        memory,
        {
          ...memory,
          pathScores: nextScores,
        },
        'TELEMETRY_SAMPLE',
        { reason: '更新链路遥测记忆' },
      );
    }
  }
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
export function selectBestRouteCandidate(
  memory: NetworkRouteMemory,
  candidates: readonly RouteCandidateInput[],
): RouteCandidateInput | null {
  const available = candidates.filter((c) => c.available);
  if (available.length === 0) return null;
  let best = available[0]!;
  let bestScore = -Infinity;
  for (const cand of available) {
    const hist = memory.pathScores[cand.kind];
    const rtt = cand.rttMs ?? hist?.ewmaRttMs ?? 30;
    const loss = cand.lossPct ?? hist?.ewmaLossPct ?? 0;
    const score = PATH_PRIORITY[cand.kind] - Math.min(40, rtt / 20) - Math.min(40, loss * 2);
    if (score > bestScore) {
      bestScore = score;
      best = cand;
    }
  }
  return best;
}
