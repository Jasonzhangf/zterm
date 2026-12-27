import {
  extractNormalizedEndpointHost,
  isPrivateLanIpv4Host as isSharedPrivateLanIpv4Host,
  isTailscaleEndpointHost,
} from '@zterm/shared';
import type { RelayEndpointCandidate } from '@zterm/shared/relay-directory';
import type { Host } from '@zterm/shared/types';

export interface DirectIpStorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

function getDefaultDirectIpStorage(): DirectIpStorageLike | null {
  const candidate = typeof window !== 'undefined'
    ? (window.localStorage as Partial<DirectIpStorageLike> | undefined)
    : undefined;
  return candidate
    && typeof candidate.getItem === 'function'
    && typeof candidate.setItem === 'function'
    && typeof candidate.removeItem === 'function'
    ? (candidate as DirectIpStorageLike)
    : null;
}

export const LAST_KNOWN_DIRECT_IP_STORAGE_KEY = 'zterm:lastKnownDirectIps:v1';
export const LAST_KNOWN_DIRECT_IP_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const LAST_KNOWN_DIRECT_IP_MAX_ENTRIES = 64;

const DIRECT_CANDIDATE_KINDS = new Set(['lan', 'tailscale', 'ipv4', 'ipv6']);
const IPV4_LITERAL_RE = /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?[0-9])(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?[0-9])){3}$/;
const IPV6_LITERAL_RE = /^[0-9a-fA-F:]+(?:%[a-zA-Z0-9._-]+)?$/;

export interface LastKnownDirectIpRecord {
  readonly lanIp?: string;
  readonly tailscaleIp?: string;
  readonly ipv4Ip?: string;
  readonly ipv6Ip?: string;
  readonly updatedAtMs: number;
}

export type DirectIpHostIdentity = {
  readonly id?: string;
  readonly hostId?: string;
  readonly daemonHostId?: string;
  readonly relayHostId?: string;
  readonly bridgeHost?: string;
  readonly bridgePort?: number;
};

type DirectIpSlotKey = 'lanIp' | 'tailscaleIp' | 'ipv4Ip' | 'ipv6Ip';

export function isLikelyTailscaleHost(host?: string | null) {
  return isTailscaleEndpointHost(host ?? null);
}

export function parseEndpointHost(endpoint?: string | null) {
  return extractNormalizedEndpointHost(endpoint ?? '', true);
}

export function isPrivateLanIpv4Host(host?: string | null) {
  return isSharedPrivateLanIpv4Host(extractNormalizedEndpointHost(host ?? '', true));
}

export function isRawIpv4Literal(host?: string | null): boolean {
  return IPV4_LITERAL_RE.test(parseEndpointHost(host));
}

export function isRawIpv6Literal(host?: string | null): boolean {
  const normalized = parseEndpointHost(host);
  return normalized.includes(':') && IPV6_LITERAL_RE.test(normalized);
}

export function isRawIpLiteral(host?: string | null): boolean {
  return isRawIpv4Literal(host) || isRawIpv6Literal(host);
}

export function isTailscaleIpv6Literal(host?: string | null): boolean {
  return parseEndpointHost(host).startsWith('fd7a:115c:a1e0:');
}

export function isRawTailscaleIp(host?: string | null): boolean {
  const normalized = parseEndpointHost(host);
  return isTailscaleIpv6Literal(normalized) || (isRawIpv4Literal(normalized) && isLikelyTailscaleHost(normalized));
}

export function formatTargetBadge(host?: string | null) {
  return isLikelyTailscaleHost(host) ? 'Tailscale' : 'LAN';
}

export function buildLastKnownDirectIpKeys(host?: DirectIpHostIdentity | null): string[] {
  const bridgeHost = parseEndpointHost(host?.bridgeHost);
  const port = typeof host?.bridgePort === 'number' && Number.isFinite(host.bridgePort) ? host.bridgePort : 0;
  const raw = [
    host?.daemonHostId?.trim().toLowerCase(),
    host?.relayHostId?.trim().toLowerCase(),
    host?.id?.trim().toLowerCase(),
    host?.hostId?.trim().toLowerCase(),
    bridgeHost && port > 0 ? `${bridgeHost}:${port}` : bridgeHost,
  ];
  return [...new Set(raw.filter((value): value is string => Boolean(value)))];
}

