//! Authoritative V1 Client & Bridge Ontology, Operation Catalog (`Catalog::bind`),
//! Compiled `CompositeChip` (`#[compile_chips(typed)]`) Linear Chains, and `inspect_dagpipe` Introspection.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::catalog::{checked, Catalog, Operation};
use pipeline_runtime::ontology::{
    BoundRelation, Chip, CompositeChip, Effect, ObjectRule, Ontology, Ownership, RelationRule,
    StaticChain,
};
use serde_json::{json, Map, Value};
use std::sync::OnceLock;

pub type BridgeOperation = Operation<String, serde_json::Result<Value>>;

// @table:objects module=zterm_dagpipe
pub const OBJECTS: &[ObjectRule] = &[
    ObjectRule::new(
        "ClientApp",
        "clientId",
        "CompositionRoot",
        "AppShell",
        "composition_root",
        false,
    ),
    ObjectRule::new(
        "RelayAccount",
        "accountId",
        "RelayAccountClient",
        "RelayDirectoryView",
        "relay_account",
        true,
    ),
    ObjectRule::new(
        "ConnectionTarget",
        "targetKey",
        "AndroidConnectionService",
        "ConnectionSnapshot",
        "connection_service",
        true,
    ),
    ObjectRule::new(
        "MuxSession",
        "muxSessionId",
        "SessionChannelMux",
        "MuxStatusView",
        "connection",
        true,
    ),
    ObjectRule::new(
        "TerminalSessionChannel",
        "channelId",
        "SessionRuntime",
        "TerminalShellView",
        "session_runtime",
        true,
    ),
    ObjectRule::new(
        "BufferWindow",
        "sessionId",
        "BufferManager",
        "DomRendererView",
        "buffer_manager",
        true,
    ),
    ObjectRule::new(
        "InputBatch",
        "batchId",
        "ReliableInputQueue",
        "MuxChannelSend",
        "reliable_input",
        true,
    ),
    ObjectRule::new(
        "FileTransferJob",
        "transferId",
        "FileTransferClient",
        "FileBrowserView",
        "file_transfer",
        true,
    ),
    ObjectRule::new(
        "AttachmentDelivery",
        "attachmentId",
        "AttachmentDeliveryClient",
        "AttachmentHistoryView",
        "attachment_delivery",
        true,
    ),
    ObjectRule::new(
        "RemoteWindowOverlay",
        "targetId",
        "RemoteWindowController",
        "RemoteWindowCanvas",
        "remote_window",
        true,
    ),
    ObjectRule::new(
        "PluginRegistration",
        "pluginId",
        "PluginHost",
        "PluginSlotView",
        "plugin_host",
        true,
    ),
    ObjectRule::new(
        "ControlCommandExecution",
        "commandId",
        "ClientControlCenter",
        "ControlAuditLedger",
        "control_center",
        true,
    ),
    ObjectRule::new(
        "ConfigBundle",
        "configId",
        "ConfigTransfer",
        "SettingsExportView",
        "config_transfer",
        true,
    ),
    ObjectRule::new(
        "ReleaseArtifact",
        "version",
        "ReleaseUpdateClient",
        "UpdatePromptView",
        "release",
        true,
    ),
    ObjectRule::new(
        "DebugSession",
        "leaseId",
        "DebugHub",
        "ObservabilityExport",
        "observability",
        true,
    ),
    ObjectRule::new(
        "ForegroundMediaHealth",
        "targetId",
        "useRemoteWindowPlayback",
        "RemoteWindowCanvas",
        "remote_window_playback",
        true,
    ),
    ObjectRule::new(
        "RemoteWindowOrientationProjection",
        "targetId",
        "useRemoteWindowViewport",
        "RemoteWindowCanvas",
        "android_remote_window_viewport",
        false,
    ),
    ObjectRule::new(
        "RemoteWindowFloatingDock",
        "dockId",
        "useRemoteWindowFloatingDock",
        "RemoteWindowBottomDocks",
        "remote_window_docks",
        false,
    ),
    ObjectRule::new(
        "PcVirtualKeyboard",
        "modifierKey",
        "RemoteWindowBottomDocks",
        "RemoteWindowBottomDocks",
        "remote_window_docks",
        false,
    ),
    ObjectRule::new(
        "RemoteWindowStage",
        "targetId",
        "remote-window-overlay-helpers",
        "RemoteWindowOverlay",
        "remote_window",
        false,
    ),
    ObjectRule::new(
        "RemoteWindowLockedModePolicy",
        "targetId",
        "remote-window-overlay-helpers",
        "RemoteWindowOverlay",
        "remote_window_overlay_helpers",
        false,
    ),
    ObjectRule::new(
        "ImagePasteMuxSession",
        "muxSessionId",
        "session-context-transfer-runtime",
        "SessionContext",
        "android_session_transfer",
        false,
    ),
    ObjectRule::new(
        "AttachmentBatchDownloadPolicy",
        "batchId",
        "image-viewer-touch-table",
        "ImageViewer",
        "image_viewer_touch_table",
        false,
    ),
    ObjectRule::new(
        "VisibleNonGapRepairLedger",
        "sessionId",
        "session-tail-refresh-store",
        "TerminalShellView",
        "session_tail_refresh_store",
        true,
    ),
    ObjectRule::new(
        "VisibleNonGapRepairPolicy",
        "sessionId",
        "session-tail-refresh-store",
        "TerminalShellView",
        "session_tail_refresh_store",
        false,
    ),
    ObjectRule::new(
        "HomeStreamRecoverySource",
        "targetKey",
        "connections-page-helpers",
        "ConnectionsPage",
        "connections_page_helpers",
        false,
    ),
    ObjectRule::new(
        "StreamMachineActivationPolicy",
        "targetKey",
        "connections-page-helpers",
        "ConnectionsPage",
        "connections_page_helpers",
        false,
    ),
    ObjectRule::new(
        "StreamCatalogPostLoadPolicy",
        "targetKey",
        "connections-page-helpers",
        "ConnectionsPage",
        "connections_page_helpers",
        false,
    ),
    ObjectRule::new(
        "ControlCommandAdmission",
        "commandId",
        "ClientControlCenter",
        "ControlAuditLedger",
        "control_center",
        false,
    ),
    ObjectRule::new(
        "RemoteWindowComposer",
        "targetId",
        "RemoteWindowBottomDocks",
        "RemoteWindowBottomDocks",
        "remote_window_composer",
        false,
    ),
    ObjectRule::new(
        "WorkspaceFocus",
        "paneId",
        "WorkspaceControls",
        "WorkspaceControls",
        "workspace-controls",
        false,
    ),
    ObjectRule::new(
        "WorkspaceFlow",
        "attemptId",
        "useWorkspaceEditor",
        "WorkspaceLayoutEditor",
        "workspace_editor",
        true,
    ),
    ObjectRule::new(
        "WorkspaceTerminalTarget",
        "paneId",
        "useWorkspaceEditor",
        "TerminalShellView",
        "workspace_editor",
        false,
    ),
    ObjectRule::new(
        "WorkspaceCommit",
        "attemptId",
        "useWorkspaceEditor",
        "WorkspaceLayoutEditor",
        "workspace_editor",
        false,
    ),
    ObjectRule::new(
        "WorkspaceMutation",
        "paneId",
        "useWorkspaceEditor",
        "WorkspaceLayoutEditor",
        "workspace_editor",
        false,
    ),
    ObjectRule::new(
        "WorkspaceBinding",
        "paneId",
        "useWorkspaceEditor",
        "WorkspaceLayoutEditor",
        "workspace_editor",
        false,
    ),
    ObjectRule::new(
        "WorkspaceComposition",
        "groupId",
        "workspace-composition",
        "WorkspaceStreamPane",
        "workspace_composition",
        false,
    ),
    ObjectRule::new(
        "QuadPane",
        "paneId",
        "workspace-split-tree",
        "WorkspaceLayoutEditor",
        "workspace_split_tree",
        false,
    ),
    ObjectRule::new(
        "WorkspaceLayoutEditor",
        "editorId",
        "WorkspaceLayoutEditor",
        "WorkspaceLayoutEditor",
        "workspace_layout_editor",
        true,
    ),
    ObjectRule::new(
        "WorkspaceLayoutApply",
        "editorId",
        "WorkspaceLayoutEditor",
        "WorkspaceLayoutEditor",
        "workspace_layout_editor",
        false,
    ),
    ObjectRule::new(
        "WorkspaceLayoutSave",
        "presetName",
        "WorkspaceLayoutLibrary",
        "WorkspaceLayoutLibrary",
        "workspace_layout_editor",
        false,
    ),
    ObjectRule::new(
        "WorkspaceStreamSelection",
        "slot",
        "WorkspaceStreamPane",
        "WorkspaceStreamPane",
        "workspace-stream-pane",
        false,
    ),
    ObjectRule::new(
        "WorkspaceHostDisplay",
        "slot",
        "WorkspaceStreamPane",
        "WorkspaceStreamPane",
        "workspace-stream-pane",
        false,
    ),
    ObjectRule::new(
        "WorkspacePreparation",
        "slot",
        "WorkspaceStreamPane",
        "WorkspaceStreamPane",
        "workspace-stream-pane",
        false,
    ),
    ObjectRule::new(
        "WorkspacePickerNavigation",
        "sourceId",
        "connections-page-policy",
        "ConnectionsWorkspacePickerSection",
        "connections_page_policy",
        false,
    ),
    ObjectRule::new(
        "WorkspacePickerContentPlan",
        "sourceId",
        "connections-page-policy",
        "ConnectionsWorkspacePickerSection",
        "connections_page_policy",
        false,
    ),
    ObjectRule::new(
        "StreamCatalogLaunchResolution",
        "targetKey",
        "connections-page-policy",
        "ConnectionsPage",
        "connections_page_policy",
        false,
    ),
    ObjectRule::new(
        "WorkspaceVirtualDisplayAdmission",
        "streamTargetId",
        "connections-page-policy",
        "ConnectionsWorkspacePickerSection",
        "connections_page_policy",
        false,
    ),
    ObjectRule::new(
        "TerminalPaneAttachAdmission",
        "paneId",
        "terminal-page-policy",
        "TerminalPage",
        "terminal_page_policy",
        false,
    ),
    ObjectRule::new(
        "TerminalTabSwipePolicy",
        "sessionId",
        "terminal-page-policy",
        "TerminalPage",
        "terminal_page_policy",
        false,
    ),
    ObjectRule::new(
        "TerminalWorkspacePaneClose",
        "paneId",
        "terminal-page-policy",
        "TerminalWorkspaceStageProjection",
        "terminal_page_policy",
        false,
    ),
    ObjectRule::new(
        "MuxChannelCloseDisposition",
        "channelId",
        "session-transport-failure-chips",
        "SessionContext",
        "session_transport_failure_chips",
        false,
    ),
    ObjectRule::new(
        "MuxChannelControlStatusOutcome",
        "channelId",
        "session-transport-failure-chips",
        "SessionContext",
        "session_transport_failure_chips",
        false,
    ),
    ObjectRule::new(
        "TargetSocketFailureRoute",
        "targetKey",
        "session-transport-failure-chips",
        "SessionContext",
        "session_transport_failure_chips",
        false,
    ),
    ObjectRule::new(
        "TargetMuxChannelFailurePlan",
        "channelId",
        "session-transport-failure-chips",
        "SessionContext",
        "session_transport_failure_chips",
        false,
    ),
    ObjectRule::new(
        "BufferHeadPullPolicy",
        "sessionId",
        "session-buffer-sync-chips",
        "SessionBufferStore",
        "session_buffer_sync_chips",
        false,
    ),
    ObjectRule::new(
        "BufferPullSuppressionPolicy",
        "sessionId",
        "session-buffer-sync-chips",
        "SessionBufferStore",
        "session_buffer_sync_chips",
        false,
    ),
    ObjectRule::new(
        "BufferSyncEpochGate",
        "sessionId",
        "session-buffer-sync-chips",
        "SessionBufferStore",
        "session_buffer_sync_chips",
        false,
    ),
    ObjectRule::new(
        "BufferPostApplyFollowup",
        "sessionId",
        "session-buffer-sync-chips",
        "SessionBufferStore",
        "session_buffer_sync_chips",
        false,
    ),
    ObjectRule::new(
        "SavedConnectionOpenRoute",
        "hostId",
        "session-open-action-chips",
        "useSessionOpenActions",
        "session_open_action_chips",
        false,
    ),
    ObjectRule::new(
        "RemoteCatalogSessionPick",
        "targetKey",
        "session-open-action-chips",
        "useSessionOpenActions",
        "session_open_action_chips",
        false,
    ),
    ObjectRule::new(
        "QuickTabOpenRoute",
        "paneId",
        "session-open-action-chips",
        "useSessionOpenActions",
        "session_open_action_chips",
        false,
    ),
    ObjectRule::new(
        "StreamControlHostPreparation",
        "sessionId",
        "session-open-action-chips",
        "useSessionOpenActions",
        "session_open_action_chips",
        false,
    ),
    ObjectRule::new(
        "FileDownloadStartAdmission",
        "transferId",
        "file-transfer-session-chips",
        "FileTransferSessionRuntime",
        "file_transfer_session_chips",
        false,
    ),
    ObjectRule::new(
        "FilePreviewChunkAdmission",
        "transferId",
        "file-transfer-session-chips",
        "FileTransferSessionRuntime",
        "file_transfer_session_chips",
        false,
    ),
    ObjectRule::new(
        "FileDownloadChunkAdmission",
        "transferId",
        "file-transfer-session-chips",
        "FileTransferSessionRuntime",
        "file_transfer_session_chips",
        false,
    ),
    ObjectRule::new(
        "FileDownloadCompletionPolicy",
        "transferId",
        "file-transfer-session-chips",
        "FileTransferSessionRuntime",
        "file_transfer_session_chips",
        false,
    ),
    ObjectRule::new(
        "RemoteWindowInputEnqueuePlan",
        "sequence",
        "remote-window-message-chips",
        "RemoteWindowMessageRuntime",
        "remote_window_message_chips",
        false,
    ),
    ObjectRule::new(
        "RemoteWindowInputAckDisposition",
        "sequence",
        "remote-window-message-chips",
        "RemoteWindowMessageRuntime",
        "remote_window_message_chips",
        false,
    ),
    ObjectRule::new(
        "RemoteWindowWorkspaceAtlasVerification",
        "streamId",
        "remote-window-message-chips",
        "RemoteWindowMessageRuntime",
        "remote_window_message_chips",
        false,
    ),
    ObjectRule::new(
        "RemoteWindowQualitySettlePolicy",
        "streamId",
        "remote-window-message-chips",
        "RemoteWindowMessageRuntime",
        "remote_window_message_chips",
        false,
    ),
    ObjectRule::new(
        "MuxChannelOpenIntentAdmission",
        "channelId",
        "session-transport-mux-chips",
        "SessionTransportRuntime",
        "session_transport_mux_chips",
        false,
    ),
    ObjectRule::new(
        "MuxChannelOpenedAdmission",
        "channelId",
        "session-transport-mux-chips",
        "SessionTransportRuntime",
        "session_transport_mux_chips",
        false,
    ),
    ObjectRule::new(
        "MuxReadyChannelDispatchGate",
        "muxSessionId",
        "session-transport-mux-chips",
        "SessionTransportRuntime",
        "session_transport_mux_chips",
        false,
    ),
    ObjectRule::new(
        "SessionConnectReuseDisposition",
        "sessionId",
        "session-lifecycle-policy-chips",
        "SessionContext",
        "session_lifecycle_policy_chips",
        false,
    ),
    ObjectRule::new(
        "SessionCloseDispositionPolicy",
        "sessionId",
        "session-lifecycle-policy-chips",
        "SessionContext",
        "session_lifecycle_policy_chips",
        false,
    ),
    ObjectRule::new(
        "SessionScheduleReconnectGate",
        "sessionId",
        "session-lifecycle-policy-chips",
        "SessionContext",
        "session_lifecycle_policy_chips",
        false,
    ),
    ObjectRule::new(
        "RemoteWindowZoomCapturePolicy",
        "targetId",
        "remote-window-video-quality-chips",
        "RemoteWindowOverlay",
        "remote_window_video_quality_chips",
        false,
    ),
    ObjectRule::new(
        "RemoteWindowVideoPressureClassification",
        "streamId",
        "remote-window-video-quality-chips",
        "RemoteWindowQualityController",
        "remote_window_video_quality_chips",
        false,
    ),
    ObjectRule::new(
        "RemoteWindowVideoAdaptiveStepPolicy",
        "streamId",
        "remote-window-video-quality-chips",
        "RemoteWindowQualityController",
        "remote_window_video_quality_chips",
        false,
    ),
    ObjectRule::new(
        "RemoteWindowInitialNetworkTier",
        "targetId",
        "remote-window-video-quality-chips",
        "RemoteWindowQualityController",
        "remote_window_video_quality_chips",
        false,
    ),
    ObjectRule::new(
        "RelayHttpRouteAdmission",
        "routeId",
        "relay-server-chips",
        "TraversalRelayServer",
        "relay_server_chips",
        false,
    ),
    ObjectRule::new(
        "RelayHostRegistrationAdmission",
        "hostId",
        "relay-server-chips",
        "TraversalRelayServer",
        "relay_server_chips",
        false,
    ),
    ObjectRule::new(
        "RelayClientPeerLeaseResolution",
        "peerId",
        "relay-server-chips",
        "TraversalRelayServer",
        "relay_server_chips",
        false,
    ),
    ObjectRule::new(
        "RelayHostEnvelopeRoute",
        "peerId",
        "relay-server-chips",
        "TraversalRelayServer",
        "relay_server_chips",
        false,
    ),
    ObjectRule::new(
        "RemoteWindowDraftAckSettlement",
        "sequence",
        "remote-window-bottom-docks-policy",
        "RemoteWindowBottomDocks",
        "remote_window_bottom_docks_policy",
        false,
    ),
    ObjectRule::new(
        "RemoteWindowBottomDockOcclusionPlan",
        "targetId",
        "remote-window-bottom-docks-policy",
        "RemoteWindowBottomDocks",
        "remote_window_bottom_docks_policy",
        false,
    ),
    ObjectRule::new(
        "RemoteWindowPcKeyDispatchPolicy",
        "code",
        "remote-window-bottom-docks-policy",
        "RemoteWindowBottomDocks",
        "remote_window_bottom_docks_policy",
        false,
    ),
    ObjectRule::new(
        "QuickBarShellSurfacePolicy",
        "sessionId",
        "terminal-quickbar-policy",
        "TerminalQuickBar",
        "terminal_quickbar_policy",
        false,
    ),
    ObjectRule::new(
        "QuickBarDraftSyncPolicy",
        "sessionId",
        "terminal-quickbar-policy",
        "TerminalQuickBar",
        "terminal_quickbar_policy",
        false,
    ),
    ObjectRule::new(
        "QuickBarSplitToolProjection",
        "sessionId",
        "terminal-quickbar-policy",
        "TerminalQuickBar",
        "terminal_quickbar_policy",
        false,
    ),
    ObjectRule::new(
        "QuickBarFileAttachDisposition",
        "sessionId",
        "terminal-quickbar-policy",
        "TerminalQuickBar",
        "terminal_quickbar_policy",
        false,
    ),
    ObjectRule::new(
        "RemoteWindowSurfaceSourceProjection",
        "targetId",
        "remote-window-surface-input-policy",
        "useRemoteWindowSurfaceInput",
        "remote_window_surface_input_policy",
        false,
    ),
    ObjectRule::new(
        "RemoteWindowSurfacePinchDisposition",
        "pointerId",
        "remote-window-surface-input-policy",
        "useRemoteWindowSurfaceInput",
        "remote_window_surface_input_policy",
        false,
    ),
    ObjectRule::new(
        "RemoteWindowClassicDoubleTapPolicy",
        "pointerId",
        "remote-window-surface-input-policy",
        "useRemoteWindowSurfaceInput",
        "remote_window_surface_input_policy",
        false,
    ),
    ObjectRule::new(
        "RemoteWindowSurfaceWheelRoute",
        "targetId",
        "remote-window-surface-input-policy",
        "useRemoteWindowSurfaceInput",
        "remote_window_surface_input_policy",
        false,
    ),
    ObjectRule::new(
        "TargetNetworkSignalSweepPlan",
        "source",
        "session-transport-orchestration-chips",
        "SessionTransportOrchestrationRuntime",
        "session_transport_orchestration_chips",
        false,
    ),
    ObjectRule::new(
        "TargetNetworkProbeTargetAdmission",
        "targetKey",
        "session-transport-orchestration-chips",
        "SessionTransportOrchestrationRuntime",
        "session_transport_orchestration_chips",
        false,
    ),
    ObjectRule::new(
        "TargetNetworkProbeFailureRoute",
        "targetKey",
        "session-transport-orchestration-chips",
        "SessionTransportOrchestrationRuntime",
        "session_transport_orchestration_chips",
        false,
    ),
    ObjectRule::new(
        "SessionLiveBufferAdmissionPolicy",
        "sessionId",
        "session-transport-orchestration-chips",
        "SessionTransportOrchestrationRuntime",
        "session_transport_orchestration_chips",
        false,
    ),
    ObjectRule::new(
        "TerminalMirrorFixedScaleBounds",
        "sessionId",
        "terminal-view-policy",
        "TerminalView",
        "terminal_view_policy",
        false,
    ),
    ObjectRule::new(
        "TerminalFollowScrollGuardPolicy",
        "sessionId",
        "terminal-view-policy",
        "TerminalView",
        "terminal_view_policy",
        false,
    ),
    ObjectRule::new(
        "TerminalSurfaceClickDisposition",
        "sessionId",
        "terminal-view-policy",
        "TerminalView",
        "terminal_view_policy",
        false,
    ),
    ObjectRule::new(
        "TerminalSurfaceLayerStylePlan",
        "sessionId",
        "terminal-view-policy",
        "TerminalView",
        "terminal_view_policy",
        false,
    ),
    ObjectRule::new(
        "SessionDrawerFocusRestorePolicy",
        "drawerId",
        "terminal-session-drawer-policy",
        "TerminalSessionDrawerContent",
        "terminal_session_drawer_policy",
        false,
    ),
    ObjectRule::new(
        "SessionDrawerSwipeClosePolicy",
        "drawerId",
        "terminal-session-drawer-policy",
        "TerminalSessionDrawerContent",
        "terminal_session_drawer_policy",
        false,
    ),
    ObjectRule::new(
        "SessionDrawerFolderRowProjection",
        "folderCwd",
        "terminal-session-drawer-policy",
        "TerminalSessionDrawerContent",
        "terminal_session_drawer_policy",
        false,
    ),
    ObjectRule::new(
        "SessionDrawerEmptyStatePolicy",
        "drawerId",
        "terminal-session-drawer-policy",
        "TerminalSessionDrawerContent",
        "terminal_session_drawer_policy",
        false,
    ),
    ObjectRule::new(
        "TmuxPickerRefreshAdmission",
        "targetKey",
        "tmux-session-picker-policy",
        "TmuxSessionPickerSheet",
        "tmux_session_picker_policy",
        false,
    ),
    ObjectRule::new(
        "TmuxPickerCreateSessionPolicy",
        "sessionName",
        "tmux-session-picker-policy",
        "TmuxSessionPickerSheet",
        "tmux_session_picker_policy",
        false,
    ),
    ObjectRule::new(
        "TmuxPickerRenameSubmitRoute",
        "sessionName",
        "tmux-session-picker-policy",
        "TmuxSessionPickerSheet",
        "tmux_session_picker_policy",
        false,
    ),
    ObjectRule::new(
        "TmuxPickerRowViewProjection",
        "sessionName",
        "tmux-session-picker-policy",
        "TmuxSessionPickerSheet",
        "tmux_session_picker_policy",
        false,
    ),
    ObjectRule::new(
        "SettingsDiagnosticsUploadTargetPlan",
        "configId",
        "settings-page-policy",
        "SettingsPage",
        "settings_page_policy",
        false,
    ),
    ObjectRule::new(
        "SettingsUpdateManifestAutoSync",
        "version",
        "settings-page-policy",
        "SettingsPage",
        "settings_page_policy",
        false,
    ),
    ObjectRule::new(
        "SettingsLivePreviewReconcilePolicy",
        "configId",
        "settings-page-policy",
        "SettingsPage",
        "settings_page_policy",
        false,
    ),
    ObjectRule::new(
        "SettingsSaveCommitDisposition",
        "configId",
        "settings-page-policy",
        "SettingsPage",
        "settings_page_policy",
        false,
    ),
    ObjectRule::new(
        "FileBrowserEntryOpenDisposition",
        "entryName",
        "file-transfer-sheet-policy",
        "FileTransferSheet",
        "file_transfer_sheet_policy",
        false,
    ),
    ObjectRule::new(
        "FileVerificationFastPathPolicy",
        "transferId",
        "file-transfer-sheet-policy",
        "FileTransferSheet",
        "file_transfer_sheet_policy",
        false,
    ),
    ObjectRule::new(
        "FileRemotePanelStateProjection",
        "remotePath",
        "file-transfer-sheet-policy",
        "FileTransferSheet",
        "file_transfer_sheet_policy",
        false,
    ),
    ObjectRule::new(
        "FileLocalPanelStateProjection",
        "localPath",
        "file-transfer-sheet-policy",
        "FileTransferSheet",
        "file_transfer_sheet_policy",
        false,
    ),
    ObjectRule::new(
        "RelayMachineChallengeVerification",
        "requestId",
        "relay-store-chips",
        "TraversalRelayStore",
        "relay_store_chips",
        false,
    ),
    ObjectRule::new(
        "RelayOfflineDeviceCleanupPolicy",
        "deviceId",
        "relay-store-chips",
        "TraversalRelayStore",
        "relay_store_chips",
        false,
    ),
    ObjectRule::new(
        "RelayMachineEnrollDisposition",
        "machineId",
        "relay-store-chips",
        "TraversalRelayStore",
        "relay_store_chips",
        false,
    ),
    ObjectRule::new(
        "RelayMachinePossessionAndRevokeGate",
        "machineId",
        "relay-store-chips",
        "TraversalRelayStore",
        "relay_store_chips",
        false,
    ),
    ObjectRule::new(
        "RemoteWindowVideoPrimaryModePolicy",
        "targetId",
        "remote-window-overlay-chips",
        "RemoteWindowOverlayRuntime",
        "remote_window_overlay_chips",
        false,
    ),
    ObjectRule::new(
        "RemoteWindowTargetSelectionPolicy",
        "targetId",
        "remote-window-overlay-chips",
        "RemoteWindowOverlayRuntime",
        "remote_window_overlay_chips",
        false,
    ),
    ObjectRule::new(
        "RemoteWindowFreshTargetResolution",
        "targetId",
        "remote-window-overlay-chips",
        "RemoteWindowOverlayRuntime",
        "remote_window_overlay_chips",
        false,
    ),
    ObjectRule::new(
        "RemoteWindowStreamSetupAdmission",
        "streamId",
        "remote-window-overlay-chips",
        "RemoteWindowOverlayRuntime",
        "remote_window_overlay_chips",
        false,
    ),
    ObjectRule::new(
        "AppUpdateOtaStateProjection",
        "version",
        "app-update-chips",
        "AppUpdateRuntime",
        "app_update_chips",
        false,
    ),
    ObjectRule::new(
        "AppUpdateCandidatePriorityPolicy",
        "manifestUrl",
        "app-update-chips",
        "AppUpdateRuntime",
        "app_update_chips",
        false,
    ),
    ObjectRule::new(
        "AppUpdateRouteManifestResolution",
        "manifestUrl",
        "app-update-chips",
        "AppUpdateRuntime",
        "app_update_chips",
        false,
    ),
    ObjectRule::new(
        "AppUpdateCheckResultProjection",
        "version",
        "app-update-chips",
        "AppUpdateRuntime",
        "app_update_chips",
        false,
    ),
    ObjectRule::new(
        "TargetImagePasteReceiptDisposition",
        "requestId",
        "session-transfer-chips",
        "SessionTransferRuntime",
        "session_transfer_chips",
        false,
    ),
    ObjectRule::new(
        "PasteTransportRecoveryPolicy",
        "sessionId",
        "session-transfer-chips",
        "SessionTransferRuntime",
        "session_transfer_chips",
        false,
    ),
    ObjectRule::new(
        "DirectHttpTransferEligibility",
        "uploadId",
        "session-transfer-chips",
        "SessionTransferRuntime",
        "session_transfer_chips",
        false,
    ),
    ObjectRule::new(
        "DirectHttpTransferResponsePolicy",
        "uploadId",
        "session-transfer-chips",
        "SessionTransferRuntime",
        "session_transfer_chips",
        false,
    ),
    ObjectRule::new(
        "RemoteWindowTransportPollPolicy",
        "sessionId",
        "session-remote-window-chips",
        "SessionRemoteWindowRuntime",
        "session_remote_window_chips",
        false,
    ),
    ObjectRule::new(
        "RemoteWindowMediaIceRoutePolicy",
        "sessionId",
        "session-remote-window-chips",
        "SessionRemoteWindowRuntime",
        "session_remote_window_chips",
        false,
    ),
    ObjectRule::new(
        "RemoteWindowStreamStartPreflight",
        "sessionId",
        "session-remote-window-chips",
        "SessionRemoteWindowRuntime",
        "session_remote_window_chips",
        false,
    ),
    ObjectRule::new(
        "RemoteWindowTargetEnvelopePolicy",
        "sessionId",
        "session-remote-window-chips",
        "SessionRemoteWindowRuntime",
        "session_remote_window_chips",
        false,
    ),
    ObjectRule::new(
        "LiveTuiToolActionRoutePolicy",
        "sessionId",
        "live-tui-runtime-chips",
        "LiveTuiRuntimeAdapter",
        "live_tui_runtime_chips",
        false,
    ),
    ObjectRule::new(
        "LiveTuiHostSourceProjectionPolicy",
        "hostId",
        "live-tui-runtime-chips",
        "LiveTuiRuntimeAdapter",
        "live_tui_runtime_chips",
        false,
    ),
    ObjectRule::new(
        "LiveTuiProfileSaveTabAdmission",
        "sessionId",
        "live-tui-runtime-chips",
        "LiveTuiRuntimeAdapter",
        "live_tui_runtime_chips",
        false,
    ),
    ObjectRule::new(
        "LiveTuiProfileRestoreTabAdmission",
        "tabId",
        "live-tui-runtime-chips",
        "LiveTuiRuntimeAdapter",
        "live_tui_runtime_chips",
        false,
    ),
    ObjectRule::new(
        "BufferFrameRepairPreflightPolicy",
        "sessionId",
        "session-buffer-helpers-chips",
        "SessionBufferHelpers",
        "session_buffer_helpers_chips",
        false,
    ),
    ObjectRule::new(
        "BufferFrameRejectionDisposition",
        "sessionId",
        "session-buffer-helpers-chips",
        "SessionBufferHelpers",
        "session_buffer_helpers_chips",
        false,
    ),
    ObjectRule::new(
        "BufferPostApplyVisibleRangePolicy",
        "sessionId",
        "session-buffer-helpers-chips",
        "SessionBufferHelpers",
        "session_buffer_helpers_chips",
        false,
    ),
    ObjectRule::new(
        "BufferFullTailAuthorityPolicy",
        "sessionId",
        "session-buffer-helpers-chips",
        "SessionBufferHelpers",
        "session_buffer_helpers_chips",
        false,
    ),
    ObjectRule::new(
        "SessionHistoryCollabMergePolicy",
        "groupId",
        "session-history-storage-chips",
        "useSessionHistoryStorage",
        "session_history_storage_chips",
        false,
    ),
    ObjectRule::new(
        "SessionHistoryGroupAdmissionAndKeyPolicy",
        "groupId",
        "session-history-storage-chips",
        "useSessionHistoryStorage",
        "session_history_storage_chips",
        false,
    ),
    ObjectRule::new(
        "SessionHistoryLastOpenedResolutionPolicy",
        "groupId",
        "session-history-storage-chips",
        "useSessionHistoryStorage",
        "session_history_storage_chips",
        false,
    ),
    ObjectRule::new(
        "SessionHistoryRemoteTruthPrunePolicy",
        "groupId",
        "session-history-storage-chips",
        "useSessionHistoryStorage",
        "session_history_storage_chips",
        false,
    ),
    ObjectRule::new(
        "TerminalKeyboardShellHeightPolicy",
        "sessionId",
        "terminal-keyboard-viewport-policy",
        "useTerminalKeyboardViewportDomain",
        "terminal_keyboard_viewport_policy",
        false,
    ),
    ObjectRule::new(
        "TerminalKeyboardToggleActionPolicy",
        "sessionId",
        "terminal-keyboard-viewport-policy",
        "useTerminalKeyboardViewportDomain",
        "terminal_keyboard_viewport_policy",
        false,
    ),
    ObjectRule::new(
        "TerminalImeSessionEmitGate",
        "sessionId",
        "terminal-keyboard-viewport-policy",
        "useTerminalKeyboardViewportDomain",
        "terminal_keyboard_viewport_policy",
        false,
    ),
    ObjectRule::new(
        "TerminalImeKeyEventRoutePolicy",
        "sessionId",
        "terminal-keyboard-viewport-policy",
        "useTerminalKeyboardViewportDomain",
        "terminal_keyboard_viewport_policy",
        false,
    ),
    ObjectRule::new(
        "SessionDrawerCatalogBackendInferencePolicy",
        "sessionName",
        "terminal-drawer-projection-policy",
        "useTerminalDrawerProjection",
        "terminal_drawer_projection_policy",
        false,
    ),
    ObjectRule::new(
        "SessionDrawerManualHistoryGroupPolicy",
        "groupId",
        "terminal-drawer-projection-policy",
        "useTerminalDrawerProjection",
        "terminal_drawer_projection_policy",
        false,
    ),
    ObjectRule::new(
        "SessionDrawerActiveFallbackRowPolicy",
        "sessionId",
        "terminal-drawer-projection-policy",
        "useTerminalDrawerProjection",
        "terminal_drawer_projection_policy",
        false,
    ),
    ObjectRule::new(
        "SessionDrawerHostFilterSummaryPolicy",
        "hostKey",
        "terminal-drawer-projection-policy",
        "useTerminalDrawerProjection",
        "terminal_drawer_projection_policy",
        false,
    ),
    ObjectRule::new(
        "RemoteWindowStreamStartAdmissionPolicy",
        "streamId",
        "remote-window-stream-starter-chips",
        "useRemoteWindowStreamStarter",
        "remote_window_stream_starter_chips",
        false,
    ),
    ObjectRule::new(
        "RemoteWindowStreamVideoProfileModePolicy",
        "streamId",
        "remote-window-stream-starter-chips",
        "useRemoteWindowStreamStarter",
        "remote_window_stream_starter_chips",
        false,
    ),
    ObjectRule::new(
        "RemoteWindowStreamLaunchDispatchPolicy",
        "streamId",
        "remote-window-stream-starter-chips",
        "useRemoteWindowStreamStarter",
        "remote_window_stream_starter_chips",
        false,
    ),
    ObjectRule::new(
        "RemoteWindowStreamSettlementPolicy",
        "streamId",
        "remote-window-stream-starter-chips",
        "useRemoteWindowStreamStarter",
        "remote_window_stream_starter_chips",
        false,
    ),
    ObjectRule::new(
        "RemoteWindowCloseDialogAndOutcomePolicy",
        "targetId",
        "remote-window-overlay-projection-policy",
        "remote-window-overlay-projection",
        "remote_window_overlay_projection_policy",
        false,
    ),
    ObjectRule::new(
        "RemoteWindowAspectResizePolicy",
        "targetId",
        "remote-window-overlay-projection-policy",
        "remote-window-overlay-projection",
        "remote_window_overlay_projection_policy",
        false,
    ),
    ObjectRule::new(
        "RemoteWindowRenderSurfaceProjectionPolicy",
        "targetId",
        "remote-window-overlay-projection-policy",
        "remote-window-overlay-projection",
        "remote_window_overlay_projection_policy",
        false,
    ),
    ObjectRule::new(
        "RemoteWindowLockedSlicePhasePolicy",
        "targetId",
        "remote-window-overlay-projection-policy",
        "remote-window-overlay-projection",
        "remote_window_overlay_projection_policy",
        false,
    ),
    ObjectRule::new("Graph", "id", "DAGPipe", "inspectDagpipe", "dagpipe", false),
];

