import type { WorkspaceEditorMode } from '../hooks/useWorkspaceEditor';
import type { SessionRenderBufferStore } from '../lib/session-render-buffer-store';
import type { RemoteWindowShortcutAction } from '../lib/remote-window-shortcut-actions';
import {
  resolveSessionInputEpoch,
  terminalPageActiveRuntimeStatusKey,
  terminalPageHeaderSessionsUiKey,
  terminalPageRelayDevicesUiKey,
  terminalPageServerIdentityAliasInputsUiKey,
} from './terminal-page-helpers';
import type { ResolveFileBrowserSessionPort, TerminalFileBrowserSlot } from '../lib/plugin-file-browser/file-browser-contract';
import type { TerminalRemoteWindowSlot } from '../lib/plugin-remote-window/remote-window-contract';
import type { TerminalQuickBarSlot } from '../lib/plugin-quickbar/quickbar-contract';
import type { TerminalShellUiSlot } from '../lib/plugin-terminal-shell/terminal-shell-contract';
import type { TerminalDebugOverlaySlot } from '../lib/plugin-debug-console/debug-console-contract';
import type { TerminalFontSize, TerminalShellSkin } from '../lib/bridge-settings';
import type { ServerIdentityInput } from '../lib/server-identity';
import type { TerminalSessionGroupLayoutMode } from '../lib/terminal-layout-profile';
import type {
  QuickAction,
  Host,
  RemoteScreenshotCapture,
  RemoteScreenshotRequestPayload,
  RemoteScreenshotStatusPayload,
  PasteImageStartPayload,
  RemoteWindowInputEventPayload,
  RemoteWindowStreamQualityRequestPayload,
  RemoteWindowStreamQualityResultPayload,
  RemoteWindowStreamPurpose,
  RemoteWindowStreamTargetManifest,
  RemoteWindowBrowserUserAgent,
  RemoteWindowStreamTargetsResponsePayload,
  RemoteWindowUnlockRequestPayload,
  RemoteWindowUnlockResponsePayload,
  RemoteWindowVideoProfile,
  Session,
  SessionDebugOverlayMetrics,
  SessionGroupHistory,
  SessionScheduleState,
  ScheduleJobDraft,
  TerminalResizeHandler,
  TerminalShortcutAction,
  TerminalViewportChangeHandler,
  TerminalWidthMode,
  TraversalRelayDeviceSnapshot,
} from '../lib/types';
import type { AndroidWorkspaceState } from '../lib/types';
import type { RemoteWindowReceiverStartResult } from '../lib/remote-window-receiver-runtime';
import type { TraversalDiagnostics } from '../lib/traversal/types';
import type {
  RemoteWindowControlMessage,
  RemoteWindowInputDeliveryOutcomeV1,
  WorkspacePreparation,
} from '../lib/remote-window-message-runtime';

