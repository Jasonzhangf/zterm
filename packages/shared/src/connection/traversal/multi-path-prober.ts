/**
 * Pure multi-path periodic background prober, quality-scored route selector,
 * fallback recovery (upgrade back), and post-switch verification with auto-rollback.
 *
 * Each target machine can have multiple identities / IPs / transport paths
 * (LAN, WebRTC UDP P2P, Tailscale, IPv4, IPv6, Relay):
 *  1. Active path reuses live telemetry (`recordActivePathTelemetry`) with zero extra probes.
 *  2. Standby paths are probed periodically in the background (low-frequency when idle,
 *     higher-frequency when connected) with exponential failure cooldown backoff.
 *  3. Route selection combines static preference (LAN > WebRTC P2P > Tailscale > Relay),
 *     real measured bandwidth, RTT, packet loss, and rolling historical performance.
 *  4. Fallback recovery upgrades back from Relay once a better path is proven stable.
 *  5. Post-switch verification monitors the new path after switching and automatically
 *     rolls back to the previous path if performance degrades.
 */

export type MachinePathKind = 'lan' | 'webrtc-p2p' | 'ipv4' | 'ipv6' | 'tailscale' | 'relay';

export type MultiPathSwitchPolicy = 'latency-first' | 'stability-first' | 'direct-preferred';

export interface MachinePathCandidate {
  id: string;
  kind: MachinePathKind;
  label: string;
  url: string;
}

export interface PathHistorySample {
  atMs: number;
  ok: boolean;
  rttMs: number | null;
  bandwidthBps: number | null;
  lossPct: number | null;
}

export interface MachinePathHealth {
  candidate: MachinePathCandidate;
  status: 'unknown' | 'healthy' | 'cooldown' | 'unreachable';
  ewmaRttMs: number | null;
  lastRttMs: number | null;
  measuredBandwidthBps: number | null;
  ewmaLossPct: number;
  consecutiveSuccesses: number;
  consecutiveFailures: number;
  cooldownUntilMs: number | null;
  lastCheckedAtMs: number | null;
  lastError: string | null;
  /** Rolling history window of recent probes/telemetry (up to 20 samples). */
  history: PathHistorySample[];
}

export interface MultiPathProbeOutcome {
  ok: boolean;
  rttMs: number | null;
  bandwidthBps?: number | null;
  lossPct?: number | null;
  error?: string | null;
}

export interface MultiPathSelectionResult {
  recommendedPathId: string | null;
  shouldSwitch: boolean;
  reason: string;
  bestHealth: MachinePathHealth | null;
  bestScore: number | null;
}

export interface PostSwitchGuardState {
  previousPathId: string;
  previousScore: number;
  previousLossPct: number;
  newPathId: string;
  switchedAtMs: number;
  postCleanSamples: number;
  postDegradedSamples: number;
}

export type PostSwitchVerdict =
  | { verdict: 'observing'; guard: PostSwitchGuardState }
  | { verdict: 'confirmed' }
  | { verdict: 'rollback'; rollbackToPathId: string; reason: string };

const BASE_FAILURE_COOLDOWN_MS = 10_000;
const MAX_FAILURE_COOLDOWN_MS = 120_000;
const ROLLBACK_PENALTY_COOLDOWN_MS = 60_000;
const MAX_HISTORY_SAMPLES = 20;
const SWITCH_MIN_CONSECUTIVE_SUCCESSES = 3;
const SWITCH_SCORE_HYSTERESIS = 8;

const STATIC_PREFERENCE_WEIGHT: Record<MachinePathKind, number> = {
  lan: 22,
  'webrtc-p2p': 18,
  ipv4: 14,
  ipv6: 13,
  tailscale: 10,
  relay: 0,
};

export function createInitialPathHealth(candidate: MachinePathCandidate): MachinePathHealth {
  return {
    candidate,
    status: 'unknown',
    ewmaRttMs: null,
    lastRttMs: null,
    measuredBandwidthBps: null,
    ewmaLossPct: 0,
    consecutiveSuccesses: 0,
    consecutiveFailures: 0,
    cooldownUntilMs: null,
    lastCheckedAtMs: null,
    lastError: null,
    history: [],
  };
}

