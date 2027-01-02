import {
  REMOTE_WINDOW_RECONNECT_COPY_TABLE,
  REMOTE_WINDOW_RECONNECT_USER_COPY_TABLE,
  REMOTE_WINDOW_LIVENESS_PROBE_DELAY_TABLE,
  REMOTE_WINDOW_LIVENESS_VERDICT_TABLE,
  REMOTE_WINDOW_NON_RETRYABLE_ERROR_TABLE,
  REMOTE_WINDOW_ESCALATION_ATTEMPT_TABLE,
} from './remote-window-recovery-state.tables.generated';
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
export const REMOTE_WINDOW_RECONNECT_COPY_DELAY_MS = 4_000;
const REMOTE_WINDOW_RECOVERY_BACKOFF_DELAYS_MS = [80, 200, 400, 800, 1500, 2500, 4000, 6000] as const;

export interface RemoteWindowReconnectCopyFacts {
  readonly recovering: boolean;
  readonly hasFrozenScene: boolean;
  readonly silentRetryActive: boolean;
  readonly graceElapsed: boolean;
}

export interface RemoteWindowReconnectCopyRow extends RemoteWindowReconnectCopyFacts {
  readonly holdFrozenBackground: boolean;
  readonly showReconnectCopy: boolean;
  readonly showManualActions: boolean;
}


export interface RemoteWindowReconnectUserCopyRow {
  readonly streamStatus: string;
  readonly hasFrozenScene: boolean;
  readonly label: string;
}


const REMOTE_WINDOW_KNOWN_COPY_STATUS_SET = new Set<string>([
  'starting',
  'awaiting-first-data',
  'awaiting-first-frame',
  'streaming',
  'error',
]);

export function formatRemoteWindowReconnectUserCopy(
  streamStatus: string,
  hasFrozenScene: boolean,
  table: readonly RemoteWindowReconnectUserCopyRow[] = REMOTE_WINDOW_RECONNECT_USER_COPY_TABLE,
): string {
  const pickStatus: Record<'true' | 'false', string> = {
    true: streamStatus,
    false: 'starting',
  };
  const normalizedStatus = pickStatus[String(REMOTE_WINDOW_KNOWN_COPY_STATUS_SET.has(streamStatus)) as 'true' | 'false'];
  return decideWorkspaceExact(table, {
    streamStatus: normalizedStatus,
    hasFrozenScene: Boolean(hasFrozenScene),
  }).label;
}

export function decideRemoteWindowReconnectCopy(
  facts: RemoteWindowReconnectCopyFacts,
  table: readonly RemoteWindowReconnectCopyRow[] = REMOTE_WINDOW_RECONNECT_COPY_TABLE,
): RemoteWindowReconnectCopyRow {
  return decideWorkspaceExact(table, {
    recovering: Boolean(facts.recovering),
    hasFrozenScene: Boolean(facts.hasFrozenScene),
    silentRetryActive: Boolean(facts.silentRetryActive),
    graceElapsed: Boolean(facts.graceElapsed),
  });
}

export interface RemoteWindowLivenessProbeDelayRule {
  readonly trigger: RemoteWindowLivenessProbeTrigger;
  readonly delayMs: number;
}


export interface RemoteWindowLivenessVerdictFacts {
  readonly hasSample: boolean;
  readonly peerDead: boolean | null;
  readonly zeroBitrateAndNoFps: boolean | null;
}

export interface RemoteWindowLivenessVerdictRow extends RemoteWindowLivenessVerdictFacts {
  readonly alive: boolean;
}

export interface RemoteWindowNonRetryableErrorRow {
  readonly marker: string;
  readonly suppress: boolean;
}

export interface RemoteWindowEscalationAttemptRow {
  readonly attempt: number;
  readonly escalate: boolean;
}

export function decideRemoteWindowLivenessVerdict(
  facts: RemoteWindowLivenessVerdictFacts,
  table: readonly RemoteWindowLivenessVerdictRow[] = REMOTE_WINDOW_LIVENESS_VERDICT_TABLE,
): boolean {
  return decideWorkspaceExact(table, {
    hasSample: Boolean(facts.hasSample),
    peerDead: facts.peerDead,
    zeroBitrateAndNoFps: facts.zeroBitrateAndNoFps,
  }).alive;
}

export function isRemoteWindowNonRetryableError(
  message: string | null | undefined,
  table: readonly RemoteWindowNonRetryableErrorRow[] = REMOTE_WINDOW_NON_RETRYABLE_ERROR_TABLE,
): boolean {
  return Boolean(message && table.some((row) => row.suppress && message.includes(row.marker)));
}

export function shouldEscalateRemoteWindowRecovery(
  attempt: number,
  table: readonly RemoteWindowEscalationAttemptRow[] = REMOTE_WINDOW_ESCALATION_ATTEMPT_TABLE,
): boolean {
  const clamped = Math.max(0, Math.min(REMOTE_WINDOW_RECOVERY_MAX_ERROR_ATTEMPTS - 1, Math.trunc(attempt)));
  return decideWorkspaceExact(table, { attempt: clamped }).escalate;
}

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

// @table:decisions id=remote_window_recovery_state.remote_window_recovery_decision_table module=remote_window_recovery_state object=WorkspaceLayout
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

export {
  REMOTE_WINDOW_RECONNECT_COPY_TABLE,
  REMOTE_WINDOW_RECONNECT_USER_COPY_TABLE,
  REMOTE_WINDOW_LIVENESS_PROBE_DELAY_TABLE,
  REMOTE_WINDOW_LIVENESS_VERDICT_TABLE,
  REMOTE_WINDOW_NON_RETRYABLE_ERROR_TABLE,
  REMOTE_WINDOW_ESCALATION_ATTEMPT_TABLE,
};
