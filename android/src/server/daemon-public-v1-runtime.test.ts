import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer, type RequestListener, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TraversalRelayStore } from '../traversal-relay/store';
import { filterRelayDirectoryByAppId } from '@zterm/shared/relay-directory';
import {
  createDaemonPublicV1Runtime,
  type DaemonPublicV1Runtime,
  type DaemonRuntimeDescriptor,
} from './daemon-public-v1-runtime';

interface RunningServer {
  server: Server;
  baseUrl: string;
  close: () => Promise<void>;
}

async function startHttpServer(
  handler: RequestListener,
): Promise<RunningServer> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('failed to bind ephemeral port');
  }
  const baseUrl = `http://127.0.0.1:${address.port}`;
  return {
    server,
    baseUrl,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function startMiniRelayServer(storePath: string) {
  const store = new TraversalRelayStore(storePath);
  const running = await startHttpServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    const raw = Buffer.concat(chunks).toString('utf8').trim();
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    const send = (code: number, data: unknown) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (req.method === 'POST' && url.pathname === '/api/auth/register') {
      const user = store.register(String(body.username || ''), String(body.password || ''));
      send(201, { ok: true, user });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/auth/login') {
      try {
        const login = store.login(String(body.username || ''), String(body.password || ''));
        send(200, {
          ok: true,
          accessToken: login.token,
          refreshToken: login.refreshToken,
          expiresAt: login.expiresAt,
          user: login.user,
          directory: store.getAccountDirectory(login.user.id),
        });
      } catch (err) {
        send(401, { ok: false, message: err instanceof Error ? err.message : String(err) });
      }
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/auth/refresh') {
      try {
        const refreshed = store.refreshToken(String(body.refreshToken || ''));
        send(200, {
          ok: true,
          accessToken: refreshed.token,
          refreshToken: refreshed.refreshToken,
          expiresAt: refreshed.expiresAt,
          user: refreshed.user,
          directory: store.getAccountDirectory(refreshed.user.id),
        });
      } catch (err) {
        send(401, { ok: false, code: 'auth_invalid', message: err instanceof Error ? err.message : String(err) });
      }
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/auth/logout') {
      const auth = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      store.revokeToken(auth);
      send(200, { ok: true });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/directory') {
      const auth = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      const user = store.authenticate(auth);
      if (!user) {
        send(401, { ok: false, message: 'unauthorized' });
        return;
      }
      const dir = filterRelayDirectoryByAppId(store.getAccountDirectory(user.id), url.searchParams.get('appId'));
      send(200, { ok: true, user, directory: dir });
      return;
    }
    send(404, { ok: false });
  });
  return { store, ...running };
}

