import { REMOTE_WINDOW_CONTROL_PATH_PROJECTION_TABLE, REMOTE_WINDOW_VIDEO_ICE_PATH_PROJECTION_TABLE } from './remote-window-network-route-policy.tables.generated';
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
  const bothPresent = Boolean(localType && remoteType);
  const detailPick: Record<'true' | 'false', string | null> = {
    true: `${localType} → ${remoteType}`,
    false: localType || remoteType || null,
  };
  const detail = detailPick[String(bothPresent) as 'true' | 'false'];
  return {
    label: row.label,
    detail,
    activeVideoMode: selectedVideoPolicy ?? row.activeVideoMode,
  };
}

export { REMOTE_WINDOW_CONTROL_PATH_PROJECTION_TABLE, REMOTE_WINDOW_VIDEO_ICE_PATH_PROJECTION_TABLE };
