import { spawn, type ChildProcess } from 'child_process';
import { createServer as createNetServer } from 'net';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { WebSocket } from 'ws';
import { describe, expect, it } from 'vitest';
import { RelayNetworkPolicyStore } from './network-policy-store';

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

function waitForEnvelope(
  socket: WebSocket,
  predicate: (env: Record<string, unknown>) => boolean,
  timeoutMs = 5000,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off('message', onMsg);
      reject(new Error('timed out waiting for ws envelope'));
    }, timeoutMs);
    const onMsg = (raw: WebSocket.RawData) => {
      const parsed = JSON.parse(String(raw)) as Record<string, unknown>;
      if (predicate(parsed)) {
        clearTimeout(timer);
        socket.off('message', onMsg);
        resolve(parsed);
      }
    };
    socket.on('message', onMsg);
  });
}

describe('RelayNetworkPolicyStore and /api/network/policy', () => {
  it('enforces Last-Writer-Wins ordering and persists atomically per user', () => {
    const root = mkdtempSync(join(tmpdir(), 'zterm-net-pol-'));
    try {
      const storePath = join(root, 'network-policy.json');
      const store = new RelayNetworkPolicyStore(storePath);
      expect(store.read('user-1')).toBeNull();

      const first = store.write('user-1', {
        primaryNetwork: 'wan',
        updatedAtMs: 2000,
        updatedByDeviceId: 'phone-a',
      });
      expect(first.applied).toBe(true);
      expect(first.policy.primaryNetwork).toBe('wan');
      expect(first.policy.updatedAtMs).toBe(2000);

      // Older write is rejected by LWW.
      const stale = store.write('user-1', {
        primaryNetwork: 'lan',
        updatedAtMs: 1500,
        updatedByDeviceId: 'mac-b',
      });
      expect(stale.applied).toBe(false);
      expect(stale.policy.primaryNetwork).toBe('wan');
      expect(stale.policy.updatedAtMs).toBe(2000);

      // Newer write wins and persists across reloads.
      const newer = store.write('user-1', {
        primaryNetwork: 'lan',
        updatedAtMs: 2500,
        updatedByDeviceId: 'mac-b',
      });
      expect(newer.applied).toBe(true);
      expect(newer.policy.primaryNetwork).toBe('lan');

      const reloaded = new RelayNetworkPolicyStore(storePath).read('user-1');
      expect(reloaded?.primaryNetwork).toBe('lan');
      expect(reloaded?.updatedAtMs).toBe(2500);
      expect(new RelayNetworkPolicyStore(storePath).read('user-2')).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('serves GET/PUT /api/network/policy and pushes live updates to host and device sockets', async () => {
    const port = await availablePort();
    const tempRoot = mkdtempSync(join(tmpdir(), 'zterm-net-pol-http-'));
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
    const wsBase = `ws://127.0.0.1:${port}`;
    let hostWs: WebSocket | null = null;
    let deviceWs: WebSocket | null = null;
    try {
      await waitForHttpOk(`${baseUrl}/health`);
      const regRes = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'netpol_user', password: 'password-123456' }),
      });
      expect(regRes.status).toBe(201);
      const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'netpol_user', password: 'password-123456' }),
      });
      expect(loginRes.status).toBe(200);
      const loginBody = await loginRes.json() as { accessToken: string };
      const token = loginBody.accessToken;
      const authHeaders = {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      };

      const initialRes = await fetch(`${baseUrl}/api/network/policy`, { headers: authHeaders });
      expect(initialRes.status).toBe(200);
      expect(await initialRes.json()).toEqual({ ok: true, policy: null });

      hostWs = new WebSocket(`${wsBase}/ws/host?token=${encodeURIComponent(token)}&hostId=host-1&deviceId=dev-host-1`);
      deviceWs = new WebSocket(`${wsBase}/ws/devices?token=${encodeURIComponent(token)}&deviceId=dev-client-1`);
      await Promise.all([
        waitForEnvelope(hostWs, (e) => e.type === 'relay-ready'),
        waitForEnvelope(deviceWs, (e) => e.type === 'directory-snapshot'),
      ]);

      const hostUpdatePromise = waitForEnvelope(hostWs, (e) => e.type === 'global-network-policy-update');
      const deviceUpdatePromise = waitForEnvelope(deviceWs, (e) => e.type === 'global-network-policy-update');

      const putRes = await fetch(`${baseUrl}/api/network/policy`, {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({
          primaryNetwork: 'wan',
          updatedAtMs: 5000,
          updatedByDeviceId: 'dev-client-1',
        }),
      });
      expect(putRes.status).toBe(200);
      expect(await putRes.json()).toEqual({
        ok: true,
        applied: true,
        policy: {
          schemaVersion: 1,
          primaryNetwork: 'wan',
          updatedAtMs: 5000,
          updatedByDeviceId: 'dev-client-1',
        },
      });

      const [hostEnv, deviceEnv] = await Promise.all([hostUpdatePromise, deviceUpdatePromise]);
      expect((hostEnv.payload as { primaryNetwork?: string }).primaryNetwork).toBe('wan');
      expect((deviceEnv.payload as { primaryNetwork?: string }).primaryNetwork).toBe('wan');

      const stalePutRes = await fetch(`${baseUrl}/api/network/policy`, {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({
          primaryNetwork: 'lan',
          updatedAtMs: 4000,
          updatedByDeviceId: 'dev-host-1',
        }),
      });
      expect(stalePutRes.status).toBe(200);
      expect(await stalePutRes.json()).toMatchObject({
        ok: true,
        applied: false,
        policy: { primaryNetwork: 'wan', updatedAtMs: 5000 },
      });

      // Reconnecting host receives the persisted policy automatically.
      const hostWs2 = new WebSocket(`${wsBase}/ws/host?token=${encodeURIComponent(token)}&hostId=host-2&deviceId=dev-host-2`);
      const replayEnv = await waitForEnvelope(hostWs2, (e) => e.type === 'global-network-policy-update');
      expect((replayEnv.payload as { primaryNetwork?: string }).primaryNetwork).toBe('wan');
      hostWs2.close();
    } finally {
      hostWs?.close();
      deviceWs?.close();
      await stopRelay(child, tempRoot);
    }
  }, 15_000);
});
