import { describe, expect, it } from 'vitest';
import {
  buildBridgeEndpointKey,
  resolveBridgeEndpoint,
} from './bridge-endpoint';

describe('bridge endpoint policy chips', () => {
  it('normalizes plain hosts, embedded ports, and ipv6 literals', () => {
    expect(resolveBridgeEndpoint({
      bridgeHost: ' 100.127.23.27:40807 ',
      bridgePort: 3333,
    })).toMatchObject({
      bridgeHost: '100.127.23.27:40807',
      normalizedHost: '100.127.23.27',
      effectivePort: 40807,
      displayEndpoint: '100.127.23.27:40807',
      key: '100.127.23.27:40807',
      usesExplicitUrl: false,
    });
    expect(resolveBridgeEndpoint({
      bridgeHost: '[fe80::1]:9999',
      bridgePort: 3333,
    })).toMatchObject({
      normalizedHost: '[fe80::1]',
      effectivePort: 9999,
      displayEndpoint: '[fe80::1]:9999',
    });
    expect(resolveBridgeEndpoint({
      bridgeHost: '   ',
      bridgePort: 0,
    })).toMatchObject({
      normalizedHost: '',
      effectivePort: 3333,
      displayEndpoint: ':3333',
    });
  });

  it('keeps whatwg url handling in the shell and normalizes port through wasm', () => {
    const resolved = resolveBridgeEndpoint({
      bridgeHost: 'ws://127.0.0.1/terminal',
      bridgePort: 4444,
    });
    expect(resolved).toMatchObject({
      normalizedHost: 'ws://127.0.0.1/terminal',
      effectivePort: 4444,
      displayEndpoint: 'ws://127.0.0.1:4444/terminal',
      key: 'ws://127.0.0.1:4444/terminal',
      usesExplicitUrl: true,
    });
    expect(buildBridgeEndpointKey({
      bridgeHost: 'ws://127.0.0.1:40807/',
      bridgePort: 3333,
    })).toBe('ws://127.0.0.1:40807');
  });
});