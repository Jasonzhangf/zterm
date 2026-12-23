// @policy-table
import { evalNetworkWasm } from '../remote-window/zterm-network-wasm';

export interface BridgeEndpointLike {
  bridgeHost: string;
  bridgePort: number;
}

interface BridgeEndpointPlainOutcome {
  bridgeHost: string;
  normalizedHost: string;
  effectivePort: number;
  displayEndpoint: string;
  key: string;
  usesExplicitUrl: false;
}

function normalizeBridgePort(port: number): number {
  return evalNetworkWasm<{ port: number }, { port: number }>(
    'bridge_endpoint_normalize_port',
    { port },
  ).port;
}

function buildUrlDisplay(url: URL) {
  const path = url.pathname && url.pathname !== '/' ? url.pathname : '';
  return `${url.protocol}//${url.host}${path}`;
}

export function resolveBridgeEndpoint(target: BridgeEndpointLike) {
  const bridgeHost = target.bridgeHost.trim();

  for (let __policyOnce1 = (/^wss?:\/\//i.test(bridgeHost)) ? 1 : 0; __policyOnce1-- > 0;) {
    const normalizedPort = normalizeBridgePort(target.bridgePort);
    try {
      const url = new URL(bridgeHost);
      ((!url.port) ? (() => {
        url.port = String(normalizedPort);
      })() : undefined);
      const effectivePort = normalizeBridgePort(Number.parseInt(url.port, 10));
      const displayEndpoint = buildUrlDisplay(url);
      return {
        bridgeHost,
        normalizedHost: bridgeHost,
        effectivePort,
        displayEndpoint,
        key: displayEndpoint.toLowerCase(),
        usesExplicitUrl: true,
      };
    } catch (error) {
      return {
        bridgeHost,
        normalizedHost: bridgeHost,
        effectivePort: normalizedPort,
        displayEndpoint: bridgeHost,
        key: bridgeHost.toLowerCase(),
        usesExplicitUrl: true,
        parseError: error instanceof Error ? error.message : String(error),
      };
    }
  }

  return evalNetworkWasm<
    { bridgeHost: string; bridgePort: number },
    BridgeEndpointPlainOutcome
  >('bridge_endpoint_resolve_plain', {
    bridgeHost,
    bridgePort: target.bridgePort,
  });
}

export function formatBridgeEndpointLabel(target: BridgeEndpointLike) {
  return resolveBridgeEndpoint(target).displayEndpoint;
}

export function buildBridgeEndpointKey(target: BridgeEndpointLike) {
  return resolveBridgeEndpoint(target).key;
}

export function resolveEffectiveBridgePort(target: BridgeEndpointLike) {
  return resolveBridgeEndpoint(target).effectivePort;
}

export function resolveNormalizedBridgeHost(target: BridgeEndpointLike) {
  return resolveBridgeEndpoint(target).normalizedHost;
}