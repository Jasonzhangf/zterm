import { describe, expect, it } from 'vitest';
import {
  applyPostSwitchRollbackPenalty,
  createInitialPathHealth,
  createMultiPathBackgroundProber,
  recordActivePathTelemetry,
  recordMultiPathProbeResult,
  selectBestHealthyPath,
  type MachinePathCandidate,
} from './multi-path-prober';

const LAN: MachinePathCandidate = { id: 'lan', kind: 'lan', label: 'LAN', url: 'http://192.168.0.3:3333' };
const WEBRTC: MachinePathCandidate = { id: 'webrtc', kind: 'webrtc-p2p', label: 'WebRTC UDP', url: 'rtc://p2p' };
const TAILSCALE: MachinePathCandidate = { id: 'ts', kind: 'tailscale', label: 'Tailscale', url: 'http://100.66.1.82:3333' };
const RELAY: MachinePathCandidate = { id: 'relay', kind: 'relay', label: 'Relay', url: 'https://relay.example:18443' };

describe('multi-path background prober, fallback upgrade, and rollback penalty', () => {
  it('backs off unreachable paths with exponential cooldown', () => {
    let lan = createInitialPathHealth(LAN);
    lan = recordMultiPathProbeResult(lan, { ok: false, rttMs: 4000, error: 'timeout' }, 1_000);
    expect(lan.status).toBe('cooldown');
    lan = recordMultiPathProbeResult(lan, { ok: false, rttMs: 4000, error: 'timeout' }, 11_000);
    lan = recordMultiPathProbeResult(lan, { ok: false, rttMs: 4000, error: 'timeout' }, 31_000);
    expect(lan.status).toBe('unreachable');
    expect(lan.cooldownUntilMs).toBe(71_000);
  });

  it('holds on Relay then upgrades to WebRTC P2P after three healthy probes', () => {
    let relay = recordActivePathTelemetry(createInitialPathHealth(RELAY), { rttMs: 90, bandwidthBps: 5_000_000, lossPct: 0.5 }, 1_000);
    let webrtc = recordMultiPathProbeResult(createInitialPathHealth(WEBRTC), { ok: true, rttMs: 22, bandwidthBps: 22_000_000, lossPct: 0 }, 1_000);
    const ts = recordMultiPathProbeResult(createInitialPathHealth(TAILSCALE), { ok: true, rttMs: 28, bandwidthBps: 18_000_000, lossPct: 0 }, 1_000);
    expect(selectBestHealthyPath([relay, webrtc, ts], 'relay', 'direct-preferred').shouldSwitch).toBe(false);
    webrtc = recordMultiPathProbeResult(webrtc, { ok: true, rttMs: 20, bandwidthBps: 24_000_000, lossPct: 0 }, 2_000);
    webrtc = recordMultiPathProbeResult(webrtc, { ok: true, rttMs: 21, bandwidthBps: 24_000_000, lossPct: 0 }, 3_000);
    const upgrade = selectBestHealthyPath([relay, webrtc, ts], 'relay', 'direct-preferred');
    expect(upgrade.shouldSwitch).toBe(true);
    expect(upgrade.recommendedPathId).toBe('webrtc');
  });

  it('penalizes a rolled-back path into cooldown', () => {
    const webrtc = recordActivePathTelemetry(createInitialPathHealth(WEBRTC), { rttMs: 180, bandwidthBps: 1_300_000, lossPct: 12 }, 3_000);
    const penalized = applyPostSwitchRollbackPenalty(webrtc, 4_000, 'post-switch rollback');
    expect(penalized.status).toBe('cooldown');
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
