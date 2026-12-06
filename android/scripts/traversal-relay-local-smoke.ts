import { lookup } from 'node:dns/promises';
import { networkInterfaces } from 'node:os';
import { randomUUID } from 'crypto';
import { setTimeout as delay } from 'timers/promises';
import { WebSocket } from 'ws';
import wrtc from '@roamhq/wrtc';
import {
  buildTerminalMuxHello,
  buildTerminalMuxTargetMessage,
  isTerminalMuxServerFrame,
} from '../../packages/shared/src/connection/protocol';
import { buildTraversalPlan } from '../src/lib/traversal/config';
import { selectBestTraversalRoute } from '../src/lib/traversal/route-selector';
import type { TraversalRelayClientSettings } from '../src/lib/bridge-settings';
import type { TraversalRelayAuthPayload } from '../src/lib/traversal-relay-client';
import { createNodeTraversalFactory } from '../../packages/cli/src/node-platform';
import { WebRtcBackend } from '../../packages/shared/src/connection/traversal/socket-backends';
import type { RtcTraversalCandidate } from '../../packages/shared/src/connection/traversal/types';



function requireFixtureValue(name: string) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required for the isolated Relay smoke fixture`);
  return value;
}

function fixtureHttpUrl(name: string) {
  const url = new URL(requireFixtureValue(name));
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error(`${name} must be an HTTP(S) endpoint without credentials, query, or fragment`);
  }
  return url;
}

const relayUrl = fixtureHttpUrl('RELAY_BASE_URL').toString().replace(/\/$/, '');
const daemonUrl = fixtureHttpUrl('ZTERM_SMOKE_DAEMON_URL');
const relayHostId = requireFixtureValue('ZTERM_SMOKE_DAEMON_HOST_ID');
const relayDeviceId = requireFixtureValue('ZTERM_SMOKE_DAEMON_DEVICE_ID');
const tmuxSession = requireFixtureValue('ZTERM_SMOKE_TMUX_SESSION');
const relayUsername = requireFixtureValue('RELAY_USERNAME');
const relayPassword = requireFixtureValue('RELAY_PASSWORD');
const relayClientDeviceId = `smoke-client-${randomUUID()}`;
const daemonPort = Number(daemonUrl.port || (daemonUrl.protocol === 'https:' ? 443 : 80));

async function assertRemoteDaemonAddress() {
  const hostname = daemonUrl.hostname.replace(/^\[|\]$/g, '');
  const local = Object.values(networkInterfaces()).flatMap((addresses) => addresses ?? []);
  const addresses = await lookup(hostname, { all: true });
  const isLocal = (address: string) => {
    const normalized = address.toLowerCase().replace(/^::ffff:/, '');
    return normalized.startsWith('127.')
      || ['::1', '::', '0.0.0.0'].includes(normalized)
      || local.some((entry) => entry.address.toLowerCase() === normalized);
  };
  if (addresses.length === 0 || addresses.some(({ address }) => isLocal(address))) {
    throw new Error('Relay smoke requires a daemon on a separate physical host');
  }
}

function fixtureFetch(url: string | URL, options?: RequestInit) {
  return fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(5_000) });
}



async function login(): Promise<TraversalRelayClientSettings> {
  const response = await fixtureFetch(`${relayUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: relayUsername, password: relayPassword }),
  });
  const body = await response.json() as TraversalRelayAuthPayload;
  if (!response.ok || !body.accessToken || !body.user?.id
      || !body.ws?.devices || !body.ws.host || !body.ws.client) {
    throw new Error(`Relay fixture login failed: HTTP ${response.status}`);
  }
  return {
    relayBaseUrl: relayUrl,
    accessToken: body.accessToken,
    userId: body.user.id,
    username: body.user.username,
    deviceId: relayClientDeviceId,
    deviceName: 'local-smoke-client',
    platform: 'smoke-client',
    wsDevicesUrl: body.ws.devices,
    wsHostUrl: body.ws.host,
    wsClientUrl: body.ws.client,
    turnUrl: body.turn?.url ?? '',
    turnUsername: body.turn?.username ?? '',
    turnCredential: body.turn?.credential ?? '',
    updatedAt: Date.now(),
  };
}

async function fetchRelayUpdateSmoke() {
  const manifestUrl = `${relayUrl}/updates/latest.json`;
  const manifestResponse = await fixtureFetch(manifestUrl);
  const manifest = await manifestResponse.json() as { apkUrl?: string; versionCode?: number; versionName?: string };
  if (!manifestResponse.ok || manifest.apkUrl !== 'zterm-relay-smoke.apk') {
    throw new Error(`relay update manifest smoke failed: HTTP ${manifestResponse.status} ${JSON.stringify(manifest)}`);
  }
  const apkUrl = new URL(manifest.apkUrl, manifestUrl).toString();
  const apkResponse = await fixtureFetch(apkUrl);
  const apkText = await apkResponse.text();
  if (!apkResponse.ok || apkText !== 'relay update smoke apk bytes') {
    throw new Error(`relay update apk smoke failed: HTTP ${apkResponse.status} body=${JSON.stringify(apkText)}`);
  }
  return {
    manifestUrl,
    apkUrl,
    versionName: manifest.versionName || '',
    versionCode: manifest.versionCode || 0,
    bytes: apkText.length,
  };
}

