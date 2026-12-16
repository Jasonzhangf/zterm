import { describe, expect, it } from 'vitest';
import {
  MAC_DIAG_SELF_TEST_PROBE_VERDICT_CHIPS,
  MAC_DIAG_SELF_TEST_PROBE_VERDICT_TABLE,
  MAC_DIAG_STORE_FLUSH_AND_CACHE_CHIPS,
  MAC_DIAG_STORE_FLUSH_AND_CACHE_TABLE,
  MAC_DIAG_TARGET_IDENTITY_CHIPS,
  MAC_DIAG_TARGET_IDENTITY_TABLE,
  MAC_DIAG_UPLOAD_ROUTE_CHIPS,
  MAC_DIAG_UPLOAD_ROUTE_TABLE,
  type MacDiagSelfTestProbeVerdictRow,
  type MacDiagStoreFlushAndCacheRow,
  type MacDiagTargetIdentityRow,
  type MacDiagUploadRouteRow,
} from './mac-network-diagnostics-chips';

describe('Wave 18D: mac-network-diagnostics Chip Spec 4-slot circuits', () => {
  it('enforces frozen Cold Tables and 2-stage Pure execution graphs across all 4 circuits', () => {
    expect(Object.isFrozen(MAC_DIAG_SELF_TEST_PROBE_VERDICT_TABLE)).toBe(true);
    expect(Object.isFrozen(MAC_DIAG_TARGET_IDENTITY_TABLE)).toBe(true);
    expect(Object.isFrozen(MAC_DIAG_UPLOAD_ROUTE_TABLE)).toBe(true);
    expect(Object.isFrozen(MAC_DIAG_STORE_FLUSH_AND_CACHE_TABLE)).toBe(true);

    for (const circuit of [
      MAC_DIAG_SELF_TEST_PROBE_VERDICT_CHIPS,
      MAC_DIAG_TARGET_IDENTITY_CHIPS,
      MAC_DIAG_UPLOAD_ROUTE_CHIPS,
      MAC_DIAG_STORE_FLUSH_AND_CACHE_CHIPS,
    ]) {
      const inspected = circuit.inspect();
      expect(inspected.execution).toHaveLength(2);
      expect(inspected.execution.every((step) => step.effect === 'Pure')).toBe(true);
    }
  });

  it('proves Cold-Table swap flips self-test probe verdict & detailMode without touching Chip code', () => {
    const hotInput = {
      probeKind: 'webrtc-turn-relay' as const,
      hasPrerequisiteConfig: true,
      hasRuntimeError: false,
      targetConfirmed: false,
    };

    expect(
      MAC_DIAG_SELF_TEST_PROBE_VERDICT_CHIPS.run(
        MAC_DIAG_SELF_TEST_PROBE_VERDICT_TABLE,
        hotInput,
      ),
    ).toEqual({
      ok: false,
      includeRtt: true,
      detailMode: 'turn-allocate-timeout',
    });

    const customTable: readonly MacDiagSelfTestProbeVerdictRow[] = Object.freeze(
      MAC_DIAG_SELF_TEST_PROBE_VERDICT_TABLE.map(
        (row): MacDiagSelfTestProbeVerdictRow =>
          row.probeKind === 'webrtc-turn-relay' && row.targetConfirmed === false
            ? {
                ...row,
                ok: true,
                detailMode: 'turn-relay-allocated',
              }
            : row,
      ),
    );

    expect(
      MAC_DIAG_SELF_TEST_PROBE_VERDICT_CHIPS.run(customTable, hotInput),
    ).toEqual({
      ok: true,
      includeRtt: true,
      detailMode: 'turn-relay-allocated',
    });
  });

  it('proves Cold-Table swap flips four-layer diagnostics target identity source', () => {
    const hotInput = {
      mode: 'daemon-host-id' as const,
      hasMatchedServerDaemonHostId: false,
      hasMatchedServerRelayHostId: true,
      hasRawTargetHost: true,
      isRawIpHost: false,
      hasMatchedServerName: false,
      hasNonDesktopActiveTargetTitle: false,
      hasDaemonBaseEndpoint: false,
      hasRelayBaseEndpoint: false,
    };

    expect(
      MAC_DIAG_TARGET_IDENTITY_CHIPS.run(
        MAC_DIAG_TARGET_IDENTITY_TABLE,
        hotInput,
      ),
    ).toBe('matched-relay-host-id');

    const customTable: readonly MacDiagTargetIdentityRow[] = Object.freeze(
      MAC_DIAG_TARGET_IDENTITY_TABLE.map(
        (row): MacDiagTargetIdentityRow =>
          row.mode === 'daemon-host-id'
          && row.hasPrimaryMatch === false
          && row.hasSecondaryMatch === true
            ? {
                ...row,
                source: 'raw-target-hostname',
              }
            : row,
      ),
    );

    expect(MAC_DIAG_TARGET_IDENTITY_CHIPS.run(customTable, hotInput)).toBe(
      'raw-target-hostname',
    );
  });

  it('proves Cold-Table swap flips upload endpoint & auth token precedence', () => {
    const hotInput = {
      hasProvenReportEndpoint: false,
      hasDaemonCandidateEndpoint: true,
      hasRelayBaseEndpoint: true,
      selectedEndpointMatchesRelayBase: false,
      hasRelayWsEndpoint: true,
      hasRelayAccessToken: true,
    };

    expect(
      MAC_DIAG_UPLOAD_ROUTE_CHIPS.run(MAC_DIAG_UPLOAD_ROUTE_TABLE, hotInput),
    ).toEqual({
      endpointSource: 'first-daemon-candidate',
      authTokenOrder: 'target-token-only',
      enableRelayWsFallback: true,
    });

    const customTable: readonly MacDiagUploadRouteRow[] = Object.freeze(
      MAC_DIAG_UPLOAD_ROUTE_TABLE.map(
        (row): MacDiagUploadRouteRow =>
          row.hasProvenReportEndpoint === false
          && row.hasDaemonCandidateEndpoint === true
          && row.selectedEndpointMatchesRelayBase === false
            ? {
                ...row,
                authTokenOrder: 'relay-token-then-target-token',
              }
            : row,
      ),
    );

    expect(MAC_DIAG_UPLOAD_ROUTE_CHIPS.run(customTable, hotInput)).toEqual({
      endpointSource: 'first-daemon-candidate',
      authTokenOrder: 'relay-token-then-target-token',
      enableRelayWsFallback: true,
    });
  });

  it('proves Cold-Table swap flips diagnostics store flush throttle & host reachability cache policy', () => {
    const hotInput = {
      mode: 'flush-schedule' as const,
      immediateFlushRequested: false,
      elapsedSinceLastFlushMs: 1200,
      hasPendingFlushTimer: false,
      reportAgeMs: 5000,
      isDaemonCheckId: true,
      hasParsedHost: true,
      hasExistingHostEntry: false,
      existingHostOk: false,
      candidateCheckOk: true,
    };

    expect(
      MAC_DIAG_STORE_FLUSH_AND_CACHE_CHIPS.run(
        MAC_DIAG_STORE_FLUSH_AND_CACHE_TABLE,
        hotInput,
      ),
    ).toBe('arm-delayed-flush-timer');

    const customTable: readonly MacDiagStoreFlushAndCacheRow[] = Object.freeze(
      MAC_DIAG_STORE_FLUSH_AND_CACHE_TABLE.map(
        (row): MacDiagStoreFlushAndCacheRow =>
          row.mode === 'flush-schedule'
          && row.shouldFlushImmediately === false
          && row.hasPendingFlushTimer === false
            ? {
                ...row,
                action: 'flush-now-and-clear-timer',
              }
            : row,
      ),
    );

    expect(
      MAC_DIAG_STORE_FLUSH_AND_CACHE_CHIPS.run(customTable, hotInput),
    ).toBe('flush-now-and-clear-timer');
  });
});
