import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MAX_TELEMETRY_EVENTS_PER_USER,
  TELEMETRY_EVENT_TTL_MS,
  TraversalRelayClientTelemetryStore,
} from './client-telemetry-store';

describe('TraversalRelayClientTelemetryStore', () => {
  it('deduplicates by eventId, overwrites spoofed deviceId, scopes by targetHostId, and persists acks', () => {
    const dir = mkdtempSync(join(tmpdir(), 'zterm-telemetry-store-test-'));
    const filePath = join(dir, 'client-telemetry.json');
    try {
      const now = Date.now();
      const store = new TraversalRelayClientTelemetryStore({ filePath });
      const res = store.ingestEvents(
        'u1',
        'verified-device',
        [
          {
            eventId: 'evt-a',
            deviceId: 'spoofed-device',
            platform: 'android',
            appVersion: '0.1.6.3881',
            targetHostId: 'host-a',
            trigger: 'connect-timeout',
            reason: 'timeout Bearer supersecret',
          },
          {
            eventId: 'evt-a',
            deviceId: 'verified-device',
            platform: 'android',
            appVersion: '0.1.6.3881',
            targetHostId: 'host-a',
            trigger: 'connect-timeout',
            reason: 'duplicate',
          },
          {
            eventId: 'evt-all',
            deviceId: 'verified-device',
            platform: 'harmony',
            appVersion: '0.1.6.3881',
            trigger: 'network-unreachable',
            reason: 'offline',
          },
        ],
        now,
      );
      expect(res.acceptedEventIds).toEqual(['evt-a', 'evt-a', 'evt-all']);
      expect(res.newlyStored).toHaveLength(2);
      expect(res.newlyStored[0]!.event.deviceId).toBe('verified-device');
      expect(res.newlyStored[0]!.event.reason).not.toContain('supersecret');

      expect(store.listPendingForHost('u1', 'host-a', { nowMs: now }).map((r) => r.event.eventId)).toEqual([
        'evt-a',
        'evt-all',
      ]);
      expect(store.listPendingForHost('u1', 'host-b', { nowMs: now }).map((r) => r.event.eventId)).toEqual([
        'evt-all',
      ]);

      const ack = store.ackForHost('u1', 'host-a', ['evt-a']);
      expect(ack.ackedCount).toBe(1);

      const reloaded = new TraversalRelayClientTelemetryStore({ filePath });
      expect(reloaded.listPendingForHost('u1', 'host-a', { nowMs: now }).map((r) => r.event.eventId)).toEqual([
        'evt-all',
      ]);
      expect(
        reloaded.listPendingForHost('u1', 'host-a', { includeAcked: true, nowMs: now }).map((r) => r.event.eventId),
      ).toEqual(['evt-a', 'evt-all']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('prunes expired events and caps retention per user', () => {
    const store = new TraversalRelayClientTelemetryStore();
    const base = Date.now() - TELEMETRY_EVENT_TTL_MS - 10_000;
    store.ingestEvents(
      'u1',
      'dev-1',
      [{ eventId: 'old-1', trigger: 'stream-stall', reason: 'stale' }],
      base,
    );
    const now = Date.now();
    expect(store.listPendingForHost('u1', 'host-1', { nowMs: now })).toHaveLength(0);

    for (let i = 0; i < MAX_TELEMETRY_EVENTS_PER_USER + 25; i += 1) {
      store.ingestEvents(
        'u1',
        'dev-1',
        [{ eventId: `evt-${i}`, trigger: 'stream-timeout', reason: `r-${i}` }],
        now + i,
      );
    }
    const list = store.listPendingForHost('u1', 'host-1', { limit: 200, nowMs: now + 500 });
    expect(list).toHaveLength(MAX_TELEMETRY_EVENTS_PER_USER);
    expect(list[0]!.event.eventId).toBe('evt-25');
  });
});
