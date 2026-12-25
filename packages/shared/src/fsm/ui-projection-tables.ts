// @policy-table
/**
 * Declarative table-driven UI projection layer for zterm (Mac & Android).
 *
 * Runtime truth is owned by the pure Rust circuit module
 * `zterm_network::ui_projection` through zero-import `network_wasm`.
 */

import type { AppUpdateOtaMemory, AppUpdateOtaState } from './app-update-ota-fsm';
import { enabledAppUpdateOtaOperations } from './app-update-ota-fsm';
import type { EnabledFileTransferOp, FileTransferMemory, FileTransferState } from './file-transfer-fsm';
import type { EnabledRemoteWindowStreamOp, RemoteWindowStreamMemory, RemoteWindowStreamState } from './remote-window-stream-fsm';
import type { EnabledViewportZoomPanOp, ViewportZoomPanMemory, ViewportZoomPanState } from './viewport-zoom-pan-fsm';
import type { NetworkRouteMemory, NetworkRouteState } from '../remote-window/network-route-fsm';
import { evalNetworkWasm } from '../remote-window/zterm-network-wasm.js';

export type UiTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

// ─── 1. OTA Update Button Projection Table ───────────────────────────────────

export interface OtaButtonView {
  label: string;
  tone: UiTone;
  disabled: boolean;
  action: 'check' | 'downloadAndInstall' | 'none';
  tooltip: string;
}

export function projectOtaButtonView(
  memory: AppUpdateOtaMemory,
  progressLabel?: string,
): OtaButtonView {
  const ops = enabledAppUpdateOtaOperations(memory);
  return evalNetworkWasm<
    {
      state: AppUpdateOtaState;
      currentVersion: string;
      availableVersion: string | null;
      downloadPercent: number;
      errorMessage: string | null;
      progressLabel: string | null;
      ops: readonly { op: string; enabled: boolean }[];
    },
    OtaButtonView
  >('ui_projection_ota_button', {
    state: memory.state,
    currentVersion: memory.currentVersion,
    availableVersion: memory.availableVersion,
    downloadPercent: memory.downloadPercent,
    errorMessage: memory.errorMessage,
    progressLabel: progressLabel ?? null,
    ops,
  });
}

// ─── 2. Network Route Status Projection Table ────────────────────────────────

export interface NetworkRouteView {
  badgeLabel: string;
  tone: UiTone;
  isFallbackRelay: boolean;
}

export function projectNetworkRouteView(memory: NetworkRouteMemory): NetworkRouteView {
  return evalNetworkWasm<
    { state: NetworkRouteState },
    NetworkRouteView
  >('ui_projection_network_route', { state: memory.state });
}

// ─── 3. Remote Window Stream Lifecycle Projection Table ──────────────────────

export interface StreamLifecycleView {
  statusLabel: string;
  tone: UiTone;
  showRetryButton: boolean;
  showTakeoverButton: boolean;
  showStopButton: boolean;
}

export function projectStreamLifecycleView(
  memory: RemoteWindowStreamMemory,
  ops: readonly EnabledRemoteWindowStreamOp[],
): StreamLifecycleView {
  return evalNetworkWasm<
    {
      state: RemoteWindowStreamState;
      errorMessage: string | null;
      ops: readonly { op: string; enabled: boolean }[];
    },
    StreamLifecycleView
  >('ui_projection_stream_lifecycle', {
    state: memory.state,
    errorMessage: memory.errorMessage,
    ops,
  });
}

// ─── 4. Viewport Zoom/Pan Projection Table ───────────────────────────────────

export interface ViewportZoomView {
  modeLabel: string;
  canPan: boolean;
  canResetZoom: boolean;
  canSwitchMode: boolean;
}

export function projectViewportZoomView(
  memory: ViewportZoomPanMemory,
  ops: readonly EnabledViewportZoomPanOp[],
): ViewportZoomView {
  return evalNetworkWasm<
    {
      state: ViewportZoomPanState;
      ops: readonly { op: string; enabled: boolean }[];
    },
    ViewportZoomView
  >('ui_projection_viewport_zoom', { state: memory.state, ops });
}

// ─── 5. File Transfer Projection Table ───────────────────────────────────────

export interface FileTransferView {
  statusLabel: string;
  tone: UiTone;
  canPause: boolean;
  canResume: boolean;
  canRetry: boolean;
  canCancel: boolean;
}

export function projectFileTransferView(
  memory: FileTransferMemory,
  ops: readonly EnabledFileTransferOp[],
): FileTransferView {
  return evalNetworkWasm<
    {
      state: FileTransferState;
      ops: readonly { op: string; enabled: boolean }[];
    },
    FileTransferView
  >('ui_projection_file_transfer', { state: memory.state, ops });
}

// ─── 6. Transport Session Status Projection Table (Windows / Mac / Android) ──

export type TransportSessionUiStatus = 'idle' | 'connecting' | 'connected' | 'error';

export interface TransportSessionStatusView {
  label: string;
  tone: UiTone;
}

export function projectTransportSessionStatusView(
  status: TransportSessionUiStatus,
): TransportSessionStatusView {
  return evalNetworkWasm<
    { status: TransportSessionUiStatus },
    TransportSessionStatusView
  >('ui_projection_transport_session_status', { status });
}

export type RuntimeSessionLifecycleState =
  | 'connected'
  | 'connecting'
  | 'reconnecting'
  | 'idle'
  | 'disconnected'
  | 'error'
  | 'closed';

interface RuntimeSessionCapabilityRow {
  readonly canSyncBufferOverTransport: boolean;
  readonly isOpenEntry: boolean;
  readonly canSendConnectedControl: boolean;
  readonly tuiConnectionState: 'connected' | 'connecting' | 'disconnected';
}


function projectSessionRuntimeCapability(
  session: { readonly state: RuntimeSessionLifecycleState } | null | undefined,
): RuntimeSessionCapabilityRow {
  return evalNetworkWasm<
    { state: RuntimeSessionLifecycleState | null },
    RuntimeSessionCapabilityRow
  >('ui_projection_session_runtime_capability', { state: session?.state ?? null });
}

export function canSessionSyncBufferOverTransport(
  session: { readonly state: RuntimeSessionLifecycleState } | null | undefined,
): boolean {
  return projectSessionRuntimeCapability(session).canSyncBufferOverTransport;
}

export function isSessionOpenRuntimeEntry(
  session: { readonly state: RuntimeSessionLifecycleState } | null | undefined,
): boolean {
  return projectSessionRuntimeCapability(session).isOpenEntry;
}

export function canSessionSendConnectedControl(
  session: { readonly state: RuntimeSessionLifecycleState } | null | undefined,
): boolean {
  return projectSessionRuntimeCapability(session).canSendConnectedControl;
}

export function projectTuiRuntimeConnectionState(
  session: { readonly state: RuntimeSessionLifecycleState } | null | undefined,
): 'connected' | 'connecting' | 'disconnected' {
  return projectSessionRuntimeCapability(session).tuiConnectionState;
}