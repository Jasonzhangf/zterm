//! Structured cold-path JSON dispatch handlers for `zterm-v3-abi-wasm`.
//!
//! Zero business logic lives here: every handler only translates compact JSON
//! envelopes into calls to the canonical `zterm-v3-protocol` / `zterm-v3-l1-*`
//! / `zterm-v3-l2` pure chips.

use pipeline_runtime::operators::{geometry::RectI32, range::RangeU32};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use zterm_v3_l0::RouteCandidateIn;
use zterm_v3_l1_agent_delivery::{
    recompute_next_fire_ms, ScheduleLeasePolicy, DEFAULT_SCHEDULE_LEASE_POLICY,
};
use zterm_v3_l1_file_hub::{
    step_transfer_window, TransferWindowIn, DEFAULT_TRANSFER_WINDOW_POLICY,
};
use zterm_v3_l1_remote_window::{
    map_viewport_touch, ViewportTouchIn, DEFAULT_VIEWPORT_GEOMETRY_POLICY,
};
use zterm_v3_l1_terminal_buffer::{
    eval_width_lease, step_renderer_scroll, RendererScrollIn, ScrollAction, ScrollEvent,
    ScrollFsmPolicy, ScrollMode, WidthLeaseIn, WidthLeasePolicy, WidthResizeAction,
    DEFAULT_FOLLOW_FLAG_POLICY, DEFAULT_SCROLL_FSM_POLICY, DEFAULT_TERMINAL_LAYOUT_POLICY,
    DEFAULT_WIDTH_LEASE_POLICY, DEFAULT_WIDTH_RESIZE_POLICY,
};
use zterm_v3_l1_transport_mux::{
    select_best_ice_route, IceTier, DEFAULT_ICE_SCOPE_POLICY, DEFAULT_ICE_SCORE_POLICY,
};
use zterm_v3_l1_workspace_projection::{NavEvent, WorkspacePage};
use zterm_v3_l2::{
    run_workspace_projection_circuit, WorkspaceProjectionCircuitPolicy, WorkspaceProjectionRequest,
};
use zterm_v3_protocol::{
    negotiate_handshake, HandshakeHello, REQUIRED_V3_CAPABILITIES, WidthMode,
};

pub const ERR_BAD_INPUT: i32 = -2;
pub const ERR_UNKNOWN_OP: i32 = -5;

pub const COLD_OP_HANDSHAKE: u32 = 1;
pub const COLD_OP_WORKSPACE_FRAME: u32 = 2;
pub const COLD_OP_SCROLL_STEP: u32 = 3;
pub const COLD_OP_WIDTH_LEASE: u32 = 4;
pub const COLD_OP_FILE_WINDOW: u32 = 5;
pub const COLD_OP_REMOTE_TOUCH: u32 = 6;
pub const COLD_OP_SCHEDULE_NEXT: u32 = 7;
pub const COLD_OP_ROUTE_SELECT: u32 = 8;

pub(crate) fn run_json<Req, Resp, F>(req_bytes: &[u8], handler: F) -> Result<Vec<u8>, i32>
where
    Req: DeserializeOwned,
    Resp: Serialize,
    F: FnOnce(Req) -> Result<Resp, i32>,
{
    let req: Req = serde_json::from_slice(req_bytes).map_err(|_| ERR_BAD_INPUT)?;
    let resp = handler(req)?;
    serde_json::to_vec(&resp).map_err(|_| ERR_BAD_INPUT)
}

fn default_true() -> bool {
    true
}

fn default_tokens() -> u64 {
    64
}

fn default_one_u64() -> u64 {
    1
}

fn default_weight() -> u64 {
    10
}

// -----------------------------------------------------------------------------
// Opcode 2: Workspace Frame Projection
// -----------------------------------------------------------------------------

#[derive(Deserialize)]
struct WorkspaceFrameReq {
    viewport_w: u32,
    viewport_h: u32,
    col: u16,
    row: u16,
    has_session: bool,
    stale: bool,
    edge_tap: bool,
}

#[derive(Serialize)]
struct WorkspaceFrameResp {
    active_cols: u32,
    compact_profile: bool,
    glyph_mode: u8,
    next_focus_col: u16,
    next_focus_row: u16,
    shift_focus_only: bool,
    open_session: bool,
}

