// @chip:circuit-pure
//! Pure atlas packing, coordinate projection, tiled-to-canvas layout conversion,
//! and atlas frame commit gate chips mirroring `atlas-view-switch-fsm.ts`.
//! Zero I/O, zero platform names, zero handwritten control flow outside `#[cfg(test)]`.

use std::collections::BTreeSet;

use pipeline_runtime::operators::{
    flag_lut::{FlagRow, ANY, IS, NOT},
    logic, lut, mux,
};

use crate::virtual_controls::eval_rw_flag_decode;

pub const ATLAS_VIEW_CHIP_ID: &str = "l1.remote_window.atlas_view";

pub const ATLAS_FRAME_COMMIT_GATE_DEFAULT_ASPECT_TOLERANCE: f64 = 0.08;
pub const ATLAS_FRAME_COMMIT_GATE_SAFETY_TIMEOUT_MS: u64 = 1_200;

// @table:protocols id=zterm_v3_l1_remote_window.atlas_square_pack direction=req_in
pub const MULTI_WINDOW_SQUARE_PACK_TABLE: &[(u32, (u32, u32))] = &[
    (1, (1, 1)),
    (2, (2, 1)),
    (3, (2, 2)),
    (4, (2, 2)),
    (5, (3, 2)),
    (6, (3, 2)),
];

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AtlasCommitAction {
    HoldFrozenFrame = 0,
    PaintLiveFrame = 1,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AtlasCommitReason {
    VideoOrLayoutDimsMissing = 0,
    AtlasAspectMismatch = 1,
    SwitchOrExpansionPending = 2,
    AwaitingPostLayoutFrame = 3,
    AlignedLiveFrame = 4,
}

// Facts: [dims_ready, aspect_aligned, transition_blocked, fresh_frame_satisfied]
// @table:decisions id=zterm_v3_l1_remote_window.atlas_frame_commit_gate hit=unique
pub const ATLAS_FRAME_COMMIT_GATE_ROWS: &[FlagRow<u16, 4>] = &[
    FlagRow { when: [NOT, ANY, ANY, ANY], out: 0 },
    FlagRow { when: [IS, NOT, ANY, ANY], out: 1 },
    FlagRow { when: [IS, IS, IS, ANY], out: 2 },
    FlagRow { when: [IS, IS, NOT, NOT], out: 3 },
    FlagRow { when: [IS, IS, NOT, IS], out: 4 },
];

const COMMIT_GATE_DECODE: &[(u16, (AtlasCommitAction, AtlasCommitReason))] = &[
    (0, (AtlasCommitAction::HoldFrozenFrame, AtlasCommitReason::VideoOrLayoutDimsMissing)),
    (1, (AtlasCommitAction::HoldFrozenFrame, AtlasCommitReason::AtlasAspectMismatch)),
    (2, (AtlasCommitAction::HoldFrozenFrame, AtlasCommitReason::SwitchOrExpansionPending)),
    (3, (AtlasCommitAction::HoldFrozenFrame, AtlasCommitReason::AwaitingPostLayoutFrame)),
    (4, (AtlasCommitAction::PaintLiveFrame, AtlasCommitReason::AlignedLiveFrame)),
];

#[derive(Debug, Clone, Copy)]
pub struct AtlasViewPolicy<'a> {
    pub pack_table: &'a [(u32, (u32, u32))],
    pub commit_rows: &'a [FlagRow<u16, 4>],
    pub default_aspect_tolerance: f64,
}