export function isPathDueForProbe(health: MachinePathHealth, nowMs: number, force = false): boolean {
  if (force) return true;
  if (health.cooldownUntilMs !== null && nowMs < health.cooldownUntilMs) {
    return false;
  }
  return true;
}

export function recordMultiPathProbeResult(
  prev: MachinePathHealth,
  outcome: MultiPathProbeOutcome,
  nowMs: number,
): MachinePathHealth {
  const sampleRtt = typeof outcome.rttMs === 'number' && Number.isFinite(outcome.rttMs) && outcome.rttMs >= 0
    ? Math.round(outcome.rttMs)
    : null;
  const sampleBw = typeof outcome.bandwidthBps === 'number' && Number.isFinite(outcome.bandwidthBps) && outcome.bandwidthBps > 0
    ? Math.round(outcome.bandwidthBps)
    : null;
  const sampleLoss = typeof outcome.lossPct === 'number' && Number.isFinite(outcome.lossPct) && outcome.lossPct >= 0
    ? Number(outcome.lossPct.toFixed(2))
    : null;

  const history: PathHistorySample[] = [
    ...prev.history.slice(-(MAX_HISTORY_SAMPLES - 1)),
    { atMs: nowMs, ok: outcome.ok, rttMs: sampleRtt, bandwidthBps: sampleBw, lossPct: sampleLoss },
  ];

  if (outcome.ok) {
    const ewmaRttMs = sampleRtt === null
      ? prev.ewmaRttMs
      : prev.ewmaRttMs === null
        ? sampleRtt
        : Math.round(prev.ewmaRttMs * 0.7 + sampleRtt * 0.3);
    const measuredBandwidthBps = sampleBw === null
      ? prev.measuredBandwidthBps
      : prev.measuredBandwidthBps === null
        ? sampleBw
        : Math.round(prev.measuredBandwidthBps * 0.65 + sampleBw * 0.35);
    const ewmaLossPct = sampleLoss === null
      ? Number((prev.ewmaLossPct * 0.8).toFixed(2))
      : Number((prev.ewmaLossPct * 0.7 + sampleLoss * 0.3).toFixed(2));
    return {
      candidate: prev.candidate,
      status: 'healthy',
      ewmaRttMs,
      lastRttMs: sampleRtt ?? prev.lastRttMs,
      measuredBandwidthBps,
      ewmaLossPct,
      consecutiveSuccesses: prev.consecutiveSuccesses + 1,
      consecutiveFailures: 0,
      cooldownUntilMs: null,
      lastCheckedAtMs: nowMs,
      lastError: null,
      history,
    };
  }

  const failures = prev.consecutiveFailures + 1;
  const backoffMs = Math.min(
    MAX_FAILURE_COOLDOWN_MS,
    BASE_FAILURE_COOLDOWN_MS * Math.pow(2, Math.min(failures - 1, 5)),
  );
  return {
    candidate: prev.candidate,
    status: failures >= 3 ? 'unreachable' : 'cooldown',
    ewmaRttMs: prev.ewmaRttMs,
    lastRttMs: sampleRtt ?? prev.lastRttMs,
    measuredBandwidthBps: prev.measuredBandwidthBps,
    ewmaLossPct: Math.min(100, Number((prev.ewmaLossPct * 0.7 + 15).toFixed(2))),
    consecutiveSuccesses: 0,
    consecutiveFailures: failures,
    cooldownUntilMs: nowMs + backoffMs,
    lastCheckedAtMs: nowMs,
    lastError: outcome.error || 'probe failed',
    history,
  };
}

/**
 * Reuse live active-path telemetry directly (zero extra probe traffic on the active link).
 */
