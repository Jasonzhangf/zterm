import { describe, expect, it } from 'vitest';
import {
  decideRemoteWindowReconnectCopy,
  formatRemoteWindowReconnectUserCopy,
  reduceRemoteWindowRecoveryDecision,
} from './remote-window-recovery-state';

describe('reduceRemoteWindowRecoveryDecision', () => {
  it('resets recovery when unlocked or streaming', () => {
    expect(reduceRemoteWindowRecoveryDecision({
      type: 'sync',
      locked: false,
      streamStatus: 'error',
      hasSession: true,
      online: true,
      attempt: 2,
    })).toEqual({
      phase: 'idle',
      delayMs: null,
      fallbackToSmooth: false,
      resetAttempt: true,
      retryNow: false,
    });

    expect(reduceRemoteWindowRecoveryDecision({
      type: 'sync',
      locked: true,
      streamStatus: 'streaming',
      hasSession: true,
      online: true,
      attempt: 3,
    })).toEqual({
      phase: 'idle',
      delayMs: null,
      fallbackToSmooth: false,
      resetAttempt: true,
      retryNow: false,
    });
  });

  it.each(['starting', 'awaiting-first-data', 'awaiting-first-frame'])('keeps %s in flight', (streamStatus) => {
    expect(reduceRemoteWindowRecoveryDecision({
      type: 'sync', locked: true, streamStatus, hasSession: true, online: true, attempt: 0,
    })).toMatchObject({ phase: 'idle', delayMs: null, retryNow: false, resetAttempt: false });
  });

  it('preserves the attempt budget through starting and resets only after verified streaming', () => {
    expect(reduceRemoteWindowRecoveryDecision({
      type: 'sync', locked: true, streamStatus: 'starting', hasSession: true, online: true, attempt: 3,
    })).toMatchObject({ phase: 'idle', resetAttempt: false });
    expect(reduceRemoteWindowRecoveryDecision({
      type: 'sync', locked: true, streamStatus: 'error', hasSession: true, online: true, attempt: 3,
    })).toMatchObject({ phase: 'backoff-scheduled', delayMs: 1200, resetAttempt: false });
    expect(reduceRemoteWindowRecoveryDecision({
      type: 'sync', locked: true, streamStatus: 'streaming', hasSession: true, online: true, attempt: 3,
    })).toMatchObject({ phase: 'idle', resetAttempt: true });
  });

  it('waits for network online when offline and retries immediately on online event', () => {
    expect(reduceRemoteWindowRecoveryDecision({
      type: 'sync',
      locked: true,
      streamStatus: 'error',
      hasSession: true,
      online: false,
      attempt: 1,
    })).toMatchObject({
      phase: 'awaiting-online',
      delayMs: null,
    });

    expect(reduceRemoteWindowRecoveryDecision({
      type: 'online',
      locked: true,
      streamStatus: 'error',
      hasSession: true,
    })).toEqual({
      phase: 'idle',
      delayMs: null,
      fallbackToSmooth: false,
      resetAttempt: true,
      retryNow: true,
    });
  });

  it('routes foreground resume through the bounded error recovery decision', () => {
    expect(reduceRemoteWindowRecoveryDecision({
      type: 'foreground-resume',
      locked: true,
      streamStatus: 'error',
      hasSession: true,
      transportReady: true,
    })).toEqual({
      phase: 'idle',
      delayMs: null,
      fallbackToSmooth: false,
      resetAttempt: true,
      retryNow: true,
    });
    expect(reduceRemoteWindowRecoveryDecision({
      type: 'foreground-resume',
      locked: true,
      streamStatus: 'error',
      hasSession: true,
      transportReady: false,
    })).toMatchObject({ retryNow: false });
  });

  it('applies bounded exponential backoff on error and stops at max attempts', () => {
    expect(reduceRemoteWindowRecoveryDecision({
      type: 'sync',
      locked: true,
      streamStatus: 'error',
      hasSession: true,
      online: true,
      attempt: 0,
    })).toMatchObject({
      phase: 'backoff-scheduled',
      delayMs: 80,
      fallbackToSmooth: false,
    });

    expect(reduceRemoteWindowRecoveryDecision({
      type: 'sync',
      locked: true,
      streamStatus: 'error',
      hasSession: true,
      online: true,
      attempt: 8,
    })).toMatchObject({
      phase: 'exhausted',
      delayMs: null,
    });
  });

  it('keeps reconnect copy silent during the grace window and maps internal statuses to plain copy', () => {
    expect(decideRemoteWindowReconnectCopy({
      recovering: true,
      hasFrozenScene: false,
      silentRetryActive: false,
      graceElapsed: false,
    })).toMatchObject({
      showReconnectCopy: false,
      showManualActions: false,
    });
    expect(decideRemoteWindowReconnectCopy({
      recovering: true,
      hasFrozenScene: true,
      silentRetryActive: false,
      graceElapsed: false,
    })).toMatchObject({
      holdFrozenBackground: true,
      showReconnectCopy: false,
      showManualActions: false,
    });
    expect(decideRemoteWindowReconnectCopy({
      recovering: true,
      hasFrozenScene: true,
      silentRetryActive: false,
      graceElapsed: true,
    })).toMatchObject({
      holdFrozenBackground: true,
      showReconnectCopy: true,
      showManualActions: true,
    });
    expect(formatRemoteWindowReconnectUserCopy('awaiting-first-data', true)).toBe('正在重连…');
    expect(formatRemoteWindowReconnectUserCopy('awaiting-first-data', false)).toBe('正在连接…');
    expect(formatRemoteWindowReconnectUserCopy('awaiting-first-frame', true)).toBe('正在重连…');
    expect(formatRemoteWindowReconnectUserCopy('error', true)).toBe('连接已断开');
  });
});
