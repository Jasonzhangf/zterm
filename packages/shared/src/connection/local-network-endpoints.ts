// @policy-table
import { gatherWebRtcIceCandidates } from '../diagnostics/network-diagnostics';
import { extractDiagnosticCandidateIp } from '../diagnostics/network-diagnostics-chips';

export type LocalNetworkIpCategory = 'tailscale' | 'lan' | 'public' | 'ignore';

export interface LocalNetworkAddressEntry {
  readonly address: string;
  readonly interfaceName?: string;
  readonly family?: 'ipv4' | 'ipv6';
  readonly vpn?: boolean;
  readonly transport?: string;
  readonly source?: 'native' | 'ice-host' | 'ice-srflx';
}

export interface NativeLocalAddressesSnapshot {
  readonly connected: boolean;
  readonly connectionType: string;
  readonly addresses: readonly LocalNetworkAddressEntry[];
}

export interface LocalNetworkEndpointsSnapshot {
  readonly online: boolean;
  readonly connectionType: string;
  readonly tailscaleIps: readonly string[];
  readonly lanIps: readonly string[];
  readonly publicIps: readonly string[];
  readonly probing: boolean;
  readonly updatedAt: number | null;
}

export interface LocalNetworkIpCategoryRule {
  readonly id:
    | 'empty'
    | 'mdns-local'
    | 'ipv4-loopback'
    | 'ipv4-unspecified'
    | 'ipv4-link-local'
    | 'ipv4-tailscale-cgnat'
    | 'ipv4-rfc1918-10'
    | 'ipv4-rfc1918-172'
    | 'ipv4-rfc1918-192'
    | 'ipv4-public'
    | 'ipv6-loopback'
    | 'ipv6-unspecified'
    | 'ipv6-link-local'
    | 'ipv6-tailscale-ula'
    | 'ipv6-ula'
    | 'ipv6-global'
    | 'fallback';
  readonly category: LocalNetworkIpCategory;
}

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const IPV6_GLOBAL_RE = /^[23][0-9a-f]{0,3}:/i;
const IPV6_ULA_RE = /^f[cd][0-9a-f]{0,2}:/i;
const IPV6_LINK_LOCAL_RE = /^fe[89ab][0-9a-f]?:/i;
const IPV6_TAILSCALE_RE = /^fd7a:115c:a1e0:/i;

export const DEFAULT_LOCAL_NETWORK_STUN_SERVERS: readonly RTCIceServer[] = Object.freeze([
  { urls: 'stun:stun.chat.bilibili.com:3478' },
  { urls: 'stun:stun.hitv.com:3478' },
]);

export const LOCAL_NETWORK_IP_CATEGORY_RULES: readonly LocalNetworkIpCategoryRule[] = Object.freeze([
  { id: 'empty', category: 'ignore' },
  { id: 'mdns-local', category: 'ignore' },
  { id: 'ipv4-loopback', category: 'ignore' },
  { id: 'ipv4-unspecified', category: 'ignore' },
  { id: 'ipv4-link-local', category: 'ignore' },
  { id: 'ipv4-tailscale-cgnat', category: 'tailscale' },
  { id: 'ipv4-rfc1918-10', category: 'lan' },
  { id: 'ipv4-rfc1918-172', category: 'lan' },
  { id: 'ipv4-rfc1918-192', category: 'lan' },
  { id: 'ipv4-public', category: 'public' },
  { id: 'ipv6-loopback', category: 'ignore' },
  { id: 'ipv6-unspecified', category: 'ignore' },
  { id: 'ipv6-link-local', category: 'ignore' },
  { id: 'ipv6-tailscale-ula', category: 'tailscale' },
  { id: 'ipv6-ula', category: 'ignore' },
  { id: 'ipv6-global', category: 'public' },
  { id: 'fallback', category: 'ignore' },
]);

