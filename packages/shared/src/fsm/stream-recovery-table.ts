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