// @table:relations module=zterm_dagpipe
pub const RELATIONS: &[RelationRule] = &[
    RelationRule {
        from: "ClientApp",
        relation: "owns",
        to: "RelayAccount",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "ClientApp",
        relation: "owns",
        to: "ConnectionTarget",
        cardinality: "0..16",
        direction: "downward",
    },
    RelationRule {
        from: "ClientApp",
        relation: "owns",
        to: "MuxSession",
        cardinality: "0..16",
        direction: "downward",
    },
    RelationRule {
        from: "ClientApp",
        relation: "owns",
        to: "TerminalSessionChannel",
        cardinality: "0..64",
        direction: "downward",
    },
    RelationRule {
        from: "ClientApp",
        relation: "owns",
        to: "BufferWindow",
        cardinality: "0..64",
        direction: "downward",
    },
    RelationRule {
        from: "ClientApp",
        relation: "owns",
        to: "InputBatch",
        cardinality: "0..256",
        direction: "downward",
    },
    RelationRule {
        from: "ClientApp",
        relation: "owns",
        to: "FileTransferJob",
        cardinality: "0..64",
        direction: "downward",
    },
    RelationRule {
        from: "ClientApp",
        relation: "owns",
        to: "AttachmentDelivery",
        cardinality: "0..256",
        direction: "downward",
    },
    RelationRule {
        from: "ClientApp",
        relation: "owns",
        to: "RemoteWindowOverlay",
        cardinality: "0..16",
        direction: "downward",
    },
    RelationRule {
        from: "ClientApp",
        relation: "owns",
        to: "PluginRegistration",
        cardinality: "0..32",
        direction: "downward",
    },
    RelationRule {
        from: "ClientApp",
        relation: "owns",
        to: "ControlCommandExecution",
        cardinality: "0..256",
        direction: "downward",
    },
    RelationRule {
        from: "ClientApp",
        relation: "owns",
        to: "ConfigBundle",
        cardinality: "0..16",
        direction: "downward",
    },
    RelationRule {
        from: "ClientApp",
        relation: "owns",
        to: "ReleaseArtifact",
        cardinality: "0..8",
        direction: "downward",
    },
    RelationRule {
        from: "ClientApp",
        relation: "owns",
        to: "DebugSession",
        cardinality: "0..4",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowOverlay",
        relation: "monitors",
        to: "ForegroundMediaHealth",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowOverlay",
        relation: "projects",
        to: "RemoteWindowOrientationProjection",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowOverlay",
        relation: "docks",
        to: "RemoteWindowFloatingDock",
        cardinality: "0..4",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowOverlay",
        relation: "renders_keys",
        to: "PcVirtualKeyboard",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowOverlay",
        relation: "presents",
        to: "RemoteWindowStage",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowOverlay",
        relation: "locks_via",
        to: "RemoteWindowLockedModePolicy",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "MuxSession",
        relation: "pastes_via",
        to: "ImagePasteMuxSession",
        cardinality: "0..16",
        direction: "downward",
    },
    RelationRule {
        from: "AttachmentDelivery",
        relation: "batches_via",
        to: "AttachmentBatchDownloadPolicy",
        cardinality: "0..16",
        direction: "downward",
    },
    RelationRule {
        from: "BufferWindow",
        relation: "repairs_via",
        to: "VisibleNonGapRepairLedger",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "VisibleNonGapRepairLedger",
        relation: "decides_via",
        to: "VisibleNonGapRepairPolicy",
        cardinality: "1..1",
        direction: "downward",
    },
    RelationRule {
        from: "ConnectionTarget",
        relation: "recovers_via",
        to: "HomeStreamRecoverySource",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "ConnectionTarget",
        relation: "activates_via",
        to: "StreamMachineActivationPolicy",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "ConnectionTarget",
        relation: "loads_catalog_via",
        to: "StreamCatalogPostLoadPolicy",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "ControlCommandExecution",
        relation: "admits_via",
        to: "ControlCommandAdmission",
        cardinality: "1..1",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowOverlay",
        relation: "composes_ime_via",
        to: "RemoteWindowComposer",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowOverlay",
        relation: "focuses_workspace_via",
        to: "WorkspaceFocus",
        cardinality: "0..4",
        direction: "downward",
    },
    RelationRule {
        from: "ClientApp",
        relation: "orchestrates_workspace_via",
        to: "WorkspaceFlow",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "WorkspaceFlow",
        relation: "targets_terminal_via",
        to: "WorkspaceTerminalTarget",
        cardinality: "0..4",
        direction: "downward",
    },
    RelationRule {
        from: "WorkspaceFlow",
        relation: "commits_via",
        to: "WorkspaceCommit",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "WorkspaceFlow",
        relation: "mutates_via",
        to: "WorkspaceMutation",
        cardinality: "0..4",
        direction: "downward",
    },
    RelationRule {
        from: "WorkspaceFlow",
        relation: "binds_via",
        to: "WorkspaceBinding",
        cardinality: "0..4",
        direction: "downward",
    },
    RelationRule {
        from: "WorkspaceFlow",
        relation: "groups_via",
        to: "WorkspaceComposition",
        cardinality: "0..4",
        direction: "downward",
    },
    RelationRule {
        from: "WorkspaceFlow",
        relation: "splits_via",
        to: "QuadPane",
        cardinality: "0..4",
        direction: "downward",
    },
    RelationRule {
        from: "WorkspaceFlow",
        relation: "edits_via",
        to: "WorkspaceLayoutEditor",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "WorkspaceLayoutEditor",
        relation: "applies_via",
        to: "WorkspaceLayoutApply",
        cardinality: "1..1",
        direction: "downward",
    },
    RelationRule {
        from: "WorkspaceLayoutEditor",
        relation: "saves_via",
        to: "WorkspaceLayoutSave",
        cardinality: "0..32",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowOverlay",
        relation: "selects_workspace_stream_via",
        to: "WorkspaceStreamSelection",
        cardinality: "0..4",
        direction: "downward",
    },
    RelationRule {
        from: "WorkspaceStreamSelection",
        relation: "projects_display_via",
        to: "WorkspaceHostDisplay",
        cardinality: "1..1",
        direction: "downward",
    },
    RelationRule {
        from: "WorkspaceStreamSelection",
        relation: "prepares_via",
        to: "WorkspacePreparation",
        cardinality: "1..1",
        direction: "downward",
    },
    RelationRule {
        from: "WorkspaceFlow",
        relation: "navigates_picker_via",
        to: "WorkspacePickerNavigation",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "WorkspaceFlow",
        relation: "plans_picker_content_via",
        to: "WorkspacePickerContentPlan",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "StreamCatalogPostLoadPolicy",
        relation: "resolves_launch_via",
        to: "StreamCatalogLaunchResolution",
        cardinality: "1..1",
        direction: "downward",
    },
    RelationRule {
        from: "WorkspaceStreamSelection",
        relation: "admits_virtual_display_via",
        to: "WorkspaceVirtualDisplayAdmission",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "WorkspaceFlow",
        relation: "admits_pane_attach_via",
        to: "TerminalPaneAttachAdmission",
        cardinality: "0..4",
        direction: "downward",
    },
    RelationRule {
        from: "TerminalSessionChannel",
        relation: "routes_tab_swipe_via",
        to: "TerminalTabSwipePolicy",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "WorkspaceFlow",
        relation: "closes_pane_via",
        to: "TerminalWorkspacePaneClose",
        cardinality: "0..4",
        direction: "downward",
    },
    RelationRule {
        from: "TerminalSessionChannel",
        relation: "disposes_close_via",
        to: "MuxChannelCloseDisposition",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "MuxChannelCloseDisposition",
        relation: "reconciles_control_status_via",
        to: "MuxChannelControlStatusOutcome",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "MuxSession",
        relation: "routes_failure_via",
        to: "TargetSocketFailureRoute",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "TargetSocketFailureRoute",
        relation: "plans_channel_replay_via",
        to: "TargetMuxChannelFailurePlan",
        cardinality: "0..64",
        direction: "downward",
    },
    RelationRule {
        from: "BufferWindow",
        relation: "plans_head_pull_via",
        to: "BufferHeadPullPolicy",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "BufferWindow",
        relation: "gates_pull_suppression_via",
        to: "BufferPullSuppressionPolicy",
        cardinality: "0..2",
        direction: "downward",
    },
    RelationRule {
        from: "BufferWindow",
        relation: "gates_sync_epoch_via",
        to: "BufferSyncEpochGate",
        cardinality: "1..1",
        direction: "downward",
    },
    RelationRule {
        from: "BufferWindow",
        relation: "follows_up_apply_via",
        to: "BufferPostApplyFollowup",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "ConnectionTarget",
        relation: "routes_saved_open_via",
        to: "SavedConnectionOpenRoute",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "SavedConnectionOpenRoute",
        relation: "picks_remote_session_via",
        to: "RemoteCatalogSessionPick",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "ConnectionTarget",
        relation: "routes_quick_tab_via",
        to: "QuickTabOpenRoute",
        cardinality: "0..4",
        direction: "downward",
    },
    RelationRule {
        from: "ConnectionTarget",
        relation: "prepares_stream_control_via",
        to: "StreamControlHostPreparation",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "FileTransferJob",
        relation: "admits_download_start_via",
        to: "FileDownloadStartAdmission",
        cardinality: "1..1",
        direction: "downward",
    },
    RelationRule {
        from: "FileTransferJob",
        relation: "admits_preview_chunk_via",
        to: "FilePreviewChunkAdmission",
        cardinality: "0..256",
        direction: "downward",
    },
    RelationRule {
        from: "FileTransferJob",
        relation: "admits_download_chunk_via",
        to: "FileDownloadChunkAdmission",
        cardinality: "0..4096",
        direction: "downward",
    },
    RelationRule {
        from: "FileTransferJob",
        relation: "verifies_download_completion_via",
        to: "FileDownloadCompletionPolicy",
        cardinality: "1..1",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowOverlay",
        relation: "plans_input_enqueue_via",
        to: "RemoteWindowInputEnqueuePlan",
        cardinality: "0..256",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowInputEnqueuePlan",
        relation: "disposes_input_ack_via",
        to: "RemoteWindowInputAckDisposition",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowOverlay",
        relation: "verifies_workspace_atlas_via",
        to: "RemoteWindowWorkspaceAtlasVerification",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowOverlay",
        relation: "settles_quality_via",
        to: "RemoteWindowQualitySettlePolicy",
        cardinality: "0..16",
        direction: "downward",
    },
    RelationRule {
        from: "MuxSession",
        relation: "admits_open_intent_via",
        to: "MuxChannelOpenIntentAdmission",
        cardinality: "0..64",
        direction: "downward",
    },
    RelationRule {
        from: "MuxSession",
        relation: "admits_channel_opened_via",
        to: "MuxChannelOpenedAdmission",
        cardinality: "0..64",
        direction: "downward",
    },
    RelationRule {
        from: "MuxSession",
        relation: "gates_ready_dispatch_via",
        to: "MuxReadyChannelDispatchGate",
        cardinality: "1..1",
        direction: "downward",
    },
    RelationRule {
        from: "TerminalSessionChannel",
        relation: "disposes_connect_reuse_via",
        to: "SessionConnectReuseDisposition",
        cardinality: "1..1",
        direction: "downward",
    },
    RelationRule {
        from: "TerminalSessionChannel",
        relation: "disposes_close_policy_via",
        to: "SessionCloseDispositionPolicy",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "TerminalSessionChannel",
        relation: "gates_reconnect_schedule_via",
        to: "SessionScheduleReconnectGate",
        cardinality: "0..12",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowOverlay",
        relation: "scales_zoom_capture_via",
        to: "RemoteWindowZoomCapturePolicy",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowOverlay",
        relation: "classifies_video_pressure_via",
        to: "RemoteWindowVideoPressureClassification",
        cardinality: "0..16",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowVideoPressureClassification",
        relation: "steps_adaptive_quality_via",
        to: "RemoteWindowVideoAdaptiveStepPolicy",
        cardinality: "1..1",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowOverlay",
        relation: "selects_initial_network_tier_via",
        to: "RemoteWindowInitialNetworkTier",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "RelayAccount",
        relation: "gates_http_route_via",
        to: "RelayHttpRouteAdmission",
        cardinality: "0..32",
        direction: "downward",
    },
    RelationRule {
        from: "RelayAccount",
        relation: "admits_host_ws_via",
        to: "RelayHostRegistrationAdmission",
        cardinality: "0..32",
        direction: "downward",
    },
    RelationRule {
        from: "RelayAccount",
        relation: "resolves_client_peer_lease_via",
        to: "RelayClientPeerLeaseResolution",
        cardinality: "0..64",
        direction: "downward",
    },
    RelationRule {
        from: "RelayHostRegistrationAdmission",
        relation: "routes_host_envelope_via",
        to: "RelayHostEnvelopeRoute",
        cardinality: "0..256",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowComposer",
        relation: "settles_draft_ack_via",
        to: "RemoteWindowDraftAckSettlement",
        cardinality: "0..64",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowOverlay",
        relation: "plans_bottom_occlusion_via",
        to: "RemoteWindowBottomDockOcclusionPlan",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "PcVirtualKeyboard",
        relation: "dispatches_virtual_key_via",
        to: "RemoteWindowPcKeyDispatchPolicy",
        cardinality: "0..128",
        direction: "downward",
    },
    RelationRule {
        from: "InputBatch",
        relation: "projects_quickbar_surface_via",
        to: "QuickBarShellSurfacePolicy",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "InputBatch",
        relation: "syncs_quickbar_draft_via",
        to: "QuickBarDraftSyncPolicy",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "InputBatch",
        relation: "projects_split_tools_via",
        to: "QuickBarSplitToolProjection",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "InputBatch",
        relation: "routes_quickbar_file_attach_via",
        to: "QuickBarFileAttachDisposition",
        cardinality: "0..16",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowOverlay",
        relation: "projects_surface_source_rect_via",
        to: "RemoteWindowSurfaceSourceProjection",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowOverlay",
        relation: "disposes_surface_pinch_via",
        to: "RemoteWindowSurfacePinchDisposition",
        cardinality: "0..16",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowOverlay",
        relation: "evaluates_classic_double_tap_via",
        to: "RemoteWindowClassicDoubleTapPolicy",
        cardinality: "0..16",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowOverlay",
        relation: "routes_surface_wheel_via",
        to: "RemoteWindowSurfaceWheelRoute",
        cardinality: "0..64",
        direction: "downward",
    },
    RelationRule {
        from: "ConnectionTarget",
        relation: "plans_signal_sweep_via",
        to: "TargetNetworkSignalSweepPlan",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "TargetNetworkSignalSweepPlan",
        relation: "admits_target_probe_via",
        to: "TargetNetworkProbeTargetAdmission",
        cardinality: "0..16",
        direction: "downward",
    },
    RelationRule {
        from: "TargetNetworkProbeTargetAdmission",
        relation: "routes_probe_failure_via",
        to: "TargetNetworkProbeFailureRoute",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "BufferWindow",
        relation: "admits_live_buffer_via",
        to: "SessionLiveBufferAdmissionPolicy",
        cardinality: "1..1",
        direction: "downward",
    },
    RelationRule {
        from: "BufferWindow",
        relation: "bounds_mirror_fixed_scale_via",
        to: "TerminalMirrorFixedScaleBounds",
        cardinality: "1..1",
        direction: "downward",
    },
    RelationRule {
        from: "BufferWindow",
        relation: "guards_follow_scroll_via",
        to: "TerminalFollowScrollGuardPolicy",
        cardinality: "1..1",
        direction: "downward",
    },
    RelationRule {
        from: "BufferWindow",
        relation: "disposes_surface_click_via",
        to: "TerminalSurfaceClickDisposition",
        cardinality: "0..16",
        direction: "downward",
    },
    RelationRule {
        from: "BufferWindow",
        relation: "projects_surface_layer_style_via",
        to: "TerminalSurfaceLayerStylePlan",
        cardinality: "1..1",
        direction: "downward",
    },
    RelationRule {
        from: "TerminalSessionChannel",
        relation: "restores_drawer_focus_via",
        to: "SessionDrawerFocusRestorePolicy",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "TerminalSessionChannel",
        relation: "evaluates_drawer_swipe_via",
        to: "SessionDrawerSwipeClosePolicy",
        cardinality: "0..16",
        direction: "downward",
    },
    RelationRule {
        from: "TerminalSessionChannel",
        relation: "projects_drawer_folder_via",
        to: "SessionDrawerFolderRowProjection",
        cardinality: "0..64",
        direction: "downward",
    },
    RelationRule {
        from: "TerminalSessionChannel",
        relation: "projects_drawer_empty_state_via",
        to: "SessionDrawerEmptyStatePolicy",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "ConnectionTarget",
        relation: "admits_tmux_refresh_via",
        to: "TmuxPickerRefreshAdmission",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "ConnectionTarget",
        relation: "plans_tmux_create_via",
        to: "TmuxPickerCreateSessionPolicy",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "ConnectionTarget",
        relation: "routes_tmux_rename_via",
        to: "TmuxPickerRenameSubmitRoute",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "ConnectionTarget",
        relation: "projects_tmux_row_via",
        to: "TmuxPickerRowViewProjection",
        cardinality: "0..64",
        direction: "downward",
    },
    RelationRule {
        from: "DebugSession",
        relation: "plans_diag_upload_target_via",
        to: "SettingsDiagnosticsUploadTargetPlan",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "ReleaseArtifact",
        relation: "syncs_manifest_candidate_via",
        to: "SettingsUpdateManifestAutoSync",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "ConfigBundle",
        relation: "reconciles_live_preview_via",
        to: "SettingsLivePreviewReconcilePolicy",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "ConfigBundle",
        relation: "disposes_save_commit_via",
        to: "SettingsSaveCommitDisposition",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "FileTransferJob",
        relation: "disposes_entry_open_via",
        to: "FileBrowserEntryOpenDisposition",
        cardinality: "0..256",
        direction: "downward",
    },
    RelationRule {
        from: "FileTransferJob",
        relation: "plans_verification_fast_path_via",
        to: "FileVerificationFastPathPolicy",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "FileTransferJob",
        relation: "projects_remote_panel_state_via",
        to: "FileRemotePanelStateProjection",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "FileTransferJob",
        relation: "projects_local_panel_state_via",
        to: "FileLocalPanelStateProjection",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "RelayAccount",
        relation: "verifies_machine_challenge_via",
        to: "RelayMachineChallengeVerification",
        cardinality: "0..64",
        direction: "downward",
    },
    RelationRule {
        from: "RelayAccount",
        relation: "cleans_offline_device_via",
        to: "RelayOfflineDeviceCleanupPolicy",
        cardinality: "0..100",
        direction: "downward",
    },
    RelationRule {
        from: "RelayAccount",
        relation: "disposes_machine_enroll_via",
        to: "RelayMachineEnrollDisposition",
        cardinality: "0..32",
        direction: "downward",
    },
    RelationRule {
        from: "RelayAccount",
        relation: "gates_machine_access_via",
        to: "RelayMachinePossessionAndRevokeGate",
        cardinality: "0..32",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowOverlay",
        relation: "plans_video_primary_mode_via",
        to: "RemoteWindowVideoPrimaryModePolicy",
        cardinality: "1..1",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowOverlay",
        relation: "selects_overlay_target_via",
        to: "RemoteWindowTargetSelectionPolicy",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowOverlay",
        relation: "resolves_fresh_target_via",
        to: "RemoteWindowFreshTargetResolution",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowOverlay",
        relation: "admits_stream_setup_via",
        to: "RemoteWindowStreamSetupAdmission",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "ReleaseArtifact",
        relation: "projects_ota_state_via",
        to: "AppUpdateOtaStateProjection",
        cardinality: "1..1",
        direction: "downward",
    },
    RelationRule {
        from: "ReleaseArtifact",
        relation: "ranks_manifest_candidate_via",
        to: "AppUpdateCandidatePriorityPolicy",
        cardinality: "0..16",
        direction: "downward",
    },
    RelationRule {
        from: "ReleaseArtifact",
        relation: "resolves_route_manifest_via",
        to: "AppUpdateRouteManifestResolution",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "ReleaseArtifact",
        relation: "projects_check_result_via",
        to: "AppUpdateCheckResultProjection",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "ImagePasteMuxSession",
        relation: "disposes_target_receipt_via",
        to: "TargetImagePasteReceiptDisposition",
        cardinality: "0..16",
        direction: "downward",
    },
    RelationRule {
        from: "ImagePasteMuxSession",
        relation: "recovers_paste_transport_via",
        to: "PasteTransportRecoveryPolicy",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "FileTransferJob",
        relation: "evaluates_http_eligibility_via",
        to: "DirectHttpTransferEligibility",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "DirectHttpTransferEligibility",
        relation: "routes_http_response_via",
        to: "DirectHttpTransferResponsePolicy",
        cardinality: "0..64",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowOverlay",
        relation: "polls_catalog_transport_via",
        to: "RemoteWindowTransportPollPolicy",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowOverlay",
        relation: "resolves_media_ice_route_via",
        to: "RemoteWindowMediaIceRoutePolicy",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowOverlay",
        relation: "preflights_stream_start_via",
        to: "RemoteWindowStreamStartPreflight",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowOverlay",
        relation: "wraps_target_payload_via",
        to: "RemoteWindowTargetEnvelopePolicy",
        cardinality: "0..64",
        direction: "downward",
    },
    RelationRule {
        from: "ClientApp",
        relation: "routes_live_tui_tool_action_via",
        to: "LiveTuiToolActionRoutePolicy",
        cardinality: "0..64",
        direction: "downward",
    },
    RelationRule {
        from: "ClientApp",
        relation: "projects_live_tui_host_source_via",
        to: "LiveTuiHostSourceProjectionPolicy",
        cardinality: "0..128",
        direction: "downward",
    },
    RelationRule {
        from: "ClientApp",
        relation: "admits_live_tui_profile_save_tab_via",
        to: "LiveTuiProfileSaveTabAdmission",
        cardinality: "0..64",
        direction: "downward",
    },
    RelationRule {
        from: "ClientApp",
        relation: "admits_live_tui_profile_restore_tab_via",
        to: "LiveTuiProfileRestoreTabAdmission",
        cardinality: "0..64",
        direction: "downward",
    },
    RelationRule {
        from: "BufferWindow",
        relation: "preflights_frame_repair_via",
        to: "BufferFrameRepairPreflightPolicy",
        cardinality: "0..16",
        direction: "downward",
    },
    RelationRule {
        from: "BufferWindow",
        relation: "disposes_frame_rejection_via",
        to: "BufferFrameRejectionDisposition",
        cardinality: "0..64",
        direction: "downward",
    },
    RelationRule {
        from: "BufferWindow",
        relation: "resolves_post_apply_visible_range_via",
        to: "BufferPostApplyVisibleRangePolicy",
        cardinality: "0..16",
        direction: "downward",
    },
    RelationRule {
        from: "BufferWindow",
        relation: "validates_full_tail_authority_via",
        to: "BufferFullTailAuthorityPolicy",
        cardinality: "0..64",
        direction: "downward",
    },
    RelationRule {
        from: "TerminalSessionChannel",
        relation: "merges_history_collab_via",
        to: "SessionHistoryCollabMergePolicy",
        cardinality: "0..12",
        direction: "downward",
    },
    RelationRule {
        from: "TerminalSessionChannel",
        relation: "admits_history_group_key_via",
        to: "SessionHistoryGroupAdmissionAndKeyPolicy",
        cardinality: "0..12",
        direction: "downward",
    },
    RelationRule {
        from: "TerminalSessionChannel",
        relation: "resolves_history_last_opened_via",
        to: "SessionHistoryLastOpenedResolutionPolicy",
        cardinality: "0..12",
        direction: "downward",
    },
    RelationRule {
        from: "TerminalSessionChannel",
        relation: "prunes_history_remote_truth_via",
        to: "SessionHistoryRemoteTruthPrunePolicy",
        cardinality: "0..12",
        direction: "downward",
    },
    RelationRule {
        from: "InputBatch",
        relation: "projects_keyboard_shell_height_via",
        to: "TerminalKeyboardShellHeightPolicy",
        cardinality: "1..1",
        direction: "downward",
    },
    RelationRule {
        from: "InputBatch",
        relation: "toggles_keyboard_visibility_via",
        to: "TerminalKeyboardToggleActionPolicy",
        cardinality: "0..16",
        direction: "downward",
    },
    RelationRule {
        from: "InputBatch",
        relation: "gates_ime_session_emit_via",
        to: "TerminalImeSessionEmitGate",
        cardinality: "0..256",
        direction: "downward",
    },
    RelationRule {
        from: "InputBatch",
        relation: "routes_ime_key_event_via",
        to: "TerminalImeKeyEventRoutePolicy",
        cardinality: "0..256",
        direction: "downward",
    },
    RelationRule {
        from: "TerminalSessionChannel",
        relation: "infers_drawer_catalog_backend_via",
        to: "SessionDrawerCatalogBackendInferencePolicy",
        cardinality: "0..64",
        direction: "downward",
    },
    RelationRule {
        from: "TerminalSessionChannel",
        relation: "retains_drawer_manual_group_via",
        to: "SessionDrawerManualHistoryGroupPolicy",
        cardinality: "0..32",
        direction: "downward",
    },
    RelationRule {
        from: "TerminalSessionChannel",
        relation: "admits_drawer_active_fallback_via",
        to: "SessionDrawerActiveFallbackRowPolicy",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "TerminalSessionChannel",
        relation: "buckets_drawer_host_summary_via",
        to: "SessionDrawerHostFilterSummaryPolicy",
        cardinality: "0..64",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowOverlay",
        relation: "plans_stream_start_admission_via",
        to: "RemoteWindowStreamStartAdmissionPolicy",
        cardinality: "0..16",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowOverlay",
        relation: "selects_stream_video_profile_mode_via",
        to: "RemoteWindowStreamVideoProfileModePolicy",
        cardinality: "0..16",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowOverlay",
        relation: "dispatches_stream_start_launch_via",
        to: "RemoteWindowStreamLaunchDispatchPolicy",
        cardinality: "0..16",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowOverlay",
        relation: "settles_stream_start_outcome_via",
        to: "RemoteWindowStreamSettlementPolicy",
        cardinality: "0..16",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowOverlay",
        relation: "projects_close_dialog_and_outcome_via",
        to: "RemoteWindowCloseDialogAndOutcomePolicy",
        cardinality: "0..16",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowOverlay",
        relation: "plans_aspect_resize_policy_via",
        to: "RemoteWindowAspectResizePolicy",
        cardinality: "0..16",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowOverlay",
        relation: "projects_render_surface_chrome_via",
        to: "RemoteWindowRenderSurfaceProjectionPolicy",
        cardinality: "0..16",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowOverlay",
        relation: "projects_locked_slice_phase_via",
        to: "RemoteWindowLockedSlicePhasePolicy",
        cardinality: "0..16",
        direction: "downward",
    },
    RelationRule {
        from: "ClientApp",
        relation: "exposes",
        to: "Graph",
        cardinality: "1..*",
        direction: "forward",
    },
];

