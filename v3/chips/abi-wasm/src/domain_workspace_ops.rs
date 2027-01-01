//! Cold-path JSON dispatch handlers for Wave A4 workspace-projection ops (`51..=54`):
//! `workspace_split`, `workspace_stream_target`, `connections_home`, and `preview_rail`.

use serde::{Deserialize, Serialize};
use zterm_v3_l1_workspace_projection::{
    authorize_control_capability, clipboard_filter_include, close_quad_pane,
    compute_adaptive_virtual_display_size, compute_clipboard_content_hash,
    compute_server_probability_score, decide_clipboard_idempotent_sync, decide_control_admission,
    format_compact_workspace_tab_label, get_host_badge, get_host_endpoint, get_server_mark,
    is_ip_like_server_label, is_transient_stream_catalog_error, normalize_preview_source_aspect,
    project_proportional_preview_rail, reconcile_workspace_split_tree, release_recycled_window,
    reorder_ids_by_id, resolve_active_soft_keyboard_inset_px, resolve_active_stream_target,
    resolve_home_stream_target, resolve_preferred_server_name, resolve_preview_rail_overscroll,
    resolve_preview_rail_reorder_target, resolve_stream_catalog_post_load_launch_mode,
    resolve_stream_catalog_retry_delay_ms, resolve_stream_machine_activation_action,
    resolve_workspace_stream_target, resolve_workspace_virtual_display_size, same_application,
    set_quad_layout, validate_workspace_virtual_display_size, ClipboardSyncLoopAction,
    CloseQuadOp, ControlAdmissionIn, ControlAdmissionOp, HomeStreamRecoverySource, OverscrollEdge,
    ProportionalRailReq, QuadLayoutPlan, RailMode, RailRect, RailSlotIn, SplitPaneDescriptor,
    StreamBindingAction, StreamCatalogPostLoadLaunchMode, StreamMachineActivationAction,
    DEFAULT_CONNECTIONS_HOME_POLICY, DEFAULT_PREVIEW_RAIL_POLICY, DEFAULT_STREAM_TARGET_POLICY,
    DEFAULT_WORKSPACE_SPLIT_POLICY,
};

use crate::cold_ops::{run_json, ERR_BAD_INPUT};

pub const COLD_OP_WORKSPACE_SPLIT_EVAL: u32 = 51;
pub const COLD_OP_WORKSPACE_STREAM_TARGET_EVAL: u32 = 52;
pub const COLD_OP_CONNECTIONS_HOME_EVAL: u32 = 53;
pub const COLD_OP_PREVIEW_RAIL_EVAL: u32 = 54;

macro_rules! a4_ws_enum {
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

a4_ws_enum!(WireCloseQuadOp <-> CloseQuadOp { Empty, Maximize, RetainGrid });
a4_ws_enum!(WireBindingAction <-> StreamBindingAction { Keep, Rebind, Missing });
a4_ws_enum!(WireHomeRecovery <-> HomeStreamRecoverySource { SuccessfulApp, LegacySession, LegacyDefault });
a4_ws_enum!(WireActivation <-> StreamMachineActivationAction { SelectAndReload, SelectOnly, PrepareHost, Noop });
a4_ws_enum!(WireCatalogLaunch <-> StreamCatalogPostLoadLaunchMode { OpenActiveTarget, ResumeSaved, AutoEnterDefault, None });
a4_ws_enum!(WireAdmissionOp <-> ControlAdmissionOp {
    RejectInvalidCommand,
    RejectUnknownCommand,
    DenyDagpipeGate,
    DenyCapability,
    ReturnIdempotent,
    RejectInvalidDeadline,
    AllowExecute,
});
a4_ws_enum!(WireRailMode <-> RailMode { Bottom, Top, Left, Right });
a4_ws_enum!(WireOverscrollEdge <-> OverscrollEdge { None, Start, End });
a4_ws_enum!(WireClipboardAction <-> ClipboardSyncLoopAction {
    IgnoreEmpty, IgnoreHubEcho, IgnoreDuplicate, PublishToHub,
});

// --- 51: workspace_split ---

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WirePaneDesc {
    id: String,
    tab_count: usize,
    #[serde(default = "default_one")]
    size: f64,
}

fn default_one() -> f64 { 1.0 }

impl From<WirePaneDesc> for SplitPaneDescriptor {
    fn from(p: WirePaneDesc) -> Self { Self { id: p.id, tab_count: p.tab_count, size: p.size } }
}

fn quad_plan_json(plan: QuadLayoutPlan) -> serde_json::Value {
    serde_json::json!({
        "op": WireCloseQuadOp::from(plan.op),
        "activePaneId": plan.active_pane_id,
        "paneIds": plan.pane_ids,
        "evenSize": plan.even_size,
        "retainedDraft": plan.retained_draft,
        "changed": plan.changed,
    })
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "kebab-case")]
enum WorkspaceSplitReq {
    #[serde(rename_all = "camelCase")]
    SetQuadLayout { panes: Vec<WirePaneDesc>, preferred_active_id: String },
    #[serde(rename_all = "camelCase")]
    CloseQuadPane {
        panes: Vec<WirePaneDesc>,
        active_pane_id: String,
        closing_id: String,
        #[serde(default)]
        draft: bool,
    },
    #[serde(rename_all = "camelCase")]
    ReconcileTree {
        panes: Vec<WirePaneDesc>,
        active_pane_id: String,
        has_quad_layout: bool,
    },
}

