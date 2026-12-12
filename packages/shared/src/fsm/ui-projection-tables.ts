/**
 * Declarative table-driven UI projection layer for zterm (Mac & Android).
 *
 * Principle: Backend / Domain owns Object -> State -> EnabledOperations.
 * Frontend NEVER writes nested state ternaries or status arrays in JSX;
 * it performs a pure O(1) table lookup: TABLE[memory.state] + isFsmOpEnabled(ops, op).
 */

import type { AppUpdateOtaMemory, AppUpdateOtaState } from './app-update-ota-fsm';
import { enabledAppUpdateOtaOperations } from './app-update-ota-fsm';
import type { EnabledFileTransferOp, FileTransferMemory, FileTransferState } from './file-transfer-fsm';
import type { EnabledRemoteWindowStreamOp, RemoteWindowStreamMemory, RemoteWindowStreamState } from './remote-window-stream-fsm';
import type { EnabledViewportZoomPanOp, ViewportZoomPanMemory, ViewportZoomPanState } from './viewport-zoom-pan-fsm';
import type { NetworkRouteMemory, NetworkRouteState } from '../remote-window/network-route-fsm';
import { isFsmOpEnabled } from './table-engine';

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
  formatLabel: (m: AppUpdateOtaMemory, progressLabel?: string) => string;
}

// @table:ui object=AppUpdateOta kind=ota_button_ui module=ui-projection-tables
const OTA_UI_TABLE: Record<AppUpdateOtaState, OtaUiRow> = {
  IDLE: {
    tone: 'neutral',
    action: 'check',
    formatLabel: (m) => (m.currentVersion ? `检查更新 v${m.currentVersion}` : '检查更新'),
  },
  CHECKING: {
    tone: 'info',
    action: 'none',
    formatLabel: () => '检查中…',
  },
  UP_TO_DATE: {
    tone: 'success',
    action: 'check',
    formatLabel: (m) => (m.currentVersion ? `✓ v${m.currentVersion} 最新` : '✓ 已是最新'),
  },
  UPDATE_AVAILABLE: {
    tone: 'info',
    action: 'downloadAndInstall',
    formatLabel: (m) => `⬆ 升级 ${m.availableVersion ?? ''}`.trim(),
  },
  DOWNLOADING: {
    tone: 'info',
    action: 'none',
    formatLabel: (m, p) => p || `下载中 ${m.downloadPercent}%`,
  },
  VERIFYING_AND_EXTRACTING: {
    tone: 'info',
    action: 'none',
    formatLabel: (_m, p) => p || '解压校验中…',
  },
  INSTALLING: {
    tone: 'info',
    action: 'none',
    formatLabel: (_m, p) => p || '安装中…',
  },
  RESTARTING: {
    tone: 'info',
    action: 'none',
    formatLabel: (_m, p) => p || '正在自动重启…',
  },
  ERROR: {
    tone: 'danger',
    action: 'check',
    formatLabel: (m) => (m.currentVersion ? `重试更新 v${m.currentVersion}` : '重试检查更新'),
  },
};

export function projectOtaButtonView(
  memory: AppUpdateOtaMemory,
  progressLabel?: string,
): OtaButtonView {
  const row = OTA_UI_TABLE[memory.state];
  const ops = enabledAppUpdateOtaOperations(memory);
  const disabled = row.action === 'none' || !isFsmOpEnabled(ops, row.action);
  return {
    label: row.formatLabel(memory, progressLabel),
    tone: row.tone,
    disabled,
    action: disabled ? 'none' : row.action,
    tooltip: memory.errorMessage || '检查并安装客户端更新',
  };
}

// ─── 2. Network Route Status Projection Table ────────────────────────────────

export interface NetworkRouteView {
  badgeLabel: string;
  tone: UiTone;
  isFallbackRelay: boolean;
}

