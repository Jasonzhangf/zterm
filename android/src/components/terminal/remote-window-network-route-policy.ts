// @policy-table
import { decideWorkspaceOrdered } from '@zterm/shared/workspace/workspace-policy-wasm';
import type { RemoteWindowVideoStatsSample } from '../../lib/remote-window-video-quality';

export type RemoteWindowControlRouteMode = 'auto' | 'relay' | 'ws';
export type RemoteWindowVideoRouteMode = 'auto' | 'relay';

export interface RemoteWindowControlPathProjectionRow {
  readonly resolvedPath: string;
  readonly label: string;
  readonly activeControlMode: RemoteWindowControlRouteMode;
}

export interface RemoteWindowVideoIcePathProjectionRow {
  readonly icePathKind: string;
  readonly label: string;
  readonly activeVideoMode: RemoteWindowVideoRouteMode;
}

// @table:decisions id=remote_window_network_route_policy.remote_window_control_path_projection_table module=remote_window_network_route_policy object=RemoteWindowNetworkRoutePolicy
export const REMOTE_WINDOW_CONTROL_PATH_PROJECTION_TABLE: readonly RemoteWindowControlPathProjectionRow[] = Object.freeze([
  { resolvedPath: 'lan', label: '局域网直连 (LAN)', activeControlMode: 'auto' },
  { resolvedPath: 'ipv4', label: 'IPv4 直连', activeControlMode: 'auto' },
  { resolvedPath: 'ipv6', label: 'IPv6 直连', activeControlMode: 'auto' },
  { resolvedPath: 'tailscale', label: 'Tailscale 直连', activeControlMode: 'auto' },
  { resolvedPath: 'rtc-direct', label: 'WebRTC P2P', activeControlMode: 'auto' },
  { resolvedPath: 'rtc-relay', label: 'WebRTC 中继', activeControlMode: 'relay' },
  { resolvedPath: 'relay', label: 'WebRTC 中继', activeControlMode: 'relay' },
  { resolvedPath: 'ws', label: 'WebSocket 直连', activeControlMode: 'ws' },
  { resolvedPath: 'websocket', label: 'WebSocket 直连', activeControlMode: 'ws' },
  { resolvedPath: '*', label: '自动探测', activeControlMode: 'auto' },
]);

// @table:decisions id=remote_window_network_route_policy.remote_window_video_ice_path_projection_table module=remote_window_network_route_policy object=RemoteWindowNetworkRoutePolicy
export const REMOTE_WINDOW_VIDEO_ICE_PATH_PROJECTION_TABLE: readonly RemoteWindowVideoIcePathProjectionRow[] = Object.freeze([
  { icePathKind: 'lan', label: '局域网直连 (LAN)', activeVideoMode: 'auto' },
  { icePathKind: 'tailscale', label: 'Tailscale 直连', activeVideoMode: 'auto' },
  { icePathKind: 'p2p', label: '公网 P2P', activeVideoMode: 'auto' },
  { icePathKind: 'relay', label: 'TURN 中继', activeVideoMode: 'relay' },
  { icePathKind: '*', label: '协商中 / 未知', activeVideoMode: 'auto' },
]);

export function projectControlConnectionRoute(resolvedPath?: string | null): {
  label: string;
  activeControlMode: RemoteWindowControlRouteMode;
} {
  const normalized = (resolvedPath ?? '').trim().toLowerCase();
  const row = decideWorkspaceOrdered(
    REMOTE_WINDOW_CONTROL_PATH_PROJECTION_TABLE,
    { resolvedPath: normalized },
  );
  return {
    label: row.label,
    activeControlMode: row.activeControlMode,
  };
}

export function projectVideoConnectionRoute(
  sample?: RemoteWindowVideoStatsSample | null,
  selectedVideoPolicy?: RemoteWindowVideoRouteMode,
): {
  label: string;
  detail: string | null;
  activeVideoMode: RemoteWindowVideoRouteMode;
} {
  const normalizedKind = (sample?.icePathKind ?? '').trim().toLowerCase();
  const row = decideWorkspaceOrdered(
    REMOTE_WINDOW_VIDEO_ICE_PATH_PROJECTION_TABLE,
    { icePathKind: normalizedKind },
  );
  const localType = sample?.localCandidateType?.trim() || '';
  const remoteType = sample?.remoteCandidateType?.trim() || '';
  const detail = localType && remoteType
    ? `${localType} → ${remoteType}`
    : (localType || remoteType || null);
  return {
    label: row.label,
    detail,
    activeVideoMode: selectedVideoPolicy ?? row.activeVideoMode,
  };
}
