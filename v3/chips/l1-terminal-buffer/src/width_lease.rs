// @chip:circuit-pure
use pipeline_runtime::operators::{
    arith, cmp,
    flag_lut::{FlagRow, FlagRowPolicy, ANY, IS, NOT},
    fold::KeyedDiffEntry,
    geometry::RectI32,
    logic, mux,
};
use zterm_v3_l0::{
    compute_rect_layout, decide_flag_priority, diff_and_page_entries, eval_lease_fence,
    project_page_meta, LayoutGeometryTable, LeaseCheckIn, LeasePolicyTable, ProjectionCursorIn,
    ProjectionOrderTable, ProjectionPageMetaOut, RectTransformIn,
};
use zterm_v3_protocol::WidthMode;

pub const WIDTH_LEASE_CHIP_ID: &str = "l1.terminal_buffer.width_lease";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WidthResizeAction {
    CropPanOnly,
    ResizeToNarrowest,
    RestoreBaseline,
    NoOp,
}

// @table:decisions id=zterm_v3_l1_terminal_buffer.width_resize_rules hit=ordered
pub const WIDTH_RESIZE_RULES: &[FlagRow<WidthResizeAction, 4>] = &[
    // [is_adaptive_phone, lease_admitted, has_remaining_holders, holder_releasing]
    FlagRow { when: [NOT, ANY, ANY, ANY], out: WidthResizeAction::CropPanOnly },
    FlagRow { when: [IS, IS, IS, ANY], out: WidthResizeAction::ResizeToNarrowest },
    FlagRow { when: [IS, ANY, NOT, IS], out: WidthResizeAction::RestoreBaseline },
    FlagRow { when: [IS, ANY, ANY, ANY], out: WidthResizeAction::NoOp },
];

pub const DEFAULT_WIDTH_RESIZE_POLICY: FlagRowPolicy<'static, WidthResizeAction, 4> =
    FlagRowPolicy { rules: WIDTH_RESIZE_RULES };

pub const DEFAULT_WIDTH_LEASE_POLICY: LeasePolicyTable = LeasePolicyTable {
    ttl_ms: 10_000,
    heartbeat_timeout_ms: 5_000,
    max_missed_beats: 2,
    require_strict_generation: false,
    zero_ttl_expires: true,
};

pub const DEFAULT_TERMINAL_LAYOUT_POLICY: LayoutGeometryTable = LayoutGeometryTable {
    max_pixels: 0,
    max_dimension: 4_096,
    min_even_dim: 2,
    grid_cols: 1,
    cell_width: 80,
    cell_height: 24,
    align_even: false,
};

pub const DEFAULT_MIRROR_PROJECTION_POLICY: ProjectionOrderTable<'static> = ProjectionOrderTable {
    aliases: &[],
    max_page_limit: 500,
    priority_threshold: 0,
    dedup_keep_sum: false,
};

#[derive(Debug, Clone, Copy)]
pub struct WidthLeasePolicy<'a> {
    pub lease: LeasePolicyTable,
    pub layout: LayoutGeometryTable,
    pub resize_rules: FlagRowPolicy<'a, WidthResizeAction, 4>,
    pub min_cols: u16,
    pub max_cols: u16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WidthLeaseIn {
    pub mode: WidthMode,
    pub now_mono_ms: u64,
    pub granted_at_ms: u64,
    pub last_beat_ms: u64,
    pub active_generation: u64,
    pub caller_generation: u64,
    pub viewport: RectI32,
    pub source_w: u32,
    pub source_h: u32,
    pub requested_cols: u16,
    pub peer_narrowest_cols: u16,
    pub baseline_cols: u16,
    pub remaining_holders: u16,
    pub miss_streak: u8,
    pub lease_active: bool,
    pub holder_releasing: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WidthLeaseOut {
    pub crop_rect: RectI32,
    pub remaining_ms: u64,
    pub effective_generation: u64,
    pub action: WidthResizeAction,
    pub target_backend_cols: u16,
    pub should_resize_backend: bool,
    pub should_restore_baseline: bool,
    pub admitted: bool,
    pub expired: bool,
    pub timed_out: bool,
}

const _: () = assert!(core::mem::size_of::<WidthLeaseIn>() <= 128);
const _: () = assert!(core::mem::size_of::<WidthLeaseOut>() <= 128);

pub fn eval_width_lease(
    policy: &WidthLeasePolicy<'_>,
    input: WidthLeaseIn,
) -> Result<WidthLeaseOut, &'static str> {
    let lease_verdict = eval_lease_fence(
        &policy.lease,
        LeaseCheckIn {
            now_mono_ms: input.now_mono_ms,
            granted_at_ms: input.granted_at_ms,
            last_beat_ms: input.last_beat_ms,
            active_generation: input.active_generation,
            caller_generation: input.caller_generation,
            miss_streak: input.miss_streak,
            active: input.lease_active,
        },
    );

    let layout = compute_rect_layout(
        &policy.layout,
        RectTransformIn {
            bounds: input.viewport,
            source_w: input.source_w,
            source_h: input.source_h,
            norm_x_bp: 0,
            norm_y_bp: 0,
            grid_index: 0,
        },
    );

    let is_adaptive = cmp::eq(input.mode, WidthMode::AdaptivePhone);
    let has_holders = cmp::gt(input.remaining_holders, 0);
    let action = decide_flag_priority(
        &policy.resize_rules,
        [is_adaptive, lease_verdict.admitted, has_holders, input.holder_releasing],
    )?;

    let narrowest_raw = arith::min_u32(
        u32::from(input.requested_cols),
        u32::from(mux::mux2(
            cmp::gt(input.peer_narrowest_cols, 0),
            input.peer_narrowest_cols,
            input.requested_cols,
        )),
    );
    let narrowest_clamped = u16::try_from(arith::clamp_u32(
        narrowest_raw,
        u32::from(policy.min_cols),
        u32::from(policy.max_cols),
    ))
    .unwrap_or(policy.max_cols);

    // Hard architectural invariant: mirror-fixed NEVER resizes the backend.
    let should_resize_backend = logic::and(
        is_adaptive,
        cmp::eq(action, WidthResizeAction::ResizeToNarrowest),
    );
    let should_restore_baseline = logic::and(
        is_adaptive,
        cmp::eq(action, WidthResizeAction::RestoreBaseline),
    );
    let target_backend_cols = mux::mux2(
        should_resize_backend,
        narrowest_clamped,
        mux::mux2(should_restore_baseline, input.baseline_cols, input.baseline_cols),
    );

    Ok(WidthLeaseOut {
        crop_rect: layout.fitted_rect,
        remaining_ms: lease_verdict.remaining_ms,
        effective_generation: lease_verdict.effective_generation,
        action,
        target_backend_cols,
        should_resize_backend,
        should_restore_baseline,
        admitted: lease_verdict.admitted,
        expired: lease_verdict.expired,
        timed_out: lease_verdict.timed_out,
    })
}

