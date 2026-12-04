import { describe, expect, it, vi } from 'vitest';
import {
  loginMacRelayAccount,
  projectRelayDirectoryToHosts,
  readMacRelayAccount,
  writeMacRelayAccount,
} from './MacRelayAccount';

describe('MacRelayAccount', () => {
  it('logs in via Relay API and projects online daemon devices to hosts', async () => {
    writeMacRelayAccount(null);
    const mockFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        accessToken: 'tok-123',
        user: { username: 'jason' },
        directory: {
          publishedAt: '2026-12-01T00:00:00.000Z',
          devices: [
            {
              deviceId: 'dev-1',
              deviceName: 'Mac Studio',
              daemon: {
                hostId: 'mac-studio',
                hostName: 'Mac Studio',
                endpoints: [
                  { id: 'ts', kind: 'tailscale', host: '100.66.1.82', port: 3333, authToken: 'secret' },
                ],
                sessions: [{ name: 'main' }],
              },
            },
          ],
        },
      }),
    }));
    vi.stubGlobal('fetch', mockFetch);
    try {
      const account = await loginMacRelayAccount({ username: 'jason', password: 'pw' });
      expect(account.username).toBe('jason');
      expect(readMacRelayAccount()?.accessToken).toBe('tok-123');
      const hosts = projectRelayDirectoryToHosts(account.directory);
      expect(hosts).toHaveLength(1);
      expect(hosts[0]).toMatchObject({
        name: 'Mac Studio',
        bridgeHost: '100.66.1.82',
        bridgePort: 3333,
        sessionName: 'main',
        authToken: 'secret',
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
