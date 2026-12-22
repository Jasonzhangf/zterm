import { describe, expect, it } from 'vitest';
import { DEFAULT_BRIDGE_SETTINGS } from '../bridge-settings';
import {
  buildDirectIceServers,
  buildTraversalPlan,
  buildTurnIceServers,
  clearTraversalPlanCache,
} from './config';
import { formatTargetBadge, isLikelyTailscaleHost } from '../network-target';

describe('traversal config WASM policy', () => {
  it('classifies tailscale hosts and target badges', () => {
    expect(isLikelyTailscaleHost('foo.tailnet.ts.net')).toBe(true);
    expect(isLikelyTailscaleHost('100.64.1.2')).toBe(true);
    expect(isLikelyTailscaleHost('100.127.255.254')).toBe(true);
    expect(isLikelyTailscaleHost('100.128.1.2')).toBe(false);
    expect(isLikelyTailscaleHost('')).toBe(false);
    expect(formatTargetBadge('100.66.1.82')).toBe('Tailscale');
    expect(formatTargetBadge('192.168.1.2')).toBe('LAN');
  });

  it('builds TURN and direct ICE servers from policy chips', () => {
    const turn = buildTurnIceServers({
      ...DEFAULT_BRIDGE_SETTINGS,
      turnServerUrl: ' turn:fallback.example:3478 ',
      turnUsername: ' fallback-user ',
      turnCredential: 'fallback-secret',
      traversalRelay: {
        relayBaseUrl: '',
        accessToken: '',
        userId: '',
        username: '',
        deviceId: '',
        deviceName: '',
        platform: 'node',
        wsDevicesUrl: '',
        wsHostUrl: '',
        wsClientUrl: '',
        turnUrl: ' turns:relay.example:5349?transport=udp ',
        turnUsername: ' relay-user ',
        turnCredential: 'relay-secret',
        updatedAt: 1,
      },
    });
    expect(turn).toEqual([{
      urls: 'turns:relay.example:5349?transport=udp',
      username: 'relay-user',
      credential: 'relay-secret',
    }]);
    expect(buildDirectIceServers({
      ...DEFAULT_BRIDGE_SETTINGS,
      traversalRelay: {
        relayBaseUrl: '',
        accessToken: '',
        userId: '',
        username: '',
        deviceId: '',
        deviceName: '',
        platform: 'node',
        wsDevicesUrl: '',
        wsHostUrl: '',
        wsClientUrl: '',
        turnUrl: 'TURN:relay.example:3478?transport=udp',
        updatedAt: 1,
      },
    })).toEqual([
      { urls: 'stun:relay.example:3478' },
      { urls: 'stun:stun.chat.bilibili.com:3478' },
      { urls: 'stun:stun.cloudflare.com:3478' },
    ]);
  });

  it('applies custom traversal priority and auto ws allowlist', () => {
    clearTraversalPlanCache();
    const plan = buildTraversalPlan(
      {
        bridgeHost: '192.168.1.10',
        bridgePort: 3333,
        ipv4Host: '203.0.113.10',
        tailscaleHost: 'foo.ts.net',
        transportMode: 'auto',
      },
      {
        ...DEFAULT_BRIDGE_SETTINGS,
        transportMode: 'auto',
        traversalPathPriority: ['ipv4', 'lan', 'tailscale'],
        traversalRelay: undefined,
        signalUrl: '',
      },
    );
    expect(plan.mode).toBe('auto');
    expect(plan.candidates.map((candidate) => candidate.path)).toEqual(['lan', 'tailscale']);
    expect(plan.candidates.some((candidate) => candidate.url.startsWith('ws://203.0.113.10'))).toBe(false);
    expect(plan.candidates.find((candidate) => candidate.path === 'lan')?.url).toContain('192.168.1.10');
  });
});
