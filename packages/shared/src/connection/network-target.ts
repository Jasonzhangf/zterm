import { evalNetworkWasm } from '../remote-window/zterm-network-wasm';

export function isLikelyTailscaleHost(host?: string | null) {
  return evalNetworkWasm<{ host: string | null }, { isTailscale: boolean }>(
    'traversal_config_is_likely_tailscale',
    { host: host ?? null },
  ).isTailscale;
}

export function formatTargetBadge(host?: string | null) {
  return isLikelyTailscaleHost(host) ? 'Tailscale' : 'LAN';
}
