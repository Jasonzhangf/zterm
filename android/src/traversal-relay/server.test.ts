import { spawn, type ChildProcess } from 'child_process';
import { createServer as createNetServer } from 'net';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';

function readServerSource() {
  const main = readFileSync(join(process.cwd(), 'src/traversal-relay/server.ts'), 'utf8');
  const helpers = readFileSync(join(process.cwd(), 'src/traversal-relay/server-helpers.ts'), 'utf8');
  const httpApiHelpers = readFileSync(join(process.cwd(), 'src/traversal-relay/http-api-helpers.ts'), 'utf8');
  return `${main}\n${helpers}\n${httpApiHelpers}`;
}

function availablePort() {
  return new Promise<number>((resolve, reject) => {
    const server = createNetServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('failed to allocate relay test port')));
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

async function startRelayServer() {
  const port = await availablePort();
  const tempRoot = mkdtempSync(join(tmpdir(), 'zterm-relay-host-replace-test-'));
  const updatesDir = join(tempRoot, 'updates');
  mkdirSync(updatesDir, { recursive: true });
  writeFileSync(join(updatesDir, 'latest.json'), '{"versionCode":1,"apkUrl":"noop.apk"}\n');
  writeFileSync(join(updatesDir, 'noop.apk'), 'noop');

  const output: string[] = [];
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
  child.stdout.on('data', (chunk) => output.push(String(chunk)));
  child.stderr.on('data', (chunk) => output.push(String(chunk)));

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await waitForHttpOk(`${baseUrl}/health`);
  } catch (error) {
    await stopRelayServer(child, tempRoot);
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n${output.join('')}`);
  }
  return { baseUrl, wsBaseUrl: `ws://127.0.0.1:${port}`, child, tempRoot, output };
}

async function stopRelayServer(child: ChildProcess, tempRoot: string) {
  if (child.exitCode === null && !child.killed) {
    child.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      const timeout = setTimeout(() => {
        if (child.exitCode === null && !child.killed) {
          child.kill('SIGKILL');
        }
        resolve();
      }, 3000);
      timeout.unref?.();
      child.once('exit', () => {
        clearTimeout(timeout);
        resolve();
      });
    });
  }
  rmSync(tempRoot, { recursive: true, force: true });
}

async function registerAndLogin(baseUrl: string) {
  const username = `relay-host-replace-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const password = `pw-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const registerResponse = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  expect(registerResponse.status).toBe(201);
  const loginResponse = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const login = await loginResponse.json() as { accessToken?: string };
  expect(loginResponse.ok).toBe(true);
  expect(login.accessToken).toBeTruthy();
  return login.accessToken as string;
}

function waitForEnvelope<T extends Record<string, unknown>>(
  socket: WebSocket,
  predicate: (envelope: T) => boolean,
  timeoutMs = 5000,
) {
  return new Promise<T>((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error('relay envelope timeout'));
    }, timeoutMs);
    timeout.unref?.();
    const cleanup = () => {
      clearTimeout(timeout);
      socket.off('message', onMessage);
      socket.off('error', onError);
      socket.off('close', onClose);
    };
    const onMessage = (raw: WebSocket.RawData) => {
      const envelope = JSON.parse(String(raw)) as T;
      if (!predicate(envelope)) return;
      cleanup();
      resolve(envelope);
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const onClose = (code: number, reason: Buffer) => {
      cleanup();
      reject(new Error(`websocket closed while waiting: ${code} ${reason.toString()}`));
    };
    socket.on('message', onMessage);
    socket.once('error', onError);
    socket.once('close', onClose);
  });
}

function waitForClose(socket: WebSocket, timeoutMs = 5000) {
  return new Promise<{ code: number; reason: string }>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('websocket close timeout')), timeoutMs);
    timeout.unref?.();
    socket.once('close', (code, reason) => {
      clearTimeout(timeout);
      resolve({ code, reason: reason.toString() });
    });
  });
}

async function openSocket(url: string) {
  const socket = new WebSocket(url);
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`websocket open timeout: ${url}`)), 5000);
    timeout.unref?.();
    socket.once('open', () => {
      clearTimeout(timeout);
      resolve();
    });
    socket.once('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
  });
  return socket;
}

