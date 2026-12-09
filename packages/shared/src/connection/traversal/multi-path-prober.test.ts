import { describe, expect, it } from 'vitest';
import {
  applyPostSwitchRollbackPenalty,
  computePathQualityScore,
  createInitialPathHealth,
  createMultiPathBackgroundProber,
  createPostSwitchGuard,
  evaluatePostSwitchHealth,
  isPathDueForProbe,
  recordActivePathTelemetry,
  recordMultiPathProbeResult,
  selectBestHealthyPath,
  type MachinePathCandidate,
} from './multi-path-prober';

const LAN: MachinePathCandidate = { id: 'lan', kind: 'lan', label: 'LAN 192.168.0.3', url: 'http://192.168.0.3:3333' };
const WEBRTC: MachinePathCandidate = { id: 'webrtc', kind: 'webrtc-p2p', label: 'WebRTC UDP 打洞', url: 'rtc://p2p' };
const TAILSCALE: MachinePathCandidate = { id: 'ts', kind: 'tailscale', label: 'Tailscale 100.66.1.82', url: 'http://100.66.1.82:3333' };
const RELAY: MachinePathCandidate = { id: 'relay', kind: 'relay', label: 'Relay', url: 'https://relay.codewhisper.cc:18443' };

describe('multi-path background prober, quality scoring, fallback upgrade, and post-switch rollback', () => {
  it('backs off unreachable paths with exponential cooldown instead of hammering them', () => {
    let lan = createInitialPathHealth(LAN);
    lan = recordMultiPathProbeResult(lan, { ok: false, rttMs: 4000, error: 'timeout' }, 1_000);
    expect(lan.status).toBe('cooldown');
    expect(isPathDueForProbe(lan, 5_000)).toBe(false);
    expect(isPathDueForProbe(lan, 11_000)).toBe(true);

    lan = recordMultiPathProbeResult(lan, { ok: false, rttMs: 4000, error: 'timeout' }, 11_000);
    lan = recordMultiPathProbeResult(lan, { ok: false, rttMs: 4000, error: 'timeout' }, 31_000);
    expect(lan.status).toBe('unreachable');
    expect(lan.cooldownUntilMs).toBe(71_000);
  });

  it('prefers WebRTC P2P over Tailscale and Relay when real quality is high, and upgrades back from Relay after 3 healthy probes', () => {
    let relay = recordActivePathTelemetry(createInitialPathHealth(RELAY), { rttMs: 90, bandwidthBps: 5_000_000, lossPct: 0.5 }, 1_000);
    let webrtc = recordMultiPathProbeResult(createInitialPathHealth(WEBRTC), { ok: true, rttMs: 22, bandwidthBps: 22_000_000, lossPct: 0 }, 1_000);
    let ts = recordMultiPathProbeResult(createInitialPathHealth(TAILSCALE), { ok: true, rttMs: 28, bandwidthBps: 18_000_000, lossPct: 0 }, 1_000);

    expect(computePathQualityScore(webrtc)).toBeGreaterThan(computePathQualityScore(ts));
    expect(computePathQualityScore(ts)).toBeGreaterThan(computePathQualityScore(relay));

    // Only 1 probe so far -> hold on current Relay (hysteresis)
    const hold = selectBestHealthyPath([relay, webrtc, ts], 'relay', 'direct-preferred');
    expect(hold.shouldSwitch).toBe(false);

    // After 3 consecutive healthy probes -> upgrade back from Relay to WebRTC P2P
    webrtc = recordMultiPathProbeResult(webrtc, { ok: true, rttMs: 20, bandwidthBps: 24_000_000, lossPct: 0 }, 2_000);
    webrtc = recordMultiPathProbeResult(webrtc, { ok: true, rttMs: 21, bandwidthBps: 24_000_000, lossPct: 0 }, 3_000);
    const upgrade = selectBestHealthyPath([relay, webrtc, ts], 'relay', 'direct-preferred');
    expect(upgrade.shouldSwitch).toBe(true);
    expect(upgrade.recommendedPathId).toBe('webrtc');
  });

  it('rolls back automatically when a newly switched path performs worse than the previous path', () => {
    let ts = recordActivePathTelemetry(createInitialPathHealth(TAILSCALE), { rttMs: 20, bandwidthBps: 18_000_000, lossPct: 0 }, 1_000);
    const prevScore = computePathQualityScore(ts);
    let guard = createPostSwitchGuard({
      previousPathId: 'ts',
      previousScore: prevScore,
      previousLossPct: 0,
      newPathId: 'webrtc',
      nowMs: 2_000,
    });

    // Newly switched WebRTC path suffers high packet loss & low throughput
    let webrtc = recordActivePathTelemetry(createInitialPathHealth(WEBRTC), { rttMs: 180, bandwidthBps: 1_500_000, lossPct: 12 }, 3_000);
    const v1 = evaluatePostSwitchHealth(guard, webrtc);
    expect(v1.verdict).toBe('observing');
    if (v1.verdict === 'observing') guard = v1.guard;

    webrtc = recordActivePathTelemetry(webrtc, { rttMs: 210, bandwidthBps: 1_200_000, lossPct: 14 }, 4_000);
    const v2 = evaluatePostSwitchHealth(guard, webrtc);
    expect(v2.verdict).toBe('rollback');
    if (v2.verdict === 'rollback') {
      expect(v2.rollbackToPathId).toBe('ts');
      const penalized = applyPostSwitchRollbackPenalty(webrtc, 4_000, v2.reason);
      expect(penalized.status).toBe('cooldown');
      expect(isPathDueForProbe(penalized, 10_000)).toBe(false);
    }
  });

  it('uses low-frequency cadence while disconnected and increases cadence when connected', () => {
    const prober = createMultiPathBackgroundProber({
      candidates: [LAN, WEBRTC, TAILSCALE],
      probeCandidate: async () => ({ ok: true, rttMs: 20 }),
      idleIntervalMs: 30_000,
      connectedIntervalMs: 8_000,
      initialConnected: false,
    });
    expect(prober.getIntervalMs()).toBe(30_000);
    prober.setConnected(true);
    expect(prober.getIntervalMs()).toBe(8_000);
    prober.stop();
  });
});