// --- 52: workspace_stream_target ---

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "kebab-case")]
enum StreamTargetReq {
    #[serde(rename_all = "camelCase")]
    SameApplication {
        saved_bundle_id: String,
        current_bundle_id: String,
        saved_owner: String,
        current_owner: String,
        saved_title: String,
        current_title: String,
    },
    #[serde(rename_all = "camelCase")]
    ReleaseRecycledWindow {
        saved_connection_ref: String,
        selected_connection_ref: String,
        saved_target_ref: String,
        selected_target_ref: String,
        tab_id: String,
        #[serde(default)]
        same_app: Option<bool>,
    },
    #[serde(rename_all = "camelCase")]
    ResolveTarget {
        exact_count: usize,
        exact_off_screen: bool,
        canonical_available: bool,
    },
    #[serde(rename_all = "camelCase")]
    ValidateVirtualDisplaySize { width: u32, height: u32 },
    #[serde(rename_all = "camelCase")]
    ActiveSoftKeyboardInset {
        keyboard_occlusion_px: i32,
        bottom_inset_px: i32,
        bottom_chrome_inset_px: i32,
        platform_keyboard_inset_px: i32,
        visual_viewport_delta_px: i32,
    },
    #[serde(rename_all = "camelCase")]
    ComputeAdaptiveVirtualDisplaySize {
        container_width: f64,
        container_height: f64,
        device_pixel_ratio: f64,
        max_long_edge: u32,
    },
    #[serde(rename_all = "camelCase")]
    ResolveVirtualDisplaySize {
        is_virtual_target: bool,
        width: u32,
        height: u32,
        #[serde(default)]
        adapted_label: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    FormatCompactTabLabel {
        is_non_tui: bool,
        owner_name: String,
        content_title: String,
        fallback_title: String,
    },
}

// --- 53: connections_home ---

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "kebab-case")]
enum ConnectionsHomeReq {
    #[serde(rename_all = "camelCase")]
    IsIpLikeLabel { label: String },
    #[serde(rename_all = "camelCase")]
    PreferredServerName {
        formatted_name: String,
        matched_device_name: String,
        daemon_label: String,
        bridge_host: String,
    },
    #[serde(rename_all = "camelCase")]
    IsTransientCatalogError { message: String },
    #[serde(rename_all = "camelCase")]
    CatalogRetryDelay { attempt: i64 },
    #[serde(rename_all = "camelCase")]
    ServerProbabilityScore {
        is_pinned: bool,
        count: u64,
        last_used_at_ms: i64,
        now_ms: i64,
    },
    #[serde(rename_all = "camelCase")]
    HomeStreamTarget { has_successful_app: bool, has_legacy_session: bool },
    #[serde(rename_all = "camelCase")]
    StreamMachineActivation {
        has_session_id: bool,
        should_reload_catalog: bool,
        can_prepare_host: bool,
        fallback_select_unprepared: bool,
    },
    #[serde(rename_all = "camelCase")]
    CatalogPostLoadLaunch {
        can_connect: bool,
        has_pending_resume: bool,
        has_auto_enter: bool,
        has_pending_active_target: bool,
    },
    #[serde(rename_all = "camelCase")]
    ActiveStreamTarget { target_ids: Vec<String>, requested_id: String },
    #[serde(rename_all = "camelCase")]
    HostEndpoint {
        port: u16,
        bridge_host: String,
        tailscale_host: String,
        public_ipv4_host: String,
        relay_host_id: String,
        has_relay_rtc_candidate: bool,
        active_connected_endpoint: String,
        probed_host: String,
    },
    #[serde(rename_all = "camelCase")]
    HostBadge {
        has_relay_rtc_candidate: bool,
        tags_lower: String,
        endpoint: String,
    },
    #[serde(rename_all = "camelCase")]
    ServerMark { label: String },
    #[serde(rename_all = "camelCase")]
    AuthorizeControlCapability {
        required_capability: String,
        capabilities: Vec<String>,
    },
    #[serde(rename_all = "camelCase")]
    DecideControlAdmission {
        identity_valid: bool,
        owner_registered: bool,
        dagpipe_allowed: bool,
        capability_allowed: bool,
        is_duplicate: bool,
        deadline_valid: bool,
    },
}

