// @policy-table
import { evalNetworkWasm } from '../remote-window/zterm-network-wasm';

export const BRIDGE_AUTH_CLOSE_CODE_TABLE = Object.freeze([
  4001,
  4003,
  4401,
] as const);

export const BRIDGE_AUTH_ERROR_SUBSTRING_TABLE = Object.freeze([
  'unauthorized',
  'forbidden',
  'invalid token',
] as const);

export function normalizeBridgeCloseCode(code?: number | string | null): number | null {
  return evalNetworkWasm<{ code: number | string | null }, { code: number | null }>(
    'route_auth_normalize_close_code',
    { code: code ?? null },
  ).code;
}

export function isBridgeAuthFailure(
  reason: string | null | undefined,
  code?: number | string | null,
): boolean {
  return evalNetworkWasm<
    { reason: string | null; code: number | string | null },
    { isAuthFailure: boolean }
  >('route_auth_is_auth_failure', {
    reason: reason ?? null,
    code: code ?? null,
  }).isAuthFailure;
}

export function extractNormalizedEndpointHost(
  raw: string | null | undefined,
  lowerCase = false,
): string {
  return evalNetworkWasm<{ raw: string | null; lowerCase: boolean }, { host: string }>(
    'route_auth_extract_host',
    { raw: raw ?? null, lowerCase },
  ).host;
}

function classifyRouteAuthHost(raw: string | null | undefined): {
  isTailscale: boolean;
  isPrivateLan: boolean;
  isLoopback: boolean;
} {
  return evalNetworkWasm<
    { raw: string | null },
    { isTailscale: boolean; isPrivateLan: boolean; isLoopback: boolean }
  >('route_auth_classify_host', { raw: raw ?? null });
}

export function isTailscaleEndpointHost(raw: string | null | undefined): boolean {
  return classifyRouteAuthHost(raw).isTailscale;
}

export function isPrivateLanIpv4EndpointHost(raw: string | null | undefined): boolean {
  return classifyRouteAuthHost(raw).isPrivateLan;
}

export function isLoopbackEndpointHost(raw: string | null | undefined): boolean {
  return classifyRouteAuthHost(raw).isLoopback;
}

export type DirectEndpointRouteKind = 'tailscale' | 'lan' | 'public';
export type DirectTraversalHostPath = 'tailscale' | 'lan' | 'ipv4';

// @table:decisions object=DirectEndpointRoutePolicy module=bridge-route-auth-table
export const DIRECT_ENDPOINT_ROUTE_RULE_TABLE = [
  { state: 'host_classified', fact: 'isTailscaleHost', op: 'tailscale' },
  { state: 'host_classified', fact: 'isPrivateLan', op: 'lan' },
  { state: 'host_classified', fact: 'defaultHost', op: 'public' },
] as const;

// @table:protocols dir=route protocol=direct_traversal_path module=bridge-route-auth-table
export const ROUTE_KIND_TRAVERSAL_PROTOCOL_SPEC = [
  { wireKey: 'tailscale', canonical: 'direct-tailscale', targetOp: 'select_tailscale_path' },
  { wireKey: 'lan', canonical: 'direct-lan', targetOp: 'select_lan_path' },
  { wireKey: 'public', canonical: 'direct-ipv6', targetOp: 'select_public_path' },
] as const;

function classifyDirectRoute(rawHost: string | null | undefined): {
  routeKind: DirectEndpointRouteKind;
  traversalPath: DirectTraversalHostPath;
} {
  return evalNetworkWasm<
    { raw: string | null },
    { routeKind: DirectEndpointRouteKind; traversalPath: DirectTraversalHostPath }
  >('route_auth_classify_direct_route', { raw: rawHost ?? null });
}

export function classifyDirectEndpointRouteKind(
  rawHost: string | null | undefined,
): DirectEndpointRouteKind {
  return classifyDirectRoute(rawHost).routeKind;
}

export function classifyDirectTraversalHostPath(
  rawHost: string | null | undefined,
): DirectTraversalHostPath {
  return classifyDirectRoute(rawHost).traversalPath;
}
