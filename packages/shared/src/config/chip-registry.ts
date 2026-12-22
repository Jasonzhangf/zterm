/**
 * Authoritative `@table:chips` registry for every TypeScript chip circuit.
 *
 * One row per circuit (`bindTypedChips` id) or shared atomic chip. Rows are the
 * source of truth for `chip-netlist build --require-registry --enforce-reuse`:
 * - `L0`: domain-agnostic atomic chip, zero IO, typed cold table, fan-in >= 2.
 * - `L1`: composite circuit built only from `L0` chips.
 * - `L2`: scene-level circuit that injects its own cold table.
 *
 * Rust circuits register in their own crate `@table:chips` tables
 * (`daemon-lite`, `zterm-media-rs`, `android/native/dagpipe`).
 */
export type ChipRegistryTier = 'L0' | 'L1' | 'L2';

export interface ChipRegistryRow {
  readonly chipId: string;
  readonly tier: ChipRegistryTier;
  readonly coldPolicy: string;
  readonly inPort: string;
  readonly outPort: string;
  readonly effect: 'Pure' | 'Read' | 'Write' | 'External';
  readonly owner: string;
  readonly sealedRef: string;
}

// @table:chips module=chip_registry
export const CHIP_REGISTRY: readonly ChipRegistryRow[] = Object.freeze([
  { chipId: 'l0.table_decide', tier: 'L0', coldPolicy: 'DecisionRowTable', inPort: 'DecisionFacts', outPort: 'DecisionRow', effect: 'Pure', owner: 'packages/shared/src/operators/l0-primitives.ts', sealedRef: '' },
  { chipId: 'l0.fsm_guard_transition', tier: 'L0', coldPolicy: 'FsmTransitionTable', inPort: 'FsmGuardInput', outPort: 'FsmTableEvalResult', effect: 'Pure', owner: 'packages/shared/src/operators/l0-primitives.ts', sealedRef: '' },
  { chipId: 'l0.retry_backoff_fold', tier: 'L0', coldPolicy: 'RetryBackoffTable', inPort: 'RetryBackoffInput', outPort: 'RetryBackoffResult', effect: 'Pure', owner: 'packages/shared/src/operators/l0-primitives.ts', sealedRef: '' },
  { chipId: 'session_history_storage.collab_merge.chips', tier: 'L2', coldPolicy: 'readonly SessionHistoryCollabMergeRow[]', inPort: 'session_history_collab_merge_facts', outPort: 'session_history_collab_merge_action', effect: 'Pure', owner: 'android/src/hooks/session-history-storage-chips.ts', sealedRef: '' },
  { chipId: 'session_history_storage.group_admission_key.chips', tier: 'L2', coldPolicy: 'readonly SessionHistoryGroupAdmissionRow[]', inPort: 'session_history_group_admission_facts', outPort: 'session_history_group_admission_plan', effect: 'Pure', owner: 'android/src/hooks/session-history-storage-chips.ts', sealedRef: '' },
  { chipId: 'session_history_storage.last_opened_resolution.chips', tier: 'L2', coldPolicy: 'readonly SessionHistoryLastOpenedRow[]', inPort: 'session_history_last_opened_facts', outPort: 'session_history_last_opened_plan', effect: 'Pure', owner: 'android/src/hooks/session-history-storage-chips.ts', sealedRef: '' },
  { chipId: 'session_history_storage.remote_truth_prune.chips', tier: 'L2', coldPolicy: 'readonly SessionHistoryRemotePruneRow[]', inPort: 'session_history_remote_prune_facts', outPort: 'session_history_remote_prune_plan', effect: 'Pure', owner: 'android/src/hooks/session-history-storage-chips.ts', sealedRef: '' },
  { chipId: 'session.saved_connection_route.chips', tier: 'L2', coldPolicy: 'typeof SAVED_CONNECTION_OPEN_ROUTE_TABLE', inPort: 'saved_connection_open_request', outPort: 'saved_connection_open_route', effect: 'Pure', owner: 'android/src/hooks/session-open-action-chips.ts', sealedRef: '' },
  { chipId: 'session.remote_catalog_pick.chips', tier: 'L2', coldPolicy: 'typeof REMOTE_CATALOG_SESSION_PICK_TABLE', inPort: 'remote_catalog_candidates', outPort: 'remote_catalog_session_pick', effect: 'Pure', owner: 'android/src/hooks/session-open-action-chips.ts', sealedRef: '' },
  { chipId: 'session.quick_tab_open_route.chips', tier: 'L2', coldPolicy: 'typeof QUICK_TAB_OPEN_ROUTE_TABLE', inPort: 'quick_tab_request', outPort: 'quick_tab_route_action', effect: 'Pure', owner: 'android/src/hooks/session-open-action-chips.ts', sealedRef: '' },
  { chipId: 'session.stream_control_prepare.chips', tier: 'L2', coldPolicy: 'typeof STREAM_CONTROL_HOST_PREP_TABLE', inPort: 'stream_control_session_state', outPort: 'stream_control_prep_action', effect: 'Pure', owner: 'android/src/hooks/session-open-action-chips.ts', sealedRef: '' },
  { chipId: 'app_update.ota_state_resolve.chips', tier: 'L2', coldPolicy: 'readonly AppUpdateOtaStateProjectionRow[]', inPort: 'app_update_ota_runtime_flags', outPort: 'app_update_ota_state_projection', effect: 'Pure', owner: 'android/src/lib/app-update-chips.ts', sealedRef: '' },
  { chipId: 'app_update.candidate_priority.chips', tier: 'L2', coldPolicy: 'readonly AppUpdateCandidatePriorityRow[]', inPort: 'manifest_candidate_identity', outPort: 'manifest_candidate_priority', effect: 'Pure', owner: 'android/src/lib/app-update-chips.ts', sealedRef: '' },
  { chipId: 'app_update.route_manifest_url.chips', tier: 'L2', coldPolicy: 'readonly AppUpdateRouteManifestRow[]', inPort: 'route_manifest_resolution_facts', outPort: 'route_manifest_resolution_plan', effect: 'Pure', owner: 'android/src/lib/app-update-chips.ts', sealedRef: '' },
  { chipId: 'app_update.check_projection.chips', tier: 'L2', coldPolicy: 'readonly AppUpdateCheckProjectionRow[]', inPort: 'manifest_check_evaluation_facts', outPort: 'manifest_check_projection_plan', effect: 'Pure', owner: 'android/src/lib/app-update-chips.ts', sealedRef: '' },
  { chipId: 'file_transfer.download_start_admit.chips', tier: 'L2', coldPolicy: 'typeof FILE_DOWNLOAD_START_ADMISSION_TABLE', inPort: 'download_start_request', outPort: 'download_start_admission', effect: 'Pure', owner: 'android/src/lib/file-transfer-session-chips.ts', sealedRef: '' },
  { chipId: 'file_transfer.preview_chunk_admit.chips', tier: 'L2', coldPolicy: 'typeof FILE_PREVIEW_CHUNK_COLD_SLOT', inPort: 'preview_chunk_frame', outPort: 'preview_chunk_admission', effect: 'Pure', owner: 'android/src/lib/file-transfer-session-chips.ts', sealedRef: '' },
  { chipId: 'file_transfer.download_chunk_admit.chips', tier: 'L2', coldPolicy: 'typeof FILE_DOWNLOAD_CHUNK_ADMISSION_TABLE', inPort: 'download_chunk_frame', outPort: 'download_chunk_admission', effect: 'Pure', owner: 'android/src/lib/file-transfer-session-chips.ts', sealedRef: '' },
  { chipId: 'file_transfer.download_complete_integrity.chips', tier: 'L2', coldPolicy: 'typeof FILE_DOWNLOAD_COMPLETION_POLICY_TABLE', inPort: 'completed_download_facts', outPort: 'download_completion_integrity', effect: 'Pure', owner: 'android/src/lib/file-transfer-session-chips.ts', sealedRef: '' },
  { chipId: 'live_tui_runtime.tool_action_route.chips', tier: 'L2', coldPolicy: 'readonly LiveTuiToolActionRouteRow[]', inPort: 'live_tui_tool_action_facts', outPort: 'live_tui_tool_action_plan', effect: 'Pure', owner: 'android/src/live-tui-runtime-chips.ts', sealedRef: '' },
  { chipId: 'live_tui_runtime.host_source_projection.chips', tier: 'L2', coldPolicy: 'readonly LiveTuiHostSourceProjectionRow[]', inPort: 'live_tui_host_source_facts', outPort: 'live_tui_host_source_kind', effect: 'Pure', owner: 'android/src/live-tui-runtime-chips.ts', sealedRef: '' },
  { chipId: 'live_tui_runtime.profile_save_tab.chips', tier: 'L2', coldPolicy: 'readonly LiveTuiProfileSaveTabRow[]', inPort: 'live_tui_profile_save_tab_facts', outPort: 'live_tui_profile_save_tab_action', effect: 'Pure', owner: 'android/src/live-tui-runtime-chips.ts', sealedRef: '' },
  { chipId: 'live_tui_runtime.profile_restore_tab.chips', tier: 'L2', coldPolicy: 'readonly LiveTuiProfileRestoreTabRow[]', inPort: 'live_tui_profile_restore_tab_facts', outPort: 'live_tui_profile_restore_tab_action', effect: 'Pure', owner: 'android/src/live-tui-runtime-chips.ts', sealedRef: '' },
  { chipId: 'app_shell.deep_link_session_route.chips', tier: 'L2', coldPolicy: 'readonly AppDeepLinkSessionRouteRow[]', inPort: 'app_deep_link_facts', outPort: 'app_deep_link_plan', effect: 'Pure', owner: 'android/src/live-tui-runtime-chips.ts', sealedRef: '' },
  { chipId: 'ios.native_host.admit_bridges', tier: 'L2', coldPolicy: 'IosNativeBridgeAdmissionPolicy', inPort: 'raw_deps', outPort: 'verified_deps', effect: 'Pure', owner: 'ios/src/operators/native-bridge-chips.ts', sealedRef: '' },
  { chipId: 'ios_host.bind_adapter', tier: 'L2', coldPolicy: 'IosBridgeBindingPolicy', inPort: 'raw_pair', outPort: 'verified_pair', effect: 'Pure', owner: 'packages/ios-host/src/operators/host-validation-chips.ts', sealedRef: '' },
  { chipId: 'windows.workspace.target_admit', tier: 'L2', coldPolicy: 'WindowsTargetAdmissionPolicy', inPort: 'request', outPort: 'admitted_target', effect: 'Pure', owner: 'win/src/operators/workspace-target-chips.ts', sealedRef: '' },
  { chipId: 'windows.remote_access_client', tier: 'L2', coldPolicy: 'WindowsRemoteAccessPolicy', inPort: 'arc.request', outPort: 'arc.windows_remote_access_result', effect: 'Read', owner: 'win/src/operators/workspace-target-chips.ts', sealedRef: '' },
]);