macro_rules! bridge_op {
    ($cmd:literal, $aliases:expr, $obj:literal, $via:expr, $usage:literal, $fn_path:path) => {
        Operation::new($cmd, $aliases, $obj, $via, $usage, $fn_path)
    };
}

pub const OPERATIONS: &[BridgeOperation] = checked(&[
    bridge_op!(
        "relay.account_peer_route",
        &["runPhase2Relay"],
        "RelayAccount",
        Some(("ClientApp", "owns", "downward")),
        "relay.account_peer_route@0.1",
        crate::phase2_core::run_phase2_relay_json
    ),
    bridge_op!(
        "daemon.connection_channel_catalog",
        &["runPhase2DaemonConnection"],
        "MuxSession",
        Some(("ClientApp", "owns", "downward")),
        "daemon.connection_channel_catalog@0.1",
        crate::phase2_core::run_phase2_daemon_connection_json
    ),
    bridge_op!(
        "daemon.file_transfer_upload",
        &["runPhase3Upload"],
        "FileTransferJob",
        Some(("ClientApp", "owns", "downward")),
        "daemon.file_transfer_upload@0.1",
        crate::phase3_core::run_phase3_upload_json
    ),
    bridge_op!(
        "daemon.attachment_delivery",
        &["runPhase3Attachment"],
        "AttachmentDelivery",
        Some(("ClientApp", "owns", "downward")),
        "daemon.attachment_delivery@0.1",
        crate::phase3_core::run_phase3_attachment_json
    ),
    bridge_op!(
        "terminal.remote_screenshot",
        &["runPhase3Screenshot"],
        "RemoteWindowOverlay",
        Some(("ClientApp", "owns", "downward")),
        "terminal.remote_screenshot@0.1",
        crate::phase3_core::run_phase3_screenshot_json
    ),
    bridge_op!(
        "remote.window_stream_overlay",
        &["runPhase4RemoteWindow"],
        "RemoteWindowOverlay",
        Some(("ClientApp", "owns", "downward")),
        "remote.window_stream_overlay@0.1",
        crate::phase4_core::run_phase4_remote_window_json
    ),
    bridge_op!(
        "android.session_shell_lifecycle",
        &["runPhase5ShellLifecycle"],
        "TerminalSessionChannel",
        Some(("ClientApp", "owns", "downward")),
        "android.session_shell_lifecycle@0.1",
        crate::phase5_core::run_phase5_shell_lifecycle_json
    ),
    bridge_op!(
        "android.session_preview_lattice",
        &["runPhase5PreviewLattice"],
        "TerminalSessionChannel",
        Some(("ClientApp", "owns", "downward")),
        "android.session_preview_lattice@0.1",
        crate::phase5_core::run_phase5_preview_lattice_json
    ),
    bridge_op!(
        "android.composition_plugin",
        &["runPhase6Composition"],
        "PluginRegistration",
        Some(("ClientApp", "owns", "downward")),
        "android.composition_plugin@0.1",
        crate::phase6_core::run_phase6_composition_json
    ),
    bridge_op!(
        "android.control_command",
        &["runPhase6Control"],
        "ControlCommandExecution",
        Some(("ClientApp", "owns", "downward")),
        "android.control_command@0.1",
        crate::phase6_core::run_phase6_control_json
    ),
    bridge_op!(
        "android.config_export",
        &["runPhase6ConfigExport"],
        "ConfigBundle",
        Some(("ClientApp", "owns", "downward")),
        "android.config_export@0.1",
        crate::phase6_core::run_phase6_config_export_json
    ),
    bridge_op!(
        "android.config_import",
        &["runPhase6ConfigImport"],
        "ConfigBundle",
        Some(("ClientApp", "owns", "downward")),
        "android.config_import@0.1",
        crate::phase6_core::run_phase6_config_import_json
    ),
    bridge_op!(
        "release.runtime_promotion",
        &["runPhase7Release"],
        "ReleaseArtifact",
        Some(("ClientApp", "owns", "downward")),
        "release.runtime_promotion@0.1",
        crate::phase7_core::run_phase7_release_json
    ),
    bridge_op!(
        "release.update_lifecycle",
        &["runPhase7Update"],
        "ReleaseArtifact",
        Some(("ClientApp", "owns", "downward")),
        "release.update_lifecycle@0.1",
        crate::phase7_core::run_phase7_update_json
    ),
    bridge_op!(
        "observability.debug",
        &["runPhase7Debug"],
        "DebugSession",
        Some(("ClientApp", "owns", "downward")),
        "observability.debug@0.1",
        crate::phase7_core::run_phase7_debug_json
    ),
]);

