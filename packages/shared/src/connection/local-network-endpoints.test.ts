import { describe, expect, it, vi } from 'vitest';
import {
  buildLocalNetworkEndpointsSnapshot,
  classifyLocalNetworkIp,
  probeLocalNetworkEndpoints,
} from './local-network-endpoints';

describe('local-network-endpoints', () => {
  it('classifies tailscale, LAN, public, and ignored addresses accurately', () => {
    expect(classifyLocalNetworkIp('100.77.11.8')).toBe('tailscale');
    expect(classifyLocalNetworkIp('100.64.0.1')).toBe('tailscale');
    expect(classifyLocalNetworkIp('100.127.255.254')).toBe('tailscale');
    expect(classifyLocalNetworkIp('fd7a:115c:a1e0::1234')).toBe('tailscale');

    expect(classifyLocalNetworkIp('192.168.0.56')).toBe('lan');
    expect(classifyLocalNetworkIp('10.20.30.40')).toBe('lan');
    expect(classifyLocalNetworkIp('172.16.5.10')).toBe('lan');
    expect(classifyLocalNetworkIp('172.31.255.1')).toBe('lan');

    expect(classifyLocalNetworkIp('100.63.1.1')).toBe('public');
    expect(classifyLocalNetworkIp('100.128.0.1')).toBe('public');
    expect(classifyLocalNetworkIp('172.32.0.1')).toBe('public');
    expect(classifyLocalNetworkIp('159.75.134.56')).toBe('public');
    expect(classifyLocalNetworkIp('2409:8a55:1234::1')).toBe('public');

    expect(classifyLocalNetworkIp('127.0.0.1')).toBe('ignore');
    expect(classifyLocalNetworkIp('169.254.1.2')).toBe('ignore');
    expect(classifyLocalNetworkIp('0.0.0.0')).toBe('ignore');
    expect(classifyLocalNetworkIp('fe80::1%wlan0')).toBe('ignore');
    expect(classifyLocalNetworkIp('::1')).toBe('ignore');
    expect(classifyLocalNetworkIp('abcdef.local')).toBe('ignore');
  });

  it('supports table-swap overrides on classifyLocalNetworkIp', () => {
    expect(
      classifyLocalNetworkIp('100.77.11.8', [{ id: 'fallback', category: 'ignore' }]),
    ).toBe('ignore');
  });

  it('uses rule priority for unverified CGNAT discovery', () => {
    const entry = { address: '100.64.0.1', interfaceName: 'rmnet0' };
    expect(classifyLocalNetworkIp(entry.address, undefined, entry)).toBe('ignore');
    expect(classifyLocalNetworkIp(entry.address, [
      { id: 'ipv4-tailscale-cgnat', category: 'tailscale' },
      { id: 'ipv4-unverified-cgnat', category: 'ignore' },
    ], entry)).toBe('tailscale');
  });

  it('deduplicates and orders IPv4 before IPv6 per bucket', () => {
    const snap = buildLocalNetworkEndpointsSnapshot({
      online: true,
      connectionType: 'wifi',
      addresses: [
        { address: 'fd7a:115c:a1e0::1', interfaceName: 'tun0' },
        { address: '100.77.11.8', interfaceName: 'tun0' },
        { address: '100.77.11.8', interfaceName: 'tun0' },
        { address: '192.168.0.56', interfaceName: 'wlan0' },
        { address: '2409:8a55::1', interfaceName: 'rmnet0' },
        { address: '159.75.134.56', source: 'ice-srflx' },
        { address: 'fe80::1%wlan0', interfaceName: 'wlan0' },
      ],
      updatedAt: 1234,
    });
    expect(snap).toEqual({
      online: true,
      connectionType: 'wifi',
      tailscaleIps: ['100.77.11.8', 'fd7a:115c:a1e0::1'],
      lanIps: ['192.168.0.56'],
      publicIps: ['159.75.134.56', '2409:8a55::1'],
      probing: false,
      updatedAt: 1234,
    });
  });

  it('merges native interfaces and STUN srflx/host candidates without failing on errors', async () => {
    const readNativeAddresses = vi.fn().mockResolvedValue({
      connected: true,
      connectionType: 'wifi',
      addresses: [
        { address: '192.168.0.56', interfaceName: 'wlan0', family: 'ipv4', vpn: false, transport: 'wifi' },
        { address: '100.100.2.9', interfaceName: 'tun0', family: 'ipv4', vpn: true, transport: 'vpn' },
      ],
    });
    const gatherIceCandidates = vi.fn().mockResolvedValue({
      candidates: [
        'candidate:1 1 udp 2122260223 192.168.0.56 50000 typ host',
        'candidate:2 1 udp 1686052607 203.0.113.42 40000 typ srflx raddr 192.168.0.56 rport 50000',
      ],
      firstCandidateMs: 32,
    });

    const snap = await probeLocalNetworkEndpoints({
      readNativeAddresses,
      gatherIceCandidates,
      now: () => 5678,
    });
    expect(snap.online).toBe(true);
    expect(snap.connectionType).toBe('wifi');
    expect(snap.tailscaleIps).toEqual(['100.100.2.9']);
    expect(snap.lanIps).toEqual(['192.168.0.56']);
    expect(snap.publicIps).toEqual(['203.0.113.42']);
    expect(snap.updatedAt).toBe(5678);

    const offline = await probeLocalNetworkEndpoints({
      readNativeAddresses: vi.fn().mockRejectedValue(new Error('bridge unavailable')),
      gatherIceCandidates: vi.fn().mockRejectedValue(new Error('stun timeout')),
      now: () => 9999,
    });
    expect(offline.online).toBe(false);
    expect(offline.tailscaleIps).toEqual([]);
    expect(offline.lanIps).toEqual([]);
    expect(offline.publicIps).toEqual([]);
    expect(offline.updatedAt).toBe(9999);
  });
});

it('excludes carrier and unverified ICE CGNAT from Tailscale and public addresses', () => {
  const snapshot = buildLocalNetworkEndpointsSnapshot({
    online: true, connectionType: 'cellular', addresses: [
      {address: '100.64.0.1', interfaceName: 'rmnet0', vpn: false, source: 'native'},
      {address: '100.65.0.1', source: 'ice-host'},
      {address: '100.127.255.254', source: 'ice-srflx'},
      {address: '100.66.0.1', interfaceName: 'tailscale0'},
    ],
  });
  expect(snapshot.tailscaleIps).toEqual(['100.66.0.1']);
  expect(snapshot.publicIps).toEqual([]);
});