// --- 54: preview_rail ---

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireRailSlot {
    id: String,
    is_active: bool,
    #[serde(default)]
    source_aspect: Option<f64>,
}

fn rail_rect_json(r: RailRect) -> serde_json::Value {
    serde_json::json!({ "left": r.left, "top": r.top, "width": r.width, "height": r.height })
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "kebab-case")]
enum PreviewRailReq {
    #[serde(rename_all = "camelCase")]
    NormalizeSourceAspect {
        #[serde(default)]
        raw: Option<f64>,
        fallback: f64,
    },
    #[serde(rename_all = "camelCase")]
    ProjectRail {
        mode: WireRailMode,
        slots: Vec<WireRailSlot>,
        stage_width: f64,
        stage_height: f64,
        show_add_button: bool,
        max_slots: usize,
        #[serde(default)]
        main_pane_ids: Vec<String>,
        #[serde(default)]
        rail_bottom_reserve_px: f64,
    },
    #[serde(rename_all = "camelCase")]
    Overscroll {
        at_start: bool,
        at_end: bool,
        started_at_edge: bool,
        delta_primary_px: f64,
        delta_cross_px: f64,
    },
    #[serde(rename_all = "camelCase")]
    ReorderTarget {
        item_count: usize,
        step_px: f64,
        pointer_track_offset_px: f64,
        from_index: usize,
    },
    #[serde(rename_all = "camelCase")]
    ReorderIds {
        items: Vec<String>,
        from_id: String,
        to_id: String,
    },
    #[serde(rename_all = "camelCase")]
    ClipboardFilter { filter_mode: String, entry_kind: String },
    #[serde(rename_all = "camelCase")]
    ClipboardHash {
        entry_kind: String,
        text: String,
        image_png_base64: String,
    },
    #[serde(rename_all = "camelCase")]
    ClipboardIdempotentSync {
        content_hash: String,
        #[serde(default)]
        last_applied_from_hub_hash: Option<String>,
        #[serde(default)]
        last_synced_hash: Option<String>,
    },
}

