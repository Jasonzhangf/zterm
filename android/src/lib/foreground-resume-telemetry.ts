import { FOREGROUND_RESUME_PHASE_LABELS } from './foreground-resume-telemetry.tables.generated';
// @policy-table
import { useSyncExternalStore } from 'react';
import { evalV3ChipCold } from '@zterm/shared/chips/v3-chip-wasm';
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';

export type ForegroundResumePhase =
  | 'idle'
  | 'probing-ws'
  | 'reconnecting-ws'
  | 'probing-media'
  | 'renegotiating-webrtc'
  | 'awaiting-first-frame'
  | 'ready'
  | 'failed';

export interface ForegroundResumePhaseLabelRow {
  readonly phase: ForegroundResumePhase;
  readonly label: string;
}

export function resolveForegroundResumePhaseLabel(phase: ForegroundResumePhase): string {
  return decideWorkspaceExact(FOREGROUND_RESUME_PHASE_LABELS, { phase }).label;
}

export interface ForegroundResumeLocalStates {
  readonly wsReadyState?: string;
  readonly pcState?: string;
  readonly iceState?: string;
  readonly dcState?: string;
  readonly trackState?: string;
  readonly trackMuted?: boolean;
}

export interface ForegroundResumeDurationsMs {
  readonly wsProbeMs?: number;
  readonly wsReconnectMs?: number;
  readonly mediaDetectMs?: number;
  readonly webrtcNegotiateMs?: number;
  readonly firstFrameMs?: number;
  readonly totalMs?: number;
}

export interface ForegroundResumeSnapshot {
  readonly epoch: number;
  readonly resumedAt: number;
  readonly phase: ForegroundResumePhase;
  readonly waitingResource: string;
  readonly localStates: ForegroundResumeLocalStates;
  readonly durationsMs: ForegroundResumeDurationsMs;
  readonly triggerReason?: string;
}

interface WireResumeSnapshot {
  readonly epoch: number;
  readonly resumedAtMs: number;
  readonly wsReconnectStartedAtMs: number;
  readonly webrtcStartedAtMs: number;
  readonly wsProbeMs: number | null;
  readonly wsReconnectMs: number | null;
  readonly mediaDetectMs: number | null;
  readonly webrtcNegotiateMs: number | null;
  readonly firstFrameMs: number | null;
  readonly totalMs: number | null;
  readonly phase: ForegroundResumePhase;
}

interface ResumeStepRes {
  readonly snapshot: WireResumeSnapshot;
  readonly waitingResource: string;
  readonly phaseLabel: string;
  readonly applied: boolean;
}

const INITIAL_WIRE_SNAPSHOT: WireResumeSnapshot = Object.freeze({
  epoch: 0,
  resumedAtMs: 0,
  wsReconnectStartedAtMs: 0,
  webrtcStartedAtMs: 0,
  wsProbeMs: null,
  wsReconnectMs: null,
  mediaDetectMs: null,
  webrtcNegotiateMs: null,
  firstFrameMs: null,
  totalMs: null,
  phase: 'idle',
});

const INITIAL_SNAPSHOT: ForegroundResumeSnapshot = Object.freeze({
  epoch: 0,
  resumedAt: 0,
  phase: 'idle',
  waitingResource: resolveForegroundResumePhaseLabel('idle'),
  localStates: Object.freeze({}),
  durationsMs: Object.freeze({}),
});

let currentWireSnapshot: WireResumeSnapshot = INITIAL_WIRE_SNAPSHOT;
let currentSnapshot: ForegroundResumeSnapshot = INITIAL_SNAPSHOT;
const listeners = new Set<{ (): void }>();

function notifyListener(listener: { (): void }): void {
  listener();
}

function emitSnapshot(next: ForegroundResumeSnapshot): void {
  currentSnapshot = next;
  listeners.forEach(notifyListener);
}

function nowOr(now?: number): number {
  const valid = typeof now === 'number' && Number.isFinite(now);
  const pick: Record<'true' | 'false', number> = {
    true: now as number,
    false: Date.now(),
  };
  return pick[String(valid) as 'true' | 'false'];
}

const WS_READY_STATE_LABELS: Readonly<Record<number, string>> = Object.freeze({
  0: 'CONNECTING',
  1: 'OPEN',
  2: 'CLOSING',
  3: 'CLOSED',
});

export function formatWsReadyStateLabel(readyState: number | string | undefined): string {
  const isString = typeof readyState === 'string';
  const pick: Record<'true' | 'false', string> = {
    true: readyState as string,
    false: WS_READY_STATE_LABELS[readyState as number] ?? 'NONE',
  };
  return pick[String(isString) as 'true' | 'false'];
}

