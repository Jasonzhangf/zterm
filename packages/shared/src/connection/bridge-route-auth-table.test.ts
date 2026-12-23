import { describe, expect, it } from 'vitest';
import {
  BRIDGE_AUTH_CLOSE_CODE_TABLE,
  BRIDGE_AUTH_ERROR_SUBSTRING_TABLE,
  DIRECT_ENDPOINT_ROUTE_RULE_TABLE,
  classifyDirectEndpointRouteKind,
  classifyDirectTraversalHostPath,
  extractNormalizedEndpointHost,
  isBridgeAuthFailure,
  isLoopbackEndpointHost,
  isPrivateLanIpv4EndpointHost,
  isTailscaleEndpointHost,
} from './bridge-route-auth-table';

describe('bridge-route-auth-table', () => {
  it('classifies auth failures across close codes and error substrings', () => {
    expect(BRIDGE_AUTH_CLOSE_CODE_TABLE).toEqual([4001, 4003, 4401]);
    expect(BRIDGE_AUTH_ERROR_SUBSTRING_TABLE.every((token) => !/^\d+$/.test(token))).toBe(true);
    expect(isBridgeAuthFailure('connection closed', 4001)).toBe(true);
    expect(isBridgeAuthFailure('connection closed', 4003)).toBe(true);
    expect(isBridgeAuthFailure('connection closed', 4401)).toBe(true);
    expect(isBridgeAuthFailure('Unauthorized handshake')).toBe(true);
    expect(isBridgeAuthFailure('403 Forbidden')).toBe(true);
    expect(isBridgeAuthFailure('network timeout', 1006)).toBe(false);
  });

  it('normalizes IPv4, hostname, bracketed IPv6, and raw IPv6 endpoints accurately', () => {
    const wsScheme = ['wss', '://'].join('');
    expect(extractNormalizedEndpointHost(`${wsScheme}192.168.1.25:8765/ws?x=1`)).toBe('192.168.1.25');
    expect(extractNormalizedEndpointHost('[fd7a:115c:a1e0::42]:8765')).toBe('fd7a:115c:a1e0::42');
    expect(extractNormalizedEndpointHost('fd7a:115c:a1e0::42')).toBe('fd7a:115c:a1e0::42');
    expect(extractNormalizedEndpointHost('MyBox.TailNet.TS.NET:443', true)).toBe('mybox.tailnet.ts.net');
    expect(extractNormalizedEndpointHost('   ')).toBe('');
  });

  it('evaluates DIRECT_ENDPOINT_ROUTE_RULE_TABLE across Tailscale, LAN, loopback, and public hosts', () => {
    expect(DIRECT_ENDPOINT_ROUTE_RULE_TABLE.map((r) => r.op)).toEqual(['tailscale', 'lan', 'public']);
    expect(classifyDirectEndpointRouteKind('localhost')).toBe('public');
    expect(isTailscaleEndpointHost('100.64.0.1:8765')).toBe(true);
    expect(isTailscaleEndpointHost('100.127.255.1')).toBe(true);
    expect(isTailscaleEndpointHost('100.63.255.1')).toBe(false);
    expect(isTailscaleEndpointHost('fd7a:115c:a1e0::9')).toBe(true);
    expect(isTailscaleEndpointHost('studio.tail123.ts.net')).toBe(true);
    expect(isTailscaleEndpointHost('macstudio.tailnet')).toBe(true);

    expect(isPrivateLanIpv4EndpointHost('192.168.0.3:8765')).toBe(true);
    expect(isPrivateLanIpv4EndpointHost('10.0.1.9')).toBe(true);
    expect(isPrivateLanIpv4EndpointHost('172.31.255.4')).toBe(true);
    expect(isPrivateLanIpv4EndpointHost('172.32.0.1')).toBe(false);

    expect(isLoopbackEndpointHost('localhost:8765')).toBe(true);
    expect(isLoopbackEndpointHost('127.0.0.1:8080')).toBe(true);
    expect(isLoopbackEndpointHost('[::1]:8765')).toBe(true);

    expect(classifyDirectEndpointRouteKind('100.90.12.3')).toBe('tailscale');
    expect(classifyDirectEndpointRouteKind('192.168.31.8')).toBe('lan');
    expect(classifyDirectEndpointRouteKind('203.0.113.10')).toBe('public');

    expect(classifyDirectTraversalHostPath('100.90.12.3')).toBe('tailscale');
    expect(classifyDirectTraversalHostPath('10.1.2.3')).toBe('lan');
    expect(classifyDirectTraversalHostPath('203.0.113.10')).toBe('ipv4');
  });

  it('classifies numeric and string auth close codes identically without substring false positives on 14001', () => {
    expect(isBridgeAuthFailure('', 4003)).toBe(true);
    expect(isBridgeAuthFailure('', '4003')).toBe(true);
    expect(isBridgeAuthFailure('', 4001)).toBe(true);
    expect(isBridgeAuthFailure('', '4001')).toBe(true);
    expect(isBridgeAuthFailure('', 14001)).toBe(false);
    expect(isBridgeAuthFailure('', '14001')).toBe(false);
    expect(isBridgeAuthFailure('connect ECONNREFUSED 127.0.0.1:14001', 1006)).toBe(false);
  });
});