export function recordActivePathTelemetry(
  prev: MachinePathHealth,
  telemetry: { rttMs?: number | null; bandwidthBps?: number | null; lossPct?: number | null },
  nowMs: number,
): MachinePathHealth {
  return recordMultiPathProbeResult(
    prev,
    {
      ok: true,
      rttMs: telemetry.rttMs ?? null,
      bandwidthBps: telemetry.bandwidthBps ?? null,
      lossPct: telemetry.lossPct ?? 0,
    },
    nowMs,
  );
}

/**
 * Penalize a path after a post-switch rollback so it enters cooldown and does not
 * immediately trigger a ping-pong re-switch.
 */
export function applyPostSwitchRollbackPenalty(
  prev: MachinePathHealth,
  nowMs: number,
  reason: string,
): MachinePathHealth {
  return {
    ...prev,
    status: 'cooldown',
    consecutiveSuccesses: 0,
    consecutiveFailures: Math.max(2, prev.consecutiveFailures + 1),
    cooldownUntilMs: nowMs + ROLLBACK_PENALTY_COOLDOWN_MS,
    lastCheckedAtMs: nowMs,
    lastError: reason,
  };
}

export function computeHistoricalSuccessRate(health: MachinePathHealth): number {
  if (health.history.length === 0) {
    return health.status === 'healthy' ? 1 : 0;
  }
  const okCount = health.history.filter((s) => s.ok).length;
  return okCount / health.history.length;
}

/**
 * Composite real quality score (0..100+):
 * static preference + measured bandwidth + EWMA RTT + rolling historical reliability - loss penalty.
 */
export function computePathQualityScore(
  health: MachinePathHealth,
  policy: MultiPathSwitchPolicy = 'direct-preferred',
): number {
  if (health.status !== 'healthy') return -100;
  const prefBase = STATIC_PREFERENCE_WEIGHT[health.candidate.kind] ?? 0;
  const prefScore = policy === 'direct-preferred' ? prefBase : Math.round(prefBase * 0.45);
  const rtt = health.ewmaRttMs ?? health.lastRttMs ?? 120;
  const rttScore = Math.max(0, Math.min(20, Math.round(20 - rtt / 12.5)));
  const bwMbps = (health.measuredBandwidthBps ?? 6_000_000) / 1_000_000;
  const bwScore = Math.max(0, Math.min(35, Math.round((bwMbps / 25) * 35)));
  const histRate = computeHistoricalSuccessRate(health);
  const histWeight = policy === 'stability-first' ? 30 : 23;
  const histScore = Math.round(histRate * histWeight);
  const lossPenalty = Math.round((health.ewmaLossPct ?? 0) * 4.5);
  return prefScore + rttScore + bwScore + histScore - lossPenalty;
}