pub fn model() -> Result<&'static Ontology<'static>, &'static str> {
    static MODEL: OnceLock<Result<Ontology<'static>, &'static str>> = OnceLock::new();
    MODEL
        .get_or_init(|| Ontology::load(OBJECTS, RELATIONS))
        .as_ref()
        .map_err(|e| *e)
}

pub fn catalog(
) -> Result<&'static Catalog<'static, String, serde_json::Result<Value>>, &'static str> {
    static CATALOG: OnceLock<
        Result<Catalog<'static, String, serde_json::Result<Value>>, &'static str>,
    > = OnceLock::new();
    CATALOG
        .get_or_init(|| Catalog::bind(OPERATIONS, model()?))
        .as_ref()
        .map_err(|e| *e)
}

pub struct ClientPopulationBindings {
    pub session_channels: BoundRelation<'static>,
    pub channel_ownership: Ownership<'static>,
    pub remote_overlays: BoundRelation<'static>,
    pub control_executions: BoundRelation<'static>,
}

pub fn population_bindings() -> Result<&'static ClientPopulationBindings, &'static str> {
    static BINDINGS: OnceLock<Result<ClientPopulationBindings, &'static str>> = OnceLock::new();
    BINDINGS
        .get_or_init(|| {
            let m = model()?;
            let ch_rel = m.relation("ClientApp", "owns", "TerminalSessionChannel")?;
            let rw_rel = m.relation("ClientApp", "owns", "RemoteWindowOverlay")?;
            let ctl_rel = m.relation("ClientApp", "owns", "ControlCommandExecution")?;
            Ok(ClientPopulationBindings {
                session_channels: ch_rel.bind("downward")?,
                channel_ownership: Ownership::bind(ch_rel.from, ch_rel.rule, ch_rel.to)?,
                remote_overlays: rw_rel.bind("downward")?,
                control_executions: ctl_rel.bind("downward")?,
            })
        })
        .as_ref()
        .map_err(|e| *e)
}

