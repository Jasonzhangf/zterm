// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure Workspace Atlas tile geometry (`media.atlas.*`).
//!
//! Migrated from `workspace_atlas.rs` `compute_primary_secondary_tiles` and
//! `compute_uniform_native_tiles`. Zero IO and zero branch: member validation,
//! quarter-scale secondary strip layout, uniform candidate-grid scoring and 4K
//! envelope downscaling evaluate through `pipeline_runtime` chips with cold tables.

use zterm_chip_wrapper::zterm_chips_typed;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::operators::mux;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};

pub(crate) const MAX_ATLAS_AXIS: u32 = 4096;
pub(crate) const MAX_ATLAS_PIXELS: u64 = 4096 * 2304;
pub(crate) const MAX_NATIVE_SOURCE_AXIS: u32 = 16_384;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AtlasSecondaryGridRule {
    pub secondary_count: usize,
    pub sec_cols: u32,
    pub sec_rows: u32,
}

// @table:decisions id=workspace_atlas_chips.atlas_secondary_grid_rules object=AtlasGeometryPolicy module=workspace_atlas_chips
pub const ATLAS_SECONDARY_GRID_RULES: &[AtlasSecondaryGridRule] = &[
    AtlasSecondaryGridRule { secondary_count: 1, sec_cols: 1, sec_rows: 1 },
    AtlasSecondaryGridRule { secondary_count: 2, sec_cols: 1, sec_rows: 2 },
    AtlasSecondaryGridRule { secondary_count: 3, sec_cols: 2, sec_rows: 2 },
    AtlasSecondaryGridRule { secondary_count: 4, sec_cols: 2, sec_rows: 2 },
    AtlasSecondaryGridRule { secondary_count: 5, sec_cols: 3, sec_rows: 2 },
    AtlasSecondaryGridRule { secondary_count: 6, sec_cols: 3, sec_rows: 2 },
    AtlasSecondaryGridRule { secondary_count: 7, sec_cols: 4, sec_rows: 2 },
    AtlasSecondaryGridRule { secondary_count: 8, sec_cols: 4, sec_rows: 2 },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AtlasUniformGridRule {
    pub member_count: usize,
    pub candidates: &'static [(u32, u32)],
}

// @table:decisions id=workspace_atlas_chips.atlas_uniform_grid_rules object=AtlasGeometryPolicy module=workspace_atlas_chips
pub const ATLAS_UNIFORM_GRID_RULES: &[AtlasUniformGridRule] = &[
    AtlasUniformGridRule { member_count: 2, candidates: &[(2, 1), (1, 2)] },
    AtlasUniformGridRule { member_count: 3, candidates: &[(3, 1), (2, 2), (1, 3)] },
    AtlasUniformGridRule { member_count: 4, candidates: &[(2, 2), (4, 1)] },
    AtlasUniformGridRule { member_count: 5, candidates: &[(3, 2), (2, 3)] },
    AtlasUniformGridRule { member_count: 6, candidates: &[(3, 2), (2, 3)] },
    AtlasUniformGridRule { member_count: 7, candidates: &[(4, 2), (3, 3)] },
    AtlasUniformGridRule { member_count: 8, candidates: &[(4, 2), (3, 3)] },
    AtlasUniformGridRule { member_count: 9, candidates: &[(3, 3)] },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AtlasEnvelopeRule {
    pub max_axis: u32,
    pub max_pixels: u64,
    pub max_native_source_axis: u32,
}

// @table:decisions id=workspace_atlas_chips.atlas_envelope_rules object=AtlasGeometryPolicy module=workspace_atlas_chips
pub const ATLAS_ENVELOPE_RULES: &[AtlasEnvelopeRule] = &[
    AtlasEnvelopeRule {
        max_axis: MAX_ATLAS_AXIS,
        max_pixels: MAX_ATLAS_PIXELS,
        max_native_source_axis: MAX_NATIVE_SOURCE_AXIS,
    },
];

#[derive(Debug, Clone, Copy)]
pub struct AtlasGeometryColdPolicy {
    pub secondary_grids: &'static [AtlasSecondaryGridRule],
    pub uniform_grids: &'static [AtlasUniformGridRule],
    pub envelope: &'static [AtlasEnvelopeRule],
}

pub const DEFAULT_ATLAS_GEOMETRY_COLD_POLICY: AtlasGeometryColdPolicy =
    AtlasGeometryColdPolicy {
        secondary_grids: ATLAS_SECONDARY_GRID_RULES,
        uniform_grids: ATLAS_UNIFORM_GRID_RULES,
        envelope: ATLAS_ENVELOPE_RULES,
    };

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AtlasMemberInput {
    pub pid: i32,
    pub window_id: u32,
    pub target_id: String,
    pub native_w: u32,
    pub native_h: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AtlasPrimarySecondaryRequest {
    pub members: Vec<AtlasMemberInput>,
    pub primary: (i32, u32),
    pub cols: u32,
    pub rows: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AtlasUniformNativeRequest {
    pub members: Vec<AtlasMemberInput>,
    pub primary: (i32, u32),
    pub cols: u32,
    pub rows: u32,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AtlasSlotNorm {
    pub pid: i32,
    pub window_id: u32,
    pub target_id: String,
    pub nx: f64,
    pub ny: f64,
    pub nw: f64,
    pub nh: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AtlasTileLayout {
    pub canvas: (u32, u32),
    pub tiles: Vec<[u32; 6]>,
    pub slots: Vec<AtlasSlotNorm>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AtlasPrimarySecondaryFacts {
    pub request: AtlasPrimarySecondaryRequest,
    pub sec_cols: u32,
    pub sec_rows: u32,
    pub envelope: AtlasEnvelopeRule,
    pub valid: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AtlasUniformFacts {
    pub request: AtlasUniformNativeRequest,
    pub candidates: Vec<(u32, u32)>,
    pub envelope: AtlasEnvelopeRule,
    pub valid: bool,
}

fn even_ceil(v: u32) -> u32 {
    v.saturating_add(v % 2)
}

fn valid_members(members: &[AtlasMemberInput], primary: (i32, u32), max_native_axis: u32) -> bool {
    let has_primary = members
        .iter()
        .any(|member| (member.pid, member.window_id) == primary);
    let dims_ok = members.iter().all(|member| {
        member.native_w > 0
            && member.native_h > 0
            && member.native_w <= max_native_axis
            && member.native_h <= max_native_axis
    });
    (2..=9).contains(&members.len()) && has_primary && dims_ok
}

fn envelope_rule(cold: &AtlasGeometryColdPolicy) -> Result<AtlasEnvelopeRule, String> {
    cold.envelope
        .first()
        .copied()
        .ok_or_else(|| "ATLAS_ENVELOPE_RULES_EMPTY".to_string())
}

fn chip_prepare_primary_secondary(
    cold: &AtlasGeometryColdPolicy,
    request: AtlasPrimarySecondaryRequest,
) -> Result<AtlasPrimarySecondaryFacts, String> {
    let envelope = envelope_rule(cold)?;
    let valid = valid_members(&request.members, request.primary, envelope.max_native_source_axis) && usize::try_from(request.members.len().saturating_sub(1)).map_or(false, |count| cold.secondary_grids.iter().any(|grid| grid.secondary_count == count));
    let grid = cold
        .secondary_grids
        .iter()
        .find(|grid| grid.secondary_count == request.members.len().saturating_sub(1))
        .copied()
        .unwrap_or(AtlasSecondaryGridRule { secondary_count: 0, sec_cols: 1, sec_rows: 1 });
    Ok(AtlasPrimarySecondaryFacts {
        request,
        sec_cols: grid.sec_cols,
        sec_rows: grid.sec_rows,
        envelope,
        valid,
    })
}

fn compute_primary_secondary(facts: AtlasPrimarySecondaryFacts) -> Option<AtlasTileLayout> {
    let request = facts.request;
    let envelope = facts.envelope;
    let primary_box_w = even_ceil(request.members.iter().map(|member| member.native_w).max()?);
    let primary_box_h = even_ceil(request.members.iter().map(|member| member.native_h).max()?);
    let sub_w = ((primary_box_w / 2) & !1).max(2);
    let sub_h = ((primary_box_h / 2) & !1).max(2);
    let raw_w = primary_box_w.checked_add(facts.sec_cols.checked_mul(sub_w)?)?;
    let raw_h = primary_box_h.max(facts.sec_rows.checked_mul(sub_h)?);
    i32::try_from(raw_w).ok()?;
    i32::try_from(raw_h).ok()?;
    let within_envelope = raw_w <= envelope.max_axis
        && raw_h <= envelope.max_axis
        && (raw_w as u64).saturating_mul(raw_h as u64) <= envelope.max_pixels;
    let scale = (envelope.max_axis as f64 / raw_w as f64)
        .min(envelope.max_axis as f64 / raw_h as f64)
        .min((envelope.max_pixels as f64 / (raw_w as f64 * raw_h as f64)).sqrt());
    let native_dims = (primary_box_w, primary_box_h, sub_w, sub_h);
    let scaled_dims = (
        (((primary_box_w as f64 * scale).floor() as u32) & !1).max(2),
        (((primary_box_h as f64 * scale).floor() as u32) & !1).max(2),
        (((sub_w as f64 * scale).floor() as u32) & !1).max(2),
        (((sub_h as f64 * scale).floor() as u32) & !1).max(2),
    );
    let (eff_primary_w, eff_primary_h, eff_sub_w, eff_sub_h) = within_envelope
        .then_some(native_dims)
        .unwrap_or(scaled_dims);
    let canvas_w = eff_primary_w.checked_add(facts.sec_cols.checked_mul(eff_sub_w)?)?;
    let canvas_h = eff_primary_h.max(facts.sec_rows.checked_mul(eff_sub_h)?);
    i32::try_from(canvas_w).ok()?;
    i32::try_from(canvas_h).ok()?;
    let canvas = (canvas_w, canvas_h);
    let mut tiles = Vec::with_capacity(request.members.len());
    let mut slots = Vec::with_capacity(request.members.len());
    let mut sec_idx: u32 = 0;
    for member in &request.members {
        let is_primary = (member.pid, member.window_id) == request.primary;
        let sec_index_for_member = sec_idx;
        let _ = mux::mux2_lazy((!is_primary), (), |_| Some( sec_idx += 1), |_| None);
        let native_primary_dims = (member.native_w, member.native_h);
        let scaled_primary_dims = (
            (((member.native_w as f64 * scale).round() as u32).max(2)).min(eff_primary_w),
            (((member.native_h as f64 * scale).round() as u32).max(2)).min(eff_primary_h),
        );
        let (tw_p, th_p) = within_envelope
            .then_some(native_primary_dims)
            .unwrap_or(scaled_primary_dims);
        let primary_rect = (
            (eff_primary_w - tw_p) / 2,
            (eff_primary_h - th_p) / 2,
            tw_p,
            th_p,
        );
        let quarter_w = ((member.native_w / 2) & !1).max(2);
        let quarter_h = ((member.native_h / 2) & !1).max(2);
        let native_secondary_dims = (quarter_w.min(eff_sub_w), quarter_h.min(eff_sub_h));
        let scaled_secondary_dims = (
            (((quarter_w as f64 * scale).round() as u32).max(2)).min(eff_sub_w),
            (((quarter_h as f64 * scale).round() as u32).max(2)).min(eff_sub_h),
        );
        let (tw_s, th_s) = within_envelope
            .then_some(native_secondary_dims)
            .unwrap_or(scaled_secondary_dims);
        let sc = sec_index_for_member % facts.sec_cols;
        let sr = sec_index_for_member / facts.sec_cols;
        let cell_x = eff_primary_w + sc * eff_sub_w;
        let cell_y = sr * eff_sub_h;
        let secondary_rect = (
            cell_x + (eff_sub_w - tw_s) / 2,
            cell_y + (eff_sub_h - th_s) / 2,
            tw_s,
            th_s,
        );
        let (x, y, tw, th) = is_primary
            .then_some(primary_rect)
            .unwrap_or(secondary_rect);
        tiles.push([member.pid as u32, member.window_id, x, y, tw, th]);
        slots.push(AtlasSlotNorm {
            pid: member.pid,
            window_id: member.window_id,
            target_id: member.target_id.clone(),
            nx: x as f64 / canvas.0 as f64,
            ny: y as f64 / canvas.1 as f64,
            nw: tw as f64 / canvas.0 as f64,
            nh: th as f64 / canvas.1 as f64,
        });
    }
    Some(AtlasTileLayout { canvas, tiles, slots })
}

fn chip_decide_primary_secondary(
    _cold: &AtlasGeometryColdPolicy,
    facts: AtlasPrimarySecondaryFacts,
) -> Result<Option<AtlasTileLayout>, String> {
    Ok(mux::mux2_lazy(facts.valid, (), |_| Some( compute_primary_secondary(facts)), |_| None).flatten())
}

zterm_chips_typed!(
    pub workspace_atlas_primary_secondary_chips,
    CompositeChip< AtlasGeometryColdPolicy, AtlasPrimarySecondaryRequest, Option<AtlasTileLayout>, >,
    StaticChain::bind_chips(
        "media.atlas.primary_secondary_tiles",
        "atlas_primary_secondary_request",
        "atlas_primary_secondary_layout",
        [
            Chip::new(
                "prepare_primary_secondary_atlas",
                "atlas_primary_secondary_request",
                "atlas_primary_secondary_facts",
                Effect::Pure,
                chip_prepare_primary_secondary,
            ),
            Chip::new(
                "decide_primary_secondary_atlas",
                "atlas_primary_secondary_facts",
                "atlas_primary_secondary_layout",
                Effect::Pure,
                chip_decide_primary_secondary,
            ),
        ],
    )
);

fn chip_prepare_uniform_native(
    cold: &AtlasGeometryColdPolicy,
    request: AtlasUniformNativeRequest,
) -> Result<AtlasUniformFacts, String> {
    let envelope = envelope_rule(cold)?;
    let valid = valid_members(&request.members, request.primary, envelope.max_native_source_axis);
    let candidates = cold
        .uniform_grids
        .iter()
        .find(|rule| rule.member_count == request.members.len())
        .map(|rule| rule.candidates.to_vec())
        .unwrap_or_default();
    Ok(AtlasUniformFacts {
        request,
        candidates,
        envelope,
        valid,
    })
}

fn compute_uniform_native(facts: AtlasUniformFacts) -> Option<AtlasTileLayout> {
    let request = facts.request;
    let envelope = facts.envelope;
    let mut best: Option<(f64, u32, u32, Vec<u32>, Vec<u32>, u32, u32)> = None;
    for &(gcols, grows) in &facts.candidates {
        let mut col_widths = vec![0u32; gcols as usize];
        let mut row_heights = vec![0u32; grows as usize];
        for (idx, member) in request.members.iter().enumerate() {
            let c = (idx as u32 % gcols) as usize;
            let r = (idx as u32 / gcols) as usize;
            let _ = mux::mux2_lazy((r < grows as usize), (), |_| Some( {
                col_widths[c] = col_widths[c].max(even_ceil(member.native_w));
                row_heights[r] = row_heights[r].max(even_ceil(member.native_h));
            }), |_| None);
        }
        let raw_w = col_widths.iter().copied().try_fold(0u32, u32::checked_add)?;
        let raw_h = row_heights.iter().copied().try_fold(0u32, u32::checked_add)?;
        let usable = raw_w > 0 && raw_h > 0;
        let fit_scale = (envelope.max_axis as f64 / raw_w.max(1) as f64)
            .min(envelope.max_axis as f64 / raw_h.max(1) as f64)
            .min((envelope.max_pixels as f64 / (raw_w.max(1) as f64 * raw_h.max(1) as f64)).sqrt())
            .min(1.0);
        let should_update = usable && best.as_ref().is_none_or(|candidate| fit_scale > candidate.0 + 1e-6);
        let _ = mux::mux2_lazy(should_update, (), |_| Some( {
            best = Some((fit_scale, gcols, grows, col_widths.clone(), row_heights.clone(), raw_w, raw_h));
        }), |_| None);
    }
    let (scale, gcols, _grows, col_widths, row_heights, raw_w, raw_h) = best?;
    let within_envelope = raw_w <= envelope.max_axis
        && raw_h <= envelope.max_axis
        && (raw_w as u64).saturating_mul(raw_h as u64) <= envelope.max_pixels;
    let scaled_widths: Vec<u32> = col_widths
        .iter()
        .map(|w| (((*w as f64 * scale).floor() as u32) & !1).max(2))
        .collect();
    let scaled_heights: Vec<u32> = row_heights
        .iter()
        .map(|h| (((*h as f64 * scale).floor() as u32) & !1).max(2))
        .collect();
    let eff_col_widths = within_envelope
        .then_some(col_widths)
        .unwrap_or(scaled_widths);
    let eff_row_heights = within_envelope
        .then_some(row_heights)
        .unwrap_or(scaled_heights);
    let canvas_w = eff_col_widths.iter().copied().try_fold(0u32, u32::checked_add)?;
    let canvas_h = eff_row_heights.iter().copied().try_fold(0u32, u32::checked_add)?;
    i32::try_from(canvas_w).ok()?;
    i32::try_from(canvas_h).ok()?;
    let mut col_offsets = Vec::with_capacity(eff_col_widths.len());
    let mut acc_x = 0u32;
    for &w in &eff_col_widths {
        col_offsets.push(acc_x);
        acc_x += w;
    }
    let mut row_offsets = Vec::with_capacity(eff_row_heights.len());
    let mut acc_y = 0u32;
    for &h in &eff_row_heights {
        row_offsets.push(acc_y);
        acc_y += h;
    }
    let mut tiles = Vec::with_capacity(request.members.len());
    let mut slots = Vec::with_capacity(request.members.len());
    for (idx, member) in request.members.iter().enumerate() {
        let c = (idx as u32 % gcols) as usize;
        let r = (idx as u32 / gcols) as usize;
        let cell_w = eff_col_widths[c];
        let cell_h = eff_row_heights[r];
        let native_dims = (member.native_w, member.native_h);
        let scaled_dims = (
            (((member.native_w as f64 * scale).round() as u32).max(2)).min(cell_w),
            (((member.native_h as f64 * scale).round() as u32).max(2)).min(cell_h),
        );
        let (tw, th) = within_envelope.then_some(native_dims).unwrap_or(scaled_dims);
        let x = col_offsets[c] + (cell_w - tw) / 2;
        let y = row_offsets[r] + (cell_h - th) / 2;
        tiles.push([member.pid as u32, member.window_id, x, y, tw, th]);
        slots.push(AtlasSlotNorm {
            pid: member.pid,
            window_id: member.window_id,
            target_id: member.target_id.clone(),
            nx: x as f64 / canvas_w as f64,
            ny: y as f64 / canvas_h as f64,
            nw: tw as f64 / canvas_w as f64,
            nh: th as f64 / canvas_h as f64,
        });
    }
    Some(AtlasTileLayout {
        canvas: (canvas_w, canvas_h),
        tiles,
        slots,
    })
}

fn chip_decide_uniform_native(
    _cold: &AtlasGeometryColdPolicy,
    facts: AtlasUniformFacts,
) -> Result<Option<AtlasTileLayout>, String> {
    Ok(mux::mux2_lazy(facts.valid, (), |_| Some( compute_uniform_native(facts)), |_| None).flatten())
}

zterm_chips_typed!(
    pub workspace_atlas_uniform_native_chips,
    CompositeChip< AtlasGeometryColdPolicy, AtlasUniformNativeRequest, Option<AtlasTileLayout>, >,
    StaticChain::bind_chips(
        "media.atlas.uniform_native_tiles",
        "atlas_uniform_native_request",
        "atlas_uniform_native_layout",
        [
            Chip::new(
                "prepare_uniform_native_atlas",
                "atlas_uniform_native_request",
                "atlas_uniform_native_facts",
                Effect::Pure,
                chip_prepare_uniform_native,
            ),
            Chip::new(
                "decide_uniform_native_atlas",
                "atlas_uniform_native_facts",
                "atlas_uniform_native_layout",
                Effect::Pure,
                chip_decide_uniform_native,
            ),
        ],
    )
);