/// Dispatches Wave A4 workspace-projection cold opcodes (`51..=54`). Returns `None` if unrecognized.
pub(crate) fn dispatch_ws_a4_op(op_code: u32, req_bytes: &[u8]) -> Option<Result<Vec<u8>, i32>> {
    match op_code {
        COLD_OP_WORKSPACE_SPLIT_EVAL => Some(run_json(req_bytes, |req: WorkspaceSplitReq| match req {
            WorkspaceSplitReq::SetQuadLayout { panes, preferred_active_id } => {
                let dom: Vec<SplitPaneDescriptor> = panes.into_iter().map(Into::into).collect();
                let plan = set_quad_layout(&DEFAULT_WORKSPACE_SPLIT_POLICY, &dom, &preferred_active_id)
                    .map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "plan": quad_plan_json(plan) }))
            }
            WorkspaceSplitReq::CloseQuadPane { panes, active_pane_id, closing_id, draft } => {
                let dom: Vec<SplitPaneDescriptor> = panes.into_iter().map(Into::into).collect();
                let plan = close_quad_pane(&DEFAULT_WORKSPACE_SPLIT_POLICY, &dom, &active_pane_id, &closing_id, draft)
                    .map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "plan": quad_plan_json(plan) }))
            }
            WorkspaceSplitReq::ReconcileTree { panes, active_pane_id, has_quad_layout } => {
                let dom: Vec<SplitPaneDescriptor> = panes.into_iter().map(Into::into).collect();
                let plan = reconcile_workspace_split_tree(&DEFAULT_WORKSPACE_SPLIT_POLICY, &dom, &active_pane_id, has_quad_layout)
                    .map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "plan": quad_plan_json(plan) }))
            }
        })),
        COLD_OP_WORKSPACE_STREAM_TARGET_EVAL => Some(run_json(req_bytes, |req: StreamTargetReq| match req {
            StreamTargetReq::SameApplication { saved_bundle_id, current_bundle_id, saved_owner, current_owner, saved_title, current_title } => {
                Ok(serde_json::json!({
                    "same": same_application(&saved_bundle_id, &current_bundle_id, &saved_owner, &current_owner, &saved_title, &current_title),
                }))
            }
            StreamTargetReq::ReleaseRecycledWindow { saved_connection_ref, selected_connection_ref, saved_target_ref, selected_target_ref, tab_id, same_app } => {
                Ok(serde_json::json!({
                    "releaseKey": release_recycled_window(&saved_connection_ref, &selected_connection_ref, &saved_target_ref, &selected_target_ref, &tab_id, same_app),
                }))
            }
            StreamTargetReq::ResolveTarget { exact_count, exact_off_screen, canonical_available } => {
                let action = resolve_workspace_stream_target(&DEFAULT_STREAM_TARGET_POLICY, exact_count, exact_off_screen, canonical_available)
                    .map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "action": WireBindingAction::from(action) }))
            }
            StreamTargetReq::ValidateVirtualDisplaySize { width, height } => Ok(serde_json::json!({
                "error": validate_workspace_virtual_display_size(&DEFAULT_STREAM_TARGET_POLICY, width, height),
            })),
            StreamTargetReq::ActiveSoftKeyboardInset { keyboard_occlusion_px, bottom_inset_px, bottom_chrome_inset_px, platform_keyboard_inset_px, visual_viewport_delta_px } => {
                Ok(serde_json::json!({
                    "insetPx": resolve_active_soft_keyboard_inset_px(keyboard_occlusion_px, bottom_inset_px, bottom_chrome_inset_px, platform_keyboard_inset_px, visual_viewport_delta_px),
                }))
            }
            StreamTargetReq::ComputeAdaptiveVirtualDisplaySize { container_width, container_height, device_pixel_ratio, max_long_edge } => {
                let (width, height) = compute_adaptive_virtual_display_size(container_width, container_height, device_pixel_ratio, max_long_edge);
                Ok(serde_json::json!({ "width": width, "height": height }))
            }
            StreamTargetReq::ResolveVirtualDisplaySize { is_virtual_target, width, height, adapted_label } => {
                let resolved = resolve_workspace_virtual_display_size(&DEFAULT_STREAM_TARGET_POLICY, is_virtual_target, width, height, adapted_label.as_deref())
                    .map(|(window_id, stream_target_id, title)| serde_json::json!({
                        "windowId": window_id, "streamTargetId": stream_target_id, "title": title,
                    }));
                Ok(serde_json::json!({ "resolved": resolved }))
            }
            StreamTargetReq::FormatCompactTabLabel { is_non_tui, owner_name, content_title, fallback_title } => {
                let label = format_compact_workspace_tab_label(&DEFAULT_STREAM_TARGET_POLICY, is_non_tui, &owner_name, &content_title, &fallback_title)
                    .map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "label": label }))
            }
        })),
        COLD_OP_CONNECTIONS_HOME_EVAL => Some(run_json(req_bytes, |req: ConnectionsHomeReq| match req {
            ConnectionsHomeReq::IsIpLikeLabel { label } => Ok(serde_json::json!({
                "isIpLike": is_ip_like_server_label(&label),
            })),
            ConnectionsHomeReq::PreferredServerName { formatted_name, matched_device_name, daemon_label, bridge_host } => Ok(serde_json::json!({
                "name": resolve_preferred_server_name(&formatted_name, &matched_device_name, &daemon_label, &bridge_host),
            })),
            ConnectionsHomeReq::IsTransientCatalogError { message } => Ok(serde_json::json!({
                "transient": is_transient_stream_catalog_error(&DEFAULT_CONNECTIONS_HOME_POLICY, &message),
            })),
            ConnectionsHomeReq::CatalogRetryDelay { attempt } => Ok(serde_json::json!({
                "delayMs": resolve_stream_catalog_retry_delay_ms(&DEFAULT_CONNECTIONS_HOME_POLICY, attempt),
            })),
            ConnectionsHomeReq::ServerProbabilityScore { is_pinned, count, last_used_at_ms, now_ms } => Ok(serde_json::json!({
                "score": compute_server_probability_score(is_pinned, count, last_used_at_ms, now_ms),
            })),
            ConnectionsHomeReq::HomeStreamTarget { has_successful_app, has_legacy_session } => {
                let source = resolve_home_stream_target(&DEFAULT_CONNECTIONS_HOME_POLICY, has_successful_app, has_legacy_session)
                    .map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "source": WireHomeRecovery::from(source) }))
            }
            ConnectionsHomeReq::StreamMachineActivation { has_session_id, should_reload_catalog, can_prepare_host, fallback_select_unprepared } => {
                let action = resolve_stream_machine_activation_action(
                    &DEFAULT_CONNECTIONS_HOME_POLICY, has_session_id, should_reload_catalog, can_prepare_host, fallback_select_unprepared,
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "action": WireActivation::from(action) }))
            }
            ConnectionsHomeReq::CatalogPostLoadLaunch { can_connect, has_pending_resume, has_auto_enter, has_pending_active_target } => {
                let mode = resolve_stream_catalog_post_load_launch_mode(
                    &DEFAULT_CONNECTIONS_HOME_POLICY, can_connect, has_pending_resume, has_auto_enter, has_pending_active_target,
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "mode": WireCatalogLaunch::from(mode) }))
            }
            ConnectionsHomeReq::ActiveStreamTarget { target_ids, requested_id } => {
                let refs: Vec<&str> = target_ids.iter().map(String::as_str).collect();
                Ok(serde_json::json!({ "targetId": resolve_active_stream_target(&refs, &requested_id) }))
            }
            ConnectionsHomeReq::HostEndpoint { port, bridge_host, tailscale_host, public_ipv4_host, relay_host_id, has_relay_rtc_candidate, active_connected_endpoint, probed_host } => {
                Ok(serde_json::json!({
                    "endpoint": get_host_endpoint(port, &bridge_host, &tailscale_host, &public_ipv4_host, &relay_host_id, has_relay_rtc_candidate, &active_connected_endpoint, &probed_host),
                }))
            }
            ConnectionsHomeReq::HostBadge { has_relay_rtc_candidate, tags_lower, endpoint } => Ok(serde_json::json!({
                "badge": get_host_badge(has_relay_rtc_candidate, &tags_lower, &endpoint),
            })),
            ConnectionsHomeReq::ServerMark { label } => Ok(serde_json::json!({
                "mark": get_server_mark(&label),
            })),
            ConnectionsHomeReq::AuthorizeControlCapability { required_capability, capabilities } => {
                let refs: Vec<&str> = capabilities.iter().map(String::as_str).collect();
                let allowed = authorize_control_capability(&DEFAULT_CONNECTIONS_HOME_POLICY, &required_capability, &refs)
                    .map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "allowed": allowed }))
            }
            ConnectionsHomeReq::DecideControlAdmission { identity_valid, owner_registered, dagpipe_allowed, capability_allowed, is_duplicate, deadline_valid } => {
                let op = decide_control_admission(
                    &DEFAULT_CONNECTIONS_HOME_POLICY,
                    ControlAdmissionIn { identity_valid, owner_registered, dagpipe_allowed, capability_allowed, is_duplicate, deadline_valid },
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "op": WireAdmissionOp::from(op) }))
            }
        })),
        COLD_OP_PREVIEW_RAIL_EVAL => Some(run_json(req_bytes, |req: PreviewRailReq| match req {
            PreviewRailReq::NormalizeSourceAspect { raw, fallback } => Ok(serde_json::json!({
                "aspect": normalize_preview_source_aspect(raw, fallback),
            })),
            PreviewRailReq::ProjectRail { mode, slots, stage_width, stage_height, show_add_button, max_slots, main_pane_ids, rail_bottom_reserve_px } => {
                let dom_slots: Vec<RailSlotIn> = slots
                    .into_iter()
                    .map(|s| RailSlotIn { id: s.id, is_active: s.is_active, source_aspect: s.source_aspect })
                    .collect();
                let out = project_proportional_preview_rail(
                    &DEFAULT_PREVIEW_RAIL_POLICY,
                    ProportionalRailReq {
                        mode: mode.into(), slots: &dom_slots, stage_width, stage_height,
                        show_add_button, max_slots, main_pane_ids: &main_pane_ids, rail_bottom_reserve_px,
                    },
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({
                    "railRect": rail_rect_json(out.rail_rect),
                    "mainRect": rail_rect_json(out.main_rect),
                    "mainSlotRects": out.main_slot_rects.into_iter().map(|s| serde_json::json!({ "id": s.id, "rect": rail_rect_json(s.rect) })).collect::<Vec<_>>(),
                    "trackWidth": out.track_width,
                    "trackHeight": out.track_height,
                    "averageStepPx": out.average_step_px,
                    "scrollable": out.scrollable,
                    "items": out.items.into_iter().map(|i| serde_json::json!({
                        "id": i.id, "index": i.index, "isActiveSlot": i.is_active_slot, "rect": rail_rect_json(i.rect),
                    })).collect::<Vec<_>>(),
                    "addButtonRect": out.add_button_rect.map(rail_rect_json),
                }))
            }
            PreviewRailReq::Overscroll { at_start, at_end, started_at_edge, delta_primary_px, delta_cross_px } => {
                let out = resolve_preview_rail_overscroll(
                    &DEFAULT_PREVIEW_RAIL_POLICY, at_start, at_end, started_at_edge, delta_primary_px, delta_cross_px,
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({
                    "edge": WireOverscrollEdge::from(out.edge),
                    "pullPx": out.pull_px,
                    "armed": out.armed,
                }))
            }
            PreviewRailReq::ReorderTarget { item_count, step_px, pointer_track_offset_px, from_index } => Ok(serde_json::json!({
                "targetIndex": resolve_preview_rail_reorder_target(item_count, step_px, pointer_track_offset_px, from_index),
            })),
            PreviewRailReq::ReorderIds { items, from_id, to_id } => Ok(serde_json::json!({
                "items": reorder_ids_by_id(&items, &from_id, &to_id),
            })),
            PreviewRailReq::ClipboardFilter { filter_mode, entry_kind } => {
                let include = clipboard_filter_include(&DEFAULT_PREVIEW_RAIL_POLICY, &filter_mode, &entry_kind)
                    .map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "include": include }))
            }
            PreviewRailReq::ClipboardHash { entry_kind, text, image_png_base64 } => Ok(serde_json::json!({
                "hash": compute_clipboard_content_hash(&entry_kind, &text, &image_png_base64),
            })),
            PreviewRailReq::ClipboardIdempotentSync { content_hash, last_applied_from_hub_hash, last_synced_hash } => {
                let action = decide_clipboard_idempotent_sync(
                    &DEFAULT_PREVIEW_RAIL_POLICY, &content_hash,
                    last_applied_from_hub_hash.as_deref(), last_synced_hash.as_deref(),
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "action": WireClipboardAction::from(action) }))
            }
        })),
        _ => None,
    }
}
