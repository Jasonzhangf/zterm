import { evalNetworkWasm } from '../../remote-window/zterm-network-wasm';
import type { TraversalResolvedPath } from './types';

export const DEFAULT_TRAVERSAL_PATH_PRIORITY: TraversalResolvedPath[] = [
  'lan',
  'rtc-direct',
  'tailscale',
  'rtc-relay',
  'ipv4',
  'ipv6',
];

export function normalizeTraversalPathPriority(input: unknown): TraversalResolvedPath[] {
  const pathPriority = Array.isArray(input)
    ? input.filter((item): item is string => typeof item === 'string')
    : [];
  return evalNetworkWasm<
    { mode: string; pathPriority: string[] },
    { paths: TraversalResolvedPath[] }
  >('traversal_config_resolve_path_order', {
    mode: 'normalize',
    pathPriority,
  }).paths;
}