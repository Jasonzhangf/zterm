// @policy-table
import { useSyncExternalStore } from 'react';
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

// @table:decisions object=ForegroundMediaHealth module=foreground_resume_telemetry
export const FOREGROUND_RESUME_PHASE_LABELS: readonly ForegroundResumePhaseLabelRow[] = Object.freeze([
  { phase: 'idle', label: '空闲' },
  { phase: 'probing-ws', label: '控制链路探测(WS)' },
  { phase: 'reconnecting-ws', label: '控制链路重连' },
  { phase: 'probing-media', label: '媒体连接检测(WebRTC)' },
  { phase: 'renegotiating-webrtc', label: 'WebRTC 重协商' },
  { phase: 'awaiting-first-frame', label: '等待首帧解码' },
  { phase: 'ready', label: '已恢复' },
  { phase: 'failed', label: '恢复失败' },
]);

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

const INITIAL_SNAPSHOT: ForegroundResumeSnapshot = Object.freeze({
  epoch: 0,
  resumedAt: 0,
  phase: 'idle',
  waitingResource: resolveForegroundResumePhaseLabel('idle'),
  localStates: Object.freeze({}),
  durationsMs: Object.freeze({}),
});

let currentSnapshot: ForegroundResumeSnapshot = INITIAL_SNAPSHOT;
let webrtcStartedAt = 0;
let wsReconnectStartedAt = 0;
const listeners = new Set<() => void>();

function emitSnapshot(next: ForegroundResumeSnapshot) {
  currentSnapshot = next;
  for (const listener of listeners) {
    listener();
  }
}

function nowOr(now?: number): number {
  return typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
}

function elapsedSince(startMs: number, endMs: number): number {
  return startMs > 0 ? Math.max(0, Math.round(endMs - startMs)) : 0;
}

export function formatWsReadyStateLabel(readyState: number | string | undefined): string {
  const labels: Record<number, string> = {
    0: 'CONNECTING',
    1: 'OPEN',
    2: 'CLOSING',
    3: 'CLOSED',
  };
  return typeof readyState === 'string'
    ? readyState
    : (labels[readyState as number] ?? 'NONE');
}

export function getForegroundResumeSnapshot(): ForegroundResumeSnapshot {
  return currentSnapshot;
}

export function subscribeForegroundResumeSnapshot(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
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
  webrtcStartedAt = 0;
  wsReconnectStartedAt = 0;
  currentSnapshot = INITIAL_SNAPSHOT;
  for (const listener of listeners) {
    listener();
  }
}

export function markForegroundResumeStart(reason?: string, now?: number): number {
  const resumedAt = nowOr(now);
  const epoch = currentSnapshot.epoch + 1;
  webrtcStartedAt = 0;
  wsReconnectStartedAt = 0;
  emitSnapshot({
    epoch,
    resumedAt,
    phase: 'probing-ws',
    waitingResource: resolveForegroundResumePhaseLabel('probing-ws'),
    localStates: {},
    durationsMs: {},
    ...(reason ? { triggerReason: reason } : {}),
  });
  return epoch;
}

export function markForegroundResumeWsState(
  wsReadyState: number | string,
  options?: { readonly reconnecting?: boolean; readonly reason?: string; readonly now?: number },
): void {
  currentSnapshot.epoch <= 0 || (() => {
    const ts = nowOr(options?.now);
    const nextPhase: ForegroundResumePhase = options?.reconnecting ? 'reconnecting-ws' : currentSnapshot.phase;
    options?.reconnecting && wsReconnectStartedAt === 0
      ? (() => { wsReconnectStartedAt = ts; })()
      : undefined;
    emitSnapshot({
      ...currentSnapshot,
      phase: nextPhase,
      waitingResource: resolveForegroundResumePhaseLabel(nextPhase),
      localStates: {
        ...currentSnapshot.localStates,
        wsReadyState: formatWsReadyStateLabel(wsReadyState),
      },
      ...(options?.reason ? { triggerReason: options.reason } : {}),
    });
  })();
}

export function markForegroundResumeWsSettled(options?: {
  readonly ok?: boolean;
  readonly wsReadyState?: number | string;
  readonly reason?: string;
  readonly now?: number;
}): void {
  currentSnapshot.epoch <= 0 || (() => {
    const ts = nowOr(options?.now);
    const nextDurations: ForegroundResumeDurationsMs = {
      ...currentSnapshot.durationsMs,
      ...(currentSnapshot.durationsMs.wsProbeMs === undefined ? { wsProbeMs: elapsedSince(currentSnapshot.resumedAt, ts) } : {}),
      ...(wsReconnectStartedAt > 0 && currentSnapshot.durationsMs.wsReconnectMs === undefined
        ? { wsReconnectMs: elapsedSince(wsReconnectStartedAt, ts) }
        : {}),
    };
    const nextLocal: ForegroundResumeLocalStates = {
      ...currentSnapshot.localStates,
      ...(options?.wsReadyState !== undefined ? { wsReadyState: formatWsReadyStateLabel(options.wsReadyState) } : {}),
    };
    const nextPhase: ForegroundResumePhase = options?.ok === false ? 'reconnecting-ws' : 'probing-media';
    options?.ok === false && wsReconnectStartedAt === 0
      ? (() => { wsReconnectStartedAt = ts; })()
      : undefined;
    emitSnapshot({
      ...currentSnapshot,
      phase: nextPhase,
      waitingResource: resolveForegroundResumePhaseLabel(nextPhase),
      localStates: nextLocal,
      durationsMs: nextDurations,
      ...(options?.reason ? { triggerReason: options.reason } : {}),
    });
  })();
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
  currentSnapshot.epoch <= 0 || (() => {
    const ts = nowOr(options.now);
    const nextPhase: ForegroundResumePhase =
      currentSnapshot.phase === 'renegotiating-webrtc' || currentSnapshot.phase === 'awaiting-first-frame'
        ? currentSnapshot.phase
        : 'probing-media';
    emitSnapshot({
      ...currentSnapshot,
      phase: nextPhase,
      waitingResource: resolveForegroundResumePhaseLabel(nextPhase),
      localStates: {
        ...currentSnapshot.localStates,
        ...(options.pcState != null ? { pcState: options.pcState } : {}),
        ...(options.iceState != null ? { iceState: options.iceState } : {}),
        ...(options.dcState != null ? { dcState: options.dcState } : {}),
        ...(options.trackState != null ? { trackState: options.trackState } : {}),
        ...(options.trackMuted !== undefined ? { trackMuted: options.trackMuted } : {}),
      },
      durationsMs: {
        ...currentSnapshot.durationsMs,
        ...(currentSnapshot.durationsMs.mediaDetectMs === undefined
          ? { mediaDetectMs: elapsedSince(currentSnapshot.resumedAt, ts) }
          : {}),
      },
      ...(options.reason ? { triggerReason: options.reason } : {}),
    });
  })();
}

