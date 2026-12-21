import { evalNetworkWasm } from '../../remote-window/zterm-network-wasm';

export function parseEndpointHost(endpoint?: string | null): string {
  return evalNetworkWasm<{ endpoint: string | null }, { host: string }>(
    'endpoint_host_parse',
    { endpoint: endpoint ?? null },
  ).host;
}

export function isPrivateLanIpv4Host(host?: string | null): boolean {
  return evalNetworkWasm<{ host: string | null }, { isPrivateLan: boolean }>(
    'endpoint_host_private_lan',
    { host: host ?? null },
  ).isPrivateLan;
}

export function isLoopbackHost(host?: string | null): boolean {
  return evalNetworkWasm<{ host: string | null }, { isLoopback: boolean }>(
    'endpoint_host_loopback',
    { host: host ?? null },
  ).isLoopback;
}
