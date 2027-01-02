import { describe, expect, it } from 'vitest';
import {
  REMOTE_WINDOW_ESCALATION_ATTEMPT_TABLE,
  REMOTE_WINDOW_LIVENESS_VERDICT_TABLE,
  REMOTE_WINDOW_NON_RETRYABLE_ERROR_TABLE,
  decideRemoteWindowLivenessVerdict,
  decideRemoteWindowReconnectCopy,
  formatRemoteWindowReconnectUserCopy,
  isRemoteWindowNonRetryableError,
  reduceRemoteWindowRecoveryDecision,
  shouldEscalateRemoteWindowRecovery,
} from './remote-window-recovery-state';
import {
  isRemoteWindowVideoStatsSampleAlive,
  probeRemoteWindowStatsSampleWithTimeout,
} from './remote-window-overlay-projection';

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
    })).toMatchObject({ phase: 'backoff-scheduled', delayMs: 800, resetAttempt: false });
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

  it('evaluates liveness verdicts fail-closed via table and supports table swaps', async () => {
    expect(isRemoteWindowVideoStatsSampleAlive(null)).toBe(false);
    expect(isRemoteWindowVideoStatsSampleAlive(undefined)).toBe(false);
    expect(isRemoteWindowVideoStatsSampleAlive({ peerConnectionState: 'disconnected', receivedBitrateBps: 1000, framesPerSecond: 30 })).toBe(false);
    expect(isRemoteWindowVideoStatsSampleAlive({ peerConnectionState: 'connected', receivedBitrateBps: 0, framesPerSecond: 0 })).toBe(false);
    expect(isRemoteWindowVideoStatsSampleAlive({ peerConnectionState: 'connected', receivedBitrateBps: 1000, framesPerSecond: 30 })).toBe(true);
    await expect(probeRemoteWindowStatsSampleWithTimeout(async () => { throw new Error('stats failed'); }, () => true)).resolves.toBe(false);

    const swapped = REMOTE_WINDOW_LIVENESS_VERDICT_TABLE.map((row) =>
      row.hasSample === false ? { ...row, alive: true } : row,
    );
    expect(decideRemoteWindowLivenessVerdict({ hasSample: false, peerDead: null, zeroBitrateAndNoFps: null }, swapped)).toBe(true);
  });

  it('evaluates non-retryable error suppression and escalation attempts from declarative tables', () => {
    expect(isRemoteWindowNonRetryableError('已被其他设备占用')).toBe(true);
    expect(isRemoteWindowNonRetryableError('remote_window_screen_recording_denied')).toBe(true);
    expect(isRemoteWindowNonRetryableError('network timeout')).toBe(false);
    const swappedErrors = REMOTE_WINDOW_NON_RETRYABLE_ERROR_TABLE.map((row) =>
      row.marker === '已锁屏' ? { ...row, suppress: false } : row,
    );
    expect(isRemoteWindowNonRetryableError('已锁屏', swappedErrors)).toBe(false);

    expect(shouldEscalateRemoteWindowRecovery(0)).toBe(false);
    expect(shouldEscalateRemoteWindowRecovery(1)).toBe(true);
    expect(shouldEscalateRemoteWindowRecovery(4)).toBe(true);
    const swappedEscalation = REMOTE_WINDOW_ESCALATION_ATTEMPT_TABLE.map((row) =>
      row.attempt === 1 ? { ...row, escalate: false } : row,
    );
    expect(shouldEscalateRemoteWindowRecovery(1, swappedEscalation)).toBe(false);
  });
});