export type DrawerRemoteSessionTarget = {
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

export interface TerminalPageProps {
  workspaceTabHidden?: boolean;
  workspaceEditing?: boolean;
  workspaceCandidate?: boolean;
  workspaceCandidateGroupIds?: ReadonlySet<string>;
  workspaceGroupRevisions?: Readonly<Record<string, string>>;
  onWorkspaceReady?: (group: string) => void;
  onWorkspacePrepared?: (group: string, control: import('../hooks/useWorkspaceEditor').WorkspaceControl) => void;
  onWorkspaceFailure?: (error: string, conflict?: import('../hooks/useWorkspaceEditor').WorkspaceLayoutConflict) => void;
  onEditWorkspace?: () => void;
  workspaceHosts?: Host[];
  workspaceControls?: Session[];
  onPrepareStreamHost?: (host: Host, options?: { forceReconnect?: boolean }) => string | void;
  workspaceAutoRestore?: boolean;
  onWorkspaceAutoRestore?: (enabled: boolean) => void;
  onWorkspaceClose?: (id: string) => void;
  onWorkspaceExit?: () => void;
  onWorkspaceStreamPlaying?: (workspaceId: string, paneId: string, tabId: string, targetId: string, title: string,
    appBundleId?: string, ownerName?: string) => void;
  workspaceId?: string;
  workspaceLayout?: AndroidWorkspaceState;
  workspaceTabs?: Array<{ id: string; title: string; active: boolean }>;
  onWorkspaceLayoutChange?: (layout: AndroidWorkspaceState) => void;
  onWorkspaceSelect?: (id: string) => void;
  onWorkspaceAdd?: () => void;
  onAddWorkspaceContent?: (paneId: string, layoutOverride?: AndroidWorkspaceState, options?: { multiSelect?: boolean; mode?: WorkspaceEditorMode }) => void;
  floatingWindowActive?: boolean;
  floatingPaneId?: string | null;
  floatingInputActive?: boolean;
  onFocusWorkspace?: () => void;
  onToggleFloatingWindow?: () => void;
  onDetachPaneToFloating?: (paneId: string) => void;
  appForegroundActive?: boolean;
  sessions: Session[];
  sessionGroups?: SessionGroupHistory[];
  activeSession: Session | null;
  streamSession?: Session | null;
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
  renderFileBrowser?: TerminalFileBrowserSlot['render'];
  renderRemoteWindow?: TerminalRemoteWindowSlot['render'];
  openRemoteWindowInResourceDrawer?: boolean;
  renderQuickBar?: TerminalQuickBarSlot['render'];
  renderTerminalShell?: TerminalShellUiSlot['render'];
  onOpenConnections: (entryMode?: 'stream') => void;
  pipBlocked?: boolean;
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
  onStreamPlaying?: (sessionId: string, target: RemoteWindowStreamTargetManifest) => void;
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
  onOpenMonitor?: () => void;
  onOpenFileHub?: () => void;
  onUploadScreenshotToFileHub?: (file: File) => Promise<{ ok: boolean; message: string }>;
  onOpenFileHubForPane?: (paneId: string) => void;
  onOpenClipboardHub?: () => void;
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
  onRequestRemoteClipboardText?: (sessionId: string) => Promise<string>;
  onRequestRemoteWindowTargets?: (
    sessionId: string,
  ) => Promise<RemoteWindowStreamTargetsResponsePayload>;
  onRequestRemoteWindowStreamStart?: (
    sessionId: string,
    target: RemoteWindowStreamTargetManifest,
    streamId: string,
    options: { videoProfile: RemoteWindowVideoProfile; purpose?: RemoteWindowStreamPurpose; takeover?: boolean; manualConnect?: boolean; iceTransportPolicy?: 'all' | 'relay'; networkPathHint?: 'lan' | 'wan'; networkPriorityPreference?: 'lan' | 'wan'; workspaceSlotId?: string; evictStreamId?: string; joinGroupId?: string; selectedTargets?: RemoteWindowStreamTargetManifest[]; workspaceAtlasSlots?: number[]; primaryTargetIds?: string[]; atlasPolicyOverride?: import('@zterm/shared').AtlasPolicyOverride; workspacePreparation?: WorkspacePreparation },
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
    revision?: number,
    confirmWorkspaceFocus?: boolean,
    atlasOptions?: { primaryTargetIds?: string[]; atlasPolicyOverride?: import('@zterm/shared').AtlasPolicyOverride },
  ) => void;
  onStopRemoteWindowStream?: (sessionId: string, streamId: string) => unknown;
  onCloseRemoteWindowStream?: (sessionId: string, streamId: string, targetId: string) => unknown;
  onUnlockRemoteWindowHost?: (
    sessionId: string,
    request: Omit<RemoteWindowUnlockRequestPayload, 'requestId'>,
  ) => Promise<RemoteWindowUnlockResponsePayload>;
  onSendRemoteWindowInput?: (
    sessionId: string,
    payload: Omit<RemoteWindowInputEventPayload, 'requestId'>,
  ) => void;
  onResizeRemoteWindowTarget?: (
    sessionId: string,
    payload: Omit<RemoteWindowInputEventPayload, 'requestId'>,
  ) => string;
  onSendRemoteWindowStageControl?: (
    sessionId: string,
    type:
      | 'remote-window-stage-relayout-request'
      | 'remote-window-stage-font-scale-request'
      | 'remote-window-atlas-bandwidth-set'
      | 'remote-window-move-app-to-display-request'
      | 'remote-window-stream-heartbeat'
      | 'remote-window-encoder-priority-request'
      | 'remote-audio-start'
      | 'remote-audio-stop'
      | 'remote-window-host-privacy-set',
    payload: Record<string, unknown>,
  ) => boolean | void;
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
  onAuditRemoteSessions?: (reason: 'drawer-open') => Promise<void> | void;
}

export interface ScheduleComposerTarget {
  sessionId: string;
  sessionName: string;
  nonce: number;
  seedText: string;
}

export function terminalPagePropsEqual(
  prev: Readonly<TerminalPageProps>,
  next: Readonly<TerminalPageProps>,
) {
  return (
    prev.appForegroundActive === next.appForegroundActive
    && prev.workspaceId === next.workspaceId
    && prev.workspaceTabHidden === next.workspaceTabHidden
    && prev.workspaceEditing === next.workspaceEditing
    && prev.workspaceCandidate === next.workspaceCandidate
    && prev.workspaceCandidateGroupIds === next.workspaceCandidateGroupIds
    && prev.workspaceGroupRevisions === next.workspaceGroupRevisions
    && prev.onWorkspaceReady === next.onWorkspaceReady
    && prev.onWorkspacePrepared === next.onWorkspacePrepared
    && prev.onWorkspaceFailure === next.onWorkspaceFailure
    && prev.onEditWorkspace === next.onEditWorkspace
    && prev.workspaceHosts === next.workspaceHosts
    && prev.workspaceControls === next.workspaceControls
    && prev.workspaceAutoRestore === next.workspaceAutoRestore
    && prev.workspaceLayout === next.workspaceLayout
    && prev.workspaceTabs === next.workspaceTabs
    && prev.onWorkspaceLayoutChange === next.onWorkspaceLayoutChange
    && prev.onWorkspaceSelect === next.onWorkspaceSelect
    && prev.onWorkspaceAdd === next.onWorkspaceAdd
    && prev.onAddWorkspaceContent === next.onAddWorkspaceContent
    && prev.floatingWindowActive === next.floatingWindowActive
    && prev.floatingPaneId === next.floatingPaneId
    && prev.floatingInputActive === next.floatingInputActive
    && prev.onFocusWorkspace === next.onFocusWorkspace
    && prev.onToggleFloatingWindow === next.onToggleFloatingWindow
    && prev.onDetachPaneToFloating === next.onDetachPaneToFloating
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
    && prev.pipBlocked === next.pipBlocked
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
    && prev.onOpenMonitor === next.onOpenMonitor
    && prev.onOpenFileHub === next.onOpenFileHub
    && prev.onUploadScreenshotToFileHub === next.onUploadScreenshotToFileHub
    && prev.onOpenFileHubForPane === next.onOpenFileHubForPane
    && prev.onOpenClipboardHub === next.onOpenClipboardHub
    && prev.onRequestRemoteScreenshot === next.onRequestRemoteScreenshot
    && prev.virtualMicSupported === next.virtualMicSupported
    && prev.virtualMicActive === next.virtualMicActive
    && prev.virtualMicPending === next.virtualMicPending
    && prev.virtualMicPttActive === next.virtualMicPttActive
    && prev.onToggleVirtualMic === next.onToggleVirtualMic
    && prev.onStartVirtualMicPtt === next.onStartVirtualMicPtt
    && prev.onStopVirtualMicPtt === next.onStopVirtualMicPtt
    && prev.onRequestRemoteClipboardText === next.onRequestRemoteClipboardText
    && prev.onRequestRemoteWindowTargets === next.onRequestRemoteWindowTargets
    && prev.onRequestRemoteWindowStreamStart === next.onRequestRemoteWindowStreamStart
    && prev.onUpdateRemoteWindowStreamQuality === next.onUpdateRemoteWindowStreamQuality
    && prev.onSetRemoteWindowBrowserUserAgent === next.onSetRemoteWindowBrowserUserAgent
    && prev.onUpdateRemoteWindowFocus === next.onUpdateRemoteWindowFocus
    && prev.onStopRemoteWindowStream === next.onStopRemoteWindowStream
    && prev.onCloseRemoteWindowStream === next.onCloseRemoteWindowStream
    && prev.onUnlockRemoteWindowHost === next.onUnlockRemoteWindowHost
    && prev.onSendRemoteWindowInput === next.onSendRemoteWindowInput
    && prev.onResizeRemoteWindowTarget === next.onResizeRemoteWindowTarget
    && prev.onSendRemoteWindowStageControl === next.onSendRemoteWindowStageControl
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
    && prev.onAuditRemoteSessions === next.onAuditRemoteSessions
    && prev.onTerminalWidthModeChange === next.onTerminalWidthModeChange
    && prev.resolveFileBrowserSessionPort === next.resolveFileBrowserSessionPort
    && prev.renderDebugConsole === next.renderDebugConsole
    && prev.renderFileBrowser === next.renderFileBrowser
    && prev.renderRemoteWindow === next.renderRemoteWindow
    && prev.renderQuickBar === next.renderQuickBar
    && prev.renderTerminalShell === next.renderTerminalShell
    && prev.shortcutSmartSort === next.shortcutSmartSort
    && prev.shortcutFrequencyMap === next.shortcutFrequencyMap
    && prev.onShortcutUse === next.onShortcutUse
    && prev.pendingStreamLaunchIntent === next.pendingStreamLaunchIntent
    && prev.onStreamPlaying === next.onStreamPlaying
    && prev.streamSession === next.streamSession
  );
}
