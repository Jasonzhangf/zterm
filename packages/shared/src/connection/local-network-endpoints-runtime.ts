// Runtime snapshot/probe implementation for local network endpoints; classification table lives in local-network-endpoints.ts.
import { gatherWebRtcIceCandidates } from '../diagnostics/network-diagnostics';
import { extractDiagnosticCandidateIp } from '../diagnostics/network-diagnostics-chips';
import {
  DEFAULT_LOCAL_NETWORK_STUN_SERVERS,
  classifyLocalNetworkIp,
  normalizeLocalNetworkIp,
  type LocalNetworkAddressEntry,
  type LocalNetworkEndpointsSnapshot,
  type NativeLocalAddressesSnapshot,
} from './local-network-endpoints';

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
    category: classifyLocalNetworkIp(entry.address, undefined, entry),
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
    ? Promise.resolve().then(readNative).catch(() => ({ connected: false, connectionType: 'unknown', addresses: [] }))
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