fn extract_arc(request: &Value, arc_id: &str) -> Value {
    let Some(inputs) = request.get("inputs").and_then(Value::as_object) else {
        return Value::Object(Map::new());
    };
    if let Some(v) = inputs.get(arc_id) {
        return v.clone();
    }
    if let Some(req_arc) = inputs.get("arc.request").and_then(Value::as_object) {
        if let Some(v) = req_arc.get(arc_id) {
            return v.clone();
        }
    }
    Value::Object(Map::new())
}

// ---------------------------------------------------------------------------
// Strict 4-Slot Compile-Time `#[compile_chips(typed)]` Circuits (Zero `()` Hollow Cold Slots)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
pub struct InputDispatchColdPolicy {
    pub default_chunk_bytes: u64,
    pub default_max_in_flight: usize,
    pub default_backpressure_buffered_bytes: u64,
}

pub const DEFAULT_INPUT_DISPATCH_COLD_POLICY: InputDispatchColdPolicy = InputDispatchColdPolicy {
    default_chunk_bytes: 16 * 1024,
    default_max_in_flight: 8,
    default_backpressure_buffered_bytes: 128 * 1024,
};

#[derive(Debug, Clone)]
pub struct InputDispatchHotInput {
    pub raw_text: String,
    pub override_chunk_bytes: Option<u64>,
    pub override_max_in_flight: Option<usize>,
    pub override_backpressure_threshold: Option<u64>,
    pub buffered_bytes: u64,
    pub transport_ready: bool,
}