// @table:ui object=NetworkRoute kind=network_route_ui module=ui-projection-tables
const NETWORK_ROUTE_UI_TABLE: Record<NetworkRouteState, { badgeLabel: string; tone: UiTone }> = {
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
  const row = NETWORK_ROUTE_UI_TABLE[memory.state];
  return {
    badgeLabel: row.badgeLabel,
    tone: row.tone,
    isFallbackRelay: memory.state === 'FALLBACK_RELAY',
  };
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
const STREAM_LIFECYCLE_UI_TABLE: Record<RemoteWindowStreamState, { statusLabel: string; tone: UiTone }> = {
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
  const row = STREAM_LIFECYCLE_UI_TABLE[memory.state];
  return {
    statusLabel: memory.errorMessage && (memory.state === 'ERROR' || memory.state === 'OCCUPIED')
      ? memory.errorMessage
      : row.statusLabel,
    tone: row.tone,
    showRetryButton: isFsmOpEnabled(ops, 'retry'),
    showTakeoverButton: isFsmOpEnabled(ops, 'takeover'),
    showStopButton: isFsmOpEnabled(ops, 'stopStream'),
  };
}

// ─── 4. Viewport Zoom/Pan Projection Table ───────────────────────────────────

export interface ViewportZoomView {
  modeLabel: string;
  canPan: boolean;
  canResetZoom: boolean;
  canSwitchMode: boolean;
}

// @table:ui object=ViewportZoomPan kind=viewport_zoom_ui module=ui-projection-tables
const VIEWPORT_ZOOM_UI_TABLE: Record<ViewportZoomPanState, { modeLabel: string }> = {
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
  const row = VIEWPORT_ZOOM_UI_TABLE[memory.state];
  return {
    modeLabel: row.modeLabel,
    canPan: isFsmOpEnabled(ops, 'pan'),
    canResetZoom: isFsmOpEnabled(ops, 'resetZoom'),
    canSwitchMode: isFsmOpEnabled(ops, 'switchDisplayMode'),
  };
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
const FILE_TRANSFER_UI_TABLE: Record<FileTransferState, { statusLabel: string; tone: UiTone }> = {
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
  const row = FILE_TRANSFER_UI_TABLE[memory.state];
  return {
    statusLabel: row.statusLabel,
    tone: row.tone,
    canPause: isFsmOpEnabled(ops, 'pause'),
    canResume: isFsmOpEnabled(ops, 'resume'),
    canRetry: isFsmOpEnabled(ops, 'retry'),
    canCancel: isFsmOpEnabled(ops, 'cancel'),
  };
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
  return TRANSPORT_SESSION_STATUS_UI_TABLE[status];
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

export function canSessionSyncBufferOverTransport(
  session: { readonly state: RuntimeSessionLifecycleState } | null | undefined,
): boolean {
  if (!session) return false;
  return SESSION_RUNTIME_STATE_CAPABILITY_TABLE[session.state]?.canSyncBufferOverTransport ?? false;
}

export function isSessionOpenRuntimeEntry(
  session: { readonly state: RuntimeSessionLifecycleState } | null | undefined,
): boolean {
  if (!session) return false;
  return SESSION_RUNTIME_STATE_CAPABILITY_TABLE[session.state]?.isOpenEntry ?? false;
}

export function canSessionSendConnectedControl(
  session: { readonly state: RuntimeSessionLifecycleState } | null | undefined,
): boolean {
  if (!session) return false;
  return SESSION_RUNTIME_STATE_CAPABILITY_TABLE[session.state]?.canSendConnectedControl ?? false;
}

export function projectTuiRuntimeConnectionState(
  session: { readonly state: RuntimeSessionLifecycleState } | null | undefined,
): 'connected' | 'connecting' | 'disconnected' {
  if (!session) return 'disconnected';
  return SESSION_RUNTIME_STATE_CAPABILITY_TABLE[session.state]?.tuiConnectionState ?? 'disconnected';
}
