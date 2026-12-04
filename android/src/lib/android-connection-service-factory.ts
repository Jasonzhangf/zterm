import {
  sendAndroidConnectionCommand,
} from '../plugins/AndroidConnectionServicePlugin';
import type { Host } from './types';
import { buildTransportTargetKey } from './session-transport-runtime';
import { AndroidConnectionServiceTransportSocket } from './android-connection-service-socket';
import type { AndroidConnectionServiceTarget } from './android-connection-service-commands';
import type { AndroidConnectionServiceSnapshot } from './android-connection-service-snapshot';
import type { BridgeSettings } from './bridge-settings';
import {
  defaultClientControlDirectoryRuntime,
  mergeHostWithClientControlDirectory,
} from './client-control-directory-runtime';
import type { BridgeTransportSocket } from './traversal/types';
import { isLikelyTailscaleHost, isPrivateLanIpv4Host, parseEndpointHost } from './network-target';

export type AndroidConnectionServiceTraversalSettings = Partial<Pick<
  BridgeSettings,
  'signalUrl' | 'turnServerUrl' | 'turnUsername' | 'turnCredential' | 'traversalRelay'
>>;

export function buildAndroidConnectionServiceTarget(
  rawHost: Host,
  settings?: AndroidConnectionServiceTraversalSettings,
): AndroidConnectionServiceTarget {
  const host = mergeHostWithClientControlDirectory(
    rawHost,
    defaultClientControlDirectoryRuntime,
  );
  const confirmedRelaySettings = defaultClientControlDirectoryRuntime.readRelaySettings();
  const traversalRelay = settings?.traversalRelay || confirmedRelaySettings || undefined;
  const turnUrl = traversalRelay?.turnUrl?.trim() || settings?.turnServerUrl?.trim() || '';
  const turnUsername = traversalRelay?.turnUsername?.trim() || settings?.turnUsername?.trim() || '';
  const turnCredential = traversalRelay?.turnCredential || settings?.turnCredential || '';
  const signalUrl = host.signalUrl?.trim()
    || traversalRelay?.wsClientUrl?.trim()
    || settings?.signalUrl?.trim()
    || '';
  const signalFromRelay = Boolean(traversalRelay?.wsClientUrl?.trim())
    && !host.signalUrl?.trim();
  const signalToken = signalFromRelay
    ? traversalRelay?.accessToken?.trim() || ''
    : '';
  const relayDeviceId = traversalRelay?.deviceId?.trim()
    || host.relayDeviceId?.trim()
    || '';
  const directoryLanHosts = (host.relayEndpointCandidates || [])
    .filter((candidate) => candidate.kind === 'lan' && candidate.host?.trim())
    .map((candidate) => candidate.host!.trim());
  const bridgeLanHost = isPrivateLanIpv4Host(parseEndpointHost(host.bridgeHost))
    ? host.bridgeHost.trim()
    : '';
  const lanHosts = [...new Set([
    ...directoryLanHosts,
    ...(bridgeLanHost ? [bridgeLanHost] : []),
  ])];
  const directoryLanHost = lanHosts[0] || '';
  const directoryTailscaleHost = host.relayEndpointCandidates
    ?.find((candidate) => candidate.kind === 'tailscale' && candidate.host?.trim())?.host?.trim() || '';
  const directoryIpv6Host = host.relayEndpointCandidates
    ?.find((candidate) => candidate.kind === 'ipv6' && candidate.host?.trim())?.host?.trim() || '';
  const directoryIpv4Host = host.relayEndpointCandidates
    ?.find((candidate) => candidate.kind === 'ipv4' && candidate.host?.trim())?.host?.trim() || '';
  const tailscaleHost = host.tailscaleHost?.trim() || directoryTailscaleHost;
  const ipv6Host = host.ipv6Host?.trim() || directoryIpv6Host;
  const ipv4Host = host.ipv4Host?.trim() || directoryIpv4Host;
  return {
    targetKey: buildTransportTargetKey(host),
    bridgeHost: host.bridgeHost,
    bridgePort: host.bridgePort,
    ...((directoryLanHost || bridgeLanHost)
      ? { lanHost: directoryLanHost || bridgeLanHost }
      : {}),
    ...(lanHosts.length > 0 ? { lanHosts } : {}),
    ...(host.authToken ? { authToken: host.authToken } : {}),
    ...(host.daemonHostId ? { daemonHostId: host.daemonHostId } : {}),
    ...(host.relayHostId ? { relayHostId: host.relayHostId } : {}),
    ...(tailscaleHost ? { tailscaleHost } : {}),
    ...(ipv6Host ? { ipv6Host } : {}),
    ...(ipv4Host ? { ipv4Host } : {}),
    ...(signalUrl ? { signalUrl } : {}),
    ...(signalToken ? { signalToken } : {}),
    ...(signalFromRelay ? { signalUrlFromRelay: true } : {}),
    ...(relayDeviceId ? { relayDeviceId } : {}),
    ...(turnUrl ? { turnUrl } : {}),
    ...(turnUsername ? { turnUsername } : {}),
    ...(turnCredential ? { turnCredential } : {}),
  };
}

