import { describe, expect, it } from 'vitest';
import {
  decideStreamIntentRecovery,
  STREAM_INTENT_RECOVERY_ROWS,
  type StreamConnectionHealth,
  type StreamMediaHealth,
  type StreamRecoveryTaskState,
  type StreamRecoveryUserOp,
  type StreamWindowMatch,
} from './stream-recovery-table';

describe('stream-recovery-table', () => {
  it('evaluates every fact combination uniquely without ambiguity and preserves persisted intent unless explicitly deleted', () => {
    const ops: StreamRecoveryUserOp[] = [
      'delete-layout',
      'load-layout',
      'open-saved-app',
      'reselect-same-app',
      'recover-stream',
      'retry',
    ];
    const connectionStates: StreamConnectionHealth[] = ['valid', 'invalid'];
    const recoveryStates: StreamRecoveryTaskState[] = ['idle', 'in-progress', 'failed'];
    const streamHealths: StreamMediaHealth[] = ['healthy', 'stalled-or-muted', 'failed-or-stale', 'none'];
    const windowMatches: StreamWindowMatch[] = ['exact', 'rebound-by-app', 'minimized', 'app-exited-launchable', 'missing'];
    const matchedIds = new Set<string>();

    for (const op of ops) {
      for (const hostReachable of [false, true]) {
        for (const layoutPartialMissing of [false, true]) {
          for (const connectionState of connectionStates) {
            for (const recoveryState of recoveryStates) {
              for (const streamHealth of streamHealths) {
                for (const windowMatch of windowMatches) {
                  const decision = decideStreamIntentRecovery({
                    op,
                    hostReachable,
                    layoutPartialMissing,
                    connectionState,
                    recoveryState,
                    streamHealth,
                    windowMatch,
                  });
                  matchedIds.add(decision.id);
                  if (op === 'delete-layout') {
                    expect(decision.action).toBe('delete-persisted-layout');
                    expect(decision.preservePersistedIntent).toBe(false);
                  } else {
                    expect(decision.preservePersistedIntent).toBe(true);
                  }
                }
              }
            }
          }
        }
      }
    }

    expect(matchedIds.size).toBe(STREAM_INTENT_RECOVERY_ROWS.length);
  });

  it('maps canonical recovery & re-selection scenarios accurately', () => {
    const base = {
      hostReachable: true,
      layoutPartialMissing: false,
      connectionState: 'valid' as const,
      recoveryState: 'idle' as const,
      streamHealth: 'none' as const,
      windowMatch: 'exact' as const,
    };

    expect(decideStreamIntentRecovery({ ...base, op: 'reselect-same-app', streamHealth: 'healthy' }).action).toBe('focus-existing');
    expect(decideStreamIntentRecovery({ ...base, op: 'reselect-same-app', streamHealth: 'failed-or-stale' }).action).toBe('release-and-restart');
    expect(decideStreamIntentRecovery({ ...base, op: 'recover-stream', streamHealth: 'stalled-or-muted' }).action).toBe('probe-keyframe-or-rebuild-receiver');
    expect(decideStreamIntentRecovery({ ...base, op: 'open-saved-app', connectionState: 'invalid' }).action).toBe('reconnect-host-then-restore');
    expect(decideStreamIntentRecovery({ ...base, op: 'open-saved-app', windowMatch: 'exact' }).action).toBe('use-current-window');
    expect(decideStreamIntentRecovery({ ...base, op: 'open-saved-app', windowMatch: 'rebound-by-app' }).action).toBe('rebind-window-and-stream');
    expect(decideStreamIntentRecovery({ ...base, op: 'open-saved-app', windowMatch: 'minimized' }).action).toBe('unminimize-and-stream');
    expect(decideStreamIntentRecovery({ ...base, op: 'open-saved-app', windowMatch: 'app-exited-launchable' }).action).toBe('launch-app-if-supported');
    expect(decideStreamIntentRecovery({ ...base, op: 'retry', recoveryState: 'failed' }).action).toBe('clear-failed-recovery-and-retry');
    expect(decideStreamIntentRecovery({ ...base, op: 'load-layout', layoutPartialMissing: true }).action).toBe('stream-available-preserve-bindings');
    expect(decideStreamIntentRecovery({ ...base, op: 'load-layout', hostReachable: false }).action).toBe('preserve-layout-allow-retry');
    expect(decideStreamIntentRecovery({ ...base, op: 'delete-layout' }).action).toBe('delete-persisted-layout');
  });
});
