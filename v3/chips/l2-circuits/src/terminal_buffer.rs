// @chip:circuit-pure
//! L2 terminal buffer composite circuit: atomic sync range reconciliation,
//! daemon stateless purity audit, renderer scroll FSM, and width lease fencing.
//!
//! Uses borrowed read-only request references (`&'a TerminalBufferRequest<'a>`)
//! so intermediate ports carry only compact step outputs (`<= 128B`, zero copying).

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{
    flag_lut::FlagRowPolicy,
    geometry::RectI32,
    range::RangeU32,
};
use zterm_v3_l1_terminal_buffer::{
    eval_width_lease, evaluate_daemon_mirror_purity, plan_buffer_sync_assembly,
    step_renderer_scroll, BufferAssemblyPolicy, BufferSyncAssemblyIn, BufferSyncAssemblyOut,
    DaemonMirrorAudit, DaemonMirrorAuditOut, DaemonMirrorFactsIn, RendererScrollIn,
    RendererScrollOut, ScrollEvent, ScrollFsmPolicy, ScrollMode, WidthLeaseIn, WidthLeaseOut,
    WidthLeasePolicy, DAEMON_STATELESS_POLICY, DEFAULT_BUFFER_ASSEMBLY_POLICY,
    DEFAULT_FOLLOW_FLAG_POLICY, DEFAULT_SCROLL_FSM_POLICY, DEFAULT_TERMINAL_LAYOUT_POLICY,
    DEFAULT_WIDTH_LEASE_POLICY, DEFAULT_WIDTH_RESIZE_POLICY,
};
use zterm_v3_protocol::WidthMode;

pub const TERMINAL_BUFFER_CIRCUIT_ID: &str = "l2.terminal_buffer.sync_and_scroll";

#[derive(Debug, Clone, Copy)]
pub struct TerminalBufferCircuitPolicy {
    pub assembly: BufferAssemblyPolicy<'static>,
    pub daemon_purity: FlagRowPolicy<'static, DaemonMirrorAudit, 4>,
    pub scroll: ScrollFsmPolicy<'static>,
    pub width: WidthLeasePolicy<'static>,
}

impl Default for TerminalBufferCircuitPolicy {
    fn default() -> Self {
        Self {
            assembly: DEFAULT_BUFFER_ASSEMBLY_POLICY,
            daemon_purity: DAEMON_STATELESS_POLICY,
            scroll: ScrollFsmPolicy {
                fsm: DEFAULT_SCROLL_FSM_POLICY,
                snap_rules: DEFAULT_FOLLOW_FLAG_POLICY,
            },
            width: WidthLeasePolicy {
                lease: DEFAULT_WIDTH_LEASE_POLICY,
                layout: DEFAULT_TERMINAL_LAYOUT_POLICY,
                resize_rules: DEFAULT_WIDTH_RESIZE_POLICY,
                min_cols: 40,
                max_cols: 240,
            },
        }
    }
}

/// Read-only terminal buffer request borrowed across all circuit stages (zero clone).
#[derive(Debug, Clone, Copy)]
pub struct TerminalBufferRequest<'a> {
    pub staged_segments: &'a [RangeU32],
    pub applied_revision: u64,
    pub incoming_revision: u64,
    pub queued_bytes: u64,
    pub now_mono_ms: u64,
    pub active_generation: u64,
    pub caller_generation: u64,
    pub viewport: RectI32,
    pub window_start: u32,
    pub window_end: u32,
    pub staged_chunk_count: u32,
    pub expected_chunk_count: u32,
    pub total_lines: u32,
    pub visible_rows: u32,
    pub scroll_mode: ScrollMode,
    pub scroll_event: ScrollEvent,
    pub width_mode: WidthMode,
    pub requested_cols: u16,
    pub baseline_cols: u16,
    pub is_buffer_head: bool,
    pub has_client_state_leak: bool,
}

#[derive(Debug, Clone, Copy)]
struct TerminalStage1<'a> {
    req: &'a TerminalBufferRequest<'a>,
    asm: BufferSyncAssemblyOut,
}

#[derive(Debug, Clone, Copy)]
struct TerminalStage2<'a> {
    req: &'a TerminalBufferRequest<'a>,
    asm: BufferSyncAssemblyOut,
    purity: DaemonMirrorAuditOut,
}