export function getForegroundResumeSnapshot(): ForegroundResumeSnapshot {
  return currentSnapshot;
}

export function subscribeForegroundResumeSnapshot(listener: { (): void }): { (): void } {
  listeners.add(listener);
  return function unsubscribe() {
    listeners.delete(listener);
  };
}

export function useForegroundResumeSnapshot(): ForegroundResumeSnapshot {
  return useSyncExternalStore(
    subscribeForegroundResumeSnapshot,
    getForegroundResumeSnapshot,
    getForegroundResumeSnapshot,
  );
}

export function resetForegroundResumeTelemetryForTest(): void {
  currentWireSnapshot = INITIAL_WIRE_SNAPSHOT;
  emitSnapshot(INITIAL_SNAPSHOT);
}

function assignWhen<T>(target: Record<string, unknown>, key: string, value: T, include: boolean): void {
  const handlers: Record<'true' | 'false', { (): void }> = {
    true: function set() { target[key] = value; },
    false: function noop() {},
  };
  handlers[String(include) as 'true' | 'false']();
}

function assignOptional<T>(target: Record<string, unknown>, key: string, value: T | null | undefined): void {
  assignWhen(target, key, value, value !== null && value !== undefined);
}

function buildDurations(wire: WireResumeSnapshot): ForegroundResumeDurationsMs {
  const out: Record<string, unknown> = {};
  assignOptional(out, 'wsProbeMs', wire.wsProbeMs);
  assignOptional(out, 'wsReconnectMs', wire.wsReconnectMs);
  assignOptional(out, 'mediaDetectMs', wire.mediaDetectMs);
  assignOptional(out, 'webrtcNegotiateMs', wire.webrtcNegotiateMs);
  assignOptional(out, 'firstFrameMs', wire.firstFrameMs);
  assignOptional(out, 'totalMs', wire.totalMs);
  return out as ForegroundResumeDurationsMs;
}

function stepResume(
  eventKind: 'start' | 'ws-state' | 'ws-settled' | 'media-state' | 'web-rtc-start' | 'first-frame' | 'failed',
  now: number | undefined,
  extra?: {
    readonly reconnecting?: boolean;
    readonly ok?: boolean;
    readonly reason?: string;
    readonly localPatch?: ForegroundResumeLocalStates;
    readonly resetLocal?: boolean;
  },
): ResumeStepRes {
  const res = evalV3ChipCold<Record<string, unknown>, ResumeStepRes>('foreground_resume_step', {
    snapshot: currentWireSnapshot,
    eventKind,
    reconnecting: Boolean(extra?.reconnecting),
    ok: Boolean(extra?.ok),
    nowMs: nowOr(now),
  });
  const apply: Record<'true' | 'false', { (): void }> = {
    true: function commitStep() {
      currentWireSnapshot = res.snapshot;
      const baseLocalPick: Record<'true' | 'false', Record<string, unknown>> = {
        true: {},
        false: { ...currentSnapshot.localStates },
      };
      const baseLocal: Record<string, unknown> = baseLocalPick[String(Boolean(extra?.resetLocal)) as 'true' | 'false'];
      Object.assign(baseLocal, extra?.localPatch);
      const next: Record<string, unknown> = {
        epoch: res.snapshot.epoch,
        resumedAt: res.snapshot.resumedAtMs,
        phase: res.snapshot.phase,
        waitingResource: res.waitingResource,
        localStates: baseLocal,
        durationsMs: buildDurations(res.snapshot),
      };
      const keepReason: Record<'true' | 'false', string | undefined> = {
        true: undefined,
        false: currentSnapshot.triggerReason,
      };
      const nextReason = extra?.reason ?? keepReason[String(Boolean(extra?.resetLocal)) as 'true' | 'false'];
      assignWhen(next, 'triggerReason', nextReason, Boolean(nextReason));
      emitSnapshot(next as unknown as ForegroundResumeSnapshot);
    },
    false: function skipStep() {},
  };
  apply[String(res.applied) as 'true' | 'false']();
  return res;
}

export function markForegroundResumeStart(reason?: string, now?: number): number {
  return stepResume('start', now, { reason, resetLocal: true }).snapshot.epoch;
}

export function markForegroundResumeWsState(
  wsReadyState: number | string,
  options?: { readonly reconnecting?: boolean; readonly reason?: string; readonly now?: number },
): void {
  stepResume('ws-state', options?.now, {
    reconnecting: options?.reconnecting,
    reason: options?.reason,
    localPatch: { wsReadyState: formatWsReadyStateLabel(wsReadyState) },
  });
}

