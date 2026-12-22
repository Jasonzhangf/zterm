// @policy-table
/**
 * Thin IO shell for the multi-path periodic background prober.
 *
 * Every scoring / backoff / hysteresis / post-switch rollback decision lives in
 * the pure Rust circuit module `rust/crates/zterm-network/src/path_prober.rs`
 * (`net.prober.*`) and is executed synchronously through the zero-import
 * `network_wasm` runtime. This file only schedules timers, runs probes and
 * marshals JSON — there is no JavaScript policy fallback.
 */

import { evalNetworkWasm } from '../../remote-window/zterm-network-wasm';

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

type WasmSelectionResult = Omit<MultiPathSelectionResult, 'bestHealth'>;

export function createInitialPathHealth(candidate: MachinePathCandidate): MachinePathHealth {
  return evalNetworkWasm<{ candidate: MachinePathCandidate }, MachinePathHealth>(
    'prober_initial_health',
    { candidate },
  );
}

export function isPathDueForProbe(health: MachinePathHealth, nowMs: number, force = false): boolean {
  return evalNetworkWasm<{ health: MachinePathHealth; nowMs: number; force: boolean }, boolean>(
    'prober_is_due',
    { health, nowMs, force },
  );
}

export function recordMultiPathProbeResult(
  prev: MachinePathHealth,
  outcome: MultiPathProbeOutcome,
  nowMs: number,
): MachinePathHealth {
  return evalNetworkWasm<
    { prev: MachinePathHealth; outcome: MultiPathProbeOutcome; nowMs: number },
    MachinePathHealth
  >('prober_record_result', { prev, outcome, nowMs });
}

/**
 * Reuse live active-path telemetry directly (zero extra probe traffic on the active link).
 */
export function recordActivePathTelemetry(
  prev: MachinePathHealth,
  telemetry: { rttMs?: number | null; bandwidthBps?: number | null; lossPct?: number | null },
  nowMs: number,
): MachinePathHealth {
  return evalNetworkWasm<
    {
      prev: MachinePathHealth;
      telemetry: { rttMs?: number | null; bandwidthBps?: number | null; lossPct?: number | null };
      nowMs: number;
    },
    MachinePathHealth
  >('prober_record_telemetry', { prev, telemetry, nowMs });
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
  return evalNetworkWasm<{ prev: MachinePathHealth; nowMs: number; reason: string }, MachinePathHealth>(
    'prober_rollback_penalty',
    { prev, nowMs, reason },
  );
}

export function computeHistoricalSuccessRate(health: MachinePathHealth): number {
  return evalNetworkWasm<MachinePathHealth, number>('prober_historical_success_rate', health);
}

/**
 * Composite real quality score (0..100+):
 * static preference + measured bandwidth + EWMA RTT + rolling historical reliability - loss penalty.
 */
export function computePathQualityScore(
  health: MachinePathHealth,
  policy: MultiPathSwitchPolicy = 'direct-preferred',
): number {
  return evalNetworkWasm<{ health: MachinePathHealth; policy: MultiPathSwitchPolicy }, number>(
    'prober_quality_score',
    { health, policy },
  );
}

export function selectBestHealthyPath(
  table: ReadonlyArray<MachinePathHealth>,
  currentPathId: string | null,
  policy: MultiPathSwitchPolicy = 'direct-preferred',
): MultiPathSelectionResult {
  const result = evalNetworkWasm<
    { table: ReadonlyArray<MachinePathHealth>; currentPathId: string | null; policy: MultiPathSwitchPolicy },
    WasmSelectionResult
  >('prober_select_path', { table, currentPathId, policy });
  const bestHealth =
    result.recommendedPathId === null
      ? null
      : table.find((health) => health.candidate.id === result.recommendedPathId) ?? null;
  return { ...result, bestHealth };
}

export function createPostSwitchGuard(options: {
  previousPathId: string;
  previousScore: number;
  previousLossPct: number;
  newPathId: string;
  nowMs: number;
}): PostSwitchGuardState {
  return evalNetworkWasm<typeof options, PostSwitchGuardState>('prober_create_guard', options);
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
  return evalNetworkWasm<
    { guard: PostSwitchGuardState; newHealth: MachinePathHealth; policy: MultiPathSwitchPolicy },
    PostSwitchVerdict
  >('prober_evaluate_post_switch', { guard, newHealth, policy });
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
return (stopped) ? (() => { return; })() : (() => {
((timer !== null) ? (() => {
      clearInterval(timer);
      timer = null;
    })() : undefined);
timer = setInterval(() => {
      void probeOnce(false);
    }, currentIntervalMs());
})();
};

  const probeOnce = async (force = false) => {
return (stopped || running) ? (() => { return table; })() : (async () => {
running = true;
try {
      const nowMs = Date.now();
      const activeId = options.getCurrentPathId?.() ?? null;
      const intervalMs = currentIntervalMs();
      const nextTable = await Promise.all(
        table.map(async (entry) => {
const shouldProbe = evalNetworkWasm<
            {
              entry: MachinePathHealth;
              activePathId: string | null;
              force: boolean;
              nowMs: number;
              intervalMs: number;
            },
            boolean
          >('prober_should_probe', { entry, activePathId: activeId, force, nowMs, intervalMs });
return (!shouldProbe) ? (() => {
            return entry;
          })() : (async () => {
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
})();
}),
      );
      table = nextTable;
      const selection = selectBestHealthyPath(table, activeId, policy);
      options.onTableUpdate?.(table, selection);
      return table;
    } finally {
      running = false;
    }
})();
};

  return {
    start() {
return (stopped || timer !== null) ? (() => { return; })() : (() => {
void probeOnce(true);
reschedule();
})();
},
    setConnected(nextConnected: boolean) {
return (connected === nextConnected) ? (() => { return; })() : (() => {
connected = nextConnected;
((timer !== null) ? (() => {
        reschedule();
      })() : undefined);
})();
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
      ((timer !== null) ? (() => {
        clearInterval(timer);
        timer = null;
      })() : undefined);
    },
    probeOnce,
    getTable(): MachinePathHealth[] {
      return table;
    },
  };
}
