import { describe, expect, it } from 'vitest';
import {
  createInitialPathHealth,
  createMultiPathBackgroundProber,
  isPathDueForProbe,
  recordMultiPathProbeResult,
  selectBestHealthyPath,
  type MachinePathCandidate,
} from './multi-path-prober';

const LAN: MachinePathCandidate = { id: 'lan', kind: 'lan', label: 'LAN 192.168.0.3', url: 'http://192.168.0.3:3333' };
const TAILSCALE: MachinePathCandidate = { id: 'ts', kind: 'tailscale', label: 'Tailscale 100.66.1.82', url: 'http://100.66.1.82:3333' };
const RELAY: MachinePathCandidate = { id: 'relay', kind: 'relay', label: 'Relay', url: 'https://relay.codewhisper.cc:18443' };

describe('multi-path background prober & policy switcher', () => {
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

  it('selects healthy Tailscale over unreachable LAN and applies hysteresis before switching away from healthy path', () => {
    const lanDead = recordMultiPathProbeResult(createInitialPathHealth(LAN), { ok: false, rttMs: 4000, error: 'timeout' }, 1_000);
    let ts = createInitialPathHealth(TAILSCALE);
    ts = recordMultiPathProbeResult(ts, { ok: true, rttMs: 20 }, 1_000);
    let relay = createInitialPathHealth(RELAY);
    relay = recordMultiPathProbeResult(relay, { ok: true, rttMs: 85 }, 1_000);

    // Current path is dead LAN -> switch immediately to healthy Tailscale
    const failOver = selectBestHealthyPath([lanDead, ts, relay], 'lan', 'direct-preferred');
    expect(failOver.shouldSwitch).toBe(true);
    expect(failOver.recommendedPathId).toBe('ts');

    // Current path is healthy Relay -> do not flap on 1 single direct hit; wait for 3 consecutive healthy probes
    const hold = selectBestHealthyPath([lanDead, ts, relay], 'relay', 'direct-preferred');
    expect(hold.shouldSwitch).toBe(false);
    expect(hold.recommendedPathId).toBe('relay');

    ts = recordMultiPathProbeResult(ts, { ok: true, rttMs: 18 }, 2_000);
    ts = recordMultiPathProbeResult(ts, { ok: true, rttMs: 19 }, 3_000);
    const upgrade = selectBestHealthyPath([lanDead, ts, relay], 'relay', 'direct-preferred');
    expect(upgrade.shouldSwitch).toBe(true);
    expect(upgrade.recommendedPathId).toBe('ts');
  });

  it('uses low-frequency cadence while disconnected and increases cadence when connected', () => {
    const prober = createMultiPathBackgroundProber({
      candidates: [LAN, TAILSCALE],
      probeCandidate: async () => ({ ok: true, rttMs: 20 }),
      idleIntervalMs: 30_000,
      connectedIntervalMs: 8_000,
      initialConnected: false,
    });
    expect(prober.getIntervalMs()).toBe(30_000);
    prober.setConnected(true);
    expect(prober.getIntervalMs()).toBe(8_000);
    prober.setConnected(false);
    expect(prober.getIntervalMs()).toBe(30_000);
    prober.stop();
  });
});
