// @chip:circuit-pure
use pipeline_runtime::operators::{
    cmp,
    flag_lut::{FlagRow, FlagRowPolicy, ANY, IS, NOT},
    logic, mux,
    range::RangeU32,
};
use zterm_v3_l0::{
    decide_flag_priority, eval_sliding_window_flow, reconcile_ranges, FlowGateOut, FlowSampleIn,
    FlowWatermarkTable, RangeCheckIn, RangePlanOut, RangePolicyTable,
};

pub const BUFFER_ASSEMBLY_CHIP_ID: &str = "l1.terminal_buffer.assembly";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RepaintVerdict {
    HeadMetaOnly,
    ApplyAndRepaintBody,
    RequestGapRepair,
    StageChunks,
    DropStale,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DaemonMirrorAudit {
    CleanMirrorTruth,
    RejectClientState,
}

// @table:decisions id=zterm_v3_l1_terminal_buffer.repaint_rules hit=ordered
pub const BUFFER_REPAINT_RULES: &[FlagRow<RepaintVerdict, 4>] = &[
    // [is_buffer_head, frame_complete, has_gap, revision_fresh]
    FlagRow { when: [IS, ANY, ANY, ANY], out: RepaintVerdict::HeadMetaOnly },
    FlagRow { when: [NOT, ANY, ANY, NOT], out: RepaintVerdict::DropStale },
    FlagRow { when: [NOT, IS, ANY, IS], out: RepaintVerdict::ApplyAndRepaintBody },
    FlagRow { when: [NOT, NOT, IS, IS], out: RepaintVerdict::RequestGapRepair },
    FlagRow { when: [NOT, NOT, NOT, IS], out: RepaintVerdict::StageChunks },
];

pub const DEFAULT_BUFFER_REPAINT_POLICY: FlagRowPolicy<'static, RepaintVerdict, 4> =
    FlagRowPolicy { rules: BUFFER_REPAINT_RULES };

// @table:decisions id=zterm_v3_l1_terminal_buffer.daemon_stateless_rules hit=ordered
pub const DAEMON_STATELESS_RULES: &[FlagRow<DaemonMirrorAudit, 4>] = &[
    // [has_active_tab, has_viewport, has_client_session_id, has_width_mode]
    FlagRow { when: [IS, ANY, ANY, ANY], out: DaemonMirrorAudit::RejectClientState },
    FlagRow { when: [NOT, IS, ANY, ANY], out: DaemonMirrorAudit::RejectClientState },
    FlagRow { when: [NOT, NOT, IS, ANY], out: DaemonMirrorAudit::RejectClientState },
    FlagRow { when: [NOT, NOT, NOT, IS], out: DaemonMirrorAudit::RejectClientState },
    FlagRow { when: [NOT, NOT, NOT, NOT], out: DaemonMirrorAudit::CleanMirrorTruth },
];

pub const DAEMON_STATELESS_POLICY: FlagRowPolicy<'static, DaemonMirrorAudit, 4> =
    FlagRowPolicy { rules: DAEMON_STATELESS_RULES };

pub const DEFAULT_ASSEMBLY_RANGE_POLICY: RangePolicyTable = RangePolicyTable {
    max_gap_span: 128,
    reject_stale_revision: true,
    require_full_coverage: false,
};

pub const DEFAULT_PUBLISHER_FLOW_POLICY: FlowWatermarkTable = FlowWatermarkTable {
    low_watermark_bytes: 64 * 1024,
    high_watermark_bytes: 128 * 1024,
    window_capacity_units: 8,
    token_rate_per_sec: 120,
    burst_capacity: 16,
};

#[derive(Debug, Clone, Copy)]
pub struct BufferAssemblyPolicy<'a> {
    pub range_policy: RangePolicyTable,
    pub publisher_flow: FlowWatermarkTable,
    pub repaint_rules: FlagRowPolicy<'a, RepaintVerdict, 4>,
    pub max_chunk_count: u32,
}

