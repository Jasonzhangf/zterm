import { describe, expect, it } from 'vitest';
import {
  CLIENT_FAILURE_TELEMETRY_LIMITS,
  CLIENT_FAILURE_TELEMETRY_SCHEMA_VERSION,
  sanitizeClientFailureTelemetryEvent,
  scrubTelemetryText,
} from './client-failure-telemetry';

describe('client-failure-telemetry contract', () => {
  it('scrubs bearer and key-value secrets and truncates long text', () => {
    const raw =
      'connect failed Bearer eyJhbGciOiJIUzI1NiJ9.abc.def ' +
      'token=secret123 accessToken=acc456 authToken="auth789" ' +
      'signalToken=sig000 password=pw! credential=cred1';
    const scrubbed = scrubTelemetryText(raw, 400);
    expect(scrubbed).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(scrubbed).not.toContain('secret123');
    expect(scrubbed).not.toContain('acc456');
    expect(scrubbed).not.toContain('auth789');
    expect(scrubbed).not.toContain('sig000');
    expect(scrubbed).not.toContain('pw!');
    expect(scrubbed).not.toContain('cred1');
    expect(scrubbed).toContain('Bearer [REDACTED]');
    expect(scrubbed).toContain('token=[REDACTED]');

    const long = 'x'.repeat(500);
    const truncated = scrubTelemetryText(long, 60);
    expect(truncated.length).toBeLessThanOrEqual(60);
    expect(truncated.endsWith('...[truncated]')).toBe(true);
  });

  it('rejects missing required fields or unknown triggers', () => {
    expect(sanitizeClientFailureTelemetryEvent(null)).toBeNull();
    expect(sanitizeClientFailureTelemetryEvent({ eventId: 'e1', trigger: 'connect-timeout' })).toBeNull();
    expect(sanitizeClientFailureTelemetryEvent({ deviceId: 'd1', trigger: 'connect-timeout' })).toBeNull();
    expect(
      sanitizeClientFailureTelemetryEvent({
        eventId: 'e1',
        deviceId: 'd1',
        trigger: 'unknown-trigger',
      }),
    ).toBeNull();
  });

  it('sanitizes attempts, strips secret keys from extra, and enforces bounds', () => {
    const attempts = Array.from({ length: 20 }, (_, i) => ({
      kind: 'ws',
      path: `path-${i}`,
      stage: 'connect',
      ok: false,
      reason: `failed token=t-${i}`,
      rttMs: 123.4,
    }));
    const event = sanitizeClientFailureTelemetryEvent(
      {
        eventId: 'evt-1',
        deviceId: 'dev-1',
        deviceName: 'Phone',
        platform: 'android',
        appVersion: '0.1.6.3881',
        targetHostId: 'mac-studio',
        trigger: 'connect-timeout',
        reason: 'timed out with Authorization Bearer topsecretvalue',
        network: { online: true, effectiveType: '4g', relayWsConnected: false },
        traversalDiagnostics: {
          stage: 'error',
          reason: 'all failed authToken=xyz',
          attempts,
        },
        foregroundResume: {
          epoch: 3,
          phase: 'failed',
          waitingResource: 'ws',
          localStates: { wsReadyState: 'CLOSED', token: 'leak' },
          durationsMs: { wsProbeMs: 4500.8 },
        },
        extra: {
          token: 'nope',
          authToken: 'nope',
          accessToken: 'nope',
          signalToken: 'nope',
          password: 'nope',
          credential: 'nope',
          targetKey: 'mac-studio:3333',
          pad: 'a'.repeat(240),
          pad2: 'b'.repeat(240),
          pad3: 'c'.repeat(240),
          pad4: 'd'.repeat(240),
          pad5: 'e'.repeat(240),
        },
      },
      1_700_000_000_000,
    );

    expect(event).not.toBeNull();
    expect(event!.schemaVersion).toBe(CLIENT_FAILURE_TELEMETRY_SCHEMA_VERSION);
    expect(event!.occurredAtMs).toBe(1_700_000_000_000);
    expect(event!.reason).not.toContain('topsecretvalue');
    expect(event!.traversalDiagnostics?.reason).not.toContain('xyz');
    expect(event!.traversalDiagnostics?.attempts).toHaveLength(
      CLIENT_FAILURE_TELEMETRY_LIMITS.maxAttempts,
    );
    expect(event!.traversalDiagnostics?.attempts?.[0]?.reason).not.toContain('t-0');
    expect(event!.foregroundResume?.localStates?.token).toBeUndefined();
    expect(event!.foregroundResume?.durationsMs?.wsProbeMs).toBe(4501);
    expect(event!.extra?.token).toBeUndefined();
    expect(event!.extra?.authToken).toBeUndefined();
    expect(event!.extra?.accessToken).toBeUndefined();
    expect(event!.extra?.signalToken).toBeUndefined();
    expect(event!.extra?.password).toBeUndefined();
    expect(event!.extra?.credential).toBeUndefined();
    expect(event!.extra?.targetKey).toBe('mac-studio:3333');
    expect(JSON.stringify(event!.extra).length).toBeLessThanOrEqual(
      CLIENT_FAILURE_TELEMETRY_LIMITS.maxExtraChars,
    );
  });
});