export function normalizeLocalNetworkIp(rawIp: string): string {
  const trimmed = rawIp.trim();
  const withoutZone = trimmed.split('%')[0] ?? '';
  return withoutZone.replace(/^\[|\]$/g, '').trim();
}

function parseIpv4Octets(ip: string): readonly number[] | null {
  const match = IPV4_RE.exec(ip);
  const octets = match ? [match[1], match[2], match[3], match[4]].map((part) => Number(part)) : null;
  const valid = octets !== null && octets.every((octet) => Number.isInteger(octet) && octet >= 0 && octet <= 255);
  return valid ? octets : null;
}

export function classifyLocalNetworkIp(
  rawIp: string,
  rules: readonly LocalNetworkIpCategoryRule[] = LOCAL_NETWORK_IP_CATEGORY_RULES,
): LocalNetworkIpCategory {
  const ip = normalizeLocalNetworkIp(rawIp);
  const lower = ip.toLowerCase();
  const octets = parseIpv4Octets(ip);
  const isV4 = octets !== null;
  const o0 = octets ? octets[0] : -1;
  const o1 = octets ? octets[1] : -1;
  const isV6 = !isV4 && ip.includes(':');
  const predicates = new Map<LocalNetworkIpCategoryRule['id'], boolean>([
    ['empty', ip.length === 0],
    ['mdns-local', lower.endsWith('.local')],
    ['ipv4-loopback', isV4 && o0 === 127],
    ['ipv4-unspecified', isV4 && o0 === 0],
    ['ipv4-link-local', isV4 && o0 === 169 && o1 === 254],
    ['ipv4-tailscale-cgnat', isV4 && o0 === 100 && o1 >= 64 && o1 <= 127],
    ['ipv4-rfc1918-10', isV4 && o0 === 10],
    ['ipv4-rfc1918-172', isV4 && o0 === 172 && o1 >= 16 && o1 <= 31],
    ['ipv4-rfc1918-192', isV4 && o0 === 192 && o1 === 168],
    ['ipv4-public', isV4],
    ['ipv6-loopback', isV6 && (lower === '::1' || lower === '0:0:0:0:0:0:0:1')],
    ['ipv6-unspecified', isV6 && (lower === '::' || lower === '0:0:0:0:0:0:0:0')],
    ['ipv6-link-local', isV6 && IPV6_LINK_LOCAL_RE.test(lower)],
    ['ipv6-tailscale-ula', isV6 && IPV6_TAILSCALE_RE.test(lower)],
    ['ipv6-ula', isV6 && IPV6_ULA_RE.test(lower)],
    ['ipv6-global', isV6 && IPV6_GLOBAL_RE.test(lower)],
    ['fallback', true],
  ]);
  const matched = rules.find((rule) => predicates.get(rule.id) === true);
  return matched ? matched.category : 'ignore';
}

function compareIpsIpv4First(left: string, right: string): number {
  const leftIsV6 = left.includes(':') ? 1 : 0;
  const rightIsV6 = right.includes(':') ? 1 : 0;
  const familyDiff = leftIsV6 - rightIsV6;
  return familyDiff !== 0 ? familyDiff : left.localeCompare(right);
}

function dedupeAndSortIps(ips: readonly string[]): readonly string[] {
  return Array.from(new Set(ips.map(normalizeLocalNetworkIp).filter((ip) => ip.length > 0))).sort(compareIpsIpv4First);
}

export function createEmptyLocalNetworkEndpointsSnapshot(): LocalNetworkEndpointsSnapshot {
  return {
    online: typeof navigator === 'undefined' ? true : navigator.onLine !== false,
    connectionType: 'unknown',
    tailscaleIps: [],
    lanIps: [],
    publicIps: [],
    probing: false,
    updatedAt: null,
  };
}

