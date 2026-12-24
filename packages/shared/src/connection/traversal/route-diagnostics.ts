
import type {
  TraversalResolvedPath } from './types';

export const TRAVERSAL_ROUTE_DIAGNOSTIC_LABEL_TABLE: Readonly<Record<TraversalResolvedPath, string>> =
  Object.freeze({
    lan: 'LAN',
    'rtc-direct': 'WebRTC',
    tailscale: 'Tailscale',
    ipv6: 'IPv6',
    ipv4: 'IPv4',
    'rtc-relay': 'Relay RTC' });