async function waitForDaemonRelayRegistration(accessToken: string) {
  const health = await fixtureFetch(new URL('/health', daemonUrl)).then((response) => response.json());
  if (!health?.ok || health.daemonHostId !== relayHostId || health.deviceId !== relayDeviceId) {
    throw new Error('Remote daemon health does not match the Relay smoke fixture identity');
  }

  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const response = await fixtureFetch(`${relayUrl}/api/devices`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    const payload = await response.json();
    if (response.ok && Array.isArray(payload?.devices) && payload.devices.some((device: any) =>
      device?.deviceId === relayDeviceId
      && device?.daemon?.connected === true
      && device?.daemon?.hostId === relayHostId
    )) {
      return;
    }
    await delay(250);
  }
  throw new Error('Daemon fixture did not register with the Relay');
}

function directoryContainsSmokeSession(directory: any) {
  return Array.isArray(directory?.devices)
    && directory.devices.some((device: any) =>
      device?.deviceId === relayDeviceId
      && device?.daemon?.hostId === relayHostId
      && Array.isArray(device?.daemon?.endpoints)
      && device.daemon.endpoints.some((endpoint: any) =>
        endpoint?.kind === 'relay-rtc'
        && endpoint?.relayHostId === relayHostId)
      && Array.isArray(device?.daemon?.sessions)
      && device.daemon.sessions.some((session: any) => session?.name === tmuxSession));
}

async function waitForAccountDirectory(accessToken: string, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let lastPayload: unknown = null;
  while (Date.now() < deadline) {
    const response = await fixtureFetch(`${relayUrl}/api/directory`, {
      headers: {
        authorization: `Bearer ${accessToken}`,
      },
    });
    const payload = await response.json();
    lastPayload = payload;
    if (response.ok && directoryContainsSmokeSession(payload.directory)) {
      return payload.directory;
    }
    await delay(250);
  }
  throw new Error(`account directory timeout: ${JSON.stringify(lastPayload)}`);
}

async function waitForDirectoryStreamSnapshot(socket: WebSocket, timeoutMs = 10_000) {
  socket.send(JSON.stringify({
    type: 'devices-request',
    payload: {
      deviceId: relayClientDeviceId,
      deviceName: 'local-smoke-client',
      platform: 'smoke-client',
      appVersion: 'smoke',
    },
  }));

  return await new Promise<unknown>((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error('directory stream snapshot timeout'));
    }, timeoutMs);
    timeout.unref?.();

    const cleanup = () => {
      clearTimeout(timeout);
      socket.off('message', handleMessage);
      socket.off('error', handleError);
      socket.off('close', handleClose);
    };

    const handleMessage = (raw: unknown) => {
      try {
        const payload = JSON.parse(String(raw)) as { type?: string; payload?: { directory?: unknown } };
        const directory = payload.payload?.directory;
        if (payload.type === 'directory-snapshot' && directoryContainsSmokeSession(directory)) {
          cleanup();
          resolve(directory);
        }
      } catch (error) {
        cleanup();
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    };

    const handleError = () => {
      cleanup();
      reject(new Error('directory stream websocket error'));
    };

    const handleClose = () => {
      cleanup();
      reject(new Error('directory stream websocket closed before directory snapshot'));
    };

    socket.on('message', handleMessage);
    socket.on('error', handleError);
    socket.on('close', handleClose);
  });
}

function selectSmokeRouteFromDirectory(directory: any, settings: TraversalRelayClientSettings) {
  const daemonDevice = Array.isArray(directory?.devices)
    ? directory.devices.find((device: any) => device?.daemon?.hostId === relayHostId)
    : null;
  const endpoints = daemonDevice?.daemon?.endpoints || [];
  const plan = buildTraversalPlan(
    {
      bridgeHost: '',
      bridgePort: daemonPort,
      relayHostId,
      daemonHostId: relayHostId,
      relayEndpointCandidates: endpoints,
      transportMode: 'auto',
    },
    {
      signalUrl: '',
      turnServerUrl: '',
      turnUsername: '',
      turnCredential: '',
      transportMode: 'auto',
      traversalPathPriority: ['tailscale', 'ipv6', 'ipv4', 'rtc-relay'],
      traversalRelay: settings,
    },
  );
  const selection = selectBestTraversalRoute({
    candidates: plan.candidates,
    scope: {
      accountId: settings.userId,
      daemonHostId: relayHostId,
    },
  });
  if (!selection.selected) {
    throw new Error('Relay directory did not yield a selectable route');
  }
  const rtcCandidate = plan.candidates.find((candidate) => candidate.kind === 'rtc' && candidate.path === 'rtc-direct');
  if (!rtcCandidate || rtcCandidate.kind !== 'rtc') throw new Error('Relay directory omitted the RTC direct route');
  return {
    selected: selection.selected,
    rtcCandidate,
  };
}

