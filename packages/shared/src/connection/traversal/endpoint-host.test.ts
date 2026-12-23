import { describe, expect, it } from 'vitest';
import {
  isLoopbackHost,
  isPrivateLanIpv4Host,
  parseEndpointHost,
  splitEndpointHostPort,
} from './endpoint-host';

describe('endpoint-host WASM chips', () => {
  it('parses endpoint hostnames including bracketed IPv6 and ports', () => {
    expect(parseEndpointHost('wss://192.168.1.25:8765/ws?x=1')).toBe('192.168.1.25');
    expect(parseEndpointHost('MyBox.TailNet.TS.NET:443')).toBe('mybox.tailnet.ts.net');
    expect(parseEndpointHost('[fd7a:115c:a1e0::42]:8765')).toBe('fd7a:115c:a1e0::42');
    expect(parseEndpointHost('   ')).toBe('');
    expect(parseEndpointHost()).toBe('');
  });

  it('classifies private LAN IPv4 hosts', () => {
    expect(isPrivateLanIpv4Host('192.168.1.2')).toBe(true);
    expect(isPrivateLanIpv4Host('10.0.0.9')).toBe(true);
    expect(isPrivateLanIpv4Host('172.20.1.2')).toBe(true);
    expect(isPrivateLanIpv4Host('127.0.0.1')).toBe(true);
    expect(isPrivateLanIpv4Host('169.254.1.2')).toBe(true);
    expect(isPrivateLanIpv4Host('172.32.0.1')).toBe(false);
    expect(isPrivateLanIpv4Host('203.0.113.5')).toBe(false);
  });

  it('splits endpoint host and port strictly through the WASM operator', () => {
    expect(splitEndpointHostPort('192.168.1.2:3333')).toEqual({ valid: true, host: '192.168.1.2', port: 3333 });
    expect(splitEndpointHostPort('[fd7a:115c:a1e0::42]:8765')).toEqual({
      valid: true,
      host: 'fd7a:115c:a1e0::42',
      port: 8765,
    });
    expect(splitEndpointHostPort('macstudio.tailnet.ts.net')).toEqual({
      valid: true,
      host: 'macstudio.tailnet.ts.net',
      port: null,
    });
    expect(splitEndpointHostPort('fd7a:115c:a1e0::42')).toEqual({
      valid: true,
      host: 'fd7a:115c:a1e0::42',
      port: null,
    });
    expect(splitEndpointHostPort('host:99999').valid).toBe(false);
    expect(splitEndpointHostPort('host:bad').valid).toBe(false);
    expect(splitEndpointHostPort('   ').valid).toBe(false);
  });

  it('classifies loopback hosts and localhost suffixes', () => {
    expect(isLoopbackHost('localhost')).toBe(true);
    expect(isLoopbackHost('foo.localhost')).toBe(true);
    expect(isLoopbackHost('localhost:8765')).toBe(true);
    expect(isLoopbackHost('127.1.2.3')).toBe(true);
    expect(isLoopbackHost('[::1]:8765')).toBe(true);
    expect(isLoopbackHost('127.999.1.1')).toBe(false);
    expect(isLoopbackHost('example.com')).toBe(false);
  });
});
