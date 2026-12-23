// @policy-table
import { evalNetworkWasm } from '@zterm/shared';
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';

export type RemoteWindowRecoveryPhase =
  | 'idle'
  | 'awaiting-online'
  | 'backoff-scheduled'
  | 'exhausted';

export type RemoteWindowLivenessProbeTrigger =
  | 'foreground-resume'
  | 'foreground-resume-pending'
  | 'network-change';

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
  { trigger: 'foreground-resume-pending', delayMs: 1500 },
  { trigger: 'network-change', delayMs: 350 },
]);

export function resolveRemoteWindowLivenessProbeDelayMs(
  trigger: RemoteWindowLivenessProbeTrigger,
): number {
  return decideWorkspaceExact(REMOTE_WINDOW_LIVENESS_PROBE_DELAY_TABLE, { trigger }).delayMs;
}

interface RemoteWindowRecoveryDecisionRule {
  readonly when?: Record<string, unknown>;
  readonly result: Record<string, unknown>;
}

const REMOTE_WINDOW_RECOVERY_IDLE_RESET_TRUE = {
  phase: 'idle',
  delayMs: null,
  fallbackToSmooth: false,
  resetAttempt: true,
  retryNow: false,
};
const REMOTE_WINDOW_RECOVERY_IDLE_RESET_FALSE = {
  phase: 'idle',
  delayMs: null,
  fallbackToSmooth: false,
  resetAttempt: false,
  retryNow: false,
};
const REMOTE_WINDOW_RECOVERY_IDLE_RETRY_NOW = {
  phase: 'idle',
  delayMs: null,
  fallbackToSmooth: false,
  resetAttempt: true,
  retryNow: true,
};

const REMOTE_WINDOW_RECOVERY_IS_SYNC = { $eq: [{ $get: 'type' }, 'sync'] };
const REMOTE_WINDOW_RECOVERY_ATTEMPT = {
  $if: [REMOTE_WINDOW_RECOVERY_IS_SYNC, { $get: 'attempt' }, 0],
};

// @table:decisions module=remote_window_recovery_state object=RemoteWindowOverlay
export const REMOTE_WINDOW_RECOVERY_DECISION_TABLE: readonly RemoteWindowRecoveryDecisionRule[] = Object.freeze<readonly RemoteWindowRecoveryDecisionRule[]>([
  {
    when: { $or: [{ $not: { $get: 'locked' } }, { $eq: [{ $get: 'streamStatus' }, 'streaming'] }] },
    result: REMOTE_WINDOW_RECOVERY_IDLE_RESET_TRUE,
  },
  {
    when: { $ne: [{ $get: 'streamStatus' }, 'error'] },
    result: REMOTE_WINDOW_RECOVERY_IDLE_RESET_FALSE,
  },
  {
    when: {
      $and: [
        { $ne: [{ $get: 'type' }, 'sync'] },
        { $get: 'hasSession' },
        { $ne: [{ $get: 'transportReady' }, false] },
      ],
    },
    result: REMOTE_WINDOW_RECOVERY_IDLE_RETRY_NOW,
  },
  {
    when: { $ne: [{ $get: 'type' }, 'sync'] },
    result: REMOTE_WINDOW_RECOVERY_IDLE_RESET_FALSE,
  },
  {
    when: { $not: { $get: 'hasSession' } },
    result: REMOTE_WINDOW_RECOVERY_IDLE_RESET_FALSE,
  },
  {
    when: {
      $and: [
        REMOTE_WINDOW_RECOVERY_IS_SYNC,
        { $or: [{ $eq: [{ $get: 'transportReady' }, false] }, { $not: { $get: 'online' } }] },
      ],
    },
    result: {
      phase: 'awaiting-online',
      delayMs: null,
      fallbackToSmooth: false,
      resetAttempt: false,
      retryNow: false,
    },
  },
  {
    when: {
      $and: [
        REMOTE_WINDOW_RECOVERY_IS_SYNC,
        { $gte: [REMOTE_WINDOW_RECOVERY_ATTEMPT, REMOTE_WINDOW_RECOVERY_MAX_ERROR_ATTEMPTS] },
      ],
    },
    result: {
      phase: 'exhausted',
      delayMs: null,
      fallbackToSmooth: false,
      resetAttempt: false,
      retryNow: false,
    },
  },
  {
    result: {
      phase: 'backoff-scheduled',
      delayMs: {
        $index: [
          REMOTE_WINDOW_RECOVERY_BACKOFF_DELAYS_MS,
          { $min: [REMOTE_WINDOW_RECOVERY_BACKOFF_DELAYS_MS.length - 1, { $max: [0, REMOTE_WINDOW_RECOVERY_ATTEMPT] }] },
        ],
      },
      fallbackToSmooth: false,
      resetAttempt: false,
      retryNow: false,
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
  return evalNetworkWasm<
    { input: RemoteWindowRecoverySignal; rules: readonly RemoteWindowRecoveryDecisionRule[] },
    RemoteWindowRecoveryDecision
  >('android_remote_window_recovery_decide', {
    input: signal,
    rules: REMOTE_WINDOW_RECOVERY_DECISION_TABLE,
  });
}
