// @policy-table
import { evalNetworkWasm } from '../remote-window/zterm-network-wasm';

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

// @table:decisions object=StreamIntentRecovery module=stream-recovery-table
export const STREAM_INTENT_RECOVERY_ROWS: readonly StreamIntentRecoveryDecision[] = Object.freeze([
  {
    id: 'explicit-delete-layout',
    action: 'delete-persisted-layout',
    preservePersistedIntent: false,
    clearStaleRuntime: true,
  },
  {
    id: 'load-layout-host-unreachable',
    action: 'preserve-layout-allow-retry',
    preservePersistedIntent: true,
    clearStaleRuntime: true,
  },
  {
    id: 'load-layout-partial-or-ready',
    action: 'stream-available-preserve-bindings',
    preservePersistedIntent: true,
    clearStaleRuntime: true,
  },
  {
    id: 'clear-previous-failed-recovery-first',
    action: 'clear-failed-recovery-and-retry',
    preservePersistedIntent: true,
    clearStaleRuntime: true,
  },
  {
    id: 'reconnect-invalid-host-connection',
    action: 'reconnect-host-then-restore',
    preservePersistedIntent: true,
    clearStaleRuntime: true,
  },
  {
    id: 'focus-healthy-existing-stream',
    action: 'focus-existing',
    preservePersistedIntent: true,
    clearStaleRuntime: false,
  },
  {
    id: 'probe-or-rebuild-stalled-or-muted-stream',
    action: 'probe-keyframe-or-rebuild-receiver',
    preservePersistedIntent: true,
    clearStaleRuntime: false,
  },
  {
    id: 'release-and-restart-failed-or-absent-stream',
    action: 'release-and-restart',
    preservePersistedIntent: true,
    clearStaleRuntime: true,
  },
  {
    id: 'open-saved-app-exact-window',
    action: 'use-current-window',
    preservePersistedIntent: true,
    clearStaleRuntime: true,
  },
  {
    id: 'open-saved-app-rebind-window',
    action: 'rebind-window-and-stream',
    preservePersistedIntent: true,
    clearStaleRuntime: true,
  },
  {
    id: 'open-saved-app-unminimize-window',
    action: 'unminimize-and-stream',
    preservePersistedIntent: true,
    clearStaleRuntime: true,
  },
  {
    id: 'open-saved-app-launch-exited',
    action: 'launch-app-if-supported',
    preservePersistedIntent: true,
    clearStaleRuntime: true,
  },
  {
    id: 'open-saved-app-missing-window',
    action: 'preserve-layout-allow-retry',
    preservePersistedIntent: true,
    clearStaleRuntime: true,
  },
]);

/**
 * Evaluates the cross-platform recovery & re-entry decision table through the
 * pure Rust circuit module `zterm_network::stream_recovery` via zero-import
 * `network_wasm`. Persistent intent (Host / Application / Layout) is never
 * discarded except on explicit delete-layout.
 */
export function decideStreamIntentRecovery(facts: StreamIntentRecoveryFacts): StreamIntentRecoveryDecision {
  return evalNetworkWasm<StreamIntentRecoveryFacts, StreamIntentRecoveryDecision>(
    'stream_recovery_decide',
    facts,
  );
}