// -----------------------------------------------------------------------------
// Opcode 3: Terminal Scroll FSM (`l1-terminal-buffer::step_renderer_scroll`)
// -----------------------------------------------------------------------------

#[derive(Deserialize, Serialize, Clone, Copy)]
#[serde(rename_all = "kebab-case")]
enum WireScrollMode {
    Follow,
    Reading,
    PausedHidden,
}

impl From<WireScrollMode> for ScrollMode {
    fn from(value: WireScrollMode) -> Self {
        match value {
            WireScrollMode::Follow => Self::Follow,
            WireScrollMode::Reading => Self::Reading,
            WireScrollMode::PausedHidden => Self::PausedHidden,
        }
    }
}

impl From<ScrollMode> for WireScrollMode {
    fn from(value: ScrollMode) -> Self {
        match value {
            ScrollMode::Follow => Self::Follow,
            ScrollMode::Reading => Self::Reading,
            ScrollMode::PausedHidden => Self::PausedHidden,
        }
    }
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "kebab-case")]
enum WireScrollEvent {
    UserScrollUp,
    UserJumpBottom,
    TailAppended,
    ViewportResized,
    TabDeactivated,
    TabActivated,
}

impl From<WireScrollEvent> for ScrollEvent {
    fn from(value: WireScrollEvent) -> Self {
        match value {
            WireScrollEvent::UserScrollUp => Self::UserScrollUp,
            WireScrollEvent::UserJumpBottom => Self::UserJumpBottom,
            WireScrollEvent::TailAppended => Self::TailAppended,
            WireScrollEvent::ViewportResized => Self::ViewportResized,
            WireScrollEvent::TabDeactivated => Self::TabDeactivated,
            WireScrollEvent::TabActivated => Self::TabActivated,
        }
    }
}

#[derive(Serialize, Clone, Copy)]
#[serde(rename_all = "kebab-case")]
enum WireScrollAction {
    SnapToTail,
    HoldReadingAnchor,
    RecomputeWindow,
    PauseBodyDemand,
    ResumeTailDemand,
}

impl From<ScrollAction> for WireScrollAction {
    fn from(value: ScrollAction) -> Self {
        match value {
            ScrollAction::SnapToTail => Self::SnapToTail,
            ScrollAction::HoldReadingAnchor => Self::HoldReadingAnchor,
            ScrollAction::RecomputeWindow => Self::RecomputeWindow,
            ScrollAction::PauseBodyDemand => Self::PauseBodyDemand,
            ScrollAction::ResumeTailDemand => Self::ResumeTailDemand,
        }
    }
}

#[derive(Deserialize)]
struct ScrollStepReq {
    current_mode: WireScrollMode,
    event: WireScrollEvent,
    total_lines: u32,
    visible_rows: u32,
    current_bottom_index: u32,
    reading_anchor_index: u32,
}

#[derive(Serialize)]
struct ScrollStepResp {
    next_mode: WireScrollMode,
    action: WireScrollAction,
    render_bottom_index: u32,
    visible_start: u32,
    visible_end: u32,
    follow_snapped: bool,
    body_demand_active: bool,
}

// -----------------------------------------------------------------------------
// Opcode 4: Terminal Width Lease (`l1-terminal-buffer::eval_width_lease`)
// -----------------------------------------------------------------------------

#[derive(Serialize, Clone, Copy)]
#[serde(rename_all = "kebab-case")]
enum WireWidthAction {
    CropPanOnly,
    ResizeToNarrowest,
    RestoreBaseline,
    NoOp,
}

impl From<WidthResizeAction> for WireWidthAction {
    fn from(value: WidthResizeAction) -> Self {
        match value {
            WidthResizeAction::CropPanOnly => Self::CropPanOnly,
            WidthResizeAction::ResizeToNarrowest => Self::ResizeToNarrowest,
            WidthResizeAction::RestoreBaseline => Self::RestoreBaseline,
            WidthResizeAction::NoOp => Self::NoOp,
        }
    }
}