pub fn project_mirror_head_page<T>(
    policy: &ProjectionOrderTable<'_>,
    lines: &[T],
    cursor: ProjectionCursorIn,
    changed_count: usize,
) -> ProjectionPageMetaOut {
    project_page_meta(policy, lines, cursor, changed_count)
}

pub fn project_mirror_entries<'a>(
    policy: &ProjectionOrderTable<'_>,
    before: &[(&'a str, u32)],
    after: &[(&'a str, u32)],
    cursor: ProjectionCursorIn,
) -> Result<(ProjectionPageMetaOut, Vec<(&'a str, u32)>, Vec<KeyedDiffEntry<&'a str>>), &'static str> {
    diff_and_page_entries(policy, before, after, cursor)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn default_policy() -> WidthLeasePolicy<'static> {
        WidthLeasePolicy {
            lease: DEFAULT_WIDTH_LEASE_POLICY,
            layout: DEFAULT_TERMINAL_LAYOUT_POLICY,
            resize_rules: DEFAULT_WIDTH_RESIZE_POLICY,
            min_cols: 40,
            max_cols: 240,
        }
    }

    fn base_in(mode: WidthMode) -> WidthLeaseIn {
        WidthLeaseIn {
            mode,
            now_mono_ms: 2_000,
            granted_at_ms: 1_000,
            last_beat_ms: 1_800,
            active_generation: 5,
            caller_generation: 5,
            viewport: RectI32 { x: 0, y: 0, w: 390, h: 844 },
            source_w: 1_200,
            source_h: 800,
            requested_cols: 62,
            peer_narrowest_cols: 58,
            baseline_cols: 120,
            remaining_holders: 1,
            miss_streak: 0,
            lease_active: true,
            holder_releasing: false,
        }
    }

    #[test]
    fn mirror_fixed_never_resizes_backend() {
        let out = eval_width_lease(&default_policy(), base_in(WidthMode::MirrorFixed)).unwrap();
        assert_eq!(out.action, WidthResizeAction::CropPanOnly);
        assert!(!out.should_resize_backend);
        assert!(!out.should_restore_baseline);
        assert_eq!(out.target_backend_cols, 120);
        assert!(out.crop_rect.w <= 390);
    }

    #[test]
    fn adaptive_phone_resizes_to_narrowest_and_restores_on_last_release() {
        let resize = eval_width_lease(&default_policy(), base_in(WidthMode::AdaptivePhone)).unwrap();
        assert_eq!(resize.action, WidthResizeAction::ResizeToNarrowest);
        assert!(resize.should_resize_backend);
        assert_eq!(resize.target_backend_cols, 58);

        let mut release_in = base_in(WidthMode::AdaptivePhone);
        release_in.remaining_holders = 0;
        release_in.holder_releasing = true;
        let restore = eval_width_lease(&default_policy(), release_in).unwrap();
        assert_eq!(restore.action, WidthResizeAction::RestoreBaseline);
        assert!(!restore.should_resize_backend);
        assert!(restore.should_restore_baseline);
        assert_eq!(restore.target_backend_cols, 120);
    }

    #[test]
    fn stale_generation_and_table_swap_block_resize() {
        let mut stale = base_in(WidthMode::AdaptivePhone);
        stale.caller_generation = 4;
        let out_stale = eval_width_lease(&default_policy(), stale).unwrap();
        assert!(!out_stale.admitted);
        assert!(!out_stale.should_resize_backend);

        let mut tight = default_policy();
        tight.min_cols = 70;
        let clamped = eval_width_lease(&tight, base_in(WidthMode::AdaptivePhone)).unwrap();
        assert_eq!(clamped.target_backend_cols, 70);

        let before = [("pane-1", 10u32)];
        let after = [("pane-1", 12u32), ("pane-2", 5u32)];
        let (meta, page, diffs) = project_mirror_entries(
            &DEFAULT_MIRROR_PROJECTION_POLICY,
            &before,
            &after,
            ProjectionCursorIn { offset: 0, requested_limit: 10, total_before: 1, total_after: 2 },
        )
        .unwrap();
        assert_eq!((meta.returned_count, page.len(), diffs.len()), (2, 2, 2));
    }
}
