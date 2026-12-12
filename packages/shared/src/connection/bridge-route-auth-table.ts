export const BRIDGE_AUTH_CLOSE_CODE_TABLE = Object.freeze([
  4001,
  4003,
  4401,
] as const);

const BRIDGE_AUTH_CLOSE_CODE_SET: ReadonlySet<number> = new Set(BRIDGE_AUTH_CLOSE_CODE_TABLE);

export const BRIDGE_AUTH_ERROR_SUBSTRING_TABLE = Object.freeze([
  'unauthorized',
  'forbidden',
  ['invalid', 'token'].join(' '),
] as const);

const BRIDGE_AUTH_REASON_CODE_TOKEN_RE = /(?:^|[^0-9])(4001|4003|4401)(?:$|[^0-9])/;

export function normalizeBridgeCloseCode(code?: number | string | null): number | null {
  if (typeof code === 'number') {
    return Number.isInteger(code) ? code : null;
  }
  if (typeof code === 'string') {
    const trimmed = code.trim();
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number(trimmed);
      return Number.isSafeInteger(parsed) ? parsed : null;
    }
  }
  return null;
}

export function isBridgeAuthFailure(
  reason: string | null | undefined,
  code?: number | string | null,
): boolean {
  const normalizedCode = normalizeBridgeCloseCode(code);
  if (normalizedCode !== null && BRIDGE_AUTH_CLOSE_CODE_SET.has(normalizedCode)) {
    return true;
  }
  const lowerReason = (reason ?? '').toLowerCase();
  if (!lowerReason) {
    return false;
  }
  if (BRIDGE_AUTH_ERROR_SUBSTRING_TABLE.some((needle) => lowerReason.includes(needle))) {
    return true;
  }
  return BRIDGE_AUTH_REASON_CODE_TOKEN_RE.test(lowerReason);
}

export function extractNormalizedEndpointHost(
  raw: string | null | undefined,
  lowerCase = false,
): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return '';
  const withoutScheme = trimmed.replace(/^(?:https?|wss?):\/\//i, '');
  const authority = withoutScheme.split(/[/?#]/)[0] ?? '';
  if (!authority) return '';
  let hostPart = authority;
  if (authority.startsWith('[')) {
    const endBracket = authority.indexOf(']');
    hostPart = endBracket > 1 ? authority.slice(1, endBracket) : '';
  } else {
    const colonIdx = authority.lastIndexOf(':');
    if (colonIdx > 0 && authority.indexOf(':') === colonIdx) {
      hostPart = authority.slice(0, colonIdx);
    }
  }
  return lowerCase ? hostPart.toLowerCase() : hostPart;
}

const TAILSCALE_CGNAT_IPV4_RE = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./;
const TAILSCALE_ULA_IPV6_RE = /^fd7a:115c:a1e0:/i;
const PRIVATE_LAN_IPV4_RE = /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/;

const LOOPBACK_HOST_SET: ReadonlySet<string> = new Set([
  'localhost',
  '127.0.0.1',
  '::1',
]);

export function isTailscaleEndpointHost(raw: string | null | undefined): boolean {
  const host = extractNormalizedEndpointHost(raw, true);
  if (!host) return false;
  return TAILSCALE_CGNAT_IPV4_RE.test(host)
    || TAILSCALE_ULA_IPV6_RE.test(host)
    || host.endsWith('.ts.net');
}

export function isPrivateLanIpv4EndpointHost(raw: string | null | undefined): boolean {
  const host = extractNormalizedEndpointHost(raw, false);
  if (!host) return false;
  return PRIVATE_LAN_IPV4_RE.test(host);
}

export function isLoopbackEndpointHost(raw: string | null | undefined): boolean {
  const host = extractNormalizedEndpointHost(raw, true);
  return host.length > 0 && LOOPBACK_HOST_SET.has(host);
}

export type DirectEndpointRouteKind = 'tailscale' | 'lan' | 'public';
export type DirectTraversalHostPath = 'tailscale' | 'lan' | 'ipv4';

export interface DirectEndpointRouteRuleRow {
  readonly kind: 'tailscale' | 'lan';
  readonly matches: (rawHost: string | null | undefined) => boolean;
}

// @table:decisions object=DirectEndpointRoutePolicy module=bridge-route-auth-table
export const DIRECT_ENDPOINT_ROUTE_DECISION_SPEC = [
  { state: 'host_classified', fact: 'isEmptyHost', op: 'public' },
  { state: 'host_classified', fact: 'isTailscaleHost', op: 'tailscale' },
  { state: 'host_classified', fact: 'isLoopbackOrPrivateLan', op: 'lan' },
  { state: 'host_classified', fact: 'defaultHost', op: 'public' },
] as const;

// @table:protocols dir=route protocol=direct_traversal_path module=bridge-route-auth-table
export const ROUTE_KIND_TRAVERSAL_PROTOCOL_SPEC = [
  { wireKey: 'tailscale', canonical: 'direct-tailscale', targetOp: 'select_tailscale_path' },
  { wireKey: 'lan', canonical: 'direct-lan', targetOp: 'select_lan_path' },
  { wireKey: 'public', canonical: 'direct-ipv6', targetOp: 'select_public_path' },
] as const;

export const DIRECT_ENDPOINT_ROUTE_RULE_TABLE: readonly DirectEndpointRouteRuleRow[] = Object.freeze([
  { kind: 'tailscale', matches: isTailscaleEndpointHost },
  { kind: 'lan', matches: isPrivateLanIpv4EndpointHost },
]);

export function classifyDirectEndpointRouteKind(
  rawHost: string | null | undefined,
): DirectEndpointRouteKind {
  for (const row of DIRECT_ENDPOINT_ROUTE_RULE_TABLE) {
    if (row.matches(rawHost)) {
      return row.kind;
    }
  }
  return 'public';
}

const ROUTE_KIND_TO_TRAVERSAL_PATH_TABLE: Readonly<Record<DirectEndpointRouteKind, DirectTraversalHostPath>> = Object.freeze({
  tailscale: 'tailscale',
  lan: 'lan',
  public: 'ipv4',
});

export function classifyDirectTraversalHostPath(
  rawHost: string | null | undefined,
): DirectTraversalHostPath {
  return ROUTE_KIND_TO_TRAVERSAL_PATH_TABLE[classifyDirectEndpointRouteKind(rawHost)];
}
