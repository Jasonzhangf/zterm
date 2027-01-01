//! Cold-path JSON dispatch handlers for Wave A7 `mac/` ops (`64..=65`):
//! `mac_workspace_eval` and `mac_ops_eval`.

use serde::{Deserialize, Serialize};
use zterm_v3_l1_remote_window::{
    clamp_rect_to_bounds, clamp_scalar, clamp_target_corner_menu_position,
    classify_panel_drag_facts, classify_platform_string, format_file_hub_target_payload,
    format_virtual_display_title, is_bridge_dispatch_message_type,
    is_bridge_file_transfer_message_type, is_lite_or_router_name, is_point_inside_rect,
    is_remote_stream_source_kind, is_stream_capability_key, is_virtual_display_target,
    is_virtual_display_target_id, match_sibling_bridge_server, normalize_bind_pane_host_mode,
    normalize_rect_between, parse_virtual_display_dims, resolve_bridge_error_recovery,
    resolve_bridge_heartbeat_action, resolve_bridge_input_action,
    resolve_display_target_match_disposition, resolve_host_listing_visibility,
    resolve_host_online_status, resolve_host_stream_capability,
    resolve_legacy_stream_source_kind, resolve_local_desktop_audience_keys,
    resolve_panel_drop_label, resolve_panel_drop_meta, resolve_screenshot_status_message,
    resolve_screenshot_tool_spec, resolve_stage_context_menu_action,
    resolve_stage_effective_source_kind, resolve_stage_recovery_banner,
    resolve_stream_source_behavior, resolve_target_source_kind,
    select_file_hub_target_option_indices, strip_png_data_url_prefix, to_png_data_url,
    BindPaneHostMode, BridgeErrorDisposition, BridgeHeartbeatAction, BridgeInputAction,
    DesktopRectF64, DisplayTargetMatchDisposition, HostOnlineIn, HostRefreshStatus,
    HostStreamCapabilityIn, PanelDropAction, PanelDropFactsIn, RemoteStreamSourceKind,
    ScreenshotAnnotationToolId, ScreenshotHubPushStatus, ScreenshotRemoteSyncStatus,
    SiblingServerMatchIn, StageContextMenuAction, StageRecoveryPhaseClass, TransferDropKind,
    DEFAULT_DESKTOP_OPS_POLICY,
};
use zterm_v3_l1_workspace_projection::{
    build_host_fullscreen_identity_key, build_remote_stream_instance_key,
    classify_synced_target_kind, clamp_sync_split_ratio, clip_ui_text,
    compute_balanced_grid_dims, compute_sync_status_fallback, decide_stop_status_settlement,
    decide_sync_window_group_role, dedupe_sync_item_id, format_shortcut_draft_label,
    is_empty_single_pane_tab, is_registry_entry_fresh, key_to_dom_code,
    resolve_batch_layout_shape, resolve_cloud_layout_host_key, resolve_new_tab_layout,
    resolve_pane_header_action_spec, resolve_pane_switcher_policy,
    resolve_pane_switcher_tier_spec, resolve_panel_group_membership_action,
    resolve_quickbar_mic_badge, resolve_rail_diag_tone_color, resolve_synced_host_group_key,
    resolve_synced_tab_mode, resolve_synced_terminal_backend, resolve_top_right_stream_config_spec,
    resolve_window_initial_restore_policy, should_replace_cloud_layout, step_panel_screenshot,
    tab_matches_host_identity, BatchLayoutShape, NewTabLayoutMode, PanelGroupMembershipMode,
    ScreenshotOp, ScreenshotPhase, StopSettlementAction, SyncWindowGroupRole, SyncedTargetKind,
    WindowInitialRestorePolicy, DEFAULT_WORKBENCH_SYNC_POLICY,
};

use crate::cold_ops::{run_json, ERR_BAD_INPUT};

pub const COLD_OP_MAC_WORKSPACE_EVAL: u32 = 64;
pub const COLD_OP_MAC_OPS_EVAL: u32 = 65;

macro_rules! w7_enum {
    ($wire:ident <-> $domain:ident { $($variant:ident),+ $(,)? }) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
        #[serde(rename_all = "kebab-case")]
        enum $wire { $($variant),+ }
        impl From<$wire> for $domain {
            fn from(v: $wire) -> Self { match v { $($wire::$variant => $domain::$variant),+ } }
        }
        impl From<$domain> for $wire {
            fn from(v: $domain) -> Self { match v { $($domain::$variant => $wire::$variant),+ } }
        }
    };
}

