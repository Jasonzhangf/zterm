// @table:objects module=zterm_mac
export const MAC_ONTOLOGY_OBJECTS = Object.freeze([
  { object: 'MacWorkbench', idField: 'workbenchId', authorityStore: 'MacAppShell', derivedViews: 'MacPaneWorkbench', owner: 'mac_app', stateful: true },
  { object: 'PanelScreenshot', idField: 'requestId', authorityStore: 'MacPanelScreenshot.tsx', derivedViews: 'ScreenshotPreview', owner: 'mac.panel_screenshot', stateful: true },
  { object: 'MacBridgeTransport', idField: 'connectionId', authorityStore: 'bridge-transport-table.ts', derivedViews: 'BridgeStatus', owner: 'bridge-transport-table', stateful: true },
  { object: 'MacRemoteWindowStage', idField: 'stageId', authorityStore: 'MacRemoteWindowStage', derivedViews: 'StageCanvas', owner: 'mac_stage', stateful: true },
  { object: 'MacRemoteWindowIceCandidatePolicy', idField: 'candidateId', authorityStore: 'operators/mac-remote-window-client-chips.ts', derivedViews: 'MacRemoteWindowClient', owner: 'mac_remote_window_client_chips', stateful: false },
  { object: 'MacRemoteWindowIcePathClassification', idField: 'pairId', authorityStore: 'operators/mac-remote-window-client-chips.ts', derivedViews: 'MacRemoteWindowClient', owner: 'mac_remote_window_client_chips', stateful: false },
  { object: 'MacRemoteWindowTransportRecoveryPolicy', idField: 'connectionId', authorityStore: 'operators/mac-remote-window-client-chips.ts', derivedViews: 'MacRemoteWindowClient', owner: 'mac_remote_window_client_chips', stateful: false },
  { object: 'MacRemoteWindowStreamStartModePolicy', idField: 'streamId', authorityStore: 'operators/mac-remote-window-client-chips.ts', derivedViews: 'MacRemoteWindowClient', owner: 'mac_remote_window_client_chips', stateful: false },
  { object: 'MacWorkbenchTabCloseDisposition', idField: 'tabId', authorityStore: 'operators/mac-workbench-model-chips.ts', derivedViews: 'MacWorkbench', owner: 'mac_workbench_model_chips', stateful: false },
  { object: 'MacWorkbenchConnectionOpenRoute', idField: 'tabId', authorityStore: 'operators/mac-workbench-model-chips.ts', derivedViews: 'MacWorkbench', owner: 'mac_workbench_model_chips', stateful: false },
  { object: 'MacWorkbenchTiledSyncDisposition', idField: 'sourceTabId', authorityStore: 'operators/mac-workbench-model-chips.ts', derivedViews: 'MacWorkbench', owner: 'mac_workbench_model_chips', stateful: false },
  { object: 'MacWorkbenchTabTargetResolution', idField: 'tabId', authorityStore: 'operators/mac-workbench-model-chips.ts', derivedViews: 'MacWorkbench', owner: 'mac_workbench_model_chips', stateful: false },
  { object: 'MacShellOtaInstallProgressPolicy', idField: 'windowId', authorityStore: 'operators/mac-app-shell-chips.ts', derivedViews: 'MacAppShell', owner: 'mac_app_shell_chips', stateful: false },
  { object: 'MacShellOtaCheckOutcomePolicy', idField: 'windowId', authorityStore: 'operators/mac-app-shell-chips.ts', derivedViews: 'MacAppShell', owner: 'mac_app_shell_chips', stateful: false },
  { object: 'MacShellLayoutRestoreDisposition', idField: 'windowId', authorityStore: 'operators/mac-app-shell-chips.ts', derivedViews: 'MacAppShell', owner: 'mac_app_shell_chips', stateful: false },
  { object: 'MacShellHostDraftSaveRoute', idField: 'hostId', authorityStore: 'operators/mac-app-shell-chips.ts', derivedViews: 'MacAppShell', owner: 'mac_app_shell_chips', stateful: false },
]);

// @table:relations module=zterm_mac
export const MAC_ONTOLOGY_RELATIONS = Object.freeze([
  { from: 'MacWorkbench', relation: 'captures', to: 'PanelScreenshot', cardinality: '0..16', direction: 'downward' },
  { from: 'MacWorkbench', relation: 'connects_via', to: 'MacBridgeTransport', cardinality: '0..16', direction: 'downward' },
  { from: 'MacWorkbench', relation: 'presents', to: 'MacRemoteWindowStage', cardinality: '0..8', direction: 'downward' },
  { from: 'MacRemoteWindowStage', relation: 'gates_ice_candidate_via', to: 'MacRemoteWindowIceCandidatePolicy', cardinality: '0..64', direction: 'downward' },
  { from: 'MacRemoteWindowStage', relation: 'classifies_ice_path_via', to: 'MacRemoteWindowIcePathClassification', cardinality: '0..16', direction: 'downward' },
  { from: 'MacRemoteWindowStage', relation: 'recovers_transport_via', to: 'MacRemoteWindowTransportRecoveryPolicy', cardinality: '0..1', direction: 'downward' },
  { from: 'MacRemoteWindowStage', relation: 'plans_stream_start_mode_via', to: 'MacRemoteWindowStreamStartModePolicy', cardinality: '0..1', direction: 'downward' },
  { from: 'MacWorkbench', relation: 'disposes_tab_close_via', to: 'MacWorkbenchTabCloseDisposition', cardinality: '0..64', direction: 'downward' },
  { from: 'MacWorkbench', relation: 'routes_connection_open_via', to: 'MacWorkbenchConnectionOpenRoute', cardinality: '0..16', direction: 'downward' },
  { from: 'MacWorkbench', relation: 'syncs_tiled_panels_via', to: 'MacWorkbenchTiledSyncDisposition', cardinality: '0..8', direction: 'downward' },
  { from: 'MacWorkbench', relation: 'resolves_tab_target_via', to: 'MacWorkbenchTabTargetResolution', cardinality: '0..64', direction: 'downward' },
  { from: 'MacWorkbench', relation: 'projects_ota_install_progress_via', to: 'MacShellOtaInstallProgressPolicy', cardinality: '0..1', direction: 'downward' },
  { from: 'MacWorkbench', relation: 'evaluates_ota_check_outcome_via', to: 'MacShellOtaCheckOutcomePolicy', cardinality: '0..1', direction: 'downward' },
  { from: 'MacWorkbench', relation: 'disposes_layout_restore_via', to: 'MacShellLayoutRestoreDisposition', cardinality: '0..8', direction: 'downward' },
  { from: 'MacWorkbench', relation: 'routes_host_draft_save_via', to: 'MacShellHostDraftSaveRoute', cardinality: '0..32', direction: 'downward' },
]);
