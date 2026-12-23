import { describe, expect, it } from 'vitest';
import {
  applyBitrateToResolution,
  applyNetworkRouteEvent,
  createClientLinkTelemetryState,
  createInitialNetworkRouteMemory,
  createRemoteWindowAbrState,
  evaluateClientLinkTelemetry,
  evaluateMediaStallRecovery,
  getLockedNetworkPolicyInfo,
  getNetworkChipsWasmDiagnostics,
  rankTraversalCandidates,
  resolveAutoRouteRecommendation,
  resolveClientCodecNegotiation,
  selectBestRouteCandidate,
  stepRemoteWindowAbr,
} from '../index';

describe('zterm-network synchronous zero-import WASM runtime', () => {
  it('loads with zero host imports and verifies the locked 59658b28 baseline SHA-256', () => {
    const policy = getLockedNetworkPolicyInfo();
    expect(policy.baselineCommit).toBe('59658b28');
    expect(policy.lockStatus).toBe('LOCKED_VERIFIED');
    expect(policy.baselineSha256).toBe(
      'f441a4b44dec2d12263e9981c94716ed3ed9deeedf4b01c0f6fda57ca3e4b2ea',
    );
    expect(policy.activeSha256).toBe(policy.baselineSha256);

    const diag = getNetworkChipsWasmDiagnostics();
    expect(diag.abiVersion).toBe(1);
    expect(diag.importCount).toBe(0);
    expect(diag.instantiationCount).toBe(1);
  });

  it('routes every route and ABR decision directly through Rust WASM (zero JS fallback)', () => {
    const before = getNetworkChipsWasmDiagnostics().callCount;
    let delta = 0;

    const mem = createInitialNetworkRouteMemory('auto', 1_000);
    applyNetworkRouteEvent(mem, { type: 'USER_START' }, { nowMs: 1_000 });
    delta += 1;
    expect(getNetworkChipsWasmDiagnostics().callCount).toBe(before + delta);

    selectBestRouteCandidate(mem, [
      { id: 'lan', kind: 'lan', rttMs: 2, lossPct: 0, available: true },
      { id: 'relay', kind: 'relay', rttMs: 40, lossPct: 0, available: true },
    ]);
    delta += 1;
    expect(getNetworkChipsWasmDiagnostics().callCount).toBe(before + delta);

    const ranked = rankTraversalCandidates([
      { id: 'r', path: 'rtc-relay', extra: 'keep-relay' },
      { id: 'l', path: 'lan', extra: 'keep-lan' },
    ]);
    delta += 1;
    expect(ranked[0]?.extra).toBe('keep-lan');
    expect(ranked[1]?.extra).toBe('keep-relay');
    expect(getNetworkChipsWasmDiagnostics().callCount).toBe(before + delta);

    evaluateMediaStallRecovery({ framesDecodedDelta: 0, pliDelta: 1, freezeDelta: 0, stalledTicks: 1 });
    delta += 1;
    expect(getNetworkChipsWasmDiagnostics().callCount).toBe(before + delta);

    stepRemoteWindowAbr(createRemoteWindowAbrState(4_000_000), {
      packetLossPct: 0,
      rttMs: 20,
      targetBitrateBps: 4_000_000,
      targetFps: 30,
      baseGopSec: 6,
      userLockedGop: false,
    });
    delta += 1;
    expect(getNetworkChipsWasmDiagnostics().callCount).toBe(before + delta);

    evaluateClientLinkTelemetry(createClientLinkTelemetryState(), {
      downlinkBps: 2_000_000,
      packetLossPct: 0,
      rttMs: 15,
      decodedFps: 30,
      decoderStalled: false,
    });
    delta += 1;
    expect(getNetworkChipsWasmDiagnostics().callCount).toBe(before + delta);

    resolveClientCodecNegotiation('auto', [{ mimeType: 'video/H264' }]);
    delta += 1;
    expect(getNetworkChipsWasmDiagnostics().callCount).toBe(before + delta);

    applyBitrateToResolution(1920, 1080, 1_000_000, 'smooth', { atFinalStage: true, currentScale: 1.0 });
    delta += 1;
    expect(getNetworkChipsWasmDiagnostics().callCount).toBe(before + delta);

    resolveAutoRouteRecommendation({
      routePolicy: 'auto',
      lossAttribution: 'healthy',
      rttMs: 20,
      baselineRttMs: 20,
      pathLabel: 'lan',
      routeDegradedStreak: 0,
      alreadyOverridden: false,
      probes: [],
    });
    delta += 1;
    expect(getNetworkChipsWasmDiagnostics().callCount).toBe(before + delta);
  });
});