async function openSseCollector(url: string, token: string) {
  const controller = new AbortController();
  const events: Array<{ event: string; data: unknown }> = [];
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: controller.signal,
  });
  if (!res.ok || !res.body) {
    throw new Error(`SSE connect failed (${res.status})`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const pump = (async () => {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let splitIdx = buffer.indexOf('\n\n');
        while (splitIdx >= 0) {
          const rawBlock = buffer.slice(0, splitIdx);
          buffer = buffer.slice(splitIdx + 2);
          splitIdx = buffer.indexOf('\n\n');
          let eventName = 'message';
          let dataLine = '';
          for (const line of rawBlock.split('\n')) {
            if (line.startsWith('event:')) eventName = line.slice(6).trim();
            if (line.startsWith('data:')) dataLine += line.slice(5).trim();
          }
          if (dataLine) {
            events.push({ event: eventName, data: JSON.parse(dataLine) });
          }
        }
      }
    } catch {
      // closed via abort
    }
  })();
  return {
    events,
    close: async () => {
      controller.abort();
      await pump;
    },
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('waitFor timed out');
    }
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe('daemon public v1 interconnect dual-daemon E2E', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn();
    }
  });

  it('supports runtime discovery, Relay auth+refresh, appId directory, isolated SSE messaging, ack/consume, target_app_offline, peer_unreachable, and ttl_expired', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'zterm-public-v1-e2e-'));
    cleanups.push(() => rmSync(tempDir, { recursive: true, force: true }));

    // 1. Start real Relay Account Center
    const relay = await startMiniRelayServer(join(tempDir, 'relay-store.json'));
    cleanups.push(() => relay.close());
    const user = relay.store.register('jason', 'secret-pass-123');

    // Verify Relay /api/auth/login + /api/auth/refresh rotation
    const loginRes = await fetch(`${relay.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'jason', password: 'secret-pass-123', appId: 'humanagent' }),
    });
    const loginJson = (await loginRes.json()) as {
      ok: boolean;
      accessToken: string;
      refreshToken: string;
      expiresAt: string;
    };
    expect(loginJson.ok).toBe(true);
    expect(loginJson.refreshToken).toBeTruthy();
    expect(loginJson.expiresAt).toBeTruthy();

    const refreshRes = await fetch(`${relay.baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: loginJson.refreshToken }),
    });
    const refreshJson = (await refreshRes.json()) as {
      ok: boolean;
      accessToken: string;
      refreshToken: string;
    };
    expect(refreshJson.ok).toBe(true);
    expect(refreshJson.accessToken).not.toBe(loginJson.accessToken);
    expect(refreshJson.refreshToken).not.toBe(loginJson.refreshToken);

    // 2. Start Daemon A & Daemon B as real HTTP servers
    let runtimeA!: DaemonPublicV1Runtime;
    let runtimeB!: DaemonPublicV1Runtime;
    const serverA = await startHttpServer(async (req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (await runtimeA.handleHttpRequest(req, res, url)) return;
      res.writeHead(404);
      res.end();
    });
    cleanups.push(() => serverA.close());

    const serverB = await startHttpServer(async (req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (await runtimeB.handleHttpRequest(req, res, url)) return;
      res.writeHead(404);
      res.end();
    });
    cleanups.push(() => serverB.close());

    const runtimeFileA = join(tempDir, 'daemon-a-runtime.json');
    const runtimeFileB = join(tempDir, 'daemon-b-runtime.json');
    const portA = Number(new URL(serverA.baseUrl).port);
    const portB = Number(new URL(serverB.baseUrl).port);

    runtimeA = createDaemonPublicV1Runtime({
      baseUrl: serverA.baseUrl,
      wsUrl: `ws://127.0.0.1:${portA}`,
      localToken: 'token-daemon-a',
      deviceId: 'device-a',
      daemonHostId: 'host-a',
      stateDir: join(tempDir, 'state-a'),
      runtimeFilePath: runtimeFileA,
      defaultRelayBaseUrl: relay.baseUrl,
      outboxRetryIntervalMs: 60_000,
      onAppsChanged: (apps) => {
        relay.store.publishDaemonDirectory({
          userId: user.id,
          deviceId: 'device-a',
          hostId: 'host-a',
          deviceName: 'Machine A',
          endpoints: [
            {
              id: 'lan:a',
              kind: 'lan',
              host: '127.0.0.1',
              port: portA,
              authToken: 'token-daemon-a',
              authRequired: true,
              lastSeenAt: new Date().toISOString(),
            },
          ],
          sessions: [],
          apps,
        });
      },
    });
    cleanups.push(() => runtimeA.dispose());

    runtimeB = createDaemonPublicV1Runtime({
      baseUrl: serverB.baseUrl,
      wsUrl: `ws://127.0.0.1:${portB}`,
      localToken: 'token-daemon-b',
      deviceId: 'device-b',
      daemonHostId: 'host-b',
      stateDir: join(tempDir, 'state-b'),
      runtimeFilePath: runtimeFileB,
      defaultRelayBaseUrl: relay.baseUrl,
      outboxRetryIntervalMs: 60_000,
      onAppsChanged: (apps) => {
        relay.store.publishDaemonDirectory({
          userId: user.id,
          deviceId: 'device-b',
          hostId: 'host-b',
          deviceName: 'Machine B',
          endpoints: [
            {
              id: 'lan:b',
              kind: 'lan',
              host: '127.0.0.1',
              port: portB,
              authToken: 'token-daemon-b',
              authRequired: true,
              lastSeenAt: new Date().toISOString(),
            },
          ],
          sessions: [],
          apps,
        });
      },
    });
    cleanups.push(() => runtimeB.dispose());

    // 3. Verify daemon-runtime.json exists with mode 0600 and valid descriptor
    const descriptorA = JSON.parse(readFileSync(runtimeFileA, 'utf8')) as DaemonRuntimeDescriptor;
    expect(descriptorA.baseUrl).toBe(serverA.baseUrl);
    expect(descriptorA.localToken).toBe('token-daemon-a');
    expect(descriptorA.protocolVersion).toBe(1);
    expect(statSync(runtimeFileA).mode & 0o777).toBe(0o600);

    // 4. Shared login via Daemon A /v1/auth/login + /v1/auth/status
    const daemonLogin = await fetch(`${descriptorA.baseUrl}/v1/auth/login`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${descriptorA.localToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ username: 'jason', password: 'secret-pass-123', appId: 'humanagent' }),
    });
    expect(daemonLogin.status).toBe(200);
    const authStatus = await (
      await fetch(`${descriptorA.baseUrl}/v1/auth/status`, {
        headers: { Authorization: `Bearer ${descriptorA.localToken}` },
      })
    ).json() as { loggedIn: boolean; user: { username: string }; password?: string };
    expect(authStatus.loggedIn).toBe(true);
    expect(authStatus.user.username).toBe('jason');
    expect(authStatus.password).toBeUndefined();

    // 5. Register humanagent on Daemon A; Daemon B has NOT registered humanagent yet
    await fetch(`${serverA.baseUrl}/v1/apps/register`, {
      method: 'POST',
      headers: { Authorization: 'Bearer token-daemon-a', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        appId: 'humanagent',
        instanceId: 'ha-a',
        version: '0.1.0',
        capabilities: ['ticket.v1', 'comm.v1'],
      }),
    });

    // Publish Daemon B with no humanagent app so Daemon B is online, but targetAppId is offline
    relay.store.publishDaemonDirectory({
      userId: user.id,
      deviceId: 'device-b',
      hostId: 'host-b',
      deviceName: 'Machine B',
      endpoints: [
        {
          id: 'lan:b',
          kind: 'lan',
          host: '127.0.0.1',
          port: portB,
          authToken: 'token-daemon-b',
          authRequired: true,
          lastSeenAt: new Date().toISOString(),
        },
      ],
      sessions: [],
      apps: [],
    });

    // 6. Test target_app_offline (fail_fast vs durable_queue)
    const failFastOffline = await (
      await fetch(`${serverA.baseUrl}/v1/messages/send`, {
        method: 'POST',
        headers: { Authorization: 'Bearer token-daemon-a', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetDeviceId: 'device-b',
          envelope: {
            messageId: 'msg-offline-ff',
            sourceAppId: 'humanagent',
            targetAppId: 'humanagent',
            topic: 'ticket.create',
            body: { id: 1 },
            deliveryMode: 'fail_fast',
          },
        }),
      })
    ).json() as { status: string; queued: boolean };
    expect(failFastOffline.status).toBe('target_app_offline');
    expect(failFastOffline.queued).toBe(false);

    const durableOffline = await (
      await fetch(`${serverA.baseUrl}/v1/messages/send`, {
        method: 'POST',
        headers: { Authorization: 'Bearer token-daemon-a', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetDeviceId: 'device-b',
          envelope: {
            messageId: 'msg-offline-dq',
            sourceAppId: 'humanagent',
            targetAppId: 'humanagent',
            topic: 'ticket.create',
            body: { id: 2 },
            deliveryMode: 'durable_queue',
          },
        }),
      })
    ).json() as { status: string; queued: boolean };
    expect(durableOffline.status).toBe('target_app_offline');
    expect(durableOffline.queued).toBe(true);

    // 7. Subscribe SSE on Daemon B for humanagent AND zterm (isolation check), then register humanagent on B
    const sseHumanAgentB = await openSseCollector(`${serverB.baseUrl}/v1/messages/stream?appId=humanagent`, 'token-daemon-b');
    cleanups.push(() => sseHumanAgentB.close());
    const sseZtermB = await openSseCollector(`${serverB.baseUrl}/v1/messages/stream?appId=zterm`, 'token-daemon-b');
    cleanups.push(() => sseZtermB.close());

    await fetch(`${serverB.baseUrl}/v1/apps/register`, {
      method: 'POST',
      headers: { Authorization: 'Bearer token-daemon-b', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        appId: 'humanagent',
        instanceId: 'ha-b',
        version: '0.1.0',
        capabilities: ['ticket.v1'],
      }),
    });

    // Queued message should auto-deliver to humanagent SSE, NEVER to zterm SSE!
    await waitFor(() => sseHumanAgentB.events.some((e) => e.event === 'message'));
    expect(
      sseHumanAgentB.events.some(
        (e) => e.event === 'message' && (e.data as { messageId: string }).messageId === 'msg-offline-dq',
      ),
    ).toBe(true);
    expect(sseZtermB.events.filter((e) => e.event === 'message')).toHaveLength(0);

    // 8. Directory discovery filtered by appId=humanagent finds both devices
    const dirRes = await (
      await fetch(`${serverA.baseUrl}/v1/directory?appId=humanagent`, {
        headers: { Authorization: 'Bearer token-daemon-a' },
      })
    ).json() as { directory: { devices: Array<{ deviceId: string; daemon: { apps?: Array<{ appId: string }> } }> } };
    expect(dirRes.directory.devices.map((d) => d.deviceId).sort()).toEqual(['device-a', 'device-b']);

    // 9. Send live JSON envelope -> delivered -> ack -> consume -> status
    const liveSend = await (
      await fetch(`${serverA.baseUrl}/v1/messages/send`, {
        method: 'POST',
        headers: { Authorization: 'Bearer token-daemon-a', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetDeviceId: 'device-b',
          envelope: {
            messageId: 'msg-live-1',
            sourceAppId: 'humanagent',
            targetAppId: 'humanagent',
            topic: 'comm.send',
            contentType: 'application/json',
            correlationId: 'corr-live-1',
            body: { text: 'hello from A' },
            deliveryMode: 'fail_fast',
          },
        }),
      })
    ).json() as { status: string; routeKind: string };
    expect(liveSend.status).toBe('delivered');
    expect(liveSend.routeKind).toBe('lan');

    await waitFor(() =>
      sseHumanAgentB.events.some(
        (e) => e.event === 'message' && (e.data as { messageId: string }).messageId === 'msg-live-1',
      ),
    );
    expect(sseZtermB.events.filter((e) => e.event === 'message')).toHaveLength(0);

    const ackRes = await (
      await fetch(`${serverB.baseUrl}/v1/messages/msg-live-1/ack`, {
        method: 'POST',
        headers: { Authorization: 'Bearer token-daemon-b' },
      })
    ).json() as { ok: boolean; state: string };
    expect(ackRes.ok).toBe(true);
    expect(ackRes.state).toBe('delivered');

    const consumeRes = await (
      await fetch(`${serverB.baseUrl}/v1/messages/msg-live-1/consume`, {
        method: 'POST',
        headers: { Authorization: 'Bearer token-daemon-b' },
      })
    ).json() as { ok: boolean; state: string };
    expect(consumeRes.ok).toBe(true);
    expect(consumeRes.state).toBe('consumed');

    const statusRes = await (
      await fetch(`${serverB.baseUrl}/v1/messages/msg-live-1/status`, {
        headers: { Authorization: 'Bearer token-daemon-b' },
      })
    ).json() as { status: string };
    expect(statusRes.status).toBe('consumed');

    // 10. Test peer_unreachable (fail_fast + durable_queue + ttl_expired)
    const unreachableFf = await (
      await fetch(`${serverA.baseUrl}/v1/messages/send`, {
        method: 'POST',
        headers: { Authorization: 'Bearer token-daemon-a', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetDeviceId: 'device-offline-ghost',
          envelope: {
            messageId: 'msg-unreach-ff',
            sourceAppId: 'humanagent',
            targetAppId: 'humanagent',
            topic: 'workspace.probe',
            body: {},
            deliveryMode: 'fail_fast',
          },
        }),
      })
    ).json() as { status: string; queued: boolean };
    expect(unreachableFf.status).toBe('peer_unreachable');
    expect(unreachableFf.queued).toBe(false);

    const sseHumanAgentA = await openSseCollector(`${serverA.baseUrl}/v1/messages/stream?appId=humanagent`, 'token-daemon-a');
    cleanups.push(() => sseHumanAgentA.close());

    const ttlSend = await (
      await fetch(`${serverA.baseUrl}/v1/messages/send`, {
        method: 'POST',
        headers: { Authorization: 'Bearer token-daemon-a', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetDeviceId: 'device-offline-ghost',
          envelope: {
            messageId: 'msg-ttl-exp',
            sourceAppId: 'humanagent',
            targetAppId: 'humanagent',
            topic: 'workspace.probe',
            body: {},
            deliveryMode: 'durable_queue',
            ttlMs: 30,
          },
        }),
      })
    ).json() as { status: string; queued: boolean };
    expect(ttlSend.status).toBe('peer_unreachable');
    expect(ttlSend.queued).toBe(true);

    await new Promise((r) => setTimeout(r, 50));
    await runtimeA.flushOutboxNow();

    await waitFor(() =>
      sseHumanAgentA.events.some(
        (e) => e.event === 'ttl_expired' && (e.data as { messageId: string }).messageId === 'msg-ttl-exp',
      ),
    );
    const expiredStatus = await (
      await fetch(`${serverA.baseUrl}/v1/messages/msg-ttl-exp/status`, {
        headers: { Authorization: 'Bearer token-daemon-a' },
      })
    ).json() as { status: string };
    expect(expiredStatus.status).toBe('ttl_expired');
  });
});
