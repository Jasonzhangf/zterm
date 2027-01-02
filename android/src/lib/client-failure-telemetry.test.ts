// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  flushClientFailureTelemetry,
  getQueuedClientFailureTelemetryEvents,
  recordClientFailureTelemetry,
  registerClientFailureTelemetryRuntime,
  resetClientFailureTelemetryForTests,
  startForegroundResumeTelemetryObserver,
  type ClientFailureTelemetryTransport,
} from './client-failure-telemetry';
import {
  markForegroundResumeFailed,
  markForegroundResumeFirstFrame,
  markForegroundResumeStart,
  resetForegroundResumeTelemetryForTest,
} from './foreground-resume-telemetry';
import { readTraversalRelayAccountState, writeTraversalRelayAccountState } from './traversal-relay-client';

function seedRelayAccount() {
  writeTraversalRelayAccountState({
    username: 'tester',
    password: '',
    relayBaseUrl: 'https://relay.example.test:18443',
    accessToken: 'relay-token-abc',
    user: { id: 'u-1', username: 'tester', createdAt: '2027-01-01T00:00:00.000Z' },
    deviceId: 'zterm-android-test-1',
    deviceName: 'Pixel Test',
    platform: 'android',
    devices: [],
    directory: null,
    updatedAt: Date.now(),
  });
}

describe('client-failure-telemetry outbox', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    localStorage.clear();
    resetClientFailureTelemetryForTests();
    resetForegroundResumeTelemetryForTest();
    seedRelayAccount();
    registerClientFailureTelemetryRuntime({
      readRelayAccount: () => {
        const account = readTraversalRelayAccountState();
        if (!account) return null;
        return {
          relayBaseUrl: account.relayBaseUrl,
          accessToken: account.accessToken,
          deviceId: account.deviceId,
          deviceName: account.deviceName,
          platform: account.platform,
        };
      },
      readAppVersion: () => '0.1.6.3881',
    });
  });

  afterEach(() => {
    registerClientFailureTelemetryRuntime(null);
    resetClientFailureTelemetryForTests();
    resetForegroundResumeTelemetryForTest();
    writeTraversalRelayAccountState(null);
    vi.useRealTimers();
  });

  it('queues offline failures persistently, deduplicates within cooldown, and flushes when reachable', async () => {
    let online = false;
    const calls: Array<{ url: string; accessToken: string; deviceId: string; count: number; reason: string }> = [];
    const transport: ClientFailureTelemetryTransport = {
      async postBatch(input) {
        calls.push({
          url: input.url,
          accessToken: input.accessToken,
          deviceId: input.deviceId,
          count: input.events.length,
          reason: input.events[0]?.reason ?? '',
        });
        if (!online) return { ok: false, status: 0 };
        return { ok: true, status: 200, acceptedEventIds: input.events.map((e) => e.eventId) };
      },
    };

    const first = recordClientFailureTelemetry(
      {
        trigger: 'connect-timeout',
        targetHostId: 'mac-studio',
        reason: 'connect timed out token=should-be-redacted',
        nowMs: 100_000,
      },
      { transport, skipFlush: true },
    );
    const dup = recordClientFailureTelemetry(
      {
        trigger: 'connect-timeout',
        targetHostId: 'mac-studio',
        reason: 'connect timed out token=should-be-redacted',
        nowMs: 105_000,
      },
      { transport, skipFlush: true },
    );
    expect(first).not.toBeNull();
    expect(dup).toBeNull();
    expect(first!.reason).not.toContain('should-be-redacted');

    const failRes = await flushClientFailureTelemetry({ transport });
    expect(failRes.status).toBe('failed');
    expect(failRes.remaining).toBe(1);
    expect(getQueuedClientFailureTelemetryEvents(105_000)).toHaveLength(1);

    online = true;
    const okRes = await flushClientFailureTelemetry({ transport, force: true });
    expect(okRes.status).toBe('ok');
    expect(okRes.flushed).toBe(1);
    expect(okRes.remaining).toBe(0);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({
      url: 'https://relay.example.test:18443/relay/api/telemetry/client-events',
      accessToken: 'relay-token-abc',
      deviceId: 'zterm-android-test-1',
      count: 1,
    });
    expect(calls[1]!.reason).not.toContain('should-be-redacted');
  });

  it('drops poison-pill 400 batches and pauses on 401 until forced', async () => {
    const badTransport: ClientFailureTelemetryTransport = {
      postBatch: async () => ({ ok: false, status: 400 }),
    };
    recordClientFailureTelemetry(
      { trigger: 'network-unreachable', reason: 'malformed', nowMs: 200_000 },
      { transport: badTransport, skipFlush: true },
    );
    const dropRes = await flushClientFailureTelemetry({ transport: badTransport });
    expect(dropRes.status).toBe('dropped');
    expect(dropRes.remaining).toBe(0);

    const authFailTransport: ClientFailureTelemetryTransport = {
      postBatch: async () => ({ ok: false, status: 401 }),
    };
    recordClientFailureTelemetry(
      { trigger: 'stream-timeout', reason: 'rtc timeout', nowMs: 300_000 },
      { transport: authFailTransport, skipFlush: true },
    );
    const authRes = await flushClientFailureTelemetry({ transport: authFailTransport });
    expect(authRes.status).toBe('paused');
    expect(authRes.remaining).toBe(1);
    const stillPaused = await flushClientFailureTelemetry({ transport: authFailTransport });
    expect(stillPaused.status).toBe('paused');
  });

  it('bounds outbox size to 30 events and evicts oldest', () => {
    for (let i = 0; i < 40; i += 1) {
      recordClientFailureTelemetry(
        { trigger: 'connect-timeout', targetHostId: `host-${i}`, reason: `err-${i}`, nowMs: 400_000 + i },
        { skipFlush: true },
      );
    }
    const queued = getQueuedClientFailureTelemetryEvents(400_100);
    expect(queued).toHaveLength(30);
    expect(queued[0]!.targetHostId).toBe('host-10');
    expect(queued[29]!.targetHostId).toBe('host-39');
  });

  it('observes foreground resume failures and slow completions', () => {
    const stop = startForegroundResumeTelemetryObserver();
    try {
      markForegroundResumeStart('test', 1000);
      markForegroundResumeFailed('ws-stall', 6000);
      const afterFail = getQueuedClientFailureTelemetryEvents();
      expect(afterFail.some((e) => e.trigger === 'foreground-resume-timeout')).toBe(true);

      markForegroundResumeStart('test-slow', 10_000);
      markForegroundResumeFirstFrame(16_500);
      const afterSlow = getQueuedClientFailureTelemetryEvents();
      expect(afterSlow.some((e) => e.trigger === 'foreground-resume-slow')).toBe(true);
    } finally {
      stop();
    }
  });
});
