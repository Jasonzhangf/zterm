// @policy-table
import {
  extractNormalizedEndpointHost,
  isPrivateLanIpv4Host as isSharedPrivateLanIpv4Host,
  isTailscaleEndpointHost,
} from '@zterm/shared';

export function isLikelyTailscaleHost(host?: string | null) {
  return isTailscaleEndpointHost(host ?? null);
}

export function parseEndpointHost(endpoint?: string | null) {
  return extractNormalizedEndpointHost(endpoint ?? '', true);
}

export function isPrivateLanIpv4Host(host?: string | null) {
  return isSharedPrivateLanIpv4Host(extractNormalizedEndpointHost(host ?? '', true));
}

export function formatTargetBadge(host?: string | null) {
  return isLikelyTailscaleHost(host) ? 'Tailscale' : 'LAN';
}