export type AndroidConnectionServiceSocketOpenMode = 'bind' | 'reattach';

export function openAndroidConnectionServiceTransportSocket(
  host: Host,
  settings?: AndroidConnectionServiceTraversalSettings,
  openOptions?: { mode?: AndroidConnectionServiceSocketOpenMode },
): BridgeTransportSocket {
  const target = buildAndroidConnectionServiceTarget(host, settings);
  const socket = new AndroidConnectionServiceTransportSocket(target);
  const mode: AndroidConnectionServiceSocketOpenMode = openOptions?.mode === 'reattach'
    ? 'reattach'
    : 'bind';
  const startup = socket.start();
  startup.then(
    async (snapshot) => {
      try {
        // Reattach-only opens re-project an already-bound native target. The
        // native service remains the transport owner, so resume must not send a
        // fresh `bind-target` that would create a new generation. Only bind when
        // the native service explicitly reports no live target for this key; a
        // snapshot read failure is never treated as "no target".
        if (mode === 'reattach' && !shouldBindAfterReattach(snapshot, target.targetKey)) {
          return;
        }
        const result = await sendAndroidConnectionCommand({ type: 'bind-target', target });
        if (!result?.ok) socket.reportFailure('bind-target rejected by connection service');
      } catch (error) {
        socket.reportFailure(`bind-target rejected: ${String(error instanceof Error ? error.message : error)}`);
      }
    },
    (error) => socket.reportFailure(`connection service startup failed: ${String(error instanceof Error ? error.message : error)}`),
  );
  return socket;
}

export function resolveRoutePlanPath(host: Host): 'LAN' | 'Tailscale' | 'IPv6' | 'IPv4' {
  const bridge = host.bridgeHost?.trim() || '';
  if (isLikelyTailscaleHost(bridge)) {
    return 'Tailscale';
  }
  if (isPrivateLanIpv4Host(parseEndpointHost(bridge))) {
    return 'LAN';
  }
  if (bridge.includes(':') && !bridge.includes('.')) {
    return 'IPv6';
  }
  return 'IPv4';
}

/**
 * Decide whether a reattach-only open must still send `bind-target`. A resume
 * that finds the native target still present (OPEN / connecting / backoff /
 * any state with a target) must reuse the existing native generation and must
 * NOT issue a fresh bind that would create a new one. The native owner owns
 * binding and reconnection, so JS never binds on resume.
 *
 * Only a snapshot whose target no longer matches this key (the native service
 * explicitly holds no such target) proceeds with bind. A null/unknown snapshot
 * never does, so a read failure is never treated as "no target".
 */
function shouldBindAfterReattach(
  snapshot: AndroidConnectionServiceSnapshot | null,
  targetKey: string,
): boolean {
  if (!snapshot) {
    // Unknown: a snapshot read failure is not evidence that the target is
    // gone. Never fall back to a fresh bind from an unknown state.
    return false;
  }
  if (snapshot.target?.targetKey !== targetKey) {
    return true;
  }
  return false;
}