export function markForegroundResumeWebRtcStart(reason?: string, now?: number): void {
  currentSnapshot.epoch <= 0 || currentSnapshot.phase === 'ready' || (() => {
    const ts = nowOr(now);
    webrtcStartedAt === 0 ? (() => { webrtcStartedAt = ts; })() : undefined;
    emitSnapshot({
      ...currentSnapshot,
      phase: 'renegotiating-webrtc',
      waitingResource: resolveForegroundResumePhaseLabel('renegotiating-webrtc'),
      durationsMs: {
        ...currentSnapshot.durationsMs,
        ...(currentSnapshot.durationsMs.mediaDetectMs === undefined
          ? { mediaDetectMs: elapsedSince(currentSnapshot.resumedAt, ts) }
          : {}),
      },
      ...(reason ? { triggerReason: reason } : {}),
    });
  })();
}

export function markForegroundResumeFirstFrame(now?: number): void {
  currentSnapshot.epoch <= 0 || currentSnapshot.phase === 'ready' || (() => {
    const ts = nowOr(now);
    emitSnapshot({
      ...currentSnapshot,
      phase: 'ready',
      waitingResource: resolveForegroundResumePhaseLabel('ready'),
      durationsMs: {
        ...currentSnapshot.durationsMs,
        ...(webrtcStartedAt > 0 && currentSnapshot.durationsMs.webrtcNegotiateMs === undefined
          ? { webrtcNegotiateMs: elapsedSince(webrtcStartedAt, ts) }
          : {}),
        firstFrameMs: elapsedSince(currentSnapshot.resumedAt, ts),
        totalMs: elapsedSince(currentSnapshot.resumedAt, ts),
      },
    });
  })();
}

export function markForegroundResumeFailed(reason: string, now?: number): void {
  currentSnapshot.epoch <= 0 || (() => {
    const ts = nowOr(now);
    emitSnapshot({
      ...currentSnapshot,
      phase: 'failed',
      waitingResource: resolveForegroundResumePhaseLabel('failed'),
      durationsMs: {
        ...currentSnapshot.durationsMs,
        totalMs: elapsedSince(currentSnapshot.resumedAt, ts),
      },
      triggerReason: reason,
    });
  })();
}

export function formatForegroundResumeDiagnosticsLine(snapshot: ForegroundResumeSnapshot): string {
  return snapshot.epoch <= 0 ? 'resume: idle' : (() => {
    const local = [
      snapshot.localStates.wsReadyState ? `ws=${snapshot.localStates.wsReadyState}` : null,
      snapshot.localStates.pcState ? `pc=${snapshot.localStates.pcState}` : null,
      snapshot.localStates.iceState ? `ice=${snapshot.localStates.iceState}` : null,
      snapshot.localStates.dcState ? `dc=${snapshot.localStates.dcState}` : null,
      snapshot.localStates.trackState
        ? `track=${snapshot.localStates.trackState}${snapshot.localStates.trackMuted ? '(muted)' : ''}`
        : null,
    ].filter(Boolean).join(' ');
    const parts = [
      `phase=${snapshot.phase}`,
      `wait=${snapshot.waitingResource}`,
      local ? `local=[${local}]` : null,
      snapshot.durationsMs.wsProbeMs !== undefined ? `ws=${snapshot.durationsMs.wsProbeMs}ms` : null,
      snapshot.durationsMs.wsReconnectMs !== undefined ? `wsRe=${snapshot.durationsMs.wsReconnectMs}ms` : null,
      snapshot.durationsMs.mediaDetectMs !== undefined ? `media=${snapshot.durationsMs.mediaDetectMs}ms` : null,
      snapshot.durationsMs.webrtcNegotiateMs !== undefined ? `rtc=${snapshot.durationsMs.webrtcNegotiateMs}ms` : null,
      snapshot.durationsMs.firstFrameMs !== undefined ? `frame=${snapshot.durationsMs.firstFrameMs}ms` : null,
      snapshot.durationsMs.totalMs !== undefined ? `total=${snapshot.durationsMs.totalMs}ms` : null,
      snapshot.triggerReason ? `reason=${snapshot.triggerReason}` : null,
    ].filter(Boolean);
    return `resume: ${parts.join(' ')}`;
  })();
}