w7_enum!(WireSyncKind <-> SyncedTargetKind { Empty, RemoteDisplay, RemoteWindow, Terminal });
w7_enum!(WireGroupRole <-> SyncWindowGroupRole { Standalone, GroupPrimary, GroupMember });
w7_enum!(WireRestorePolicy <-> WindowInitialRestorePolicy {
    RestoreOwnTabs, RestoreLastSession, FreshEmptyWindow, ApplyDefaultProfile,
});
w7_enum!(WireNewTabMode <-> NewTabLayoutMode { Wide, Medium, Narrow });
w7_enum!(WireBatchShape <-> BatchLayoutShape { Single, LinearRow, LinearColumn, Grid2d });
w7_enum!(WireShotPhase <-> ScreenshotPhase { Idle, Edit, Apps, Capture });
w7_enum!(WireShotOp <-> ScreenshotOp { Edit, Apps, Select, Back, Confirm, Failed, Copied, Cancel });
w7_enum!(WireMembershipMode <-> PanelGroupMembershipMode { None, Detach, Rejoin });
w7_enum!(WireStopAction <-> StopSettlementAction {
    IgnoreNonTerminal, CompleteLocalStop, RecoverUnexpectedRemoteStop, ResetIdleAfterStop,
});
w7_enum!(WireBridgeErrDisp <-> BridgeErrorDisposition { FatalError, BusinessError, RecoverableError });
w7_enum!(WireHeartbeatAct <-> BridgeHeartbeatAction { Noop, TimeoutReconnect, SendPing });
w7_enum!(WireBridgeInputAct <-> BridgeInputAction { Send, ReconnectNow, Drop });
w7_enum!(WireRefreshStatus <-> HostRefreshStatus { Idle, Loading, Ready, Error });
w7_enum!(WireDisplayMatch <-> DisplayTargetMatchDisposition {
    VirtualExact, VirtualSynthesizeSized, VirtualTemplate, VirtualMissing, PhysicalExact, PhysicalFirst,
});
w7_enum!(WireDropAction <-> PanelDropAction {
    PaneReorder, PasteText, PasteImage, DownloadAndPastePath, Ignore,
});
w7_enum!(WireTransferKind <-> TransferDropKind { None, Text, Image, File });
w7_enum!(WireToolId <-> ScreenshotAnnotationToolId { Crop, Arrow, RedactBrush, RedactBlock, Box });
w7_enum!(WireHubStatus <-> ScreenshotHubPushStatus { Shared, Unavailable, Failed });
w7_enum!(WireRemoteSync <-> ScreenshotRemoteSyncStatus { None, Synced, Failed });
w7_enum!(WireSourceKind <-> RemoteStreamSourceKind { Group, Standalone, Fullscreen, Browser });
w7_enum!(WireBindMode <-> BindPaneHostMode {
    Tui, StreamGroup, StreamStandalone, StreamFullscreen, Browser, RemoteStream, Web,
});
w7_enum!(WireStagePhaseClass <-> StageRecoveryPhaseClass { LoadingTargets, Connecting, Error, Default });
w7_enum!(WireContextMenuAct <-> StageContextMenuAction { Ignore, RemotePassthrough, OpenLocalSplitMenu });

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireDesktopRect { left: f64, top: f64, width: f64, height: f64 }
impl From<WireDesktopRect> for DesktopRectF64 {
    fn from(r: WireDesktopRect) -> Self { Self { left: r.left, top: r.top, width: r.width, height: r.height } }
}
impl From<DesktopRectF64> for WireDesktopRect {
    fn from(r: DesktopRectF64) -> Self { Self { left: r.left, top: r.top, width: r.width, height: r.height } }
}

// --- 64: mac_workspace_eval ---

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "kebab-case")]
enum MacWorkspaceReq {
    #[serde(rename_all = "camelCase")]
    ClassifyTargetKind { is_empty: bool, is_remote_stream: bool, is_display_target: bool },
    #[serde(rename_all = "camelCase")]
    DecideGroupRole { is_window_non_fullscreen: bool, has_host_key: bool, group_size: usize, is_primary: bool },
    #[serde(rename_all = "camelCase")]
    ClampSplitRatio { ratio: f64 },
    #[serde(rename_all = "camelCase")]
    HostGroupKey { daemon_host_id: String, device_id: String, hostname: String },
    #[serde(rename_all = "camelCase")]
    TerminalBackend { raw_backend: String },
    #[serde(rename_all = "camelCase")]
    TabMode { raw_mode: String },
    #[serde(rename_all = "camelCase")]
    DedupeItemId { base_id: String, fallback_id: String, seen_ids: Vec<String>, seq_num: usize },
    #[serde(rename_all = "camelCase")]
    SyncStatusFallback { has_cloud: bool },
    #[serde(rename_all = "camelCase")]
    WindowRestorePolicy {
        has_own_saved_tabs: bool, has_initial_display_layout: bool,
        has_other_live_window: bool, has_last_session_tabs: bool,
    },
    #[serde(rename_all = "camelCase")]
    RemoteStreamInstanceKey {
        is_remote_stream: bool, persisted_host_id: String, daemon_host_id: String,
        relay_host_id: String, bridge_host: String, bridge_port: u16, source_kind: String,
    },
    #[serde(rename_all = "camelCase")]
    HostFullscreenIdentityKey {
        host_id: String, daemon_host_id: String, relay_host_id: String,
        bridge_host: String, bridge_port: u16,
    },
    #[serde(rename_all = "camelCase")]
    TabMatchesHostIdentity {
        tab_persisted_id: String, host_id: String, tab_daemon_id: String, host_daemon_id: String,
        tab_relay_id: String, host_relay_id: String, tab_bridge_host: String, tab_bridge_port: u16,
        host_bridge_host: String, host_bridge_port: u16,
    },
    #[serde(rename_all = "camelCase")]
    IsRegistryEntryFresh { updated_at_ms: f64, now_ms: f64 },
    #[serde(rename_all = "camelCase")]
    IsEmptySinglePaneTab { pane_count: usize, all_tabs_empty: bool },
    #[serde(rename_all = "camelCase")]
    NewTabLayout { width: f64 },
    #[serde(rename_all = "camelCase")]
    BatchLayoutShape { pane_count: usize, preset: String, portrait: bool },
    #[serde(rename_all = "camelCase")]
    BalancedGridDims { item_count: usize },
    #[serde(rename_all = "camelCase")]
    CloudLayoutHostKey { daemon_host_id: String, device_id: String, hostname: String, group_id: String },
    #[serde(rename_all = "camelCase")]
    ShouldReplaceCloudLayout {
        has_existing: bool, existing_time_ms: f64, existing_version: u64,
        next_time_ms: f64, next_version: u64,
    },
    #[serde(rename_all = "camelCase")]
    KeyToDomCode { raw_key: String },
    #[serde(rename_all = "camelCase")]
    ShortcutDraftLabel {
        draft_label: String, key: String, ctrl_key: bool, alt_key: bool, shift_key: bool, meta_key: bool,
    },
    #[serde(rename_all = "camelCase")]
    QuickbarMicBadge { mic_pending: bool, mic_active: bool },
    #[serde(rename_all = "camelCase")]
    StepPanelScreenshot { phase: WireShotPhase, shot_op: WireShotOp },
    #[serde(rename_all = "camelCase")]
    RailDiagToneColor { status: String },
    #[serde(rename_all = "camelCase")]
    ClipUiText { raw: String, max_chars: usize },
    #[serde(rename_all = "camelCase")]
    PaneHeaderActionSpec { action_id: String },
    #[serde(rename_all = "camelCase")]
    PaneSwitcherTierSpec { tier: String },
    #[serde(rename_all = "camelCase")]
    TopRightStreamConfigSpec { scope: String },
    #[serde(rename_all = "camelCase")]
    PaneSwitcherPolicy { is_split_pane: bool, has_slot_crop: bool, has_bound_host: bool },
    #[serde(rename_all = "camelCase")]
    PanelGroupMembership {
        is_streaming: bool, is_app_window: bool, is_in_combined_group: bool,
        has_detach_handler: bool, has_rejoin_handler: bool,
    },
    #[serde(rename_all = "camelCase")]
    StopStatusSettlement {
        status: String, local_stop_pending: bool, has_active_target: bool, disposed: bool,
    },
}