async function connectDeviceStream(settings: TraversalRelayClientSettings) {
  const url = new URL(settings.wsDevicesUrl);
  url.searchParams.set('token', settings.accessToken);
  url.searchParams.set('deviceId', settings.deviceId);
  url.searchParams.set('deviceName', settings.deviceName);
  url.searchParams.set('platform', settings.platform);
  url.searchParams.set('appVersion', 'smoke');
  return await new Promise<{ socket: WebSocket; firstSnapshot: unknown[] }>((resolve, reject) => {
    const socket = new WebSocket(url, { handshakeTimeout: 5_000 });
    const timeout = setTimeout(() => {
      finishReject(new Error('device stream timeout'));
    }, 10_000);
    timeout.unref?.();
    let settled = false;

    const finishResolve = (snapshot: unknown[]) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      resolve({ socket, firstSnapshot: snapshot });
    };

    const finishReject = (error: Error) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      socket.terminate();
      reject(error);
    };

    socket.on('open', () => {
      socket.send(JSON.stringify({
        type: 'device-meta',
        payload: {
          deviceId: relayClientDeviceId,
          deviceName: 'local-smoke-client',
          platform: 'smoke-client',
          appVersion: 'smoke',
        },
      }));
    });

    socket.on('message', (raw) => {
      try {
        const payload = JSON.parse(String(raw)) as { type?: string; payload?: { devices?: unknown[] } };
        if (payload.type === 'devices-snapshot' && Array.isArray(payload.payload?.devices)) {
          finishResolve(payload.payload.devices);
        }
      } catch (error) {
        finishReject(error instanceof Error ? error : new Error(String(error)));
      }
    });

    socket.on('error', () => finishReject(new Error('device stream websocket error')));
    socket.on('close', () => finishReject(new Error('device stream websocket closed before snapshot')));
  });
}

async function rtcClientSmoke(candidate: RtcTraversalCandidate) {
  const { platform } = createNodeTraversalFactory({ WebSocket, ...wrtc });
  const backend = new WebRtcBackend(candidate, platform);
  const requestId = randomUUID();
  let pending = 'RTC control channel open';
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<{ sessions: string[] }>((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error(`RTC smoke timed out waiting for ${pending}`)), 15_000);
      backend.start({
        onopen: () => {
          pending = 'mux-ready';
          backend.send(JSON.stringify(buildTerminalMuxHello(relayClientDeviceId, relayClientDeviceId)));
        },
        onmessage: ({ data }) => {
          try {
            const frame: unknown = JSON.parse(String(data));
            if (!isTerminalMuxServerFrame(frame)) throw new Error('Invalid terminal mux response from Rust daemon');
            if (frame.type === 'mux-ready') {
              if (frame.payload.daemonHostId !== relayHostId) throw new Error('Unexpected terminal mux daemon host');
              pending = 'correlated sessions reply';
              backend.send(JSON.stringify(buildTerminalMuxTargetMessage({ type: 'list-sessions' }, requestId)));
              return;
            }
            if (frame.type !== 'mux-target-message' || frame.payload.requestId !== requestId) return;
            const { message } = frame.payload;
            if (message.type !== 'sessions' || !Array.isArray(message.payload.sessions)
                || !message.payload.sessions.includes(tmuxSession)) {
              throw new Error('Correlated terminal session reply omitted the isolated tmux session');
            }
            resolve({ sessions: message.payload.sessions });
          } catch (error) {
            reject(error);
          }
        },
        onerror: (reason) => reject(new Error(reason || 'RTC transport reported an error')),
        onfailure: (failure) => reject(new Error(`RTC transport failed at ${failure.stage}: ${failure.kind}`)),
        onclose: () => reject(new Error(`RTC transport closed while waiting for ${pending}`)),
      });
    });
  } finally {
    clearTimeout(timeout);
    backend.close();
  }
}

async function main() {
  await assertRemoteDaemonAddress();
  const relayUpdateSmoke = await fetchRelayUpdateSmoke();
  const settings = await login();
  await waitForDaemonRelayRegistration(settings.accessToken);
  const { socket } = await connectDeviceStream(settings);
  try {
    const accountDirectory = await waitForAccountDirectory(settings.accessToken);
    await waitForDirectoryStreamSnapshot(socket);
    const routeSelection = selectSmokeRouteFromDirectory(accountDirectory, settings);
    const rtcResult = await rtcClientSmoke(routeSelection.rtcCandidate);
    process.stdout.write(`${JSON.stringify({
      ok: true,
      relayHostId,
      relayDeviceId,
      tmuxSession,
      relayUpdateSmoke,
      selectedRoute: routeSelection.selected.path,
      rtcResult,
    }, null, 2)}\n`);
  } finally {
    socket.terminate();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exit(1);
});
