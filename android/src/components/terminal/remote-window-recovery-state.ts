export type RemoteWindowRecoveryPhase =
  | 'idle'
  | 'awaiting-online'
  | 'stuck-wait'
  | 'backoff-scheduled'
  | 'exhausted';

export type RemoteWindowRecoverySignal =
  | {
      type: 'sync';
      locked: boolean;
      streamStatus: string | null;
      foregroundActive: boolean;
      hasSession: boolean;
      transportReady?: boolean;
      online: boolean;
      attempt: number;
    }
  | {
      type: 'online' | 'transport-ready';
      locked: boolean;
      streamStatus: string | null;
      foregroundActive: boolean;
      hasSession: boolean;
      transportReady?: boolean;
    };

export interface RemoteWindowRecoveryDecision {
  phase: RemoteWindowRecoveryPhase;
  delayMs: number | null;
  fallbackToSmooth: boolean;
  resetAttempt: boolean;
  retryNow: boolean;
}

export const REMOTE_WINDOW_RECOVERY_MAX_ERROR_ATTEMPTS = 5;
export const REMOTE_WINDOW_RECOVERY_MAX_STUCK_ATTEMPTS = 3;
export const REMOTE_WINDOW_RECOVERY_STUCK_TIMEOUT_MS = 8_000;
export const REMOTE_WINDOW_SILENT_RETRY_ATTEMPTS = 3;
export const REMOTE_WINDOW_SILENT_RETRY_GRACE_MS = 10_000;
const REMOTE_WINDOW_RECOVERY_BACKOFF_DELAYS_MS = [300, 1000, 2000, 4000, 8000] as const;

export function isRemoteWindowStuckStartStatus(streamStatus: string | null): boolean {
  return (
    streamStatus === 'starting'
    || streamStatus === 'awaiting-first-data'
    || streamStatus === 'awaiting-first-frame'
  );
}

/**
 * Pure message-driven state transition for remote-window stream recovery.
 * Maps to `android/docs/dagpipe/remote-window-recovery.graph.json`.
 */
export function reduceRemoteWindowRecoveryDecision(
  signal: RemoteWindowRecoverySignal,
): RemoteWindowRecoveryDecision {
  if (!signal.locked || signal.streamStatus === 'streaming') {
    return {
      phase: 'idle',
      delayMs: null,
      fallbackToSmooth: false,
      resetAttempt: true,
      retryNow: false,
    };
  }

  if (signal.type !== 'sync') {
    if (
      (signal.streamStatus === 'error' || isRemoteWindowStuckStartStatus(signal.streamStatus))
      && signal.foregroundActive
      && signal.hasSession
      && signal.transportReady !== false
    ) {
      return {
        phase: 'idle',
        delayMs: null,
        fallbackToSmooth: signal.streamStatus === 'error',
        resetAttempt: true,
        retryNow: true,
      };
    }
    return {
      phase: 'idle',
      delayMs: null,
      fallbackToSmooth: false,
      resetAttempt: false,
      retryNow: false,
    };
  }

  if (!signal.foregroundActive || !signal.hasSession) {
    return {
      phase: 'idle',
      delayMs: null,
      fallbackToSmooth: false,
      resetAttempt: false,
      retryNow: false,
    };
  }

  if (signal.transportReady === false) {
    return {
      phase: 'awaiting-online',
      delayMs: null,
      fallbackToSmooth: false,
      resetAttempt: false,
      retryNow: false,
    };
  }

  if (isRemoteWindowStuckStartStatus(signal.streamStatus)) {
    if (signal.attempt >= REMOTE_WINDOW_RECOVERY_MAX_STUCK_ATTEMPTS) {
      return {
        phase: 'exhausted',
        delayMs: null,
        fallbackToSmooth: false,
        resetAttempt: false,
        retryNow: false,
      };
    }
    return {
      phase: 'stuck-wait',
      delayMs: REMOTE_WINDOW_RECOVERY_STUCK_TIMEOUT_MS,
      fallbackToSmooth: true,
      resetAttempt: false,
      retryNow: false,
    };
  }

  if (signal.streamStatus !== 'error') {
    return {
      phase: 'idle',
      delayMs: null,
      fallbackToSmooth: false,
      resetAttempt: false,
      retryNow: false,
    };
  }

  if (!signal.online) {
    return {
      phase: 'awaiting-online',
      delayMs: null,
      fallbackToSmooth: true,
      resetAttempt: false,
      retryNow: false,
    };
  }

  if (signal.attempt >= REMOTE_WINDOW_RECOVERY_MAX_ERROR_ATTEMPTS) {
    return {
      phase: 'exhausted',
      delayMs: null,
      fallbackToSmooth: false,
      resetAttempt: false,
      retryNow: false,
    };
  }

  const delayMs = REMOTE_WINDOW_RECOVERY_BACKOFF_DELAYS_MS[
    Math.min(signal.attempt, REMOTE_WINDOW_RECOVERY_BACKOFF_DELAYS_MS.length - 1)
  ] ?? 4000;

  return {
    phase: 'backoff-scheduled',
    delayMs,
    fallbackToSmooth: signal.attempt >= 1,
    resetAttempt: false,
    retryNow: false,
  };
}
