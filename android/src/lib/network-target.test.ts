// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import type { Host } from './types';
import {
  LAST_KNOWN_DIRECT_IP_STORAGE_KEY,
  LAST_KNOWN_DIRECT_IP_TTL_MS,
  enrichHostWithLastKnownDirectIps,
  hasDirectIpEndpoint,
  isRawIpLiteral,
  isTailscaleIpv6Literal,
  readLastKnownDirectIp,
  rememberLastKnownDirectIp,
} from './network-target';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, String(value)); },
    removeItem: (key: string) => { map.delete(key); },
  };
}

function makeHost(overrides: Partial<Host> = {}): Host {
  return {
    id: 'host-1',
    createdAt: 1,
    name: 'Studio',
    bridgeHost: 'mac-studio.tailnet.ts.net',
    bridgePort: 3333,
    daemonHostId: 'mac-studio',
    sessionName: 'main',
    authType: 'key',
    tags: [],
    pinned: false,
    ...overrides,
  };
}

describe('network-target direct IP cache and classification', () => {
  let storage: ReturnType<typeof createMemoryStorage>;

  beforeEach(() => {
    storage = createMemoryStorage();
  });

  it('distinguishes raw IPv4/IPv6 literals from DNS and MagicDNS hostnames', () => {
    expect(isRawIpLiteral('192.168.1.50')).toBe(true);
    expect(isRawIpLiteral('100.66.1.82:3333')).toBe(true);
    expect(isRawIpLiteral('[fd7a:115c:a1e0::1]:3333')).toBe(true);
    expect(isRawIpLiteral('mac-studio.tailnet.ts.net')).toBe(false);
    expect(isRawIpLiteral('relay.codewhisper.cc')).toBe(false);
    expect(isTailscaleIpv6Literal('[FD7A:115C:A1E0::42]:3333')).toBe(true);
  });

  it('caches last-connected raw LAN and Tailscale IPs without overwriting them with DNS names', () => {
    const host = makeHost({ tailscaleHost: 'mac-studio.tailnet.ts.net' });
    const t0 = 1_000_000;

    expect(rememberLastKnownDirectIp(host, 'lan', 'ws://192.168.1.50:3333', storage, t0)).toBe(true);
    expect(rememberLastKnownDirectIp(host, 'tailscale', '100.66.1.82:3333', storage, t0 + 100)).toBe(true);
    expect(rememberLastKnownDirectIp(host, 'tailscale', 'mac-studio.tailnet.ts.net', storage, t0 + 200)).toBe(false);

    const record = readLastKnownDirectIp(host, storage, t0 + 300);
    expect(record?.lanIp).toBe('192.168.1.50');
    expect(record?.tailscaleIp).toBe('100.66.1.82');

    const enriched = enrichHostWithLastKnownDirectIps(host, storage, t0 + 300);
    expect(enriched.tailscaleHost).toBe('100.66.1.82');
    expect(enriched.relayEndpointCandidates).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'lan', host: '192.168.1.50', port: 3333 }),
      expect.objectContaining({ kind: 'tailscale', host: '100.66.1.82', port: 3333 }),
    ]));
    expect(hasDirectIpEndpoint(host, storage, t0 + 300)).toBe(true);
  });

  it('expires cached IPs after TTL and treats DNS-only hosts as non-direct', () => {
    const host = makeHost({ bridgeHost: 'studio.example.com' });
    const t0 = 2_000_000;
    expect(hasDirectIpEndpoint(host, storage, t0)).toBe(false);
    expect(rememberLastKnownDirectIp(host, 'lan', '192.168.0.10:3333', storage, t0)).toBe(true);
    expect(readLastKnownDirectIp(host, storage, t0 + LAST_KNOWN_DIRECT_IP_TTL_MS + 1)).toBeNull();
    expect(hasDirectIpEndpoint(host, storage, t0 + LAST_KNOWN_DIRECT_IP_TTL_MS + 1)).toBe(false);
    expect(storage.getItem(LAST_KNOWN_DIRECT_IP_STORAGE_KEY)).toBeTruthy();
  });

  it('detects direct IP endpoints on host fields and relayEndpointCandidates', () => {
    expect(hasDirectIpEndpoint(makeHost({ bridgeHost: '192.168.0.5' }), storage)).toBe(true);
    expect(hasDirectIpEndpoint(makeHost({ bridgeHost: 'studio.example.com', tailscaleHost: '100.66.1.82' }), storage)).toBe(true);
    expect(hasDirectIpEndpoint(makeHost({ bridgeHost: 'studio.example.com', ipv6Host: 'fd7a:115c:a1e0::1' }), storage)).toBe(true);
    expect(hasDirectIpEndpoint(makeHost({
      bridgeHost: 'studio.example.com',
      relayEndpointCandidates: [{
        id: 'c1', kind: 'lan', host: '192.168.1.20', port: 3333, authRequired: true, lastSeenAt: '2026-12-27T00:00:00Z',
      }],
    }), storage)).toBe(true);
  });
});