export function selectBestHealthyPath(
  table: ReadonlyArray<MachinePathHealth>,
  currentPathId: string | null,
  policy: MultiPathSwitchPolicy = 'direct-preferred',
): MultiPathSelectionResult {
  const healthy = table.filter((h) => h.status === 'healthy');
  if (healthy.length === 0) {
    return {
      recommendedPathId: null,
      shouldSwitch: false,
      reason: '当前没有实测健康的候选链路',
      bestHealth: null,
      bestScore: null,
    };
  }

  const scored = healthy
    .map((h) => ({ health: h, score: computePathQualityScore(h, policy) }))
    .sort((a, b) => b.score - a.score);
  const best = scored[0];

  if (!currentPathId) {
    return {
      recommendedPathId: best.health.candidate.id,
      shouldSwitch: true,
      reason: `选中最优健康链路 ${best.health.candidate.label} (评分 ${best.score} · ${best.health.ewmaRttMs ?? '--'}ms)`,
      bestHealth: best.health,
      bestScore: best.score,
    };
  }

  const current = table.find((h) => h.candidate.id === currentPathId) ?? null;
  if (!current || current.status !== 'healthy') {
    return {
      recommendedPathId: best.health.candidate.id,
      shouldSwitch: best.health.candidate.id !== currentPathId,
      reason: `当前链路不可用，切换至 ${best.health.candidate.label} (评分 ${best.score})`,
      bestHealth: best.health,
      bestScore: best.score,
    };
  }

  const currentScore = computePathQualityScore(current, policy);
  if (best.health.candidate.id === current.candidate.id) {
    return {
      recommendedPathId: current.candidate.id,
      shouldSwitch: false,
      reason: `保持当前最优链路 ${current.candidate.label} (评分 ${currentScore})`,
      bestHealth: current,
      bestScore: currentScore,
    };
  }

  // Hysteresis guard: require consecutive healthy probes before switching away from a healthy path.
  if (best.health.consecutiveSuccesses < SWITCH_MIN_CONSECUTIVE_SUCCESSES) {
    return {
      recommendedPathId: current.candidate.id,
      shouldSwitch: false,
      reason: `候选链路 ${best.health.candidate.label} 连续健康次数不足 (${best.health.consecutiveSuccesses}/${SWITCH_MIN_CONSECUTIVE_SUCCESSES})，暂保持当前链路`,
      bestHealth: current,
      bestScore: currentScore,
    };
  }

  const directUpgradeFromRelay = current.candidate.kind === 'relay'
    && best.health.candidate.kind !== 'relay'
    && best.score >= currentScore;

  if (directUpgradeFromRelay || best.score >= currentScore + SWITCH_SCORE_HYSTERESIS) {
    return {
      recommendedPathId: best.health.candidate.id,
      shouldSwitch: true,
      reason: directUpgradeFromRelay
        ? `直连/打洞链路 ${best.health.candidate.label} (评分 ${best.score}) 稳定恢复，从 Relay 回切`
        : `链路 ${best.health.candidate.label} (评分 ${best.score}) 综合质量明显优于当前 ${current.candidate.label} (评分 ${currentScore})，建议切换`,
      bestHealth: best.health,
      bestScore: best.score,
    };
  }

  return {
    recommendedPathId: current.candidate.id,
    shouldSwitch: false,
    reason: `当前链路 ${current.candidate.label} (评分 ${currentScore}) 仍稳定，无需频繁切换`,
    bestHealth: current,
    bestScore: currentScore,
  };
}

export function createPostSwitchGuard(options: {
  previousPathId: string;
  previousScore: number;
  previousLossPct: number;
  newPathId: string;
  nowMs: number;
}): PostSwitchGuardState {
  return {
    previousPathId: options.previousPathId,
    previousScore: options.previousScore,
    previousLossPct: options.previousLossPct,
    newPathId: options.newPathId,
    switchedAtMs: options.nowMs,
    postCleanSamples: 0,
    postDegradedSamples: 0,
  };
}

/**
 * Post-switch verification: if the newly selected path turns out worse than the
 * previous path (unhealthy, significantly higher loss, or much lower quality score),
 * immediately recommend rolling back to the previous path.
 */
export function evaluatePostSwitchHealth(
  guard: PostSwitchGuardState,
  newHealth: MachinePathHealth,
  policy: MultiPathSwitchPolicy = 'direct-preferred',
): PostSwitchVerdict {
  if (newHealth.status !== 'healthy') {
    return {
      verdict: 'rollback',
      rollbackToPathId: guard.previousPathId,
      reason: `切换至 ${newHealth.candidate.label} 后链路不可达，自动回滚至原链路`,
    };
  }
  const newScore = computePathQualityScore(newHealth, policy);
  const lossWorse = newHealth.ewmaLossPct >= 5 && newHealth.ewmaLossPct > guard.previousLossPct + 2.5;
  const scoreWorse = newScore < guard.previousScore - 10;

  if (lossWorse || scoreWorse) {
    const degraded = guard.postDegradedSamples + 1;
    if (degraded >= 2) {
      return {
        verdict: 'rollback',
        rollbackToPathId: guard.previousPathId,
        reason: `切换至 ${newHealth.candidate.label} 后质量变差 (评分 ${newScore} < 原评分 ${guard.previousScore}，丢包 ${newHealth.ewmaLossPct}%)，自动回滚`,
      };
    }
    return {
      verdict: 'observing',
      guard: { ...guard, postDegradedSamples: degraded, postCleanSamples: 0 },
    };
  }

  const clean = guard.postCleanSamples + 1;
  if (clean >= 3) {
    return { verdict: 'confirmed' };
  }
  return {
    verdict: 'observing',
    guard: { ...guard, postCleanSamples: clean, postDegradedSamples: 0 },
  };
}

