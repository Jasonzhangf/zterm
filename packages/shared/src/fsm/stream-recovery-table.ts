import { decideRow } from './table-engine';

export type StreamRecoveryUserOp =
  | 'delete-layout'
  | 'load-layout'
  | 'open-saved-app'
  | 'reselect-same-app'
  | 'recover-stream'
  | 'retry';

export type StreamConnectionHealth = 'valid' | 'invalid';
export type StreamRecoveryTaskState = 'idle' | 'in-progress' | 'failed';
export type StreamMediaHealth = 'healthy' | 'stalled-or-muted' | 'failed-or-stale' | 'none';
export type StreamWindowMatch =
  | 'exact'
  | 'rebound-by-app'
  | 'minimized'
  | 'app-exited-launchable'
  | 'missing';

export interface StreamIntentRecoveryFacts {
  readonly op: StreamRecoveryUserOp;
  readonly hostReachable: boolean;
  readonly layoutPartialMissing: boolean;
  readonly connectionState: StreamConnectionHealth;
  readonly recoveryState: StreamRecoveryTaskState;
  readonly streamHealth: StreamMediaHealth;
  readonly windowMatch: StreamWindowMatch;
}

export type StreamIntentRecoveryAction =
  | 'delete-persisted-layout'
  | 'preserve-layout-allow-retry'
  | 'stream-available-preserve-bindings'
  | 'clear-failed-recovery-and-retry'
  | 'reconnect-host-then-restore'
  | 'focus-existing'
  | 'release-and-restart'
  | 'probe-keyframe-or-rebuild-receiver'
  | 'use-current-window'
  | 'rebind-window-and-stream'
  | 'unminimize-and-stream'
  | 'launch-app-if-supported';

export interface StreamIntentRecoveryDecision {
  readonly id: string;
  readonly action: StreamIntentRecoveryAction;
  readonly preservePersistedIntent: boolean;
  readonly clearStaleRuntime: boolean;
}

interface StreamIntentRecoveryRule extends StreamIntentRecoveryDecision {
  readonly when: (facts: StreamIntentRecoveryFacts) => boolean;
}

const STREAM_OR_RETRY_OP = (op: StreamRecoveryUserOp): boolean =>
  op === 'open-saved-app' || op === 'reselect-same-app' || op === 'recover-stream' || op === 'retry';

const ACTIVE_REBUILD_OP = (op: StreamRecoveryUserOp): boolean =>
  op === 'reselect-same-app' || op === 'recover-stream' || op === 'retry';

// @table:decisions object=StreamIntentRecovery module=stream-recovery-table
export const STREAM_INTENT_RECOVERY_ROWS: readonly StreamIntentRecoveryRule[] = Object.freeze([
  {
    id: 'explicit-delete-layout',
    when: (f) => f.op === 'delete-layout',
    action: 'delete-persisted-layout',
    preservePersistedIntent: false,
    clearStaleRuntime: true,
  },
  {
    id: 'load-layout-host-unreachable',
    when: (f) => f.op === 'load-layout' && !f.hostReachable,
    action: 'preserve-layout-allow-retry',
    preservePersistedIntent: true,
    clearStaleRuntime: true,
  },
  {
    id: 'load-layout-partial-or-ready',
    when: (f) => f.op === 'load-layout' && f.hostReachable,
    action: 'stream-available-preserve-bindings',
    preservePersistedIntent: true,
    clearStaleRuntime: true,
  },
  {
    id: 'clear-previous-failed-recovery-first',
    when: (f) => STREAM_OR_RETRY_OP(f.op) && f.recoveryState === 'failed',
    action: 'clear-failed-recovery-and-retry',
    preservePersistedIntent: true,
    clearStaleRuntime: true,
  },
  {
    id: 'reconnect-invalid-host-connection',
    when: (f) => STREAM_OR_RETRY_OP(f.op) && f.recoveryState !== 'failed' && f.connectionState === 'invalid',
    action: 'reconnect-host-then-restore',
    preservePersistedIntent: true,
    clearStaleRuntime: true,
  },
  {
    id: 'focus-healthy-existing-stream',
    when: (f) => ACTIVE_REBUILD_OP(f.op)
      && f.recoveryState !== 'failed'
      && f.connectionState === 'valid'
      && f.streamHealth === 'healthy',
    action: 'focus-existing',
    preservePersistedIntent: true,
    clearStaleRuntime: false,
  },
  {
    id: 'probe-or-rebuild-stalled-or-muted-stream',
    when: (f) => ACTIVE_REBUILD_OP(f.op)
      && f.recoveryState !== 'failed'
      && f.connectionState === 'valid'
      && f.streamHealth === 'stalled-or-muted',
    action: 'probe-keyframe-or-rebuild-receiver',
    preservePersistedIntent: true,
    clearStaleRuntime: false,
  },
  {
    id: 'release-and-restart-failed-or-absent-stream',
    when: (f) => ACTIVE_REBUILD_OP(f.op)
      && f.recoveryState !== 'failed'
      && f.connectionState === 'valid'
      && (f.streamHealth === 'failed-or-stale' || f.streamHealth === 'none'),
    action: 'release-and-restart',
    preservePersistedIntent: true,
    clearStaleRuntime: true,
  },
  {
    id: 'open-saved-app-exact-window',
    when: (f) => f.op === 'open-saved-app'
      && f.recoveryState !== 'failed'
      && f.connectionState === 'valid'
      && f.windowMatch === 'exact',
    action: 'use-current-window',
    preservePersistedIntent: true,
    clearStaleRuntime: true,
  },
  {
    id: 'open-saved-app-rebind-window',
    when: (f) => f.op === 'open-saved-app'
      && f.recoveryState !== 'failed'
      && f.connectionState === 'valid'
      && f.windowMatch === 'rebound-by-app',
    action: 'rebind-window-and-stream',
    preservePersistedIntent: true,
    clearStaleRuntime: true,
  },
  {
    id: 'open-saved-app-unminimize-window',
    when: (f) => f.op === 'open-saved-app'
      && f.recoveryState !== 'failed'
      && f.connectionState === 'valid'
      && f.windowMatch === 'minimized',
    action: 'unminimize-and-stream',
    preservePersistedIntent: true,
    clearStaleRuntime: true,
  },
  {
    id: 'open-saved-app-launch-exited',
    when: (f) => f.op === 'open-saved-app'
      && f.recoveryState !== 'failed'
      && f.connectionState === 'valid'
      && f.windowMatch === 'app-exited-launchable',
    action: 'launch-app-if-supported',
    preservePersistedIntent: true,
    clearStaleRuntime: true,
  },
  {
    id: 'open-saved-app-missing-window',
    when: (f) => f.op === 'open-saved-app'
      && f.recoveryState !== 'failed'
      && f.connectionState === 'valid'
      && f.windowMatch === 'missing',
    action: 'preserve-layout-allow-retry',
    preservePersistedIntent: true,
    clearStaleRuntime: true,
  },
]);

/**
 * Evaluates the single cross-platform recovery & re-entry decision table via appsdk-table-engine.
 * Persistent intent (Host / Application / Layout) is never discarded except on explicit delete-layout.
 */
export function decideStreamIntentRecovery(facts: StreamIntentRecoveryFacts): StreamIntentRecoveryDecision {
  const row = decideRow(STREAM_INTENT_RECOVERY_ROWS, (rule) => rule.when(facts));
  return {
    id: row.id,
    action: row.action,
    preservePersistedIntent: row.preservePersistedIntent,
    clearStaleRuntime: row.clearStaleRuntime,
  };
}
