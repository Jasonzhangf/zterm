import { spawn, type ChildProcess } from 'child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { createServer } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { RelayLayoutSyncClient, RelayLayoutSyncError } from '@zterm/shared/workspace/synced-layout';

async function availablePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('failed to allocate port'));
        return;
      }
      const port = address.port;
      server.close(error => (error ? reject(error) : resolve(port)));
    });
  });
}

async function waitForHealthy(baseUrl: string): Promise<void> {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`${baseUrl}/health`);
      if (res.ok) return;
    } catch {
      /* retry */
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Relay test server did not become healthy');
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Relay child exit timeout')), 8_000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill('SIGTERM');
  });
}

describe('Relay /api/layouts HTTP CRUD API', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  it('requires bearer auth and supports authenticated create, list, update, conflict 409, rename, and delete', async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'zterm-layout-sync-api-'));
    const dataDir = join(tempRoot, 'data');
    const updatesDir = join(tempRoot, 'updates');
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(updatesDir, { recursive: true });
    writeFileSync(join(updatesDir, 'latest.json'), '{"versionCode":1,"apkUrl":"noop.apk"}\n');

    const port = await availablePort();
    const baseUrl = `http://127.0.0.1:${port}/relay`;
    const child = spawn(
      join(process.cwd(), 'node_modules', '.bin', 'tsx'),
      ['src/traversal-relay/server.ts'],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          ZTERM_TRAVERSAL_HOST: '127.0.0.1',
          ZTERM_TRAVERSAL_PORT: String(port),
          ZTERM_TRAVERSAL_BASE_PATH: '/relay',
          ZTERM_TRAVERSAL_DATA_DIR: dataDir,
          ZTERM_TRAVERSAL_STORE_PATH: join(dataDir, 'store.json'),
          ZTERM_TRAVERSAL_UPDATES_DIR: updatesDir,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );

    cleanups.push(async () => {
      await stopChild(child);
      rmSync(tempRoot, { recursive: true, force: true });
    });

    await waitForHealthy(baseUrl);

    const unauth = await fetch(`${baseUrl}/api/layouts`);
    expect(unauth.status).toBe(401);

    const preflight = await fetch(`${baseUrl}/api/layouts`, { method: 'OPTIONS' });
    expect(preflight.headers.get('access-control-allow-methods')).toContain('DELETE');

    const registerAndLogin = async (username: string) => {
      const reg = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username, password: 'password1234' }),
      });
      expect(reg.status).toBe(201);
      const login = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username, password: 'password1234' }),
      });
      expect(login.status).toBe(200);
      return (await login.json()) as { accessToken: string };
    };

    const regA = await registerAndLogin('alice_sync');
    const regB = await registerAndLogin('bob_sync');

    const alice = new RelayLayoutSyncClient({ relayBaseUrl: baseUrl, accessToken: regA.accessToken });
    const bob = new RelayLayoutSyncClient({ relayBaseUrl: baseUrl, accessToken: regB.accessToken });

    const created = await alice.createLayout({
      draft: {
        name: 'Mac + Codex',
        primaryItemId: 'w1',
        items: [
          {
            id: 'w1',
            host: { daemonHostId: 'daemon-a', hostname: 'studio.local', displayName: 'Studio' },
            target: { kind: 'window', appBundleId: 'com.openai.chat', appName: 'ChatGPT' },
          },
          {
            id: 'w2',
            host: { daemonHostId: 'daemon-a', hostname: 'studio.local', displayName: 'Studio' },
            target: { kind: 'terminal', sessionName: 'dev', backend: 'tmux' },
          },
        ],
      },
      updatedByDeviceId: 'mac-alice',
    });

    expect(created.version).toBe(1);
    expect((await alice.listLayouts()).map(l => l.id)).toEqual([created.id]);
    expect(await bob.listLayouts()).toEqual([]);

    const fetched = await alice.getLayout(created.id);
    expect(fetched.name).toBe('Mac + Codex');

    const renamed = await alice.updateLayout(created.id, {
      draft: {
        name: 'Mac + Codex v2',
        primaryItemId: 'w2',
        items: created.items,
      },
      expectedVersion: 1,
      updatedByDeviceId: 'android-alice',
    });
    expect(renamed.version).toBe(2);
    expect(renamed.name).toBe('Mac + Codex v2');

    await expect(
      alice.updateLayout(created.id, {
        draft: {
          name: 'Stale Write',
          primaryItemId: 'w1',
          items: created.items,
        },
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({
      name: 'RelayLayoutSyncError',
      statusCode: 409,
      code: 'version_conflict',
    } satisfies Partial<RelayLayoutSyncError>);

    expect(await alice.deleteLayout(created.id, { expectedVersion: 2 })).toEqual({
      deletedId: created.id,
    });
    expect(await alice.listLayouts()).toEqual([]);
  }, 20_000);
});