export function markForegroundResumeWsSettled(options?: {
  readonly ok?: boolean;
  readonly wsReadyState?: number | string;
  readonly reason?: string;
  readonly now?: number;
}): void {
  const localPatch: Record<string, unknown> = {};
  const hasReadyState = options?.wsReadyState !== undefined;
  const setReadyState: Record<'true' | 'false', { (): void }> = {
    true: function setWs() { localPatch.wsReadyState = formatWsReadyStateLabel(options?.wsReadyState); },
    false: function skipWs() {},
  };
  setReadyState[String(hasReadyState) as 'true' | 'false']();
  stepResume('ws-settled', options?.now, {
    ok: options?.ok !== false,
    reason: options?.reason,
    localPatch: localPatch as ForegroundResumeLocalStates,
  });
}

export function markForegroundResumeMediaState(options: {
  readonly pcState?: string | null;
  readonly iceState?: string | null;
  readonly dcState?: string | null;
  readonly trackState?: string | null;
  readonly trackMuted?: boolean;
  readonly reason?: string;
  readonly now?: number;
}): void {
  const localPatch: Record<string, unknown> = {};
  assignOptional(localPatch, 'pcState', options.pcState);
  assignOptional(localPatch, 'iceState', options.iceState);
  assignOptional(localPatch, 'dcState', options.dcState);
  assignOptional(localPatch, 'trackState', options.trackState);
  assignOptional(localPatch, 'trackMuted', options.trackMuted);
  stepResume('media-state', options.now, {
    reason: options.reason,
    localPatch: localPatch as ForegroundResumeLocalStates,
  });
}

export function markForegroundResumeWebRtcStart(reason?: string, now?: number): void {
  stepResume('web-rtc-start', now, { reason });
}

export function markForegroundResumeFirstFrame(now?: number): void {
  stepResume('first-frame', now);
}

export function markForegroundResumeFailed(reason: string, now?: number): void {
  stepResume('failed', now, { reason });
}

function pushIfText(out: string[], present: boolean, text: string): void {
  const actions: Record<'true' | 'false', { (): void }> = {
    true: function add() { out.push(text); },
    false: function skip() {},
  };
  actions[String(present) as 'true' | 'false']();
}

export function formatForegroundResumeDiagnosticsLine(snapshot: ForegroundResumeSnapshot): string {
  const formatActive = function formatActive(): string {
    const localParts: string[] = [];
    const mutedSuffix: Record<'true' | 'false', string> = { true: '(muted)', false: '' };
    pushIfText(localParts, Boolean(snapshot.localStates.wsReadyState), `ws=${snapshot.localStates.wsReadyState}`);
    pushIfText(localParts, Boolean(snapshot.localStates.pcState), `pc=${snapshot.localStates.pcState}`);
    pushIfText(localParts, Boolean(snapshot.localStates.iceState), `ice=${snapshot.localStates.iceState}`);
    pushIfText(localParts, Boolean(snapshot.localStates.dcState), `dc=${snapshot.localStates.dcState}`);
    pushIfText(
      localParts,
      Boolean(snapshot.localStates.trackState),
      `track=${snapshot.localStates.trackState}${mutedSuffix[String(Boolean(snapshot.localStates.trackMuted)) as 'true' | 'false']}`,
    );
    const local = localParts.join(' ');
    const parts: string[] = [
      `phase=${snapshot.phase}`,
      `wait=${snapshot.waitingResource}`,
    ];
    pushIfText(parts, Boolean(local), `local=[${local}]`);
    pushIfText(parts, snapshot.durationsMs.wsProbeMs !== undefined, `ws=${snapshot.durationsMs.wsProbeMs}ms`);
    pushIfText(parts, snapshot.durationsMs.wsReconnectMs !== undefined, `wsRe=${snapshot.durationsMs.wsReconnectMs}ms`);
    pushIfText(parts, snapshot.durationsMs.mediaDetectMs !== undefined, `media=${snapshot.durationsMs.mediaDetectMs}ms`);
    pushIfText(parts, snapshot.durationsMs.webrtcNegotiateMs !== undefined, `rtc=${snapshot.durationsMs.webrtcNegotiateMs}ms`);
    pushIfText(parts, snapshot.durationsMs.firstFrameMs !== undefined, `frame=${snapshot.durationsMs.firstFrameMs}ms`);
    pushIfText(parts, snapshot.durationsMs.totalMs !== undefined, `total=${snapshot.durationsMs.totalMs}ms`);
    pushIfText(parts, Boolean(snapshot.triggerReason), `reason=${snapshot.triggerReason}`);
    return `resume: ${parts.join(' ')}`;
  };
  const render: Record<'true' | 'false', { (): string }> = {
    true: function renderIdle() { return 'resume: idle'; },
    false: formatActive,
  };
  return render[String(snapshot.epoch <= 0) as 'true' | 'false']();
}

export { FOREGROUND_RESUME_PHASE_LABELS };