function classifyDirectIpSlot(ip: string, resolvedPath?: string | null): DirectIpSlotKey | null {
  const normalizedPath = resolvedPath?.trim().toLowerCase() || '';
  return (normalizedPath === 'tailscale' || isRawTailscaleIp(ip))
    ? 'tailscaleIp'
    : (normalizedPath === 'lan' || isPrivateLanIpv4Host(ip))
      ? 'lanIp'
      : isRawIpv6Literal(ip)
        ? 'ipv6Ip'
        : isRawIpv4Literal(ip)
          ? 'ipv4Ip'
          : null;
}

function sanitizeRecord(raw: unknown, nowMs: number): LastKnownDirectIpRecord | null {
  const candidate = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  const updatedAtMs = candidate && typeof candidate.updatedAtMs === 'number' && Number.isFinite(candidate.updatedAtMs)
    ? candidate.updatedAtMs
    : 0;
  const alive = Boolean(candidate && updatedAtMs > 0 && nowMs - updatedAtMs <= LAST_KNOWN_DIRECT_IP_TTL_MS);
  const readIp = (value: unknown) => typeof value === 'string' && isRawIpLiteral(value) ? parseEndpointHost(value) : undefined;
  const lanIp = alive ? readIp(candidate!.lanIp) : undefined;
  const tailscaleIp = alive ? readIp(candidate!.tailscaleIp) : undefined;
  const ipv4Ip = alive ? readIp(candidate!.ipv4Ip) : undefined;
  const ipv6Ip = alive ? readIp(candidate!.ipv6Ip) : undefined;
  return alive && (lanIp || tailscaleIp || ipv4Ip || ipv6Ip)
    ? {
        ...(lanIp ? { lanIp } : {}),
        ...(tailscaleIp ? { tailscaleIp } : {}),
        ...(ipv4Ip ? { ipv4Ip } : {}),
        ...(ipv6Ip ? { ipv6Ip } : {}),
        updatedAtMs,
      }
    : null;
}

