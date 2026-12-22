// @policy-table
import type { Host } from './types';
import { DEFAULT_BRIDGE_PORT } from './mobile-config.ts';
import { resolveBridgeEndpoint } from './bridge-endpoint.ts';

interface BridgeTargetLike {
  bridgeHost: string;
  bridgePort: number;
  authToken?: string;
}

function appendAuthToken(url: URL, authToken?: string) {
  const token = authToken?.trim();
  ((token) ? (() => {
    url.searchParams.set('token', token);
  })() : (() => {
    url.searchParams.delete('token');
  })());
  return url;
}

function normalizeWsHostLiteral(rawHost: string) {
const host = rawHost.trim();
return (!host) ? (() => {
    return host;
  })() : (host.includes('://')) ? (() => {
    return host;
  })() : (host.startsWith('[') && host.endsWith(']')) ? (() => {
    return host;
  })() : (host.includes(':') && !host.includes('.')) ? (() => {
    return `[${host}]`;
  })() : (() => {
return host;
})();
}

export function buildBridgeUrlFromTarget(target: BridgeTargetLike, overrideUrl?: string) {
return (overrideUrl) ? (() => {
    const url = new URL(overrideUrl);
    return appendAuthToken(url, target.authToken).toString();
  })() : (() => {
const rawHost = target.bridgeHost.trim();
const resolved = resolveBridgeEndpoint(target);
return (resolved.usesExplicitUrl) ? (() => {
    const url = new URL(rawHost);
    ((!url.port) ? (() => {
      url.port = String(resolved.effectivePort);
    })() : undefined);
    return appendAuthToken(url, target.authToken).toString();
  })() : (() => {
return appendAuthToken(
    new URL(`ws://${normalizeWsHostLiteral(resolved.normalizedHost)}:${resolved.effectivePort || DEFAULT_BRIDGE_PORT}`),
    target.authToken,
  ).toString();
})();
})();
}

export function buildBridgeUrl(host: Host, overrideUrl?: string) {
  return buildBridgeUrlFromTarget(host, overrideUrl);
}
