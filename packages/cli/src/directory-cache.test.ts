import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountClientError, type AuthenticatedAccount } from './account-client.js';
import type { StoredCliAuth } from './commands/auth.js';
import { refreshAuthenticatedAccount } from './commands/cli-context.js';
import {
  clearCachedAccount,
  DIRECTORY_CACHE_TTL_MS,
  directoryCachePath,
  readCachedAccount,
  writeCachedAccount,
} from './directory-cache.js';

const AUTH: StoredCliAuth = {
  relayBaseUrl: 'https://relay.example.com',
  loginId: 'login-1',
  userId: 'user-1',
  username: 'jason',
  accessToken: 'secret-token-value',
  authenticatedAt: '2026-12-15T00:00:00.000Z',
};

const SAMPLE_ACCOUNT: AuthenticatedAccount = {
  relayBaseUrl: AUTH.relayBaseUrl,
  accessToken: AUTH.accessToken,
  user: { id: AUTH.userId, username: AUTH.username },
  ws: { client: 'wss://relay.example.com/ws/client' },
  turn: { url: 'turn:relay.example.com:3478' },
  directory: {
    schemaVersion: 1,
    user: { id: AUTH.userId, username: AUTH.username },
    updatedAt: '2026-12-15T00:00:00.000Z',
    devices: [
      {
        deviceId: 'd-coder2',
        deviceName: 'coder2 | Ubuntu 22.04 x64 | tmux | 0.1.6',
        platform: 'linux',
        appVersion: '0.1.6',
        client: { connected: false, lastSeenAt: '2026-12-15T00:00:00.000Z' },
        daemon: {
          hostId: 'coder2',
          version: '0.1.6',
          presence: { connected: true, lastSeenAt: '2026-12-15T00:00:00.000Z' },
          endpoints: [
            { kind: 'tailscale', host: '100.77.236.86', port: 3333, wsUrl: 'ws://100.77.236.86:3333' },
            { kind: 'lan', host: '10.0.136.3', port: 3333, wsUrl: 'ws://10.0.136.3:3333' },
          ],
          sessions: [{ name: 'main', updatedAt: '2026-12-15T00:00:00.000Z' }],
          lastPublishedAt: '2026-12-15T00:00:00.000Z',
        },
      },
    ],
  },
};

describe('CLI offline directory cache', () => {
  const dirs: string[] = [];

  function tempStore() {
    const dir = mkdtempSync(join(tmpdir(), 'zterm-dir-cache-'));
    dirs.push(dir);
    return { path: join(dir, 'config.json') };
  }

  afterEach(() => {
    while (dirs.length > 0) {
      rmSync(dirs.pop()!, { recursive: true, force: true });
    }
  });

  it('persists directory without accessToken and skips Relay requests while cache is fresh', async () => {
    const store = tempStore();
    const accountClient = {
      me: vi.fn(async () => ({
        relayBaseUrl: SAMPLE_ACCOUNT.relayBaseUrl,
        accessToken: SAMPLE_ACCOUNT.accessToken,
        user: SAMPLE_ACCOUNT.user,
        ws: SAMPLE_ACCOUNT.ws,
        turn: SAMPLE_ACCOUNT.turn,
      })),
      directory: vi.fn(async () => SAMPLE_ACCOUNT.directory),
    };
    const signal = new AbortController().signal;

    const first = await refreshAuthenticatedAccount(AUTH, accountClient, signal, {
      store,
      now: 1_000,
    });
    expect(first.directory.devices[0]?.daemon?.endpoints).toHaveLength(2);
    expect(accountClient.me).toHaveBeenCalledTimes(1);
    expect(accountClient.directory).toHaveBeenCalledTimes(1);

    const cacheRaw = readFileSync(directoryCachePath(store)!, 'utf8');
    expect(cacheRaw).not.toContain('secret-token-value');

    const second = await refreshAuthenticatedAccount(AUTH, accountClient, signal, {
      store,
      now: 1_000 + 60_000,
    });
    expect(second.accessToken).toBe(AUTH.accessToken);
    expect(second.directory.devices[0]?.daemon?.endpoints[0]?.host).toBe('100.77.236.86');
    expect(accountClient.me).toHaveBeenCalledTimes(1);
    expect(accountClient.directory).toHaveBeenCalledTimes(1);
  });

  it('falls back to cached endpoints on DNS/network failure but still fails on auth_invalid', async () => {
    const store = tempStore();
    writeCachedAccount(store, SAMPLE_ACCOUNT, 1_000);

    const offlineClient = {
      me: vi.fn(async () => {
        throw new AccountClientError('getaddrinfo ENOTFOUND relay.example.com', {
          stage: 'me',
          code: 'network_failure',
          action: 'check network',
        });
      }),
      directory: vi.fn(),
    };
    const signal = new AbortController().signal;

    const fallback = await refreshAuthenticatedAccount(AUTH, offlineClient, signal, {
      store,
      now: 1_000 + DIRECTORY_CACHE_TTL_MS + 1_000,
    });
    expect(fallback.accessToken).toBe(AUTH.accessToken);
    expect(fallback.directory.devices[0]?.daemon?.endpoints[0]?.host).toBe('100.77.236.86');

    const authRejectedClient = {
      me: vi.fn(async () => {
        throw new AccountClientError('token expired', {
          stage: 'me',
          code: 'auth_invalid',
          status: 401,
          action: 're-login',
        });
      }),
      directory: vi.fn(),
    };
    await expect(
      refreshAuthenticatedAccount(AUTH, authRejectedClient, signal, {
        store,
        now: 1_000 + DIRECTORY_CACHE_TTL_MS + 1_000,
      }),
    ).rejects.toMatchObject({ code: 'auth_invalid' });

    clearCachedAccount(store);
    expect(readCachedAccount(store, AUTH)).toBeNull();
  });
});