#[derive(Debug, Clone)]
pub struct NormalizedInputFacts {
    pub text: String,
    pub chunk_bytes: u64,
    pub max_in_flight: usize,
    pub backpressured: bool,
    pub transport_ready: bool,
}

#[derive(Debug, Clone)]
pub struct PlannedInputBatch {
    pub chunks: Vec<String>,
    pub in_flight_slots: usize,
    pub state: &'static str,
}

#[derive(Debug, Clone)]
pub struct InputDispatchEmission {
    pub sends: Vec<(usize, String)>,
    pub dropped_to_backpressure: bool,
}

fn normalize_text_str(raw: &str) -> String {
    let text = raw.replace("\r\n", "\n");
    let mut output = String::with_capacity(text.len());
    for ch in text.chars() {
        let code = ch as u32;
        if ch == '\n' || ch == '\r' || code == 0x3000 {
            output.push(' ');
            continue;
        }
        if (0xff01..=0xff5e).contains(&code) {
            if let Some(c) = char::from_u32(code - 0xfee0) {
                output.push(c);
                continue;
            }
        }
        output.push(ch);
    }
    output
}

fn split_utf8_chunks(input: &str, max_chunk_bytes: u64) -> Vec<String> {
    if max_chunk_bytes < 4 || input.is_empty() {
        return Vec::new();
    }
    let mut chunks = Vec::new();
    let mut current = String::new();
    let mut current_bytes: usize = 0;
    let cap = max_chunk_bytes as usize;
    for ch in input.chars() {
        let mut buf = [0; 4];
        let bytes = ch.encode_utf8(&mut buf).len();
        if current_bytes > 0 && current_bytes + bytes > cap {
            chunks.push(current.clone());
            current.clear();
            current_bytes = 0;
        }
        current.push(ch);
        current_bytes += bytes;
    }
    if !current.is_empty() {
        chunks.push(current);
    }
    chunks
}

