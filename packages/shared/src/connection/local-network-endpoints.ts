// @policy-table
import { matchOrderedRuleId } from '../operators/rule-id-match';
import { parseIpv4Octets } from './local-network-ip-parse';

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
    | 'ipv4-unverified-cgnat'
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

const TUNNEL_INTERFACE_RE = /^(?:tailscale|tun|utun|wg)\d*$/i;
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
  { id: 'ipv4-unverified-cgnat', category: 'ignore' },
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

export function classifyLocalNetworkIp(
  rawIp: string,
  rules: readonly LocalNetworkIpCategoryRule[] = LOCAL_NETWORK_IP_CATEGORY_RULES,
  entry?: LocalNetworkAddressEntry,
): LocalNetworkIpCategory {
  // Bare hosts retain the endpoint routing contract. Discovery has interface provenance.
  const ip = normalizeLocalNetworkIp(rawIp);
  const tunnel = entry?.vpn === true || entry?.transport === 'vpn'
    || TUNNEL_INTERFACE_RE.test(String(entry?.interfaceName));
  const lower = ip.toLowerCase();
  const parsed = parseIpv4Octets(ip);
  const isV4 = parsed.isV4;
  const o0 = parsed.o0;
  const o1 = parsed.o1;
  const isV6 = !isV4 && ip.includes(':');
  const cgnat = isV4 && o0 === 100 && o1 >= 64 && o1 <= 127;
  const facts: Record<LocalNetworkIpCategoryRule['id'], boolean> = {
    empty: ip.length === 0,
    'mdns-local': lower.endsWith('.local'),
    'ipv4-loopback': isV4 && o0 === 127,
    'ipv4-unspecified': isV4 && o0 === 0,
    'ipv4-link-local': isV4 && o0 === 169 && o1 === 254,
    'ipv4-unverified-cgnat': cgnat && entry !== undefined && !tunnel,
    'ipv4-tailscale-cgnat': cgnat,
    'ipv4-rfc1918-10': isV4 && o0 === 10,
    'ipv4-rfc1918-172': isV4 && o0 === 172 && o1 >= 16 && o1 <= 31,
    'ipv4-rfc1918-192': isV4 && o0 === 192 && o1 === 168,
    'ipv4-public': isV4,
    'ipv6-loopback': isV6 && (lower === '::1' || lower === '0:0:0:0:0:0:0:1'),
    'ipv6-unspecified': isV6 && (lower === '::' || lower === '0:0:0:0:0:0:0:0'),
    'ipv6-link-local': isV6 && IPV6_LINK_LOCAL_RE.test(lower),
    'ipv6-tailscale-ula': isV6 && IPV6_TAILSCALE_RE.test(lower),
    'ipv6-ula': isV6 && IPV6_ULA_RE.test(lower),
    'ipv6-global': isV6 && IPV6_GLOBAL_RE.test(lower),
    fallback: true,
  };
  return matchOrderedRuleId(rules, facts)?.category ?? 'ignore';
}

export {
  buildLocalNetworkEndpointsSnapshot,
  createEmptyLocalNetworkEndpointsSnapshot,
  probeLocalNetworkEndpoints,
} from './local-network-endpoints-runtime';
