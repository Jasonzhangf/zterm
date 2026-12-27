import { describe, expect, it } from 'vitest';
import { extractMultiPathTransferEndpoints } from './file-transfer-multipath-runtime';

describe('file-transfer-multipath-runtime token scope', () => {
  it('attaches daemon authToken only to the resolved primary endpoint, never to candidate IPs', () => {
    const endpoints = extractMultiPathTransferEndpoints({
      resolvedPath: 'lan',
      resolvedEndpoint: '192.168.1.10:3333',
      bridgeHost: '192.168.1.11',
      bridgePort: 3333,
      authToken: 'secret-daemon-token',
      candidateEndpoints: [
        { endpoint: '1.2.3.4:3333', kind: 'ipv4' },
        { endpoint: '100.77.11.8:3333', kind: 'tailscale' },
      ],
    });
    expect(endpoints.length).toBeGreaterThan(1);
    const withToken = endpoints.filter((endpoint) => endpoint.token !== undefined);
    expect(withToken).toHaveLength(1);
    expect(withToken[0]?.id.startsWith('resolved:')).toBe(true);
    expect(withToken[0]?.token).toBe('secret-daemon-token');
    for (const endpoint of endpoints) {
      if (endpoint.id.startsWith('resolved:')) continue;
      expect(endpoint.token).toBeUndefined();
    }
  });
});
