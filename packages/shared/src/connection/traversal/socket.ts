// @policy-table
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
  OPEN_CONFIRMATION_TIMEOUT_MS,
  buildInitialRtcAttemptCandidate,
  classifyInitialFailure,
  computeTraversalReconnectDelay,
  describeInitialFailure,
  resolveCandidateTimeoutMs,
  type Backend,
} from './socket-helpers';
import { WebRtcBackend, WebSocketBackend } from './socket-backends';
import { monitorStandbyMux } from './standby-mux';
import { buildTerminalMuxHello, isTerminalMuxServerFrame } from '../protocol';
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
    ((this.boundInitial && !options.initialAttemptPort) ? (() => {
      throw new Error('bound-initial requires an initial attempt port');
    })() : undefined);
    this.initialAttemptPort = this.boundInitial ? options.initialAttemptPort ?? null : null;
    const plan = buildTraversalPlanCached(
      target,
      settings,
      options.overrideUrl,
      candidateScope,
    );
    this.candidates = plan.candidates;
    ((options.monitorStandby && options.requireOpenConfirmation && !this.boundInitial) ? (() => {
      this.standbyHostId = target.daemonHostId?.trim();
    })() : undefined);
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
return (this.backend?.bufferedAmountForLane) ? (() => {
      return Math.max(0, Math.floor(this.backend.bufferedAmountForLane(lane) || 0));
    })() : (() => {
return this.bufferedAmount;
})();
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
return (target) ? (() => {
      target.stage = stage;
      target.ok = ok;
      target.reason = reason;
      target.rttMs = rttMs ?? target.rttMs;
      target.score = score ?? target.score;
      return;
    })() : (() => {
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
})();
}
  private finishFailure(reason: string) {
    ((!this.autoReconnect) ? (() => { this.onConnectionLifetime?.(this, false); })() : undefined);
    this.diagnostics.stage = 'error';
    this.diagnostics.reason = reason;
    this.onclose?.({ code: 1006, reason });
    ((this.autoReconnect && !this.closedByClient) ? (() => {
      this.scheduleReconnect(reason);
    })() : undefined);
  }
  private clearReconnectTimer() {
return (this.reconnectTimer === null) ? (() => {
      return;
    })() : (() => {
this.platform.timers.clearTimeout(this.reconnectTimer);
this.reconnectTimer = null;
})();
}
  private scheduleReconnect(reason: string) {
return (this.closedByClient || this.reconnectTimer !== null) ? (() => {
      return;
    })() : (() => {
this.diagnostics.stage = 'connecting';
this.diagnostics.reason = reason;
const delay = computeTraversalReconnectDelay(this.reconnectAttempt);
this.reconnectAttempt += 1;
this.reconnectTimer = this.platform.timers.setTimeout(() => {
this.reconnectTimer = null;
return (this.closedByClient) ? (() => {
        return;
      })() : (() => {
this.attemptedCandidateKeys.clear();
this.connectNext();
})();
}, delay);
})();
}
  private emitInitialTerminal(failure: AttemptFailure, attemptId?: number) {
return (!this.boundInitial || this.initialTerminalSent || this.closedByClient || !this.initialAttemptPort) ? (() => {
      return;
    })() : (() => {
this.initialTerminalSent = true;
this.diagnostics.stage = 'error';
this.diagnostics.reason = describeInitialFailure(failure);
this.initialAttemptPort.onEvent({
      type: 'terminal',
      ...(attemptId === undefined ? {} : { attemptId }),
      failure,
    });
})();
}
  private connectNext() {
return (this.closedByClient || this.initialTerminalSent) ? (() => {
      return;
    })() : (() => {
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
return (batchPlan.action === 'emit-initial-terminal') ? (() => {
      const failure = this.lastInitialFailure || ({
        stage: 'connect',
        kind: 'unknown',
      } satisfies AttemptFailure);
      this.emitInitialTerminal(failure, this.lastInitialAttemptId);
      return;
    })() : (batchPlan.action === 'finish-standard-failure') ? (() => {
      this.finishFailure(this.diagnostics.reason || 'No traversal path succeeded');
      return;
    })() : (() => {
const { batch } = batchPlan;
for (const item of batch) {
      this.attemptedCandidateKeys.add(this.candidateKey(item));
    }
return (batchPlan.action === 'connect-initial-batch') ? (() => {
      this.connectInitialBatch(batch, selection);
      return;
    })() : (() => {
this.activeAttempt = null;
this.diagnostics.resolvedPath = undefined;
this.diagnostics.resolvedEndpoint = undefined;
this.diagnostics.resolvedRelayTransport = undefined;
this.diagnostics.selectedIcePair = undefined;
const attempts: {
      candidate: TraversalPlanCandidate;
      record: TraversalAttemptDiagnostic;
      backend: Backend;
      settled: boolean;
      advanced: boolean;
      timer: TraversalTimerHandle | null;
      startedAt: number;
      pathDiagnostic?: Pick<TraversalDiagnostics, 'resolvedPath' | 'resolvedRelayTransport' | 'selectedIcePair'>;
    }[] = batch.map((item) => {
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
      return {
        candidate: item,
        record,
        backend: item.kind === 'ws'
          ? new WebSocketBackend(item, this.platform)
          : new WebRtcBackend(item, this.platform),
        settled: false,
        advanced: false,
        timer: null,
        startedAt: 0,
      };
    });
let winnerSettled = false;
this.raceHello = undefined;
const releaseActiveBatch = () => {
      ((this.cancelActiveBatch === cancelBatch) ? (() => {
        this.cancelActiveBatch = null;
      })() : undefined);
      ((this.flushOpenedFallbacksForRace === flushOpenedFallbacks) ? (() => {
        this.flushOpenedFallbacksForRace = null;
      })() : undefined);
    };
const cancelBatch = (code?: number, reason?: string) => {
      releaseActiveBatch();
      for (const attempt of attempts) {
        attempt.advanced = true;
        ((attempt.timer !== null) ? (() => {
          this.platform.timers.clearTimeout(attempt.timer);
          attempt.timer = null;
        })() : undefined);
        try {
          attempt.backend.close(code, reason);
        } catch (error) {
          console.warn('[TraversalSocket] Failed to close cancelled backend:', error);
        }
      }
    };
this.cancelActiveBatch = cancelBatch;
let provisionalAttempt: (typeof attempts)[number] | null = null;
const openedFallbacks: (typeof attempts)[number][] = [];
const flushOpenedFallbacks = () => {
const batchAction = TRAVERSAL_RACE_FALLBACK_GATE_CHIPS.run(TRAVERSAL_RACE_FALLBACK_GATE_TABLE, {
        phase: 'flush-batch',
        hasRaceHello: Boolean(this.raceHello),
        winnerSettled,
        closedByClient: this.closedByClient,
        hasAttempt: true,
        attemptSettled: false,
        attemptAdvanced: false,
      });
return (batchAction !== 'send-race-hello') ? (() => {
        return;
      })() : (() => {
const queued = openedFallbacks.splice(0);
__policyT1: for (const fallback of queued) {
        const itemAction = TRAVERSAL_RACE_FALLBACK_GATE_CHIPS.run(TRAVERSAL_RACE_FALLBACK_GATE_TABLE, {
          phase: 'flush-item',
          hasRaceHello: Boolean(this.raceHello),
          winnerSettled,
          closedByClient: this.closedByClient,
          hasAttempt: true,
          attemptSettled: fallback.settled,
          attemptAdvanced: fallback.advanced,
        });
        for (let __policyOnce8 = (itemAction !== 'send-race-hello') ? 1 : 0; __policyOnce8-- > 0;) {
          continue __policyT1;
        }
        ((fallback.timer !== null) ? (() => {
          this.platform.timers.clearTimeout(fallback.timer);
        })() : undefined);
        fallback.timer = this.platform.timers.setTimeout(() => {
          failAttempt(fallback, 'mux-ready confirmation timeout', 'error');
        }, OPEN_CONFIRMATION_TIMEOUT_MS);
        try {
          fallback.backend.send(this.raceHello!);
        } catch {
          failAttempt(fallback, 'mux-hello send failed', 'error');
        }
      }
})();
};
this.flushOpenedFallbacksForRace = flushOpenedFallbacks;
const promoteOpenedCandidate = (candidate: (typeof attempts)[number], reason: string | undefined) => {
      provisionalAttempt = candidate;
      ((candidate.timer !== null) ? (() => {
        this.platform.timers.clearTimeout(candidate.timer);
        candidate.timer = null;
      })() : undefined);
      this.backend = candidate.backend;
      this.activeCandidate = candidate.candidate;
      this.pendingSettle = () => settleWinner(candidate);
      this.pendingConfirmationTimer = this.platform.timers.setTimeout(() => {
this.pendingConfirmationTimer = null;
const failed = provisionalAttempt;
this.pendingSettle = null;
provisionalAttempt = null;
const failAction = TRAVERSAL_RACE_FALLBACK_GATE_CHIPS.run(TRAVERSAL_RACE_FALLBACK_GATE_TABLE, {
          phase: 'confirm-timeout-fail',
          hasRaceHello: Boolean(this.raceHello),
          winnerSettled,
          closedByClient: this.closedByClient,
          hasAttempt: Boolean(failed),
          attemptSettled: Boolean(failed?.settled),
          attemptAdvanced: Boolean(failed?.advanced),
        });
return (failAction !== 'fail-timed-out-provisional' || !failed) ? (() => {
          return;
        })() : (() => {
failAttempt(failed, reason || 'mux-ready confirmation timeout', 'error');
const next = openedFallbacks.shift();
const promoteAction = TRAVERSAL_RACE_FALLBACK_GATE_CHIPS.run(TRAVERSAL_RACE_FALLBACK_GATE_TABLE, {
          phase: 'confirm-timeout-promote',
          hasRaceHello: Boolean(this.raceHello),
          winnerSettled,
          closedByClient: this.closedByClient,
          hasAttempt: Boolean(next),
          attemptSettled: Boolean(next?.settled),
          attemptAdvanced: Boolean(next?.advanced),
        });
((promoteAction === 'promote-fallback' && next) ? (() => {
          promoteOpenedCandidate(next, undefined);
          this.onopen?.();
        })() : undefined);
})();
}, OPEN_CONFIRMATION_TIMEOUT_MS);
    };
const failAttempt = (attempt: (typeof attempts)[number], reason: string, stage: 'closed' | 'error') => {
return (attempt.settled || attempt.advanced || this.closedByClient) ? (() => {
        return;
      })() : (() => {
const fallbackIndex = openedFallbacks.indexOf(attempt);
((fallbackIndex >= 0) ? (() => {
        openedFallbacks.splice(fallbackIndex, 1);
      })() : undefined);
attempt.advanced = true;
((attempt.timer !== null) ? (() => {
        this.platform.timers.clearTimeout(attempt.timer);
        attempt.timer = null;
      })() : undefined);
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
((!winnerSettled && attempts.every((item) => item.settled || item.advanced)) ? (() => {
        releaseActiveBatch();
        this.connectNext();
      })() : undefined);
})();
};
const settleWinner = (attempt: (typeof attempts)[number]) => {
return (winnerSettled || attempt.settled || attempt.advanced || this.closedByClient) ? (() => {
        return;
      })() : (() => {
winnerSettled = true;
attempt.settled = true;
attempt.advanced = true;
releaseActiveBatch();
((attempt.timer !== null) ? (() => {
        this.platform.timers.clearTimeout(attempt.timer);
        attempt.timer = null;
      })() : undefined);
__policyT2: for (const other of attempts) {
        for (let __policyOnce16 = (other === attempt) ? 1 : 0; __policyOnce16-- > 0;) {
          continue __policyT2;
        }
        const wasAlreadyAdvanced = other.advanced;
        other.advanced = true;
        ((other.timer !== null) ? (() => {
          this.platform.timers.clearTimeout(other.timer);
          other.timer = null;
        })() : undefined);
        try {
          other.backend.close(4000, 'superseded by faster candidate');
        } catch (error) {
          console.warn('[TraversalSocket] Failed to close superseded backend:', error);
        }
        ((!wasAlreadyAdvanced) ? (() => {
          this.markAttempt(other.candidate, 'skipped', false, 'superseded by faster candidate', undefined, other.record.score, other.record);
        })() : undefined);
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
((attempt.pathDiagnostic) ? (() => { Object.assign(this.diagnostics, attempt.pathDiagnostic); })() : undefined);
this.diagnostics.resolvedPath = this.diagnostics.resolvedPath || attempt.candidate.path;
this.diagnostics.resolvedEndpoint = attempt.candidate.endpoint;
((!this.requireOpenConfirmation) ? (() => {
        this.onopen?.();
      })() : undefined);
})();
};
for (const attempt of attempts) {
      attempt.startedAt = Date.now();
      const health = this.routeHealthCache.get(this.routeHealthScope, attempt.candidate);
      const timeoutMs = resolveCandidateTimeoutMs(attempt.candidate, health);
      attempt.timer = this.platform.timers.setTimeout(() => {
        failAttempt(attempt, `${attempt.candidate.kind} connect timeout`, 'error');
      }, timeoutMs);
      attempt.backend.start({
        onopen: () => {
          const openAction = TRAVERSAL_STANDARD_OPEN_ROUTE_CHIPS.run(TRAVERSAL_STANDARD_OPEN_TABLE, {
            isAdvanced: attempt.advanced,
            closedByClient: this.closedByClient,
            hasRaceHello: Boolean(this.raceHello),
            requireOpenConfirmation: this.requireOpenConfirmation,
            hasPendingSettle: this.pendingSettle !== null,
          });
          __policySw1: {
const __policyDisc1 = (openAction);
let __policyActive1 = false;
__policyActive1 = __policyActive1 || __policyDisc1 === ('ignore-inactive-open');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
return;
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('send-race-mux-hello');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
{
              ((attempt.timer !== null) ? (() => { this.platform.timers.clearTimeout(attempt.timer); })() : undefined);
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
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('settle-winner-immediately');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
settleWinner(attempt);
return;
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('enqueue-opened-fallback');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
{
              ((attempt.timer !== null) ? (() => {
                this.platform.timers.clearTimeout(attempt.timer);
                attempt.timer = null;
              })() : undefined);
              openedFallbacks.push(attempt);
              return;
            }
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('promote-provisional-and-notify');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
promoteOpenedCandidate(attempt, undefined);
this.onopen?.();
return;
}
}
        },
        onmessage: (event) => {
          let isValidMuxReadyForStandby = false;
          ((this.raceHello && !attempt.settled && !(attempt.advanced && !attempt.settled) && !this.closedByClient) ? (() => {
            let frame: unknown;
            try { frame = typeof event.data === 'string' ? JSON.parse(event.data) : null; }
            catch { frame = null; }
            isValidMuxReadyForStandby = isTerminalMuxServerFrame(frame)
              && frame.type === 'mux-ready'
              && frame.payload.daemonHostId === this.standbyHostId;
          })() : undefined);
          const messageAction = TRAVERSAL_STANDARD_MESSAGE_ROUTE_CHIPS.run(TRAVERSAL_STANDARD_MESSAGE_ROUTE_TABLE, {
            isAdvanced: attempt.advanced,
            isSettled: attempt.settled,
            closedByClient: this.closedByClient,
            hasRaceHello: Boolean(this.raceHello),
            isValidMuxReadyForStandby,
            requireOpenConfirmation: this.requireOpenConfirmation,
            isProvisionalAttempt: attempt === provisionalAttempt,
          });
          __policySw2: {
const __policyDisc2 = (messageAction);
let __policyActive2 = false;
__policyActive2 = __policyActive2 || __policyDisc2 === ('ignore');
for (let __policyRun2 = __policyActive2 ? 1 : 0; __policyRun2-- > 0;) {
return;
}
__policyActive2 = __policyActive2 || __policyDisc2 === ('fail-invalid-race-ready');
for (let __policyRun2 = __policyActive2 ? 1 : 0; __policyRun2-- > 0;) {
failAttempt(attempt, 'invalid mux-ready or unexpected daemon', 'error');
return;
}
__policyActive2 = __policyActive2 || __policyDisc2 === ('promote-race-winner-and-forward');
for (let __policyRun2 = __policyActive2 ? 1 : 0; __policyRun2-- > 0;) {
this.backend = attempt.backend;
this.activeCandidate = attempt.candidate;
provisionalAttempt = attempt;
this.pendingSettle = () => settleWinner(attempt);
this.onmessage?.(event);
return;
}
__policyActive2 = __policyActive2 || __policyDisc2 === ('forward');
for (let __policyRun2 = __policyActive2 ? 1 : 0; __policyRun2-- > 0;) {
this.onmessage?.(event);
return;
}
}
        },
        onerror: (reason) => {
return (attempt.advanced && !attempt.settled) ? (() => {
            return;
          })() : (() => {
this.diagnostics.reason = reason || `${attempt.candidate.kind} error`;
this.markAttempt(attempt.candidate, 'error', false, this.diagnostics.reason, undefined, attempt.record.score, attempt.record);
((!attempt.settled) ? (() => {
            this.routeHealthCache.recordFailure(this.routeHealthScope, attempt.candidate, this.diagnostics.reason, {
              authFailure: this.isAuthFailure(this.diagnostics.reason),
            });
          })() : undefined);
((attempt.settled) ? (() => {
            this.diagnostics.stage = 'error';
            this.onerror?.();
          })() : undefined);
})();
},
        onfailure: () => {},
        onclose: (event) => {
          const closeAction = TRAVERSAL_STANDARD_CLOSE_ROUTE_CHIPS.run(TRAVERSAL_STANDARD_CLOSE_TABLE, {
            isAdvanced: attempt.advanced,
            isSettled: attempt.settled,
            closedByClient: this.closedByClient,
            autoReconnect: this.autoReconnect,
          });
          __policySw3: {
const __policyDisc3 = (closeAction);
let __policyActive3 = false;
__policyActive3 = __policyActive3 || __policyDisc3 === ('ignore-superseded-close');
for (let __policyRun3 = __policyActive3 ? 1 : 0; __policyRun3-- > 0;) {
return;
}
__policyActive3 = __policyActive3 || __policyDisc3 === ('fail-unsettled-attempt');
for (let __policyRun3 = __policyActive3 ? 1 : 0; __policyRun3-- > 0;) {
{
              const reason = event?.reason || `${attempt.candidate.kind} closed`;
              failAttempt(attempt, reason, 'closed');
              return;
            }
}
__policyActive3 = __policyActive3 || __policyDisc3 === ('record-disconnect-and-release');
for (let __policyRun3 = __policyActive3 ? 1 : 0; __policyRun3-- > 0;) {
}
__policyActive3 = __policyActive3 || __policyDisc3 === ('record-disconnect-and-reconnect');
for (let __policyRun3 = __policyActive3 ? 1 : 0; __policyRun3-- > 0;) {
{
              ((closeAction === 'record-disconnect-and-release') ? (() => {
                this.onConnectionLifetime?.(this, false);
              })() : undefined);
              this.stopStandby();
              const reason = event?.reason || `${attempt.candidate.kind} closed`;
              this.markAttempt(attempt.candidate, 'closed', true, reason, undefined, attempt.record.score, attempt.record);
              this.routeHealthCache.recordFailure(this.routeHealthScope, attempt.candidate, reason, {
                authFailure: this.isAuthFailure(reason),
              });
              this.diagnostics.stage = 'error';
              ((event?.reason) ? (() => {
                this.diagnostics.reason = event.reason;
              })() : undefined);
              this.onclose?.(event);
              ((closeAction === 'record-disconnect-and-reconnect') ? (() => {
                this.scheduleReconnect(reason);
              })() : undefined);
              return;
            }
}
__policyActive3 = __policyActive3 || __policyDisc3 === ('emit-client-closed');
for (let __policyRun3 = __policyActive3 ? 1 : 0; __policyRun3-- > 0;) {
{
              this.diagnostics.stage = 'closed';
              ((event?.reason) ? (() => {
                this.diagnostics.reason = event.reason;
              })() : undefined);
              this.onclose?.(event);
              return;
            }
}
}
        },
        onpath: (path, relayTransport, selectedIcePair) => {
return (this.standbyHostId && !attempt.settled) ? (() => {
            attempt.pathDiagnostic = { resolvedPath: path, resolvedRelayTransport: relayTransport, selectedIcePair };
            return;
          })() : (() => {
this.diagnostics.resolvedPath = path;
this.diagnostics.resolvedRelayTransport = relayTransport;
this.diagnostics.selectedIcePair = selectedIcePair;
})();
},
      });
    }
})();
})();
})();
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
      ((this.cancelActiveBatch === cancelBatch) ? (() => {
        this.cancelActiveBatch = null;
      })() : undefined);
    };
    const clearAttemptTimer = (attempt: InitialAttempt) => {
return (attempt.timer === null) ? (() => {
        return;
      })() : (() => {
this.platform.timers.clearTimeout(attempt.timer);
attempt.timer = null;
})();
};
    const clearConfirmationTimer = () => {
return (this.pendingConfirmationTimer === null) ? (() => {
        return;
      })() : (() => {
this.platform.timers.clearTimeout(this.pendingConfirmationTimer);
this.pendingConfirmationTimer = null;
})();
};
    const removeFallback = (attempt: InitialAttempt) => {
      const index = openedFallbacks.indexOf(attempt);
      ((index >= 0) ? (() => {
        openedFallbacks.splice(index, 1);
      })() : undefined);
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
return (attempt.invalidated) ? (() => {
        return;
      })() : (() => {
attempt.invalidated = true;
this.initialAttemptPort?.onEvent({
        type: 'invalidated',
        attemptId: attempt.id,
        reason,
        ...(failure ? { failure } : {}),
      });
})();
};
    const invalidateCurrent = (
      reason: 'failure' | 'cancel',
      failure?: AttemptFailure,
    ) => {
const invalidated = current;
return (!invalidated) ? (() => {
        return;
      })() : (() => {
current = null;
clearConfirmationTimer();
((this.backend === invalidated.backend) ? (() => {
        this.backend = null;
      })() : undefined);
((this.activeCandidate === invalidated.candidate) ? (() => {
        this.activeCandidate = null;
      })() : undefined);
removeFallback(invalidated);
clearAttemptTimer(invalidated);
invalidated.advanced = true;
notifyInvalidated(invalidated, reason, failure);
try {
        invalidated.backend.close(4000, failure ? describeInitialFailure(failure) : reason);
      } catch (error) {
        console.warn('[TraversalSocket] Failed to close invalidated initial attempt:', error);
      }
})();
};
    const closeAllExcept = (winner: InitialAttempt | null) => {
      clearConfirmationTimer();
      __policyT3: for (const attempt of attempts) {
        for (let __policyOnce34 = (attempt === winner) ? 1 : 0; __policyOnce34-- > 0;) {
          continue __policyT3;
        }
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
return (transactionState !== 'active'
        || this.closedByClient
        || current !== null
        || attempt.settled
        || attempt.advanced
        || !attempt.opened) ? (() => {
        return;
      })() : (() => {
removeFallback(attempt);
clearAttemptTimer(attempt);
current = attempt;
this.backend = attempt.backend;
this.activeCandidate = attempt.candidate;
applyAttemptPath(attempt);
this.pendingConfirmationTimer = this.platform.timers.setTimeout(() => {
this.pendingConfirmationTimer = null;
return (transactionState !== 'active'
          || this.closedByClient
          || current !== attempt
          || attempt.settled) ? (() => {
          return;
        })() : (() => {
settleFailure(attempt, {
          stage: 'mux',
          kind: 'timeout',
          timer: 'confirmation',
        });
})();
}, OPEN_CONFIRMATION_TIMEOUT_MS);
this.initialAttemptPort?.onEvent({
        type: 'begin',
        attemptId: attempt.id,
      });
})();
};
    const promoteNextOpenedFallback = () => {
      __policyT4: while (current === null && openedFallbacks.length > 0) {
        const next = openedFallbacks[0];
        for (let __policyOnce35 = (!next || next.settled || next.advanced || !next.opened) ? 1 : 0; __policyOnce35-- > 0;) {
          openedFallbacks.shift();
          continue __policyT4;
        }
        promote(next);
        return;
      }
    };
    const finishTerminal = (attempt: InitialAttempt, failure: AttemptFailure) => {
return (transactionState === 'closed' || this.initialTerminalSent || this.closedByClient) ? (() => {
        return;
      })() : (() => {
transactionState = 'closed';
this.lastInitialFailure = failure;
this.lastInitialAttemptId = attempt.id;
((current && current !== attempt) ? (() => {
        invalidateCurrent('failure');
      })() : undefined);
closeAllExcept(null);
releaseActiveBatch();
this.backend = null;
this.activeCandidate = null;
this.emitInitialTerminal(failure, attempt.id);
})();
};
    const advanceAfterFailure = () => {
return (transactionState !== 'active' || this.closedByClient) ? (() => {
        return;
      })() : (() => {
((current === null) ? (() => {
        promoteNextOpenedFallback();
      })() : undefined);
((current === null
        && openedFallbacks.length === 0
        && attempts.every((attempt) => attempt.settled || attempt.advanced)) ? (() => {
        releaseActiveBatch();
        this.backend = null;
        this.activeCandidate = null;
        this.connectNext();
      })() : undefined);
})();
};
    const settleFailure = (attempt: InitialAttempt, failure: AttemptFailure) => {
return (transactionState === 'closed'
        || this.closedByClient
        || attempt.settled
        || attempt.advanced) ? (() => {
        return;
      })() : (() => {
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
((current === attempt) ? (() => {
        invalidateCurrent('failure', failure);
      })() : (() => {
        closeAttempt(attempt, reason);
      })());
return (this.closedByClient || this.initialTerminalSent) ? (() => {
        return;
      })() : (settlement.action === 'terminate-initial-transaction') ? (() => {
        finishTerminal(attempt, failure);
        return;
      })() : (() => {
advanceAfterFailure();
})();
})();
};
    const settleCommittedFailure = (attempt: InitialAttempt, failure: AttemptFailure) => {
return (transactionState !== 'committed'
        || attempt !== current
        || this.closedByClient
        || this.initialTerminalSent) ? (() => {
        return;
      })() : (() => {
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
})();
};
    const cancelBatch = (_code?: number, reason?: string) => {
return (transactionState === 'closed') ? (() => {
        return;
      })() : (() => {
transactionState = 'closed';
clearConfirmationTimer();
((current) ? (() => {
        invalidateCurrent('cancel');
      })() : undefined);
for (const attempt of attempts) {
        removeFallback(attempt);
        closeAttempt(attempt, reason || 'initial attempt cancelled');
      }
releaseActiveBatch();
this.backend = null;
this.activeCandidate = null;
this.initialAttemptControl = null;
})();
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
return (!gateInitialOp(id, false) || !current) ? (() => { return false; })() : (() => {
current.backend.send(data);
return true;
})();
},
      confirm: (id) => {
return (!gateInitialOp(id, true) || !current) ? (() => { return false; })() : (() => {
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
})();
},
      fail: (id, failure) => {
return (!gateInitialOp(id, false) || !current) ? (() => { return false; })() : (() => {
settleFailure(current, failure);
return true;
})();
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
return (action === 'ignore') ? (() => {
            return;
          })() : (() => {
attempt.opened = true;
clearAttemptTimer(attempt);
return (action === 'enqueue-fallback') ? (() => {
            openedFallbacks.push(attempt);
            return;
          })() : (() => {
promote(attempt);
})();
})();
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
return (action !== 'forward-message') ? (() => {
            return;
          })() : (() => {
this.initialAttemptPort?.onEvent({
            type: 'message',
            attemptId: attempt.id,
            data: event.data,
          });
})();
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
return (action === 'settle-committed-failure') ? (() => {
            settleCommittedFailure(attempt, failure);
            return;
          })() : (() => {
settleFailure(attempt, failure);
})();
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
return (action === 'ignore') ? (() => {
            return;
          })() : (() => {
const reason = typeof event?.reason === 'string' ? event.reason : '';
const isCommitted = action === 'settle-committed-failure';
const failure: AttemptFailure = {
            stage: isCommitted || !attempt.opened ? 'connect' : 'mux',
            kind: 'ws-close',
            ...(typeof event?.code === 'number' ? { code: event.code } : {}),
            ...(reason ? { reason } : {}),
            cause: event,
          };
return (isCommitted) ? (() => {
            settleCommittedFailure(attempt, failure);
            return;
          })() : (() => {
settleFailure(attempt, failure);
})();
})();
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
return (action === 'ignore') ? (() => {
            return;
          })() : (() => {
attempt.pathDiagnostic = {
            path,
            relayTransport,
            selectedIcePair,
          };
((action === 'record-and-apply-path') ? (() => {
            applyAttemptPath(attempt);
          })() : undefined);
})();
},
      });
    }
  }
  public sendForAttempt(id: number, data: string | ArrayBuffer) {
return (!this.boundInitial || this.closedByClient || this.initialTerminalSent) ? (() => {
      return false;
    })() : (() => {
return this.initialAttemptControl?.send(id, data) || false;
})();
}
  public confirmAttempt(id: number) {
return (!this.boundInitial || this.closedByClient || this.initialTerminalSent) ? (() => {
      return false;
    })() : (() => {
return this.initialAttemptControl?.confirm(id) || false;
})();
}
  public failAttempt(id: number, failure: AttemptFailure) {
return (!this.boundInitial || this.closedByClient || this.initialTerminalSent) ? (() => {
      return false;
    })() : (() => {
return this.initialAttemptControl?.fail(id, failure) || false;
})();
}
  public send(data: string | ArrayBuffer, lane?: 'control' | 'bulk') {
return (!this.backend || this.backend.readyState !== OPEN) ? (() => {
      throw new Error('Traversal socket is not open');
    })() : (() => {
this.backend.send(data, lane);
})();
}
  public enableBulkChannel(): boolean {
return (!this.backend?.enableBulkChannel) ? (() => {
      return false;
    })() : (() => {
return this.backend.enableBulkChannel();
})();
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
return (!allowed) ? (() => { return false; })() : (() => {
this.raceHello = JSON.stringify(buildTerminalMuxHello(sessionId, deviceId));
this.send(this.raceHello);
this.flushOpenedFallbacksForRace?.();
return true;
})();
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
return (!allowed) ? (() => { return false; })() : (() => {
this.standby?.probeNow();
return true;
})();
}
  public confirmTransportReady() {
return (this.boundInitial) ? (() => {
      return;
    })() : (() => {
((this.pendingConfirmationTimer !== null) ? (() => {
      this.platform.timers.clearTimeout(this.pendingConfirmationTimer);
      this.pendingConfirmationTimer = null;
    })() : undefined);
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
((startMonitor) ? (() => {
      this.standby = monitorStandbyMux(routes, this.platform, this.standbyHostId!);
    })() : undefined);
})();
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
    ((this.pendingConfirmationTimer !== null) ? (() => {
      this.platform.timers.clearTimeout(this.pendingConfirmationTimer);
      this.pendingConfirmationTimer = null;
    })() : undefined);
    this.pendingSettle = null;
    this.flushOpenedFallbacksForRace = null;
    this.diagnostics.stage = 'closed';
    this.cancelActiveBatch?.(code, reason);
    this.backend?.close(code, reason);
  }
  public reportFailure(reason: string, options?: { authFailure?: boolean }) {
this.stopStandby();
return (this.boundInitial) ? (() => {
      return;
    })() : (() => {
const message = reason.trim() || 'route failed';
this.diagnostics.stage = 'error';
this.diagnostics.reason = message;
return (!this.activeCandidate) ? (() => {
      return;
    })() : (() => {
this.markAttempt(this.activeCandidate, 'error', false, message);
this.routeHealthCache.recordFailure(this.routeHealthScope, this.activeCandidate, message, {
      authFailure: options?.authFailure === true || this.isAuthFailure(message),
    });
})();
})();
}
}