function readAllLastKnownDirectIps(
  storage: DirectIpStorageLike | null | undefined,
  nowMs: number,
): Record<string, LastKnownDirectIpRecord> {
  try {
    const raw = storage?.getItem(LAST_KNOWN_DIRECT_IP_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
    const entries = parsed && typeof parsed === 'object' ? Object.entries(parsed) : [];
    return Object.fromEntries(
      entries
        .map(([key, value]) => [key, sanitizeRecord(value, nowMs)] as const)
        .filter((entry): entry is readonly [string, LastKnownDirectIpRecord] => Boolean(entry[1])),
    );
  } catch {
    return {};
  }
}

export function rememberLastKnownDirectIp(
  keysOrHost: readonly string[] | DirectIpHostIdentity | null | undefined,
  resolvedPath: string | null | undefined,
  resolvedEndpoint: string | null | undefined,
  storage: DirectIpStorageLike | null | undefined = getDefaultDirectIpStorage(),
  nowMs: number = Date.now(),
): boolean {
  const keys = Array.isArray(keysOrHost)
    ? [...new Set((keysOrHost as readonly string[]).map((key) => key.trim().toLowerCase()).filter(Boolean))]
    : buildLastKnownDirectIpKeys(keysOrHost as DirectIpHostIdentity | null | undefined);
  const ip = parseEndpointHost(resolvedEndpoint);
  const slot = isRawIpLiteral(ip) ? classifyDirectIpSlot(ip, resolvedPath) : null;
  const canPersist = Boolean(storage && keys.length > 0 && slot);
  const next = canPersist ? readAllLastKnownDirectIps(storage, nowMs) : {};
  keys.forEach((key) => {
    const existing = next[key];
    next[key] = {
      ...(existing || {}),
      ...(slot ? { [slot]: ip } : {}),
      updatedAtMs: nowMs,
    };
  });
  const bounded = Object.fromEntries(
    Object.entries(next)
      .sort((left, right) => right[1].updatedAtMs - left[1].updatedAtMs)
      .slice(0, LAST_KNOWN_DIRECT_IP_MAX_ENTRIES),
  );
  try {
    return canPersist
      ? (storage!.setItem(LAST_KNOWN_DIRECT_IP_STORAGE_KEY, JSON.stringify(bounded)), true)
      : false;
  } catch {
    return false;
  }
}

export function readLastKnownDirectIp(
  host: DirectIpHostIdentity | null | undefined,
  storage: DirectIpStorageLike | null | undefined = getDefaultDirectIpStorage(),
  nowMs: number = Date.now(),
): LastKnownDirectIpRecord | null {
  const keys = buildLastKnownDirectIpKeys(host);
  const store = storage && keys.length > 0 ? readAllLastKnownDirectIps(storage, nowMs) : {};
  return keys
    .map((key) => store[key])
    .filter((record): record is LastKnownDirectIpRecord => Boolean(record))
    .sort((left, right) => right.updatedAtMs - left.updatedAtMs)[0] ?? null;
}

const CACHED_DIRECT_IP_CANDIDATE_SPECS: ReadonlyArray<{
  readonly slot: DirectIpSlotKey;
  readonly kind: 'lan' | 'tailscale' | 'ipv4' | 'ipv6';
}> = Object.freeze([
  { slot: 'lanIp', kind: 'lan' },
  { slot: 'tailscaleIp', kind: 'tailscale' },
  { slot: 'ipv4Ip', kind: 'ipv4' },
  { slot: 'ipv6Ip', kind: 'ipv6' },
]);

export function enrichHostWithLastKnownDirectIps(
  host: Host,
  storage: DirectIpStorageLike | null | undefined = getDefaultDirectIpStorage(),
  nowMs: number = Date.now(),
): Host {
  const cached = readLastKnownDirectIp(host, storage, nowMs);
  const existing = host.relayEndpointCandidates || [];
  const hasCandidate = (kind: string, ip: string) => existing.some(
    (item) => item.kind === kind && parseEndpointHost(item.host) === ip,
  );
  const cachedCandidates: RelayEndpointCandidate[] = cached
    ? CACHED_DIRECT_IP_CANDIDATE_SPECS
        .map((spec) => ({ kind: spec.kind, ip: cached[spec.slot] }))
        .filter((item): item is { kind: 'lan' | 'tailscale' | 'ipv4' | 'ipv6'; ip: string } =>
          Boolean(item.ip && !hasCandidate(item.kind, item.ip)))
        .map(({ kind, ip }) => ({
          id: `cached:${kind}:${ip}`,
          kind,
          host: ip,
          port: host.bridgePort,
          authRequired: Boolean(host.authToken),
          lastSeenAt: new Date(cached.updatedAtMs).toISOString(),
        }))
    : [];
  const tailscaleHost = cached?.tailscaleIp && !isRawIpLiteral(host.tailscaleHost)
    ? cached.tailscaleIp
    : host.tailscaleHost;
  const ipv4Host = cached?.ipv4Ip && !isRawIpLiteral(host.ipv4Host)
    ? cached.ipv4Ip
    : host.ipv4Host;
  const ipv6Host = cached?.ipv6Ip && !isRawIpLiteral(host.ipv6Host)
    ? cached.ipv6Ip
    : host.ipv6Host;
  return !cached
    ? host
    : {
        ...host,
        ...(tailscaleHost ? { tailscaleHost } : {}),
        ...(ipv4Host ? { ipv4Host } : {}),
        ...(ipv6Host ? { ipv6Host } : {}),
        relayEndpointCandidates: [...existing, ...cachedCandidates],
      };
}

export function hasDirectIpEndpoint(
  host: Pick<Host, 'id' | 'daemonHostId' | 'relayHostId' | 'bridgeHost' | 'bridgePort' | 'tailscaleHost' | 'ipv4Host' | 'ipv6Host' | 'relayEndpointCandidates'> | null | undefined,
  storage: DirectIpStorageLike | null | undefined = getDefaultDirectIpStorage(),
  nowMs: number = Date.now(),
): boolean {
  const topLevel = [host?.bridgeHost, host?.tailscaleHost, host?.ipv4Host, host?.ipv6Host];
  const hasTopLevelDirect = topLevel.some((value) =>
    isPrivateLanIpv4Host(value) || isRawTailscaleIp(value) || isRawIpv4Literal(value) || isRawIpv6Literal(value),
  );
  const hasCandidateDirect = (host?.relayEndpointCandidates || []).some((candidate) =>
    DIRECT_CANDIDATE_KINDS.has(candidate.kind) && Boolean(candidate.host?.trim()),
  );
  return Boolean(host && (hasTopLevelDirect || hasCandidateDirect || readLastKnownDirectIp(host, storage, nowMs)));
}
