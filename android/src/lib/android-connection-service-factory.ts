// @policy-table
import {
  sendAndroidConnectionCommand,
} from '../plugins/AndroidConnectionServicePlugin';
import type { Host } from './types';
import { buildTransportTargetKey } from './session-transport-runtime';
import { AndroidConnectionServiceTransportSocket } from './android-connection-service-socket';
import { matchesAndroidConnectionServiceTargetRoute, type AndroidConnectionServiceTarget } from './android-connection-service-commands';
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
        // Reattach a compatible native route. A known missing route or a
        // configuration change goes through the native owner's normal bind.
        for (let __policyOnce1 = (mode === 'reattach'
          && (!snapshot || matchesAndroidConnectionServiceTargetRoute(snapshot.target, target))) ? 1 : 0; __policyOnce1-- > 0;) {
          return;
        }
        const result = await sendAndroidConnectionCommand({ type: 'bind-target', target });
        ((!result?.ok) ? (() => { socket.reportFailure('bind-target rejected by connection service'); })() : undefined);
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
return (isLikelyTailscaleHost(bridge)) ? (() => {
    return 'Tailscale' as const;
  })() : (isPrivateLanIpv4Host(parseEndpointHost(bridge))) ? (() => {
    return 'LAN' as const;
  })() : (bridge.includes(':') && !bridge.includes('.')) ? (() => {
    return 'IPv6' as const;
  })() : (() => {
return 'IPv4' as const;
})();
}