pub const DEFAULT_ATLAS_VIEW_POLICY: AtlasViewPolicy<'static> = AtlasViewPolicy {
    pack_table: MULTI_WINDOW_SQUARE_PACK_TABLE,
    commit_rows: ATLAS_FRAME_COMMIT_GATE_ROWS,
    default_aspect_tolerance: ATLAS_FRAME_COMMIT_GATE_DEFAULT_ASPECT_TOLERANCE,
};

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AtlasRectF64 {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AtlasNormCropRect {
    pub nx: f64,
    pub ny: f64,
    pub nw: f64,
    pub nh: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AtlasProjectedPoint {
    pub ax: f64,
    pub ay: f64,
    pub sx: f64,
    pub sy: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TiledLayoutSlotIn<'a> {
    pub target_id: &'a str,
    pub pid: i64,
    pub nx: f64,
    pub ny: f64,
    pub nw: f64,
    pub nh: f64,
}

#[derive(Debug, Clone, Copy)]
pub struct TiledToCanvasOptions<'a> {
    pub layout_generation: Option<f64>,
    pub atlas_bounds_w: Option<f64>,
    pub atlas_bounds_h: Option<f64>,
    pub focus_target_id: Option<&'a str>,
    pub active_pid: Option<i64>,
    pub allowed_target_ids: &'a [&'a str],
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CanvasRectPx {
    pub x: i64,
    pub y: i64,
    pub width: i64,
    pub height: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CanvasWindowEntry {
    pub window_id: String,
    pub rect: CanvasRectPx,
    pub z_index: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CanvasLayoutProjected {
    pub version: u8,
    pub layout_generation: i64,
    pub atlas_bounds_known: bool,
    pub canvas_width: i64,
    pub canvas_height: i64,
    pub focus_target_id: String,
    pub windows: Vec<CanvasWindowEntry>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AtlasFrameCommitGateIn {
    pub video_width: f64,
    pub video_height: f64,
    pub layout_width: f64,
    pub layout_height: f64,
    pub atlas_bounds_known: bool,
    pub switch_pending: bool,
    pub awaiting_fresh_frame: bool,
    pub has_fresh_frame: bool,
    pub fresh_frame_timed_out: bool,
    pub aspect_tolerance: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AtlasFrameCommitGateOut {
    pub action: AtlasCommitAction,
    pub reason: AtlasCommitReason,
}

const _: () = assert!(core::mem::size_of::<AtlasProjectedPoint>() <= 128);
const _: () = assert!(core::mem::size_of::<AtlasFrameCommitGateIn>() <= 128);
const _: () = assert!(core::mem::size_of::<AtlasFrameCommitGateOut>() <= 128);

pub fn resolve_near_square_grid(
    policy: &AtlasViewPolicy<'_>,
    window_count: i64,
    cell_w: f64,
    cell_h: f64,
) -> (u32, u32) {
    let n = window_count.max(1) as u32;
    let safe_w = cell_w.max(1.0);
    let safe_h = cell_h.max(1.0);
    let table_hit = lut::lookup_value(policy.pack_table, &n).ok().flatten();
    let ratio_matches = ((cell_w / cell_h.max(1.0)) - (10.0 / 12.0)).abs() < 0.05;
    let computed = (1..=n)
        .map(|cols| {
            let rows = n.div_ceil(cols);
            let total_w = (cols as f64) * safe_w;
            let total_h = (rows as f64) * safe_h;
            let score = total_w * total_h * (1.0 + 0.35 * (total_w / total_h).ln().abs());
            (cols, rows, score)
        })
        .reduce(|best, item| mux::mux2(item.2 < best.2, item, best))
        .map(|(cols, rows, _)| (cols, rows))
        .unwrap_or((1, 1));
    mux::mux2_owned(
        ratio_matches,
        table_hit.unwrap_or(computed),
        computed,
    )
}

pub fn is_target_in_atlas_layout(slot_target_ids: &[&str], target_id: Option<&str>) -> bool {
    target_id
        .filter(|t| logic::not(t.is_empty()))
        .map(|t| slot_target_ids.iter().any(|s| *s == t))
        .unwrap_or(false)
}

pub fn is_atlas_slot_quarter_scaled(slots: &[(f64, f64)], target: Option<(f64, f64)>) -> bool {
    let max_w = slots.iter().map(|s| s.0).fold(0.0_f64, f64::max);
    let max_h = slots.iter().map(|s| s.1).fold(0.0_f64, f64::max);
    let enough = logic::and3(slots.len() >= 2, max_w > 0.0, max_h > 0.0);
    target
        .map(|(tw, th)| logic::and(enough, logic::or(tw < max_w * 0.75, th < max_h * 0.75)))
        .unwrap_or(false)
}

pub fn project_atlas_input_point(
    u: f64,
    v: f64,
    crop: Option<AtlasNormCropRect>,
    atlas_bounds: AtlasRectF64,
) -> AtlasProjectedPoint {
    let cu = u.clamp(0.0, 1.0);
    let cv = v.clamp(0.0, 1.0);
    let (ax, ay) = mux::mux_opt_lazy(
        crop,
        |c| (c.nx + cu * c.nw, c.ny + cv * c.nh),
        || (cu, cv),
    );
    AtlasProjectedPoint {
        ax,
        ay,
        sx: atlas_bounds.x + ax * atlas_bounds.w,
        sy: atlas_bounds.y + ay * atlas_bounds.h,
    }
}

pub fn project_tiled_layout_to_canvas_layout(
    slots: &[TiledLayoutSlotIn<'_>],
    options: TiledToCanvasOptions<'_>,
) -> Option<CanvasLayoutProjected> {
    let allowed: Option<BTreeSet<&str>> = mux::gate_opt(
        logic::not(options.allowed_target_ids.is_empty()),
        options.allowed_target_ids.iter().copied().collect(),
    );
    let focus_slot = options
        .focus_target_id
        .and_then(|fid| slots.iter().find(|s| s.target_id == fid));
    let effective_pid = options
        .active_pid
        .filter(|p| *p > 0)
        .or_else(|| focus_slot.map(|s| s.pid).filter(|p| *p > 0));
    let page_slots: Vec<&TiledLayoutSlotIn<'_>> = slots
        .iter()
        .filter(|slot| {
            let pid_hit = effective_pid.map(|p| slot.pid == p).unwrap_or(false);
            mux::mux_opt_lazy(
                allowed.as_ref(),
                |set| logic::or(set.contains(slot.target_id), pid_hit),
                || logic::or(effective_pid.is_none(), pid_hit),
            )
        })
        .collect();
    let effective: Vec<&TiledLayoutSlotIn<'_>> = mux::mux2_owned(
        page_slots.is_empty(),
        slots.iter().collect(),
        page_slots,
    );
    let has_sub_frame_crop = effective.iter().any(|s| logic::or(s.nw < 0.995, s.nh < 0.995));
    let bounds_known = options
        .atlas_bounds_w
        .zip(options.atlas_bounds_h)
        .map(|(w, h)| logic::and(w > 0.0, h > 0.0))
        .unwrap_or(false);
    let canvas_width = options
        .atlas_bounds_w
        .filter(|w| *w > 0.0)
        .map(|w| w.round() as i64)
        .unwrap_or(10_000)
        .max(1);
    let canvas_height = options
        .atlas_bounds_h
        .filter(|h| *h > 0.0)
        .map(|h| h.round() as i64)
        .unwrap_or(10_000)
        .max(1);
    let resolved_focus_id = options
        .focus_target_id
        .filter(|fid| effective.iter().any(|s| s.target_id == *fid))
        .or_else(|| effective.first().map(|s| s.target_id))
        .unwrap_or("")
        .to_owned();
    let gen = options
        .layout_generation
        .filter(|g| g.is_finite())
        .map(|g| g.round() as i64)
        .unwrap_or(1)
        .max(1);
    let should_emit = logic::and(
        logic::not(slots.is_empty()),
        logic::or(effective.len() >= 2, has_sub_frame_crop),
    );
    mux::gate_opt(
        should_emit,
        CanvasLayoutProjected {
            version: 1,
            layout_generation: gen,
            atlas_bounds_known: bounds_known,
            canvas_width,
            canvas_height,
            focus_target_id: resolved_focus_id,
            windows: effective
                .into_iter()
                .enumerate()
                .map(|(idx, slot)| CanvasWindowEntry {
                    window_id: slot.target_id.to_owned(),
                    rect: CanvasRectPx {
                        x: (slot.nx * (canvas_width as f64)).round() as i64,
                        y: (slot.ny * (canvas_height as f64)).round() as i64,
                        width: ((slot.nw * (canvas_width as f64)).round() as i64).max(1),
                        height: ((slot.nh * (canvas_height as f64)).round() as i64).max(1),
                    },
                    z_index: idx,
                })
                .collect(),
        },
    )
}

pub fn decide_atlas_frame_commit_gate(
    policy: &AtlasViewPolicy<'_>,
    input: AtlasFrameCommitGateIn,
) -> Result<AtlasFrameCommitGateOut, &'static str> {
    let tolerance = input.aspect_tolerance.unwrap_or(policy.default_aspect_tolerance);
    let dims_ready = logic::and(
        logic::and(input.video_width > 0.0, input.video_height > 0.0),
        logic::and(input.layout_width > 0.0, input.layout_height > 0.0),
    );
    let aspect_diff = mux::mux2(
        dims_ready,
        ((input.video_width / input.video_height.max(1.0))
            / (input.layout_width / input.layout_height.max(1.0))
            - 1.0)
            .abs(),
        f64::INFINITY,
    );
    let aspect_aligned = logic::or(
        logic::not(input.atlas_bounds_known),
        logic::and(dims_ready, aspect_diff <= tolerance),
    );
    let fresh_satisfied = logic::or3(
        logic::not(input.awaiting_fresh_frame),
        input.has_fresh_frame,
        input.fresh_frame_timed_out,
    );
    let (action, reason) = eval_rw_flag_decode(
        policy.commit_rows,
        [dims_ready, aspect_aligned, input.switch_pending, fresh_satisfied],
        COMMIT_GATE_DECODE,
        "ATLAS_COMMIT_GATE_ERROR",
        "UNKNOWN_ATLAS_COMMIT_GATE",
    )?;
    Ok(AtlasFrameCommitGateOut { action, reason })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grid_pack_projection_and_quarter_scale() {
        let p = &DEFAULT_ATLAS_VIEW_POLICY;
        assert_eq!(resolve_near_square_grid(p, 1, 10.0, 12.0), (1, 1));
        assert_eq!(resolve_near_square_grid(p, 2, 10.0, 12.0), (2, 1));
        assert_eq!(resolve_near_square_grid(p, 3, 10.0, 12.0), (2, 2));
        assert_eq!(resolve_near_square_grid(p, 5, 10.0, 12.0), (3, 2));
        assert_eq!(resolve_near_square_grid(p, 6, 10.0, 12.0), (3, 2));

        let pt = project_atlas_input_point(
            0.5,
            0.5,
            Some(AtlasNormCropRect { nx: 0.5, ny: 0.0, nw: 0.5, nh: 1.0 }),
            AtlasRectF64 { x: 100.0, y: 40.0, w: 2000.0, h: 1200.0 },
        );
        assert!((pt.ax - 0.75).abs() < 1e-6);
        assert!((pt.sx - 1600.0).abs() < 1e-6);
        assert!((pt.sy - 640.0).abs() < 1e-6);

        assert!(!is_atlas_slot_quarter_scaled(&[(900.0, 1000.0), (900.0, 1000.0)], Some((900.0, 1000.0))));
        assert!(is_atlas_slot_quarter_scaled(&[(900.0, 1000.0), (450.0, 500.0)], Some((450.0, 500.0))));
        assert!(is_target_in_atlas_layout(&["a", "b"], Some("b")));
        assert!(!is_target_in_atlas_layout(&["a", "b"], Some("c")));

        let slots = [
            TiledLayoutSlotIn { target_id: "w1", pid: 1, nx: 0.0, ny: 0.0, nw: 0.5, nh: 1.0 },
            TiledLayoutSlotIn { target_id: "w2", pid: 2, nx: 0.5, ny: 0.0, nw: 0.5, nh: 1.0 },
        ];
        let proj = project_tiled_layout_to_canvas_layout(
            &slots,
            TiledToCanvasOptions { layout_generation: Some(3.0), atlas_bounds_w: Some(1800.0), atlas_bounds_h: Some(1000.0), focus_target_id: Some("w1"), active_pid: None, allowed_target_ids: &[] },
        ).unwrap();
        assert!(proj.atlas_bounds_known);
        assert_eq!((proj.canvas_width, proj.canvas_height, proj.layout_generation), (1800, 1000, 3));
    }

    #[test]
    fn commit_gate_and_table_swap() {
        let p = &DEFAULT_ATLAS_VIEW_POLICY;
        let mismatch = decide_atlas_frame_commit_gate(
            p,
            AtlasFrameCommitGateIn {
                video_width: 1800.0, video_height: 2000.0, layout_width: 1800.0, layout_height: 1000.0,
                atlas_bounds_known: true, switch_pending: false, awaiting_fresh_frame: true,
                has_fresh_frame: true, fresh_frame_timed_out: true, aspect_tolerance: None,
            },
        ).unwrap();
        assert_eq!((mismatch.action, mismatch.reason), (AtlasCommitAction::HoldFrozenFrame, AtlasCommitReason::AtlasAspectMismatch));

        let aligned = decide_atlas_frame_commit_gate(
            p,
            AtlasFrameCommitGateIn {
                video_width: 900.0, video_height: 500.0, layout_width: 1800.0, layout_height: 1000.0,
                atlas_bounds_known: true, switch_pending: false, awaiting_fresh_frame: false,
                has_fresh_frame: false, fresh_frame_timed_out: false, aspect_tolerance: None,
            },
        ).unwrap();
        assert_eq!((aligned.action, aligned.reason), (AtlasCommitAction::PaintLiveFrame, AtlasCommitReason::AlignedLiveFrame));

        const ALT_COMMIT: &[FlagRow<u16, 4>] = &[FlagRow { when: [IS, NOT, ANY, ANY], out: 4 }];
        let alt = AtlasViewPolicy { commit_rows: ALT_COMMIT, ..DEFAULT_ATLAS_VIEW_POLICY };
        assert_eq!(
            decide_atlas_frame_commit_gate(
                &alt,
                AtlasFrameCommitGateIn {
                    video_width: 1800.0, video_height: 2000.0, layout_width: 1800.0, layout_height: 1000.0,
                    atlas_bounds_known: true, switch_pending: false, awaiting_fresh_frame: true,
                    has_fresh_frame: true, fresh_frame_timed_out: true, aspect_tolerance: None,
                },
            ).unwrap().action,
            AtlasCommitAction::PaintLiveFrame
        );
    }
}