#[derive(Deserialize)]
struct WidthLeaseReq {
    mode: WidthMode,
    now_mono_ms: u64,
    granted_at_ms: u64,
    last_beat_ms: u64,
    active_generation: u64,
    caller_generation: u64,
    viewport_w: u32,
    viewport_h: u32,
    requested_cols: u16,
    peer_narrowest_cols: u16,
    baseline_cols: u16,
    remaining_holders: u16,
    #[serde(default)]
    miss_streak: u8,
    #[serde(default = "default_true")]
    lease_active: bool,
    #[serde(default)]
    holder_releasing: bool,
}

#[derive(Serialize)]
struct WidthLeaseResp {
    action: WireWidthAction,
    target_backend_cols: u16,
    should_resize_backend: bool,
    should_restore_baseline: bool,
    admitted: bool,
    expired: bool,
    timed_out: bool,
    remaining_ms: u64,
    effective_generation: u64,
}

// -----------------------------------------------------------------------------
// Opcode 5: File Hub Sliding Window (`l1-file-hub::step_transfer_window`)
// -----------------------------------------------------------------------------

#[derive(Deserialize)]
struct FileWindowReq {
    queued_bytes: u64,
    #[serde(default)]
    elapsed_ms: u64,
    #[serde(default = "default_tokens")]
    available_tokens: u64,
    #[serde(default)]
    applied_revision: u64,
    #[serde(default = "default_one_u64")]
    incoming_revision: u64,
    inflight_chunks: u32,
    #[serde(default)]
    ack_advance_chunks: u32,
    total_chunks: u32,
    #[serde(default)]
    currently_paused: bool,
    #[serde(default)]
    received_chunks: Vec<[u32; 2]>,
}

#[derive(Serialize)]
struct FileWindowResp {
    next_tokens: u64,
    next_inflight_chunks: u32,
    window_credits: u32,
    cumulative_ack_end: u32,
    next_gap_start: u32,
    next_gap_end: u32,
    flush_batch_ready: bool,
    paused: bool,
    can_send: bool,
    complete: bool,
}

// -----------------------------------------------------------------------------
// Opcode 6: Remote Window Touch Mapping (`l1-remote-window::map_viewport_touch`)
// -----------------------------------------------------------------------------

#[derive(Deserialize)]
struct RemoteTouchReq {
    #[serde(default)]
    media_x: i32,
    #[serde(default)]
    media_y: i32,
    media_w: u32,
    media_h: u32,
    #[serde(default)]
    window_x: i32,
    #[serde(default)]
    window_y: i32,
    window_w: u32,
    window_h: u32,
    source_w: Option<u32>,
    source_h: Option<u32>,
    touch_x_px: i32,
    touch_y_px: i32,
    #[serde(default)]
    base_pan_y_px: i32,
    #[serde(default)]
    prev_ime_inset_px: u32,
    #[serde(default)]
    next_ime_inset_px: u32,
    #[serde(default)]
    outer_padding_bottom_px: u32,
    #[serde(default)]
    ime_visible: bool,
    live_bounds_fresh: bool,
}

#[derive(Serialize)]
struct RemoteTouchResp {
    host_x_px: i32,
    host_y_px: i32,
    norm_x_bp: u32,
    norm_y_bp: u32,
    stable_padding_bottom_px: u32,
    next_pan_y_px: i32,
    net_ime_delta_px: i32,
    touch_mapped: bool,
}

// -----------------------------------------------------------------------------
// Opcode 7: Schedule Next Fire (`l1-agent-delivery::recompute_next_fire_ms`)
// -----------------------------------------------------------------------------

#[derive(Deserialize)]
struct ScheduleNextReq {
    last_fire_mono_ms: u64,
    interval_ms: u64,
    now_mono_ms: u64,
}

#[derive(Serialize)]
struct ScheduleNextResp {
    next_fire_mono_ms: u64,
}

// -----------------------------------------------------------------------------
// Opcode 8: ICE Route Selection (`l1-transport-mux::select_best_ice_route`)
// -----------------------------------------------------------------------------

#[derive(Serialize, Clone, Copy)]
#[serde(rename_all = "kebab-case")]
enum WireIceTier {
    Lan,
    UdpDirect,
    RtcDirect,
    Tailscale,
    RtcRelay,
}

