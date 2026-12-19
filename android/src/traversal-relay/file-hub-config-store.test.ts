import { spawn, type ChildProcess } from 'child_process';
import { createServer as createNetServer } from 'net';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import { RelayFileHubConfigStore } from './file-hub-config-store';

function availablePort() {
  return new Promise<number>((resolve, reject) => {
    const server = createNetServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('failed to allocate port')));
        return;
      }
      const port = address.port;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

async function waitForHttpOk(url: string, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('relay did not become ready');
}

async function stopRelay(child: ChildProcess, tempRoot: string) {
  if (child.exitCode === null && !child.killed) {
    child.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        if (child.exitCode === null && !child.killed) child.kill('SIGKILL');
        resolve();
      }, 3000);
      t.unref?.();
      child.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
    });
  }
  rmSync(tempRoot, { recursive: true, force: true });
}

describe('RelayFileHubConfigStore and /api/file-hub/config', () => {
  it('persists and normalizes per-user file-hub storage config atomically', () => {
    const root = mkdtempSync(join(tmpdir(), 'zterm-fhc-store-'));
    try {
      const store = new RelayFileHubConfigStore(join(root, 'file-hub-config.json'));
      const initial = store.read('user-1');
      expect(initial.schemaVersion).toBe(1);
      expect(initial.shareDirName).toBe('share');
      expect(initial.registeredStorageDevices).toEqual([]);

      const written = store.write('user-1', {
        defaultStorageDeviceId: 't2s',
        defaultStorageRoot: '/tmp/zfsv3/nvme11/data/zterm-hub',
        shareDirName: '/share/',
        localMountRoot: '~/Mounts/t2s-nvme11/zterm-hub',
        registeredStorageDevices: [
          {
            deviceId: 't2s',
            displayName: 'T2S NAS',
            storageKind: 'nas',
            defaultRootPath: '/tmp/zfsv3/nvme11/data/zterm-hub',
            shareDirName: 'share',
            source: 'account-configured',
          },
        ],
      });
      expect(written.defaultStorageDeviceId).toBe('t2s');
      expect(written.shareDirName).toBe('share');

      const reloaded = new RelayFileHubConfigStore(join(root, 'file-hub-config.json')).read('user-1');
      expect(reloaded.defaultStorageDeviceId).toBe('t2s');
      expect(reloaded.registeredStorageDevices).toHaveLength(1);
      expect(new RelayFileHubConfigStore(join(root, 'file-hub-config.json')).read('user-2').registeredStorageDevices).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('serves authenticated GET and PUT /api/file-hub/config on traversal-relay server', async () => {
    const port = await availablePort();
    const tempRoot = mkdtempSync(join(tmpdir(), 'zterm-fhc-http-'));
    const updatesDir = join(tempRoot, 'updates');
    mkdirSync(updatesDir, { recursive: true });
    writeFileSync(join(updatesDir, 'latest.json'), '{"versionCode":1,"apkUrl":"noop.apk"}\n');
    writeFileSync(join(updatesDir, 'noop.apk'), 'noop');

    const child = spawn(join(process.cwd(), 'node_modules', '.bin', 'tsx'), ['src/traversal-relay/server.ts'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        ZTERM_TRAVERSAL_HOST: '127.0.0.1',
        ZTERM_TRAVERSAL_PORT: String(port),
        ZTERM_TRAVERSAL_BASE_PATH: '',
        ZTERM_TRAVERSAL_DATA_DIR: join(tempRoot, 'data'),
        ZTERM_TRAVERSAL_UPDATES_DIR: updatesDir,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const baseUrl = `http://127.0.0.1:${port}`;
    try {
      await waitForHttpOk(`${baseUrl}/health`);
      const regRes = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'hubuser', password: 'secret-password-123' }),
      });
      expect(regRes.status).toBe(201);
      const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'hubuser', password: 'secret-password-123' }),
      });
      const loginJson = (await loginRes.json()) as { accessToken: string };
      const authHeaders = {
        Authorization: `Bearer ${loginJson.accessToken}`,
        'Content-Type': 'application/json',
      };

      const getInitial = await fetch(`${baseUrl}/api/file-hub/config`, { headers: authHeaders });
      expect(getInitial.status).toBe(200);
      const initialBody = (await getInitial.json()) as { ok: boolean; config: { shareDirName: string } };
      expect(initialBody.ok).toBe(true);
      expect(initialBody.config.shareDirName).toBe('share');

      const putRes = await fetch(`${baseUrl}/api/file-hub/config`, {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({
          schemaVersion: 1,
          defaultStorageDeviceId: 't2s',
          defaultStorageRoot: '/data/zterm-hub',
          shareDirName: 'share',
          registeredStorageDevices: [
            {
              deviceId: 't2s',
              displayName: 'T2S NAS',
              storageKind: 'nas',
              defaultRootPath: '/data/zterm-hub',
              shareDirName: 'share',
              source: 'account-configured',
            },
          ],
        }),
      });
      expect(putRes.status).toBe(200);
      const putBody = (await putRes.json()) as { ok: boolean; config: { defaultStorageDeviceId?: string } };
      expect(putBody.ok).toBe(true);
      expect(putBody.config.defaultStorageDeviceId).toBe('t2s');

      const getUpdated = await fetch(`${baseUrl}/api/file-hub/config`, { headers: authHeaders });
      const updatedBody = (await getUpdated.json()) as { config: { defaultStorageRoot?: string } };
      expect(updatedBody.config.defaultStorageRoot).toBe('/data/zterm-hub');
    } finally {
      await stopRelay(child, tempRoot);
    }
  });
});
