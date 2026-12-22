import { evalNetworkWasm } from '@zterm/shared';
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';

export type RemoteWindowRecoveryPhase =
  | 'idle'
  | 'awaiting-online'
  | 'backoff-scheduled'
  | 'exhausted';

export type RemoteWindowLivenessProbeTrigger = 'foreground-resume' | 'network-change';

export type RemoteWindowRecoverySignal =
  | {
      type: 'sync';
      locked: boolean;
      streamStatus: string | null;
      hasSession: boolean;
      transportReady?: boolean;
      online: boolean;
      attempt: number;
    }
  | {
      type: 'online' | 'transport-ready' | 'foreground-resume';
      locked: boolean;
      streamStatus: string | null;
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

export const REMOTE_WINDOW_RECOVERY_MAX_ERROR_ATTEMPTS = 8;
export const REMOTE_WINDOW_SILENT_RETRY_ATTEMPTS = 3;
export const REMOTE_WINDOW_SILENT_RETRY_GRACE_MS = 10_000;
const REMOTE_WINDOW_RECOVERY_BACKOFF_DELAYS_MS = [80, 250, 600, 1200, 2500, 4000, 6000, 8000] as const;

interface RemoteWindowLivenessProbeDelayRule {
  readonly trigger: RemoteWindowLivenessProbeTrigger;
  readonly delayMs: number;
}

// @table:decisions module=remote_window_recovery_state object=RemoteWindowOverlay
export const REMOTE_WINDOW_LIVENESS_PROBE_DELAY_TABLE: readonly RemoteWindowLivenessProbeDelayRule[] = Object.freeze([
  { trigger: 'foreground-resume', delayMs: 150 },
  { trigger: 'network-change', delayMs: 350 },
]);

export function resolveRemoteWindowLivenessProbeDelayMs(
  trigger: RemoteWindowLivenessProbeTrigger,
): number {
  return decideWorkspaceExact(REMOTE_WINDOW_LIVENESS_PROBE_DELAY_TABLE, { trigger }).delayMs;
}

interface RemoteWindowRecoveryDecisionRule {
  readonly when: (signal: RemoteWindowRecoverySignal) => boolean;
  readonly resolve: (signal: RemoteWindowRecoverySignal) => RemoteWindowRecoveryDecision;
}

// @table:decisions module=remote_window_recovery_state object=RemoteWindowOverlay
export const REMOTE_WINDOW_RECOVERY_DECISION_TABLE: readonly RemoteWindowRecoveryDecisionRule[] = Object.freeze<readonly RemoteWindowRecoveryDecisionRule[]>([
  {
    when: (signal) => !signal.locked || signal.streamStatus === 'streaming',
    resolve: () => ({
      phase: 'idle',
      delayMs: null,
      fallbackToSmooth: false,
      resetAttempt: true,
      retryNow: false,
    }),
  },
  {
    when: (signal) => signal.streamStatus !== 'error',
    resolve: () => ({
      phase: 'idle',
      delayMs: null,
      fallbackToSmooth: false,
      resetAttempt: false,
      retryNow: false,
    }),
  },
  {
    when: (signal) => signal.type !== 'sync' && signal.hasSession && signal.transportReady !== false,
    resolve: () => ({
      phase: 'idle',
      delayMs: null,
      fallbackToSmooth: false,
      resetAttempt: true,
      retryNow: true,
    }),
  },
  {
    when: (signal) => signal.type !== 'sync',
    resolve: () => ({
      phase: 'idle',
      delayMs: null,
      fallbackToSmooth: false,
      resetAttempt: false,
      retryNow: false,
    }),
  },
  {
    when: (signal) => !signal.hasSession,
    resolve: () => ({
      phase: 'idle',
      delayMs: null,
      fallbackToSmooth: false,
      resetAttempt: false,
      retryNow: false,
    }),
  },
  {
    when: (signal) => signal.type === 'sync' && (signal.transportReady === false || !signal.online),
    resolve: () => ({
      phase: 'awaiting-online',
      delayMs: null,
      fallbackToSmooth: false,
      resetAttempt: false,
      retryNow: false,
    }),
  },
  {
    when: (signal) => signal.type === 'sync' && signal.attempt >= REMOTE_WINDOW_RECOVERY_MAX_ERROR_ATTEMPTS,
    resolve: () => ({
      phase: 'exhausted',
      delayMs: null,
      fallbackToSmooth: false,
      resetAttempt: false,
      retryNow: false,
    }),
  },
  {
    when: () => true,
    resolve: (signal) => {
      const attempt = signal.type === 'sync' ? signal.attempt : 0;
      const delayMs = REMOTE_WINDOW_RECOVERY_BACKOFF_DELAYS_MS[
        Math.min(attempt, REMOTE_WINDOW_RECOVERY_BACKOFF_DELAYS_MS.length - 1)
      ] ?? 4000;
      return {
        phase: 'backoff-scheduled',
        delayMs,
        fallbackToSmooth: false,
        resetAttempt: false,
        retryNow: false,
      };
    },
  },
]);

/**
 * Pure table-driven state transition for remote-window stream recovery.
 * Maps to `android/native/dagpipe/src/phase4_core.rs`.
 */
export function reduceRemoteWindowRecoveryDecision(
  signal: RemoteWindowRecoverySignal,
): RemoteWindowRecoveryDecision {
  return evalNetworkWasm<RemoteWindowRecoverySignal, RemoteWindowRecoveryDecision>(
    'android_remote_window_recovery_decide',
    signal,
  );
}