export function createMultiPathBackgroundProber(options: {
  candidates: MachinePathCandidate[];
  probeCandidate: (candidate: MachinePathCandidate) => Promise<MultiPathProbeOutcome>;
  /** Low-frequency cadence while the app is open but not actively connected (default 30s). */
  idleIntervalMs?: number;
  /** Higher-frequency cadence while connected for dynamic path switching (default 8s). */
  connectedIntervalMs?: number;
  /** Initial connection state (default false -> idle low-frequency probing). */
  initialConnected?: boolean;
  policy?: MultiPathSwitchPolicy;
  getCurrentPathId?: () => string | null;
  onTableUpdate?: (table: MachinePathHealth[], selection: MultiPathSelectionResult) => void;
}) {
  let table: MachinePathHealth[] = options.candidates.map(createInitialPathHealth);
  let timer: ReturnType<typeof setInterval> | null = null;
  let stopped = false;
  let running = false;
  let connected = options.initialConnected === true;
  const policy = options.policy ?? 'direct-preferred';
  const idleIntervalMs = Math.max(5_000, options.idleIntervalMs ?? 30_000);
  const connectedIntervalMs = Math.max(2_000, options.connectedIntervalMs ?? 8_000);

  const currentIntervalMs = () => (connected ? connectedIntervalMs : idleIntervalMs);

  const reschedule = () => {
    if (stopped) return;
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
    timer = setInterval(() => {
      void probeOnce(false);
    }, currentIntervalMs());
  };

  const probeOnce = async (force = false) => {
    if (stopped || running) return table;
    running = true;
    try {
      const nowMs = Date.now();
      const activeId = options.getCurrentPathId?.() ?? null;
      const nextTable = await Promise.all(
        table.map(async (entry) => {
          // Skip extra probes on the active path when it already received recent live telemetry.
          if (
            !force
            && activeId === entry.candidate.id
            && entry.lastCheckedAtMs !== null
            && nowMs - entry.lastCheckedAtMs < currentIntervalMs()
          ) {
            return entry;
          }
          if (!isPathDueForProbe(entry, nowMs, force)) {
            return entry;
          }
          try {
            const outcome = await options.probeCandidate(entry.candidate);
            return recordMultiPathProbeResult(entry, outcome, Date.now());
          } catch (err) {
            return recordMultiPathProbeResult(
              entry,
              { ok: false, rttMs: null, error: err instanceof Error ? err.message : String(err) },
              Date.now(),
            );
          }
        }),
      );
      table = nextTable;
      const selection = selectBestHealthyPath(table, activeId, policy);
      options.onTableUpdate?.(table, selection);
      return table;
    } finally {
      running = false;
    }
  };

  return {
    start() {
      if (stopped || timer !== null) return;
      void probeOnce(true);
      reschedule();
    },
    setConnected(nextConnected: boolean) {
      if (connected === nextConnected) return;
      connected = nextConnected;
      if (timer !== null) {
        reschedule();
      }
    },
    updateActiveTelemetry(pathId: string, telemetry: { rttMs?: number | null; bandwidthBps?: number | null; lossPct?: number | null }) {
      const nowMs = Date.now();
      table = table.map((entry) =>
        entry.candidate.id === pathId ? recordActivePathTelemetry(entry, telemetry, nowMs) : entry,
      );
    },
    penalizeAfterRollback(pathId: string, reason: string) {
      const nowMs = Date.now();
      table = table.map((entry) =>
        entry.candidate.id === pathId ? applyPostSwitchRollbackPenalty(entry, nowMs, reason) : entry,
      );
    },
    getIntervalMs(): number {
      return currentIntervalMs();
    },
    stop() {
      stopped = true;
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    },
    probeOnce,
    getTable(): MachinePathHealth[] {
      return table;
    },
  };
}
