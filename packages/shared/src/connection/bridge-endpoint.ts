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

export interface EndpointCandidateShape {
  readonly id?: string | null;
  readonly kind: string;
  readonly host?: string | null;
  readonly port?: number | null;
  readonly wsUrl?: string | null;
  readonly relayHostId?: string | null;
  readonly authToken?: string | null;
  readonly authRequired?: boolean;
}

export interface NormalizedEndpointCandidateShape {
  readonly id: string;
  readonly kind: string;
  readonly host: string;
  readonly port: number;
  readonly wsUrl: string;
  readonly relayHostId: string;
  readonly authToken: string;
  readonly authRequired: boolean;
}

function normalizeCandidateText(value: string | null | undefined): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeCandidatePort(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : 0;
}

export function normalizeEndpointCandidateShapes(
  candidates: readonly EndpointCandidateShape[] | undefined,
): NormalizedEndpointCandidateShape[] {
  return (candidates || []).map((candidate) => ({
    id: normalizeCandidateText(candidate.id),
    kind: candidate.kind,
    host: normalizeCandidateText(candidate.host),
    port: normalizeCandidatePort(candidate.port),
    wsUrl: normalizeCandidateText(candidate.wsUrl),
    relayHostId: normalizeCandidateText(candidate.relayHostId),
    authToken: normalizeCandidateText(candidate.authToken),
    authRequired: Boolean(candidate.authRequired),
  }));
}

export function formatEndpointCandidatesKey(
  candidates: readonly EndpointCandidateShape[] | undefined,
): string {
  return [...(candidates ?? [])]
    .sort((left, right) => left.kind.localeCompare(right.kind))
    .map((candidate) => {
      const parts = [`kind=${encodeURIComponent(normalizeCandidateText(candidate.kind))}`];
      if ('host' in candidate) parts.push(`host=${encodeURIComponent(normalizeCandidateText(candidate.host))}`);
      if ('port' in candidate) parts.push(`port=${normalizeCandidatePort(candidate.port)}`);
      if ('wsUrl' in candidate) parts.push(`ws=${encodeURIComponent(normalizeCandidateText(candidate.wsUrl))}`);
      if ('relayHostId' in candidate) parts.push(`relayHost=${encodeURIComponent(normalizeCandidateText(candidate.relayHostId))}`);
      return parts.join(',');
    })
    .join(';');
}