async function connectHost(wsBaseUrl: string, accessToken: string, hostId: string, deviceId: string) {
  const socket = await openSocket(
    `${wsBaseUrl}/ws/host?token=${encodeURIComponent(accessToken)}&hostId=${encodeURIComponent(hostId)}&deviceId=${encodeURIComponent(deviceId)}&deviceName=${encodeURIComponent(deviceId)}&platform=test&appVersion=test&daemonVersion=test`,
  );
  await waitForEnvelope(socket, (envelope: { type?: string }) => envelope.type === 'relay-ready');
  return socket;
}

async function connectClient(wsBaseUrl: string, accessToken: string, hostId: string, deviceId: string) {
  return await openSocket(
    `${wsBaseUrl}/ws/client?token=${encodeURIComponent(accessToken)}&hostId=${encodeURIComponent(hostId)}&deviceId=${encodeURIComponent(deviceId)}`,
  );
}

async function waitForDirectoryDevice(
  baseUrl: string,
  accessToken: string,
  hostId: string,
  deviceId: string,
  sessionName: string,
  timeoutMs = 5000,
) {
  const deadline = Date.now() + timeoutMs;
  let lastDirectory: unknown = null;
  while (Date.now() < deadline) {
    const response = await fetch(`${baseUrl}/api/directory`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(response.ok).toBe(true);
    const payload = await response.json() as { directory?: { devices?: Array<any> } };
    lastDirectory = payload.directory;
    const matches = payload.directory?.devices?.filter((device) => device?.daemon?.hostId === hostId) || [];
    if (
      matches.length === 1
      && matches[0]?.deviceId === deviceId
      && matches[0]?.daemon?.presence?.connected === true
      && matches[0]?.daemon?.sessions?.length === 1
      && matches[0]?.daemon?.sessions?.[0]?.name === sessionName
    ) {
      return matches[0];
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`directory device timeout: ${JSON.stringify(lastDirectory)}`);
}

function publishDirectory(socket: WebSocket, sessionName: string) {
  socket.send(JSON.stringify({
    type: 'directory-update',
    directory: {
      endpoints: [],
      sessions: [{ name: sessionName, updatedAt: new Date().toISOString() }],
      publishedAt: new Date().toISOString(),
    },
  }));
}

describe('traversal relay server directory contract', () => {
  it('exposes an authenticated account directory HTTP endpoint', async () => {
    const relay = await startRelayServer();
    try {
      const unauth = await fetch(`${relay.baseUrl}/api/directory`);
      expect(unauth.status).toBe(401);

      const regRes = await fetch(`${relay.baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'dir-user', password: 'password-123' }),
      });
      expect(regRes.status).toBe(201);
      const loginRes = await fetch(`${relay.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'dir-user', password: 'password-123' }),
      });
      expect(loginRes.status).toBe(200);
      const auth = await loginRes.json() as { accessToken?: string };
      const authed = await fetch(`${relay.baseUrl}/api/directory`, {
        headers: { authorization: `Bearer ${auth.accessToken}` },
      });
      expect(authed.status).toBe(200);
      const body = await authed.json() as { ok?: boolean; directory?: { devices?: unknown[] } };
      expect(body.ok).toBe(true);
      expect(Array.isArray(body.directory?.devices)).toBe(true);
    } finally {
      await stopRelayServer(relay.child, relay.tempRoot);
    }
  });

  it('serves update manifest and APK assets from the relay updates directory', async () => {
    const relay = await startRelayServer();
    try {
      const manifestRes = await fetch(`${relay.baseUrl}/updates/latest.json`);
      expect(manifestRes.status).toBe(200);
      const manifest = await manifestRes.json() as { versionCode?: number; apkUrl?: string };
      expect(manifest.versionCode).toBe(1);
      expect(manifest.apkUrl).toBe('noop.apk');

      const headRes = await fetch(`${relay.baseUrl}/updates/latest.json`, { method: 'HEAD' });
      expect(headRes.status).toBe(200);
      expect(await headRes.text()).toBe('');

      const rangeRes = await fetch(`${relay.baseUrl}/updates/noop.apk`, {
        headers: { range: 'bytes=0-1' },
      });
      expect(rangeRes.status).toBe(206);
      expect(rangeRes.headers.get('accept-ranges')).toBe('bytes');
      expect(await rangeRes.text()).toBe('no');
    } finally {
      await stopRelayServer(relay.child, relay.tempRoot);
    }
  });

  it('broadcasts directory snapshots alongside legacy device snapshots', () => {
    const source = readServerSource();

    const broadcastStart = source.indexOf('function broadcastDevices');
    const broadcastEnd = source.indexOf('async function handleHttpRequest');
    const broadcastSource = source.slice(broadcastStart, broadcastEnd);

    expect(broadcastSource).toContain("type: 'devices-snapshot'");
    expect(broadcastSource).toContain("type: 'directory-snapshot'");
    expect(broadcastSource).toContain('dataOps.getAccountDirectory(userId)');
  });

  it('keeps relay device stream heartbeat on typed control envelopes', () => {
    const source = readServerSource();
    const deviceStart = source.indexOf('function registerDeviceStream');
    const deviceSource = source.slice(deviceStart);

    expect(source).toContain("'control-ping'");
    expect(source).toContain("'control-pong'");
    expect(deviceSource).toContain("on: 'control-ping'");
    expect(deviceSource).toContain("type: 'control-pong'");
    expect(deviceSource).toContain('receivedAt: Date.now()');
    expect(deviceSource).not.toContain("type: 'ping'");
    expect(deviceSource).not.toContain("type: 'pong'");
  });

  it('binds relay client debug logs and snapshots to the authenticated connection device', () => {
    const source = readServerSource();

    expect(source).toContain('const relayDeviceId = connection.deviceId;');
    expect(source).toContain('deviceId mismatch for client-debug-log');
    expect(source).toContain('deviceId mismatch for client-debug-snapshot');
  });

  it('lets authenticated daemon hosts publish directory updates without crossing signaling ownership', () => {
    const source = readServerSource();

    const hostStart = source.indexOf('function registerHost');
    const hostEnd = source.indexOf('function registerClient');
    const hostSource = source.slice(hostStart, hostEnd);

    expect(hostSource).toContain("envelope.type === 'directory-update'");
    expect(hostSource).toContain('dataOps.publishDaemonDirectory');
    expect(hostSource).toContain('broadcastDevices(user.id)');
    expect(hostSource).toContain("envelope.type !== 'relay-signal'");
  });

  it('retires stale persisted device bindings before accepting a new daemon registration', () => {
    const source = readServerSource();
    const hostStart = source.indexOf('function registerHost');
    const hostEnd = source.indexOf('function registerClient');
    const hostSource = source.slice(hostStart, hostEnd);

    expect(hostSource).toContain('dataOps.clearOtherDaemonHostBindings');
    expect(hostSource.indexOf('dataOps.clearOtherDaemonHostBindings')).toBeLessThan(
      hostSource.indexOf('hosts.set(key, host)'),
    );
  });

  it('replaces the authenticated stable host generation without letting the old socket retire the new host', () => {
    const source = readServerSource();
    const closeHostStart = source.indexOf('function closeHost');
    const registerHostStart = source.indexOf('function registerHost');
    const registerHostEnd = source.indexOf('function registerClient');
    const closeHostSource = source.slice(closeHostStart, registerHostStart);
    const hostSource = source.slice(registerHostStart, registerHostEnd);

    expect(hostSource).not.toContain('host ${hostId} already connected');
    expect(hostSource).toContain('const replacedHost = hosts.get(key)');
    expect(hostSource).toContain("replacedHost.socket.close(1012, 'host relay replaced')");
    expect(hostSource.indexOf('hosts.set(key, host)')).toBeLessThan(
      hostSource.indexOf("replacedHost.socket.close(1012, 'host relay replaced')"),
    );
    expect(hostSource).toContain('(hosts.get(key) !== host)');
    expect(closeHostSource).toContain('(hosts.get(key) !== host)');
    expect(closeHostSource).toContain('closeHostPeers(host.userId, host.hostId, reason)');
  });

  it('executes stable host replacement without stale old-socket callbacks retiring the new host', async () => {
    const relay = await startRelayServer();
    const sockets: WebSocket[] = [];
    try {
      const accessToken = await registerAndLogin(relay.baseUrl);
      const hostId = 'stable-host';
      const oldHost = await connectHost(relay.wsBaseUrl, accessToken, hostId, 'daemon-old');
      sockets.push(oldHost);
      publishDirectory(oldHost, 'old-session');
      await waitForDirectoryDevice(relay.baseUrl, accessToken, hostId, 'daemon-old', 'old-session');

      const oldClient = await connectClient(relay.wsBaseUrl, accessToken, hostId, 'phone-a');
      sockets.push(oldClient);
      oldClient.send(JSON.stringify({ type: 'rtc-init', payload: { marker: 'old-client' } }));
      const oldPeer = await waitForEnvelope(oldHost, (envelope: { type?: string; peerId?: string }) => (
        envelope.type === 'relay-signal' && Boolean(envelope.peerId)
      ));

      const oldHostClose = waitForClose(oldHost);
      const oldClientClose = waitForClose(oldClient);
      const replacementHost = await connectHost(relay.wsBaseUrl, accessToken, hostId, 'daemon-new');
      sockets.push(replacementHost);
      expect(await oldHostClose).toEqual({ code: 1012, reason: 'host relay replaced' });
      expect(await oldClientClose).toEqual({ code: 1013, reason: 'host relay replaced' });

      publishDirectory(replacementHost, 'new-session');
      await waitForDirectoryDevice(relay.baseUrl, accessToken, hostId, 'daemon-new', 'new-session');

      const replacementClient = await connectClient(relay.wsBaseUrl, accessToken, hostId, 'phone-a');
      sockets.push(replacementClient);
      replacementClient.send(JSON.stringify({ type: 'rtc-init', payload: { marker: 'replacement-client' } }));
      const replacementPeer = await waitForEnvelope(replacementHost, (envelope: { type?: string; peerId?: string }) => (
        envelope.type === 'relay-signal' && Boolean(envelope.peerId)
      ));
      expect(replacementPeer.peerId).not.toBe(oldPeer.peerId);

      const siblingHost = await connectHost(relay.wsBaseUrl, accessToken, 'sibling-host', 'daemon-sibling');
      sockets.push(siblingHost);
      publishDirectory(siblingHost, 'sibling-session');
      await waitForDirectoryDevice(relay.baseUrl, accessToken, hostId, 'daemon-new', 'new-session');
      await waitForDirectoryDevice(relay.baseUrl, accessToken, 'sibling-host', 'daemon-sibling', 'sibling-session');
    } finally {
      for (const socket of sockets) {
        if (socket.readyState < WebSocket.CLOSING) {
          socket.close(1000, 'test cleanup');
        }
      }
      await stopRelayServer(relay.child, relay.tempRoot);
    }
  }, 15_000);

  it('keeps client relay peers idle for 30 minutes after signaling close before notifying the daemon', () => {
    const source = readServerSource();

    const clientStart = source.indexOf('function registerClient');
    const deviceStart = source.indexOf('function registerDeviceStream');
    const clientSource = source.slice(clientStart, deviceStart);

    expect(source).toContain('RELAY_CLIENT_PEER_IDLE_TIMEOUT_MS = 30 * 60 * 1000');
    expect(source).toContain('markClientPeerIdle');
    expect(source).toContain('setTimeout(() => closeIdleClientPeer');

    expect(clientSource).not.toContain("reason: 'client relay websocket closed'");
    expect(clientSource).not.toContain("reason: 'client relay websocket error'");
    expect(clientSource).toContain("markClientPeerIdle(client, 'client relay websocket closed')");
    expect(clientSource).toContain("markClientPeerIdle(client, 'client relay websocket error')");
  });

  it('keys relay peer leases by the concrete client device and rebinds only that client before idle expiry', () => {
    const source = readServerSource();
    const clientStart = source.indexOf('function registerClient');
    const deviceStart = source.indexOf('function registerDeviceStream');
    const clientSource = source.slice(clientStart, deviceStart);

    expect(source).toContain('function clientPeerLeaseKey(userId: string, hostId: string, deviceId: string)');
    expect(source).toContain('(!normalizedDeviceId) ?');
    expect(source).toContain('return null');
    expect(source).not.toContain("deviceId || 'anonymous'");
    expect(clientSource).toContain('!user || !hostId || !deviceId');
    expect(clientSource).toContain("deviceId is required");
    expect(source).toContain('function findActiveClientPeerByLeaseKey');
    expect(source).toContain('function bindClientPeerSocket');
    expect(source).toContain("previousSocket.close(1000, 'relay client socket replaced')");
    expect(source).toContain('(client.socket !== ws || !clients.has(client.peerId))');
    expect(source).toContain('clearIdleClientPeersForHost(userId, hostId, reason)');
  });

  it('uses Rust daemon webrtc bridge for rtc-init renegotiation', () => {
    const rustWebrtc = readFileSync(join(process.cwd(), '../packages/daemon-lite/src/skeleton/webrtc.rs'), 'utf8');
    expect(rustWebrtc).toContain('rtc-init');
  });

  it('serves bounded ZPRB packet-size probe burst GET and POST endpoints', async () => {
    const relay = await startRelayServer();
    try {
      const getResp = await fetch(`${relay.baseUrl}/api/diagnostics/probe-burst?packetBytes=256&targetKbps=1000&durationMs=300&probeId=test-1`);
      expect(getResp.status).toBe(200);
      expect(getResp.headers.get('x-zterm-packet-bytes')).toBe('256');
      const buf = Buffer.from(await getResp.arrayBuffer());
      expect(buf.length % 256).toBe(0);
      expect(buf.length).toBeGreaterThanOrEqual(256);
      expect(buf.subarray(0, 4).toString('ascii')).toBe('ZPRB');

      const uploadBuf = Buffer.alloc(4096, 0x42);
      const postResp = await fetch(`${relay.baseUrl}/api/diagnostics/probe-burst`, {
        method: 'POST',
        body: uploadBuf,
      });
      expect(postResp.status).toBe(200);
      const postJson = (await postResp.json()) as { ok: boolean; receivedBytes: number; goodputMbps: number };
      expect(postJson.ok).toBe(true);
      expect(postJson.receivedBytes).toBe(4096);
      expect(postJson.goodputMbps).toBeGreaterThan(0);
    } finally {
      await stopRelayServer(relay.child, relay.tempRoot);
    }
  }, 15_000);

  it('ingests client failure telemetry, pushes to matching online hosts, drains offline hosts, and honors acks', async () => {
    const relay = await startRelayServer();
    try {
      const registerResp = await fetch(`${relay.baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'telemetry-user',
          password: 'telemetry-password-123',
        }),
      });
      expect(registerResp.status).toBe(201);
      const loginResp = await fetch(`${relay.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'telemetry-user',
          password: 'telemetry-password-123',
        }),
      });
      expect(loginResp.status).toBe(200);
      const auth = (await loginResp.json()) as { accessToken: string };
      expect(auth.accessToken).toBeTruthy();
      const authHeaders = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${auth.accessToken}`,
      };

      // Unauthenticated upload must fail.
      const unauthResp = await fetch(`${relay.baseUrl}/api/telemetry/client-events`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId: 'phone-1', events: [] }),
      });
      expect(unauthResp.status).toBe(401);

      // Connect host-a and host-b.
      const hostAMessages: Array<{ type: string; payload?: { events?: Array<{ eventId: string; reason: string; deviceId: string }> } }> = [];
      const hostBMessages: typeof hostAMessages = [];
      const openHost = (hostId: string, bucket: typeof hostAMessages) => new Promise<WebSocket>((resolve, reject) => {
        const ws = new WebSocket(`${relay.wsBaseUrl}/ws/host?token=${encodeURIComponent(auth.accessToken)}&hostId=${hostId}&deviceId=${hostId}`);
        ws.on('message', (raw) => {
          const msg = JSON.parse(String(raw));
          bucket.push(msg);
          if (msg.type === 'relay-ready') resolve(ws);
        });
        ws.once('error', reject);
      });

      const hostA = await openHost('host-a', hostAMessages);
      const hostB = await openHost('host-b', hostBMessages);

      try {
        // Upload scoped event for host-a + event for offline host-c + unscoped event.
        const ingestResp = await fetch(`${relay.baseUrl}/api/telemetry/client-events`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            deviceId: 'phone-1',
            events: [
              {
                eventId: 'evt-host-a',
                deviceId: 'spoofed',
                platform: 'android',
                appVersion: '0.1.6.3881',
                targetHostId: 'host-a',
                trigger: 'connect-timeout',
                reason: 'failed Bearer secret-jwt-value',
              },
              {
                eventId: 'evt-host-c',
                platform: 'harmony',
                appVersion: '0.1.6.3881',
                targetHostId: 'host-c',
                trigger: 'network-unreachable',
                reason: 'offline host-c',
              },
              {
                eventId: 'evt-all',
                platform: 'android',
                appVersion: '0.1.6.3881',
                trigger: 'foreground-resume-timeout',
                reason: 'global stall',
              },
            ],
          }),
        });
        expect(ingestResp.status).toBe(200);
        const ingestJson = (await ingestResp.json()) as { ok: boolean; acceptedEventIds: string[]; pushedToHosts: number };
        expect(ingestJson.ok).toBe(true);
        expect(ingestJson.acceptedEventIds).toEqual(['evt-host-a', 'evt-host-c', 'evt-all']);
        expect(ingestJson.pushedToHosts).toBe(2);

        await new Promise((resolve) => setTimeout(resolve, 150));
        const aPushed = hostAMessages.filter((m) => m.type === 'client-telemetry-events').flatMap((m) => m.payload?.events ?? []);
        const bPushed = hostBMessages.filter((m) => m.type === 'client-telemetry-events').flatMap((m) => m.payload?.events ?? []);
        expect(aPushed.map((e) => e.eventId)).toEqual(['evt-host-a', 'evt-all']);
        expect(aPushed[0]!.deviceId).toBe('phone-1');
        expect(aPushed[0]!.reason).not.toContain('secret-jwt-value');
        expect(bPushed.map((e) => e.eventId)).toEqual(['evt-all']);

        // Idempotent duplicate upload should not push again.
        const dupResp = await fetch(`${relay.baseUrl}/api/telemetry/client-events`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            deviceId: 'phone-1',
            events: [{ eventId: 'evt-host-a', trigger: 'connect-timeout', reason: 'dup' }],
          }),
        });
        const dupJson = (await dupResp.json()) as { acceptedEventIds: string[]; pushedToHosts: number };
        expect(dupJson.acceptedEventIds).toEqual(['evt-host-a']);
        expect(dupJson.pushedToHosts).toBe(0);

        // ACK host-a events and confirm pull returns empty.
        const ackResp = await fetch(`${relay.baseUrl}/api/telemetry/host-events/ack`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ hostId: 'host-a', eventIds: ['evt-host-a', 'evt-all'] }),
        });
        expect(((await ackResp.json()) as { ackedCount: number }).ackedCount).toBe(2);
        const hostAPull = (await (await fetch(`${relay.baseUrl}/api/telemetry/host-events?hostId=host-a`, { headers: authHeaders })).json()) as { events: Array<{ eventId: string }> };
        expect(hostAPull.events).toHaveLength(0);

        // Offline host-c receives queued events automatically upon connect.
        const hostCMessages: typeof hostAMessages = [];
        const hostC = await openHost('host-c', hostCMessages);
        try {
          await new Promise((resolve) => setTimeout(resolve, 150));
          const cPushed = hostCMessages.filter((m) => m.type === 'client-telemetry-events').flatMap((m) => m.payload?.events ?? []);
          expect(cPushed.map((e) => e.eventId)).toEqual(['evt-host-c', 'evt-all']);
        } finally {
          hostC.close();
        }
      } finally {
        hostA.close();
        hostB.close();
      }
    } finally {
      await stopRelayServer(relay.child, relay.tempRoot);
    }
  }, 20_000);

  it('isolates concurrent rtc-direct and rtc-relay client signaling sockets while replacing duplicates in the same lane', async () => {
    const relay = await startRelayServer();
    try {
      const registerResp = await fetch(`${relay.baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'lane-user', password: 'lane-password-123' }),
      });
      expect(registerResp.status).toBe(201);
      const loginResp = await fetch(`${relay.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'lane-user', password: 'lane-password-123' }),
      });
      expect(loginResp.status).toBe(200);
      const auth = (await loginResp.json()) as { accessToken: string };

      const hostSignals: Array<{ type: string; peerId?: string; message?: { type?: string; payload?: { marker?: string } } }> = [];
      const hostWs = await new Promise<WebSocket>((resolve, reject) => {
        const ws = new WebSocket(`${relay.wsBaseUrl}/ws/host?token=${encodeURIComponent(auth.accessToken)}&hostId=host-lane&deviceId=host-lane`);
        ws.on('message', (raw) => {
          const msg = JSON.parse(String(raw));
          if (msg.type === 'relay-signal') hostSignals.push(msg);
          if (msg.type === 'relay-ready') resolve(ws);
        });
        ws.once('error', reject);
      });

      const openClient = (lane: string) => new Promise<{ ws: WebSocket; closed: { code?: number; reason?: string } }>((resolve, reject) => {
        const closed: { code?: number; reason?: string } = {};
        const ws = new WebSocket(`${relay.wsBaseUrl}/ws/client?token=${encodeURIComponent(auth.accessToken)}&hostId=host-lane&deviceId=phone-lane&lane=${lane}`);
        ws.on('close', (code, reason) => {
          closed.code = code;
          closed.reason = String(reason);
        });
        ws.once('open', () => resolve({ ws, closed }));
        ws.once('error', reject);
      });

      const direct = await openClient('rtc-direct');
      const relayLane = await openClient('rtc-relay');
      try {
        direct.ws.send(JSON.stringify({ type: 'rtc-init', payload: { marker: 'direct-1' } }));
        relayLane.ws.send(JSON.stringify({ type: 'rtc-init', payload: { marker: 'relay-1' } }));
        await new Promise((resolve) => setTimeout(resolve, 150));

        expect(direct.ws.readyState).toBe(WebSocket.OPEN);
        expect(relayLane.ws.readyState).toBe(WebSocket.OPEN);
        expect(direct.closed.reason).toBeUndefined();
        expect(relayLane.closed.reason).toBeUndefined();

        const directSignal1 = hostSignals.find((s) => s.message?.payload?.marker === 'direct-1');
        const relaySignal1 = hostSignals.find((s) => s.message?.payload?.marker === 'relay-1');
        expect(directSignal1?.peerId).toBeTruthy();
        expect(relaySignal1?.peerId).toBeTruthy();
        expect(directSignal1!.peerId).not.toBe(relaySignal1!.peerId);

        // A second rtc-relay socket replaces ONLY the previous rtc-relay socket and reuses its peerId.
        const relayLane2 = await openClient('rtc-relay');
        try {
          relayLane2.ws.send(JSON.stringify({ type: 'rtc-init', payload: { marker: 'relay-2' } }));
          await new Promise((resolve) => setTimeout(resolve, 150));
          expect(direct.ws.readyState).toBe(WebSocket.OPEN);
          expect(relayLane.closed.reason).toBe('relay client socket replaced');
          const relaySignal2 = hostSignals.find((s) => s.message?.payload?.marker === 'relay-2');
          expect(relaySignal2?.peerId).toBe(relaySignal1!.peerId);
        } finally {
          relayLane2.ws.close();
        }
      } finally {
        direct.ws.close();
        relayLane.ws.close();
        hostWs.close();
      }
    } finally {
      await stopRelayServer(relay.child, relay.tempRoot);
    }
  }, 20_000);
});