export function buildLocalNetworkEndpointsSnapshot(input: {
  readonly online: boolean;
  readonly connectionType: string;
  readonly addresses: readonly LocalNetworkAddressEntry[];
  readonly probing?: boolean;
  readonly updatedAt?: number | null;
}): LocalNetworkEndpointsSnapshot {
  const classified = input.addresses.map((entry) => ({
    ip: normalizeLocalNetworkIp(entry.address),
    category: classifyLocalNetworkIp(entry.address),
  }));
  return {
    online: Boolean(input.online),
    connectionType: input.connectionType || 'unknown',
    tailscaleIps: dedupeAndSortIps(classified.filter((item) => item.category === 'tailscale').map((item) => item.ip)),
    lanIps: dedupeAndSortIps(classified.filter((item) => item.category === 'lan').map((item) => item.ip)),
    publicIps: dedupeAndSortIps(classified.filter((item) => item.category === 'public').map((item) => item.ip)),
    probing: Boolean(input.probing),
    updatedAt: input.updatedAt === undefined ? Date.now() : input.updatedAt,
  };
}

export interface ProbeLocalNetworkEndpointsOptions {
  readonly readNativeAddresses?: () => Promise<NativeLocalAddressesSnapshot>;
  readonly gatherIceCandidates?: (
    iceServers: RTCIceServer[],
    transportPolicy: RTCIceTransportPolicy,
    timeoutMs: number,
  ) => Promise<{ candidates: string[]; firstCandidateMs: number | null; error?: string }>;
  readonly stunIceServers?: readonly RTCIceServer[];
  readonly timeoutMs?: number;
  readonly now?: () => number;
}

function candidateToAddressEntry(candidate: string): LocalNetworkAddressEntry | null {
  const ip = extractDiagnosticCandidateIp(candidate);
  const isSrflx = candidate.includes(' typ srflx');
  const isHost = candidate.includes(' typ host');
  const source: LocalNetworkAddressEntry['source'] | null = isSrflx ? 'ice-srflx' : isHost ? 'ice-host' : null;
  const family: 'ipv4' | 'ipv6' = ip.includes(':') ? 'ipv6' : 'ipv4';
  return ip.length > 0 && source !== null
    ? { address: ip, family, source }
    : null;
}

export async function probeLocalNetworkEndpoints(
  options: ProbeLocalNetworkEndpointsOptions = {},
): Promise<LocalNetworkEndpointsSnapshot> {
  const readNative = options.readNativeAddresses;
  const gatherFn = options.gatherIceCandidates ?? gatherWebRtcIceCandidates;
  const stunServers = options.stunIceServers && options.stunIceServers.length > 0
    ? [...options.stunIceServers]
    : [...DEFAULT_LOCAL_NETWORK_STUN_SERVERS];
  const timeoutMs = typeof options.timeoutMs === 'number' && options.timeoutMs > 0 ? options.timeoutMs : 2500;
  const nowFn = options.now ?? Date.now;
  const defaultOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false;

  const nativePromise: Promise<NativeLocalAddressesSnapshot> = readNative
    ? readNative().catch(() => ({ connected: defaultOnline, connectionType: 'unknown', addresses: [] }))
    : Promise.resolve({ connected: defaultOnline, connectionType: 'unknown', addresses: [] });

  const stunPromise = gatherFn(stunServers, 'all', timeoutMs)
    .then((result) => result.candidates.map(candidateToAddressEntry).filter((entry): entry is LocalNetworkAddressEntry => entry !== null))
    .catch(() => [] as LocalNetworkAddressEntry[]);

  const [nativeSnapshot, iceEntries] = await Promise.all([nativePromise, stunPromise]);
  return buildLocalNetworkEndpointsSnapshot({
    online: nativeSnapshot.connected || iceEntries.some((entry) => entry.source === 'ice-srflx'),
    connectionType: nativeSnapshot.connectionType,
    addresses: [...nativeSnapshot.addresses, ...iceEntries],
    probing: false,
    updatedAt: nowFn(),
  });
}
