import { memo as ReactMemo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_BRIDGE_PORT } from '../lib/mobile-config';
import { useSession } from '../contexts/SessionContext';
import { Keyboard } from '@capacitor/keyboard';
import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import type { SessionRenderBufferStore } from '../lib/session-render-buffer-store';
import type { RemoteWindowShortcutAction } from '../lib/remote-window-shortcut-actions';
import { createSessionViewportModeStore } from '../lib/session-viewport-mode-store';
import { SessionScheduleSheet } from '../components/terminal/SessionScheduleSheet';
import { AttachmentDrawer } from '../components/terminal/AttachmentDrawer';
import { ResourceBottomSheet } from '../components/terminal/ResourceBottomSheet';
import { RemoteScreenshotSheet } from '../components/terminal/RemoteScreenshotSheet';
import { TerminalHeader } from '../components/terminal/TerminalHeader';
import { AmbientButton } from '../components/ambient';
import { UNSCOPED_HOST_GROUP_KEY } from '../components/terminal/terminal-session-drawer-helpers';
import {
  resolveSessionInputEpoch,
  resolveTerminalSessionGroupActiveSessionProjection,
  resolveTerminalSessionGroupSlotIds,
  terminalPageActiveRuntimeStatusKey,
  terminalPageHeaderSessionUiKey,
  terminalPageHeaderSessionsUiKey,
  terminalPageRelayDevicesUiKey,
  terminalPageServerIdentityAliasInputsUiKey,
  terminalSessionGroupSlotIdsEqual,
  toTerminalTabChromeItem,
} from './terminal-page-helpers';
import {
  formatSessionDisplayTitle,
  resolveSessionDisplayBackend,
} from '../lib/session-open-helpers';
import {
  formatTerminalBackendSuffix,
  resolveEffectiveConnectionStatus,
  resolveTerminalQuickBarCapabilityProjection,
  TERMINAL_PORTRAIT_STAGE_TOP_OFFSET_PX,
} from './terminal-page-status-helpers';
import type {
  TerminalSessionDrawerHostSummary,
  TerminalSessionDrawerHost,
  TerminalSessionDrawerItem,
  TerminalSessionDrawerSlot,
} from '../lib/plugin-session-drawer/session-drawer-contract';
import {
  classifySessionDrawerVisibility,
  filterSessionsByDrawerVisibility,
  hideHostKey,
  hideSessionName,
  normalizeSessionDrawerFilterConfig,
  restoreAllHiddenHosts,
  restoreAllHiddenSessions,
  restoreHiddenHostKey,
  restoreHiddenSessionName,
  resolveSessionNameForVisibility,
  sessionMatchesDrawerVisibility,
  type SessionDrawerFilterConfig,
  type SessionDrawerFilterMode,
} from '../lib/plugin-session-drawer/session-drawer-visibility';
import type { ResolveFileBrowserSessionPort, TerminalFileBrowserSlot } from '../lib/plugin-file-browser/file-browser-contract';
import type {
  RemoteWindowInputContext,
  RemoteWindowVideoDebugSnapshot,
  TerminalRemoteWindowSlot,
} from '../lib/plugin-remote-window/remote-window-contract';
import { TabManagerSheet } from '../components/terminal/TabManagerSheet';
import { ZtermDialog } from '../components/terminal/ZtermDialog';
import type { TerminalQuickBarSlot } from '../lib/plugin-quickbar/quickbar-contract';
import type {
  TerminalShellUiSlot,
} from '../lib/plugin-terminal-shell/terminal-shell-contract';
import {
  resolveTerminalCtrlChord,
  resolveTerminalKeyboardInput,
} from '@zterm/shared/terminal/renderer';
import { useSessionViewportModeSnapshot } from '../lib/session-viewport-mode-store';
import { getTwoFingerWheelDebugSnapshot } from '../lib/two-finger-wheel-debug-store';
import {
  toTerminalDebugSessionProjection,
  type RemoteWindowInputDebugSnapshot,
  type TerminalDebugOverlayProps,
  type TerminalDebugOverlaySlot,
} from '../lib/plugin-debug-console/debug-console-contract';
import { useTerminalPageCopyRuntime } from './useTerminalPageCopyRuntime';
import { useZtermVerificationIntent } from '../hooks/useZtermVerificationIntent';
import { getBrowserStorage } from '../lib/browser-storage';
import { resolveTerminalFontSizePx, type TerminalFontSize, type TerminalShellSkin } from '../lib/bridge-settings';
import {
  isDagpipeNativeCapable,
  runDagpipePhase5PreviewLattice,
} from '../lib/dagpipe-native-client';
import {
  resolveEffectiveTerminalShellSkin,
  resolveNextTerminalShellBoundaryDelayMs,
  resolveTerminalRendererThemeForSkin,
} from '../lib/terminal-shell-skin';
import {
  buildServerIdentityAliasMap,
  formatServerDisplayLabel,
  resolveServerIdentity,
  type ServerIdentityInput,
} from '../lib/server-identity';
import { getRelayRtcEndpointCandidates } from '../lib/session-picker';
import { buildSessionSemanticBackendKeySuffix, buildSessionSemanticOwnerKey, buildSessionSemanticReuseKey } from '../lib/session-semantic-identity';
import { listOnlineTraversalRelayDaemonDevices } from '../lib/traversal-relay-devices';
import { ImeAnchor } from '../plugins/ImeAnchorPlugin';
import { registerClientDebugSnapshotSource } from '../lib/client-debug-snapshot';
import { runtimeDebug } from '../lib/runtime-debug';
import { DebugInput, isDebugInputSupported } from '../plugins/DebugInputPlugin';
import { useTerminalWorkspace } from '../hooks/useTerminalWorkspace';
import { normalizeTerminalCommittedText } from '../lib/terminal-input-normalization';
import {
  buildRemoteWindowBackspaceInputEvents,
  buildRemoteWindowKeyInputEventsFromSequence,
  buildRemoteWindowKeyboardInputEvents,
  buildRemoteWindowTextInputEvents,
} from '../lib/remote-window-input-mapping';
import {
  resolveTerminalLayoutProfile,
  resolveTerminalSessionGroupLayoutAxis,
  type TerminalSessionGroupLayoutMode,
} from '../lib/terminal-layout-profile';
import { resolveTerminalOrientation } from '../lib/terminal-viewport-metrics';
import {
  isKeyboardViewportAlreadyResized,
  resolveCurrentLayoutViewportHeight,
  resolveTerminalBottomChromeLiftPx,
  resolveKeyboardLiftPx,
  resolveLayoutViewportHeight,
  resolveTerminalHeaderTopInsetPx,
  resolveWindowWidth,
} from './terminal-keyboard-lift';
import {
  resolveTerminalSessionGroupSlotReplacement,
  resolveTerminalSessionGroupViewportProjection,
  type TerminalSessionGroupSlotIds,
  type TerminalSessionGroupSlotName,
} from '../lib/session-group-viewport';
import {
  JUNCTION_PREVIEW_HEADER_HEIGHT_PX,
  resolveJunctionPreviewLayout,
} from '../lib/junction-preview-layout';
import {
  clearJunctionPreviewCell,
  createEmptyJunctionPreviewLattice,
  findJunctionPreviewCellBySessionId,
  findNearestJunctionPreviewCell,
  projectJunctionPreviewLiveIds,
  readJunctionPreviewLattice,
  replaceJunctionPreviewFocusCell,
  resolveJunctionPreviewCell,
  setJunctionPreviewCell,
  writeJunctionPreviewLattice,
  type JunctionPreviewCoordinate,
  type JunctionPreviewLatticeV1,
  type JunctionPreviewTarget,
} from '../lib/junction-preview-lattice';
import {
  resolveCyclePreviewSession,
  resolvePinchVerticalCwdStep,
} from '../lib/junction-preview-navigation';
export {
  resolveTerminalSessionGroupSlotReplacement,
  resolveTerminalSessionGroupViewportSlots,
  resolveTerminalSessionGroupViewportProjection,
} from '../lib/session-group-viewport';
import {
  createRemoteScreenshotPreviewRuntime,
  persistRemoteScreenshotCaptureRuntime,
  resolveRemoteScreenshotQuickBarStatus,
  type RemoteScreenshotPreviewState,
} from '../lib/remote-screenshot-preview-runtime';
import {
  type QuickAction,
  type Host,
  type RemoteScreenshotCapture,
  type RemoteScreenshotRequestPayload,
  type RemoteScreenshotStatusPayload,
  type PasteImageStartPayload,
  type RemoteWindowInputEventPayload,
  type RemoteWindowStreamQualityRequestPayload,
  type RemoteWindowStreamQualityResultPayload,
  type RemoteWindowStreamPurpose,
  type RemoteWindowStreamTargetManifest,
  type RemoteWindowBrowserUserAgent,
  type RemoteWindowStreamTargetsResponsePayload,
  type RemoteWindowVideoProfile,
  type Session,
  type SessionDebugOverlayMetrics,
  type SessionGroupHistory,
  type SessionScheduleState,
  type ScheduleJobDraft,
  type TerminalResizeHandler,
  type TerminalShortcutAction,
  type TerminalViewportChangeHandler,
  type TerminalWidthMode,
  type TraversalRelayDeviceSnapshot,
} from '../lib/types';
import type { RemoteWindowReceiverStartResult } from '../lib/remote-window-receiver-runtime';
import type { TraversalDiagnostics } from '../lib/traversal/types';
import { resolveRemoteWindowRouteLabel } from '../components/terminal/remote-window-overlay-helpers';
import type { RemoteWindowRouteLatencyFacts } from '../components/terminal/remote-window-overlay-helpers';
import type {
  RemoteWindowControlMessage,
  RemoteWindowInputDeliveryOutcomeV1,
} from '../lib/remote-window-message-runtime';

type DrawerRemoteSessionTarget = {
  name: string;
  bridgeHost: string;
  bridgePort: number;
  daemonHostId?: string;
  relayHostId?: string;
  authToken?: string;
  relayEndpointCandidates?: SessionGroupHistory['relayEndpointCandidates'];
  transportMode?: Host['transportMode'];
  sessionNames: string[];
  terminalBackend?: Host['terminalBackend'];
  expectedSessionIdentity?: string;
};

function hasRelayDaemonCatalogProjectionTruth(device: TraversalRelayDeviceSnapshot) {
  return (device.daemon.sessions?.length || 0) > 0;
}

type RemoteWindowInputDebugSource =
  | 'overlay'
  | 'quickbar-sequence'
  | 'quickbar-draft'
  | 'ime-input'
  | 'ime-backspace'
  | 'ime-key'
  | 'debug-input';

type RemoteWindowInputDebugEvent = {
  source: RemoteWindowInputDebugSource;
  sent: boolean;
  sessionId: string | null;
  streamId: string | null;
  targetId: string | null;
  event: RemoteWindowInputEventPayload['event'];
};

function createRemoteWindowInputDebugCounts(): RemoteWindowInputDebugSnapshot['counts'] {
  return {
    focus: 0,
    pointerDown: 0,
    pointerMove: 0,
    pointerUp: 0,
    click: 0,
    scroll: 0,
    key: 0,
    text: 0,
    accepted: 0,
    error: 0,
  };
}

const PREVIEW_NEIGHBOR_DELTAS = [
  { col: -1, row: 0 },
  { col: 1, row: 0 },
  { col: 0, row: -1 },
  { col: 0, row: 1 },
] as const;

function createRemoteWindowInputDebugSnapshot(): RemoteWindowInputDebugSnapshot {
  return {
    contextActive: false,
    contextLabel: '-',
    sessionId: '-',
    streamId: '-',
    targetId: '-',
    inputRoute: '-',
    focusPolicy: '-',
    lastSource: '-',
    lastEvent: '-',
    lastSent: null,
    lastAt: null,
    lastPoint: '-',
    lastResult: '-',
    lastResultAt: null,
    counts: createRemoteWindowInputDebugCounts(),
    video: '-',
  };
}

function abbreviateRemoteWindowDebugId(value?: string | null) {
  if (!value) {
    return '-';
  }
  if (value.length <= 20) {
    return value;
  }
  return `${value.slice(0, 7)}...${value.slice(-8)}`;
}

function formatRemoteWindowInputDebugEvent(event: RemoteWindowInputEventPayload['event']) {
  switch (event.kind) {
    case 'focus':
      return 'focus';
    case 'pointer':
      return `ptr:${event.phase} #${event.pointerId} b${event.buttons}`;
    case 'click':
      return `click #${event.pointerId} ${event.button}`;
    case 'scroll':
      return `scroll ${Math.round(event.deltaX)},${Math.round(event.deltaY)}`;
    case 'gesture':
      return `gesture:${event.gesture}/${event.phase}`;
    case 'window-resize':
      return `resize ${Math.round(event.width)}x${Math.round(event.height)}`;
    case 'key': {
      const keyLabel = event.text
        ? `text:${event.text.length}`
        : `key:${event.key || event.code || '-'}`;
      return `${keyLabel}/${event.phase}`;
    }
    default:
      return 'unknown';
  }
}

function formatRemoteWindowInputDebugPoint(event: RemoteWindowInputEventPayload['event']) {
  if (event.kind === 'pointer' || event.kind === 'scroll' || event.kind === 'click') {
    return `${Math.round(event.x)},${Math.round(event.y)} n=${event.normalizedX.toFixed(2)},${event.normalizedY.toFixed(2)}`;
  }
  if (event.kind === 'gesture') {
    return `${Math.round(event.startX)},${Math.round(event.startY)} -> ${Math.round(event.x)},${Math.round(event.y)}`;
  }
  if (event.kind === 'window-resize') {
    return `${Math.round(event.width)}x${Math.round(event.height)}`;
  }
  return '-';
}

function formatRemoteWindowInputDebugAge(lastAt: number | null) {
  if (!lastAt) {
    return '-';
  }
  const ageMs = Math.max(0, Date.now() - lastAt);
  if (ageMs < 1000) {
    return `${Math.round(ageMs)}ms`;
  }
  return `${Math.round(ageMs / 1000)}s`;
}

function truncateRemoteWindowInputResult(value: string) {
  if (value.length <= 44) {
    return value;
  }
  return `${value.slice(0, 41)}...`;
}

function formatRemoteWindowVideoDebug(snapshot: RemoteWindowVideoDebugSnapshot) {
  const age = formatRemoteWindowInputDebugAge(snapshot.updatedAt);
  const error = snapshot.lastError && snapshot.lastError !== '-'
    ? ` err:${truncateRemoteWindowInputResult(snapshot.lastError)}`
    : '';
  return [
    `a${snapshot.attached ? 'Y' : 'N'}`,
    `v${snapshot.visible ? 'Y' : 'N'}`,
    `r${snapshot.readyState}`,
    `p${snapshot.paused ? 'Y' : 'N'}`,
    `${snapshot.videoWidth}x${snapshot.videoHeight}`,
    `try${snapshot.playAttempts}`,
    `ok${snapshot.playAccepted}`,
    `rej${snapshot.playRejected}`,
    snapshot.lastEvent,
    age,
  ].join(' · ') + error;
}

function incrementRemoteWindowInputDebugCounts(
  counts: RemoteWindowInputDebugSnapshot['counts'],
  event: RemoteWindowInputEventPayload['event'],
): RemoteWindowInputDebugSnapshot['counts'] {
  const next = { ...counts };
  if (event.kind === 'focus') {
    next.focus += 1;
  } else if (event.kind === 'pointer') {
    if (event.phase === 'down') {
      next.pointerDown += 1;
    } else if (event.phase === 'move') {
      next.pointerMove += 1;
    } else {
      next.pointerUp += 1;
    }
  } else if (event.kind === 'scroll') {
    next.scroll += 1;
  } else if (event.kind === 'click') {
    next.click += 1;
  } else if (event.kind === 'key') {
    next.key += 1;
    if (event.text) {
      next.text += 1;
    }
  }
  return next;
}

function projectRemoteWindowInputDebugContext(
  context: RemoteWindowInputContext | null,
): Pick<RemoteWindowInputDebugSnapshot, 'contextActive' | 'contextLabel' | 'sessionId' | 'streamId' | 'targetId' | 'inputRoute' | 'focusPolicy'> {
  if (!context) {
    return {
      contextActive: false,
      contextLabel: '-',
      sessionId: '-',
      streamId: '-',
      targetId: '-',
      inputRoute: '-',
      focusPolicy: '-',
    };
  }
  return {
    contextActive: true,
    contextLabel: `${context.targetKind}/${context.inputTargetKind}`,
    sessionId: abbreviateRemoteWindowDebugId(context.sessionId),
    streamId: abbreviateRemoteWindowDebugId(context.streamId),
    targetId: abbreviateRemoteWindowDebugId(context.targetId),
    inputRoute: context.inputRoute,
    focusPolicy: context.focusPolicy,
  };
}

type VirtualKeyboardApi = {
  overlaysContent: boolean;
  boundingRect: DOMRectReadOnly;
  addEventListener: (type: 'geometrychange', listener: EventListenerOrEventListenerObject) => void;
  removeEventListener: (type: 'geometrychange', listener: EventListenerOrEventListenerObject) => void;
};

export const NETWORK_BANNER_GRACE_MS = 10_000;

export function resolveConnectionIssueActionable(options: {
  sessionState: Session['state'] | SessionDebugOverlayMetrics['status'] | null | undefined;
  reconnectAttempt: number | null | undefined;
}) {
  return resolveConnectionIssueActionableKey(options) !== null;
}

export function resolveConnectionIssueActionableKey(options: {
  sessionState: Session['state'] | SessionDebugOverlayMetrics['status'] | null | undefined;
  reconnectAttempt: number | null | undefined;
}) {
  if (options.sessionState === 'error') {
    return 'terminal-error';
  }
  return null;
}

function logAsyncCleanupFailure(scope: string, error: unknown) {
  console.warn(`[TerminalPage] ${scope} failed:`, error);
}




export {
  resolveTerminalBottomChromeLiftPx,
  resolveKeyboardLiftPx,
  resolveLayoutViewportHeight,
  resolveTerminalHeaderTopInsetPx,
};

interface TerminalPageProps {
  appForegroundActive?: boolean;
  sessions: Session[];
  sessionGroups?: SessionGroupHistory[];
  activeSession: Session | null;
  getSessionDebugMetrics?: (sessionId: string) => SessionDebugOverlayMetrics | null;
  getSessionTraversalDiagnostics?: (sessionId: string) => TraversalDiagnostics | null;
  sessionBufferStore?: SessionRenderBufferStore | null;
  inputResetEpochBySession?: Record<string, number>;
  followResetEpoch?: number;
  onSwitchSession: (id: string) => void;
  onMoveSession: (id: string, toIndex: number) => void;
  onRenameSession: (id: string, name: string) => void;
  onCloseSession: (id: string, source?: string) => void;
  onForceRelaySession?: (id: string) => void;
  onUseAutoSession?: (id: string) => void;
  onUseWebSocketSession?: (id: string) => void;
  renderDebugConsole?: TerminalDebugOverlaySlot['render'];
  renderSessionDrawer?: TerminalSessionDrawerSlot['render'];
  renderFileBrowser?: TerminalFileBrowserSlot['render'];
  renderRemoteWindow?: TerminalRemoteWindowSlot['render'];
  openRemoteWindowInResourceDrawer?: boolean;
  renderQuickBar?: TerminalQuickBarSlot['render'];
  renderTerminalShell?: TerminalShellUiSlot['render'];
  onOpenConnections: () => void;
  onOpenQuickTabPicker: (paneId?: string, hostKey?: string, createOptions?: { sessionName?: string; cwd?: string; terminalBackend?: 'tmux' | 'herdr' }) => void;
  onOpenDrawerRemoteSession?: (target: DrawerRemoteSessionTarget, sessionName: string, options?: { activate?: boolean; navigate?: boolean }) => string | null | undefined | void;
  onRenameRemoteSession?: (sessionId: string, nextSessionName: string) => void | Promise<void>;
  onCloseDrawerRemoteSession?: (target: DrawerRemoteSessionTarget, sessionName: string) => void | Promise<void>;
  relayDevices?: TraversalRelayDeviceSnapshot[];
  serverIdentityAliasInputs?: ServerIdentityInput[];
  sessionPickerDebugMode?: string | null;
  pendingPaneAttachIntent?: { sessionIds: string[]; paneId: string; nonce: number } | null;
  onPaneAttachIntentApplied?: (intent: { sessionIds: string[]; paneId: string; nonce: number }) => void;
  pendingStreamLaunchIntent?: { nonce: number; sessionId: string; target: RemoteWindowStreamTargetManifest } | null;
  onStreamLaunchIntentConsumed?: (nonce: number) => void;
  onResize?: TerminalResizeHandler;
  onTerminalInput?: (sessionId: string, data: string) => void;
  onTerminalViewportChange?: TerminalViewportChangeHandler;
  onLiveSessionIdsChange?: (ids: string[]) => void;
  onActiveBodySubscriptionSuppressedChange?: (suppressed: boolean) => void;
  onImagePaste?: (
    sessionId: string,
    file: File,
    options?: { pasteTarget?: PasteImageStartPayload['pasteTarget']; clipboardOnly?: boolean },
  ) => Promise<void> | void;
  onFileAttach?: (
    sessionId: string,
    file: File,
    options?: { pasteTarget?: { kind: 'remote-window'; streamId: string; targetId: string } | { kind: 'downloads-reveal' } },
  ) => Promise<void> | void;
  onOpenSettings?: () => void;
  onRequestRemoteScreenshot?: (
    sessionId: string,
    onProgress?: (progress: RemoteScreenshotStatusPayload) => void,
    request?: Omit<RemoteScreenshotRequestPayload, 'requestId'>,
  ) => Promise<RemoteScreenshotCapture>;
  virtualMicSupported?: boolean;
  virtualMicActive?: boolean;
  virtualMicPending?: boolean;
  virtualMicPttActive?: boolean;
  onToggleVirtualMic?: () => void;
  onStartVirtualMicPtt?: (pttKey: import('@zterm/shared/protocol').VirtualMicPttKey) => void;
  onStopVirtualMicPtt?: () => void;
  onRequestRemoteWindowTargets?: (
    sessionId: string,
  ) => Promise<RemoteWindowStreamTargetsResponsePayload>;
  onRequestRemoteWindowStreamStart?: (
    sessionId: string,
    target: RemoteWindowStreamTargetManifest,
    streamId: string,
    options: { videoProfile: RemoteWindowVideoProfile; purpose?: RemoteWindowStreamPurpose },
  ) => Promise<RemoteWindowReceiverStartResult>;
  onUpdateRemoteWindowStreamQuality?: (
    sessionId: string,
    payload: Omit<RemoteWindowStreamQualityRequestPayload, 'requestId'>,
  ) => Promise<RemoteWindowStreamQualityResultPayload>;
  onSetRemoteWindowBrowserUserAgent?: (
    sessionId: string,
    target: RemoteWindowStreamTargetManifest,
    userAgent: RemoteWindowBrowserUserAgent,
  ) => Promise<unknown>;
  onUpdateRemoteWindowFocus?: (
    sessionId: string,
    streamId: string,
    target: RemoteWindowStreamTargetManifest,
  ) => void;
  onStopRemoteWindowStream?: (sessionId: string, streamId: string) => unknown;
  onCloseRemoteWindowStream?: (sessionId: string, streamId: string, targetId: string) => unknown;
  onSendRemoteWindowInput?: (
    sessionId: string,
    payload: Omit<RemoteWindowInputEventPayload, 'requestId'>,
  ) => void;
  onResizeRemoteWindowTarget?: (
    sessionId: string,
    payload: Omit<RemoteWindowInputEventPayload, 'requestId'>,
  ) => string;
  onRemoteWindowMessage?: (handler: (msg: RemoteWindowControlMessage) => void) => () => void;
  onRemoteWindowInputOutcome?: (
    handler: (outcome: RemoteWindowInputDeliveryOutcomeV1) => void,
  ) => () => void;
  quickActions: QuickAction[];
  shortcutActions: TerminalShortcutAction[];
  remoteWindowShortcutActions?: RemoteWindowShortcutAction[];
  onQuickActionInput?: (sequence: string, sessionId?: string) => void;
  onQuickActionsChange?: (actions: QuickAction[]) => void;
  onShortcutActionsChange?: (actions: TerminalShortcutAction[]) => void;
  onRemoteWindowShortcutActionsChange?: (actions: RemoteWindowShortcutAction[]) => void;
  sessionDraft: string;
  sessionDrafts?: Record<string, string>;
  onSessionDraftChange?: (value: string, sessionId?: string) => void;
  onSessionDraftSend?: (value: string, sessionId?: string) => void;
  scheduleState?: SessionScheduleState | null;
  getScheduleState?: (sessionId: string) => SessionScheduleState;
  onRequestScheduleList?: (sessionId: string) => void;
  onUpsertScheduleJob?: (sessionId: string, job: ScheduleJobDraft) => void;
  onDeleteScheduleJob?: (sessionId: string, jobId: string) => void;
  onToggleScheduleJob?: (sessionId: string, jobId: string, enabled: boolean) => void;
  onRunScheduleJobNow?: (sessionId: string, jobId: string) => void;
  terminalThemeId?: string;
  terminalShellSkin?: TerminalShellSkin;
  terminalFontSize?: TerminalFontSize;
  terminalWidthMode?: TerminalWidthMode;
  terminalSessionGroupLayoutMode?: TerminalSessionGroupLayoutMode;
  onTerminalWidthModeChange?: (sessionId: string, mode: TerminalWidthMode, cols?: number | null) => void;
  resolveFileBrowserSessionPort?: ResolveFileBrowserSessionPort;
  shortcutSmartSort?: boolean;
  shortcutFrequencyMap?: Record<string, number>;
  onShortcutUse?: (shortcutId: string) => void;
  sessionDrawerFilterConfig?: SessionDrawerFilterConfig;
  onSessionDrawerFilterConfigChange?: (config: SessionDrawerFilterConfig) => void;
  onAuditRemoteSessions?: (reason: 'drawer-open') => Promise<void> | void;
}

