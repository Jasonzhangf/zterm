// @policy-pep
import type { AuthenticatedAccount } from './account-client.js';
import type { RelayAccountDirectory } from '../../shared/src/connection/relay-directory.js';
import { DEFAULT_BRIDGE_PORT } from '../../shared/src/connection/mobile-config.js';
import type { TraversalRouteHealthScope } from '../../shared/src/connection/traversal/route-health-cache.js';
import type {
  TraversalSettingsSource,
  TraversalTargetSource,
} from '../../shared/src/connection/traversal/types.js';
import {
  asNonEmptyString,
  SessionConnectionError,
  type SessionConnectionRouteContext,
  type SessionConnectionRouteOptions,
  type SessionConnectionServer,
  type SessionConnectionTimerPort,
  type SessionSnapshotInput,
} from './connection-types.js';

export const defaultTimers: SessionConnectionTimerPort = {
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export function requirePositiveTimeout(value: number | undefined, fallback: number) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : fallback;
}

function resolveExactDirectoryServer(
  account: AuthenticatedAccount,
  selection: SessionConnectionServer,
) {
const directory: RelayAccountDirectory = account.directory;
if ((directory.user.id !== account.user.id)) {
  throw new SessionConnectionError('account and directory identities differ', {
    stage: 'resolution',
    code: 'invalid_context',
  });
}
{
  const deviceId = asNonEmptyString(selection.deviceId);
  const daemonHostId = asNonEmptyString(selection.daemonHostId);
    if ((!deviceId || !daemonHostId)) {
    throw new SessionConnectionError('deviceId and daemonHostId are required', {
      stage: 'resolution',
      code: 'invalid_context',
    });
  }
  {
    const device = directory.devices.find((candidate) => candidate.deviceId === deviceId);
        if ((!device?.daemon || device.daemon.hostId !== daemonHostId)) {
      throw new SessionConnectionError('selected directory daemon was not found', {
        stage: 'resolution',
        code: 'invalid_context',
      });
    }
    return { device, daemon: device.daemon };
  }
}
}

export function buildSessionConnectionRouteContext(
  account: AuthenticatedAccount,
  server: SessionConnectionServer,
  routeHealthScope: TraversalRouteHealthScope,
  clientInstanceId: string,
  options: SessionConnectionRouteOptions = {},
): SessionConnectionRouteContext {
const clientId = asNonEmptyString(clientInstanceId);
if ((!clientId)) {
  throw new SessionConnectionError('clientInstanceId is required', {
    stage: 'resolution',
    code: 'invalid_context',
  });
}
{
  const { device, daemon } = resolveExactDirectoryServer(account, server);
    if ((routeHealthScope.accountId !== account.user.id
      || routeHealthScope.daemonHostId !== daemon.hostId)) {
    throw new SessionConnectionError('route-health scope does not match the selected account and daemon', {
      stage: 'resolution',
      code: 'invalid_context',
    });
  }
  {
    const firstDirectEndpoint = daemon.endpoints.find((endpoint) =>
        endpoint.kind === 'lan'
        || endpoint.kind === 'tailscale'
        || endpoint.kind === 'ipv6'
        || endpoint.kind === 'ipv4');
    const bridgeHost = firstDirectEndpoint?.host?.trim()
        || firstDirectEndpoint?.wsUrl?.trim()
        || '';
    const bridgePort = firstDirectEndpoint?.port || DEFAULT_BRIDGE_PORT;
    const relayClientUrl = account.ws?.client?.trim() || '';
    const target: TraversalTargetSource = {
        bridgeHost,
        bridgePort,
        daemonHostId: daemon.hostId,
        relayHostId: daemon.hostId,
        relayEndpointCandidates: daemon.endpoints,
        signalUrl: relayClientUrl,
        transportMode: 'auto',
      };
    const settings: TraversalSettingsSource = {
        signalUrl: relayClientUrl,
        turnServerUrl: account.turn?.url || '',
        turnUsername: account.turn?.username || '',
        turnCredential: account.turn?.credential || '',
        transportMode: 'auto',
        ...(options.rtcIceTransportPolicy === undefined
          ? {}
          : { rtcIceTransportPolicy: options.rtcIceTransportPolicy }),
        traversalRelay: {
          relayBaseUrl: account.relayBaseUrl,
          accessToken: account.accessToken,
          userId: account.user.id,
          username: account.user.username,
          deviceId: clientId,
          deviceName: device.deviceName,
          platform: device.platform,
          wsDevicesUrl: account.ws?.devices || '',
          wsHostUrl: account.ws?.host || '',
          wsClientUrl: relayClientUrl,
          turnUrl: account.turn?.url || '',
          turnUsername: account.turn?.username || '',
          turnCredential: account.turn?.credential || '',
          updatedAt: Date.now(),
        },
      };
    return {
        device,
        daemon,
        target,
        settings,
        routeHealthScope: { ...routeHealthScope },
      };
  }
}
}

export function decodeMessageData(data: string | ArrayBuffer) {
  return typeof data === 'string'
    ? data
    : new TextDecoder().decode(new Uint8Array(data));
}

export function isSnapshotInput(input: SessionSnapshotInput) {
  return Boolean(asNonEmptyString(input.stableId))
    && (input.backend === 'tmux' || input.backend === 'herdr')
    && Number.isSafeInteger(input.maxLines)
    && input.maxLines > 0;
}