impl From<IceTier> for WireIceTier {
    fn from(value: IceTier) -> Self {
        match value {
            IceTier::Lan => Self::Lan,
            IceTier::UdpDirect => Self::UdpDirect,
            IceTier::RtcDirect => Self::RtcDirect,
            IceTier::Tailscale => Self::Tailscale,
            IceTier::RtcRelay => Self::RtcRelay,
        }
    }
}

#[derive(Deserialize)]
struct WireRouteCandidate {
    #[serde(default)]
    prev_cost: Option<u64>,
    sample_cost: u64,
    #[serde(default = "default_weight")]
    weight_score: u64,
    candidate_id: u32,
    tier_order: u16,
    #[serde(default = "default_true")]
    enabled: bool,
}

#[derive(Deserialize)]
struct RouteSelectReq {
    endpoint_url: String,
    candidates: Vec<WireRouteCandidate>,
}

#[derive(Serialize)]
struct RouteSelectResp {
    selected_tier: Option<WireIceTier>,
    selected_id: u32,
    smoothed_cost: u64,
    feasible_count: u32,
    cost_bucket: u8,
    found: bool,
    endpoint_is_cidr: bool,
    endpoint_valid: bool,
}

/// Structured cold-path dispatch returning encoded JSON bytes or negative error code.
pub fn cold_dispatch_bytes(op_code: u32, req_bytes: &[u8]) -> Result<Vec<u8>, i32> {
    match op_code {
        COLD_OP_HANDSHAKE => run_json(req_bytes, |hello: HandshakeHello| {
            Ok(negotiate_handshake(
                &hello,
                "v3-wasm-host",
                REQUIRED_V3_CAPABILITIES,
                REQUIRED_V3_CAPABILITIES,
            ))
        }),
        COLD_OP_WORKSPACE_FRAME => run_json(req_bytes, |req: WorkspaceFrameReq| {
            let policy = WorkspaceProjectionCircuitPolicy::default();
            let out = run_workspace_projection_circuit(
                &policy,
                &WorkspaceProjectionRequest {
                    panel_facts: [false; 8],
                    seq: 1,
                    viewport_w: req.viewport_w,
                    viewport_h: req.viewport_h,
                    current_page: WorkspacePage::Sessions as u16,
                    nav_event: NavEvent::OpenAtlas as u16,
                    col: req.col,
                    row: req.row,
                    focus_col: 0,
                    focus_row: 0,
                    has_session: req.has_session,
                    stale: req.stale,
                    edge_tap: req.edge_tap,
                },
            )
            .map_err(|_| ERR_BAD_INPUT)?;
            Ok(WorkspaceFrameResp {
                active_cols: out.active_cols,
                compact_profile: out.compact_profile,
                glyph_mode: out.glyph_mode,
                next_focus_col: out.next_focus_col,
                next_focus_row: out.next_focus_row,
                shift_focus_only: out.shift_focus_only,
                open_session: out.open_session,
            })
        }),
        COLD_OP_SCROLL_STEP => run_json(req_bytes, |req: ScrollStepReq| {
            let policy = ScrollFsmPolicy {
                fsm: DEFAULT_SCROLL_FSM_POLICY,
                snap_rules: DEFAULT_FOLLOW_FLAG_POLICY,
            };
            let out = step_renderer_scroll(
                &policy,
                RendererScrollIn {
                    current_mode: req.current_mode.into(),
                    event: req.event.into(),
                    total_lines: req.total_lines,
                    visible_rows: req.visible_rows,
                    current_bottom_index: req.current_bottom_index,
                    reading_anchor_index: req.reading_anchor_index,
                },
            )
            .map_err(|_| ERR_BAD_INPUT)?;
            Ok(ScrollStepResp {
                next_mode: out.next_mode.into(),
                action: out.action.into(),
                render_bottom_index: out.render_bottom_index,
                visible_start: out.visible_start,
                visible_end: out.visible_end,
                follow_snapped: out.follow_snapped,
                body_demand_active: out.body_demand_active,
            })
        }),
        COLD_OP_WIDTH_LEASE => run_json(req_bytes, |req: WidthLeaseReq| {
            let policy = WidthLeasePolicy {
                lease: DEFAULT_WIDTH_LEASE_POLICY,
                layout: DEFAULT_TERMINAL_LAYOUT_POLICY,
                resize_rules: DEFAULT_WIDTH_RESIZE_POLICY,
                min_cols: 40,
                max_cols: 240,
            };
            let out = eval_width_lease(
                &policy,
                WidthLeaseIn {
                    mode: req.mode,
                    now_mono_ms: req.now_mono_ms,
                    granted_at_ms: req.granted_at_ms,
                    last_beat_ms: req.last_beat_ms,
                    active_generation: req.active_generation,
                    caller_generation: req.caller_generation,
                    viewport: RectI32 {
                        x: 0,
                        y: 0,
                        w: req.viewport_w,
                        h: req.viewport_h,
                    },
                    source_w: req.viewport_w,
                    source_h: req.viewport_h,
                    requested_cols: req.requested_cols,
                    peer_narrowest_cols: req.peer_narrowest_cols,
                    baseline_cols: req.baseline_cols,
                    remaining_holders: req.remaining_holders,
                    miss_streak: req.miss_streak,
                    lease_active: req.lease_active,
                    holder_releasing: req.holder_releasing,
                },
            )
            .map_err(|_| ERR_BAD_INPUT)?;
            Ok(WidthLeaseResp {
                action: out.action.into(),
                target_backend_cols: out.target_backend_cols,
                should_resize_backend: out.should_resize_backend,
                should_restore_baseline: out.should_restore_baseline,
                admitted: out.admitted,
                expired: out.expired,
                timed_out: out.timed_out,
                remaining_ms: out.remaining_ms,
                effective_generation: out.effective_generation,
            })
        }),
        COLD_OP_FILE_WINDOW => run_json(req_bytes, |req: FileWindowReq| {
            let segments: Vec<RangeU32> = req
                .received_chunks
                .iter()
                .map(|pair| RangeU32::new(pair[0], pair[1]))
                .collect();
            let out = step_transfer_window(
                &DEFAULT_TRANSFER_WINDOW_POLICY,
                TransferWindowIn {
                    queued_bytes: req.queued_bytes,
                    elapsed_ms: req.elapsed_ms,
                    available_tokens: req.available_tokens,
                    applied_revision: req.applied_revision,
                    incoming_revision: req.incoming_revision,
                    inflight_chunks: req.inflight_chunks,
                    ack_advance_chunks: req.ack_advance_chunks,
                    total_chunks: req.total_chunks,
                    currently_paused: req.currently_paused,
                },
                &segments,
            )
            .map_err(|_| ERR_BAD_INPUT)?;
            Ok(FileWindowResp {
                next_tokens: out.next_tokens,
                next_inflight_chunks: out.next_inflight_chunks,
                window_credits: out.window_credits,
                cumulative_ack_end: out.cumulative_ack_end,
                next_gap_start: out.next_gap_start,
                next_gap_end: out.next_gap_end,
                flush_batch_ready: out.flush_batch_ready,
                paused: out.paused,
                can_send: out.can_send,
                complete: out.complete,
            })
        }),
        COLD_OP_REMOTE_TOUCH => run_json(req_bytes, |req: RemoteTouchReq| {
            let out = map_viewport_touch(
                &DEFAULT_VIEWPORT_GEOMETRY_POLICY,
                ViewportTouchIn {
                    visible_media_rect: RectI32 {
                        x: req.media_x,
                        y: req.media_y,
                        w: req.media_w,
                        h: req.media_h,
                    },
                    live_window_bounds: RectI32 {
                        x: req.window_x,
                        y: req.window_y,
                        w: req.window_w,
                        h: req.window_h,
                    },
                    source_w: req.source_w.unwrap_or(req.window_w),
                    source_h: req.source_h.unwrap_or(req.window_h),
                    touch_x_px: req.touch_x_px,
                    touch_y_px: req.touch_y_px,
                    base_pan_y_px: req.base_pan_y_px,
                    prev_ime_inset_px: req.prev_ime_inset_px,
                    next_ime_inset_px: req.next_ime_inset_px,
                    outer_padding_bottom_px: req.outer_padding_bottom_px,
                    ime_visible: req.ime_visible,
                    live_bounds_fresh: req.live_bounds_fresh,
                },
            )
            .map_err(|_| ERR_BAD_INPUT)?;
            Ok(RemoteTouchResp {
                host_x_px: out.host_x_px,
                host_y_px: out.host_y_px,
                norm_x_bp: out.norm_x_bp,
                norm_y_bp: out.norm_y_bp,
                stable_padding_bottom_px: out.stable_padding_bottom_px,
                next_pan_y_px: out.next_pan_y_px,
                net_ime_delta_px: out.net_ime_delta_px,
                touch_mapped: out.touch_mapped,
            })
        }),
        COLD_OP_SCHEDULE_NEXT => run_json(req_bytes, |req: ScheduleNextReq| {
            let policy = ScheduleLeasePolicy {
                lease: DEFAULT_SCHEDULE_LEASE_POLICY,
                min_sequence_step: 1,
                require_monotonic_revision: true,
            };
            let next_fire_mono_ms = recompute_next_fire_ms(
                &policy,
                req.last_fire_mono_ms,
                req.interval_ms,
                req.now_mono_ms,
            );
            Ok(ScheduleNextResp { next_fire_mono_ms })
        }),
        COLD_OP_ROUTE_SELECT => run_json(req_bytes, |req: RouteSelectReq| {
            let candidates: Vec<RouteCandidateIn> = req
                .candidates
                .into_iter()
                .map(|c| RouteCandidateIn {
                    prev_cost: c.prev_cost,
                    sample_cost: c.sample_cost,
                    weight_score: c.weight_score,
                    candidate_id: c.candidate_id,
                    tier_order: c.tier_order,
                    enabled: c.enabled,
                })
                .collect();
            let out = select_best_ice_route(
                &DEFAULT_ICE_SCORE_POLICY,
                &DEFAULT_ICE_SCOPE_POLICY,
                &req.endpoint_url,
                &candidates,
            )
            .map_err(|_| ERR_BAD_INPUT)?;
            Ok(RouteSelectResp {
                selected_tier: out.selected_tier.map(WireIceTier::from),
                selected_id: out.pick.selected_id,
                smoothed_cost: out.pick.smoothed_cost,
                feasible_count: out.pick.feasible_count,
                cost_bucket: out.pick.cost_bucket,
                found: out.pick.found,
                endpoint_is_cidr: out.endpoint_is_cidr,
                endpoint_valid: out.endpoint_valid,
            })
        }),
        crate::domain_rw_controls_ops::COLD_OP_VIRTUAL_CONTROLS_EVAL => {
            crate::domain_rw_controls_ops::dispatch_virtual_controls(req_bytes)
        }
        _ => crate::domain_file_ops::dispatch_file_hub_op(op_code, req_bytes)
            .or_else(|| crate::domain_update_ops::dispatch_app_update_op(op_code, req_bytes))
            .or_else(|| crate::domain_transport_ops::dispatch_transport_op(op_code, req_bytes))
            .or_else(|| crate::domain_terminal_ops::dispatch_terminal_op(op_code, req_bytes))
            .or_else(|| crate::domain_rw_ops::dispatch_remote_window_op(op_code, req_bytes))
            .or_else(|| crate::domain_rw_wave4_ops::dispatch_rw_a4_op(op_code, req_bytes))
            .or_else(|| crate::domain_workspace_ops::dispatch_ws_a4_op(op_code, req_bytes))
            .or_else(|| crate::domain_wave5_io_ops::dispatch_wave5_io_op(op_code, req_bytes))
            .or_else(|| crate::domain_wave5_rw_ops::dispatch_wave5_rw_op(op_code, req_bytes))
            .or_else(|| crate::domain_wave6_ops::dispatch_wave6_op(op_code, req_bytes))
            .or_else(|| crate::domain_wave7_ops::dispatch_wave7_op(op_code, req_bytes))
            .unwrap_or(Err(ERR_UNKNOWN_OP)),
    }
}