// --- 65: mac_ops_eval ---

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "kebab-case")]
enum MacOpsReq {
    #[serde(rename_all = "camelCase")]
    MatchSiblingServer {
        server_name: String,
        #[serde(default)] server_target_host: Option<String>,
        #[serde(default)] server_relay_host_id: Option<String>,
        #[serde(default)] query_daemon_host_id: Option<String>,
        #[serde(default)] query_relay_host_id: Option<String>,
        query_bridge_host: String,
        query_host_name_lower: String,
    },
    #[serde(rename_all = "camelCase")]
    IsFileTransferMsg { message_type: String },
    #[serde(rename_all = "camelCase")]
    IsDispatchMsg { message_type: String },
    #[serde(rename_all = "camelCase")]
    BridgeErrorRecovery { #[serde(default)] code: Option<String>, is_auth_failure_hint: bool },
    #[serde(rename_all = "camelCase")]
    BridgeHeartbeatAction { socket_open: bool, now_ms: f64, last_pong_at_ms: f64, pong_timeout_ms: f64 },
    #[serde(rename_all = "camelCase")]
    BridgeInputAction {
        status: String, socket_open: bool, has_last_connect_args: bool,
        is_non_retryable: bool, reconnect_pending: bool,
    },
    #[serde(rename_all = "camelCase")]
    ClassifyPlatform { #[serde(default)] platform: Option<String> },
    #[serde(rename_all = "camelCase")]
    IsLiteOrRouterName { name: String },
    #[serde(rename_all = "camelCase")]
    IsStreamCapKey { cap: String },
    #[serde(rename_all = "camelCase")]
    HostOnlineStatus {
        refresh_status: WireRefreshStatus, is_loopback: bool, has_relay_presence: bool,
        relay_connected: bool, has_offline_tag: bool, has_online_tag: bool,
        has_directory_online: bool, directory_is_online: bool, has_live_sessions: bool,
    },
    #[serde(rename_all = "camelCase")]
    HostStreamCapability {
        is_self_or_loopback: bool, is_lite_or_router: bool, has_health_media: bool,
        health_media_available: bool, has_explicit_media_cap: bool, is_desktop_platform: bool,
        is_headless_or_mobile_platform: bool, has_empty_platform_non_lite: bool,
    },
    #[serde(rename_all = "camelCase")]
    HostListingVisibility { is_online: bool, supports_stream: bool },
    #[serde(rename_all = "camelCase")]
    IsVirtualDisplayTargetId { #[serde(default)] target_id: Option<String> },
    #[serde(rename_all = "camelCase")]
    IsVirtualDisplayTarget {
        #[serde(default)] app_bundle_id: Option<String>,
        #[serde(default)] window_id: Option<String>,
        #[serde(default)] stream_target_id: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    ParseVirtualDisplayDims { #[serde(default)] target_id: Option<String> },
    #[serde(rename_all = "camelCase")]
    FormatVirtualDisplayTitle {
        width: u32, height: u32, #[serde(default)] adapted_label: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    DisplayTargetMatch {
        prefers_virtual: bool, has_exact_virtual: bool, has_virtual_template: bool,
        has_parsed_virtual_dims: bool, has_exact_physical: bool,
    },
    #[serde(rename_all = "camelCase")]
    ClassifyPanelDrag {
        has_pane_tab: bool, has_transfer_item: bool, transfer_kind: WireTransferKind,
        has_image_file: bool, has_non_image_file: bool, has_files_type: bool, has_plain_text: bool,
    },
    #[serde(rename_all = "camelCase")]
    PanelDropMeta { action: WireDropAction },
    #[serde(rename_all = "camelCase")]
    PanelDropLabel { action: WireDropAction, #[serde(default)] target_title: Option<String> },
    #[serde(rename_all = "camelCase")]
    ScreenshotToolSpec { tool_id: WireToolId },
    #[serde(rename_all = "camelCase")]
    ScreenshotStatusMessage {
        hub_status: WireHubStatus, local_copied: bool, remote_status: WireRemoteSync,
    },
    #[serde(rename_all = "camelCase")]
    ClampScalar { value: f64, min: f64, max: f64 },
    #[serde(rename_all = "camelCase")]
    ClampRectToBounds { rect: WireDesktopRect, bounds: WireDesktopRect },
    #[serde(rename_all = "camelCase")]
    NormalizeRectBetween { ax: f64, ay: f64, bx: f64, by: f64, bounds: WireDesktopRect },
    #[serde(rename_all = "camelCase")]
    StripPngPrefix { input: String },
    #[serde(rename_all = "camelCase")]
    ToPngDataUrl { input: String },
    #[serde(rename_all = "camelCase")]
    StreamSourceBehavior { source_kind: WireSourceKind },
    #[serde(rename_all = "camelCase")]
    IsStreamSourceKind { value: String },
    #[serde(rename_all = "camelCase")]
    LegacyStreamSourceKind {
        #[serde(default)] explicit: Option<WireSourceKind>, is_browser: bool,
        #[serde(default)] remote_stream_mode: Option<String>,
        #[serde(default)] remote_stream_target_id: Option<String>,
        is_isolation_standalone: bool,
    },
    #[serde(rename_all = "camelCase")]
    TargetSourceKind {
        is_display: bool, current_group_merged: bool, is_browser: bool,
        multi_or_merged: bool, is_standalone: bool,
    },
    #[serde(rename_all = "camelCase")]
    StageEffectiveSourceKind {
        #[serde(default)] explicit: Option<WireSourceKind>, prefer_browser_target: bool,
        #[serde(default)] dedicated_stream_mode: Option<String>,
        prefer_shared_group_restore: bool, has_source_persist_key: bool,
    },
    #[serde(rename_all = "camelCase")]
    NormalizeBindMode { mode: WireBindMode },
    #[serde(rename_all = "camelCase")]
    StageRecoveryBanner { phase_class: WireStagePhaseClass, error: String },
    #[serde(rename_all = "camelCase")]
    ClampCornerMenuPos {
        trigger_right: f64, trigger_bottom: f64,
        #[serde(default)] container_bounds: Option<WireDesktopRect>,
        viewport_width: f64, viewport_height: f64,
    },
    #[serde(rename_all = "camelCase")]
    FormatFileHubTarget { target_id: String },
    #[serde(rename_all = "camelCase")]
    LocalDesktopAudienceKeys { #[serde(default)] local_host_name: Option<String> },
    #[serde(rename_all = "camelCase")]
    SelectFileHubTargetIndices { target_ids: Vec<String> },
    #[serde(rename_all = "camelCase")]
    StageContextMenuAction {
        is_overlay_target: bool, is_shift_key: bool,
        has_rendered_media_rect: bool, is_inside_rendered_media: bool,
    },
    #[serde(rename_all = "camelCase")]
    IsPointInsideRect { x: f64, y: f64, rect: WireDesktopRect },
}

/// Dispatches Wave A7 desktop workspace & ops cold opcodes (`64..=65`).
pub(crate) fn dispatch_wave7_op(op_code: u32, req_bytes: &[u8]) -> Option<Result<Vec<u8>, i32>> {
    match op_code {
        COLD_OP_MAC_WORKSPACE_EVAL => Some(dispatch_mac_workspace(req_bytes)),
        COLD_OP_MAC_OPS_EVAL => Some(dispatch_mac_ops(req_bytes)),
        _ => None,
    }
}

fn dispatch_mac_workspace(req_bytes: &[u8]) -> Result<Vec<u8>, i32> {
    let pol = &DEFAULT_WORKBENCH_SYNC_POLICY;
    run_json(req_bytes, |req: MacWorkspaceReq| match req {
        MacWorkspaceReq::ClassifyTargetKind { is_empty, is_remote_stream, is_display_target } => {
            let kind = classify_synced_target_kind(pol, is_empty, is_remote_stream, is_display_target)
                .map_err(|_| ERR_BAD_INPUT)?;
            Ok(serde_json::json!({ "kind": WireSyncKind::from(kind) }))
        }
        MacWorkspaceReq::DecideGroupRole { is_window_non_fullscreen, has_host_key, group_size, is_primary } => {
            let role = decide_sync_window_group_role(pol, is_window_non_fullscreen, has_host_key, group_size, is_primary)
                .map_err(|_| ERR_BAD_INPUT)?;
            Ok(serde_json::json!({ "role": WireGroupRole::from(role) }))
        }
        MacWorkspaceReq::ClampSplitRatio { ratio } => Ok(serde_json::json!({ "ratio": clamp_sync_split_ratio(pol, ratio) })),
        MacWorkspaceReq::HostGroupKey { daemon_host_id, device_id, hostname } => Ok(serde_json::json!({
            "key": resolve_synced_host_group_key(&daemon_host_id, &device_id, &hostname),
        })),
        MacWorkspaceReq::TerminalBackend { raw_backend } => Ok(serde_json::json!({
            "backend": resolve_synced_terminal_backend(&raw_backend),
        })),
        MacWorkspaceReq::TabMode { raw_mode } => Ok(serde_json::json!({
            "mode": resolve_synced_tab_mode(&raw_mode),
        })),
        MacWorkspaceReq::DedupeItemId { base_id, fallback_id, seen_ids, seq_num } => Ok(serde_json::json!({
            "id": dedupe_sync_item_id(&base_id, &fallback_id, &seen_ids, seq_num),
        })),
        MacWorkspaceReq::SyncStatusFallback { has_cloud } => Ok(serde_json::json!({
            "status": compute_sync_status_fallback(has_cloud),
        })),
        MacWorkspaceReq::WindowRestorePolicy { has_own_saved_tabs, has_initial_display_layout, has_other_live_window, has_last_session_tabs } => {
            let policy = resolve_window_initial_restore_policy(
                pol, has_own_saved_tabs, has_initial_display_layout, has_other_live_window, has_last_session_tabs,
            ).map_err(|_| ERR_BAD_INPUT)?;
            Ok(serde_json::json!({ "policy": WireRestorePolicy::from(policy) }))
        }
        MacWorkspaceReq::RemoteStreamInstanceKey { is_remote_stream, persisted_host_id, daemon_host_id, relay_host_id, bridge_host, bridge_port, source_kind } => {
            Ok(serde_json::json!({
                "key": build_remote_stream_instance_key(
                    is_remote_stream, &persisted_host_id, &daemon_host_id, &relay_host_id,
                    &bridge_host, bridge_port, &source_kind,
                ),
            }))
        }
        MacWorkspaceReq::HostFullscreenIdentityKey { host_id, daemon_host_id, relay_host_id, bridge_host, bridge_port } => {
            Ok(serde_json::json!({
                "key": build_host_fullscreen_identity_key(&host_id, &daemon_host_id, &relay_host_id, &bridge_host, bridge_port),
            }))
        }
        MacWorkspaceReq::TabMatchesHostIdentity { tab_persisted_id, host_id, tab_daemon_id, host_daemon_id, tab_relay_id, host_relay_id, tab_bridge_host, tab_bridge_port, host_bridge_host, host_bridge_port } => {
            Ok(serde_json::json!({
                "matches": tab_matches_host_identity(
                    &tab_persisted_id, &host_id, &tab_daemon_id, &host_daemon_id, &tab_relay_id,
                    &host_relay_id, &tab_bridge_host, tab_bridge_port, &host_bridge_host, host_bridge_port,
                ),
            }))
        }
        MacWorkspaceReq::IsRegistryEntryFresh { updated_at_ms, now_ms } => Ok(serde_json::json!({
            "fresh": is_registry_entry_fresh(pol, updated_at_ms, now_ms),
        })),
        MacWorkspaceReq::IsEmptySinglePaneTab { pane_count, all_tabs_empty } => Ok(serde_json::json!({
            "empty": is_empty_single_pane_tab(pane_count, all_tabs_empty),
        })),
        MacWorkspaceReq::NewTabLayout { width } => {
            let cfg = resolve_new_tab_layout(pol, width).map_err(|_| ERR_BAD_INPUT)?;
            Ok(serde_json::json!({
                "mode": WireNewTabMode::from(cfg.mode),
                "hostColumns": cfg.host_columns,
                "cloudColumns": cfg.cloud_columns,
                "splitTwoColumn": cfg.split_two_column,
            }))
        }
        MacWorkspaceReq::BatchLayoutShape { pane_count, preset, portrait } => {
            let shape = resolve_batch_layout_shape(pol, pane_count, &preset, portrait).map_err(|_| ERR_BAD_INPUT)?;
            Ok(serde_json::json!({ "shape": WireBatchShape::from(shape) }))
        }
        MacWorkspaceReq::BalancedGridDims { item_count } => {
            let (group_count, per_group) = compute_balanced_grid_dims(item_count);
            Ok(serde_json::json!({ "groupCount": group_count, "perGroup": per_group }))
        }
        MacWorkspaceReq::CloudLayoutHostKey { daemon_host_id, device_id, hostname, group_id } => Ok(serde_json::json!({
            "key": resolve_cloud_layout_host_key(&daemon_host_id, &device_id, &hostname, &group_id),
        })),
        MacWorkspaceReq::ShouldReplaceCloudLayout { has_existing, existing_time_ms, existing_version, next_time_ms, next_version } => {
            Ok(serde_json::json!({
                "replace": should_replace_cloud_layout(has_existing, existing_time_ms, existing_version, next_time_ms, next_version),
            }))
        }
        MacWorkspaceReq::KeyToDomCode { raw_key } => Ok(serde_json::json!({ "code": key_to_dom_code(&raw_key) })),
        MacWorkspaceReq::ShortcutDraftLabel { draft_label, key, ctrl_key, alt_key, shift_key, meta_key } => {
            Ok(serde_json::json!({
                "label": format_shortcut_draft_label(&draft_label, &key, ctrl_key, alt_key, shift_key, meta_key),
            }))
        }
        MacWorkspaceReq::QuickbarMicBadge { mic_pending, mic_active } => Ok(serde_json::json!({
            "badge": resolve_quickbar_mic_badge(mic_pending, mic_active),
        })),
        MacWorkspaceReq::StepPanelScreenshot { phase, shot_op } => Ok(serde_json::json!({
            "nextPhase": step_panel_screenshot(pol, phase.into(), shot_op.into()).map(WireShotPhase::from),
        })),
        MacWorkspaceReq::RailDiagToneColor { status } => Ok(serde_json::json!({
            "color": resolve_rail_diag_tone_color(pol, &status),
        })),
        MacWorkspaceReq::ClipUiText { raw, max_chars } => Ok(serde_json::json!({ "text": clip_ui_text(&raw, max_chars) })),
        MacWorkspaceReq::PaneHeaderActionSpec { action_id } => {
            let s = resolve_pane_header_action_spec(&action_id).map_err(|_| ERR_BAD_INPUT)?;
            Ok(serde_json::json!({
                "actionId": s.action_id, "icon": s.icon, "label": s.label,
                "tooltip": s.tooltip, "streamOnly": s.stream_only, "requiresHandler": s.requires_handler,
            }))
        }
        MacWorkspaceReq::PaneSwitcherTierSpec { tier } => {
            let s = resolve_pane_switcher_tier_spec(&tier).map_err(|_| ERR_BAD_INPUT)?;
            Ok(serde_json::json!({
                "tier": s.tier, "title": s.title,
                "showDetachFromGroupButton": s.show_detach_from_group_button,
                "showCurrentHostApps": s.show_current_host_apps,
                "showActiveGroups": s.show_active_groups, "showDisplays": s.show_displays,
                "showVirtualDisplays": s.show_virtual_displays, "showHostList": s.show_host_list,
                "showHostActions": s.show_host_actions, "backTier": s.back_tier,
                "backLabel": s.back_label, "nextTier": s.next_tier, "nextTierLabel": s.next_tier_label,
            }))
        }
        MacWorkspaceReq::TopRightStreamConfigSpec { scope } => {
            let s = resolve_top_right_stream_config_spec(&scope).map_err(|_| ERR_BAD_INPUT)?;
            Ok(serde_json::json!({
                "scope": s.scope, "heading": s.heading, "scopeBadge": s.scope_badge,
                "showEditCurrentGroup": s.show_edit_current_group,
                "editCurrentGroupHint": s.edit_current_group_hint,
                "showBandwidthAxes": s.show_bandwidth_axes,
                "showDynamicWeakNetScale": s.show_dynamic_weak_net_scale,
                "showFontTierSelector": s.show_font_tier_selector,
                "showEncoderControls": s.show_encoder_controls,
                "encoderScopeNotice": s.encoder_scope_notice,
            }))
        }
        MacWorkspaceReq::PaneSwitcherPolicy { is_split_pane, has_slot_crop, has_bound_host } => {
            let (allow_group, default_step) = resolve_pane_switcher_policy(pol, is_split_pane, has_slot_crop, has_bound_host)
                .map_err(|_| ERR_BAD_INPUT)?;
            Ok(serde_json::json!({ "allowGroup": allow_group, "defaultStep": default_step }))
        }
        MacWorkspaceReq::PanelGroupMembership { is_streaming, is_app_window, is_in_combined_group, has_detach_handler, has_rejoin_handler } => {
            let s = resolve_panel_group_membership_action(
                pol, is_streaming, is_app_window, is_in_combined_group, has_detach_handler, has_rejoin_handler,
            ).map_err(|_| ERR_BAD_INPUT)?;
            Ok(serde_json::json!({
                "mode": WireMembershipMode::from(s.mode), "label": s.label,
                "menuLabel": s.menu_label, "tooltip": s.tooltip,
            }))
        }
        MacWorkspaceReq::StopStatusSettlement { status, local_stop_pending, has_active_target, disposed } => {
            let (action, is_terminal) = decide_stop_status_settlement(pol, &status, local_stop_pending, has_active_target, disposed)
                .map_err(|_| ERR_BAD_INPUT)?;
            Ok(serde_json::json!({ "action": WireStopAction::from(action), "isTerminal": is_terminal }))
        }
    })
}

fn dispatch_mac_ops(req_bytes: &[u8]) -> Result<Vec<u8>, i32> {
    let pol = &DEFAULT_DESKTOP_OPS_POLICY;
    run_json(req_bytes, |req: MacOpsReq| match req {
        MacOpsReq::MatchSiblingServer { server_name, server_target_host, server_relay_host_id, query_daemon_host_id, query_relay_host_id, query_bridge_host, query_host_name_lower } => {
            Ok(serde_json::json!({
                "matches": match_sibling_bridge_server(SiblingServerMatchIn {
                    server_name: &server_name,
                    server_target_host: server_target_host.as_deref(),
                    server_relay_host_id: server_relay_host_id.as_deref(),
                    query_daemon_host_id: query_daemon_host_id.as_deref(),
                    query_relay_host_id: query_relay_host_id.as_deref(),
                    query_bridge_host: &query_bridge_host,
                    query_host_name_lower: &query_host_name_lower,
                }),
            }))
        }
        MacOpsReq::IsFileTransferMsg { message_type } => Ok(serde_json::json!({
            "isFileTransfer": is_bridge_file_transfer_message_type(&message_type),
        })),
        MacOpsReq::IsDispatchMsg { message_type } => Ok(serde_json::json!({
            "isDispatch": is_bridge_dispatch_message_type(&message_type),
        })),
        MacOpsReq::BridgeErrorRecovery { code, is_auth_failure_hint } => {
            let out = resolve_bridge_error_recovery(pol, code.as_deref(), is_auth_failure_hint).map_err(|_| ERR_BAD_INPUT)?;
            Ok(serde_json::json!({
                "disposition": WireBridgeErrDisp::from(out.disposition),
                "closeSocket": out.close_socket,
                "scheduleReconnect": out.schedule_reconnect,
                "preserveConnectedStatus": out.preserve_connected_status,
            }))
        }
        MacOpsReq::BridgeHeartbeatAction { socket_open, now_ms, last_pong_at_ms, pong_timeout_ms } => {
            let action = resolve_bridge_heartbeat_action(pol, socket_open, now_ms, last_pong_at_ms, pong_timeout_ms)
                .map_err(|_| ERR_BAD_INPUT)?;
            Ok(serde_json::json!({ "action": WireHeartbeatAct::from(action) }))
        }
        MacOpsReq::BridgeInputAction { status, socket_open, has_last_connect_args, is_non_retryable, reconnect_pending } => {
            let action = resolve_bridge_input_action(pol, &status, socket_open, has_last_connect_args, is_non_retryable, reconnect_pending)
                .map_err(|_| ERR_BAD_INPUT)?;
            Ok(serde_json::json!({ "action": WireBridgeInputAct::from(action) }))
        }
        MacOpsReq::ClassifyPlatform { platform } => {
            let c = classify_platform_string(platform.as_deref());
            Ok(serde_json::json!({
                "isEmpty": c.is_empty, "isDesktop": c.is_desktop,
                "isHeadlessOrMobile": c.is_headless_or_mobile, "isOpenwrt": c.is_openwrt,
            }))
        }
        MacOpsReq::IsLiteOrRouterName { name } => Ok(serde_json::json!({ "isLiteOrRouter": is_lite_or_router_name(&name) })),
        MacOpsReq::IsStreamCapKey { cap } => Ok(serde_json::json!({ "isStreamCap": is_stream_capability_key(&cap) })),
        MacOpsReq::HostOnlineStatus { refresh_status, is_loopback, has_relay_presence, relay_connected, has_offline_tag, has_online_tag, has_directory_online, directory_is_online, has_live_sessions } => {
            let online = resolve_host_online_status(pol, HostOnlineIn {
                refresh_status: refresh_status.into(), is_loopback, has_relay_presence,
                relay_connected, has_offline_tag, has_online_tag,
                has_directory_online, directory_is_online, has_live_sessions,
            }).map_err(|_| ERR_BAD_INPUT)?;
            Ok(serde_json::json!({ "online": online }))
        }
        MacOpsReq::HostStreamCapability { is_self_or_loopback, is_lite_or_router, has_health_media, health_media_available, has_explicit_media_cap, is_desktop_platform, is_headless_or_mobile_platform, has_empty_platform_non_lite } => {
            let supported = resolve_host_stream_capability(pol, HostStreamCapabilityIn {
                is_self_or_loopback, is_lite_or_router, has_health_media, health_media_available,
                has_explicit_media_cap, is_desktop_platform, is_headless_or_mobile_platform,
                has_empty_platform_non_lite,
            }).map_err(|_| ERR_BAD_INPUT)?;
            Ok(serde_json::json!({ "supported": supported }))
        }
        MacOpsReq::HostListingVisibility { is_online, supports_stream } => {
            let visible = resolve_host_listing_visibility(pol, is_online, supports_stream).map_err(|_| ERR_BAD_INPUT)?;
            Ok(serde_json::json!({ "visible": visible }))
        }
        MacOpsReq::IsVirtualDisplayTargetId { target_id } => Ok(serde_json::json!({
            "isVirtual": is_virtual_display_target_id(target_id.as_deref()),
        })),
        MacOpsReq::IsVirtualDisplayTarget { app_bundle_id, window_id, stream_target_id } => Ok(serde_json::json!({
            "isVirtual": is_virtual_display_target(app_bundle_id.as_deref(), window_id.as_deref(), stream_target_id.as_deref()),
        })),
        MacOpsReq::ParseVirtualDisplayDims { target_id } => Ok(serde_json::json!({
            "dims": parse_virtual_display_dims(target_id.as_deref()).map(|(w, h)| serde_json::json!({ "width": w, "height": h })),
        })),
        MacOpsReq::FormatVirtualDisplayTitle { width, height, adapted_label } => Ok(serde_json::json!({
            "title": format_virtual_display_title(width, height, adapted_label.as_deref()),
        })),
        MacOpsReq::DisplayTargetMatch { prefers_virtual, has_exact_virtual, has_virtual_template, has_parsed_virtual_dims, has_exact_physical } => {
            let disp = resolve_display_target_match_disposition(
                pol, prefers_virtual, has_exact_virtual, has_virtual_template, has_parsed_virtual_dims, has_exact_physical,
            ).map_err(|_| ERR_BAD_INPUT)?;
            Ok(serde_json::json!({ "disposition": WireDisplayMatch::from(disp) }))
        }
        MacOpsReq::ClassifyPanelDrag { has_pane_tab, has_transfer_item, transfer_kind, has_image_file, has_non_image_file, has_files_type, has_plain_text } => {
            let action = classify_panel_drag_facts(pol, PanelDropFactsIn {
                has_pane_tab, has_transfer_item, transfer_kind: transfer_kind.into(),
                has_image_file, has_non_image_file, has_files_type, has_plain_text,
            }).map_err(|_| ERR_BAD_INPUT)?;
            Ok(serde_json::json!({ "action": WireDropAction::from(action) }))
        }
        MacOpsReq::PanelDropMeta { action } => {
            let (show, template) = resolve_panel_drop_meta(action.into());
            Ok(serde_json::json!({ "show": show, "template": template }))
        }
        MacOpsReq::PanelDropLabel { action, target_title } => Ok(serde_json::json!({
            "label": resolve_panel_drop_label(action.into(), target_title.as_deref()),
        })),
        MacOpsReq::ScreenshotToolSpec { tool_id } => Ok(serde_json::json!({
            "spec": resolve_screenshot_tool_spec(tool_id.into()).map(|s| serde_json::json!({
                "label": s.label, "tooltip": s.tooltip, "cursor": s.cursor, "geometryKind": s.geometry_kind,
            })),
        })),
        MacOpsReq::ScreenshotStatusMessage { hub_status, local_copied, remote_status } => Ok(serde_json::json!({
            "message": resolve_screenshot_status_message(hub_status.into(), local_copied, remote_status.into()),
        })),
        MacOpsReq::ClampScalar { value, min, max } => Ok(serde_json::json!({ "value": clamp_scalar(value, min, max) })),
        MacOpsReq::ClampRectToBounds { rect, bounds } => Ok(serde_json::json!({
            "rect": WireDesktopRect::from(clamp_rect_to_bounds(rect.into(), bounds.into())),
        })),
        MacOpsReq::NormalizeRectBetween { ax, ay, bx, by, bounds } => Ok(serde_json::json!({
            "rect": WireDesktopRect::from(normalize_rect_between(ax, ay, bx, by, bounds.into())),
        })),
        MacOpsReq::StripPngPrefix { input } => Ok(serde_json::json!({ "base64": strip_png_data_url_prefix(&input) })),
        MacOpsReq::ToPngDataUrl { input } => Ok(serde_json::json!({ "dataUrl": to_png_data_url(&input) })),
        MacOpsReq::StreamSourceBehavior { source_kind } => {
            let spec = resolve_stream_source_behavior(source_kind.into()).map(|s| serde_json::json!({
                "sourceKind": WireSourceKind::from(s.source_kind),
                "allowAutoJoinSharedGroup": s.allow_auto_join_shared_group,
                "allowAutoJoinSavedServerGroup": s.allow_auto_join_saved_server_group,
                "allowAutoFallbackToApp": s.allow_auto_fallback_to_app,
                "requireExplicitTargetWhenEmbedded": s.require_explicit_target_when_embedded,
                "allowTiledFollowerSync": s.allow_tiled_follower_sync,
                "persistSharedGroupLayout": s.persist_shared_group_layout,
                "preferDisplayTarget": s.prefer_display_target,
                "preferBrowserTarget": s.prefer_browser_target,
                "isolation": s.isolation,
                "defaultMode": s.default_mode,
            }));
            Ok(serde_json::json!({ "spec": spec }))
        }
        MacOpsReq::IsStreamSourceKind { value } => Ok(serde_json::json!({
            "valid": is_remote_stream_source_kind(&value),
        })),
        MacOpsReq::LegacyStreamSourceKind { explicit, is_browser, remote_stream_mode, remote_stream_target_id, is_isolation_standalone } => {
            let kind = resolve_legacy_stream_source_kind(
                pol, explicit.map(Into::into), is_browser,
                remote_stream_mode.as_deref(), remote_stream_target_id.as_deref(), is_isolation_standalone,
            ).map_err(|_| ERR_BAD_INPUT)?;
            Ok(serde_json::json!({ "sourceKind": WireSourceKind::from(kind) }))
        }
        MacOpsReq::TargetSourceKind { is_display, current_group_merged, is_browser, multi_or_merged, is_standalone } => {
            let kind = resolve_target_source_kind(pol, is_display, current_group_merged, is_browser, multi_or_merged, is_standalone)
                .map_err(|_| ERR_BAD_INPUT)?;
            Ok(serde_json::json!({ "sourceKind": WireSourceKind::from(kind) }))
        }
        MacOpsReq::StageEffectiveSourceKind { explicit, prefer_browser_target, dedicated_stream_mode, prefer_shared_group_restore, has_source_persist_key } => {
            let kind = resolve_stage_effective_source_kind(
                pol, explicit.map(Into::into), prefer_browser_target,
                dedicated_stream_mode.as_deref(), prefer_shared_group_restore, has_source_persist_key,
            ).map_err(|_| ERR_BAD_INPUT)?;
            Ok(serde_json::json!({ "sourceKind": WireSourceKind::from(kind) }))
        }
        MacOpsReq::NormalizeBindMode { mode } => Ok(serde_json::json!({
            "mode": normalize_bind_pane_host_mode(mode.into()),
        })),
        MacOpsReq::StageRecoveryBanner { phase_class, error } => Ok(serde_json::json!({
            "banner": resolve_stage_recovery_banner(phase_class.into(), &error),
        })),
        MacOpsReq::ClampCornerMenuPos { trigger_right, trigger_bottom, container_bounds, viewport_width, viewport_height } => {
            let pos = clamp_target_corner_menu_position(
                pol, trigger_right, trigger_bottom, container_bounds.map(Into::into), viewport_width, viewport_height,
            );
            Ok(serde_json::json!({ "left": pos.left, "top": pos.top, "width": pos.width, "maxHeight": pos.max_height }))
        }
        MacOpsReq::FormatFileHubTarget { target_id } => Ok(serde_json::json!({
            "targetId": format_file_hub_target_payload(&target_id),
        })),
        MacOpsReq::LocalDesktopAudienceKeys { local_host_name } => Ok(serde_json::json!({
            "keys": resolve_local_desktop_audience_keys(local_host_name.as_deref()),
        })),
        MacOpsReq::SelectFileHubTargetIndices { target_ids } => {
            let refs: Vec<&str> = target_ids.iter().map(String::as_str).collect();
            Ok(serde_json::json!({ "indices": select_file_hub_target_option_indices(&refs) }))
        }
        MacOpsReq::StageContextMenuAction { is_overlay_target, is_shift_key, has_rendered_media_rect, is_inside_rendered_media } => {
            let action = resolve_stage_context_menu_action(
                pol, is_overlay_target, is_shift_key, has_rendered_media_rect, is_inside_rendered_media,
            ).map_err(|_| ERR_BAD_INPUT)?;
            Ok(serde_json::json!({ "action": WireContextMenuAct::from(action) }))
        }
        MacOpsReq::IsPointInsideRect { x, y, rect } => Ok(serde_json::json!({
            "inside": is_point_inside_rect(x, y, rect.into()),
        })),
    })
}
