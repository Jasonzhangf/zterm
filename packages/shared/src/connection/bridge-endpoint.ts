import { evalNetworkWasm } from '../remote-window/zterm-network-wasm';
import { DEFAULT_BRIDGE_PORT } from './mobile-config';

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

  if ((/^wss?:\/\//i.test(bridgeHost))) {
    const normalizedPort = normalizeBridgePort(target.bridgePort);
    try {
      const url = new URL(bridgeHost);
            if ((!url.port)) url.port = String(normalizedPort);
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

export function normalizeBridgeEndpointKey(host?: string | null, port?: number | null): string {
  const trimmed = host?.trim() ?? '';
  return trimmed
    ? buildBridgeEndpointKey({
        bridgeHost: trimmed,
        bridgePort: typeof port === 'number' && Number.isFinite(port) && port > 0
          ? Math.floor(port)
          : DEFAULT_BRIDGE_PORT,
      })
    : '';
}

export function resolveEffectiveBridgePort(target: BridgeEndpointLike) {
  return resolveBridgeEndpoint(target).effectivePort;
}

export function resolveNormalizedBridgeHost(target: BridgeEndpointLike) {
  return resolveBridgeEndpoint(target).normalizedHost;
}