#[derive(Debug, Clone, Copy)]
struct TerminalStage3<'a> {
    req: &'a TerminalBufferRequest<'a>,
    asm: BufferSyncAssemblyOut,
    purity: DaemonMirrorAuditOut,
    scroll: RendererScrollOut,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TerminalBufferCircuitOut {
    pub asm: BufferSyncAssemblyOut,
    pub purity: DaemonMirrorAuditOut,
    pub scroll: RendererScrollOut,
    pub width: WidthLeaseOut,
}

const _: () = assert!(core::mem::size_of::<&TerminalBufferRequest<'_>>() <= 128);
const _: () = assert!(core::mem::size_of::<TerminalStage1<'_>>() <= 128);
const _: () = assert!(core::mem::size_of::<TerminalStage2<'_>>() <= 128);
const _: () = assert!(core::mem::size_of::<TerminalStage3<'_>>() <= 128);
const _: () = assert!(core::mem::size_of::<TerminalBufferCircuitOut>() <= 128);

fn tb_reconcile_sync<'a>(
    policy: &TerminalBufferCircuitPolicy,
    req: &'a TerminalBufferRequest<'a>,
) -> Result<TerminalStage1<'a>, String> {
    let asm = plan_buffer_sync_assembly(
        &policy.assembly,
        BufferSyncAssemblyIn {
            applied_revision: req.applied_revision,
            incoming_revision: req.incoming_revision,
            queued_bytes: req.queued_bytes,
            elapsed_ms: 100,
            available_tokens: 8,
            window_start: req.window_start,
            window_end: req.window_end,
            staged_chunk_count: req.staged_chunk_count,
            expected_chunk_count: req.expected_chunk_count,
            inflight_repairs: 0,
            ack_repairs: 0,
            is_buffer_head: req.is_buffer_head,
            currently_paused: false,
        },
        req.staged_segments,
    )
    .map_err(String::from)?;
    Ok(TerminalStage1 { req, asm })
}

fn tb_audit_daemon_purity<'a>(
    policy: &TerminalBufferCircuitPolicy,
    st: TerminalStage1<'a>,
) -> Result<TerminalStage2<'a>, String> {
    let purity = evaluate_daemon_mirror_purity(
        &policy.daemon_purity,
        DaemonMirrorFactsIn {
            has_active_tab: st.req.has_client_state_leak,
            has_viewport: false,
            has_client_session_id: false,
            has_width_mode: false,
        },
    )
    .map_err(String::from)?;
    Ok(TerminalStage2 { req: st.req, asm: st.asm, purity })
}

fn tb_advance_scroll<'a>(
    policy: &TerminalBufferCircuitPolicy,
    st: TerminalStage2<'a>,
) -> Result<TerminalStage3<'a>, String> {
    let scroll = step_renderer_scroll(
        &policy.scroll,
        RendererScrollIn {
            current_mode: st.req.scroll_mode,
            event: st.req.scroll_event,
            total_lines: st.req.total_lines,
            visible_rows: st.req.visible_rows,
            current_bottom_index: st.req.total_lines,
            reading_anchor_index: st.req.total_lines.saturating_sub(st.req.visible_rows),
        },
    )
    .map_err(String::from)?;
    Ok(TerminalStage3 { req: st.req, asm: st.asm, purity: st.purity, scroll })
}

fn tb_fence_width<'a>(
    policy: &TerminalBufferCircuitPolicy,
    st: TerminalStage3<'a>,
) -> Result<TerminalBufferCircuitOut, String> {
    let width = eval_width_lease(
        &policy.width,
        WidthLeaseIn {
            mode: st.req.width_mode,
            now_mono_ms: st.req.now_mono_ms,
            granted_at_ms: st.req.now_mono_ms,
            last_beat_ms: st.req.now_mono_ms,
            active_generation: st.req.active_generation,
            caller_generation: st.req.caller_generation,
            viewport: st.req.viewport,
            source_w: st.req.viewport.w,
            source_h: st.req.viewport.h,
            requested_cols: st.req.requested_cols,
            peer_narrowest_cols: st.req.requested_cols,
            baseline_cols: st.req.baseline_cols,
            remaining_holders: 1,
            miss_streak: 0,
            lease_active: true,
            holder_releasing: false,
        },
    )
    .map_err(String::from)?;
    Ok(TerminalBufferCircuitOut { asm: st.asm, purity: st.purity, scroll: st.scroll, width })
}

