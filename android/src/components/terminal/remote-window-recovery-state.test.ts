import { describe, expect, it } from 'vitest';
import { reduceRemoteWindowRecoveryDecision } from './remote-window-recovery-state';

describe('reduceRemoteWindowRecoveryDecision', () => {
  it('resets recovery when unlocked or streaming', () => {
    expect(reduceRemoteWindowRecoveryDecision({
      type: 'sync',
      locked: false,
      streamStatus: 'error',
      foregroundActive: true,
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
      foregroundActive: true,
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

  it('schedules stuck-start recovery for starting and awaiting statuses up to 3 attempts', () => {
    expect(reduceRemoteWindowRecoveryDecision({
      type: 'sync',
      locked: true,
      streamStatus: 'starting',
      foregroundActive: true,
      hasSession: true,
      online: true,
      attempt: 0,
    })).toMatchObject({
      phase: 'stuck-wait',
      delayMs: 10_000,
      fallbackToSmooth: true,
    });

    expect(reduceRemoteWindowRecoveryDecision({
      type: 'sync',
      locked: true,
      streamStatus: 'awaiting-first-frame',
      foregroundActive: true,
      hasSession: true,
      online: true,
      attempt: 3,
    })).toMatchObject({
      phase: 'exhausted',
      delayMs: null,
    });
  });

  it('waits for network online when offline and retries immediately on online event', () => {
    expect(reduceRemoteWindowRecoveryDecision({
      type: 'sync',
      locked: true,
      streamStatus: 'error',
      foregroundActive: true,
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
      foregroundActive: true,
      hasSession: true,
    })).toEqual({
      phase: 'idle',
      delayMs: null,
      fallbackToSmooth: true,
      resetAttempt: true,
      retryNow: true,
    });
  });

  it('applies bounded exponential backoff on error and stops at max attempts', () => {
    expect(reduceRemoteWindowRecoveryDecision({
      type: 'sync',
      locked: true,
      streamStatus: 'error',
      foregroundActive: true,
      hasSession: true,
      online: true,
      attempt: 0,
    })).toMatchObject({
      phase: 'backoff-scheduled',
      delayMs: 1000,
      fallbackToSmooth: false,
    });

    expect(reduceRemoteWindowRecoveryDecision({
      type: 'sync',
      locked: true,
      streamStatus: 'error',
      foregroundActive: true,
      hasSession: true,
      online: true,
      attempt: 5,
    })).toMatchObject({
      phase: 'exhausted',
      delayMs: null,
    });
  });
});
