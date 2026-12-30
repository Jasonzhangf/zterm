import { spawn, type ChildProcess } from 'child_process';
import { createServer as createNetServer } from 'net';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { WebSocket } from 'ws';
import { afterEach, describe, expect, it } from 'vitest';

interface RelayFixture {
  child: ChildProcess;
  port: number;
  tempRoot: string;
  baseUrl: string;
  wsDevicesUrl: string;
  output: string[];
}

let currentFixture: RelayFixture | null = null;
let fixtureSequence = 0;

function uniqueName(label: string) {
  fixtureSequence += 1;
  return `rws-api-${label}-${process.pid}-${Date.now()}-${fixtureSequence}`;
}

function availablePort() {
  return new Promise<number>((resolve, reject) => {
    const server = createNetServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('failed to allocate test port')));
        return;
      }
      const port = address.port;
      server.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

async function waitForHttpOk(url: string, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = 'not attempted';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`relay server did not become healthy: ${lastError}`);
}

async function stopChild(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      child.off('exit', onExit);
      reject(new Error('relay child did not exit after SIGTERM'));
    }, 8_000);
    timeout.unref?.();
    const onExit = () => {
      clearTimeout(timeout);
      resolve();
    };
    child.once('exit', onExit);
    child.kill('SIGTERM');
  });
}

async function stopRelayFixture(fixture: RelayFixture, removeTempRoot: boolean) {
  await stopChild(fixture.child);
  if (removeTempRoot) rmSync(fixture.tempRoot, { recursive: true, force: true });
}

async function startRelayFixture(existingTempRoot?: string): Promise<RelayFixture> {
  const tempRoot = existingTempRoot || mkdtempSync(join(tmpdir(), 'zterm-rws-api-test-'));
  const updatesDir = join(tempRoot, 'updates');
  const dataDir = join(tempRoot, 'data');
  mkdirSync(updatesDir, { recursive: true });
  writeFileSync(join(updatesDir, 'latest.json'), '{"versionCode":1,"apkUrl":"noop.apk"}\n');
  writeFileSync(join(updatesDir, 'noop.apk'), 'noop');

  const port = await availablePort();
  const output: string[] = [];
  const child = spawn(join(process.cwd(), 'node_modules', '.bin', 'tsx'), ['src/traversal-relay/server.ts'], {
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
  });
  child.stdout?.on('data', (chunk) => output.push(String(chunk)));
  child.stderr?.on('data', (chunk) => output.push(String(chunk)));

  const fixture: RelayFixture = {
    child,
    port,
    tempRoot,
    baseUrl: `http://127.0.0.1:${port}/relay`,
    wsDevicesUrl: `ws://127.0.0.1:${port}/relay/ws/devices`,
    output,
  };
  try {
    await waitForHttpOk(`${fixture.baseUrl}/health`);
  } catch (error) {
    try {
      await stopRelayFixture(fixture, true);
    } catch {
      // ignore cleanup error
    }
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n${output.join('')}`);
  }
  return fixture;
}

async function bootRelayFixture() {
  const fixture = await startRelayFixture();
  currentFixture = fixture;
  return fixture;
}

async function restartRelayFixture(fixture: RelayFixture) {
  await stopRelayFixture(fixture, false);
  return startRelayFixture(fixture.tempRoot);
}

async function apiRequest(
  fixture: RelayFixture,
  method: string,
  path: string,
  options: { token?: string; body?: unknown } = {},
) {
  const headers: Record<string, string> = {};
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  const body = options.body !== undefined ? JSON.stringify(options.body) : undefined;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${fixture.baseUrl}${path}`, { method, headers, body });
  const text = await response.text();
  let parsed: Record<string, any> | null = null;
  if (text.trim()) {
    try {
      parsed = JSON.parse(text) as Record<string, any>;
    } catch {
      parsed = null;
    }
  }
  return { status: response.status, body: parsed };
}

async function registerAndLogin(fixture: RelayFixture, label: string) {
  const username = uniqueName(label);
  const password = `pw-${uniqueName(label)}`;
  const register = await apiRequest(fixture, 'POST', '/api/auth/register', { body: { username, password } });
  expect(register.status).toBe(201);
  const login = await apiRequest(fixture, 'POST', '/api/auth/login', { body: { username, password } });
  expect(login.status).toBe(200);
  return { id: register.body?.user?.id as string, token: login.body?.accessToken as string, username, password };
}

afterEach(async () => {
  const fixture = currentFixture;
  currentFixture = null;
  if (fixture) await stopRelayFixture(fixture, true);
});