fn chip_input_normalize(
    cold: &InputDispatchColdPolicy,
    hot: InputDispatchHotInput,
) -> Result<NormalizedInputFacts, String> {
    let chunk_bytes = hot
        .override_chunk_bytes
        .filter(|&v| v > 0)
        .unwrap_or(cold.default_chunk_bytes);
    let max_in_flight = hot
        .override_max_in_flight
        .filter(|&v| v > 0)
        .unwrap_or(cold.default_max_in_flight);
    let threshold = hot
        .override_backpressure_threshold
        .filter(|&v| v > 0)
        .unwrap_or(cold.default_backpressure_buffered_bytes);
    Ok(NormalizedInputFacts {
        text: normalize_text_str(&hot.raw_text),
        chunk_bytes,
        max_in_flight,
        backpressured: hot.buffered_bytes >= threshold,
        transport_ready: hot.transport_ready,
    })
}

fn chip_input_plan(
    _cold: &InputDispatchColdPolicy,
    facts: NormalizedInputFacts,
) -> Result<PlannedInputBatch, String> {
    let chunks = split_utf8_chunks(&facts.text, facts.chunk_bytes);
    let batch_state = if !facts.transport_ready {
        "blocked"
    } else if facts.backpressured {
        "backpressured"
    } else if chunks.is_empty() {
        "idle"
    } else {
        "queued"
    };
    let in_flight_slots = if facts.transport_ready && !facts.backpressured {
        facts.max_in_flight
    } else {
        0
    };
    Ok(PlannedInputBatch {
        chunks,
        in_flight_slots,
        state: batch_state,
    })
}

fn chip_input_emit(
    _cold: &InputDispatchColdPolicy,
    planned: PlannedInputBatch,
) -> Result<InputDispatchEmission, String> {
    let sends = if planned.state == "queued" {
        planned
            .chunks
            .into_iter()
            .take(planned.in_flight_slots.max(1))
            .enumerate()
            .collect()
    } else {
        Vec::new()
    };
    Ok(InputDispatchEmission {
        sends,
        dropped_to_backpressure: planned.state == "backpressured" || planned.state == "blocked",
    })
}

#[compile_chips(typed)]
fn input_dispatch_chips(
) -> impl CompositeChip<InputDispatchColdPolicy, InputDispatchHotInput, InputDispatchEmission> {
    StaticChain::bind_chips(
        "android.input_dispatch.chips",
        "committed_text",
        "mux_channel_send",
        [
            Chip::new(
                "normalize_input",
                "committed_text",
                "normalized_text",
                Effect::Pure,
                chip_input_normalize,
            ),
            Chip::new(
                "plan_input_batch",
                "normalized_text",
                "input_batch",
                Effect::Pure,
                chip_input_plan,
            ),
            Chip::new(
                "emit_input",
                "input_batch",
                "mux_channel_send",
                Effect::Pure,
                chip_input_emit,
            ),
        ],
    )
}

pub fn run_input_dispatch_chips(request: &Value) -> Value {
    let committed = extract_arc(request, "arc.committed_text");
    let raw_text = match &committed {
        Value::String(s) => s.clone(),
        Value::Object(map) => map
            .get("text")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        _ => String::new(),
    };
    let policy = extract_arc(request, "arc.input_policy");
    let transport = extract_arc(request, "arc.transport_facts");
    let transport_ready = transport
        .get("state")
        .and_then(Value::as_str)
        .is_some_and(|s| s == "ready")
        || transport
            .get("ready")
            .and_then(Value::as_bool)
            .unwrap_or(false);
    let hot = InputDispatchHotInput {
        raw_text,
        override_chunk_bytes: policy.get("chunkBytes").and_then(Value::as_u64),
        override_max_in_flight: policy
            .get("maxInFlight")
            .and_then(Value::as_u64)
            .map(|v| v as usize),
        override_backpressure_threshold: transport
            .get("backpressureThreshold")
            .and_then(Value::as_u64),
        buffered_bytes: transport
            .get("bufferedBytes")
            .and_then(Value::as_u64)
            .unwrap_or(0),
        transport_ready,
    };
    match input_dispatch_chips().run(&DEFAULT_INPUT_DISPATCH_COLD_POLICY, hot) {
        Ok(emission) => {
            let sends: Vec<Value> = emission
                .sends
                .into_iter()
                .map(|(index, chunk)| {
                    json!({
                        "type": "input",
                        "payload": {
                            "version": 1,
                            "seq": format!("input:{index}"),
                            "data": chunk,
                            "attempt": 1,
                        },
                    })
                })
                .collect();
            json!({
                "ok": true,
                "outputs": {
                    "arc.mux_channel_send": {
                        "sends": sends,
                        "droppedToBackpressure": emission.dropped_to_backpressure,
                        "role": "client.reliable_input.emit",
                    }
                }
            })
        }
        Err(error) => json!({ "ok": false, "error": error }),
    }
}

#[derive(Debug, Clone, Copy)]
pub struct ControlCommandColdPolicy {
    pub require_capability_allow: bool,
    pub completed_state: &'static str,
}

pub const DEFAULT_CONTROL_COMMAND_COLD_POLICY: ControlCommandColdPolicy =
    ControlCommandColdPolicy {
        require_capability_allow: true,
        completed_state: "completed",
    };

#[derive(Debug, Clone)]
pub struct ControlCommandHotInput {
    pub command_id: String,
    pub allow_control: bool,
}

#[derive(Debug, Clone)]
pub struct AuthenticatedControlCommand {
    pub command_id: String,
    pub allow_control: bool,
}