pub const DEFAULT_BUFFER_ASSEMBLY_POLICY: BufferAssemblyPolicy<'static> = BufferAssemblyPolicy {
    range_policy: DEFAULT_ASSEMBLY_RANGE_POLICY,
    publisher_flow: DEFAULT_PUBLISHER_FLOW_POLICY,
    repaint_rules: DEFAULT_BUFFER_REPAINT_POLICY,
    max_chunk_count: 64,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BufferSyncAssemblyIn {
    pub applied_revision: u64,
    pub incoming_revision: u64,
    pub queued_bytes: u64,
    pub elapsed_ms: u64,
    pub available_tokens: u64,
    pub window_start: u32,
    pub window_end: u32,
    pub staged_chunk_count: u32,
    pub expected_chunk_count: u32,
    pub inflight_repairs: u32,
    pub ack_repairs: u32,
    pub is_buffer_head: bool,
    pub currently_paused: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BufferSyncAssemblyOut {
    pub range_plan: RangePlanOut,
    pub flow: FlowGateOut,
    pub verdict: RepaintVerdict,
    pub should_repaint_body: bool,
    pub should_dispatch_repair: bool,
    pub atomic_frame_ready: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DaemonMirrorFactsIn {
    pub has_active_tab: bool,
    pub has_viewport: bool,
    pub has_client_session_id: bool,
    pub has_width_mode: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DaemonMirrorAuditOut {
    pub audit: DaemonMirrorAudit,
    pub mirror_pure: bool,
}

const _: () = assert!(core::mem::size_of::<BufferSyncAssemblyIn>() <= 128);
const _: () = assert!(core::mem::size_of::<BufferSyncAssemblyOut>() <= 128);
const _: () = assert!(core::mem::size_of::<DaemonMirrorFactsIn>() <= 128);
const _: () = assert!(core::mem::size_of::<DaemonMirrorAuditOut>() <= 128);

pub fn plan_buffer_sync_assembly(
    policy: &BufferAssemblyPolicy<'_>,
    input: BufferSyncAssemblyIn,
    staged_segments: &[RangeU32],
) -> Result<BufferSyncAssemblyOut, &'static str> {
    let chunk_cap_ok = cmp::le(input.expected_chunk_count, policy.max_chunk_count);
    mux::require(chunk_cap_ok, "BUFFER_CHUNK_COUNT_EXCEEDED")?;

    let range_plan = reconcile_ranges(
        &policy.range_policy,
        RangeCheckIn {
            applied_revision: input.applied_revision,
            incoming_revision: input.incoming_revision,
            window_start: input.window_start,
            window_end: input.window_end,
        },
        staged_segments,
    )?;

    let expected_positive = cmp::gt(input.expected_chunk_count, 0);
    let chunk_count_match = logic::and(
        expected_positive,
        cmp::ge(input.staged_chunk_count, input.expected_chunk_count),
    );
    let atomic_frame_ready = logic::and(range_plan.complete, chunk_count_match);

    let flow = eval_sliding_window_flow(
        &policy.publisher_flow,
        FlowSampleIn {
            queued_bytes: input.queued_bytes,
            elapsed_ms: input.elapsed_ms,
            available_tokens: input.available_tokens,
            request_cost: 1,
            inflight_units: input.inflight_repairs,
            ack_advance_units: input.ack_repairs,
            currently_paused: input.currently_paused,
        },
    );

    let verdict = decide_flag_priority(
        &policy.repaint_rules,
        [
            input.is_buffer_head,
            atomic_frame_ready,
            range_plan.has_gap,
            range_plan.revision_accepted,
        ],
    )?;

    let is_head = input.is_buffer_head;
    let should_repaint_body = logic::and(
        logic::not(is_head),
        cmp::eq(verdict, RepaintVerdict::ApplyAndRepaintBody),
    );
    let should_dispatch_repair = logic::and3(
        logic::not(is_head),
        cmp::eq(verdict, RepaintVerdict::RequestGapRepair),
        flow.can_send,
    );

    Ok(BufferSyncAssemblyOut {
        range_plan,
        flow,
        verdict,
        should_repaint_body,
        should_dispatch_repair,
        atomic_frame_ready,
    })
}

pub fn evaluate_daemon_mirror_purity(
    policy: &FlagRowPolicy<'_, DaemonMirrorAudit, 4>,
    input: DaemonMirrorFactsIn,
) -> Result<DaemonMirrorAuditOut, &'static str> {
    let audit = decide_flag_priority(
        policy,
        [
            input.has_active_tab,
            input.has_viewport,
            input.has_client_session_id,
            input.has_width_mode,
        ],
    )?;
    Ok(DaemonMirrorAuditOut {
        audit,
        mirror_pure: cmp::eq(audit, DaemonMirrorAudit::CleanMirrorTruth),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base_in() -> BufferSyncAssemblyIn {
        BufferSyncAssemblyIn {
            applied_revision: 4,
            incoming_revision: 5,
            queued_bytes: 1_024,
            elapsed_ms: 100,
            available_tokens: 4,
            window_start: 0,
            window_end: 20,
            staged_chunk_count: 2,
            expected_chunk_count: 2,
            inflight_repairs: 0,
            ack_repairs: 0,
            is_buffer_head: false,
            currently_paused: false,
        }
    }

    #[test]
    fn buffer_head_never_triggers_body_repaint() {
        let mut req = base_in();
        req.is_buffer_head = true;
        let out = plan_buffer_sync_assembly(
            &DEFAULT_BUFFER_ASSEMBLY_POLICY,
            req,
            &[RangeU32::new(0, 20)],
        )
        .unwrap();
        assert_eq!(out.verdict, RepaintVerdict::HeadMetaOnly);
        assert!(!out.should_repaint_body);
        assert!(!out.should_dispatch_repair);
    }

    #[test]
    fn multi_chunk_frame_requires_full_contiguous_coverage_and_chunk_count() {
        let incomplete = plan_buffer_sync_assembly(
            &DEFAULT_BUFFER_ASSEMBLY_POLICY,
            base_in(),
            &[RangeU32::new(0, 8), RangeU32::new(12, 20)],
        )
        .unwrap();
        assert_eq!(incomplete.verdict, RepaintVerdict::RequestGapRepair);
        assert!(!incomplete.atomic_frame_ready);
        assert!(!incomplete.should_repaint_body);
        assert!(incomplete.should_dispatch_repair);
        assert_eq!((incomplete.range_plan.gap_start, incomplete.range_plan.gap_end), (8, 12));

        let complete = plan_buffer_sync_assembly(
            &DEFAULT_BUFFER_ASSEMBLY_POLICY,
            base_in(),
            &[RangeU32::new(0, 10), RangeU32::new(10, 20)],
        )
        .unwrap();
        assert_eq!(complete.verdict, RepaintVerdict::ApplyAndRepaintBody);
        assert!(complete.atomic_frame_ready);
        assert!(complete.should_repaint_body);
    }

    #[test]
    fn table_swap_mutates_repaint_verdict_and_backpressure_gate() {
        const ALT_RULES: &[FlagRow<RepaintVerdict, 4>] = &[
            FlagRow { when: [IS, ANY, ANY, ANY], out: RepaintVerdict::HeadMetaOnly },
            FlagRow { when: [NOT, IS, ANY, IS], out: RepaintVerdict::StageChunks },
            FlagRow { when: [NOT, NOT, IS, IS], out: RepaintVerdict::RequestGapRepair },
            FlagRow { when: [NOT, NOT, NOT, IS], out: RepaintVerdict::StageChunks },
            FlagRow { when: [NOT, ANY, ANY, NOT], out: RepaintVerdict::DropStale },
        ];
        let alt_policy = BufferAssemblyPolicy {
            repaint_rules: FlagRowPolicy { rules: ALT_RULES },
            ..DEFAULT_BUFFER_ASSEMBLY_POLICY
        };
        let out_alt = plan_buffer_sync_assembly(
            &alt_policy,
            base_in(),
            &[RangeU32::new(0, 20)],
        )
        .unwrap();
        assert_eq!(out_alt.verdict, RepaintVerdict::StageChunks);
        assert!(!out_alt.should_repaint_body);

        let mut congested = base_in();
        congested.queued_bytes = 128 * 1024;
        let out_bp = plan_buffer_sync_assembly(
            &DEFAULT_BUFFER_ASSEMBLY_POLICY,
            congested,
            &[RangeU32::new(0, 8)],
        )
        .unwrap();
        assert!(out_bp.flow.paused);
        assert!(!out_bp.should_dispatch_repair);
    }

    #[test]
    fn daemon_mirror_purity_rejects_any_client_state() {
        let clean = evaluate_daemon_mirror_purity(
            &DAEMON_STATELESS_POLICY,
            DaemonMirrorFactsIn {
                has_active_tab: false,
                has_viewport: false,
                has_client_session_id: false,
                has_width_mode: false,
            },
        )
        .unwrap();
        assert!(clean.mirror_pure);

        let dirty = evaluate_daemon_mirror_purity(
            &DAEMON_STATELESS_POLICY,
            DaemonMirrorFactsIn {
                has_active_tab: true,
                has_viewport: false,
                has_client_session_id: false,
                has_width_mode: false,
            },
        )
        .unwrap();
        assert_eq!(dirty.audit, DaemonMirrorAudit::RejectClientState);
        assert!(!dirty.mirror_pure);
    }
}