describe('relay remote-window shortcuts LWW account sync API', () => {
  it('enforces bearer auth, applies LWW updates including deletions, isolates accounts, persists across restart, and broadcasts push topic', async () => {
    const fixture = await bootRelayFixture();

    const unauthGet = await apiRequest(fixture, 'GET', '/api/remote-window-shortcuts');
    expect(unauthGet.status).toBe(401);
    const unauthPut = await apiRequest(fixture, 'PUT', '/api/remote-window-shortcuts', { body: { items: [] } });
    expect(unauthPut.status).toBe(401);

    const account = await registerAndLogin(fixture, 'owner');
    const other = await registerAndLogin(fixture, 'other');

    const empty = await apiRequest(fixture, 'GET', '/api/remote-window-shortcuts', { token: account.token });
    expect(empty.status).toBe(200);
    expect(empty.body).toEqual({ ok: true, items: [], updatedAt: 0 });

    const wsUrl = new URL(fixture.wsDevicesUrl);
    wsUrl.searchParams.set('token', account.token);
    wsUrl.searchParams.set('deviceId', 'mac-listener');
    wsUrl.searchParams.set('platform', 'macos');
    const ws = new WebSocket(wsUrl.toString());
    const receivedPushes: Array<Record<string, any>> = [];
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(String(data)) as Record<string, any>;
        if (msg.type === 'app-topic-push' && msg.payload?.topic === 'zterm.remote-window-shortcuts.push') {
          receivedPushes.push(msg.payload.body as Record<string, any>);
        }
      } catch {
        // ignore non-json
      }
    });

    try {
      const first = await apiRequest(fixture, 'PUT', '/api/remote-window-shortcuts', {
        token: account.token,
        body: {
          items: [
            { id: 'esc', label: 'Esc', keyInput: { key: 'Escape', code: 'Escape' }, order: 0, builtIn: true, category: 'nav' },
            { id: 'phrase-1', label: '继续执行', sequence: '继续执行\r', order: 1, category: 'phrase-custom' },
          ],
          updatedAt: 5000,
          updatedByDeviceId: 'mac-1',
        },
      });
      expect(first.status).toBe(200);
      expect(first.body).toMatchObject({ ok: true, applied: true, updatedAt: 5000, updatedByDeviceId: 'mac-1' });
      expect(first.body?.items).toHaveLength(2);

      // Wait briefly for WebSocket push delivery.
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(receivedPushes).toHaveLength(1);
      expect(receivedPushes[0]).toMatchObject({ updatedAt: 5000, updatedByDeviceId: 'mac-1' });
      expect(receivedPushes[0].items).toHaveLength(2);

      // Stale write is rejected by LWW and does not broadcast.
      const stale = await apiRequest(fixture, 'PUT', '/api/remote-window-shortcuts', {
        token: account.token,
        body: { items: [], updatedAt: 2000, updatedByDeviceId: 'phone-stale' },
      });
      expect(stale.status).toBe(200);
      expect(stale.body).toMatchObject({ ok: true, applied: false, updatedAt: 5000, updatedByDeviceId: 'mac-1' });
      expect(stale.body?.items).toHaveLength(2);

      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(receivedPushes).toHaveLength(1);

      // Newer write deleting phrase-1 wins and broadcasts.
      const afterDelete = await apiRequest(fixture, 'PUT', '/api/remote-window-shortcuts', {
        token: account.token,
        body: {
          items: [
            { id: 'esc', label: 'Esc', keyInput: { key: 'Escape', code: 'Escape' }, order: 0, builtIn: true, category: 'nav' },
          ],
          updatedAt: 7000,
          updatedByDeviceId: 'mac-2',
        },
      });
      expect(afterDelete.status).toBe(200);
      expect(afterDelete.body).toMatchObject({ ok: true, applied: true, updatedAt: 7000, updatedByDeviceId: 'mac-2' });
      expect(afterDelete.body?.items).toHaveLength(1);

      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(receivedPushes).toHaveLength(2);
      expect(receivedPushes[1]).toMatchObject({ updatedAt: 7000, updatedByDeviceId: 'mac-2' });
      expect(receivedPushes[1].items).toHaveLength(1);
    } finally {
      ws.close();
    }

    // Other account is isolated.
    const otherGet = await apiRequest(fixture, 'GET', '/api/remote-window-shortcuts', { token: other.token });
    expect(otherGet.body).toEqual({ ok: true, items: [], updatedAt: 0 });

    // Unknown keys rejected.
    const bad = await apiRequest(fixture, 'PUT', '/api/remote-window-shortcuts', {
      token: account.token,
      body: { items: [], badKey: true },
    });
    expect(bad.status).toBe(400);

    // Persists across relay restart.
    const restarted = await restartRelayFixture(fixture);
    currentFixture = restarted;
    const login = await apiRequest(restarted, 'POST', '/api/auth/login', {
      body: { username: account.username, password: account.password },
    });
    const persisted = await apiRequest(restarted, 'GET', '/api/remote-window-shortcuts', {
      token: login.body?.accessToken as string,
    });
    expect(persisted.status).toBe(200);
    expect(persisted.body).toMatchObject({ ok: true, updatedAt: 7000, updatedByDeviceId: 'mac-2' });
    expect(persisted.body?.items).toHaveLength(1);
  }, 30_000);
});
