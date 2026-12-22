// @policy-table
/**
 * Declarative table-driven UI projection layer for zterm (Mac & Android).
 *
 * Runtime truth is owned by the pure Rust circuit module
 * `zterm_network::ui_projection` through zero-import `network_wasm`; tables
 * below are declarative compatibility/audit projection data only.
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

interface OtaUiRow {
  tone: UiTone;
  action: 'check' | 'downloadAndInstall' | 'none';
  labelKind: number;
}

// @table:ui object=AppUpdateOta kind=ota_button_ui module=ui-projection-tables
export const OTA_UI_TABLE: Record<AppUpdateOtaState, OtaUiRow> = {
  IDLE: { tone: 'neutral', action: 'check', labelKind: 0 },
  CHECKING: { tone: 'info', action: 'none', labelKind: 1 },
  UP_TO_DATE: { tone: 'success', action: 'check', labelKind: 2 },
  UPDATE_AVAILABLE: { tone: 'info', action: 'downloadAndInstall', labelKind: 3 },
  DOWNLOADING: { tone: 'info', action: 'none', labelKind: 4 },
  VERIFYING_AND_EXTRACTING: { tone: 'info', action: 'none', labelKind: 5 },
  INSTALLING: { tone: 'info', action: 'none', labelKind: 6 },
  RESTARTING: { tone: 'info', action: 'none', labelKind: 7 },
  ERROR: { tone: 'danger', action: 'check', labelKind: 8 },
};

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

// @table:ui object=NetworkRoute kind=network_route_ui module=ui-projection-tables
export const NETWORK_ROUTE_UI_TABLE: Record<NetworkRouteState, { badgeLabel: string; tone: UiTone }> = {
  IDLE: { badgeLabel: '未连接', tone: 'neutral' },
  PROBING_DIRECT_FIRST: { badgeLabel: '优先直连探测中', tone: 'info' },
  CONNECTED_DIRECT: { badgeLabel: '直连 / 局域网', tone: 'success' },
  DEGRADED_OBSERVING: { badgeLabel: '链路波动观察中', tone: 'warning' },
  FALLBACK_RELAY: { badgeLabel: 'Relay 兜底（30s 自动回切）', tone: 'warning' },
  RECOVERY_PROBING: { badgeLabel: '自动回切直连中', tone: 'info' },
  POST_SWITCH_VERIFY: { badgeLabel: '切后质量验证中', tone: 'info' },
  MANUAL_LOCKED: { badgeLabel: '手动锁定通道', tone: 'neutral' },
  FAILED_EXHAUSTED: { badgeLabel: '连接失败', tone: 'danger' },
};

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

// @table:ui object=RemoteWindowStream kind=stream_lifecycle_ui module=ui-projection-tables
export const STREAM_LIFECYCLE_UI_TABLE: Record<RemoteWindowStreamState, { statusLabel: string; tone: UiTone }> = {
  IDLE: { statusLabel: '未开始串流', tone: 'neutral' },
  LOADING_TARGETS: { statusLabel: '读取可串流窗口…', tone: 'info' },
  CONNECTING: { statusLabel: '正在建立串流…', tone: 'info' },
  AWAITING_FIRST_FRAME: { statusLabel: '等待首帧画面…', tone: 'info' },
  STREAMING: { statusLabel: '串流中', tone: 'success' },
  SWITCHING_TARGET: { statusLabel: '切换窗口中…', tone: 'info' },
  STOPPING: { statusLabel: '正在停止…', tone: 'neutral' },
  CLEANUP_PENDING: { statusLabel: '等待远端释放资源…', tone: 'warning' },
  OCCUPIED: { statusLabel: '已被其他设备占用', tone: 'warning' },
  ERROR: { statusLabel: '串流异常', tone: 'danger' },
};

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

// @table:ui object=ViewportZoomPan kind=viewport_zoom_ui module=ui-projection-tables
export const VIEWPORT_ZOOM_UI_TABLE: Record<ViewportZoomPanState, { modeLabel: string }> = {
  FIT_WIDTH_CENTERED: { modeLabel: '适应（完整宽度）' },
  FILL_CONTAINER: { modeLabel: '铺满容器' },
  ZOOMED_INTERACTIVE: { modeLabel: '缩放浏览' },
  IME_LIFTED: { modeLabel: '输入法避让' },
  PIP_LOCKED: { modeLabel: '画中画锁定' },
};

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

// @table:ui object=FileTransferSession kind=file_transfer_ui module=ui-projection-tables
export const FILE_TRANSFER_UI_TABLE: Record<FileTransferState, { statusLabel: string; tone: UiTone }> = {
  IDLE: { statusLabel: '等待开始', tone: 'neutral' },
  TRANSFERRING: { statusLabel: '传输中', tone: 'info' },
  PAUSED: { statusLabel: '已暂停', tone: 'warning' },
  SAVING: { statusLabel: '落盘校验中', tone: 'info' },
  DONE: { statusLabel: '已完成', tone: 'success' },
  CANCELLED: { statusLabel: '已取消', tone: 'neutral' },
  ERROR: { statusLabel: '传输失败', tone: 'danger' },
};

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

// @table:ui object=TransportSession kind=transport_session_ui module=ui-projection-tables
export const TRANSPORT_SESSION_STATUS_UI_TABLE: Readonly<
  Record<TransportSessionUiStatus, TransportSessionStatusView>
> = {
  idle: { label: 'idle', tone: 'neutral' },
  connecting: { label: 'connecting', tone: 'info' },
  connected: { label: 'connected', tone: 'success' },
  error: { label: 'error', tone: 'danger' },
};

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

// @table:ui object=SessionRuntimeCapability kind=session_runtime_capability_ui module=ui-projection-tables
export const SESSION_RUNTIME_STATE_CAPABILITY_TABLE: Readonly<
  Record<RuntimeSessionLifecycleState, RuntimeSessionCapabilityRow>
> = Object.freeze({
  connected: {
    canSyncBufferOverTransport: true,
    isOpenEntry: true,
    canSendConnectedControl: true,
    tuiConnectionState: 'connected',
  },
  connecting: {
    canSyncBufferOverTransport: true,
    isOpenEntry: true,
    canSendConnectedControl: false,
    tuiConnectionState: 'connecting',
  },
  reconnecting: {
    canSyncBufferOverTransport: true,
    isOpenEntry: true,
    canSendConnectedControl: false,
    tuiConnectionState: 'disconnected',
  },
  idle: {
    canSyncBufferOverTransport: false,
    isOpenEntry: true,
    canSendConnectedControl: false,
    tuiConnectionState: 'disconnected',
  },
  disconnected: {
    canSyncBufferOverTransport: false,
    isOpenEntry: true,
    canSendConnectedControl: false,
    tuiConnectionState: 'disconnected',
  },
  error: {
    canSyncBufferOverTransport: false,
    isOpenEntry: true,
    canSendConnectedControl: false,
    tuiConnectionState: 'disconnected',
  },
  closed: {
    canSyncBufferOverTransport: false,
    isOpenEntry: false,
    canSendConnectedControl: false,
    tuiConnectionState: 'disconnected',
  },
});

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