#[compile_chips(typed)]
pub fn sync_and_scroll_circuit<'a>() -> impl CompositeChip<TerminalBufferCircuitPolicy, &'a TerminalBufferRequest<'a>, TerminalBufferCircuitOut> {
    StaticChain::bind_chips(
        "l2.terminal_buffer.sync_and_scroll",
        "TerminalBufferCircuitIn",
        "TerminalBufferCircuitOut",
        [
            Chip::new("l0.range_reconcile", "TerminalBufferCircuitIn", "TerminalStage1", Effect::Pure, tb_reconcile_sync),
            Chip::new("l0.flag_decide", "TerminalStage1", "TerminalStage2", Effect::Pure, tb_audit_daemon_purity),
            Chip::new("l0.fsm_step", "TerminalStage2", "TerminalStage3", Effect::Pure, tb_advance_scroll),
            Chip::new("l0.lease_fence", "TerminalStage3", "TerminalBufferCircuitOut", Effect::Pure, tb_fence_width),
        ],
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use pipeline_runtime::operators::flag_lut::{FlagRow, ANY};

    #[test]
    fn buffer_head_never_repaints_and_mirror_fixed_never_resizes() {
        let policy = TerminalBufferCircuitPolicy::default();
        let segs = [RangeU32::new(0, 4)];
        let req = TerminalBufferRequest {
            staged_segments: &segs,
            applied_revision: 1,
            incoming_revision: 2,
            queued_bytes: 0,
            now_mono_ms: 1_000,
            active_generation: 1,
            caller_generation: 1,
            viewport: RectI32 { x: 0, y: 0, w: 390, h: 844 },
            window_start: 0,
            window_end: 4,
            staged_chunk_count: 1,
            expected_chunk_count: 1,
            total_lines: 100,
            visible_rows: 24,
            scroll_mode: ScrollMode::Follow,
            scroll_event: ScrollEvent::UserScrollUp,
            width_mode: WidthMode::MirrorFixed,
            requested_cols: 48,
            baseline_cols: 120,
            is_buffer_head: true,
            has_client_state_leak: false,
        };
        let circuit = sync_and_scroll_circuit();
        let out = circuit.run(&policy, &req).unwrap();
        assert!(!out.asm.should_repaint_body);
        assert!(out.purity.mirror_pure);
        assert_eq!(out.scroll.next_mode, ScrollMode::Reading);
        assert!(!out.width.should_resize_backend);
        assert_eq!(out.width.target_backend_cols, 120);
    }

    #[test]
    fn table_swap_changes_daemon_purity_verdict() {
        let strict_rows = &[FlagRow {
            when: [ANY, ANY, ANY, ANY],
            out: DaemonMirrorAudit::RejectClientState,
        }];
        let mut policy = TerminalBufferCircuitPolicy::default();
        policy.daemon_purity = FlagRowPolicy { rules: strict_rows };
        let segs = [RangeU32::new(0, 2)];
        let req = TerminalBufferRequest {
            staged_segments: &segs,
            applied_revision: 0,
            incoming_revision: 1,
            queued_bytes: 0,
            now_mono_ms: 500,
            active_generation: 1,
            caller_generation: 1,
            viewport: RectI32 { x: 0, y: 0, w: 390, h: 844 },
            window_start: 0,
            window_end: 2,
            staged_chunk_count: 1,
            expected_chunk_count: 1,
            total_lines: 50,
            visible_rows: 20,
            scroll_mode: ScrollMode::Follow,
            scroll_event: ScrollEvent::TailAppended,
            width_mode: WidthMode::AdaptivePhone,
            requested_cols: 60,
            baseline_cols: 120,
            is_buffer_head: false,
            has_client_state_leak: false,
        };
        let circuit = sync_and_scroll_circuit();
        let out = circuit.run(&policy, &req).unwrap();
        assert!(!out.purity.mirror_pure);
    }
}