interface ScheduleComposerTarget {
  sessionId: string;
  sessionName: string;
  nonce: number;
  seedText: string;
}



function TerminalPageComponent({
  appForegroundActive = true,
  sessions,
  sessionGroups = [],
  activeSession,
  getSessionDebugMetrics,
  getSessionTraversalDiagnostics,
  sessionBufferStore = null,
  inputResetEpochBySession,
  followResetEpoch = 0,
  onSwitchSession,
  onMoveSession,
  onRenameSession,
  onRenameRemoteSession,
  onCloseSession,
  onForceRelaySession,
  onUseAutoSession,
  onUseWebSocketSession,
  renderDebugConsole,
  renderSessionDrawer,
  renderFileBrowser,
  renderRemoteWindow,
  openRemoteWindowInResourceDrawer = false,
  renderQuickBar,
  renderTerminalShell,
  onOpenConnections,
  onOpenQuickTabPicker,
  onOpenDrawerRemoteSession,
  onCloseDrawerRemoteSession,
  relayDevices = [],
  serverIdentityAliasInputs = [],
  sessionPickerDebugMode = null,
  pendingPaneAttachIntent = null,
  onPaneAttachIntentApplied,
  pendingStreamLaunchIntent = null,
  onStreamLaunchIntentConsumed,
  onResize,
  onTerminalInput,
  onTerminalViewportChange,
  onLiveSessionIdsChange,
  onActiveBodySubscriptionSuppressedChange,
  onImagePaste,
  onFileAttach,
  onOpenSettings,
  onRequestRemoteScreenshot,
  virtualMicSupported = false,
  virtualMicActive = false,
  virtualMicPending = false,
  virtualMicPttActive = false,
  onToggleVirtualMic,
  onStartVirtualMicPtt,
  onStopVirtualMicPtt,
  onRequestRemoteWindowTargets,
  onRequestRemoteWindowStreamStart,
  onUpdateRemoteWindowStreamQuality,
  onSetRemoteWindowBrowserUserAgent,
  onUpdateRemoteWindowFocus,
  onStopRemoteWindowStream,
  onCloseRemoteWindowStream,
  onSendRemoteWindowInput,
  onResizeRemoteWindowTarget,
  onRemoteWindowMessage,
  onRemoteWindowInputOutcome,
  quickActions,
  shortcutActions,
  remoteWindowShortcutActions,
  onQuickActionInput,
  onQuickActionsChange,
  onShortcutActionsChange,
  onRemoteWindowShortcutActionsChange,
  sessionDraft,
  sessionDrafts,
  onSessionDraftChange,
  onSessionDraftSend,
  scheduleState,
  getScheduleState,
  onRequestScheduleList,
  onUpsertScheduleJob,
  onDeleteScheduleJob,
  onToggleScheduleJob,
  onRunScheduleJobNow,
  terminalThemeId,
  terminalShellSkin = 'auto',
  terminalFontSize: terminalFontSizeSetting = 'minimum',
  terminalWidthMode = 'adaptive-phone',
  terminalSessionGroupLayoutMode = 'auto',
  onTerminalWidthModeChange,
  resolveFileBrowserSessionPort,
  onAuditRemoteSessions,
  shortcutSmartSort,
  shortcutFrequencyMap,
  onShortcutUse,
  sessionDrawerFilterConfig,
  onSessionDrawerFilterConfigChange,
}: TerminalPageProps) {
  const isAndroid = Capacitor.getPlatform() === 'android';
  const [terminalShellNow, setTerminalShellNow] = useState(() => new Date());
  const effectiveTerminalShellSkin = resolveEffectiveTerminalShellSkin(terminalShellSkin, terminalShellNow);
  const effectiveTerminalThemeId = resolveTerminalRendererThemeForSkin(
    terminalThemeId,
    effectiveTerminalShellSkin,
  );
  useEffect(() => {
    if (terminalShellSkin && terminalShellSkin !== 'auto') {
      return;
    }
    let boundaryTimer: number | null = null;
    const scheduleBoundary = () => {
      const now = new Date();
      setTerminalShellNow(now);
      boundaryTimer = window.setTimeout(
        scheduleBoundary,
        resolveNextTerminalShellBoundaryDelayMs(now) + 50,
      );
    };
    scheduleBoundary();
    return () => {
      if (boundaryTimer !== null) {
        window.clearTimeout(boundaryTimer);
      }
    };
  }, [terminalShellSkin]);
  const [focusNonce, setFocusNonce] = useState(0);
  const [inputIntentFollowResetEpoch, setInputIntentFollowResetEpoch] = useState(0);
  const terminalFontSize = resolveTerminalFontSizePx(terminalFontSizeSetting);
  const [terminalKeyboardRequested, setTerminalKeyboardRequested] = useState(false);
  const terminalKeyboardRequestedRef = useRef(false);
  const [androidImeVisible, setAndroidImeVisible] = useState(false);
  const [connectionIssueVisible, setConnectionIssueVisible] = useState(false);
  const [reconnectDialogVisible, setReconnectDialogVisible] = useState(false);
  const [keyboardInset, setKeyboardInset] = useState(0);
  const [quickBarHeight, setQuickBarHeight] = useState(0);
  const [quickBarCollapsed, setQuickBarCollapsed] = useState(false);
  const [quickBarEditorFocused, setQuickBarEditorFocused] = useState(false);
  const [remoteWindowInputContext, setRemoteWindowInputContext] = useState<RemoteWindowInputContext | null>(null);
  const [remoteWindowStreamInvalidation, setRemoteWindowStreamInvalidation] = useState<{
    streamId: string;
    message: string;
    nonce: number;
  } | null>(null);
  const [remoteWindowInputNotice, setRemoteWindowInputNotice] = useState<{
    tone: 'warning' | 'error';
    title: string;
    message: string;
    nonce: number;
  } | null>(null);
  const [sessionDrawerOpen, setSessionDrawerOpen] = useState(false);
  const previousSessionDrawerOpenRef = useRef(false);
  useEffect(() => {
    const wasOpen = previousSessionDrawerOpenRef.current;
    previousSessionDrawerOpenRef.current = sessionDrawerOpen;
    if (!wasOpen && sessionDrawerOpen) {
      void Promise.resolve(onAuditRemoteSessions?.('drawer-open')).catch((error) => {
        console.error('[TerminalPage] Failed to audit remote session truth on drawer open:', error);
      });
    }
  }, [onAuditRemoteSessions, sessionDrawerOpen]);
  const [drawerCloseDialog, setDrawerCloseDialog] = useState<{
    sessionId: string;
    sessionName: string;
    title: string;
    target: DrawerRemoteSessionTarget;
    busy: boolean;
  } | null>(null);
  // Render-side projection only; the source of truth for the actual backend is
  // `drawerCloseDialog.target.terminalBackend`. We keep a derived label here so
  // the confirm-close dialog can surface the right backend to the user without
  // the drawer needing to know the catalog target's backend.
  const drawerCloseDialogBackendLabel = drawerCloseDialog?.target.terminalBackend === 'herdr'
    ? 'Herdr'
    : 'tmux';
  const [terminalDialog, setTerminalDialog] = useState<{
    tone: 'info' | 'success' | 'warning' | 'error';
    title: string;
    message: string;
    detail?: string;
  } | null>(null);
  const [attachmentDrawerOpen, setAttachmentDrawerOpen] = useState(false);
  // Open the attachment drawer when the user taps an attachment notification
  // (AppContent dispatches zterm:open-attachment-drawer on tap).
  useEffect(() => {
    const onOpenAttachmentDrawer = () => setAttachmentDrawerOpen(true);
    window.addEventListener('zterm:open-attachment-drawer', onOpenAttachmentDrawer);
    return () => {
      window.removeEventListener('zterm:open-attachment-drawer', onOpenAttachmentDrawer);
    };
  }, []);
  const { getPendingAttachmentCount, getPendingAttachments, queryAttachmentHistory, fetchAttachmentAsset } = useSession();
  const initialSessionPreviewRead = useMemo(() => {
    const storage = getBrowserStorage();
    return storage
      ? readJunctionPreviewLattice(storage)
      : { status: 'empty' as const, lattice: createEmptyJunctionPreviewLattice() };
  }, []);
  const [sessionPreviewLattice, setSessionPreviewLattice] = useState<JunctionPreviewLatticeV1>(() =>
    initialSessionPreviewRead.status === 'invalid'
      ? createEmptyJunctionPreviewLattice()
      : initialSessionPreviewRead.lattice,
  );
  const [sessionPreviewOpen, setSessionPreviewOpen] = useState(false);
  const [sessionPreviewFocus, setSessionPreviewFocus] = useState<JunctionPreviewCoordinate>({ col: 0, row: 0 });
  const [sessionPreviewSideEdge, setSessionPreviewSideEdge] = useState<'left' | 'right'>('left');
  const showSessionPreviewError = useCallback((message: string, detail?: string) => {
    setTerminalDialog({
      tone: 'error',
      title: '终端预览',
      message,
      detail,
    });
  }, []);
  useEffect(() => {
    if (initialSessionPreviewRead.status === 'invalid') {
      showSessionPreviewError('预览格子存储损坏，已回退为空。');
    }
  }, [initialSessionPreviewRead.status, showSessionPreviewError]);
  const [sessionDrawerDebug, setSessionDrawerDebug] = useState({
    lastEvent: '-',
    eventSeq: 0,
    callbackSeq: 0,
    pageCallbackSeq: 0,
  });
  const [tabManagerOpen, setTabManagerOpen] = useState(false);
  const [tabManagerScopePaneId, setTabManagerScopePaneId] = useState<string | null>(null);
  const [scheduleComposerTarget, setScheduleComposerTarget] = useState<ScheduleComposerTarget | null>(null);
  const [fileTransferOpen, setFileTransferOpen] = useState(false);
  const [resourceInitialTab, setResourceInitialTab] = useState<'files' | 'web' | 'stream'>('files');
  const [fileTransferMode, setFileTransferMode] = useState<"browser" | "sync">("browser");
  const [fileTransferRemoteCwd, setFileTransferRemoteCwd] = useState('');
  const [resourceWebUrl, setResourceWebUrl] = useState('');
  const [remoteWindowQuickBarSuppressed, setRemoteWindowQuickBarSuppressed] = useState(false);
  const [remoteScreenshotPreview, setRemoteScreenshotPreview] = useState<RemoteScreenshotPreviewState | null>(null);
  const [viewportWidth, setViewportWidth] = useState(() => resolveWindowWidth());
  const [currentLayoutViewportHeight, setCurrentLayoutViewportHeight] = useState(
    () => resolveCurrentLayoutViewportHeight(),
  );
  const [headerTopInsetPx, setHeaderTopInsetPx] = useState(() => resolveTerminalHeaderTopInsetPx(isAndroid));
  const viewportMetricsFrameRef = useRef<number | null>(null);
  const [debugOverlayVisible, setDebugOverlayVisible] = useState(false);
  const [absoluteLineNumbersVisible, setAbsoluteLineNumbersVisible] = useState(false);
  const [sessionGroupSlotIds, setSessionGroupSlotIds] = useState<TerminalSessionGroupSlotIds>(() => ({
    top: null,
    center: activeSession?.id || null,
    bottom: null,
  }));
  const [sessionGroupFocusSlot, setSessionGroupFocusSlot] = useState<TerminalSessionGroupSlotName>('center');
  const sessionPreviewEntryRef = useRef<{
    activeSessionId: string | null;
    slotIds: TerminalSessionGroupSlotIds;
    focusSlot: TerminalSessionGroupSlotName;
  } | null>(null);
  const handleCancelSessionPreviewRef = useRef<(() => void) | null>(null);
  const landscape = typeof window !== 'undefined' ? resolveTerminalOrientation() === 'landscape' : false;
  const portraitSessionDrawerEnabled = !landscape;
  const sessionDrawerGestureEnabled = portraitSessionDrawerEnabled || sessionPreviewOpen;
  const sessionViewportModeStoreRef = useRef(createSessionViewportModeStore());
  const [debugOverlayPos, setDebugOverlayPos] = useState({ x: -1, y: -1 }); // -1 means use defaults
  const debugOverlayDragRef = useRef<{ startX: number; startY: number; startPosX: number; startPosY: number; dragging: boolean }>({ startX: 0, startY: 0, startPosX: 0, startPosY: 0, dragging: false });
  const connectionIssueTimerRef = useRef<number | null>(null);
  const reconnectDialogTimerRef = useRef<number | null>(null);
  const activeSessionIdRef = useRef<string | null>(activeSession?.id || null);
  const quickBarEditorFocusedRef = useRef(quickBarEditorFocused);
  const androidImeVisibleRef = useRef(false);
  const terminalInputHandlerRef = useRef<typeof onTerminalInput>(onTerminalInput);
  const remoteWindowInputContextRef = useRef<RemoteWindowInputContext | null>(null);
  const remoteWindowInputDebugRef = useRef<RemoteWindowInputDebugSnapshot>(createRemoteWindowInputDebugSnapshot());
  const appliedPaneAttachIntentNonceRef = useRef<number | null>(null);
  const pendingAndroidImeFocusTimerRef = useRef<number | null>(null);
  const androidImeFocusRouteKeyRef = useRef<string | null>(null);
  const terminalFocusRetryTimeoutsRef = useRef<number[]>([]);
  const remoteScreenshotPreviewRuntimeRef = useRef(createRemoteScreenshotPreviewRuntime());
  const stableLayoutViewportHeightRef = useRef(resolveLayoutViewportHeight());


  const captureStableLayoutViewportHeight = useCallback(() => {
    if (!isAndroid) {
      return;
    }
    const layoutHeight = resolveLayoutViewportHeight();
    if (layoutHeight > 0) {
      // Keyboard popup race on some devices can report a post-shrink layout
      // height at the time keyboardState(visible=true) arrives. Never let that
      // transient value pull the stable anchor downward during IME-active flow.
      stableLayoutViewportHeightRef.current = Math.max(
        stableLayoutViewportHeightRef.current,
        layoutHeight,
      );
    }
  }, [isAndroid]);

  useEffect(() => {
    terminalInputHandlerRef.current = onTerminalInput;
  }, [onTerminalInput]);

  useEffect(() => {
    quickBarEditorFocusedRef.current = quickBarEditorFocused;
  }, [quickBarEditorFocused]);

  useEffect(() => {
    remoteWindowInputContextRef.current = remoteWindowInputContext;
  }, [remoteWindowInputContext]);

  const recordRemoteWindowInputDebug = useCallback((debug: RemoteWindowInputDebugEvent) => {
    const context = remoteWindowInputContextRef.current;
    const contextProjection = projectRemoteWindowInputDebugContext(context);
    remoteWindowInputDebugRef.current = {
      ...remoteWindowInputDebugRef.current,
      ...contextProjection,
      sessionId: abbreviateRemoteWindowDebugId(debug.sessionId || context?.sessionId || null),
      streamId: abbreviateRemoteWindowDebugId(debug.streamId || context?.streamId || null),
      targetId: abbreviateRemoteWindowDebugId(debug.targetId || context?.targetId || null),
      lastSource: debug.source,
      lastEvent: formatRemoteWindowInputDebugEvent(debug.event),
      lastSent: debug.sent,
      lastAt: Date.now(),
      lastPoint: formatRemoteWindowInputDebugPoint(debug.event),
      counts: incrementRemoteWindowInputDebugCounts(remoteWindowInputDebugRef.current.counts, debug.event),
    };
  }, []);

  const recordRemoteWindowInputResultDebug = useCallback((msg: RemoteWindowControlMessage) => {
    if (msg.type === 'remote-window-input-ack') {
      const error = msg.control.error;
      if (error?.code === 'remote_window_input_stream_missing' && msg.payload.streamId) {
        setRemoteWindowStreamInvalidation({
          streamId: msg.payload.streamId,
          message: error.message,
          nonce: Date.now(),
        });
      }
      return;
    }
    if (msg.type === 'remote-window-error' && msg.payload.code === 'remote_window_stream_quality_missing' && msg.payload.streamId) {
      setRemoteWindowStreamInvalidation({
        streamId: msg.payload.streamId,
        message: msg.payload.message || 'remote window stream is not active',
        nonce: Date.now(),
      });
      return;
    }
    if (msg.type === 'remote-window-stream-focus-result' && msg.payload.phase === 'error' && msg.payload.code === 'remote_window_stream_missing' && msg.payload.streamId) {
      setRemoteWindowStreamInvalidation({
        streamId: msg.payload.streamId,
        message: msg.payload.message || 'remote window stream is not active',
        nonce: Date.now(),
      });
    }
  }, []);

  // Reliable delivery diagnostics consume the single client-local outcome so a retry/duplicate daemon ACK
  // cannot be double-counted, and so failures/cancels can be surfaced to the user.
  const recordRemoteWindowInputOutcome = useCallback((outcome: RemoteWindowInputDeliveryOutcomeV1) => {
    const context = remoteWindowInputContextRef.current;
    const currentCounts = remoteWindowInputDebugRef.current.counts;
    const delivered = outcome.status === 'delivered';
    const label = outcome.status === 'delivered' ? 'ACK' : outcome.status === 'cancelled' ? 'CANCEL' : 'NAK';
    remoteWindowInputDebugRef.current = {
      ...remoteWindowInputDebugRef.current,
      ...projectRemoteWindowInputDebugContext(context),
      streamId: abbreviateRemoteWindowDebugId(outcome.streamId || context?.streamId || null),
      targetId: abbreviateRemoteWindowDebugId(outcome.targetId || context?.targetId || null),
      lastResult: `${label} ${abbreviateRemoteWindowDebugId(outcome.sequence)} ${outcome.source}/${outcome.execution}${outcome.error ? ` ${outcome.error.code} ${truncateRemoteWindowInputResult(outcome.error.message)}` : ''}`,
      lastResultAt: Date.now(),
      counts: {
        ...currentCounts,
        accepted: currentCounts.accepted + (delivered ? 1 : 0),
        error: currentCounts.error + (delivered ? 0 : 1),
      },
    };
    if (outcome.status === 'delivered') {
      return;
    }
    if (context && (context.streamId !== outcome.streamId || context.targetId !== outcome.targetId)) {
      return;
    }
    if (outcome.status === 'cancelled') {
      setRemoteWindowInputNotice({
        tone: 'warning',
        title: '输入已取消',
        message: outcome.execution === 'not-dispatched'
          ? '未发送的输入已取消。'
          : '已发送的输入被取消，远端是否已执行尚未确认。',
        nonce: Date.now(),
      });
      return;
    }
    setRemoteWindowInputNotice({
      tone: 'error',
      title: '输入未送达',
      message: outcome.execution === 'not-dispatched'
        ? '远端未执行该输入。'
        : outcome.error?.message
          ? `远端是否已执行该输入尚未确认：${truncateRemoteWindowInputResult(outcome.error.message)}`
          : '远端是否已执行该输入尚未确认。',
      nonce: Date.now(),
    });
  }, []);

  const recordRemoteWindowVideoDebug = useCallback((snapshot: RemoteWindowVideoDebugSnapshot) => {
    remoteWindowInputDebugRef.current = {
      ...remoteWindowInputDebugRef.current,
      video: formatRemoteWindowVideoDebug(snapshot),
    };
  }, []);

  const getRemoteWindowInputDebug = useCallback(() => remoteWindowInputDebugRef.current, []);

  useEffect(() => {
    if (!onRemoteWindowMessage) {
      return undefined;
    }
    return onRemoteWindowMessage((msg) => {
      recordRemoteWindowInputResultDebug(msg);
    });
  }, [onRemoteWindowMessage, recordRemoteWindowInputResultDebug]);

  useEffect(() => {
    if (!onRemoteWindowInputOutcome) {
      return undefined;
    }
    return onRemoteWindowInputOutcome((outcome) => {
      recordRemoteWindowInputOutcome(outcome);
    });
  }, [onRemoteWindowInputOutcome, recordRemoteWindowInputOutcome]);

  useEffect(() => {
    if (!remoteWindowInputNotice) {
      return undefined;
    }
    const timer = window.setTimeout(() => {
      setRemoteWindowInputNotice(null);
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [remoteWindowInputNotice]);

  const rawShellHeight = resolveLayoutViewportHeight();
  const keyboardViewportAlreadyResized = isAndroid
    && keyboardInset > 0
    && isKeyboardViewportAlreadyResized(
      keyboardInset,
      stableLayoutViewportHeightRef.current,
    );
  const keyboardViewportFreezeActive = isAndroid
    && (terminalKeyboardRequested || keyboardInset > 0)
    && !keyboardViewportAlreadyResized;
  const shellHeight = keyboardViewportFreezeActive
    ? Math.max(rawShellHeight, stableLayoutViewportHeightRef.current)
    : Math.max(rawShellHeight, resolveCurrentLayoutViewportHeight());
  const sessionGroupLayoutAxis = resolveTerminalSessionGroupLayoutAxis({
    viewportWidth,
    viewportHeight: shellHeight,
    landscape,
    mode: terminalSessionGroupLayoutMode,
  });

  useEffect(() => {
    if (!isAndroid) {
      stableLayoutViewportHeightRef.current = rawShellHeight;
      return;
    }
    if (keyboardViewportFreezeActive) {
      return;
    }
    if (rawShellHeight > 0) {
      stableLayoutViewportHeightRef.current = rawShellHeight;
    }
  }, [isAndroid, keyboardViewportFreezeActive, rawShellHeight]);

  const updateTerminalKeyboardRequested = useCallback((next: boolean) => {
    terminalKeyboardRequestedRef.current = next;
    setTerminalKeyboardRequested((current) => (current === next ? current : next));
  }, []);

  const updateAndroidImeVisible = useCallback((next: boolean) => {
    androidImeVisibleRef.current = next;
    setAndroidImeVisible((current) => (current === next ? current : next));
  }, []);

  const updateKeyboardInset = useCallback((next: number) => {
    const safeNext = Math.max(0, Math.round(next || 0));
    setKeyboardInset((current) => (current === safeNext ? current : safeNext));
  }, []);

  const updateViewportMetrics = useCallback(() => {
    const nextWidth = resolveWindowWidth();
    const nextCurrentLayoutViewportHeight = resolveCurrentLayoutViewportHeight();
    const nextTopInset = resolveTerminalHeaderTopInsetPx(isAndroid);
    setViewportWidth((current) => (current === nextWidth ? current : nextWidth));
    setCurrentLayoutViewportHeight((current) => (
      current === nextCurrentLayoutViewportHeight ? current : nextCurrentLayoutViewportHeight
    ));
    setHeaderTopInsetPx((current) => (current === nextTopInset ? current : nextTopInset));
  }, [isAndroid]);

  const scheduleViewportMetricsSync = useCallback(() => {
    if (typeof window === 'undefined') {
      return;
    }
    if (viewportMetricsFrameRef.current !== null) {
      return;
    }
    viewportMetricsFrameRef.current = window.requestAnimationFrame(() => {
      viewportMetricsFrameRef.current = null;
      updateViewportMetrics();
    });
  }, [updateViewportMetrics]);

  const querySessionInput = (sessionId: string | null | undefined) => {
    if (!sessionId || typeof document === 'undefined') {
      return null;
    }
    return document.querySelector(
      `textarea[data-wterm-input="true"][data-terminal-input-session-id="${sessionId}"]`,
    ) as HTMLTextAreaElement | null;
  };

  const {
    workspace,
    splitAvailable,
    splitVisible,
    activePaneSessionId,
    currentMaxSplitCount,
    findPaneForSession,
    getPaneSessionIds,
    setSplitCount,
    assignSessionToPane,
    attachSessionsToPane,
    setActivePane,
    switchTabInPane,
  } = useTerminalWorkspace({
    sessions,
    activeSessionId: activeSession?.id || null,
    viewportWidth,
    viewportHeight: shellHeight,
    maxSplitCount: 4,
  });
  const availableSplitCount = splitAvailable
    ? Math.max(1, currentMaxSplitCount)
    : 1;
  const splitCountOptions = useMemo(
    () => (
      splitAvailable
        ? Array.from({ length: availableSplitCount }, (_, index) => index + 1)
        : []
    ),
    [availableSplitCount, splitAvailable],
  );
  const workspacePanes = splitVisible ? workspace.panes : workspace.panes.slice(0, 1);
  const paneGroups = workspacePanes.map((pane) => ({
    paneId: pane.id,
    size: pane.size,
    sessions: pane.tabs
      .map((tab) => sessions.find((session) => session.id === tab.sessionId) || null)
      .filter((session): session is Session => Boolean(session))
      .map(toTerminalTabChromeItem),
    activeSessionId: pane.tabs.find((tab) => tab.id === pane.activeTabId)?.sessionId || null,
    isActivePane: pane.id === workspace.activePaneId,
  }));
  const visiblePaneEntries = splitVisible
    ? workspacePanes.map((pane, paneIndex) => {
          const sessionId = pane.tabs.find((tab) => tab.id === pane.activeTabId)?.sessionId || null;
          const session = sessionId ? sessions.find((candidate) => candidate.id === sessionId) || null : null;
          return { pane, paneIndex, session };
        })
    : [];
  const activePaneGroup = splitVisible
    ? paneGroups.find((group) => group.paneId === workspace.activePaneId) || null
    : null;
  const interactiveSessionId = splitVisible
    ? (activePaneGroup?.activeSessionId || null)
    : (activeSession?.id || activePaneSessionId);
  const interactiveSession = interactiveSessionId
    ? sessions.find((session) => session.id === interactiveSessionId) || null
    : null;
  const uiSession = splitVisible ? interactiveSession : (interactiveSession || activeSession || null);

  const keepTerminalInputFocusedRef = useRef<() => void>(() => {});
  const handleCopyRuntimeSwitchSession = useCallback((sessionId: string) => {
    onSwitchSession?.(sessionId);
  }, [onSwitchSession]);
  const handleCopyRuntimeSetActivePane = useCallback((paneId: string) => {
    setActivePane(paneId);
  }, [setActivePane]);
  const copyRuntime = useTerminalPageCopyRuntime({
    uiSessionId: uiSession?.id || null,
    activeSessionId: activeSession?.id || null,
    splitVisible,
    findPaneForSession,
    onSwitchSession: handleCopyRuntimeSwitchSession,
    setActivePane: handleCopyRuntimeSetActivePane,
    keepTerminalInputFocused: keepTerminalInputFocusedRef.current,
    sessionBufferStore,
  });
  const {
    copySelection,
    handleLongPressCopyRow,
    handleCopySelectionStart,
    handleCopySelectionEnd,
    handleCopySelectedText,
    handleCloseCopyMenu,
    handleQuickBarToggleCopyMode,
  } = copyRuntime;
  const uiSessionId = uiSession?.id || null;
  const viewportModeSnapshot = useSessionViewportModeSnapshot(
    sessionViewportModeStoreRef.current,
    uiSessionId,
  );
  useLayoutEffect(() => {
    if (sessionPreviewOpen) {
      return;
    }
    const projection = resolveTerminalSessionGroupActiveSessionProjection({
      slots: sessionGroupSlotIds,
      sessions,
      activeSessionId: uiSessionId,
    });
    if (!projection) {
      return;
    }
    if (!terminalSessionGroupSlotIdsEqual(sessionGroupSlotIds, projection.slots)) {
      setSessionGroupSlotIds(projection.slots);
    }
    if (sessionGroupFocusSlot !== projection.focusSlot) {
      setSessionGroupFocusSlot(projection.focusSlot);
    }
  }, [sessionGroupFocusSlot, sessionGroupSlotIds, sessionPreviewOpen, sessions, uiSessionId]);

  const effectiveSessionGroupSlotIds = useMemo(() => resolveTerminalSessionGroupSlotIds({
    slots: sessionGroupSlotIds,
    sessions,
    centerSessionId: uiSessionId,
  }), [sessionGroupSlotIds, sessions, uiSessionId]);
  const sessionGroupViewportProjection = useMemo(() => resolveTerminalSessionGroupViewportProjection(
    effectiveSessionGroupSlotIds,
    sessionGroupFocusSlot,
  ), [effectiveSessionGroupSlotIds, sessionGroupFocusSlot]);
  const resolveSessionGroupSlot = useCallback((sessionId: string): TerminalSessionGroupSlotName | null => {
    if (effectiveSessionGroupSlotIds.top === sessionId) {
      return 'top';
    }
    if (effectiveSessionGroupSlotIds.center === sessionId) {
      return 'center';
    }
    if (effectiveSessionGroupSlotIds.bottom === sessionId) {
      return 'bottom';
    }
    return null;
  }, [effectiveSessionGroupSlotIds]);
  const sessionGroupViewportSlotSessions = useMemo(() => ({
    slots: {
      top: sessionGroupViewportProjection.slots.top
        ? sessions.find((session) => session.id === sessionGroupViewportProjection.slots.top) || null
        : null,
      center: sessionGroupViewportProjection.slots.center
        ? sessions.find((session) => session.id === sessionGroupViewportProjection.slots.center) || null
        : null,
      bottom: sessionGroupViewportProjection.slots.bottom
        ? sessions.find((session) => session.id === sessionGroupViewportProjection.slots.bottom) || null
        : null,
    },
    visible: sessionGroupViewportProjection.visible,
  }), [sessionGroupViewportProjection, sessions]);
  const renderedPaneSessions = useMemo(() => (
    splitVisible
      ? visiblePaneEntries
          .map((entry) => entry.session)
          .filter((session): session is Session => Boolean(session))
      : (interactiveSession ? [interactiveSession] : [])
  ), [interactiveSession, splitVisible, visiblePaneEntries]);
  const sessionPreviewLayout = useMemo(
    () => (sessionPreviewOpen
      ? resolveJunctionPreviewLayout({
        viewportWidth: Math.max(1, viewportWidth),
        viewportHeight: Math.max(
          1,
          currentLayoutViewportHeight - JUNCTION_PREVIEW_HEADER_HEIGHT_PX,
        ),
        fontSize: Math.max(1, terminalFontSize),
        focus: sessionPreviewFocus,
        sideEdge: sessionPreviewSideEdge,
      })
      : null),
    [
      currentLayoutViewportHeight,
      sessionPreviewFocus,
      sessionPreviewOpen,
      sessionPreviewSideEdge,
      terminalFontSize,
      viewportWidth,
    ],
  );
  const sessionPreviewVisibleSessions = useMemo(
    () => {
      // Live-set projection must include all 4 neighbor cells around the focus
      // so sessions assigned to the non-side edge (e.g. right side when
      // sideEdge='left') still receive live buffer while preview is open.
      const layoutCells = sessionPreviewLayout?.visibleCells || [];
      const neighborCells = sessionPreviewOpen
        ? PREVIEW_NEIGHBOR_DELTAS.map((delta) => ({
            col: sessionPreviewFocus.col + delta.col,
            row: sessionPreviewFocus.row + delta.row,
          }))
        : [];
      const seen = new Set<string>();
      return [...layoutCells, ...neighborCells]
        .filter((cell) => {
          const key = `${cell.col}:${cell.row}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        })
        .map((cell) => resolveJunctionPreviewCell(sessionPreviewLattice, cell, sessions))
        .filter((session): session is NonNullable<typeof session> => Boolean(session));
    },
    [sessionPreviewLayout, sessionPreviewLattice, sessionPreviewOpen, sessionPreviewFocus, sessions],
  );
  const sessionPreviewFocusSession = sessionPreviewOpen
    ? resolveJunctionPreviewCell(sessionPreviewLattice, sessionPreviewFocus, sessions)
    : null;
  const terminalActionSessionId = sessionPreviewOpen && sessionPreviewFocusSession
    ? sessionPreviewFocusSession.id
    : uiSessionId;
  const terminalActionSession = terminalActionSessionId
    ? sessions.find((session) => session.id === terminalActionSessionId) || null
    : null;
  useEffect(() => {
    if (!sessionPreviewOpen) {
      return;
    }
    if (sessionPreviewFocusSession) return;
    const fallbackCoordinate = findNearestJunctionPreviewCell(
      sessionPreviewLattice,
      sessionPreviewFocus,
      sessions,
    );
    const fallback = fallbackCoordinate
      ? resolveJunctionPreviewCell(sessionPreviewLattice, fallbackCoordinate, sessions)
      : null;
    if (!fallback) {
      handleCancelSessionPreviewRef.current?.();
      return;
    }
    if (fallbackCoordinate) setSessionPreviewFocus(fallbackCoordinate);
  }, [
    sessionPreviewOpen,
    sessionPreviewFocusSession,
    sessionPreviewLattice,
    sessionPreviewFocus,
  ]);
  const sessionPreviewCandidates = useMemo(
    () => sessions.filter((session) => session.state !== 'closed'),
    [sessions],
  );
  const livePaneSessionIds = useMemo(() => projectJunctionPreviewLiveIds(
    renderedPaneSessions.map((session) => session.id),
    sessionPreviewVisibleSessions.map((session) => session.id),
    sessionPreviewOpen,
  ), [renderedPaneSessions, sessionPreviewOpen, sessionPreviewVisibleSessions]);
  const livePaneSessionIdsKey = useMemo(
    () => livePaneSessionIds.join('||'),
    [livePaneSessionIds],
  );
  const headerSessionsUiKey = useMemo(() => terminalPageHeaderSessionsUiKey(sessions), [sessions]);
  const activeHeaderSessionUiKey = useMemo(() => terminalPageHeaderSessionUiKey(interactiveSession), [interactiveSession]);
  const chromeSessions = useMemo(() => sessions.map(toTerminalTabChromeItem), [headerSessionsUiKey]);
  const activeChromeSession = useMemo(() => (
    interactiveSession ? toTerminalTabChromeItem(interactiveSession) : null
  ), [activeHeaderSessionUiKey, interactiveSession]);
  const onlineRelayDaemonDevices = useMemo(
    () => listOnlineTraversalRelayDaemonDevices(relayDevices),
    [relayDevices],
  );
  const relayCatalogProjectionDevices = useMemo(
    () => onlineRelayDaemonDevices.filter(hasRelayDaemonCatalogProjectionTruth),
    [onlineRelayDaemonDevices],
  );
  const relayDeviceByDaemonHostId = useMemo(() => {
    const devices = new Map<string, TraversalRelayDeviceSnapshot>();
    for (const device of relayCatalogProjectionDevices) {
      const hostId = device.daemon.hostId.trim();
      if (hostId) {
        devices.set(hostId, device);
      }
    }
    return devices;
  }, [relayCatalogProjectionDevices]);
  const drawerServerIdentityAliases = useMemo(() => {
    const aliasInputs: ServerIdentityInput[] = [...(serverIdentityAliasInputs || [])];
    for (const device of onlineRelayDaemonDevices) {
      const daemonHostId = device.daemon.hostId.trim();
      if (!daemonHostId) {
        continue;
      }
      for (const endpoint of device.daemon.endpoints || []) {
        if (!endpoint.host?.trim() || !endpoint.port) {
          continue;
        }
        aliasInputs.push({
          bridgeHost: endpoint.host,
          bridgePort: endpoint.port,
          daemonHostId,
          connectionName: device.deviceName || daemonHostId,
        });
      }
    }
    return buildServerIdentityAliasMap(aliasInputs);
  }, [onlineRelayDaemonDevices, serverIdentityAliasInputs]);
  const onlineDrawerServerIdentityAliases = useMemo(() => {
    const aliasInputs: ServerIdentityInput[] = [];
    for (const device of onlineRelayDaemonDevices) {
      const daemonHostId = device.daemon.hostId.trim();
      if (!daemonHostId) {
        continue;
      }
      for (const endpoint of device.daemon.endpoints || []) {
        if (!endpoint.host?.trim() || !endpoint.port) {
          continue;
        }
        aliasInputs.push({
          bridgeHost: endpoint.host,
          bridgePort: endpoint.port,
          daemonHostId,
          connectionName: device.deviceName || daemonHostId,
        });
      }
    }
    return buildServerIdentityAliasMap(aliasInputs);
  }, [onlineRelayDaemonDevices]);
  const resolvedSessionDrawerFilterConfig = useMemo(
    () => normalizeSessionDrawerFilterConfig(sessionDrawerFilterConfig),
    [sessionDrawerFilterConfig],
  );
  const drawerRemoteSessions = useMemo(() => {
    const resolveDrawerIdentity = (input: ServerIdentityInput) => {
      const rawIdentity = resolveServerIdentity(input);
      const onlineIdentity = resolveServerIdentity(input, onlineDrawerServerIdentityAliases);
      if (onlineIdentity.key !== rawIdentity.key || input.daemonHostId?.trim()) {
        return onlineIdentity;
      }
      return resolveServerIdentity(input, drawerServerIdentityAliases);
    };
    const relayHostIds = new Set(
      relayCatalogProjectionDevices.map((device) => device.daemon.hostId.trim()).filter(Boolean),
    );
    const relayCatalogGroups: SessionGroupHistory[] = relayCatalogProjectionDevices.flatMap((device) => {
      const daemonHostId = device.daemon.hostId.trim();
      if (!daemonHostId) {
        return [];
      }
      const catalogSessions = device.daemon.sessions || [];
      const matchingDeviceGroups = sessionGroups.filter((group) => (
        group.daemonHostId?.trim() === daemonHostId
        || resolveDrawerIdentity(group).key === daemonHostId
        || (device.daemon.endpoints || []).some((endpoint) => (
          endpoint.host?.trim() === group.bridgeHost.trim() && endpoint.port === group.bridgePort
        ))
      ));
      const knownBackendBySessionName = new Map<string, 'tmux' | 'herdr' | 'rex'>();
      // When Relay strips `backend` (older Relay server) or `daemonHostId` differs
      // between Relay (`mac-studio`) and direct LAN (`daemon-Macstudio.local-*`),
      // infer the backend from any non-tmux group that owns the exact session name.
      const backendLookupGroups = matchingDeviceGroups.length > 0 ? matchingDeviceGroups : sessionGroups;
      for (const group of backendLookupGroups) {
        const backend = group.terminalBackend === 'herdr' || group.terminalBackend === 'rex' ? group.terminalBackend : 'tmux';
        if (backend === 'tmux') continue;
        for (const name of group.sessionNames) {
          const trimmed = name.trim();
          if (trimmed && !knownBackendBySessionName.has(trimmed)) {
            knownBackendBySessionName.set(trimmed, backend);
          }
        }
      }
      const sessionsByBackend = new Map<'tmux' | 'herdr' | 'rex', typeof catalogSessions>();
      for (const session of catalogSessions) {
        const trimmedName = session.name.trim();
        const backend = session.backend === 'herdr' || session.backend === 'rex' || session.backend === 'tmux'
          ? session.backend
          : (knownBackendBySessionName.get(trimmedName) || (trimmedName.startsWith('rex-') ? 'rex' : 'tmux'));
        const bucket = sessionsByBackend.get(backend) || [];
        bucket.push(session);
        sessionsByBackend.set(backend, bucket);
      }
      if (sessionsByBackend.size === 0) {
        sessionsByBackend.set('tmux', []);
      }
      return [...sessionsByBackend.entries()].map(([groupBackend, backendSessions]) => {
        const existingGroup = sessionGroups.find((group) => {
          if ((group.terminalBackend || 'tmux') !== groupBackend) {
            return false;
          }
          const groupDaemonId = group.daemonHostId?.trim() || '';
          if (groupDaemonId && groupDaemonId !== daemonHostId) {
            return false;
          }
          return (
            groupDaemonId === daemonHostId
            || resolveDrawerIdentity(group).key === daemonHostId
            || (device.daemon.endpoints || []).some((endpoint) => (
              endpoint.host?.trim() === group.bridgeHost.trim() && endpoint.port === group.bridgePort
            ))
            || (groupBackend !== 'tmux' && backendSessions.some((s) => group.sessionNames.includes(s.name.trim())))
          );
        });
        const directEndpoint = (device.daemon.endpoints || []).find((endpoint) => (
          existingGroup?.bridgeHost?.trim()
          && endpoint.host?.trim() === existingGroup.bridgeHost.trim()
          && endpoint.port
        )) || (device.daemon.endpoints || []).find((endpoint) => (
          endpoint.kind === 'lan' && endpoint.host?.trim() && endpoint.port
        )) || (device.daemon.endpoints || []).find((endpoint) => (
          endpoint.kind === 'tailscale' && endpoint.host?.trim() && endpoint.port
        )) || (device.daemon.endpoints || []).find((endpoint) => endpoint.host?.trim() && endpoint.port);
        const sessionNames = [...new Set(
          backendSessions.map((session) => session.name.trim()).filter(Boolean),
        )].sort((left, right) => left.localeCompare(right));
        const sessionCwdByName = Object.fromEntries([
          ...Object.entries(existingGroup?.sessionCwdByName || {}),
          ...backendSessions
            .filter((session) => session.name.trim() && session.cwd?.trim())
            .map((session) => [session.name.trim(), session.cwd!.trim()] as const),
        ].filter(([name]) => sessionNames.includes(name)));
        const sessionIdentityByName = Object.fromEntries([
          ...Object.entries(existingGroup?.sessionIdentityByName || {}),
          ...backendSessions
            .filter((session) => session.name.trim() && session.stableId?.trim())
            .map((session) => [session.name.trim(), session.stableId!.trim()] as const),
        ].filter(([name]) => sessionNames.includes(name)));
        const mergedCollabByName = Object.fromEntries([
          ...Object.entries(existingGroup?.sessionCollabByName || {}),
          ...backendSessions
            .filter((session) => session.name.trim() && session.collab?.role && session.collab?.displayName)
            .map((session) => [session.name.trim(), session.collab!] as const),
        ]);
        // A live catalog row that exists without a collab projection is
        // authoritative. Clear any stored historical role so a deregistered,
        // ambiguous, or failed-resample session stays unclassified instead of
        // resurrecting an obsolete master/worker from history.
        for (const name of sessionNames) {
          const liveSession = backendSessions.find((session) => session.name.trim() === name);
          if (liveSession && !(liveSession.collab?.role && liveSession.collab?.displayName)) {
            delete mergedCollabByName[name];
          }
        }
        const sessionCollabByName = Object.fromEntries(
          Object.entries(mergedCollabByName).filter(([name]) => sessionNames.includes(name)),
        );
        const lastOpenedSessionName = existingGroup?.lastOpenedSessionName?.trim();
        return {
          id: groupBackend === 'tmux' ? `daemon:${daemonHostId}` : `daemon:${daemonHostId}:${groupBackend}`,
          name: device.deviceName.trim() || daemonHostId,
          bridgeHost: directEndpoint?.host?.trim() || existingGroup?.bridgeHost?.trim() || '',
          bridgePort: directEndpoint?.port || existingGroup?.bridgePort || DEFAULT_BRIDGE_PORT,
          daemonHostId,
          terminalBackend: groupBackend,
          authToken: directEndpoint?.authToken || existingGroup?.authToken,
          relayEndpointCandidates: device.daemon.endpoints,
          sessionNames,
          ...(Object.keys(sessionCwdByName).length > 0 ? { sessionCwdByName } : {}),
          ...(Object.keys(sessionIdentityByName).length > 0 ? { sessionIdentityByName } : {}),
          ...(Object.keys(sessionCollabByName).length > 0 ? { sessionCollabByName } : {}),
          missingSessionNames: [],
          lastOpenedSessionName: lastOpenedSessionName && sessionNames.includes(lastOpenedSessionName)
            ? lastOpenedSessionName
            : undefined,
          lastOpenedAt: existingGroup?.lastOpenedAt || 0,
        };
      });
    });
    const relayCatalogGroupBackendKeys = new Set(
      relayCatalogGroups.map((group) => `${group.daemonHostId?.trim() || ''}::${group.terminalBackend || 'tmux'}`),
    );
    const relayCatalogSessionKeys = new Set(
      relayCatalogGroups.flatMap((group) => {
        const backend = group.terminalBackend || 'tmux';
        return group.sessionNames.map((name) => `${backend}::${name.trim()}`);
      }),
    );
    const rexSessionNamesByHost = new Map<string, Set<string>>();
    for (const group of sessionGroups) {
      if (group.terminalBackend !== 'rex') continue;
      const explicitHostId = group.daemonHostId?.trim() || '';
      const resolvedHostId = resolveDrawerIdentity(group).key;
      for (const hostKey of [explicitHostId, resolvedHostId]) {
        if (!hostKey) continue;
        let names = rexSessionNamesByHost.get(hostKey);
        if (!names) {
          names = new Set<string>();
          rexSessionNamesByHost.set(hostKey, names);
        }
        for (const name of group.sessionNames) {
          const trimmed = name.trim();
          if (trimmed) names.add(trimmed);
        }
      }
    }
    const manualHistoryGroups = sessionGroups
      .filter((group) => {
        const explicitHostId = group.daemonHostId?.trim() || '';
        const resolvedHostId = resolveDrawerIdentity(group).key;
        const groupBackend = group.terminalBackend || 'tmux';
        const coveredByRelaySessionNames = groupBackend !== 'tmux'
          && group.sessionNames.length > 0
          && group.sessionNames.every((name) => relayCatalogSessionKeys.has(`${groupBackend}::${name.trim()}`));
        return !(
          relayCatalogGroupBackendKeys.has(`${explicitHostId}::${groupBackend}`)
          || relayCatalogGroupBackendKeys.has(`${resolvedHostId}::${groupBackend}`)
          || coveredByRelaySessionNames
          || (groupBackend === 'tmux' && (relayHostIds.has(explicitHostId) || relayHostIds.has(resolvedHostId)))
        );
      })
      .map((group) => {
        if ((group.terminalBackend || 'tmux') !== 'tmux') {
          return group;
        }
        const explicitHostId = group.daemonHostId?.trim() || '';
        const resolvedHostId = resolveDrawerIdentity(group).key;
        const rexNames = rexSessionNamesByHost.get(explicitHostId) || rexSessionNamesByHost.get(resolvedHostId);
        if (!rexNames || rexNames.size === 0) {
          return group;
        }
        const filteredNames = group.sessionNames.filter(
          (name) => !(name.trim().startsWith('rex-') && rexNames.has(name.trim())),
        );
        if (filteredNames.length === group.sessionNames.length) {
          return group;
        }
        return {
          ...group,
          sessionNames: filteredNames,
        };
      })
      .filter((group) => group.sessionNames.length > 0 || (group.terminalBackend || 'tmux') !== 'tmux');
    const catalogGroups = [...relayCatalogGroups, ...manualHistoryGroups];
    const liveSessionByReuseKey = new Map<string, Session>();
    const liveSessionByDaemonSession = new Map<string, Session>();
    for (const session of sessions) {
      liveSessionByReuseKey.set(
        buildSessionSemanticReuseKey({
          daemonHostId: session.daemonHostId,
          bridgeHost: session.bridgeHost,
          bridgePort: session.bridgePort,
          sessionName: session.sessionName,
          terminalBackend: session.terminalBackend,
          expectedSessionIdentity: session.expectedSessionIdentity,
        }),
        session,
      );
      const daemonKey = session.daemonHostId?.trim() || resolveServerIdentity(session).key;
      if (daemonKey && session.sessionName.trim()) {
        liveSessionByDaemonSession.set(`${daemonKey}::${session.terminalBackend || 'tmux'}::${session.sessionName.trim()}${session.expectedSessionIdentity?.trim() ? `::identity:${session.expectedSessionIdentity}` : ''}`, session);
      }
      const rawIdentity = resolveServerIdentity(session);
      const aliasedIdentity = resolveDrawerIdentity(session);
      if (aliasedIdentity.key && aliasedIdentity.key !== rawIdentity.key) {
        liveSessionByReuseKey.set(
          buildSessionSemanticReuseKey({
            daemonHostId: aliasedIdentity.key,
            bridgeHost: session.bridgeHost,
            bridgePort: session.bridgePort,
            sessionName: session.sessionName,
            terminalBackend: session.terminalBackend,
            expectedSessionIdentity: session.expectedSessionIdentity,
          }),
          session,
        );
      }
    }
    const catalogLiveSessionIds = new Set<string>();
    const targets = new Map<string, {
      target: DrawerRemoteSessionTarget;
      sessionName: string;
    }>();
    const closeTargets = new Map<string, {
      target: DrawerRemoteSessionTarget;
      sessionName: string;
      localSessionId: string | null;
    }>();
    const rowIdByCanonicalSessionKey = new Map<string, string>();
    // 同一物理 endpoint 可能同时存在于 bridge-only 历史组和 daemon 组，
    // canonical key 会因 alias 解析不同而分叉；stable key 做第二层防重。
    const rowIdByStableSessionKey = new Map<string, string>();
    const items: TerminalSessionDrawerItem[] = [];
    for (const group of catalogGroups) {
      const groupBackend = group.terminalBackend || 'tmux';
      const explicitDaemonHostId = group.daemonHostId?.trim() || '';
      const serverIdentity = resolveDrawerIdentity(group);
      const resolvedDaemonHostId = relayDeviceByDaemonHostId.has(serverIdentity.key)
        ? serverIdentity.key
        : explicitDaemonHostId;
      const canonicalGroup = {
        ...group,
        ...(resolvedDaemonHostId ? { daemonHostId: resolvedDaemonHostId } : {}),
      };
      const ownerKey = `${buildSessionSemanticOwnerKey(canonicalGroup)}${buildSessionSemanticBackendKeySuffix(groupBackend)}`;
      for (const sessionName of group.sessionNames) {
        if (!sessionName) {
          continue;
        }
        const relayDevice = resolvedDaemonHostId ? relayDeviceByDaemonHostId.get(resolvedDaemonHostId) || null : null;
        const liveCatalogSession = relayDevice?.daemon.sessions?.find(
          (session) => (session.backend || 'tmux') === groupBackend && session.name.trim() === sessionName.trim(),
        );
        // Prefer the current catalog truth; only fall back to stored history
        // when the live catalog does not cover this session and history has not
        // been authoritatively cleared.
        const sessionCollab = liveCatalogSession?.collab
          ?? (!group.sessionCollabByNameCleared ? group.sessionCollabByName?.[sessionName] : undefined);
        const relayRtcCandidates = getRelayRtcEndpointCandidates(relayDevice?.daemon.endpoints || []);
        const useLiveDaemonTarget = Boolean(relayDevice);
        const liveDirectEndpoint = (relayDevice?.daemon.endpoints || []).find((endpoint) => (
          group.bridgeHost?.trim()
          && endpoint.host?.trim() === group.bridgeHost.trim()
          && endpoint.port
        )) || (relayDevice?.daemon.endpoints || []).find((endpoint) => (
          endpoint.kind === 'lan' && endpoint.host?.trim() && endpoint.port
        )) || (relayDevice?.daemon.endpoints || []).find((endpoint) => (
          endpoint.kind === 'tailscale' && endpoint.host?.trim() && endpoint.port
        )) || (relayDevice?.daemon.endpoints || []).find((endpoint) => endpoint.host?.trim() && endpoint.port);
        const resolvedSessionIdentity = group.sessionIdentityByName?.[sessionName]?.trim()
          || liveCatalogSession?.stableId?.trim()
          || (groupBackend === 'rex' ? sessionName.trim() : '');
        const reuseKey = buildSessionSemanticReuseKey({
          daemonHostId: resolvedDaemonHostId || group.daemonHostId,
          bridgeHost: liveDirectEndpoint?.host?.trim() || group.bridgeHost,
          bridgePort: liveDirectEndpoint?.port || group.bridgePort,
          sessionName,
          terminalBackend: groupBackend,
          expectedSessionIdentity: resolvedSessionIdentity || undefined,
        });
        const liveSession = liveSessionByReuseKey.get(reuseKey)
          || liveSessionByDaemonSession.get(`${resolvedDaemonHostId || group.daemonHostId || serverIdentity.key}::${groupBackend}::${sessionName.trim()}${resolvedSessionIdentity ? `::identity:${resolvedSessionIdentity}` : ''}`)
          || null;
        // 业务 id 保持原语义（本地已打开 → local id，未打开 → remote key）；
        // React key 稳定性改由 stableKey 承担，避免亚秒级连接状态抖动触发整列表重建。
        const id = liveSession?.id || `remote:${ownerKey}::session:${sessionName}`;
        // The catalog came from the currently online daemon. Reuse that
        // daemon's live direct endpoint for the subsequent attach; a saved
        // group endpoint may be stale or point at a different tmux server.
        const targetBridgeHost = useLiveDaemonTarget
          ? liveDirectEndpoint?.host?.trim() || liveSession?.bridgeHost?.trim() || group.bridgeHost
          : group.bridgeHost;
        const targetBridgePort = useLiveDaemonTarget
          ? liveDirectEndpoint?.port || liveSession?.bridgePort || group.bridgePort
          : group.bridgePort;
        const relayEndpointCandidates = relayDevice && relayRtcCandidates.length > 0
          ? relayDevice.daemon.endpoints || relayRtcCandidates
          : group.relayEndpointCandidates || [];
        const canonicalDaemonHostId = resolvedDaemonHostId || group.daemonHostId?.trim() || '';
        const remoteCatalogTarget = {
          name: group.name,
          bridgeHost: targetBridgeHost,
          bridgePort: targetBridgePort,
          terminalBackend: groupBackend,
          ...(resolvedSessionIdentity
            ? { expectedSessionIdentity: resolvedSessionIdentity }
            : {}),
          ...(canonicalDaemonHostId ? { daemonHostId: canonicalDaemonHostId, relayHostId: canonicalDaemonHostId } : {}),
          authToken: liveDirectEndpoint?.authToken || group.authToken,
          ...(relayEndpointCandidates?.length ? { relayEndpointCandidates } : {}),
          ...(relayDevice ? { transportMode: 'auto' as const } : {}),
          sessionNames: group.sessionNames,
        };
        const canonicalSessionRowKey = `${serverIdentity.key}${buildSessionSemanticBackendKeySuffix(groupBackend)}::session:${sessionName}${groupBackend === 'rex' && resolvedSessionIdentity ? `::identity:${resolvedSessionIdentity}` : ''}`;
        const stableKey = `catalog:${canonicalDaemonHostId || `${group.bridgeHost}:${group.bridgePort}`}${buildSessionSemanticBackendKeySuffix(groupBackend)}::session:${sessionName}${groupBackend === 'rex' && resolvedSessionIdentity ? `::identity:${resolvedSessionIdentity}` : ''}`;
        const existingRowId = rowIdByCanonicalSessionKey.get(canonicalSessionRowKey)
          || rowIdByStableSessionKey.get(stableKey);
        if (existingRowId) {
          rowIdByCanonicalSessionKey.set(canonicalSessionRowKey, existingRowId);
          rowIdByStableSessionKey.set(stableKey, existingRowId);
          const existingCloseTarget = closeTargets.get(existingRowId);
          closeTargets.set(existingRowId, {
            target: useLiveDaemonTarget ? remoteCatalogTarget : existingCloseTarget?.target || remoteCatalogTarget,
            sessionName,
            localSessionId: existingCloseTarget?.localSessionId || liveSession?.id || null,
          });
          if (!liveSession && !targets.has(existingRowId)) {
            targets.set(existingRowId, {
              target: remoteCatalogTarget,
              sessionName,
            });
          }
          if (liveSession) {
            catalogLiveSessionIds.add(liveSession.id);
          }
          continue;
        }
        rowIdByCanonicalSessionKey.set(canonicalSessionRowKey, id);
        rowIdByStableSessionKey.set(stableKey, id);
        closeTargets.set(id, {
          target: remoteCatalogTarget,
          sessionName,
          localSessionId: liveSession?.id || null,
        });
        if (liveSession) {
          catalogLiveSessionIds.add(liveSession.id);
        } else {
          targets.set(id, {
            target: remoteCatalogTarget,
            sessionName,
          });
        }
        const displayBackend = resolveSessionDisplayBackend({
          terminalBackend: liveSession?.terminalBackend || groupBackend,
          expectedSessionIdentity: liveSession?.expectedSessionIdentity || group.sessionIdentityByName?.[sessionName],
          sessionName,
        });
        const displayTitle = formatSessionDisplayTitle({
          sessionName,
          customName: liveSession?.customName,
          title: liveSession?.title,
          terminalBackend: displayBackend,
          expectedSessionIdentity: liveSession?.expectedSessionIdentity || group.sessionIdentityByName?.[sessionName],
          collab: sessionCollab,
        });
        items.push({
          id,
          // stableKey 必须不受 relay 身份归并抖动影响（daemonHostId 在 alias 间
          // 振荡会让 ownerKey/identity key 亚秒级变化 → React key 变 → 整列表重建）。
          // 用物理端点（bridgeHost:bridgePort）+ sessionName 作为纯稳定键。
          stableKey,
          title: displayTitle,
          sessionName,
          paneLabel: undefined,
          sessionGroupSlot: null,
          active: false,
          hostKey: serverIdentity.key,
          hostLabel: serverIdentity.label,
          terminalBackend: displayBackend,
          closeDisabled: displayBackend === 'rex' && !liveSession,
          cwd: group.sessionCwdByName?.[sessionName],
          ...(sessionCollab ? { collab: sessionCollab } : {}),
          subtitle: displayBackend === 'rex'
            ? `${serverIdentity.label} · rex`
            : `${serverIdentity.label} · ${sessionName}${formatTerminalBackendSuffix(displayBackend)}`,
        });
      }
    }

    // An open client session is authoritative for the current process. A
    // transiently empty remote catalog must not hide its drawer row (or the
    // rename/close actions attached to that row).
    const remoteCatalogIsEmpty = items.length === 0;
    if (remoteCatalogIsEmpty && activeSession && !catalogLiveSessionIds.has(activeSession.id)) {
      const serverIdentity = resolveDrawerIdentity(activeSession);
      const sessionName = activeSession.sessionName.trim();
      if (sessionName && activeSession.state !== 'closed') {
        const displayBackend = resolveSessionDisplayBackend(activeSession);
        items.push({
          id: activeSession.id,
          stableKey: `local:${activeSession.id}::session:${sessionName}`,
          title: formatSessionDisplayTitle({
            sessionName,
            customName: activeSession.customName,
            title: activeSession.title,
            terminalBackend: displayBackend,
            expectedSessionIdentity: activeSession.expectedSessionIdentity,
          }),
          sessionName,
          subtitle: displayBackend === 'rex'
            ? `${serverIdentity.label} · rex`
            : `${serverIdentity.label} · ${sessionName}${formatTerminalBackendSuffix(displayBackend)}`,
          paneLabel: undefined,
          sessionGroupSlot: resolveSessionGroupSlot(activeSession.id),
          active: renderedPaneSessions.some((session) => session.id === activeSession.id),
          hostKey: serverIdentity.key,
          hostLabel: serverIdentity.label,
          terminalBackend: displayBackend,
        });
      }
    }
    return {
      unfilteredItems: items,
      items: filterSessionsByDrawerVisibility(
        items,
        resolvedSessionDrawerFilterConfig,
        (item) => resolveSessionNameForVisibility(item),
        (item) => item.collab,
      ),
      unfilteredItemCount: items.length,
      targets,
      closeTargets,
      catalogLiveSessionIds,
    };
  }, [activeSession, drawerServerIdentityAliases, onlineDrawerServerIdentityAliases, relayCatalogProjectionDevices, relayDeviceByDaemonHostId, renderedPaneSessions, resolveSessionGroupSlot, resolvedSessionDrawerFilterConfig, sessionGroups, sessions]);
  const drawerHosts = useMemo<TerminalSessionDrawerHost[]>(() => {
    const hosts = new Map<string, TerminalSessionDrawerHost>();
    for (const device of relayCatalogProjectionDevices) {
      const hostKey = device.daemon.hostId.trim();
      if (!hostKey) {
        continue;
      }
      hosts.set(hostKey, {
        hostKey,
        hostLabel: formatServerDisplayLabel(device.deviceName.trim() || hostKey) || hostKey,
        connected: device.daemon.connected,
      });
    }
    for (const item of drawerRemoteSessions.items) {
      const hostKey = item.hostKey?.trim();
      if (!hostKey || hosts.has(hostKey)) {
        if (hostKey && hosts.has(hostKey)) {
          const existing = hosts.get(hostKey)!;
          hosts.set(hostKey, { ...existing, connected: true });
        }
        continue;
      }
      hosts.set(hostKey, {
        hostKey,
        hostLabel: formatServerDisplayLabel(item.hostLabel?.trim() || hostKey) || hostKey,
        connected: true,
      });
    }
    return [...hosts.values()].sort((left, right) => {
      const labelDiff = left.hostLabel.localeCompare(right.hostLabel, undefined, { sensitivity: 'base' });
      if (labelDiff !== 0) return labelDiff;
      return left.hostKey.localeCompare(right.hostKey);
    });
  }, [drawerRemoteSessions.items, relayCatalogProjectionDevices]);
  // Host-scoped pre-filter membership and removal reasons. The drawer empty
  // state reads this so a stale hidden name on one host can never describe a
  // genuinely empty or different selected host.
  const drawerHostSummaries = useMemo<TerminalSessionDrawerHostSummary[]>(() => {
    const hiddenNames = new Set(resolvedSessionDrawerFilterConfig.hiddenSessionNames);
    const mode = resolvedSessionDrawerFilterConfig.mode;
    const summaries = new Map<string, TerminalSessionDrawerHostSummary>();
    const ensure = (hostKey: string) => {
      let summary = summaries.get(hostKey);
      if (!summary) {
        summary = {
          hostKey,
          unfilteredSessionCount: 0,
          hiddenSessionCount: 0,
          roleFilteredSessionCount: 0,
        };
        summaries.set(hostKey, summary);
      }
      return summary;
    };
    for (const host of drawerHosts) {
      ensure(host.hostKey);
    }
    for (const item of drawerRemoteSessions.unfilteredItems) {
      const hostKey = item.hostKey?.trim() || UNSCOPED_HOST_GROUP_KEY;
      const summary = ensure(hostKey);
      summary.unfilteredSessionCount += 1;
      const sessionName = resolveSessionNameForVisibility(item).trim();
      if (sessionName && hiddenNames.has(sessionName)) {
        summary.hiddenSessionCount += 1;
        continue;
      }
      if (!sessionMatchesDrawerVisibility(classifySessionDrawerVisibility(item.collab), mode)) {
        summary.roleFilteredSessionCount += 1;
      }
    }
    return [...summaries.values()];
  }, [drawerHosts, drawerRemoteSessions.unfilteredItems, resolvedSessionDrawerFilterConfig]);
  const drawerNonHiddenSessions = useMemo(() => {
    const activeSessionIds = new Set(renderedPaneSessions.map((session) => session.id));

    const catalogItems = drawerRemoteSessions.unfilteredItems.map((item) => {
      const liveSession = sessions.find((session) => session.id === item.id) || null;
      if (!liveSession) {
        return item;
      }
      const resolvedSessionName = liveSession.sessionName || item.sessionName || '';
      const displayBackend = resolveSessionDisplayBackend({
        terminalBackend: liveSession.terminalBackend || item.terminalBackend,
        expectedSessionIdentity: liveSession.expectedSessionIdentity,
        sessionName: resolvedSessionName,
      });
      return {
        ...item,
        title: formatSessionDisplayTitle({
          sessionName: resolvedSessionName,
          customName: liveSession.customName,
          title: liveSession.title,
          terminalBackend: displayBackend,
          expectedSessionIdentity: liveSession.expectedSessionIdentity,
          collab: item.collab,
        }),
        sessionName: resolvedSessionName,
        subtitle: displayBackend === 'rex'
          ? `${item.hostLabel || item.hostKey || 'unknown server'} · rex`
          : `${item.hostLabel || item.hostKey || 'unknown server'} · ${liveSession.sessionName}`,
        paneLabel: undefined,
        sessionGroupSlot: resolveSessionGroupSlot(liveSession.id),
        active: activeSessionIds.has(liveSession.id),
        terminalBackend: displayBackend,
      };
    });

    const projectedItems = new Map(catalogItems.map((item) => [item.id, item]));
    if (drawerRemoteSessions.unfilteredItemCount === 0 && activeSession && activeSession.state !== 'closed') {
      const displayBackend = resolveSessionDisplayBackend(activeSession);
      projectedItems.set(activeSession.id, {
        id: activeSession.id,
        stableKey: activeSession.id,
        title: formatSessionDisplayTitle({
          sessionName: activeSession.sessionName,
          customName: activeSession.customName,
          terminalBackend: displayBackend,
          expectedSessionIdentity: activeSession.expectedSessionIdentity,
        }),
        sessionName: activeSession.sessionName,
        subtitle: displayBackend === 'rex'
          ? `${activeSession.connectionName || activeSession.hostId || 'unknown server'} · rex`
          : `${activeSession.connectionName || activeSession.hostId || 'unknown server'} · ${activeSession.sessionName}`,
        sessionGroupSlot: resolveSessionGroupSlot(activeSession.id),
        active: activeSessionIds.has(activeSession.id),
        hostKey: activeSession.hostId,
        hostLabel: activeSession.connectionName || activeSession.hostId,
        terminalBackend: displayBackend,
        ...(activeSession.expectedSessionIdentity ? { expectedSessionIdentity: activeSession.expectedSessionIdentity } : {}),
      });
    }

    return filterSessionsByDrawerVisibility(
      [...projectedItems.values()],
      {
        ...resolvedSessionDrawerFilterConfig,
        mode: 'all',
      },
      (item) => resolveSessionNameForVisibility(item),
      (item) => item.collab,
    );
  }, [activeSession, drawerRemoteSessions.unfilteredItemCount, drawerRemoteSessions.unfilteredItems, renderedPaneSessions, resolveSessionGroupSlot, resolvedSessionDrawerFilterConfig, sessions]);
  const drawerSessions = useMemo(() => (
    filterSessionsByDrawerVisibility(
      drawerNonHiddenSessions,
      resolvedSessionDrawerFilterConfig,
      (item) => resolveSessionNameForVisibility(item),
      (item) => item.collab,
    )
  ), [drawerNonHiddenSessions, resolvedSessionDrawerFilterConfig]);
  // Pre-filter session count for the drawer's "showing N / M" line and truthful
  // empty-state copy. Derived from the same catalog the drawer rows come from.
  const drawerUnfilteredSessionCount = useMemo(() => {
    const preFilterCount = drawerRemoteSessions.unfilteredItemCount;
    if (preFilterCount > 0) {
      return preFilterCount;
    }
    // The empty-catalog fallback row stands in for one live client session.
    return activeSession && activeSession.state !== 'closed' ? 1 : 0;
  }, [activeSession, drawerRemoteSessions.unfilteredItemCount]);
  // When the drawer has no remote catalog rows, fall back to a synthetic
  // host-scoped summary so the empty state still reflects the selected host.
  const drawerEffectiveHostSummaries = useMemo<TerminalSessionDrawerHostSummary[]>(() => {
    if (drawerHostSummaries.length > 0) {
      return drawerHostSummaries;
    }
    const hostSummariesFallbackSelectedHostKey = drawerHosts[0]?.hostKey || UNSCOPED_HOST_GROUP_KEY;
    // The page owns the selected-host decision through the drawer group key.
    const hostKey = hostSummariesFallbackSelectedHostKey;
    const unfiltered = drawerUnfilteredSessionCount;
    const mode = resolvedSessionDrawerFilterConfig.mode;
    const hidden = resolvedSessionDrawerFilterConfig.hiddenSessionNames.length;
    const roleFiltered = hidden > 0
      ? 0
      : (unfiltered > 0 && !sessionMatchesDrawerVisibility('unclassified', mode) ? unfiltered : 0);
    return [{
      hostKey,
      unfilteredSessionCount: unfiltered,
      hiddenSessionCount: hidden,
      roleFilteredSessionCount: roleFiltered,
    }];
  }, [
    drawerHostSummaries,
    drawerUnfilteredSessionCount,
    resolvedSessionDrawerFilterConfig,
  ]);
  useEffect(() => {
    if (!portraitSessionDrawerEnabled || sessionDrawerOpen || sessions.length > 0 || drawerHosts.length === 0) {
      return;
    }
    setSessionDrawerOpen(true);
  }, [drawerHosts.length, portraitSessionDrawerEnabled, sessionDrawerOpen, sessions.length]);
  const activeDraft = terminalActionSessionId
    ? (sessionDrafts?.[terminalActionSessionId]
      ?? (terminalActionSessionId === activeSession?.id ? sessionDraft : ''))
    : sessionDraft;
  const activeScheduleState = scheduleState || null;
  const scheduleOpen = scheduleComposerTarget !== null;
  const frozenScheduleState = scheduleComposerTarget
    ? getScheduleState?.(scheduleComposerTarget.sessionId)
      || (activeScheduleState?.sessionName === scheduleComposerTarget.sessionName ? activeScheduleState : null)
    : null;
  const activeSessionRef = useRef(activeSession);
  const sessionsRef = useRef(sessions);
  const splitVisibleRef = useRef(splitVisible);
  const activePaneIdRef = useRef<string>(workspace.activePaneId);
  const previousLivePaneSessionIdsKeyRef = useRef<string>('');
  activeSessionRef.current = activeSession;
  sessionsRef.current = sessions;
  splitVisibleRef.current = splitVisible;
  activePaneIdRef.current = workspace.activePaneId;

  useEffect(() => {
    activeSessionIdRef.current = sessionPreviewOpen
      ? terminalActionSessionId
      : (interactiveSession?.id || null);
  }, [interactiveSession?.id, sessionPreviewOpen, terminalActionSessionId]);
  const fileBrowserSessionPort = useMemo(() => (
    terminalActionSessionId && resolveFileBrowserSessionPort
      ? resolveFileBrowserSessionPort(terminalActionSessionId)
      : null
  ), [terminalActionSessionId, resolveFileBrowserSessionPort]);

  useEffect(() => {
    if (!sessionDrawerGestureEnabled && sessionDrawerOpen) {
      setSessionDrawerOpen(false);
    }
  }, [sessionDrawerGestureEnabled, sessionDrawerOpen]);

  useEffect(() => {
    setSessionDrawerOpen(false);
  }, [interactiveSession?.id]);

  useEffect(() => {
    if (!pendingPaneAttachIntent) {
      return;
    }
    if (appliedPaneAttachIntentNonceRef.current === pendingPaneAttachIntent.nonce) {
      return;
    }
    const normalizedSessionIds = [...new Set(pendingPaneAttachIntent.sessionIds.map((sessionId) => sessionId.trim()).filter(Boolean))];
    const normalizedPaneId = pendingPaneAttachIntent.paneId.trim();
    if (normalizedSessionIds.length === 0 || !normalizedPaneId) {
      console.error('[TerminalPage] Refused pane-attach intent without explicit sessionIds/paneId.', pendingPaneAttachIntent);
      appliedPaneAttachIntentNonceRef.current = pendingPaneAttachIntent.nonce;
      onPaneAttachIntentApplied?.(pendingPaneAttachIntent);
      return;
    }
    const knownSessionIds = new Set(sessions.map((session) => session.id));
    const allSessionsPresent = normalizedSessionIds.every((sessionId) => knownSessionIds.has(sessionId));
    const paneExists = workspace.panes.some((pane) => pane.id === normalizedPaneId);
    if (!paneExists) {
      console.error('[TerminalPage] Refused pane-attach intent because target pane does not exist.', {
        paneId: normalizedPaneId,
        workspacePaneIds: workspace.panes.map((pane) => pane.id),
        sessionIds: normalizedSessionIds,
      });
      appliedPaneAttachIntentNonceRef.current = pendingPaneAttachIntent.nonce;
      onPaneAttachIntentApplied?.(pendingPaneAttachIntent);
      return;
    }
    if (!allSessionsPresent) {
      return;
    }
    appliedPaneAttachIntentNonceRef.current = pendingPaneAttachIntent.nonce;
    attachSessionsToPane(normalizedSessionIds, normalizedPaneId);
    onPaneAttachIntentApplied?.(pendingPaneAttachIntent);
  }, [attachSessionsToPane, onPaneAttachIntentApplied, pendingPaneAttachIntent, sessions, workspace.panes]);

  useLayoutEffect(() => {
    if (!onLiveSessionIdsChange) {
      previousLivePaneSessionIdsKeyRef.current = livePaneSessionIdsKey;
      return;
    }
    if (previousLivePaneSessionIdsKeyRef.current === livePaneSessionIdsKey) {
      return;
    }
    previousLivePaneSessionIdsKeyRef.current = livePaneSessionIdsKey;
    onLiveSessionIdsChange(livePaneSessionIds);
  }, [livePaneSessionIds, livePaneSessionIdsKey, onLiveSessionIdsChange]);

  useEffect(() => {
    return () => {
      previousLivePaneSessionIdsKeyRef.current = '';
      onLiveSessionIdsChange?.([]);
    };
  }, [onLiveSessionIdsChange]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const visualViewport = window.visualViewport;
    const handleOrientationChange = () => {
      // Android reports the old layout metrics for one frame after rotation.
      // Re-read after the next frame so the shell never keeps the old height.
      scheduleViewportMetricsSync();
      window.requestAnimationFrame(scheduleViewportMetricsSync);
    };

    updateViewportMetrics();
    window.addEventListener('resize', scheduleViewportMetricsSync);
    window.addEventListener('zterm-safe-area-change', scheduleViewportMetricsSync);
    window.addEventListener('orientationchange', handleOrientationChange);
    visualViewport?.addEventListener('resize', scheduleViewportMetricsSync);
    if (!isAndroid) {
      visualViewport?.addEventListener('scroll', scheduleViewportMetricsSync);
    }
    return () => {
      window.removeEventListener('resize', scheduleViewportMetricsSync);
      window.removeEventListener('zterm-safe-area-change', scheduleViewportMetricsSync);
      window.removeEventListener('orientationchange', handleOrientationChange);
      visualViewport?.removeEventListener('resize', scheduleViewportMetricsSync);
      if (!isAndroid) {
        visualViewport?.removeEventListener('scroll', scheduleViewportMetricsSync);
      }
      if (viewportMetricsFrameRef.current !== null) {
        window.cancelAnimationFrame(viewportMetricsFrameRef.current);
        viewportMetricsFrameRef.current = null;
      }
    };
  }, [isAndroid, scheduleViewportMetricsSync, updateViewportMetrics]);

  const focusTerminalInput = useCallback(() => {
    setFocusNonce((value) => value + 1);

    const input = querySessionInput(terminalActionSessionId);
    if (!input) {
      return;
    }

    input.focus({ preventScroll: true });
    const end = input.value.length;
    input.setSelectionRange(end, end);
  }, [terminalActionSessionId]);

  const alignActiveTerminalToFollowForInput = useCallback(() => {
    if (!terminalActionSessionId) {
      return;
    }
    setInputIntentFollowResetEpoch((value) => value + 1);
  }, [terminalActionSessionId]);
  const alignActiveTerminalToFollowForInputRef = useRef(alignActiveTerminalToFollowForInput);

  useEffect(() => {
    alignActiveTerminalToFollowForInputRef.current = alignActiveTerminalToFollowForInput;
  }, [alignActiveTerminalToFollowForInput]);

  const clearPendingAndroidImeFocus = useCallback(() => {
    if (pendingAndroidImeFocusTimerRef.current === null) {
      return;
    }
    window.clearTimeout(pendingAndroidImeFocusTimerRef.current);
    pendingAndroidImeFocusTimerRef.current = null;
  }, []);

  const clearTerminalFocusRetries = useCallback(() => {
    if (terminalFocusRetryTimeoutsRef.current.length === 0) {
      return;
    }
    terminalFocusRetryTimeoutsRef.current.forEach((timerId) => {
      window.clearTimeout(timerId);
    });
    terminalFocusRetryTimeoutsRef.current = [];
  }, []);

  const scheduleTerminalFocusRetries = useCallback((options?: {
    delaysMs?: number[];
    includeKeyboardShow?: boolean;
  }) => {
    const delaysMs = options?.delaysMs || [0, 32, 120];
    const includeKeyboardShow = Boolean(options?.includeKeyboardShow);
    clearTerminalFocusRetries();
    terminalFocusRetryTimeoutsRef.current = delaysMs.map((delayMs) => window.setTimeout(() => {
      focusTerminalInput();
      if (includeKeyboardShow) {
        void Keyboard.show().catch((error) => {
          logAsyncCleanupFailure(`Keyboard.show retry(${delayMs}ms)`, error);
        });
      }
    }, delayMs));
  }, [clearTerminalFocusRetries, focusTerminalInput]);

  const setAndroidEditorActive = useCallback((active: boolean) => {
    if (!isAndroid) {
      return;
    }
    void ImeAnchor.setEditorActive({ active }).catch((error) => {
      console.warn(`[TerminalPage] ImeAnchor.setEditorActive(${active ? 'true' : 'false'}) failed:`, error);
    });
  }, [isAndroid]);

  const requestAndroidImeFocus = useCallback((options?: { force?: boolean; delayMs?: number }) => {
    if (!isAndroid || quickBarEditorFocusedRef.current) {
      return;
    }
    captureStableLayoutViewportHeight();
    const routeKey = terminalActionSessionId || '__no-session__';
    if (!options?.force && androidImeFocusRouteKeyRef.current === routeKey) {
      return;
    }
    androidImeFocusRouteKeyRef.current = routeKey;
    clearPendingAndroidImeFocus();
    const delayMs = Math.max(0, Math.round(options?.delayMs || 0));
    pendingAndroidImeFocusTimerRef.current = window.setTimeout(() => {
      pendingAndroidImeFocusTimerRef.current = null;
      if (quickBarEditorFocusedRef.current) {
        return;
      }
      if (typeof document !== 'undefined') {
        const activeElement = document.activeElement;
        if (activeElement instanceof HTMLElement) {
          activeElement.blur();
        }
      }
      void ImeAnchor.show().catch((error) => {
        console.warn('[TerminalPage] ImeAnchor.show() failed:', error);
      });
    }, delayMs);
  }, [captureStableLayoutViewportHeight, clearPendingAndroidImeFocus, isAndroid, terminalActionSessionId]);

  const keepTerminalInputFocused = useCallback(() => {
    if (quickBarEditorFocused) {
      clearTerminalFocusRetries();
      return;
    }

    if (isAndroid) {
      return;
    }

    scheduleTerminalFocusRetries();
  }, [clearTerminalFocusRetries, isAndroid, quickBarEditorFocused, scheduleTerminalFocusRetries]);

  useEffect(() => {
    keepTerminalInputFocusedRef.current = keepTerminalInputFocused;
  }, [keepTerminalInputFocused]);

  const closeRemoteScreenshotPreview = useCallback(() => {
    setRemoteScreenshotPreview(remoteScreenshotPreviewRuntimeRef.current.closePreview());
  }, []);

  useEffect(() => () => {
    remoteScreenshotPreviewRuntimeRef.current.dispose();
  }, []);

  const handleRequestRemoteScreenshot = useCallback(async () => {
    const targetSessionId = terminalActionSessionId;
    if (!targetSessionId || !onRequestRemoteScreenshot) {
      setTerminalDialog({
        tone: 'warning',
        title: '无法截图',
        message: '当前没有可用的目标 session',
      });
      return;
    }

    const started = remoteScreenshotPreviewRuntimeRef.current.beginRequest();
    const requestEpoch = started.requestEpoch;
    setRemoteScreenshotPreview(started.state);

    try {
      const capture = await onRequestRemoteScreenshot(targetSessionId, (progress) => {
        setRemoteScreenshotPreview((current) => (
          remoteScreenshotPreviewRuntimeRef.current.applyProgress(current, requestEpoch, progress)
        ));
      });

      if (!remoteScreenshotPreviewRuntimeRef.current.isRequestCurrent(requestEpoch)) {
        return;
      }
      setRemoteScreenshotPreview((current) => (
        remoteScreenshotPreviewRuntimeRef.current.markTransferComplete(current, requestEpoch, capture)
      ));
      setRemoteScreenshotPreview((current) => (
        remoteScreenshotPreviewRuntimeRef.current.completeCapture(current, requestEpoch, capture)
      ));
    } catch (error) {
      if (!remoteScreenshotPreviewRuntimeRef.current.isRequestCurrent(requestEpoch)) {
        return;
      }
      setRemoteScreenshotPreview((current) => (
        remoteScreenshotPreviewRuntimeRef.current.failCapture(current, requestEpoch, error)
      ));
    }
  }, [onRequestRemoteScreenshot, terminalActionSessionId]);

  const handleRequestRemoteWindowScreenshot = useCallback(async (
    sessionId: string,
    target: RemoteWindowStreamTargetManifest,
    options?: { persist?: boolean },
  ) => {
    if (!onRequestRemoteScreenshot) {
      throw new Error('当前没有可用的截图通道');
    }
    const capture = await onRequestRemoteScreenshot(sessionId, undefined, {
      target: {
        kind: 'remote-window',
        target,
      },
    });
    if (options?.persist === false) {
      return {
        fileName: capture.fileName,
        savedPath: '',
        dataUrl: `data:${capture.mimeType || 'image/png'};base64,${capture.dataBase64}`,
      };
    }
    const savedPath = await persistRemoteScreenshotCaptureRuntime({
      fileName: capture.fileName,
      dataBase64: capture.dataBase64,
      directory: Directory.ExternalStorage,
      mkdir: Filesystem.mkdir,
      writeFile: Filesystem.writeFile,
    });
    return {
      fileName: capture.fileName,
      savedPath,
      dataUrl: `data:${capture.mimeType || 'image/png'};base64,${capture.dataBase64}`,
    };
  }, [onRequestRemoteScreenshot]);

  const handleQuickBarMeasuredHeightChange = useCallback((height: number) => {
    runtimeDebug('terminal.quickbar.measure', {
      measuredHeight: height,
      keyboardInset,
      timestamp: Date.now(),
    });
    setQuickBarHeight(Math.max(0, height));
  }, [keyboardInset]);

  const emitRemoteWindowInputEvents = useCallback((
    events: Array<RemoteWindowInputEventPayload['event']>,
    source: Exclude<RemoteWindowInputDebugSource, 'overlay'>,
  ) => {
    const context = remoteWindowInputContextRef.current;
    if (!context) {
      return false;
    }
    runtimeDebug('desktop.remote_window_stream.input.route', {
      source,
      sessionId: context.sessionId,
      streamId: context.streamId,
      targetId: context.targetId,
      targetKind: context.targetKind,
      inputTargetKind: context.inputTargetKind,
      inputRoute: context.inputRoute,
      focusPolicy: context.focusPolicy,
      eventCount: events.length,
    });
    if (events.length === 0) {
      return true;
    }
    const recordDebug = (event: RemoteWindowInputEventPayload['event'], sent: boolean) => {
      recordRemoteWindowInputDebug({
        source,
        sent,
        sessionId: context.sessionId,
        streamId: context.streamId,
        targetId: context.targetId,
        event,
      });
    };
    if (!onSendRemoteWindowInput) {
      events.forEach((event) => {
        recordDebug(event, false);
      });
      return true;
    }
    events.forEach((event) => {
      onSendRemoteWindowInput(context.sessionId, {
        streamId: context.streamId,
        targetId: context.targetId,
        event,
      });
      recordDebug(event, true);
    });
    return true;
  }, [onSendRemoteWindowInput, recordRemoteWindowInputDebug]);

  const handleQuickBarImagePaste = useCallback((
    sessionId: string,
    file: File,
    pasteOptions?: { clipboardOnly?: boolean },
  ) => {
    const context = remoteWindowInputContextRef.current;
    const pasteTarget = context?.streamId && context.targetId
      ? {
          kind: 'remote-window' as const,
          streamId: context.streamId,
          targetId: context.targetId,
          pasteShortcut: context.pasteShortcut ?? ('cmd+v' as const),
        }
      : undefined;
    if (pasteOptions?.clipboardOnly) {
      return onImagePaste?.(sessionId, file, {
        clipboardOnly: true,
        ...(pasteTarget ? { pasteTarget } : {}),
      });
    }
    if (pasteTarget) {
      return onImagePaste?.(sessionId, file, { pasteTarget });
    }
    return onImagePaste?.(sessionId, file);
  }, [onImagePaste]);

  const handleQuickBarFileAttach = useCallback((
    sessionId: string,
    file: File,
    options?: { pasteTarget?: { kind: 'remote-window'; streamId: string; targetId: string } | { kind: 'downloads-reveal' } },
  ) => {
    if (options?.pasteTarget) {
      return onFileAttach?.(sessionId, file, { pasteTarget: options.pasteTarget });
    }
    const context = remoteWindowInputContextRef.current;
    if (context?.streamId && context.targetId) {
      return onFileAttach?.(sessionId, file, {
        pasteTarget: {
          kind: 'remote-window',
          streamId: context.streamId,
          targetId: context.targetId,
        },
      });
    }
    return onFileAttach?.(sessionId, file);
  }, [onFileAttach]);

  const handleQuickBarSendSequence = useCallback((sequence: string) => {
    const context = remoteWindowInputContextRef.current;
    if (context && sequence === '\x16' && context.pasteShortcut === 'ctrl+v') {
      if (emitRemoteWindowInputEvents(
        [
          { kind: 'key', phase: 'down', key: 'v', code: 'KeyV', ctrlKey: true },
          { kind: 'key', phase: 'up', key: 'v', code: 'KeyV', ctrlKey: true },
        ],
        'quickbar-sequence',
      )) {
        return;
      }
    }
    if (emitRemoteWindowInputEvents(
      buildRemoteWindowKeyInputEventsFromSequence(sequence),
      'quickbar-sequence',
    )) {
      return;
    }
    onQuickActionInput?.(sequence, terminalActionSessionId || undefined);
    if (terminalKeyboardRequested) {
      keepTerminalInputFocused();
    }
  }, [emitRemoteWindowInputEvents, keepTerminalInputFocused, onQuickActionInput, terminalActionSessionId, terminalKeyboardRequested]);

  const handleQuickBarRemoteKeyboardInput = useCallback((input: {
    key: string;
    code: string;
    metaKey?: boolean;
    ctrlKey?: boolean;
    altKey?: boolean;
    shiftKey?: boolean;
  }) => {
    emitRemoteWindowInputEvents(buildRemoteWindowKeyboardInputEvents(input), 'quickbar-sequence');
  }, [emitRemoteWindowInputEvents]);

  const handleQuickBarSessionDraftChange = useCallback((value: string) => {
    onSessionDraftChange?.(value, terminalActionSessionId || undefined);
  }, [onSessionDraftChange, terminalActionSessionId]);

  const handleQuickBarSessionDraftSend = useCallback((value: string) => {
    if (emitRemoteWindowInputEvents(
      buildRemoteWindowKeyInputEventsFromSequence(value),
      'quickbar-draft',
    )) {
      return;
    }
    onSessionDraftSend?.(value, terminalActionSessionId || undefined);
    if (terminalKeyboardRequested) {
      keepTerminalInputFocused();
    }
  }, [emitRemoteWindowInputEvents, keepTerminalInputFocused, onSessionDraftSend, terminalActionSessionId, terminalKeyboardRequested]);

  const handleQuickBarOpenScheduleComposer = useCallback((text: string) => {
    const targetSessionId = terminalActionSessionId;
    if (!targetSessionId) {
      return;
    }
    const targetSession = sessionsRef.current.find((session) => session.id === targetSessionId);
    if (!targetSession) {
      return;
    }
    onRequestScheduleList?.(targetSessionId);
    setScheduleComposerTarget({
      sessionId: targetSession.id,
      sessionName: targetSession.sessionName,
      nonce: Date.now(),
      seedText: text,
    });
  }, [onRequestScheduleList, terminalActionSessionId]);

  const handleQuickBarOpenFileTransfer = useCallback((mode: "browser" | "sync" = "browser", remoteCwd = '') => {
    setResourceInitialTab('files');
    setFileTransferMode(mode);
    setFileTransferRemoteCwd(remoteCwd);
    setFileTransferOpen(true);
  }, []);

  const handleVerificationIntent = useCallback((target: { remotePath: string }) => {
    handleQuickBarOpenFileTransfer('browser', target.remotePath || '/tmp');
  }, [handleQuickBarOpenFileTransfer]);
  useZtermVerificationIntent(handleVerificationIntent);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ mode?: 'browser' | 'sync'; remoteCwd?: string }>).detail;
      if (!detail) return;
      handleQuickBarOpenFileTransfer(detail.mode ?? 'browser', detail.remoteCwd ?? '');
    };
    window.addEventListener('zterm:open-file-transfer', handler);
    return () => window.removeEventListener('zterm:open-file-transfer', handler);
  }, [handleQuickBarOpenFileTransfer]);

  useEffect(() => {
    window.dispatchEvent(new CustomEvent('zterm:terminal-page-visible'));
    return () => {
      window.dispatchEvent(new CustomEvent('zterm:terminal-page-closed'));
    };
  }, []);

  const handleOpenResourceDrawer = useCallback((tab: 'web' | 'stream') => {
    setResourceInitialTab(tab);
    setFileTransferOpen(true);
  }, []);

  const handleQuickBarToggleDebugOverlay = useCallback(() => {
    setDebugOverlayVisible((v) => !v);
  }, []);

  const handleQuickBarToggleAbsoluteLineNumbers = useCallback(() => {
    setAbsoluteLineNumbersVisible((v) => !v);
  }, []);
  const handleQuickBarRequestRemoteScreenshot = useCallback(() => {
    void handleRequestRemoteScreenshot();
  }, [handleRequestRemoteScreenshot]);

  const handleActiveTerminalActivateInput = useCallback(() => {
    alignActiveTerminalToFollowForInput();
  }, [alignActiveTerminalToFollowForInput]);

  const handleSwipeTab = useCallback((sessionId: string, direction: 'previous' | 'next') => {
    if (sessionDrawerGestureEnabled && direction === 'previous') {
      setSessionDrawerDebug((current) => ({
        ...current,
        lastEvent: 'page:drawer-open',
        eventSeq: current.eventSeq + 1,
      }));
      setSessionDrawerOpen(true);
      return;
    }
    const currentSplitVisible = splitVisibleRef.current;
    const currentSessions = sessionsRef.current;
    const currentActivePaneId = activePaneIdRef.current;
    const paneScopedSessions = currentSplitVisible
      ? getPaneSessionIds(currentActivePaneId)
          .map((paneSessionId) => currentSessions.find((session) => session.id === paneSessionId) || null)
          .filter((session): session is Session => Boolean(session))
      : currentSessions;
    const currentIndex = paneScopedSessions.findIndex((session) => session.id === sessionId);
    if (currentIndex < 0) {
      return;
    }
    const targetIndex = direction === 'previous' ? currentIndex - 1 : currentIndex + 1;
    const targetSession = paneScopedSessions[targetIndex] || null;
    if (!targetSession || targetSession.id === sessionId) {
      return;
    }
    const targetPane = currentSplitVisible ? findPaneForSession(targetSession.id) : null;
    if (currentSplitVisible && targetPane) {
      switchTabInPane(targetPane.id, `tab-${targetSession.id}`);
    }
    onSwitchSession(targetSession.id);
  }, [findPaneForSession, getPaneSessionIds, onSwitchSession, sessionDrawerGestureEnabled, switchTabInPane]);

  const handleSaveRemoteScreenshot = useCallback(async () => {
    if (
      !remoteScreenshotPreview?.previewDataUrl
      || !remoteScreenshotPreview.rawDataBase64
      || remoteScreenshotPreview.phase !== 'preview-ready'
    ) {
      return;
    }

    setRemoteScreenshotPreview((current) => remoteScreenshotPreviewRuntimeRef.current.beginSave(current));
    try {
      const savedPath = await persistRemoteScreenshotCaptureRuntime({
        fileName: remoteScreenshotPreview.fileName,
        dataBase64: remoteScreenshotPreview.rawDataBase64,
        directory: Directory.ExternalStorage,
        mkdir: Filesystem.mkdir,
        writeFile: Filesystem.writeFile,
      });
      closeRemoteScreenshotPreview();
      setTerminalDialog({
        tone: 'success',
        title: '截图已保存',
        message: `已保存到 ${savedPath}`,
      });
    } catch (error) {
      setRemoteScreenshotPreview((current) => remoteScreenshotPreviewRuntimeRef.current.restorePreviewReady(current));
      setTerminalDialog({
        tone: 'error',
        title: '保存失败',
        message: error instanceof Error ? error.message : '保存远程截图失败',
      });
    }
  }, [closeRemoteScreenshotPreview, remoteScreenshotPreview]);

  const handleToggleKeyboard = useCallback(async () => {
    if (quickBarEditorFocused && typeof document !== 'undefined') {
      const activeElement = document.activeElement;
      if (activeElement instanceof HTMLElement) {
        activeElement.blur();
      }
      quickBarEditorFocusedRef.current = false;
      setQuickBarEditorFocused(false);
      if (isAndroid) {
        setAndroidEditorActive(false);
      }
    }

    const keyboardVisible = keyboardInset > 0;
    let androidKeyboardVisible = androidImeVisibleRef.current;
    if (isAndroid) {
      try {
        const state = await ImeAnchor.getState();
        androidKeyboardVisible = Boolean((state as { keyboardVisible?: unknown }).keyboardVisible);
        updateAndroidImeVisible(androidKeyboardVisible);
        const stateKeyboardHeight = Number((state as { keyboardHeight?: unknown }).keyboardHeight || 0);
        if (Number.isFinite(stateKeyboardHeight)) {
          updateKeyboardInset(stateKeyboardHeight);
        }
      } catch (error) {
        console.warn('[TerminalPage] ImeAnchor.getState() failed:', error);
      }
    }
    const shouldHideKeyboard = isAndroid ? androidKeyboardVisible : terminalKeyboardRequested || keyboardVisible;
    if (shouldHideKeyboard) {
      updateTerminalKeyboardRequested(false);
      clearPendingAndroidImeFocus();
      clearTerminalFocusRetries();
      androidImeFocusRouteKeyRef.current = null;
      if (isAndroid) {
        try {
          await ImeAnchor.hide();
          updateAndroidImeVisible(false);
        } catch (error) {
          console.warn('[TerminalPage] ImeAnchor.hide() failed:', error);
        }
      } else {
        try {
          await Keyboard.hide();
        } catch (error) {
          console.warn('[TerminalPage] Keyboard.hide() failed:', error);
        }
      }
      const input = querySessionInput(terminalActionSessionId);
      input?.blur();
      return;
    }

    updateTerminalKeyboardRequested(true);
    alignActiveTerminalToFollowForInput();
    if (isAndroid) {
      requestAndroidImeFocus({ force: true, delayMs: 48 });
      return;
    }

    focusTerminalInput();
    try {
      void Keyboard.show();
    } catch (error) {
      console.warn('[TerminalPage] Keyboard.show() failed:', error);
    }

    scheduleTerminalFocusRetries({ delaysMs: [32, 120], includeKeyboardShow: true });
  }, [alignActiveTerminalToFollowForInput, clearPendingAndroidImeFocus, clearTerminalFocusRetries, focusTerminalInput, isAndroid, keyboardInset, quickBarEditorFocused, requestAndroidImeFocus, scheduleTerminalFocusRetries, setAndroidEditorActive, terminalActionSessionId, terminalKeyboardRequested, updateAndroidImeVisible, updateKeyboardInset]);

  const handleRemoteWindowRequestKeyboard = useCallback(() => {
    if (quickBarEditorFocusedRef.current && typeof document !== 'undefined') {
      const activeElement = document.activeElement;
      if (activeElement instanceof HTMLElement) {
        activeElement.blur();
      }
      quickBarEditorFocusedRef.current = false;
      setQuickBarEditorFocused(false);
      if (isAndroid) {
        setAndroidEditorActive(false);
      }
    }

    updateTerminalKeyboardRequested(true);
    if (isAndroid) {
      requestAndroidImeFocus({ force: true, delayMs: 48 });
      return;
    }

    focusTerminalInput();
    try {
      void Keyboard.show();
    } catch (error) {
      console.warn('[TerminalPage] Keyboard.show() failed for remote window:', error);
    }
    scheduleTerminalFocusRetries({ delaysMs: [32, 120], includeKeyboardShow: true });
  }, [
    focusTerminalInput,
    isAndroid,
    requestAndroidImeFocus,
    scheduleTerminalFocusRetries,
    setAndroidEditorActive,
    updateTerminalKeyboardRequested,
  ]);

  const hideTerminalInputForRemoteWindow = useCallback(() => {
    if (quickBarEditorFocusedRef.current && typeof document !== 'undefined') {
      const activeElement = document.activeElement;
      if (activeElement instanceof HTMLElement) {
        activeElement.blur();
      }
      quickBarEditorFocusedRef.current = false;
      setQuickBarEditorFocused(false);
      if (isAndroid) {
        setAndroidEditorActive(false);
      }
    }

    updateTerminalKeyboardRequested(false);
    clearPendingAndroidImeFocus();
    clearTerminalFocusRetries();
    androidImeFocusRouteKeyRef.current = null;
    const input = querySessionInput(terminalActionSessionId);
    input?.blur();

    if (isAndroid) {
      void ImeAnchor.hide()
        .then(() => {
          updateAndroidImeVisible(false);
          updateKeyboardInset(0);
        })
        .catch((error) => {
          console.warn('[TerminalPage] ImeAnchor.hide() failed while opening remote window:', error);
        });
      return;
    }

    void Keyboard.hide()
      .then(() => updateKeyboardInset(0))
      .catch((error) => {
        console.warn('[TerminalPage] Keyboard.hide() failed while opening remote window:', error);
      });
  }, [clearPendingAndroidImeFocus, clearTerminalFocusRetries, isAndroid, setAndroidEditorActive, uiSessionId, updateAndroidImeVisible, updateKeyboardInset, updateTerminalKeyboardRequested]);

  const launchedDirectStreamRef = useRef(false);
  useEffect(() => {
    if (pendingStreamLaunchIntent) {
      launchedDirectStreamRef.current = true;
    }
  }, [pendingStreamLaunchIntent]);

  const handleRemoteWindowOverlayOpenStateChange = useCallback((open: boolean) => {
    setRemoteWindowQuickBarSuppressed(open);
    if (open) {
      hideTerminalInputForRemoteWindow();
    }
  }, [hideTerminalInputForRemoteWindow]);

  const handleRemoteWindowExplicitClose = useCallback(() => {
    if (launchedDirectStreamRef.current) {
      launchedDirectStreamRef.current = false;
      onOpenConnections?.();
    }
  }, [onOpenConnections]);

  const handleRemoteWindowBodySubscriptionSuppressedChange = useCallback((suppressed: boolean) => {
    onActiveBodySubscriptionSuppressedChange?.(suppressed);
  }, [onActiveBodySubscriptionSuppressedChange]);

  const handleRemoteWindowInputContextChange = useCallback((context: RemoteWindowInputContext | null) => {
    remoteWindowInputContextRef.current = context;
    remoteWindowInputDebugRef.current = {
      ...remoteWindowInputDebugRef.current,
      ...projectRemoteWindowInputDebugContext(context),
    };
    setRemoteWindowInputContext(context);
  }, []);

  const handleTerminalFocusOwnerActivate = useCallback(() => {
    remoteWindowInputContextRef.current = null;
    remoteWindowInputDebugRef.current = {
      ...remoteWindowInputDebugRef.current,
      ...projectRemoteWindowInputDebugContext(null),
    };
    setRemoteWindowInputContext(null);
  }, []);

  useEffect(() => () => {
    onActiveBodySubscriptionSuppressedChange?.(false);
  }, [onActiveBodySubscriptionSuppressedChange]);

  const handleQuickBarEditorDomFocusChange = useCallback((active: boolean) => {
    quickBarEditorFocusedRef.current = active;
    setQuickBarEditorFocused(active);
    setAndroidEditorActive(active);

    if (active) {
      clearTerminalFocusRetries();
      androidImeFocusRouteKeyRef.current = null;
    }
    if (active || !isAndroid) {
      return;
    }
  }, [clearTerminalFocusRetries, isAndroid, setAndroidEditorActive]);

  const uiSessionMetrics = uiSession ? getSessionDebugMetrics?.(uiSession.id) || null : null;
  // A-2: the route label and the network round trip come from the traversal
  // owner. When the transport is not resolved yet the value stays null, so the
  // status line keeps its stage wording instead of inventing numbers. Frame
  // latency is not measured on this path yet and stays null on purpose.
  const uiSessionTraversal = uiSession ? getSessionTraversalDiagnostics?.(uiSession.id) || null : null;
  const uiSessionRouteLatencyFacts: RemoteWindowRouteLatencyFacts | null = uiSessionTraversal
    ? {
        routeLabel: resolveRemoteWindowRouteLabel(uiSessionTraversal.resolvedPath),
        networkRttMs: uiSessionTraversal.selectedIcePair?.roundTripTimeMs ?? null,
        frameLatencyMs: null,
      }
    : null;
  const uiSessionEffectiveStatus = uiSession
    ? resolveEffectiveConnectionStatus(uiSession, uiSessionMetrics)
    : null;
  const connectionIssueActionableKey = resolveConnectionIssueActionableKey({
    sessionState: uiSessionEffectiveStatus,
    reconnectAttempt: uiSession?.reconnectAttempt,
  });

  useEffect(() => {
    if (!connectionIssueActionableKey) {
      if (connectionIssueTimerRef.current !== null) {
        window.clearTimeout(connectionIssueTimerRef.current);
        connectionIssueTimerRef.current = null;
      }
      setConnectionIssueVisible(false);
      return;
    }

    if (connectionIssueVisible || connectionIssueTimerRef.current !== null) {
      return;
    }

    connectionIssueTimerRef.current = window.setTimeout(() => {
      connectionIssueTimerRef.current = null;
      setConnectionIssueVisible(true);
    }, NETWORK_BANNER_GRACE_MS);

    return () => {
      if (connectionIssueTimerRef.current !== null) {
        window.clearTimeout(connectionIssueTimerRef.current);
        connectionIssueTimerRef.current = null;
      }
    };
  }, [connectionIssueActionableKey, connectionIssueVisible]);

  const reconnectDialogPending = uiSessionEffectiveStatus === 'reconnecting'
    || uiSessionEffectiveStatus === 'error'
    || uiSessionEffectiveStatus === 'closed';

  useEffect(() => {
    if (!reconnectDialogPending) {
      if (reconnectDialogTimerRef.current !== null) {
        window.clearTimeout(reconnectDialogTimerRef.current);
        reconnectDialogTimerRef.current = null;
      }
      setReconnectDialogVisible(false);
      return;
    }

    if (reconnectDialogVisible || reconnectDialogTimerRef.current !== null) {
      return;
    }

    reconnectDialogTimerRef.current = window.setTimeout(() => {
      reconnectDialogTimerRef.current = null;
      setReconnectDialogVisible(true);
    }, NETWORK_BANNER_GRACE_MS);

    return () => {
      if (reconnectDialogTimerRef.current !== null) {
        window.clearTimeout(reconnectDialogTimerRef.current);
        reconnectDialogTimerRef.current = null;
      }
    };
  }, [reconnectDialogPending, reconnectDialogVisible]);

  useEffect(() => {
    updateTerminalKeyboardRequested(false);
    setQuickBarEditorFocused(false);
    if (isAndroid) {
      return;
    }
    clearPendingAndroidImeFocus();
    clearTerminalFocusRetries();

    const input = querySessionInput(terminalActionSessionId);
    input?.blur();
  }, [clearPendingAndroidImeFocus, clearTerminalFocusRetries, isAndroid, terminalActionSessionId, updateTerminalKeyboardRequested]);

  useEffect(() => {
    if (!isAndroid) {
      return;
    }

    let disposed = false;
    let inputListener: { remove: () => Promise<void> } | null = null;
    let backspaceListener: { remove: () => Promise<void> } | null = null;
    let keyListener: { remove: () => Promise<void> } | null = null;
    let keyboardStateListener: { remove: () => Promise<void> } | null = null;
    let debugInputListener: { remove: () => Promise<void> } | null = null;

    const emitToActiveSession = (
      data: string,
      source: 'ime-input' | 'ime-backspace' | 'ime-key' | 'debug-input',
      capture?: {
        sessionId?: string | null;
        splitVisible?: boolean;
        activePaneId?: string | null;
        quickBarEditorFocused?: boolean;
      },
    ) => {
      const sessionId = capture?.sessionId !== undefined ? capture.sessionId : activeSessionIdRef.current;
      const quickBarEditorFocused = capture?.quickBarEditorFocused !== undefined ? capture.quickBarEditorFocused : quickBarEditorFocusedRef.current;
      const splitVisibleAtEmit = capture?.splitVisible !== undefined ? capture.splitVisible : splitVisibleRef.current;
      const activePaneIdAtEmit = capture?.activePaneId !== undefined ? capture.activePaneId : activePaneIdRef.current;
      runtimeDebug(`terminal.${source}.received`, {
        sessionId,
        size: data.length,
        splitVisible: splitVisibleAtEmit,
        activePaneId: activePaneIdAtEmit,
        quickBarEditorFocused,
      });
      if (!sessionId) {
        runtimeDebug(`terminal.${source}.drop`, {
          why: 'missing-active-session',
          size: data.length,
          splitVisible: splitVisibleAtEmit,
          activePaneId: activePaneIdAtEmit,
        });
        return;
      }
      if (!data) {
        runtimeDebug(`terminal.${source}.drop`, {
          why: 'empty-input',
          sessionId,
          splitVisible: splitVisibleAtEmit,
          activePaneId: activePaneIdAtEmit,
        });
        return;
      }
      if (quickBarEditorFocused) {
        runtimeDebug(`terminal.${source}.drop`, {
          why: 'quick-editor-focused',
          sessionId,
          size: data.length,
          splitVisible: splitVisibleAtEmit,
          activePaneId: activePaneIdAtEmit,
        });
        return;
      }
      runtimeDebug(`terminal.${source}.emit`, {
        sessionId,
        size: data.length,
        splitVisible: splitVisibleAtEmit,
        activePaneId: activePaneIdAtEmit,
      });
      terminalInputHandlerRef.current?.(sessionId, data);
    };

    const attachListeners = async () => {
      try {
        inputListener = await ImeAnchor.addListener('input', (event) => {
          const rawText = event.text || '';
          const dispatched = emitRemoteWindowInputEvents(
            buildRemoteWindowTextInputEvents(rawText),
            'ime-input',
          );
          if (dispatched) {
            return;
          }
          const text = normalizeTerminalCommittedText(rawText);
          if (!text) {
            return;
          }
          // 2026-08-09 BUG #4 fix: short input (≤16 chars) stays synchronous to preserve
          // existing IME semantics; long input (>16 chars, voice commit) defers into a
          // microtask so back-to-back IME input events don't synchronously chain into
          // ws.send() on the main thread. Synchronous chain blocks rendering and lets the
          // daemon's stale inbound 10s timeout detach the transport.
          if (text.length <= 16) {
            emitToActiveSession(text, 'ime-input');
            return;
          }
          // Capture session routing at event time so a mid-microtask session switch
          // does not re-route this keystroke.
          const sessionIdAtEmit = activeSessionIdRef.current;
          const splitVisibleAtEmit = splitVisibleRef.current;
          const activePaneIdAtEmit = activePaneIdRef.current;
          const quickBarFocusedAtEmit = quickBarEditorFocusedRef.current;
          queueMicrotask(() => {
            if (disposed) {
              return;
            }
            emitToActiveSession(text, 'ime-input', {
              sessionId: sessionIdAtEmit,
              splitVisible: splitVisibleAtEmit,
              activePaneId: activePaneIdAtEmit,
              quickBarEditorFocused: quickBarFocusedAtEmit,
            });
          });
        });
        if (disposed) {
          void inputListener.remove().catch((error) => {
            logAsyncCleanupFailure('ImeAnchor input listener remove after dispose', error);
          });
          inputListener = null;
          return;
        }
        backspaceListener = await ImeAnchor.addListener('backspace', (event) => {
          const count = Math.max(1, Math.round(event.count || 1));
          if (emitRemoteWindowInputEvents(
            buildRemoteWindowBackspaceInputEvents(count),
            'ime-backspace',
          )) {
            return;
          }
          emitToActiveSession('\x7f'.repeat(count), 'ime-backspace');
        });
        if (disposed) {
          void backspaceListener.remove().catch((error) => {
            logAsyncCleanupFailure('ImeAnchor backspace listener remove after dispose', error);
          });
          backspaceListener = null;
          return;
        }
        keyListener = await ImeAnchor.addListener('key', (event) => {
          if (disposed) return;
          const sessionId = activeSessionIdRef.current;
          if (!sessionId || quickBarEditorFocusedRef.current) {
            return;
          }
          if (remoteWindowInputContextRef.current) {
            emitRemoteWindowInputEvents(
              buildRemoteWindowKeyboardInputEvents({
                key: event.key || '',
                code: event.code || '',
                ctrlKey: Boolean(event.ctrlKey),
                altKey: Boolean(event.altKey),
                metaKey: Boolean(event.metaKey),
                shiftKey: Boolean(event.shiftKey),
              }),
              'ime-key',
            );
            return;
          }
          const keyboardEvent = new KeyboardEvent('keydown', {
            key: event.key || '',
            code: event.code || '',
            ctrlKey: Boolean(event.ctrlKey),
            altKey: Boolean(event.altKey),
            metaKey: Boolean(event.metaKey),
            shiftKey: Boolean(event.shiftKey),
            bubbles: true,
            cancelable: true,
          });
          if (keyboardEvent.metaKey) {
            return;
          }
          const ctrlChord = resolveTerminalCtrlChord(keyboardEvent);
          if (ctrlChord) {
            emitToActiveSession(ctrlChord, 'ime-key');
            return;
          }
          const cursorKeysApp = Boolean(
            sessionBufferStore?.getSnapshot(sessionId).buffer.cursorKeysApp,
          );
          const keyboardInput = resolveTerminalKeyboardInput(
            keyboardEvent,
            cursorKeysApp,
          );
          if (keyboardInput) {
            emitToActiveSession(keyboardInput, 'ime-key');
          }
        });
        if (disposed) {
          void keyListener.remove().catch((error) => {
            logAsyncCleanupFailure('ImeAnchor key listener remove after dispose', error);
          });
          keyListener = null;
          return;
        }
        keyboardStateListener = await ImeAnchor.addListener('keyboardState', (event) => {
          const visible = Boolean(event.visible);
          const height = Math.max(0, Math.round(event.height || 0));
          // Keep stable layout height anchored before IME show, and refresh once
          // after hide so future popup anchor remains accurate per-device.
          if (visible && isAndroid) {
            captureStableLayoutViewportHeight();
          }
          updateKeyboardInset(height);
          updateAndroidImeVisible(visible);
          if (visible && isAndroid && terminalKeyboardRequestedRef.current && !quickBarEditorFocusedRef.current) {
            alignActiveTerminalToFollowForInputRef.current();
          }
          if (!quickBarEditorFocusedRef.current) {
            updateTerminalKeyboardRequested(visible);
          }
          if (!visible && isAndroid) {
            window.setTimeout(() => {
              captureStableLayoutViewportHeight();
            }, 0);
          }
        });
        if (disposed) {
          void keyboardStateListener.remove().catch((error) => {
            logAsyncCleanupFailure('ImeAnchor keyboardState listener remove after dispose', error);
          });
          keyboardStateListener = null;
          return;
        }
        if (isDebugInputSupported()) {
          debugInputListener = await DebugInput.addListener('debug-input', (event) => {
            const payload = `${event.text || ''}${event.newline || ''}`;
            if (emitRemoteWindowInputEvents(
              buildRemoteWindowTextInputEvents(normalizeTerminalCommittedText(payload)),
              'debug-input',
            )) {
              return;
            }
            emitToActiveSession(payload, 'debug-input');
          });
          if (disposed) {
            void debugInputListener.remove().catch((error) => {
              logAsyncCleanupFailure('DebugInput listener remove after dispose', error);
            });
            debugInputListener = null;
          }
        }
      } catch (error) {
        console.warn('[TerminalPage] Failed to attach ImeAnchor listeners:', error);
      }
    };

    void attachListeners();

    return () => {
      disposed = true;
      if (inputListener) {
        void inputListener.remove().catch((error) => {
          logAsyncCleanupFailure('ImeAnchor input listener remove', error);
        });
      }
      if (backspaceListener) {
        void backspaceListener.remove().catch((error) => {
          logAsyncCleanupFailure('ImeAnchor backspace listener remove', error);
        });
      }
      if (keyListener) {
        void keyListener.remove().catch((error) => {
          logAsyncCleanupFailure('ImeAnchor key listener remove', error);
        });
      }
      if (keyboardStateListener) {
        void keyboardStateListener.remove().catch((error) => {
          logAsyncCleanupFailure('ImeAnchor keyboardState listener remove', error);
        });
      }
      if (debugInputListener) {
        void debugInputListener.remove().catch((error) => {
          logAsyncCleanupFailure('DebugInput listener remove', error);
        });
      }
    };
  }, [captureStableLayoutViewportHeight, emitRemoteWindowInputEvents, isAndroid]);

  useEffect(() => {
    if (!isAndroid || !quickBarEditorFocused) {
      return;
    }

    updateTerminalKeyboardRequested(false);
    clearPendingAndroidImeFocus();
    void ImeAnchor.blur().catch((error) => {
      console.warn('[TerminalPage] ImeAnchor.blur() failed:', error);
    });
  }, [
    clearPendingAndroidImeFocus,
    isAndroid,
    quickBarEditorFocused,
  ]);

  useEffect(() => () => {
    clearPendingAndroidImeFocus();
    clearTerminalFocusRetries();
  }, [clearPendingAndroidImeFocus, clearTerminalFocusRetries]);

  useEffect(() => {
    let disposed = false;
    let hideTimer: number | null = null;

    const cancelPendingHide = () => {
      if (hideTimer !== null) {
        window.clearTimeout(hideTimer);
        hideTimer = null;
      }
    };

    if (!Capacitor.isNativePlatform()) {
      return;
    }

    const showListenerPromise = Keyboard.addListener('keyboardDidShow', (info) => {
      if (!disposed) {
        cancelPendingHide();
        updateKeyboardInset(info.keyboardHeight || 0);
        if (isAndroid) {
          updateAndroidImeVisible(true);
        }
        if (isAndroid && !quickBarEditorFocusedRef.current) {
          updateTerminalKeyboardRequested(true);
        }
      }
    });
    const hideListenerPromise = Keyboard.addListener('keyboardDidHide', () => {
      if (!disposed) {
        if (isAndroid) {
          // Debounce hide on Android to survive fold/unfold display-change
          // transitions that fire keyboardDidHide then keyboardDidShow in rapid succession.
          cancelPendingHide();
          hideTimer = window.setTimeout(() => {
            hideTimer = null;
            if (!disposed) {
              updateTerminalKeyboardRequested(false);
              updateAndroidImeVisible(false);
              updateKeyboardInset(0);
            }
          }, 400);
        } else {
          updateTerminalKeyboardRequested(false);
          updateKeyboardInset(0);
        }
      }
    });

    return () => {
      disposed = true;
      cancelPendingHide();
      void showListenerPromise
        .then((listener) => listener.remove())
        .catch((error) => {
          logAsyncCleanupFailure('keyboardDidShow listener remove', error);
        });
      void hideListenerPromise
        .then((listener) => listener.remove())
        .catch((error) => {
          logAsyncCleanupFailure('keyboardDidHide listener remove', error);
        });
    };
  }, [isAndroid, updateAndroidImeVisible, updateKeyboardInset, updateTerminalKeyboardRequested]);

  useEffect(() => {
    if (typeof navigator === 'undefined') {
      return;
    }

    const virtualKeyboard = (navigator as Navigator & { virtualKeyboard?: VirtualKeyboardApi }).virtualKeyboard;
    if (!virtualKeyboard) {
      return;
    }

    virtualKeyboard.overlaysContent = true;
    const syncKeyboardInset = () => {
      const nextInset = Math.max(0, Math.round(virtualKeyboard.boundingRect?.height || 0));
      updateKeyboardInset(nextInset);
    };

    syncKeyboardInset();
    virtualKeyboard.addEventListener('geometrychange', syncKeyboardInset);
    return () => {
      virtualKeyboard.removeEventListener('geometrychange', syncKeyboardInset);
    };
  }, [updateKeyboardInset]);

  const layoutProfile = useMemo(() => resolveTerminalLayoutProfile({
    splitVisible,
    topInsetPx: headerTopInsetPx,
    landscape,
  }), [headerTopInsetPx, landscape, splitVisible]);
  const effectiveKeyboardLiftPx = resolveKeyboardLiftPx(keyboardInset, shellHeight);
  const terminalImeActive = (isAndroid ? androidImeVisible : terminalKeyboardRequested) && !quickBarEditorFocused;
  const quickBarShellKeyboardLiftPx = keyboardInset > 0 ? effectiveKeyboardLiftPx : 0;
  const terminalImeLiftPx = quickBarShellKeyboardLiftPx;
  const terminalBottomChromeLiftPx = resolveTerminalBottomChromeLiftPx({
    viewportWidth,
    viewportHeight: shellHeight,
    landscape,
  });
  const terminalChromeBottomPx = Math.max(
    0,
    quickBarHeight
      + layoutProfile.quickBar.touchSafeOffsetPx
      + terminalBottomChromeLiftPx,
  );
  const terminalStageBottomPx = terminalChromeBottomPx + terminalImeLiftPx;
  const terminalStageTopPx = portraitSessionDrawerEnabled
    ? Math.max(0, headerTopInsetPx + TERMINAL_PORTRAIT_STAGE_TOP_OFFSET_PX)
    : 0;
  const visualViewportDebugWidth = typeof window !== 'undefined'
    ? Math.round(window.visualViewport?.width || 0)
    : 0;
  const visualViewportDebugHeight = typeof window !== 'undefined'
    ? Math.round(window.visualViewport?.height || 0)
    : 0;
  const visualViewportDebugOffsetTop = typeof window !== 'undefined'
    ? Math.round(window.visualViewport?.offsetTop || 0)
    : 0;
  const currentLayoutViewportDebugHeight = currentLayoutViewportHeight;
  // Use a ref to hold the live snapshot lambda so the registration useEffect
  // never needs to re-run. The producer reads ref.current, which is kept fresh
  // every render. This decouples the snapshot source from all reactive deps,
  // stopping the 27-item useEffect dep chain that fires on every keyboard/tick change.
  const terminalPageSnapshotProducerRef = useRef<() => Record<string, unknown>>(() => ({}));
  terminalPageSnapshotProducerRef.current = () => ({
    activeSessionId: uiSessionId,
    activeSessionState: uiSession?.state || null,
    activeSessionRoute: {
      resolvedPath: uiSession?.resolvedPath || null,
      resolvedRelayTransport: uiSession?.resolvedRelayTransport || null,
      resolvedEndpoint: uiSession?.resolvedEndpoint || null,
      selectedIcePair: uiSession?.selectedIcePair || null,
      lastConnectStage: uiSession?.lastConnectStage || null,
      lastError: uiSession?.lastError || null,
    },
    sessionCount: sessions.length,
    splitVisible,
    layoutProfile,
    headerTopInsetPx,
    quickBarHeight,
    terminalChromeBottomPx,
    shellHeight,
    layoutViewportHeight: shellHeight,
    keyboardInset,
    keyboardViewportAlreadyResized,
    effectiveKeyboardLiftPx,
    terminalKeyboardRequested,
    quickBarEditorFocused,
    terminalImeActive,
    terminalImeLiftPx,
    quickBarShellKeyboardLiftPx,
    terminalBottomChromeLiftPx,
    terminalStageBottomPx,
    connectionIssueVisible,
    isAndroid,
    widthMode: terminalWidthMode,
  });
  useEffect(() => registerClientDebugSnapshotSource(
    'terminal-page',
    () => terminalPageSnapshotProducerRef.current(),
  ), []);
  const handleSetSplitCount = useCallback((count: number) => {
    setSplitCount(count);
  }, [setSplitCount]);

  const toggleSplitLayout = useCallback(() => {
    setSplitCount(splitVisible ? 1 : 2);
  }, [setSplitCount, splitVisible]);

  const cycleSecondaryPane = useCallback(() => {
    if (!splitVisible || workspace.panes.length < 2) {
      return;
    }
    const activePaneId = workspace.activePaneId;
    const passivePane = workspace.panes.find((pane) => pane.id !== activePaneId) || null;
    if (!passivePane || passivePane.tabs.length <= 1) {
      return;
    }
    const currentIndex = passivePane.tabs.findIndex((tab) => tab.id === passivePane.activeTabId);
    const nextIndex = (currentIndex + 1) % passivePane.tabs.length;
    const nextTab = passivePane.tabs[nextIndex];
    if (!nextTab) {
      return;
    }
    switchTabInPane(passivePane.id, nextTab.id);
  }, [splitVisible, switchTabInPane, workspace.activePaneId, workspace.panes]);

  const moveSessionToOtherPane = useCallback((sessionId: string) => {
    const pane = findPaneForSession(sessionId);
    if (!pane || workspace.panes.length < 2) {
      return;
    }
    const targetPane = workspace.panes.find((candidate) => candidate.id !== pane.id);
    if (!targetPane) {
      return;
    }
    assignSessionToPane(sessionId, targetPane.id);
  }, [assignSessionToPane, findPaneForSession, workspace.panes]);

  const activatePaneAndSession = useCallback((paneId: string) => {
    const normalizedPaneId = paneId.trim();
    if (!normalizedPaneId) {
      return;
    }
    const targetPane = workspace.panes.find((pane) => pane.id === normalizedPaneId) || null;
    if (!targetPane) {
      console.error('[TerminalPage] Refused to activate missing pane.', {
        paneId: normalizedPaneId,
        workspacePaneIds: workspace.panes.map((pane) => pane.id),
      });
      return;
    }
    const targetSessionId = targetPane.tabs.find((tab) => tab.id === targetPane.activeTabId)?.sessionId || null;
    setActivePane(normalizedPaneId);
    runtimeDebug('terminal.pane.activate', {
      paneId: normalizedPaneId,
      sessionId: targetSessionId,
      workspacePaneIds: workspace.panes.map((pane) => pane.id),
    });
    if (targetSessionId && targetSessionId !== activeSessionRef.current?.id) {
      onSwitchSession(targetSessionId);
    }
  }, [onSwitchSession, setActivePane, workspace.panes]);

  const handleSwitchSessionFromChrome = useCallback((sessionId: string) => {
    if (splitVisibleRef.current) {
      const targetPane = findPaneForSession(sessionId);
      if (!targetPane) {
        console.error('[TerminalPage] Refused to switch split tab without a pane owner.', {
          sessionId,
          workspacePaneIds: workspace.panes.map((pane) => pane.id),
        });
        return;
      }
      switchTabInPane(targetPane.id, `tab-${sessionId}`);
    }
    onSwitchSession(sessionId);
  }, [findPaneForSession, onSwitchSession, switchTabInPane, workspace.panes]);

  const activateSessionInViewportSlot = useCallback((sessionId: string) => {
    setSessionGroupSlotIds((current) => resolveTerminalSessionGroupSlotReplacement(
      current,
      sessionId,
      sessionGroupFocusSlot,
    ));
  }, [sessionGroupFocusSlot]);

  const handleActivateOpenSessionInViewport = useCallback((sessionId: string) => {
    activateSessionInViewportSlot(sessionId);
    handleSwitchSessionFromChrome(sessionId);
  }, [activateSessionInViewportSlot, handleSwitchSessionFromChrome]);

  const drawerRemoteSessionsRef = useRef(drawerRemoteSessions);
  drawerRemoteSessionsRef.current = drawerRemoteSessions;

  const persistSessionPreviewLattice = useCallback((next: JunctionPreviewLatticeV1) => {
    setSessionPreviewLattice(next);
    const storage = getBrowserStorage();
    if (!storage) {
      showSessionPreviewError('无法访问预览格子存储。');
      return;
    }
    const result = writeJunctionPreviewLattice(storage, next);
    if (!result.ok) showSessionPreviewError('保存预览格子失败。');
  }, [showSessionPreviewError]);

  const previewDrawerSessions = useMemo(
    () => drawerRemoteSessions.items.map((item) => ({ id: item.id, cwd: item.cwd })),
    [drawerRemoteSessions.items],
  );

  const resolveSessionPreviewTargetFromDrawerSelection = useCallback((sessionId: string): JunctionPreviewTarget | null => {
    const openSession = sessions.find((candidate) =>
      candidate.id === sessionId
      && candidate.state !== 'closed',
    );
    if (openSession) {
      return {
        sessionId: openSession.id,
        daemonHostId: openSession.daemonHostId,
        bridgeHost: openSession.bridgeHost,
        bridgePort: openSession.bridgePort,
        sessionName: openSession.sessionName,
      };
    }

    const remoteTarget = drawerRemoteSessions.targets.get(sessionId);
    if (!remoteTarget) {
      showSessionPreviewError('该 session 尚未打开，不能加入实时预览。');
      return null;
    }

    const openedSessionId = onOpenDrawerRemoteSession?.(remoteTarget.target, remoteTarget.sessionName, {
      activate: false,
      navigate: false,
    });
    const materializedSessionId = typeof openedSessionId === 'string' ? openedSessionId.trim() : '';
    if (!materializedSessionId) {
      showSessionPreviewError('无法打开该 session，不能加入实时预览。');
      return null;
    }

    const materializedSession = sessions.find((candidate) =>
      candidate.id === materializedSessionId
      && candidate.state !== 'closed',
    );
    if (materializedSession) {
      return {
        sessionId: materializedSession.id,
        daemonHostId: materializedSession.daemonHostId,
        bridgeHost: materializedSession.bridgeHost,
        bridgePort: materializedSession.bridgePort,
        sessionName: materializedSession.sessionName,
      };
    }

    return {
      sessionId: materializedSessionId,
      daemonHostId: remoteTarget.target.daemonHostId,
      bridgeHost: remoteTarget.target.bridgeHost,
      bridgePort: remoteTarget.target.bridgePort,
      sessionName: remoteTarget.sessionName,
    };
  }, [drawerRemoteSessions.targets, onOpenDrawerRemoteSession, sessions, showSessionPreviewError]);

  const handleSetSessionPreviewCell = useCallback((
    coordinate: JunctionPreviewCoordinate,
    sessionId: string,
  ) => {
    const target = resolveSessionPreviewTargetFromDrawerSelection(sessionId);
    if (!target) return;
    const result = setJunctionPreviewCell(sessionPreviewLattice, coordinate, target);
    if (!result.ok) {
      showSessionPreviewError('该格无法指定 session。');
      return;
    }
    persistSessionPreviewLattice(result.lattice);
  }, [persistSessionPreviewLattice, resolveSessionPreviewTargetFromDrawerSelection, sessionPreviewLattice]);

  const handleClearSessionPreviewCell = useCallback((coordinate: JunctionPreviewCoordinate) => {
    persistSessionPreviewLattice(clearJunctionPreviewCell(sessionPreviewLattice, coordinate));
  }, [persistSessionPreviewLattice, sessionPreviewLattice]);

  const handlePreviewFocusChange = useCallback((coordinate: JunctionPreviewCoordinate) => {
    setSessionPreviewSideEdge((current) => {
      if (coordinate.col < sessionPreviewFocus.col) return 'right';
      if (coordinate.col > sessionPreviewFocus.col) return 'left';
      return current;
    });
    setSessionPreviewFocus(coordinate);
  }, [sessionPreviewFocus]);

  const handleCyclePreviewSession = useCallback((direction: 'next' | 'previous') => {
    const result = resolveCyclePreviewSession({
      focus: sessionPreviewFocus,
      cells: sessionPreviewLattice.cells,
      sessions: previewDrawerSessions,
      direction,
    });
    if (result.action !== 'focus') return;
    handlePreviewFocusChange(result.coordinate);
  }, [handlePreviewFocusChange, previewDrawerSessions, sessionPreviewFocus, sessionPreviewLattice.cells]);

  const handlePinchVerticalCwdStep = useCallback((direction: 'next' | 'previous') => {
    const result = resolvePinchVerticalCwdStep({
      focus: sessionPreviewFocus,
      cells: sessionPreviewLattice.cells,
      sessions: previewDrawerSessions,
      direction,
    });
    if (result.action !== 'replace') return;
    const target = resolveSessionPreviewTargetFromDrawerSelection(result.sessionId);
    if (!target) return;
    const replaceResult = replaceJunctionPreviewFocusCell(
      sessionPreviewLattice,
      result.coordinate,
      target,
    );
    if (!replaceResult.ok) {
      showSessionPreviewError('该格无法指定 session。');
      return;
    }
    persistSessionPreviewLattice(replaceResult.lattice);
  }, [
    persistSessionPreviewLattice,
    previewDrawerSessions,
    resolveSessionPreviewTargetFromDrawerSelection,
    sessionPreviewFocus,
    sessionPreviewLattice,
    showSessionPreviewError,
  ]);

  const handleOpenSessionDrawer = useCallback(() => {
    setSessionDrawerOpen(true);
  }, []);

  const handleSelectSessionFromDrawer = useCallback((sessionId: string) => {
    if (sessionPreviewOpen) {
      const target = resolveSessionPreviewTargetFromDrawerSelection(sessionId);
      if (target) {
        const result = setJunctionPreviewCell(sessionPreviewLattice, sessionPreviewFocus, target);
        if (result.ok) {
          persistSessionPreviewLattice(result.lattice);
        } else {
          showSessionPreviewError('该格无法指定 session。');
        }
      }
      setSessionDrawerOpen(false);
      return;
    }
    const remoteTarget = drawerRemoteSessionsRef.current.targets.get(sessionId);
    if (remoteTarget) {
      const openedSessionId = onOpenDrawerRemoteSession?.(remoteTarget.target, remoteTarget.sessionName);
      if (typeof openedSessionId === 'string' && openedSessionId.trim()) {
        activateSessionInViewportSlot(openedSessionId.trim());
      }
      setSessionDrawerOpen(false);
      return;
    }
    handleActivateOpenSessionInViewport(sessionId);
    setSessionDrawerOpen(false);
  }, [
    activateSessionInViewportSlot,
    handleActivateOpenSessionInViewport,
    onOpenDrawerRemoteSession,
    persistSessionPreviewLattice,
    resolveSessionPreviewTargetFromDrawerSelection,
    sessionPreviewFocus,
    sessionPreviewLattice,
    sessionPreviewOpen,
  ]);

  const handleOpenSessionPreview = useCallback(async () => {
    if (keyboardInset > 0 || terminalKeyboardRequestedRef.current) {
      showSessionPreviewError('请先收起输入法再进入终端预览。');
      return;
    }
    const activeId = activeSession?.id || uiSessionId;
    const activeSessionRecord = activeId
      ? sessions.find((session) => session.id === activeId && session.state !== 'closed') || null
      : null;
    if (!activeSessionRecord) {
      showSessionPreviewError('当前没有可进入预览的活动 session。');
      return;
    }
    if (isDagpipeNativeCapable()) {
      try {
        const gate = await runDagpipePhase5PreviewLattice({
          execution_id: `preview-open:${activeSessionRecord.id}`,
          attempt_id: '1',
          inputs: {
            'arc.preview_open_intent': {
              sessionId: activeSessionRecord.id,
            },
            'arc.preview_select': {},
            'arc.focus_pan': {},
          },
        });
        if (!gate.ok) {
          showSessionPreviewError('DAGpipe 预览门禁未通过。', gate.error);
          return;
        }
      } catch (error) {
        showSessionPreviewError(
          'DAGpipe 预览门禁执行失败。',
          error instanceof Error ? error.message : String(error),
        );
        return;
      }
    }
    sessionPreviewEntryRef.current = {
      activeSessionId: activeSession?.id || null,
      slotIds: { ...effectiveSessionGroupSlotIds },
      focusSlot: sessionGroupFocusSlot,
    };
    const activeCoordinate = findJunctionPreviewCellBySessionId(sessionPreviewLattice, activeSessionRecord.id);
    const activeCoordinateHasCurrentIdentity = activeCoordinate
      ? resolveJunctionPreviewCell(
        sessionPreviewLattice,
        activeCoordinate,
        [activeSessionRecord],
      ) !== null
      : false;
    if (activeCoordinate && activeCoordinateHasCurrentIdentity) {
      setSessionPreviewFocus(activeCoordinate);
      setSessionPreviewSideEdge(activeCoordinate.col < 0 ? 'right' : 'left');
      setSessionPreviewOpen(true);
      return;
    }

    const target = {
      sessionId: activeSessionRecord.id,
      daemonHostId: activeSessionRecord.daemonHostId,
      bridgeHost: activeSessionRecord.bridgeHost,
      bridgePort: activeSessionRecord.bridgePort,
      sessionName: activeSessionRecord.sessionName,
    };
    const coordinate = { col: 0, row: 0 };
    const result = setJunctionPreviewCell(sessionPreviewLattice, coordinate, target);
    if (!result.ok) {
      showSessionPreviewError('无法把当前 session 放入预览焦点格。');
      return;
    }
    persistSessionPreviewLattice(result.lattice);
    setSessionPreviewFocus(coordinate);
    setSessionPreviewSideEdge('left');
    setSessionPreviewOpen(true);
  }, [
    activeSession?.id,
    effectiveSessionGroupSlotIds,
    isDagpipeNativeCapable,
    keyboardInset,
    persistSessionPreviewLattice,
    runDagpipePhase5PreviewLattice,
    sessionGroupFocusSlot,
    sessions,
    sessionPreviewLattice,
    showSessionPreviewError,
    uiSessionId,
  ]);

  const handleCancelSessionPreview = useCallback(() => {
    const entry = sessionPreviewEntryRef.current;
    sessionPreviewEntryRef.current = null;
    setSessionPreviewOpen(false);
    if (!entry) return;
    setSessionGroupSlotIds(entry.slotIds);
    setSessionGroupFocusSlot(entry.focusSlot);
    // Restore to the current focus session (the center cell the user is
    // looking at), not the session that was active before entering preview.
    const restoreSessionId = sessionPreviewFocusSession?.id || entry.activeSessionId || null;
    if (restoreSessionId && restoreSessionId !== activeSession?.id) {
      const restoreStillOpen = sessions.some((session) => session.id === restoreSessionId);
      if (!restoreStillOpen) {
        showSessionPreviewError('进入预览前的 session 已关闭，无法恢复。');
        return;
      }
      handleSwitchSessionFromChrome(restoreSessionId);
    }
  }, [activeSession?.id, handleSwitchSessionFromChrome, sessionPreviewFocusSession, sessions]);
  handleCancelSessionPreviewRef.current = handleCancelSessionPreview;

  useEffect(() => {
    if (!sessionPreviewOpen) return;
    let disposed = false;
    let listenerHandle: { remove: () => Promise<void> | void } | null = null;
    void Promise.resolve(CapacitorApp.addListener('backButton', handleCancelSessionPreview))
      .then((handle) => {
        if (disposed) {
          void handle.remove();
          return;
        }
        listenerHandle = handle;
      })
      .catch((error) => {
        showSessionPreviewError(`系统返回监听失败：${error instanceof Error ? error.message : String(error)}`);
      });
    return () => {
      disposed = true;
      if (listenerHandle) void listenerHandle.remove();
    };
  }, [handleCancelSessionPreview, sessionPreviewOpen]);

  const handleAssignSessionGroupSlot = useCallback((sessionId: string, slot: TerminalSessionGroupSlotName) => {
    setSessionGroupSlotIds((current) => {
      const next: TerminalSessionGroupSlotIds = {
        top: current.top === sessionId ? null : current.top,
        center: current.center === sessionId ? null : current.center,
        bottom: current.bottom === sessionId ? null : current.bottom,
      };
      next[slot] = sessionId;
      return next;
    });
    if (slot === 'center') {
      setSessionGroupFocusSlot('center');
      handleSwitchSessionFromChrome(sessionId);
    }
  }, [handleSwitchSessionFromChrome]);

  const SESSION_DRAWER_SELECTED_HOST_STORAGE_KEY = 'zterm:session-drawer-selected-host:v1';
  const [drawerSelectedHostKey, setDrawerSelectedHostKey] = useState<string | null>(() => {
    try {
      return getBrowserStorage()?.getItem(SESSION_DRAWER_SELECTED_HOST_STORAGE_KEY)?.trim() || null;
    } catch {
      return null;
    }
  });
  const handleSelectDrawerHost = useCallback((hostKey: string) => {
    const trimmed = hostKey.trim();
    if (!trimmed) return;
    setDrawerSelectedHostKey(trimmed);
    try {
      getBrowserStorage()?.setItem(SESSION_DRAWER_SELECTED_HOST_STORAGE_KEY, trimmed);
    } catch {
      // Ignore storage failures
    }
  }, []);

  const handleHideSessionFromDrawer = useCallback((sessionId: string) => {
    const sessionName = drawerRemoteSessions.unfilteredItems
      .concat(drawerNonHiddenSessions)
      .find((item) => item.id === sessionId)?.sessionName?.trim();
    if (!sessionName || !onSessionDrawerFilterConfigChange) {
      return;
    }
    onSessionDrawerFilterConfigChange(
      hideSessionName(resolvedSessionDrawerFilterConfig, sessionName),
    );
  }, [drawerNonHiddenSessions, drawerRemoteSessions.unfilteredItems, onSessionDrawerFilterConfigChange, resolvedSessionDrawerFilterConfig]);

  const handleRestoreAllHiddenSessions = useCallback(() => {
    onSessionDrawerFilterConfigChange?.(
      restoreAllHiddenHosts(restoreAllHiddenSessions(resolvedSessionDrawerFilterConfig)),
    );
  }, [onSessionDrawerFilterConfigChange, resolvedSessionDrawerFilterConfig]);

  const handleRestoreHiddenSessionFromDrawer = useCallback((sessionName: string) => {
    onSessionDrawerFilterConfigChange?.(
      restoreHiddenSessionName(resolvedSessionDrawerFilterConfig, sessionName),
    );
  }, [onSessionDrawerFilterConfigChange, resolvedSessionDrawerFilterConfig]);

  const handleHideHostFromDrawer = useCallback((hostKey: string) => {
    const trimmed = hostKey.trim();
    if (!trimmed || !onSessionDrawerFilterConfigChange) {
      return;
    }
    onSessionDrawerFilterConfigChange(
      hideHostKey(resolvedSessionDrawerFilterConfig, trimmed),
    );
  }, [onSessionDrawerFilterConfigChange, resolvedSessionDrawerFilterConfig]);

  const handleRestoreHiddenHostFromDrawer = useCallback((hostKey: string) => {
    onSessionDrawerFilterConfigChange?.(
      restoreHiddenHostKey(resolvedSessionDrawerFilterConfig, hostKey),
    );
  }, [onSessionDrawerFilterConfigChange, resolvedSessionDrawerFilterConfig]);

  const handleRestoreAllHiddenHosts = useCallback(() => {
    onSessionDrawerFilterConfigChange?.(
      restoreAllHiddenHosts(resolvedSessionDrawerFilterConfig),
    );
  }, [onSessionDrawerFilterConfigChange, resolvedSessionDrawerFilterConfig]);

  const handleSessionDrawerFilterModeChange = useCallback((mode: SessionDrawerFilterMode) => {
    onSessionDrawerFilterConfigChange?.(
      normalizeSessionDrawerFilterConfig({
        ...resolvedSessionDrawerFilterConfig,
        mode,
      }),
    );
  }, [onSessionDrawerFilterConfigChange, resolvedSessionDrawerFilterConfig]);

  const handleActivateSessionGroupSlot = useCallback((sessionId: string, sourceSlot?: TerminalSessionGroupSlotName) => {
    void sourceSlot;
    const fixedSlot = resolveSessionGroupSlot(sessionId);
    if (fixedSlot) {
      setSessionGroupFocusSlot(fixedSlot);
    }
    handleSwitchSessionFromChrome(sessionId);
  }, [handleSwitchSessionFromChrome, resolveSessionGroupSlot]);

  const handleCloseSessionFromDrawer = useCallback((sessionId: string) => {
    const remoteCloseTarget = drawerRemoteSessions.closeTargets.get(sessionId);
    if (remoteCloseTarget?.target.terminalBackend === 'rex' && !remoteCloseTarget.localSessionId) {
      return;
    }
    if (remoteCloseTarget && remoteCloseTarget.localSessionId !== sessionId) {
      if (!onCloseDrawerRemoteSession) {
        setTerminalDialog({
          tone: 'error',
          title: '远程关闭不可用',
          message: '当前连接不支持关闭远程 tmux session。',
        });
        return;
      }
      const title = drawerNonHiddenSessions.find((item) => item.id === sessionId)?.title
        || remoteCloseTarget.sessionName;
      setDrawerCloseDialog({
        sessionId,
        sessionName: remoteCloseTarget.sessionName,
        title,
        target: remoteCloseTarget.target,
        busy: false,
      });
      return;
    }
    onCloseSession(sessionId, 'terminal-session-drawer-close-button');
  }, [drawerNonHiddenSessions, drawerRemoteSessions.closeTargets, onCloseDrawerRemoteSession, onCloseSession]);

  const handleConfirmDrawerClose = useCallback(() => {
    if (!drawerCloseDialog) {
      return;
    }
    const pending = drawerCloseDialog;
    setDrawerCloseDialog((current) => current ? { ...current, busy: true } : current);
    void (async () => {
      try {
        await onCloseDrawerRemoteSession?.(pending.target, pending.sessionName);
        setDrawerCloseDialog(null);
        setSessionDrawerOpen(false);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error('[TerminalPage] Failed to close remote tmux session from drawer:', error);
        setDrawerCloseDialog(null);
        setTerminalDialog({
          tone: 'error',
          title: '关闭失败',
          message: `无法关闭 ${pending.sessionName}`,
          detail: message,
        });
      }
    })();
  }, [drawerCloseDialog, onCloseDrawerRemoteSession]);

  const handleOpenQuickTabPickerForPane = useCallback((paneId?: string, hostKey?: string, createOptions?: { sessionName?: string; cwd?: string; terminalBackend?: 'tmux' | 'herdr' }) => {
    if (paneId) {
      activatePaneAndSession(paneId);
    }
    setSessionDrawerDebug((current) => ({
      ...current,
      lastEvent: 'page:open-picker',
      eventSeq: current.eventSeq + 1,
      pageCallbackSeq: current.pageCallbackSeq + 1,
    }));
    onOpenQuickTabPicker(paneId, hostKey, createOptions);
  }, [activatePaneAndSession, onOpenQuickTabPicker]);

  const handleOpenQuickTabPickerFromDrawer = useCallback((hostKey?: string, createOptions?: { sessionName?: string; cwd?: string; terminalBackend?: 'tmux' | 'herdr' }) => {
    setSessionDrawerDebug((current) => ({
      ...current,
      lastEvent: 'page:drawer-callback',
      eventSeq: current.eventSeq + 1,
      callbackSeq: current.callbackSeq + 1,
    }));
    setSessionDrawerOpen(false);
    handleOpenQuickTabPickerForPane(splitVisible ? workspace.activePaneId : undefined, hostKey, createOptions);
  }, [handleOpenQuickTabPickerForPane, splitVisible, workspace.activePaneId]);

  // 抽屉调试事件节流：cap:start/cap:end 每次 touch 都会触发，直接 setState 会让
  // TerminalPage 全树 re-render（真机实测 swipe 一次列表 DOM 重建 2 轮 = 用户感知的
  // 抽屉狂闪）。只在上一次事件不同时才记录，且 DebugOverlay 关闭时不记录。
  const lastDrawerDebugEventRef = useRef<string | null>(null);
  const handleSessionDrawerDebugAddEvent = useCallback((eventName: string) => {
    if (!debugOverlayVisible) {
      lastDrawerDebugEventRef.current = eventName;
      return;
    }
    if (lastDrawerDebugEventRef.current === eventName) {
      return;
    }
    lastDrawerDebugEventRef.current = eventName;
    setSessionDrawerDebug((current) => ({
      ...current,
      lastEvent: eventName,
      eventSeq: current.eventSeq + 1,
    }));
  }, [debugOverlayVisible]);

  const handleCloseSessionDrawer = useCallback(() => {
    setSessionDrawerOpen(false);
  }, []);

  const handleOpenTabManager = useCallback((paneId?: string) => {
    setTabManagerScopePaneId(paneId || null);
    if (paneId) {
      activatePaneAndSession(paneId);
    }
    setTabManagerOpen(true);
  }, [activatePaneAndSession]);

  const handleTerminalViewportChange = useCallback<TerminalViewportChangeHandler>((sessionId, viewState) => {
    sessionViewportModeStoreRef.current.setMode(sessionId, viewState.mode);
    onTerminalViewportChange?.(sessionId, viewState);
  }, [onTerminalViewportChange]);

  const quickBarNode = useMemo(() => {
    if (!renderQuickBar) {
      return null;
    }
    const quickBarCapabilityProjection = resolveTerminalQuickBarCapabilityProjection(
      terminalActionSession?.terminalBackend,
      Boolean(remoteWindowInputContext),
    );
    return renderQuickBar({
      remoteWindowMode: Boolean(remoteWindowInputContext),
      onSendRemoteKeyboardInput: handleQuickBarRemoteKeyboardInput,
      activeSessionId: terminalActionSessionId,
      quickActions,
      shortcutActions,
      remoteWindowShortcutActions,
      onMeasuredHeightChange: handleQuickBarMeasuredHeightChange,
      onSendSequence: handleQuickBarSendSequence,
      onImagePaste: handleQuickBarImagePaste,
      onFileAttach: handleQuickBarFileAttach,
      fileTransferSupported: quickBarCapabilityProjection.fileTransferSupported,
      imagePasteSupported: quickBarCapabilityProjection.imagePasteSupported,
      remoteScreenshotSupported: quickBarCapabilityProjection.remoteScreenshotSupported,
      keyboardVisible: terminalImeActive && effectiveKeyboardLiftPx > 0,
      keyboardInsetPx: quickBarShellKeyboardLiftPx,
      onToggleKeyboard: handleToggleKeyboard,
      onQuickActionsChange,
      onShortcutActionsChange,
      onRemoteWindowShortcutActionsChange,
      sessionDraft: activeDraft,
      onSessionDraftChange: handleQuickBarSessionDraftChange,
      onSessionDraftSend: handleQuickBarSessionDraftSend,
      onOpenScheduleComposer: handleQuickBarOpenScheduleComposer,
      splitAvailable,
      splitVisible,
      shellMode: layoutProfile.quickBar.shellMode,
      collapseAvailable: true,
      collapsed: quickBarCollapsed,
      onCollapsedChange: setQuickBarCollapsed,
      currentSplitCount: workspacePanes.length,
      splitCountOptions,
      onSetSplitCount: handleSetSplitCount,
      onToggleSplitLayout: toggleSplitLayout,
      onCycleSplitPane: cycleSecondaryPane,
      onEditorDomFocusChange: handleQuickBarEditorDomFocusChange,
      onOpenFileTransfer: handleQuickBarOpenFileTransfer,
      onOpenAttachment: () => setAttachmentDrawerOpen(true),
      onToggleDebugOverlay: handleQuickBarToggleDebugOverlay,
      copyModeActive: copySelection.active,
      onToggleCopyMode: handleQuickBarToggleCopyMode,
      copyDebugLabel: `IME KB:${keyboardInset} L:${effectiveKeyboardLiftPx} ST:${terminalStageBottomPx} VV:${visualViewportDebugWidth}x${visualViewportDebugHeight} SH:${shellHeight} R:${keyboardViewportAlreadyResized ? 'Y' : 'N'}`,
      onToggleAbsoluteLineNumbers: handleQuickBarToggleAbsoluteLineNumbers,
      onRequestRemoteScreenshot: handleQuickBarRequestRemoteScreenshot,
      debugOverlayVisible,
      absoluteLineNumbersVisible,
      remoteScreenshotStatus: resolveRemoteScreenshotQuickBarStatus(remoteScreenshotPreview),
      virtualMicSupported,
      virtualMicActive,
      virtualMicPending,
      virtualMicPttActive,
      onToggleVirtualMic,
      onStartVirtualMicPtt,
      onStopVirtualMicPtt,
      remoteWindowInputActive: Boolean(remoteWindowInputContext),
      shortcutSmartSort,
      shortcutFrequencyMap,
      onShortcutUse,
    });
  }, [
    absoluteLineNumbersVisible,
    activeDraft,
    terminalActionSessionId,
    terminalActionSession?.terminalBackend,
    debugOverlayVisible,
    effectiveKeyboardLiftPx,
    handleSetSplitCount,
    handleQuickBarMeasuredHeightChange,
    handleQuickBarOpenFileTransfer,
    handleQuickBarOpenScheduleComposer,
    handleQuickBarRequestRemoteScreenshot,
    handleQuickBarSendSequence,
    handleQuickBarRemoteKeyboardInput,
    handleQuickBarSessionDraftChange,
    handleQuickBarSessionDraftSend,
    handleQuickBarToggleAbsoluteLineNumbers,
    handleQuickBarToggleDebugOverlay,
    handleToggleKeyboard,
    handleQuickBarImagePaste,
    landscape,
    handleQuickBarEditorDomFocusChange,
    keyboardInset,
    keyboardViewportAlreadyResized,
    handleQuickBarFileAttach,
    onFileAttach,
    onQuickActionsChange,
    onShortcutActionsChange,
    onRemoteWindowShortcutActionsChange,
    onShortcutUse,
    quickActions,
    quickBarShellKeyboardLiftPx,
    remoteScreenshotPreview?.phase,
    remoteWindowInputContext,
    shortcutActions,
    remoteWindowShortcutActions,
    shortcutFrequencyMap,
    shortcutSmartSort,
    virtualMicSupported,
    virtualMicActive,
    virtualMicPending,
    virtualMicPttActive,
    onToggleVirtualMic,
    onStartVirtualMicPtt,
    onStopVirtualMicPtt,
    splitCountOptions,
    splitAvailable,
    splitVisible,
    quickBarCollapsed,
    cycleSecondaryPane,
    terminalImeActive,
    keyboardInset,
    terminalKeyboardRequested,
    terminalStageBottomPx,
    toggleSplitLayout,
    visualViewportDebugHeight,
    visualViewportDebugWidth,
    workspacePanes.length,
    shellHeight,
    layoutProfile.stage.containerRadius,
    layoutProfile.stage.outerMargin,
    layoutProfile.stage.paneGap,
    layoutProfile.stage.paneRadius,
    layoutProfile.stage.rowBottomPadding,
    copySelection.active,
    handleQuickBarToggleCopyMode,
    renderQuickBar,
  ]);

  const debugOverlayProps: TerminalDebugOverlayProps = {
    visible: debugOverlayVisible,
    session: toTerminalDebugSessionProjection(interactiveSession),
    visiblePaneCount: renderedPaneSessions.length,
    viewportMode: viewportModeSnapshot.mode,
    wheelDebug: getTwoFingerWheelDebugSnapshot(),
    getSessionDebugMetrics,
    debugOverlayPos,
    debugOverlayDragRef,
    onClose: () => setDebugOverlayVisible(false),
    onMove: setDebugOverlayPos,
    keyboardInset,
    shellHeight,
    rawShellHeight,
    visualViewportHeight: visualViewportDebugHeight,
    visualViewportWidth: visualViewportDebugWidth,
    visualViewportOffsetTop: visualViewportDebugOffsetTop,
    currentLayoutViewportHeight: currentLayoutViewportDebugHeight,
    terminalKeyboardRequested,
    keyboardViewportAlreadyResized,
    containerHeightPx: undefined,
    viewportRows: undefined,
    effectiveKeyboardLiftPx,
    terminalImeLiftPx,
    quickBarShellKeyboardLiftPx,
    quickBarHeight,
    terminalChromeBottomPx: terminalStageBottomPx,
    layoutMode: layoutProfile.mode,
    landscape,
    splitVisible,
    quickBarCollapsed,
    copySelection,
    sessionDrawerDebug: {
      open: sessionDrawerOpen,
      lastEvent: sessionDrawerDebug.lastEvent,
      eventSeq: sessionDrawerDebug.eventSeq,
      callbackSeq: sessionDrawerDebug.callbackSeq,
      pageCallbackSeq: sessionDrawerDebug.pageCallbackSeq,
      pickerMode: sessionPickerDebugMode,
    },
    getRemoteWindowInputDebug,
  };

  return (
    <div
      style={{
        height: shellHeight ? `${shellHeight}px` : '100dvh',
        minHeight: '100%',
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        backgroundColor: 'var(--zterm-shell-bg)',
      }}
      className="zterm-terminal-shell"
      data-terminal-shell-skin={effectiveTerminalShellSkin}
    >
      {remoteWindowInputNotice ? (
        <div
          data-testid="remote-window-input-notice"
          data-tone={remoteWindowInputNotice.tone}
          role="status"
          style={{
            position: 'fixed',
            top: `calc(env(safe-area-inset-top, 0px) + ${headerTopInsetPx + (remoteWindowInputContext ? 50 : 8)}px)`,
            left: 12,
            right: 12,
            zIndex: 141,
            pointerEvents: 'none',
            padding: '9px 12px',
            borderRadius: '12px',
            border: `1px solid ${remoteWindowInputNotice.tone === 'error'
              ? 'var(--zterm-settings-danger-border)'
              : 'var(--zterm-settings-border)'}`,
            background: remoteWindowInputNotice.tone === 'error'
              ? 'var(--zterm-settings-danger-soft)'
              : 'var(--zterm-settings-surface)',
            color: 'var(--zterm-settings-text)',
            boxShadow: 'var(--zterm-settings-shadow)',
          }}
        >
          <div
            style={{
              fontSize: '13px',
              fontWeight: 800,
              color: remoteWindowInputNotice.tone === 'error'
                ? 'var(--zterm-settings-danger)'
                : 'var(--zterm-settings-warning, var(--zterm-settings-text))',
            }}
          >
            {remoteWindowInputNotice.title}
          </div>
          <div
            style={{
              marginTop: '3px',
              fontSize: '12px',
              lineHeight: 1.35,
              color: 'var(--zterm-settings-muted)',
            }}
          >
            {remoteWindowInputNotice.message}
          </div>
        </div>
      ) : null}
      {!portraitSessionDrawerEnabled ? (
        <div>
          <TerminalHeader
            sessions={chromeSessions}
            activeSession={activeChromeSession}
            topInsetPx={headerTopInsetPx}
            showBackButton
            onBack={onOpenConnections}
            onOpenQuickTabPicker={handleOpenQuickTabPickerForPane}
            onOpenTabManager={handleOpenTabManager}
            onSwitchSession={handleSwitchSessionFromChrome}
            onRenameSession={onRenameSession}
            onCloseSession={onCloseSession}
            onForceRelaySession={onForceRelaySession}
            onUseAutoSession={onUseAutoSession}
            splitVisible={splitVisible}
            paneGroups={paneGroups}
            onAssignSessionToPane={assignSessionToPane}
            onMoveSessionToOtherPane={moveSessionToOtherPane}
            onActivatePane={activatePaneAndSession}
            attachmentBadge={getPendingAttachmentCount() > 0 ? String(getPendingAttachmentCount()) : undefined}
            onAttachmentBadgeClick={() => setAttachmentDrawerOpen(true)}
          />
        </div>
      ) : null}
      {renderTerminalShell ? renderTerminalShell({
        networkBanner: {
          connectionIssueVisible,
          activeSessionState: uiSession?.state,
          activeSessionLastError: uiSession?.lastError,
        },
        reconnectDialog: {
          visible: reconnectDialogVisible,
          onRetry: uiSession && onUseAutoSession ? () => onUseAutoSession(uiSession.id) : undefined,
          onOpenConnections,
        },
        topProjection: {
          statusStrip: portraitSessionDrawerEnabled && !sessionDrawerOpen
            ? {
                session: uiSession,
                getSessionDebugMetrics,
                topInsetPx: headerTopInsetPx,
                onForceRelaySession,
                onUseAutoSession,
                onUseWebSocketSession,
                onRenameRemoteSession,
              }
            : null,
          controls: (portraitSessionDrawerEnabled || sessionDrawerGestureEnabled) ? (
            <>
              {portraitSessionDrawerEnabled && !sessionDrawerOpen ? (
                <>
                  <AmbientButton
                    type="button"
                    aria-label="打开会话抽屉"
                    data-testid="terminal-portrait-session-drawer-button"
                    onClick={() => setSessionDrawerOpen(true)}
                    style={{
                      position: 'absolute',
                      top: `${Math.max(8, headerTopInsetPx + 8)}px`,
                      left: '10px',
                      zIndex: 15,
                      width: '34px',
                      height: '34px',
                      borderRadius: '12px',
                      border: '1px solid var(--zterm-panel-border)',
                      background: 'var(--zterm-panel-surface)',
                      color: 'var(--zterm-panel-text)',
                      fontSize: '17px',
                      lineHeight: 1,
                      boxShadow: 'var(--zterm-settings-shadow)',
                    }}
                  >
                    ☰
                  </AmbientButton>
                  <AmbientButton
                    type="button"
                    aria-label="返回连接列表"
                    data-testid="terminal-portrait-back-button"
                    onClick={onOpenConnections}
                    style={{
                      position: 'absolute',
                      top: `${Math.max(8, headerTopInsetPx + 8)}px`,
                      left: '52px',
                      zIndex: 15,
                      width: '34px',
                      height: '34px',
                      borderRadius: '12px',
                      border: '1px solid var(--zterm-panel-border)',
                      background: 'var(--zterm-panel-surface)',
                      color: 'var(--zterm-panel-text)',
                      fontSize: '18px',
                      lineHeight: 1,
                      boxShadow: 'var(--zterm-settings-shadow)',
                      backdropFilter: 'blur(8px)',
                    }}
                  >
                    ←
                  </AmbientButton>
                  {onOpenSettings ? (
                    <AmbientButton
                      type="button"
                      aria-label="设置和升级"
                      data-testid="terminal-portrait-settings-button"
                      onClick={onOpenSettings}
                      style={{
                        position: 'absolute',
                        top: `${Math.max(8, headerTopInsetPx + 8)}px`,
                        right: '10px',
                        zIndex: 15,
                        minWidth: '64px',
                        height: '34px',
                        padding: '0 10px',
                        borderRadius: '12px',
                        border: '1px solid var(--zterm-panel-border)',
                        background: 'var(--zterm-panel-surface)',
                        color: 'var(--zterm-panel-text)',
                        fontSize: '13px',
                        fontWeight: 850,
                        lineHeight: 1,
                        boxShadow: 'var(--zterm-settings-shadow)',
                        backdropFilter: 'blur(8px)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '5px',
                      }}
                    >
                      <span aria-hidden="true" style={{ fontSize: '15px', lineHeight: 1 }}>⚙</span>
                      <span>设置</span>
                    </AmbientButton>
                  ) : null}
                </>
              ) : null}
              {sessionDrawerGestureEnabled && renderSessionDrawer ? renderSessionDrawer({
                open: sessionDrawerOpen,
                topInsetPx: headerTopInsetPx,
                bottomInsetPx: keyboardInset,
                sessions: drawerSessions,
                unfilteredSessions: drawerNonHiddenSessions,
                hosts: drawerHosts,
                onClose: handleCloseSessionDrawer,
                onSelectSession: handleSelectSessionFromDrawer,
                onCloseSession: handleCloseSessionFromDrawer,
                onAssignSessionGroupSlot: handleAssignSessionGroupSlot,
                onHideSession: handleHideSessionFromDrawer,
                onRestoreAllHiddenSessions: handleRestoreAllHiddenSessions,
                hiddenSessionCount: resolvedSessionDrawerFilterConfig.hiddenSessionNames.length,
                hiddenSessionNames: resolvedSessionDrawerFilterConfig.hiddenSessionNames,
                onRestoreHiddenSession: handleRestoreHiddenSessionFromDrawer,
                selectedHostKey: drawerSelectedHostKey,
                onSelectHost: handleSelectDrawerHost,
                hiddenHostKeys: resolvedSessionDrawerFilterConfig.hiddenHostKeys ?? [],
                onHideHost: handleHideHostFromDrawer,
                onRestoreHiddenHost: handleRestoreHiddenHostFromDrawer,
                onRestoreAllHiddenHosts: handleRestoreAllHiddenHosts,
                unfilteredSessionCount: drawerUnfilteredSessionCount,
                hostSummaries: drawerEffectiveHostSummaries,
                filterMode: resolvedSessionDrawerFilterConfig.mode,
                onFilterModeChange: handleSessionDrawerFilterModeChange,
                sessionGroupLayoutAxis,
                onOpenQuickTabPicker: handleOpenQuickTabPickerFromDrawer,
                onDebugAddEvent: handleSessionDrawerDebugAddEvent,
                terminalShellSkin: effectiveTerminalShellSkin,
              }) : null}
            </>
          ) : null,
        },
        stage: {
          interactiveSession,
          sessionBufferStore,
          renderedPaneSessions,
          sessionGroupViewport: sessionGroupViewportSlotSessions,
          sessionGroupLayoutAxis,
          visiblePaneEntries,
          splitVisible,
          activePaneId: workspace.activePaneId,
          terminalChromeTopPx: terminalStageTopPx,
          terminalChromeBottomPx: terminalStageBottomPx,
          inputResetEpochBySession,
          followResetEpoch,
          inputIntentFollowResetEpoch,
          terminalKeyboardRequested,
          isAndroid,
          onResize,
          onTerminalInput,
          onTerminalWidthModeChange,
          handleTerminalViewportChange,
          handleSwipeTab,
          handleActiveTerminalActivateInput,
          onActivatePane: activatePaneAndSession,
          onOpenPaneSessionPicker: handleOpenQuickTabPickerForPane,
          onActivateSession: handleActivateSessionGroupSlot,
          onTerminalFocusOwnerActivate: handleTerminalFocusOwnerActivate,
          focusNonce,
          terminalFontSize,
          terminalThemeId: effectiveTerminalThemeId,
          terminalShellSkin: effectiveTerminalShellSkin,
          terminalWidthMode,
          allowSessionDrawerSwipe: portraitSessionDrawerEnabled,
          absoluteLineNumbersVisible,
          copySelection,
          onLongPressRow: handleLongPressCopyRow,
          onCopySelectionDismiss: handleCloseCopyMenu,
          sessionPreviewOpen,
          sessionPreviewLattice,
          sessionPreviewFocus,
          sessionPreviewCandidates,
          sessionPreviewSlotMenuCandidates: drawerSessions,
          sessionPreviewSideEdge,
          sessionPreviewViewportWidth: viewportWidth,
          sessionPreviewViewportHeight: currentLayoutViewportHeight,
          onOpenSessionPreview: handleOpenSessionPreview,
          onCloseSessionPreview: handleCancelSessionPreview,
          onPreviewFocusChange: handlePreviewFocusChange,
          onSetPreviewCell: handleSetSessionPreviewCell,
          onClearPreviewCell: handleClearSessionPreviewCell,
          onCycleSession: handleCyclePreviewSession,
          onPinchVerticalCwdStep: handlePinchVerticalCwdStep,
          onOpenSessionDrawer: sessionDrawerGestureEnabled ? handleOpenSessionDrawer : undefined,
        },
        copyMenu: copySelection.menu && !sessionDrawerOpen
          ? {
              menu: copySelection.menu,
              viewportWidth,
              headerTopInsetPx,
              startRowIndex: copySelection.startRowIndex,
              onSetStart: handleCopySelectionStart,
              onSetEnd: handleCopySelectionEnd,
              onCopy: handleCopySelectedText,
              onClose: handleCloseCopyMenu,
            }
          : null,
          bottomProjection: (
          <>
            {!sessionDrawerOpen && renderDebugConsole ? renderDebugConsole(debugOverlayProps) : null}
            {!fileTransferOpen && renderRemoteWindow ? renderRemoteWindow({
              activeSessionId: uiSessionId,
              sessionTransportReady: activeSession?.state === 'connected',
              appForegroundActive,
              streamInvalidation: remoteWindowStreamInvalidation,
              routeLatencyFacts: uiSessionRouteLatencyFacts,
              requestTargets: onRequestRemoteWindowTargets,
              startStream: onRequestRemoteWindowStreamStart,
              updateStreamQuality: onUpdateRemoteWindowStreamQuality,
              setBrowserUserAgentRequest: onSetRemoteWindowBrowserUserAgent,
              updateFocus: onUpdateRemoteWindowFocus,
              stopStream: onStopRemoteWindowStream,
              closeRemoteWindowStream: onCloseRemoteWindowStream,
              requestScreenshot: handleRequestRemoteWindowScreenshot,
              sendInput: onSendRemoteWindowInput,
              resizeTargetWindow: onResizeRemoteWindowTarget,
              onInputDebug: recordRemoteWindowInputDebug,
              bottomInsetPx: terminalChromeBottomPx + terminalImeLiftPx,
              bottomChromeInsetPx: terminalChromeBottomPx,
              onOpenResourceDrawer: openRemoteWindowInResourceDrawer && Boolean(fileBrowserSessionPort && renderFileBrowser)
                ? handleOpenResourceDrawer
                : undefined,
              onOpenStateChange: handleRemoteWindowOverlayOpenStateChange,
              onExplicitClose: handleRemoteWindowExplicitClose,
              onBodySubscriptionSuppressedChange: handleRemoteWindowBodySubscriptionSuppressedChange,
              onInputContextChange: handleRemoteWindowInputContextChange,
              onRequestKeyboard: handleRemoteWindowRequestKeyboard,
              onVideoDebug: recordRemoteWindowVideoDebug,
              onRemoteWindowMessage,
              onImagePaste,
              onFileAttach,
              virtualMicActive,
              virtualMicPending,
              onToggleVirtualMic,
              pendingStreamLaunchIntent,
              onStreamLaunchIntentConsumed,
              renderStreamQuickBar: renderQuickBar ? (streamQuickBarProps) => renderQuickBar({
                ...streamQuickBarProps,
                remoteWindowMode: true,
                shortcutsOnly: true,
                quickActions,
                onQuickActionsChange,
                shortcutActions,
                onShortcutActionsChange,
                remoteWindowShortcutActions,
                onRemoteWindowShortcutActionsChange,
                shortcutSmartSort,
                shortcutFrequencyMap,
                onShortcutUse,
                onMeasuredHeightChange: () => {},
                onSendSequence: handleQuickBarSendSequence,
                onSendRemoteKeyboardInput: handleQuickBarRemoteKeyboardInput,
                onSessionDraftSend: handleQuickBarSessionDraftSend,
                sessionDraft: '',
                onSessionDraftChange: () => {},
              }) : undefined,
            }) : null}
          </>
        ),
        quickBarShell: {
          visible: !sessionDrawerOpen && !remoteWindowQuickBarSuppressed && Boolean(quickBarNode),
          bottomPx:
            quickBarShellKeyboardLiftPx
            + layoutProfile.quickBar.touchSafeOffsetPx
            + terminalBottomChromeLiftPx,
          zIndex: remoteWindowInputContext ? 96 : 10,
          centered: Boolean(remoteWindowInputContext),
          children: quickBarNode || null,
        },
      }) : null}
      <TabManagerSheet
        open={tabManagerOpen}
        sessions={
          tabManagerScopePaneId
            ? chromeSessions.filter((session) => {
                const pane = findPaneForSession(session.id);
                return pane?.id === tabManagerScopePaneId;
              })
            : chromeSessions
        }
        activeSessionId={interactiveSession?.id}
        onClose={() => {
          setTabManagerOpen(false);
          setTabManagerScopePaneId(null);
        }}
        onSwitchSession={handleSwitchSessionFromChrome}
        onRenameSession={onRenameSession}
        onCloseSession={onCloseSession}
        onMoveSession={onMoveSession}
        onOpenQuickTabPicker={() => {
          setTabManagerOpen(false);
          const targetPaneId = tabManagerScopePaneId || undefined;
          setTabManagerScopePaneId(null);
          handleOpenQuickTabPickerForPane(targetPaneId);
        }}
      />
      {scheduleComposerTarget ? (
        <SessionScheduleSheet
          open={scheduleOpen}
          sessionName={scheduleComposerTarget.sessionName}
          scheduleState={frozenScheduleState || { sessionName: scheduleComposerTarget.sessionName, jobs: [], loading: false }}
          composerSeedText={scheduleComposerTarget.seedText}
          composerSeedNonce={scheduleComposerTarget.nonce}
          keyboardInset={keyboardInset}
          onClose={() => {
            setScheduleComposerTarget(null);
          }}
          onRefresh={() => onRequestScheduleList?.(scheduleComposerTarget.sessionId)}
          onSave={(job) => onUpsertScheduleJob?.(scheduleComposerTarget.sessionId, job)}
          onDelete={(jobId) => onDeleteScheduleJob?.(scheduleComposerTarget.sessionId, jobId)}
          onToggle={(jobId, enabled) => onToggleScheduleJob?.(scheduleComposerTarget.sessionId, jobId, enabled)}
          onRunNow={(jobId) => onRunScheduleJobNow?.(scheduleComposerTarget.sessionId, jobId)}
        />
      ) : null}
      {terminalActionSession && fileBrowserSessionPort && renderFileBrowser ? (
        <ResourceBottomSheet
          open={fileTransferOpen}
          initialTab={resourceInitialTab}
          webUrl={resourceWebUrl}
          onWebUrlChange={setResourceWebUrl}
          onClose={() => setFileTransferOpen(false)}
          renderRemoteWindow={(open, resourceTab, expanded, onExitFullscreen) => open && renderRemoteWindow ? renderRemoteWindow({
            activeSessionId: uiSessionId,
            appForegroundActive,
            streamInvalidation: remoteWindowStreamInvalidation,
            requestTargets: onRequestRemoteWindowTargets,
            startStream: onRequestRemoteWindowStreamStart,
            updateStreamQuality: onUpdateRemoteWindowStreamQuality,
            setBrowserUserAgentRequest: onSetRemoteWindowBrowserUserAgent,
            updateFocus: onUpdateRemoteWindowFocus,
            stopStream: onStopRemoteWindowStream,
            closeRemoteWindowStream: onCloseRemoteWindowStream,
            requestScreenshot: handleRequestRemoteWindowScreenshot,
            sendInput: onSendRemoteWindowInput,
            resizeTargetWindow: onResizeRemoteWindowTarget,
            onInputDebug: recordRemoteWindowInputDebug,
            bottomInsetPx: terminalChromeBottomPx + terminalImeLiftPx,
            bottomChromeInsetPx: terminalChromeBottomPx,
            embedded: true,
            embeddedFullscreen: Boolean(expanded && resourceTab === 'stream'),
            onExitEmbeddedFullscreen: onExitFullscreen,
            onCloseEmbedded: () => setFileTransferOpen(false),
            browserOnly: resourceTab === 'web',
            browserEntryEnabled: false,
            onOpenStateChange: handleRemoteWindowOverlayOpenStateChange,
            onBodySubscriptionSuppressedChange: handleRemoteWindowBodySubscriptionSuppressedChange,
            onInputContextChange: handleRemoteWindowInputContextChange,
            onRequestKeyboard: handleRemoteWindowRequestKeyboard,
            onVideoDebug: recordRemoteWindowVideoDebug,
            onRemoteWindowMessage,
            onImagePaste,
            onFileAttach,
            virtualMicActive,
            virtualMicPending,
            onToggleVirtualMic,
            renderStreamQuickBar: renderQuickBar ? (streamQuickBarProps) => renderQuickBar({
              ...streamQuickBarProps,
              remoteWindowMode: true,
              shortcutsOnly: true,
              quickActions,
              onQuickActionsChange,
              shortcutActions,
              onShortcutActionsChange,
              remoteWindowShortcutActions,
              onRemoteWindowShortcutActionsChange,
              shortcutSmartSort,
              shortcutFrequencyMap,
              onShortcutUse,
              onMeasuredHeightChange: () => {},
              onSendSequence: handleQuickBarSendSequence,
              onSendRemoteKeyboardInput: handleQuickBarRemoteKeyboardInput,
              onSessionDraftSend: handleQuickBarSessionDraftSend,
              sessionDraft: '',
              onSessionDraftChange: () => {},
            }) : undefined,
          }) : null}
          renderFileBrowser={(open) => renderFileBrowser({
            open,
            remoteCwd: fileTransferRemoteCwd,
            mode: fileTransferMode,
            embedded: true,
            daemonFileScopeId: fileBrowserSessionPort.daemonFileScopeId,
            fileTransferRuntime: fileBrowserSessionPort.fileTransferRuntime,
            onFileTransferStateChange: fileBrowserSessionPort.onFileTransferStateChange,
            terminalShellSkin: effectiveTerminalShellSkin,
            onClose: () => setFileTransferOpen(false),
            sendJson: fileBrowserSessionPort.sendJson,
            onFileTransferMessage: fileBrowserSessionPort.onFileTransferMessage,
          })}
        />
      ) : null}
      <AttachmentDrawer
        open={attachmentDrawerOpen}
        topInsetPx={headerTopInsetPx}
        bottomInsetPx={keyboardInset}
        getPendingAttachments={getPendingAttachments}
        queryAttachmentHistory={queryAttachmentHistory}
        fetchAttachmentAsset={fetchAttachmentAsset}
        onClose={() => setAttachmentDrawerOpen(false)}
        terminalShellSkin={effectiveTerminalShellSkin}
      />
      <RemoteScreenshotSheet
        state={remoteScreenshotPreview}
        onSave={() => {
          void handleSaveRemoteScreenshot();
        }}
        onDiscard={closeRemoteScreenshotPreview}
      />
      <ZtermDialog
        open={Boolean(drawerCloseDialog)}
        tone="info"
        title={drawerCloseDialog ? `关闭 ${drawerCloseDialog.title}` : '关闭 session'}
        message={drawerCloseDialog
          ? `将先断开当前连接，再终止 ${drawerCloseDialogBackendLabel} session "${drawerCloseDialog.sessionName}"。`
          : ''}
        showCancel
        busy={Boolean(drawerCloseDialog?.busy)}
        confirmLabel="断开并关闭"
        cancelLabel="取消"
        onCancel={() => setDrawerCloseDialog(null)}
        onConfirm={handleConfirmDrawerClose}
      />
      <ZtermDialog
        open={Boolean(terminalDialog)}
        tone={terminalDialog?.tone || 'error'}
        title={terminalDialog?.title || '操作失败'}
        message={terminalDialog?.message}
        detail={terminalDialog?.detail}
        confirmLabel="知道了"
        onConfirm={() => setTerminalDialog(null)}
      />
    </div>
  );
}

function terminalPagePropsEqual(
  prev: Readonly<TerminalPageProps>,
  next: Readonly<TerminalPageProps>,
) {
  return (
    prev.appForegroundActive === next.appForegroundActive
    && terminalPageHeaderSessionsUiKey(prev.sessions) === terminalPageHeaderSessionsUiKey(next.sessions)
    && terminalPageActiveRuntimeStatusKey(prev.activeSession)
      === terminalPageActiveRuntimeStatusKey(next.activeSession)
    && prev.getSessionDebugMetrics === next.getSessionDebugMetrics
    && prev.sessionBufferStore === next.sessionBufferStore
    && resolveSessionInputEpoch(prev.inputResetEpochBySession, prev.activeSession?.id)
      === resolveSessionInputEpoch(next.inputResetEpochBySession, next.activeSession?.id)
    && prev.followResetEpoch === next.followResetEpoch
    && prev.onSwitchSession === next.onSwitchSession
    && prev.onMoveSession === next.onMoveSession
    && prev.onRenameSession === next.onRenameSession
    && prev.onCloseSession === next.onCloseSession
    && prev.onForceRelaySession === next.onForceRelaySession
    && prev.onUseAutoSession === next.onUseAutoSession
    && prev.onUseWebSocketSession === next.onUseWebSocketSession
    && prev.onOpenConnections === next.onOpenConnections
    && prev.onOpenQuickTabPicker === next.onOpenQuickTabPicker
    && prev.onOpenDrawerRemoteSession === next.onOpenDrawerRemoteSession
    && prev.onCloseDrawerRemoteSession === next.onCloseDrawerRemoteSession
    && prev.sessionGroups === next.sessionGroups
    && terminalPageRelayDevicesUiKey(prev.relayDevices) === terminalPageRelayDevicesUiKey(next.relayDevices)
    && terminalPageServerIdentityAliasInputsUiKey(prev.serverIdentityAliasInputs)
      === terminalPageServerIdentityAliasInputsUiKey(next.serverIdentityAliasInputs)
    && prev.onResize === next.onResize
    && prev.onTerminalInput === next.onTerminalInput
    && prev.onTerminalViewportChange === next.onTerminalViewportChange
    && prev.onLiveSessionIdsChange === next.onLiveSessionIdsChange
    && prev.onActiveBodySubscriptionSuppressedChange === next.onActiveBodySubscriptionSuppressedChange
    && prev.onImagePaste === next.onImagePaste
    && prev.onFileAttach === next.onFileAttach
    && prev.onOpenSettings === next.onOpenSettings
    && prev.onRequestRemoteScreenshot === next.onRequestRemoteScreenshot
    && prev.virtualMicSupported === next.virtualMicSupported
    && prev.virtualMicActive === next.virtualMicActive
    && prev.virtualMicPending === next.virtualMicPending
    && prev.virtualMicPttActive === next.virtualMicPttActive
    && prev.onToggleVirtualMic === next.onToggleVirtualMic
    && prev.onStartVirtualMicPtt === next.onStartVirtualMicPtt
    && prev.onStopVirtualMicPtt === next.onStopVirtualMicPtt
    && prev.onRequestRemoteWindowTargets === next.onRequestRemoteWindowTargets
    && prev.onRequestRemoteWindowStreamStart === next.onRequestRemoteWindowStreamStart
    && prev.onUpdateRemoteWindowStreamQuality === next.onUpdateRemoteWindowStreamQuality
    && prev.onSetRemoteWindowBrowserUserAgent === next.onSetRemoteWindowBrowserUserAgent
    && prev.onUpdateRemoteWindowFocus === next.onUpdateRemoteWindowFocus
    && prev.onStopRemoteWindowStream === next.onStopRemoteWindowStream
    && prev.onCloseRemoteWindowStream === next.onCloseRemoteWindowStream
    && prev.onSendRemoteWindowInput === next.onSendRemoteWindowInput
    && prev.onResizeRemoteWindowTarget === next.onResizeRemoteWindowTarget
    && prev.onRemoteWindowMessage === next.onRemoteWindowMessage
    && prev.onRemoteWindowInputOutcome === next.onRemoteWindowInputOutcome
    && prev.quickActions === next.quickActions
    && prev.shortcutActions === next.shortcutActions
    && prev.remoteWindowShortcutActions === next.remoteWindowShortcutActions
    && prev.onQuickActionInput === next.onQuickActionInput
    && prev.onQuickActionsChange === next.onQuickActionsChange
    && prev.onShortcutActionsChange === next.onShortcutActionsChange
    && prev.onRemoteWindowShortcutActionsChange === next.onRemoteWindowShortcutActionsChange
    && prev.sessionDraft === next.sessionDraft
    && prev.sessionDrafts === next.sessionDrafts
    && prev.onSessionDraftChange === next.onSessionDraftChange
    && prev.onSessionDraftSend === next.onSessionDraftSend
    && prev.scheduleState === next.scheduleState
    && prev.getScheduleState === next.getScheduleState
    && prev.onRequestScheduleList === next.onRequestScheduleList
    && prev.onUpsertScheduleJob === next.onUpsertScheduleJob
    && prev.onDeleteScheduleJob === next.onDeleteScheduleJob
    && prev.onToggleScheduleJob === next.onToggleScheduleJob
    && prev.onRunScheduleJobNow === next.onRunScheduleJobNow
    && prev.terminalThemeId === next.terminalThemeId
    && prev.terminalShellSkin === next.terminalShellSkin
    && prev.terminalFontSize === next.terminalFontSize
    && prev.terminalWidthMode === next.terminalWidthMode
    && prev.terminalSessionGroupLayoutMode === next.terminalSessionGroupLayoutMode
    && prev.sessionDrawerFilterConfig === next.sessionDrawerFilterConfig
    && prev.onSessionDrawerFilterConfigChange === next.onSessionDrawerFilterConfigChange
    && prev.onAuditRemoteSessions === next.onAuditRemoteSessions
    && prev.onTerminalWidthModeChange === next.onTerminalWidthModeChange
    && prev.resolveFileBrowserSessionPort === next.resolveFileBrowserSessionPort
    && prev.renderDebugConsole === next.renderDebugConsole
    && prev.renderSessionDrawer === next.renderSessionDrawer
    && prev.renderFileBrowser === next.renderFileBrowser
    && prev.renderRemoteWindow === next.renderRemoteWindow
    && prev.renderQuickBar === next.renderQuickBar
    && prev.renderTerminalShell === next.renderTerminalShell
    && prev.shortcutSmartSort === next.shortcutSmartSort
    && prev.shortcutFrequencyMap === next.shortcutFrequencyMap
    && prev.onShortcutUse === next.onShortcutUse
    && prev.pendingStreamLaunchIntent === next.pendingStreamLaunchIntent
  );
}

export const TerminalPage = ReactMemo(TerminalPageComponent, terminalPagePropsEqual);
