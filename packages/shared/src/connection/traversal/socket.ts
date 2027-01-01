// @policy-pep: traversal orchestration/effects only; route choice comes from route-selector + TRAVERSAL_* chips.
import type {
  AttemptId,
  AttemptFailure,
  BridgeSocketCloseLike,
  BridgeSocketMessageLike,
  BridgeTransportSocket,
  InitialAttemptControl,
  InitialAttemptPort,
  TraversalAttemptDiagnostic,
  TraversalDiagnostics,
  TraversalPlanCandidate,
  TraversalPlatform,
  TraversalResolvedPath,
  TraversalResolvedRelayTransport,
  TraversalSelectedIcePairDiagnostic,
  TraversalSettingsSource,
  TraversalTargetSource,
  TraversalTimerHandle,
} from './types';
import { buildTraversalPlanCached } from './config.ts';
import { selectBestTraversalRoute } from './route-selector.ts';
import {
  defaultTraversalRouteHealthCache,
  TraversalRouteHealthCache,
  type TraversalRouteHealthScope,
} from './route-health-cache.ts';
import {
  CONNECTING,
  OPEN,
  CLOSED,
  DIRECT_FIRST_STAGGER_WINDOW_MS,
  OPEN_CONFIRMATION_TIMEOUT_MS,
  TAILSCALE_LIVENESS_PROBE_TIMEOUT_MS,
  buildInitialRtcAttemptCandidate,
  classifyInitialFailure,
  computeTraversalReconnectDelay,
  describeInitialFailure,
  resolveCandidateTimeoutMs,
  type Backend,
} from './socket-helpers';
import { probeTailscaleEndpointLiveness } from './tailscale-liveness';
import { WebRtcBackend, WebSocketBackend } from './socket-backends';
import { monitorStandbyMux } from './standby-mux';
import { buildTerminalMuxHello, parseTerminalMuxServerFrame } from '../protocol';
import {
  TRAVERSAL_CANDIDATE_BATCH_PLAN_CHIPS,
  TRAVERSAL_CANDIDATE_BATCH_PLAN_TABLE,
  TRAVERSAL_INITIAL_CONTROL_GATE_CHIPS,
  TRAVERSAL_INITIAL_CONTROL_GATE_TABLE,
  TRAVERSAL_INITIAL_EVENT_ROUTE_CHIPS,
  TRAVERSAL_INITIAL_EVENT_ROUTE_TABLE,
  TRAVERSAL_INITIAL_FAILURE_FALLBACK_CHIPS,
  TRAVERSAL_INITIAL_FAILURE_FALLBACK_TABLE,
  TRAVERSAL_RACE_FALLBACK_GATE_CHIPS,
  TRAVERSAL_RACE_FALLBACK_GATE_TABLE,
  TRAVERSAL_STANDARD_CLOSE_ROUTE_CHIPS,
  TRAVERSAL_STANDARD_CLOSE_TABLE,
  TRAVERSAL_STANDARD_MESSAGE_ROUTE_CHIPS,
  TRAVERSAL_STANDARD_MESSAGE_ROUTE_TABLE,
  TRAVERSAL_STANDARD_OPEN_ROUTE_CHIPS,
  TRAVERSAL_STANDARD_OPEN_TABLE,
  TRAVERSAL_STANDBY_CONTROL_GATE_CHIPS,
  TRAVERSAL_STANDBY_CONTROL_GATE_TABLE,
} from './traversal-socket-chips';
export { classifyInitialFailure };
interface TraversalSocketCommonOptions {
  platform: TraversalPlatform;
  overrideUrl?: string;
  routeHealthCache?: Pick<TraversalRouteHealthCache, 'get' | 'recordSuccess' | 'recordFailure'>;
  routeHealthScope?: TraversalRouteHealthScope;
  autoReconnect?: boolean;
  requireOpenConfirmation?: boolean;
  monitorStandby?: boolean;
  onConnectionLifetime?: (owner: object, required: boolean) => void;
  networkKind?: 'wifi' | 'ethernet' | 'cellular' | 'unknown';
}
export type TraversalSocketOptions =
  | (TraversalSocketCommonOptions & {
      candidateScope?: 'mode-default';
      initialAttemptPort?: never;
    })
  | (TraversalSocketCommonOptions & {
      candidateScope: 'bound-initial';
      initialAttemptPort: InitialAttemptPort;
    });
export class TraversalSocket implements BridgeTransportSocket, InitialAttemptControl {
  public onopen: ((event?: Event) => void) | null = null;
  public onmessage: ((event: BridgeSocketMessageLike) => void) | null = null;
  public onerror: ((event?: Event) => void) | null = null;
  public onclose: ((event?: BridgeSocketCloseLike) => void) | null = null;
  private readonly diagnostics: TraversalDiagnostics;
  private readonly candidates: TraversalPlanCandidate[];
  private readonly standbyHostId?: string;
  private readonly onConnectionLifetime?: TraversalSocketCommonOptions['onConnectionLifetime'];
  private standby?: ReturnType<typeof monitorStandbyMux>;
  private raceHello?: string;
  private readonly traversalPathPriority: TraversalPlanCandidate['path'][];
  private backend: Backend | null = null;
  private activeAttempt: TraversalAttemptDiagnostic | null = null;
  private activeCandidate: TraversalPlanCandidate | null = null;
  private attemptedCandidateKeys = new Set<string>();
  private closedByClient = false;
  private reconnectAttempt = 0;
  private reconnectTimer: TraversalTimerHandle | null = null;
  private readonly platform: TraversalPlatform;
  private readonly routeHealthCache: Pick<TraversalRouteHealthCache, 'get' | 'recordSuccess' | 'recordFailure'>;
  private readonly routeHealthScope: TraversalRouteHealthScope;

  private readonly networkKind?: 'wifi' | 'ethernet' | 'cellular' | 'unknown';

