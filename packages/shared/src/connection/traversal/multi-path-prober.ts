/**
 * Pure multi-path periodic background prober and policy-driven route switcher.
 *
 * Each target machine can have multiple identities / IPs / transport paths
 * (LAN, Tailscale, IPv4, IPv6, Relay). This operator:
 *  1. Probes all eligible paths in parallel on a periodic schedule.
 *  2. Applies exponential cooldown backoff to unreachable paths so dead IPs
 *     (e.g. an out-of-network LAN IP like 192.168.0.3) are never hammered.
 *  3. Tracks EWMA RTT and consecutive healthy streaks per path.
 *  4. Recommends switching to a better path only when policy + hysteresis
 *     thresholds are met, preventing ping-pong oscillation.
 */

export type MachinePathKind = 'lan' | 'tailscale' | 'ipv4' | 'ipv6' | 'relay';

export type MultiPathSwitchPolicy = 'latency-first' | 'stability-first' | 'direct-preferred';

export interface MachinePathCandidate {
  id: string;
  kind: MachinePathKind;
  label: string;
  url: string;
}

export interface MachinePathHealth {
  candidate: MachinePathCandidate;
  status: 'unknown' | 'healthy' | 'cooldown' | 'unreachable';
  ewmaRttMs: number | null;
  lastRttMs: number | null;
  consecutiveSuccesses: number;
  consecutiveFailures: number;
  cooldownUntilMs: number | null;
  lastCheckedAtMs: number | null;
  lastError: string | null;
}

export interface MultiPathProbeOutcome {
  ok: boolean;
  rttMs: number | null;
  error?: string | null;
}

export interface MultiPathSelectionResult {
  recommendedPathId: string | null;
  shouldSwitch: boolean;
  reason: string;
  bestHealth: MachinePathHealth | null;
}

const BASE_FAILURE_COOLDOWN_MS = 10_000;
const MAX_FAILURE_COOLDOWN_MS = 120_000;
const SWITCH_MIN_CONSECUTIVE_SUCCESSES = 3;
const SWITCH_RTT_IMPROVEMENT_RATIO = 0.25;
const SWITCH_RTT_IMPROVEMENT_MIN_MS = 15;

export function createInitialPathHealth(candidate: MachinePathCandidate): MachinePathHealth {
  return {
    candidate,
    status: 'unknown',
    ewmaRttMs: null,
    lastRttMs: null,
    consecutiveSuccesses: 0,
    consecutiveFailures: 0,
    cooldownUntilMs: null,
    lastCheckedAtMs: null,
    lastError: null,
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
  if (outcome.ok) {
    const rtt = typeof outcome.rttMs === 'number' && Number.isFinite(outcome.rttMs) && outcome.rttMs >= 0
      ? Math.round(outcome.rttMs)
      : prev.lastRttMs;
    const ewmaRttMs = rtt === null
      ? prev.ewmaRttMs
      : prev.ewmaRttMs === null
        ? rtt
        : Math.round(prev.ewmaRttMs * 0.7 + rtt * 0.3);
    return {
      candidate: prev.candidate,
      status: 'healthy',
      ewmaRttMs,
      lastRttMs: rtt,
      consecutiveSuccesses: prev.consecutiveSuccesses + 1,
      consecutiveFailures: 0,
      cooldownUntilMs: null,
      lastCheckedAtMs: nowMs,
      lastError: null,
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
    lastRttMs: outcome.rttMs ?? prev.lastRttMs,
    consecutiveSuccesses: 0,
    consecutiveFailures: failures,
    cooldownUntilMs: nowMs + backoffMs,
    lastCheckedAtMs: nowMs,
    lastError: outcome.error || 'probe failed',
  };
}

function pathPolicyRank(health: MachinePathHealth, policy: MultiPathSwitchPolicy): number {
  const rtt = health.ewmaRttMs ?? health.lastRttMs ?? 500;
  const isDirect = health.candidate.kind !== 'relay';
  if (policy === 'direct-preferred') {
    const directBonus = isDirect ? 0 : 1_000;
    return directBonus + rtt;
  }
  if (policy === 'stability-first') {
    const stabilityBonus = Math.min(health.consecutiveSuccesses, 10) * 15;
    return rtt - stabilityBonus;
  }
  // latency-first
  return rtt;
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
    };
  }

  const sorted = [...healthy].sort((a, b) => pathPolicyRank(a, policy) - pathPolicyRank(b, policy));
  const best = sorted[0];

  if (!currentPathId) {
    return {
      recommendedPathId: best.candidate.id,
      shouldSwitch: true,
      reason: `选中健康链路 ${best.candidate.label} (${best.ewmaRttMs ?? '--'}ms)`,
      bestHealth: best,
    };
  }

  const current = table.find((h) => h.candidate.id === currentPathId) ?? null;
  if (!current || current.status !== 'healthy') {
    return {
      recommendedPathId: best.candidate.id,
      shouldSwitch: best.candidate.id !== currentPathId,
      reason: `当前链路不可用，切换至健康链路 ${best.candidate.label} (${best.ewmaRttMs ?? '--'}ms)`,
      bestHealth: best,
    };
  }

  if (best.candidate.id === current.candidate.id) {
    return {
      recommendedPathId: current.candidate.id,
      shouldSwitch: false,
      reason: `保持当前最优链路 ${current.candidate.label} (${current.ewmaRttMs ?? '--'}ms)`,
      bestHealth: current,
    };
  }

  // Hysteresis guard: only switch away from a healthy current path when the
  // challenger is proven stable and materially better.
  if (best.consecutiveSuccesses < SWITCH_MIN_CONSECUTIVE_SUCCESSES) {
    return {
      recommendedPathId: current.candidate.id,
      shouldSwitch: false,
      reason: `候选链路 ${best.candidate.label} 连续健康次数不足 (${best.consecutiveSuccesses}/${SWITCH_MIN_CONSECUTIVE_SUCCESSES})，暂保持当前链路`,
      bestHealth: current,
    };
  }

  const curRtt = current.ewmaRttMs ?? current.lastRttMs ?? 500;
  const bestRtt = best.ewmaRttMs ?? best.lastRttMs ?? 500;
  const rttGain = curRtt - bestRtt;
  const directUpgrade = policy === 'direct-preferred'
    && current.candidate.kind === 'relay'
    && best.candidate.kind !== 'relay';

  if (directUpgrade || (rttGain >= SWITCH_RTT_IMPROVEMENT_MIN_MS && rttGain >= curRtt * SWITCH_RTT_IMPROVEMENT_RATIO)) {
    return {
      recommendedPathId: best.candidate.id,
      shouldSwitch: true,
      reason: directUpgrade
        ? `直连链路 ${best.candidate.label} (${bestRtt}ms) 已稳定，从 Relay 平滑升级`
        : `链路 ${best.candidate.label} (${bestRtt}ms) 持续优于当前 ${current.candidate.label} (${curRtt}ms)，建议切换`,
      bestHealth: best,
    };
  }

  return {
    recommendedPathId: current.candidate.id,
    shouldSwitch: false,
    reason: `当前链路 ${current.candidate.label} (${curRtt}ms) 仍稳定，无需频繁切换`,
    bestHealth: current,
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
      const nextTable = await Promise.all(
        table.map(async (entry) => {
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
      const selection = selectBestHealthyPath(table, options.getCurrentPathId?.() ?? null, policy);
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