#[derive(Debug, Clone)]
pub struct GatedControlCommand {
    pub command_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ControlCommandReceipt {
    pub command_id: String,
    pub state: &'static str,
}

fn chip_control_authenticate(
    _cold: &ControlCommandColdPolicy,
    hot: ControlCommandHotInput,
) -> Result<AuthenticatedControlCommand, String> {
    if hot.command_id.is_empty() {
        return Err("control request requires commandId".into());
    }
    Ok(AuthenticatedControlCommand {
        command_id: hot.command_id,
        allow_control: hot.allow_control,
    })
}

fn chip_control_gate(
    cold: &ControlCommandColdPolicy,
    auth: AuthenticatedControlCommand,
) -> Result<GatedControlCommand, String> {
    if cold.require_capability_allow && !auth.allow_control {
        return Err("control command denied by capability policy".into());
    }
    Ok(GatedControlCommand {
        command_id: auth.command_id,
    })
}

fn chip_control_execute(
    cold: &ControlCommandColdPolicy,
    gated: GatedControlCommand,
) -> Result<ControlCommandReceipt, String> {
    Ok(ControlCommandReceipt {
        command_id: gated.command_id,
        state: cold.completed_state,
    })
}

#[compile_chips(typed)]
fn control_command_chips(
) -> impl CompositeChip<ControlCommandColdPolicy, ControlCommandHotInput, ControlCommandReceipt> {
    StaticChain::bind_chips(
        "android.control_command.chips",
        "control_request",
        "control_result",
        [
            Chip::new(
                "authenticate_control",
                "control_request",
                "authenticated_command",
                Effect::Pure,
                chip_control_authenticate,
            ),
            Chip::new(
                "gate_capability",
                "authenticated_command",
                "gated_command",
                Effect::Pure,
                chip_control_gate,
            ),
            Chip::new(
                "execute_control",
                "gated_command",
                "control_result",
                Effect::Pure,
                chip_control_execute,
            ),
        ],
    )
}

pub fn run_control_command_chips(request: &Value) -> Value {
    let command_id = extract_arc(request, "arc.control_request")
        .get("commandId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let allow_control = extract_arc(request, "arc.control_policy")
        .get("allowControl")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    match control_command_chips().run(
        &DEFAULT_CONTROL_COMMAND_COLD_POLICY,
        ControlCommandHotInput {
            command_id,
            allow_control,
        },
    ) {
        Ok(receipt) => json!({
            "ok": true,
            "outputs": {
                "arc.control_result": {
                    "commandId": receipt.command_id,
                    "state": receipt.state,
                },
            }
        }),
        Err(error) => json!({ "ok": false, "error": error }),
    }
}

#[derive(Debug, Clone, Copy)]
pub struct ConfigTransferColdPolicy {
    pub missing_id_error: &'static str,
    pub completed_state: &'static str,
}

pub const CONFIG_EXPORT_COLD_POLICY: ConfigTransferColdPolicy = ConfigTransferColdPolicy {
    missing_id_error: "config export requires configId",
    completed_state: "exported",
};

pub const CONFIG_IMPORT_COLD_POLICY: ConfigTransferColdPolicy = ConfigTransferColdPolicy {
    missing_id_error: "config import requires configId",
    completed_state: "imported",
};

#[derive(Debug, Clone)]
pub struct ConfigTransferHotInput {
    pub config_id: String,
}

#[derive(Debug, Clone)]
pub struct ValidatedConfigId(pub String);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConfigTransferReceipt {
    pub config_id: String,
    pub state: &'static str,
}

fn chip_validate_config_id(
    cold: &ConfigTransferColdPolicy,
    hot: ConfigTransferHotInput,
) -> Result<ValidatedConfigId, String> {
    if hot.config_id.is_empty() {
        return Err(cold.missing_id_error.into());
    }
    Ok(ValidatedConfigId(hot.config_id))
}

fn chip_finish_config_transfer(
    cold: &ConfigTransferColdPolicy,
    validated: ValidatedConfigId,
) -> Result<ConfigTransferReceipt, String> {
    Ok(ConfigTransferReceipt {
        config_id: validated.0,
        state: cold.completed_state,
    })
}

#[compile_chips(typed)]
fn config_export_chips(
) -> impl CompositeChip<ConfigTransferColdPolicy, ConfigTransferHotInput, ConfigTransferReceipt> {
    StaticChain::bind_chips(
        "android.config_export.chips",
        "config_export_request",
        "exported_config",
        [
            Chip::new(
                "validate_export",
                "config_export_request",
                "export_validation",
                Effect::Pure,
                chip_validate_config_id,
            ),
            Chip::new(
                "export_config",
                "export_validation",
                "exported_config",
                Effect::Pure,
                chip_finish_config_transfer,
            ),
        ],
    )
}

pub fn run_config_export_chips(request: &Value) -> Value {
    let config_id = extract_arc(request, "arc.config_export_request")
        .get("configId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    match config_export_chips().run(
        &CONFIG_EXPORT_COLD_POLICY,
        ConfigTransferHotInput { config_id },
    ) {
        Ok(receipt) => json!({
            "ok": true,
            "outputs": {
                "arc.exported_config": {
                    "configId": receipt.config_id,
                    "exported": true,
                    "state": receipt.state,
                },
            }
        }),
        Err(error) => json!({ "ok": false, "error": error }),
    }
}

#[compile_chips(typed)]
fn config_import_chips(
) -> impl CompositeChip<ConfigTransferColdPolicy, ConfigTransferHotInput, ConfigTransferReceipt> {
    StaticChain::bind_chips(
        "android.config_import.chips",
        "config_import_request",
        "import_result",
        [
            Chip::new(
                "validate_import",
                "config_import_request",
                "import_validation",
                Effect::Pure,
                chip_validate_config_id,
            ),
            Chip::new(
                "import_config",
                "import_validation",
                "import_result",
                Effect::Pure,
                chip_finish_config_transfer,
            ),
        ],
    )
}

pub fn run_config_import_chips(request: &Value) -> Value {
    let config_id = extract_arc(request, "arc.config_import_request")
        .get("configId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    match config_import_chips().run(
        &CONFIG_IMPORT_COLD_POLICY,
        ConfigTransferHotInput { config_id },
    ) {
        Ok(receipt) => json!({
            "ok": true,
            "outputs": {
                "arc.import_result": {
                    "configId": receipt.config_id,
                    "imported": true,
                    "state": receipt.state,
                },
            }
        }),
        Err(error) => json!({ "ok": false, "error": error }),
    }
}

pub fn inspect_dagpipe_json() -> Result<Value, String> {
    let bound_catalog = catalog().map_err(str::to_string)?;
    let _ = population_bindings().map_err(str::to_string)?;
    let compiled_sese = crate::compile_all_dagpipe_phases_result()?;
    for op in OPERATIONS {
        if bound_catalog.resolve(op.command).is_none() {
            return Err(format!("CATALOG_UNBOUND_OPERATION:{}", op.command));
        }
    }

    let mut chip_inspections = vec![
        input_dispatch_chips().inspect(),
        control_command_chips().inspect(),
        config_export_chips().inspect(),
        config_import_chips().inspect(),
    ];
    chip_inspections.extend(crate::phase2_core::inspect_phase2_chips());
    chip_inspections.extend(crate::phase3_core::inspect_phase3_chips());
    chip_inspections.extend(crate::phase4_core::inspect_phase4_chips());
    chip_inspections.extend(crate::phase5_core::inspect_phase5_chips());
    chip_inspections.extend(crate::phase6_core::inspect_phase6_chips());
    chip_inspections.extend(crate::phase7_core::inspect_phase7_chips());

    let mut execution = Map::new();
    let mut chip_graphs = Vec::with_capacity(chip_inspections.len());
    for item in chip_inspections {
        execution.insert(
            item.graph.id.clone(),
            serde_json::to_value(&item.execution).map_err(|e| e.to_string())?,
        );
        chip_graphs.push(serde_json::to_value(&item.graph).map_err(|e| e.to_string())?);
    }

    let objects: Vec<Value> = OBJECTS
        .iter()
        .map(|o| {
            json!({
                "object": o.object,
                "id_field": o.id_field,
                "authority_store": o.authority_store,
                "derived_views": o.derived_views,
                "owner": o.owner,
                "stateful": o.stateful,
            })
        })
        .collect();
    let relations: Vec<Value> = RELATIONS
        .iter()
        .map(|r| {
            json!({
                "from": r.from,
                "relation": r.relation,
                "to": r.to,
                "cardinality": r.cardinality,
                "direction": r.direction,
            })
        })
        .collect();

    Ok(json!({
        "ok": true,
        "commands": OPERATIONS,
        "objects": objects,
        "relations": relations,
        "execution": Value::Object(execution),
        "graphs": chip_graphs,
        "seseGraphs": compiled_sese,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ontology_catalog_and_4slot_chips_bind_inspect_and_swap_cold_policy() {
        let inspected = inspect_dagpipe_json().expect("inspect_dagpipe_json");
        assert_eq!(inspected["ok"], true);
        assert_eq!(inspected["commands"].as_array().unwrap().len(), 15);
        assert_eq!(inspected["objects"].as_array().unwrap().len(), 169);
        assert_eq!(inspected["relations"].as_array().unwrap().len(), 168);
        assert_eq!(inspected["graphs"].as_array().unwrap().len(), 16);
        assert_eq!(inspected["seseGraphs"].as_array().unwrap().len(), 15);

        // Prove Cold-Slot swap flips control_command_chips decision without touching Chip code
        let denied_hot = ControlCommandHotInput {
            command_id: "cmd-7".into(),
            allow_control: false,
        };
        assert!(control_command_chips()
            .run(&DEFAULT_CONTROL_COMMAND_COLD_POLICY, denied_hot.clone())
            .is_err());
        let permissive_cold = ControlCommandColdPolicy {
            require_capability_allow: false,
            completed_state: "bypassed-in-test",
        };
        assert_eq!(
            control_command_chips()
                .run(&permissive_cold, denied_hot)
                .expect("cold policy swap allows"),
            ControlCommandReceipt {
                command_id: "cmd-7".into(),
                state: "bypassed-in-test",
            }
        );

        let bindings = population_bindings().expect("population bindings");
        assert_eq!(
            bindings
                .channel_ownership
                .keys(&json!({ "clientId": "android-1", "channelId": "ch-main" })),
            Ok(("android-1", "ch-main"))
        );
        assert!(bindings.session_channels.check_count(64).is_ok());
        assert_eq!(
            bindings.session_channels.check_count(65),
            Err("ONTOLOGY_CARDINALITY_MISMATCH")
        );
        assert!(bindings.remote_overlays.check_count(16).is_ok());
        assert_eq!(
            bindings.remote_overlays.check_count(17),
            Err("ONTOLOGY_CARDINALITY_MISMATCH")
        );
        assert!(bindings.control_executions.check_count(256).is_ok());
        assert_eq!(
            bindings.control_executions.check_count(257),
            Err("ONTOLOGY_CARDINALITY_MISMATCH")
        );

        let bound_cat = catalog().expect("catalog");
        let export_op = bound_cat.resolve("runPhase6ConfigExport").expect("alias");
        let export_res = export_op
            .invoke(
                json!({
                    "inputs": {
                        "arc.config_export_request": { "configId": "cfg-42" }
                    }
                })
                .to_string(),
            )
            .expect("json");
        assert_eq!(export_res["ok"], true);
        assert_eq!(
            export_res["outputs"]["arc.exported_config"]["configId"],
            "cfg-42"
        );
    }
}