  private readonly autoReconnect: boolean;
  private readonly requireOpenConfirmation: boolean;
  private readonly boundInitial: boolean;
  private readonly initialAttemptPort: InitialAttemptPort | null;
  private initialAttemptControl: {
    send: (id: number, data: string | ArrayBuffer) => boolean;
    confirm: (id: number) => boolean;
    fail: (id: number, failure: AttemptFailure) => boolean;
    cancel: () => void;
  } | null = null;
  private initialAttemptSequence = 0;
  private initialTerminalSent = false;
  private lastInitialFailure: AttemptFailure | null = null;
  private lastInitialAttemptId: number | undefined;
  private cancelActiveBatch: ((code?: number, reason?: string) => void) | null = null;
  private flushOpenedFallbacksForRace: (() => void) | null = null;
  private standardRace: {
    attempts: {
      candidate: TraversalPlanCandidate;
      record: TraversalAttemptDiagnostic;
      backend: Backend;
      deferredWs?: boolean;
      settled: boolean;
      advanced: boolean;
      timer: TraversalTimerHandle | null;
      startedAt: number;
      pathDiagnostic?: Pick<TraversalDiagnostics, 'resolvedPath' | 'resolvedRelayTransport' | 'selectedIcePair'>;
    }[];
    staggerTimers: TraversalTimerHandle[];
    openedFallbacks: {
      candidate: TraversalPlanCandidate;
      record: TraversalAttemptDiagnostic;
      backend: Backend;
      settled: boolean;
      advanced: boolean;
      timer: TraversalTimerHandle | null;
      startedAt: number;
      pathDiagnostic?: Pick<TraversalDiagnostics, 'resolvedPath' | 'resolvedRelayTransport' | 'selectedIcePair'>;
    }[];
    provisionalAttempt: {
      candidate: TraversalPlanCandidate;
      record: TraversalAttemptDiagnostic;
      backend: Backend;
      settled: boolean;
      advanced: boolean;
      timer: TraversalTimerHandle | null;
      startedAt: number;
      pathDiagnostic?: Pick<TraversalDiagnostics, 'resolvedPath' | 'resolvedRelayTransport' | 'selectedIcePair'>;
    } | null;
    winnerSettled: boolean;
    cancelled: boolean;
    cancelBatch: (code?: number, reason?: string) => void;
    flushOpenedFallbacks: () => void;
  } | null = null;
  private pendingConfirmationTimer: TraversalTimerHandle | null = null;
  private pendingSettle: (() => void) | null = null;
  public constructor(
    target: TraversalTargetSource,
    settings: TraversalSettingsSource,
    options: TraversalSocketOptions,
  ) {
    this.platform = options.platform;
    const candidateScope = options.candidateScope || 'mode-default';
    this.boundInitial = candidateScope === 'bound-initial';
    if (this.boundInitial && !options.initialAttemptPort) throw new Error('bound-initial requires an initial attempt port');
    this.initialAttemptPort = this.boundInitial ? options.initialAttemptPort ?? null : null;
    const plan = buildTraversalPlanCached(
      target,
      settings,
      options.overrideUrl,
      candidateScope,
    );
    this.candidates = plan.candidates;
    if (options.monitorStandby && options.requireOpenConfirmation && !this.boundInitial) this.standbyHostId = target.daemonHostId?.trim();
    this.traversalPathPriority = plan.candidates
      .map((candidate) => candidate.path)
      .filter((path, index, paths) => paths.indexOf(path) === index);
    this.routeHealthCache = options.routeHealthCache || defaultTraversalRouteHealthCache;
    this.routeHealthScope = options.routeHealthScope || {
      accountId: settings.traversalRelay?.userId,
      daemonHostId: target.relayHostId || target.daemonHostId,
    };
    const detectedConnType = typeof navigator !== 'undefined'
      ? (navigator as { connection?: { type?: string } }).connection?.type
      : undefined;
    this.networkKind = options.networkKind ?? (detectedConnType === 'cellular' ? 'cellular' : undefined);
    this.autoReconnect = !this.boundInitial && options.autoReconnect === true;
    this.requireOpenConfirmation = options.requireOpenConfirmation === true;
    this.diagnostics = {
      mode: plan.mode,
      stage: 'connecting',
      attempts: [],
    };
    this.onConnectionLifetime = options.onConnectionLifetime;
    this.onConnectionLifetime?.(this, true);
    queueMicrotask(() => this.connectNext());
  }
  public get readyState() {
    return this.backend?.readyState ?? (this.closedByClient ? CLOSED : CONNECTING);
  }
  public get bufferedAmount() {
    return Math.max(0, Math.floor(this.backend?.bufferedAmount || 0));
  }
  public bufferedAmountForLane(lane: 'control' | 'bulk') {
    if (this.backend?.bufferedAmountForLane) return Math.max(0, Math.floor(this.backend.bufferedAmountForLane(lane) || 0));
    return this.bufferedAmount;
  }
  public getDiagnostics() {
    return {
      ...this.diagnostics,
      ...(this.standby ? { standby: this.standby.snapshot() } : {}),
      attempts: [...this.diagnostics.attempts],
    };
  }
  private candidateKey(candidate: TraversalPlanCandidate) {
    return candidate.id || `${candidate.path}:${candidate.endpoint}`;
  }
  private isAuthFailure(reason?: string) {
    return /auth|unauthorized|401|403|token/i.test(reason || '');
  }
  private markAttempt(
    candidate: TraversalPlanCandidate,
    stage: TraversalAttemptDiagnostic['stage'],
    ok: boolean,
    reason?: string,
    rttMs?: number,
    score?: number,
    record?: TraversalAttemptDiagnostic,
  ) {
    const target = record ?? this.activeAttempt;
    if (target) {
      target.stage = stage;
      target.ok = ok;
      target.reason = reason;
      target.rttMs = rttMs ?? target.rttMs;
      target.score = score ?? target.score;
      return;
    }
    const attempt: TraversalAttemptDiagnostic = {
      kind: candidate.kind,
      path: candidate.path,
      endpoint: candidate.endpoint,
      candidateId: candidate.id,
      ok,
      stage,
      reason,
      rttMs,
      score,
    };
    this.diagnostics.attempts.push(attempt);
    this.activeAttempt = attempt;
  }
  private finishFailure(reason: string) {
    if (!this.autoReconnect) this.onConnectionLifetime?.(this, false);
    this.diagnostics.stage = 'error';
    this.diagnostics.reason = reason;
    this.onclose?.({ code: 1006, reason });
    if (this.autoReconnect && !this.closedByClient) this.scheduleReconnect(reason);
  }
  private clearReconnectTimer() {
    if (this.reconnectTimer === null) return;
    this.platform.timers.clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }
  private scheduleReconnect(reason: string) {
    if (this.closedByClient || this.reconnectTimer !== null) return;
    this.diagnostics.stage = 'connecting';
    this.diagnostics.reason = reason;
    const delay = computeTraversalReconnectDelay(this.reconnectAttempt);
    this.reconnectAttempt += 1;
    this.reconnectTimer = this.platform.timers.setTimeout(() => {
      this.reconnectTimer = null;
      if (this.closedByClient) return;
      this.attemptedCandidateKeys.clear();
      this.connectNext();
    }, delay);
  }
  private emitInitialTerminal(failure: AttemptFailure, attemptId?: number) {
    if (!this.boundInitial || this.initialTerminalSent || this.closedByClient || !this.initialAttemptPort) return;
    this.initialTerminalSent = true;
    this.diagnostics.stage = 'error';
    this.diagnostics.reason = describeInitialFailure(failure);
    this.initialAttemptPort.onEvent({
      type: 'terminal',
      ...(attemptId === undefined ? {} : { attemptId }),
      failure,
    });
  }
  private clearStandardStaggerTimers(race: NonNullable<TraversalSocket['standardRace']>) {
    while (race.staggerTimers.length > 0) {
      const timer = race.staggerTimers.pop()!;
      this.platform.timers.clearTimeout(timer);
    }
  }
  private connectNext() {
    if (this.closedByClient || this.initialTerminalSent) return;
    const remainingCandidates = this.candidates.filter((item) => !this.attemptedCandidateKeys.has(this.candidateKey(item)));
    const selection = selectBestTraversalRoute({
      candidates: remainingCandidates,
      healthCache: this.routeHealthCache,
      scope: this.routeHealthScope,
      traversalPathPriority: this.traversalPathPriority,
      networkKind: this.networkKind,
    });
    const batchPlan = TRAVERSAL_CANDIDATE_BATCH_PLAN_CHIPS.run(TRAVERSAL_CANDIDATE_BATCH_PLAN_TABLE, {
      selected: selection.selected,
      diagnostics: selection.diagnostics,
      remainingCandidates,
      hasStandbyHostId: Boolean(this.standbyHostId),
      boundInitial: this.boundInitial,
    });
    if (batchPlan.action === 'emit-initial-terminal') {
      const failure = this.lastInitialFailure || ({
        stage: 'connect',
        kind: 'unknown',
      } satisfies AttemptFailure);
      this.emitInitialTerminal(failure, this.lastInitialAttemptId);
      return;
    }
    if (batchPlan.action === 'finish-standard-failure') {
      if (this.standardRace && this.standardRace.attempts.some((item) => !item.settled && !item.advanced)) return;
      if (this.standardRace) {
        this.clearStandardStaggerTimers(this.standardRace);
        this.standardRace = null;
      }
      this.finishFailure(this.diagnostics.reason || 'No traversal path succeeded');
      return;
    }
    const { batch } = batchPlan;
    for (const item of batch) this.attemptedCandidateKeys.add(this.candidateKey(item));
    if (batchPlan.action === 'connect-initial-batch') {
      this.connectInitialBatch(batch, selection);
      return;
    }
    const existingRace = this.standardRace && !this.standardRace.winnerSettled && !this.standardRace.cancelled
      ? this.standardRace
      : null;
    if (!existingRace) {
      this.activeAttempt = null;
      this.raceHello = undefined;
      this.diagnostics.resolvedPath = undefined;
      this.diagnostics.resolvedEndpoint = undefined;
      this.diagnostics.resolvedRelayTransport = undefined;
      this.diagnostics.selectedIcePair = undefined;
    }
    const attempts: NonNullable<TraversalSocket['standardRace']>['attempts'] = batch.map((item) => {
      const diagnostic = selection.diagnostics.find((d) =>
        d.path === item.path && d.endpoint === item.endpoint && d.candidateId === item.id);
      const record: TraversalAttemptDiagnostic = {
        kind: item.kind,
        path: item.path,
        endpoint: item.endpoint,
        candidateId: item.id,
        ok: false,
        stage: 'connecting',
        score: diagnostic?.score,
      };
      this.diagnostics.attempts.push(record);
      this.activeAttempt = record;
      const deferTailscaleWs = item.kind === 'ws' && item.path === 'tailscale' && Boolean(this.platform.fetch);
      const placeholderBackend: Backend = {
        readyState: CONNECTING,
        bufferedAmount: 0,
        start: () => {},
        send: () => {},
        close: () => {},
      };
      return {
        candidate: item,
        record,
        backend: deferTailscaleWs
          ? placeholderBackend
          : (item.kind === 'ws'
              ? new WebSocketBackend(item, this.platform)
              : new WebRtcBackend(item, this.platform)),
        deferredWs: deferTailscaleWs,
        settled: false,
        advanced: false,
        timer: null,
        startedAt: 0,
      };
    });
    const releaseActiveBatch = (raceToRelease: NonNullable<TraversalSocket['standardRace']>) => {
      this.clearStandardStaggerTimers(raceToRelease);
      if (this.standardRace === raceToRelease) this.standardRace = null;
      if (this.cancelActiveBatch === raceToRelease.cancelBatch) this.cancelActiveBatch = null;
      if (this.flushOpenedFallbacksForRace === raceToRelease.flushOpenedFallbacks) this.flushOpenedFallbacksForRace = null;
    };
    let race: NonNullable<TraversalSocket['standardRace']>;
    if (existingRace) {
      race = existingRace;
    } else {
      const created: NonNullable<TraversalSocket['standardRace']> = {
        attempts: [],
        staggerTimers: [],
        openedFallbacks: [],
        provisionalAttempt: null,
        winnerSettled: false,
        cancelled: false,
        cancelBatch: (code?: number, reason?: string) => {
          created.cancelled = true;
          created.openedFallbacks.length = 0;
          created.provisionalAttempt = null;
          releaseActiveBatch(created);
          for (const attempt of created.attempts) {
            attempt.advanced = true;
            if (attempt.timer !== null) {
              this.platform.timers.clearTimeout(attempt.timer);
              attempt.timer = null;
            }
            try {
              attempt.backend.close(code, reason);
            } catch (error) {
              console.warn('[TraversalSocket] Failed to close cancelled backend:', error);
            }
          }
        },
        flushOpenedFallbacks: () => {
          const batchAction = TRAVERSAL_RACE_FALLBACK_GATE_CHIPS.run(TRAVERSAL_RACE_FALLBACK_GATE_TABLE, {
            phase: 'flush-batch',
            hasRaceHello: Boolean(this.raceHello),
            winnerSettled: created.winnerSettled,
            closedByClient: this.closedByClient,
            hasAttempt: true,
            attemptSettled: false,
            attemptAdvanced: false,
          });
          if (batchAction !== 'send-race-hello') return;
          const queued = created.openedFallbacks.splice(0);
          for (const fallback of queued) {
            const itemAction = TRAVERSAL_RACE_FALLBACK_GATE_CHIPS.run(TRAVERSAL_RACE_FALLBACK_GATE_TABLE, {
              phase: 'flush-item',
              hasRaceHello: Boolean(this.raceHello),
              winnerSettled: created.winnerSettled,
              closedByClient: this.closedByClient,
              hasAttempt: true,
              attemptSettled: fallback.settled,
              attemptAdvanced: fallback.advanced,
            });
            if (itemAction !== 'send-race-hello') continue;
            if (fallback.timer !== null) this.platform.timers.clearTimeout(fallback.timer);
            fallback.timer = this.platform.timers.setTimeout(() => {
              failAttempt(fallback, 'mux-ready confirmation timeout', 'error');
            }, OPEN_CONFIRMATION_TIMEOUT_MS);
            try {
              fallback.backend.send(this.raceHello!);
            } catch {
              failAttempt(fallback, 'mux-hello send failed', 'error');
            }
          }
        },
      };
      this.standardRace = created;
      this.cancelActiveBatch = created.cancelBatch;
      this.flushOpenedFallbacksForRace = created.flushOpenedFallbacks;
      race = created;
    }
    race.attempts.push(...attempts);
    const promoteOpenedCandidate = (candidate: (typeof attempts)[number], reason: string | undefined) => {
      race.provisionalAttempt = candidate;
      if (candidate.timer !== null) {
        this.platform.timers.clearTimeout(candidate.timer);
        candidate.timer = null;
      }
      this.backend = candidate.backend;
      this.activeCandidate = candidate.candidate;
      this.pendingSettle = () => settleWinner(candidate);
      this.pendingConfirmationTimer = this.platform.timers.setTimeout(() => {
        this.pendingConfirmationTimer = null;
        const failed = race.provisionalAttempt;
        this.pendingSettle = null;
        race.provisionalAttempt = null;
        const failAction = TRAVERSAL_RACE_FALLBACK_GATE_CHIPS.run(TRAVERSAL_RACE_FALLBACK_GATE_TABLE, {
          phase: 'confirm-timeout-fail',
          hasRaceHello: Boolean(this.raceHello),
          winnerSettled: race.winnerSettled,
          closedByClient: this.closedByClient,
          hasAttempt: Boolean(failed),
          attemptSettled: Boolean(failed?.settled),
          attemptAdvanced: Boolean(failed?.advanced),
        });
        if (failAction !== 'fail-timed-out-provisional' || !failed) return;
        failAttempt(failed, reason || 'mux-ready confirmation timeout', 'error');
        const next = race.openedFallbacks.shift();
        const promoteAction = TRAVERSAL_RACE_FALLBACK_GATE_CHIPS.run(TRAVERSAL_RACE_FALLBACK_GATE_TABLE, {
          phase: 'confirm-timeout-promote',
          hasRaceHello: Boolean(this.raceHello),
          winnerSettled: race.winnerSettled,
          closedByClient: this.closedByClient,
          hasAttempt: Boolean(next),
          attemptSettled: Boolean(next?.settled),
          attemptAdvanced: Boolean(next?.advanced),
        });
        if (promoteAction === 'promote-fallback' && next) {
          promoteOpenedCandidate(next, undefined);
          this.onopen?.();
        }
      }, OPEN_CONFIRMATION_TIMEOUT_MS);
    };
    const failAttempt = (attempt: (typeof attempts)[number], reason: string, stage: 'closed' | 'error') => {
      if (attempt.settled || attempt.advanced || this.closedByClient || race.cancelled) return;
      const fallbackIndex = race.openedFallbacks.indexOf(attempt);
      if (fallbackIndex >= 0) race.openedFallbacks.splice(fallbackIndex, 1);
      attempt.advanced = true;
      if (attempt.timer !== null) {
        this.platform.timers.clearTimeout(attempt.timer);
        attempt.timer = null;
      }
      this.diagnostics.reason = reason;
      this.markAttempt(attempt.candidate, stage, false, reason, undefined, attempt.record.score, attempt.record);
      this.routeHealthCache.recordFailure(this.routeHealthScope, attempt.candidate, reason, {
        authFailure: this.isAuthFailure(reason),
      });
      try {
        attempt.backend.close(4000, reason);
      } catch (error) {
        console.warn('[TraversalSocket] Failed to close failed backend:', error);
      }
      if (!race.winnerSettled && race.attempts.every((item) => item.settled || item.advanced)) {
        releaseActiveBatch(race);
        this.connectNext();
      }
    };
    const settleWinner = (attempt: (typeof attempts)[number]) => {
      if (race.winnerSettled || race.cancelled || attempt.settled || attempt.advanced || this.closedByClient) return;
      race.winnerSettled = true;
      attempt.settled = true;
      attempt.advanced = true;
      releaseActiveBatch(race);
      if (attempt.timer !== null) {
        this.platform.timers.clearTimeout(attempt.timer);
        attempt.timer = null;
      }
      for (const other of race.attempts) {
        if (other === attempt) continue;
        const wasAlreadyAdvanced = other.advanced;
        other.advanced = true;
        if (other.timer !== null) {
          this.platform.timers.clearTimeout(other.timer);
          other.timer = null;
        }
        try {
          other.backend.close(4000, 'superseded by faster candidate');
        } catch (error) {
          console.warn('[TraversalSocket] Failed to close superseded backend:', error);
        }
        if (!wasAlreadyAdvanced) this.markAttempt(other.candidate, 'skipped', false, 'superseded by faster candidate', undefined, other.record.score, other.record);
      }
      this.activeCandidate = attempt.candidate;
      this.backend = attempt.backend;
      this.clearReconnectTimer();
      this.reconnectAttempt = 0;
      const rttMs = Date.now() - attempt.startedAt;
      this.routeHealthCache.recordSuccess(this.routeHealthScope, attempt.candidate, rttMs);
      this.markAttempt(attempt.candidate, 'open', true, undefined, rttMs, attempt.record.score, attempt.record);
      this.diagnostics.stage = 'open';
      this.diagnostics.reason = undefined;
      this.diagnostics.resolvedPath = attempt.pathDiagnostic?.resolvedPath || attempt.candidate.path;
      this.diagnostics.resolvedRelayTransport = attempt.pathDiagnostic?.resolvedRelayTransport;
      this.diagnostics.selectedIcePair = attempt.pathDiagnostic?.selectedIcePair;
      this.diagnostics.resolvedEndpoint = attempt.candidate.endpoint;
      if (!this.requireOpenConfirmation) this.onopen?.();
    };
    for (const attempt of attempts) {
      attempt.startedAt = Date.now();
      const health = this.routeHealthCache.get(this.routeHealthScope, attempt.candidate);
      const timeoutMs = resolveCandidateTimeoutMs(attempt.candidate, health);
      attempt.timer = this.platform.timers.setTimeout(() => {
        failAttempt(attempt, `${attempt.candidate.kind} connect timeout`, 'error');
      }, timeoutMs);
      const startAttemptBackend = () => {
        if (attempt.settled || attempt.advanced || race.winnerSettled || race.cancelled || this.closedByClient) {
          return;
        }
        if (attempt.deferredWs && attempt.candidate.kind === 'ws') {
          attempt.deferredWs = false;
          attempt.backend = new WebSocketBackend(attempt.candidate, this.platform);
        }
        attempt.backend.start({
          onopen: () => {
            const openAction = TRAVERSAL_STANDARD_OPEN_ROUTE_CHIPS.run(TRAVERSAL_STANDARD_OPEN_TABLE, {
              isAdvanced: attempt.advanced,
              closedByClient: this.closedByClient,
              hasRaceHello: Boolean(this.raceHello),
              requireOpenConfirmation: this.requireOpenConfirmation,
              hasPendingSettle: this.pendingSettle !== null,
            });
            switch (openAction) {
              case 'ignore-inactive-open':
                return;
              case 'send-race-mux-hello': {
                if (attempt.timer !== null) this.platform.timers.clearTimeout(attempt.timer);
                attempt.timer = this.platform.timers.setTimeout(() => {
                  failAttempt(attempt, 'mux-ready confirmation timeout', 'error');
                }, OPEN_CONFIRMATION_TIMEOUT_MS);
                try {
                  attempt.backend.send(this.raceHello!);
                } catch {
                  failAttempt(attempt, 'mux-hello send failed', 'error');
                }
                return;
              }
              case 'settle-winner-immediately':
                settleWinner(attempt);
                return;
              case 'enqueue-opened-fallback': {
                if (attempt.timer !== null) {
                  this.platform.timers.clearTimeout(attempt.timer);
                  attempt.timer = null;
                }
                race.openedFallbacks.push(attempt);
                return;
              }
              case 'promote-provisional-and-notify':
                promoteOpenedCandidate(attempt, undefined);
                this.onopen?.();
                return;
            }
          },
          onmessage: (event) => {
            let isValidMuxReadyForStandby = false;
            if (this.raceHello && !attempt.settled && !(attempt.advanced && !attempt.settled) && !this.closedByClient) {
              const frame = typeof event.data === 'string' ? parseTerminalMuxServerFrame(event.data) : null;
              isValidMuxReadyForStandby = Boolean(
                frame
                && frame.type === 'mux-ready'
                && frame.payload.daemonHostId === this.standbyHostId,
              );
            }
            const messageAction = TRAVERSAL_STANDARD_MESSAGE_ROUTE_CHIPS.run(TRAVERSAL_STANDARD_MESSAGE_ROUTE_TABLE, {
              isAdvanced: attempt.advanced,
              isSettled: attempt.settled,
              closedByClient: this.closedByClient,
              hasRaceHello: Boolean(this.raceHello),
              isValidMuxReadyForStandby,
              requireOpenConfirmation: this.requireOpenConfirmation,
              isProvisionalAttempt: attempt === race.provisionalAttempt,
            });
            switch (messageAction) {
              case 'ignore':
                return;
              case 'fail-invalid-race-ready':
                failAttempt(attempt, 'invalid mux-ready or unexpected daemon', 'error');
                return;
              case 'promote-race-winner-and-forward':
                this.backend = attempt.backend;
                this.activeCandidate = attempt.candidate;
                race.provisionalAttempt = attempt;
                this.pendingSettle = () => settleWinner(attempt);
                this.onmessage?.(event);
                return;
              case 'forward':
                this.onmessage?.(event);
                return;
            }
          },
          onerror: (reason) => {
            if (attempt.advanced && !attempt.settled) return;
            this.diagnostics.reason = reason || `${attempt.candidate.kind} error`;
            this.markAttempt(attempt.candidate, 'error', false, this.diagnostics.reason, undefined, attempt.record.score, attempt.record);
            if (!attempt.settled) this.routeHealthCache.recordFailure(this.routeHealthScope, attempt.candidate, this.diagnostics.reason, {
                authFailure: this.isAuthFailure(this.diagnostics.reason),
              });
            if (attempt.settled) {
              this.diagnostics.stage = 'error';
              this.onerror?.();
            }
          },
          onfailure: () => {},
          onclose: (event) => {
            const closeAction = TRAVERSAL_STANDARD_CLOSE_ROUTE_CHIPS.run(TRAVERSAL_STANDARD_CLOSE_TABLE, {
              isAdvanced: attempt.advanced,
              isSettled: attempt.settled,
              closedByClient: this.closedByClient,
              autoReconnect: this.autoReconnect,
            });
            switch (closeAction) {
              case 'ignore-superseded-close':
                return;
              case 'fail-unsettled-attempt': {
                const reason = event?.reason || `${attempt.candidate.kind} closed`;
                failAttempt(attempt, reason, 'closed');
                return;
              }
              case 'record-disconnect-and-release':
              case 'record-disconnect-and-reconnect': {
                if (closeAction === 'record-disconnect-and-release') this.onConnectionLifetime?.(this, false);
                this.stopStandby();
                const reason = event?.reason || `${attempt.candidate.kind} closed`;
                this.markAttempt(attempt.candidate, 'closed', true, reason, undefined, attempt.record.score, attempt.record);
                this.routeHealthCache.recordFailure(this.routeHealthScope, attempt.candidate, reason, {
                  authFailure: this.isAuthFailure(reason),
                });
                this.diagnostics.stage = 'error';
                if (event?.reason) this.diagnostics.reason = event.reason;
                this.onclose?.(event);
                if (closeAction === 'record-disconnect-and-reconnect') this.scheduleReconnect(reason);
                return;
              }
              case 'emit-client-closed': {
                this.diagnostics.stage = 'closed';
                if (event?.reason) this.diagnostics.reason = event.reason;
                this.onclose?.(event);
                return;
              }
            }
          },
          onpath: (path, relayTransport, selectedIcePair) => {
            attempt.pathDiagnostic = { resolvedPath: path, resolvedRelayTransport: relayTransport, selectedIcePair };
            if ((this.standbyHostId && !attempt.settled) || (race.provisionalAttempt && attempt !== race.provisionalAttempt)) {
              return;
            }
            this.diagnostics.resolvedPath = path;
            this.diagnostics.resolvedRelayTransport = relayTransport;
            this.diagnostics.selectedIcePair = selectedIcePair;
          },
        });
      };
      if (attempt.candidate.kind === 'ws' && attempt.candidate.path === 'tailscale' && this.platform.fetch) {
        const probeFetch = this.platform.fetch;
        const probeUrl = attempt.candidate.url;
        const webrtcAvailable = this.candidates.some((item) => item.kind === 'rtc');
        void probeTailscaleEndpointLiveness(probeUrl, {
          timeoutMs: TAILSCALE_LIVENESS_PROBE_TIMEOUT_MS,
          fetchImpl: probeFetch,
          webrtcAvailable,
        }).then((verdict) => {
          if (attempt.settled || attempt.advanced || race.winnerSettled || race.cancelled || this.closedByClient) {
            return;
          }
          if (!verdict.tailscaleUsable) {
            failAttempt(attempt, 'tailscale liveness probe failed', 'error');
            return;
          }
          startAttemptBackend();
        });
      } else {
        startAttemptBackend();
      }
    }
    const hasUnattemptedCandidates = this.candidates.some(
      (item) => !this.attemptedCandidateKeys.has(this.candidateKey(item)),
    );
    if (
      !this.boundInitial
      && hasUnattemptedCandidates
      && !race.winnerSettled
      && !race.cancelled
      && !this.closedByClient
      && this.standardRace === race
    ) {
      const staggerTimer = this.platform.timers.setTimeout(() => {
        const index = race.staggerTimers.indexOf(staggerTimer);
        if (index >= 0) race.staggerTimers.splice(index, 1);
        if (
          race.winnerSettled
          || race.cancelled
          || this.closedByClient
          || this.standardRace !== race
        ) return;
        const stillHasUnattempted = this.candidates.some(
          (item) => !this.attemptedCandidateKeys.has(this.candidateKey(item)),
        );
        if (!stillHasUnattempted) return;
        this.connectNext();
      }, DIRECT_FIRST_STAGGER_WINDOW_MS);
      race.staggerTimers.push(staggerTimer);
    }
  }
  private connectInitialBatch(
    batch: TraversalPlanCandidate[],
    selection: ReturnType<typeof selectBestTraversalRoute>,
  ) {
    type InitialAttempt = {
      id: number;
      candidate: TraversalPlanCandidate;
      record: TraversalAttemptDiagnostic;
      backend: Backend;
      opened: boolean;
      settled: boolean;
      advanced: boolean;
      invalidated: boolean;
      timer: TraversalTimerHandle | null;
      startedAt: number;
      pathDiagnostic?: {
        path: TraversalResolvedPath;
        relayTransport?: TraversalResolvedRelayTransport;
        selectedIcePair?: TraversalSelectedIcePairDiagnostic;
      };
    };
    let transactionState: 'active' | 'committed' | 'closed' = 'active';
    let current: InitialAttempt | null = null;
    const openedFallbacks: InitialAttempt[] = [];
    this.activeAttempt = null;
    this.diagnostics.resolvedPath = undefined;
    this.diagnostics.resolvedEndpoint = undefined;
    this.diagnostics.resolvedRelayTransport = undefined;
    this.diagnostics.selectedIcePair = undefined;
    const attempts: InitialAttempt[] = batch.map((candidate) => {
      const attemptId: AttemptId = this.initialAttemptSequence + 1;
      this.initialAttemptSequence = attemptId;
      const diagnostic = selection.diagnostics.find((item) =>
        item.path === candidate.path
        && item.endpoint === candidate.endpoint
        && item.candidateId === candidate.id);
      const record: TraversalAttemptDiagnostic = {
        kind: candidate.kind,
        path: candidate.path,
        endpoint: candidate.endpoint,
        candidateId: candidate.id,
        ok: false,
        stage: 'connecting',
        score: diagnostic?.score,
      };
      this.diagnostics.attempts.push(record);
      this.activeAttempt = record;
      return {
        id: attemptId,
        candidate,
        record,
        backend: candidate.kind === 'ws'
          ? new WebSocketBackend(candidate, this.platform)
          : new WebRtcBackend(
            buildInitialRtcAttemptCandidate(candidate, attemptId),
            this.platform,
          ),
        opened: false,
        settled: false,
        advanced: false,
        invalidated: false,
        timer: null,
        startedAt: 0,
      };
    });
    const releaseActiveBatch = () => {
      if (this.cancelActiveBatch === cancelBatch) this.cancelActiveBatch = null;
    };
    const clearAttemptTimer = (attempt: InitialAttempt) => {
      if (attempt.timer === null) return;
      this.platform.timers.clearTimeout(attempt.timer);
      attempt.timer = null;
    };
    const clearConfirmationTimer = () => {
      if (this.pendingConfirmationTimer === null) return;
      this.platform.timers.clearTimeout(this.pendingConfirmationTimer);
      this.pendingConfirmationTimer = null;
    };
    const removeFallback = (attempt: InitialAttempt) => {
      const index = openedFallbacks.indexOf(attempt);
      if (index >= 0) openedFallbacks.splice(index, 1);
    };
    const closeAttempt = (attempt: InitialAttempt, reason: string) => {
      clearAttemptTimer(attempt);
      attempt.advanced = true;
      try {
        attempt.backend.close(4000, reason);
      } catch (error) {
        console.warn('[TraversalSocket] Failed to close initial attempt:', error);
      }
    };
    const notifyInvalidated = (
      attempt: InitialAttempt,
      reason: 'failure' | 'cancel' | 'superseded',
      failure?: AttemptFailure,
    ) => {
      if (attempt.invalidated) return;
      attempt.invalidated = true;
      this.initialAttemptPort?.onEvent({
        type: 'invalidated',
        attemptId: attempt.id,
        reason,
        ...(failure ? { failure } : {}),
      });
    };
    const invalidateCurrent = (
      reason: 'failure' | 'cancel',
      failure?: AttemptFailure,
    ) => {
      const invalidated = current;
      if (!invalidated) return;
      current = null;
      clearConfirmationTimer();
      if (this.backend === invalidated.backend) this.backend = null;
      if (this.activeCandidate === invalidated.candidate) this.activeCandidate = null;
      removeFallback(invalidated);
      clearAttemptTimer(invalidated);
      invalidated.advanced = true;
      notifyInvalidated(invalidated, reason, failure);
      try {
        invalidated.backend.close(4000, failure ? describeInitialFailure(failure) : reason);
      } catch (error) {
        console.warn('[TraversalSocket] Failed to close invalidated initial attempt:', error);
      }
    };
    const closeAllExcept = (winner: InitialAttempt | null) => {
      clearConfirmationTimer();
      for (const attempt of attempts) {
        if (attempt === winner) continue;
        removeFallback(attempt);
        closeAttempt(attempt, 'superseded by confirmed initial attempt');
      }
    };
    const applyAttemptPath = (attempt: InitialAttempt) => {
      this.diagnostics.resolvedPath =
        attempt.pathDiagnostic?.path || attempt.candidate.path;
      this.diagnostics.resolvedRelayTransport =
        attempt.pathDiagnostic?.relayTransport;
      this.diagnostics.selectedIcePair =
        attempt.pathDiagnostic?.selectedIcePair;
    };
    const promote = (attempt: InitialAttempt) => {
      if (
        transactionState !== 'active'
        || this.closedByClient
        || current !== null
        || attempt.settled
        || attempt.advanced
        || !attempt.opened
      ) return;
      removeFallback(attempt);
      clearAttemptTimer(attempt);
      current = attempt;
      this.backend = attempt.backend;
      this.activeCandidate = attempt.candidate;
      applyAttemptPath(attempt);
      this.pendingConfirmationTimer = this.platform.timers.setTimeout(() => {
        this.pendingConfirmationTimer = null;
        if (
          transactionState !== 'active'
          || this.closedByClient
          || current !== attempt
          || attempt.settled
        ) return;
        settleFailure(attempt, {
          stage: 'mux',
          kind: 'timeout',
          timer: 'confirmation',
        });
      }, OPEN_CONFIRMATION_TIMEOUT_MS);
      this.initialAttemptPort?.onEvent({
        type: 'begin',
        attemptId: attempt.id,
      });
    };
    const promoteNextOpenedFallback = () => {
      while (current === null && openedFallbacks.length > 0) {
        const next = openedFallbacks[0];
        if (!next || next.settled || next.advanced || !next.opened) {
          openedFallbacks.shift();
          continue;
        }
        promote(next);
        return;
      }
    };
    const finishTerminal = (attempt: InitialAttempt, failure: AttemptFailure) => {
      if (transactionState === 'closed' || this.initialTerminalSent || this.closedByClient) return;
      transactionState = 'closed';
      this.lastInitialFailure = failure;
      this.lastInitialAttemptId = attempt.id;
      if (current && current !== attempt) invalidateCurrent('failure');
      closeAllExcept(null);
      releaseActiveBatch();
      this.backend = null;
      this.activeCandidate = null;
      this.emitInitialTerminal(failure, attempt.id);
    };
    const advanceAfterFailure = () => {
      if (transactionState !== 'active' || this.closedByClient) return;
      if (current === null) promoteNextOpenedFallback();
      if (
        current === null
        && openedFallbacks.length === 0
        && attempts.every((attempt) => attempt.settled || attempt.advanced)
      ) {
        releaseActiveBatch();
        this.backend = null;
        this.activeCandidate = null;
        this.connectNext();
      }
    };
    const settleFailure = (attempt: InitialAttempt, failure: AttemptFailure) => {
      if (
        transactionState === 'closed'
        || this.closedByClient
        || attempt.settled
        || attempt.advanced
      ) return;
      attempt.settled = true;
      clearAttemptTimer(attempt);
      removeFallback(attempt);
      this.lastInitialFailure = failure;
      this.lastInitialAttemptId = attempt.id;
      const decision = classifyInitialFailure(failure);
      const settlement = TRAVERSAL_INITIAL_FAILURE_FALLBACK_CHIPS.run(TRAVERSAL_INITIAL_FAILURE_FALLBACK_TABLE, {
        candidateKind: attempt.candidate.kind,
        candidateUrl: attempt.candidate.kind === 'ws' ? attempt.candidate.url : '',
        failureAction: decision.action,
        failureCategory: decision.action === 'terminate' ? decision.category : undefined,
        hasRtcCandidateInPlan: this.candidates.some((candidate) => candidate.kind === 'rtc'),
      });
      const reason = describeInitialFailure(failure);
      this.diagnostics.reason = reason;
      this.markAttempt(
        attempt.candidate,
        'error',
        false,
        reason,
        undefined,
        attempt.record.score,
        attempt.record,
      );
      this.routeHealthCache.recordFailure(
        this.routeHealthScope,
        attempt.candidate,
        reason,
        {
          authFailure: settlement.recordAuthFailure,
        },
      );
      if (current === attempt) invalidateCurrent('failure', failure); else closeAttempt(attempt, reason);
      if (this.closedByClient || this.initialTerminalSent) return;
      if (settlement.action === 'terminate-initial-transaction') {
        finishTerminal(attempt, failure);
        return;
      }
      advanceAfterFailure();
    };
    const settleCommittedFailure = (attempt: InitialAttempt, failure: AttemptFailure) => {
      if (
        transactionState !== 'committed'
        || attempt !== current
        || this.closedByClient
        || this.initialTerminalSent
      ) return;
      const reason = describeInitialFailure(failure);
      this.diagnostics.reason = reason;
      this.markAttempt(
        attempt.candidate,
        'closed',
        true,
        reason,
        undefined,
        attempt.record.score,
        attempt.record,
      );
      const decision = classifyInitialFailure(failure);
      this.routeHealthCache.recordFailure(
        this.routeHealthScope,
        attempt.candidate,
        reason,
        {
          authFailure: decision.action === 'terminate' && decision.category === 'auth',
        },
      );
      finishTerminal(attempt, failure);
    };
    const cancelBatch = (_code?: number, reason?: string) => {
      if (transactionState === 'closed') return;
      transactionState = 'closed';
      clearConfirmationTimer();
      if (current) invalidateCurrent('cancel');
      for (const attempt of attempts) {
        removeFallback(attempt);
        closeAttempt(attempt, reason || 'initial attempt cancelled');
      }
      releaseActiveBatch();
      this.backend = null;
      this.activeCandidate = null;
      this.initialAttemptControl = null;
    };
    this.cancelActiveBatch = cancelBatch;
    const gateInitialOp = (id: number, requireOpened: boolean) =>
      TRAVERSAL_INITIAL_CONTROL_GATE_CHIPS.run(TRAVERSAL_INITIAL_CONTROL_GATE_TABLE, {
        transactionState,
        closedByClient: this.closedByClient,
        currentAttemptId: current?.id ?? null,
        requestedAttemptId: id,
        settled: Boolean(current?.settled),
        advanced: Boolean(current?.advanced),
        opened: Boolean(current?.opened),
        requireOpened,
      });
    this.initialAttemptControl = {
      send: (id, data) => {
        if (!gateInitialOp(id, false) || !current) return false;
        current.backend.send(data);
        return true;
      },
      confirm: (id) => {
        if (!gateInitialOp(id, true) || !current) return false;
        const winner = current;
        transactionState = 'committed';
        winner.settled = true;
        clearConfirmationTimer();
        this.pendingSettle = null;
        closeAllExcept(winner);
        releaseActiveBatch();
        this.initialAttemptControl = null;
        const rttMs = Date.now() - winner.startedAt;
        this.routeHealthCache.recordSuccess(this.routeHealthScope, winner.candidate, rttMs);
        this.markAttempt(winner.candidate, 'open', true, undefined, rttMs, winner.record.score, winner.record);
        this.diagnostics.stage = 'open';
        this.diagnostics.reason = undefined;
        this.diagnostics.resolvedPath = this.diagnostics.resolvedPath || winner.candidate.path;
        this.diagnostics.resolvedEndpoint = winner.candidate.endpoint;
        this.clearReconnectTimer();
        this.reconnectAttempt = 0;
        return true;
      },
      fail: (id, failure) => {
        if (!gateInitialOp(id, false) || !current) return false;
        settleFailure(current, failure);
        return true;
      },
      cancel: cancelBatch,
    };
    for (const attempt of attempts) {
      attempt.startedAt = Date.now();
      const health = this.routeHealthCache.get(this.routeHealthScope, attempt.candidate);
      const timeoutMs = resolveCandidateTimeoutMs(attempt.candidate, health);
      attempt.timer = this.platform.timers.setTimeout(() => {
        settleFailure(attempt, {
          stage: 'connect',
          kind: 'timeout',
          timer: 'connect',
        });
      }, timeoutMs);
      attempt.backend.start({
        onopen: () => {
          const action = TRAVERSAL_INITIAL_EVENT_ROUTE_CHIPS.run(TRAVERSAL_INITIAL_EVENT_ROUTE_TABLE, {
            eventKind: 'onopen',
            transactionState,
            closedByClient: this.closedByClient,
            hasCurrent: current !== null,
            isCurrent: attempt === current,
            settled: attempt.settled,
            advanced: attempt.advanced,
            invalidated: attempt.invalidated,
          });
          if (action === 'ignore') return;
          attempt.opened = true;
          clearAttemptTimer(attempt);
          if (action === 'enqueue-fallback') {
            openedFallbacks.push(attempt);
            return;
          }
          promote(attempt);
        },
        onmessage: (event) => {
          const action = TRAVERSAL_INITIAL_EVENT_ROUTE_CHIPS.run(TRAVERSAL_INITIAL_EVENT_ROUTE_TABLE, {
            eventKind: 'onmessage',
            transactionState,
            closedByClient: this.closedByClient,
            hasCurrent: current !== null,
            isCurrent: attempt === current,
            settled: attempt.settled,
            advanced: attempt.advanced,
            invalidated: attempt.invalidated,
          });
          if (action !== 'forward-message') return;
          this.initialAttemptPort?.onEvent({
            type: 'message',
            attemptId: attempt.id,
            data: event.data,
          });
        },
        onerror: () => {},
        onfailure: (failure) => {
          const action = TRAVERSAL_INITIAL_EVENT_ROUTE_CHIPS.run(TRAVERSAL_INITIAL_EVENT_ROUTE_TABLE, {
            eventKind: 'onfailure',
            transactionState,
            closedByClient: this.closedByClient,
            hasCurrent: current !== null,
            isCurrent: attempt === current,
            settled: attempt.settled,
            advanced: attempt.advanced,
            invalidated: attempt.invalidated,
          });
          if (action === 'settle-committed-failure') {
            settleCommittedFailure(attempt, failure);
            return;
          }
          settleFailure(attempt, failure);
        },
        onclose: (event) => {
          const action = TRAVERSAL_INITIAL_EVENT_ROUTE_CHIPS.run(TRAVERSAL_INITIAL_EVENT_ROUTE_TABLE, {
            eventKind: 'onclose',
            transactionState,
            closedByClient: this.closedByClient,
            hasCurrent: current !== null,
            isCurrent: attempt === current,
            settled: attempt.settled,
            advanced: attempt.advanced,
            invalidated: attempt.invalidated,
          });
          if (action === 'ignore') return;
          const reason = typeof event?.reason === 'string' ? event.reason : '';
          const isCommitted = action === 'settle-committed-failure';
          const failure: AttemptFailure = {
            stage: isCommitted || !attempt.opened ? 'connect' : 'mux',
            kind: 'ws-close',
            ...(typeof event?.code === 'number' ? { code: event.code } : {}),
            ...(reason ? { reason } : {}),
            cause: event,
          };
          if (isCommitted) {
            settleCommittedFailure(attempt, failure);
            return;
          }
          settleFailure(attempt, failure);
        },
        onpath: (path, relayTransport, selectedIcePair) => {
          const action = TRAVERSAL_INITIAL_EVENT_ROUTE_CHIPS.run(TRAVERSAL_INITIAL_EVENT_ROUTE_TABLE, {
            eventKind: 'onpath',
            transactionState,
            closedByClient: this.closedByClient,
            hasCurrent: current !== null,
            isCurrent: attempt === current,
            settled: attempt.settled,
            advanced: attempt.advanced,
            invalidated: attempt.invalidated,
          });
          if (action === 'ignore') return;
          attempt.pathDiagnostic = {
            path,
            relayTransport,
            selectedIcePair,
          };
          if (action === 'record-and-apply-path') applyAttemptPath(attempt);
        },
      });
    }
  }
  public sendForAttempt(id: number, data: string | ArrayBuffer) {
    if (!this.boundInitial || this.closedByClient || this.initialTerminalSent) return false;
    return this.initialAttemptControl?.send(id, data) || false;
  }
  public confirmAttempt(id: number) {
    if (!this.boundInitial || this.closedByClient || this.initialTerminalSent) return false;
    return this.initialAttemptControl?.confirm(id) || false;
  }
  public failAttempt(id: number, failure: AttemptFailure) {
    if (!this.boundInitial || this.closedByClient || this.initialTerminalSent) return false;
    return this.initialAttemptControl?.fail(id, failure) || false;
  }
  public send(data: string | ArrayBuffer, lane?: 'control' | 'bulk') {
    if (!this.backend || this.backend.readyState !== OPEN) throw new Error('Traversal socket is not open');
    this.backend.send(data, lane);
  }
  public enableBulkChannel(): boolean {
    if (!this.backend?.enableBulkChannel) return false;
    return this.backend.enableBulkChannel();
  }
  public raceMuxHello(sessionId: string, deviceId?: string) {
    const allowed = TRAVERSAL_STANDBY_CONTROL_GATE_CHIPS.run(TRAVERSAL_STANDBY_CONTROL_GATE_TABLE, {
      op: 'race-mux-hello',
      hasStandbyHostId: Boolean(this.standbyHostId),
      hasPendingSettle: this.pendingSettle !== null,
      isStageOpen: this.diagnostics.stage === 'open',
      closedByClient: this.closedByClient,
      hasStandbyRoutes: false,
    });
    if (!allowed) return false;
    this.raceHello = JSON.stringify(buildTerminalMuxHello(sessionId, deviceId));
    this.send(this.raceHello);
    this.flushOpenedFallbacksForRace?.();
    return true;
  }
  public probeStandbyPaths() {
    const allowed = TRAVERSAL_STANDBY_CONTROL_GATE_CHIPS.run(TRAVERSAL_STANDBY_CONTROL_GATE_TABLE, {
      op: 'probe-standby-paths',
      hasStandbyHostId: Boolean(this.standbyHostId),
      hasPendingSettle: this.pendingSettle !== null,
      isStageOpen: this.diagnostics.stage === 'open',
      closedByClient: this.closedByClient,
      hasStandbyRoutes: false,
    });
    if (!allowed) return false;
    this.standby?.probeNow();
    return true;
  }
  public confirmTransportReady() {
    if (this.boundInitial) return;
    if (this.pendingConfirmationTimer !== null) {
      this.platform.timers.clearTimeout(this.pendingConfirmationTimer);
      this.pendingConfirmationTimer = null;
    }
    const settle = this.pendingSettle;
    this.raceHello = undefined;
    this.pendingSettle = null;
    settle?.();
    const routes = this.standbyHostId
      ? this.candidates
        .filter((route) => route.kind === 'ws')
        .filter((route) => route.endpoint !== this.activeCandidate?.endpoint)
      : [];
    const startMonitor = TRAVERSAL_STANDBY_CONTROL_GATE_CHIPS.run(TRAVERSAL_STANDBY_CONTROL_GATE_TABLE, {
      op: 'start-standby-monitor',
      hasStandbyHostId: Boolean(this.standbyHostId),
      hasPendingSettle: Boolean(settle),
      isStageOpen: this.diagnostics.stage === 'open',
      closedByClient: this.closedByClient,
      hasStandbyRoutes: routes.length > 0,
    });
    if (startMonitor) this.standby = monitorStandbyMux(routes, this.platform, this.standbyHostId!);
  }
  private stopStandby() {
    this.standby?.stop();
    this.standby = undefined;
  }
  public close(code?: number, reason?: string) {
    this.onConnectionLifetime?.(this, false);
    this.stopStandby();
    this.closedByClient = true;
    this.clearReconnectTimer();
    if (this.pendingConfirmationTimer !== null) {
      this.platform.timers.clearTimeout(this.pendingConfirmationTimer);
      this.pendingConfirmationTimer = null;
    }
    this.pendingSettle = null;
    this.flushOpenedFallbacksForRace = null;
    this.diagnostics.stage = 'closed';
    this.cancelActiveBatch?.(code, reason);
    this.backend?.close(code, reason);
  }
  public reportFailure(reason: string, options?: { authFailure?: boolean }) {
    this.stopStandby();
    if (this.boundInitial) return;
    const message = reason.trim() || 'route failed';
    this.diagnostics.stage = 'error';
    this.diagnostics.reason = message;
    if (!this.activeCandidate) return;
    this.markAttempt(this.activeCandidate, 'error', false, message);
    this.routeHealthCache.recordFailure(this.routeHealthScope, this.activeCandidate, message, {
      authFailure: options?.authFailure === true || this.isAuthFailure(message),
    });
  }
}
