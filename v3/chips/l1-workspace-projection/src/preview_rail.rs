// @chip:circuit-pure
//! Pure proportional preview-rail layout, overscroll gesture rules, reorder math,
//! and clipboard hub filtering/hashing/idempotent sync chips.
//! Zero I/O, zero platform names, zero handwritten branches outside `#[cfg(test)]`.

use crate::workspace_split::eval_ws_flag_decode;
use pipeline_runtime::operators::{
    cmp,
    flag_lut::{FlagRow, ANY, IS, NOT},
    logic, lut, mux,
    ring_dedup::MarkerClass,
    timer::CircuitBreakerConfig,
};
use zterm_v3_l0::idempotent_gate::{classify_idempotent_marker, RetryDlqPolicyTable};

pub const L1_PREVIEW_RAIL_CHIP_ID: &str = "l1.workspace_projection.preview_rail";
pub const PREVIEW_RAIL_LONG_PRESS_MS: u64 = 380;
pub const PREVIEW_RAIL_LONG_PRESS_MOVE_SLOP_PX: f64 = 8.0;
pub const PREVIEW_RAIL_OVERSCROLL_DEADZONE_PX: f64 = 24.0;
pub const PREVIEW_RAIL_OVERSCROLL_ARM_PX: f64 = 64.0;
pub const PREVIEW_RAIL_OVERSCROLL_MAX_PULL_PX: f64 = 96.0;

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RailMode {
    Bottom = 0,
    Top = 1,
    Left = 2,
    Right = 3,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OverscrollEdge {
    None = 0,
    Start = 1,
    End = 2,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClipboardSyncLoopAction {
    IgnoreEmpty = 0,
    IgnoreHubEcho = 1,
    IgnoreDuplicate = 2,
    PublishToHub = 3,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RailModeRule {
    pub mode: RailMode,
    pub rail_fraction: f64,
    pub min_thickness_px: f64,
    pub max_thickness_px: f64,
    pub min_tile_length_px: f64,
    pub max_tile_viewport_ratio: f64,
    pub max_tile_aspect_ratio: f64,
    pub add_tile_length_px: f64,
    pub end_clearance_px: f64,
    pub default_aspect: f64,
}

pub const DEFAULT_RAIL_MODE_RULES: &[RailModeRule] = &[
    RailModeRule {
        mode: RailMode::Bottom,
        rail_fraction: 0.2,
        min_thickness_px: 92.0,
        max_thickness_px: 168.0,
        min_tile_length_px: 64.0,
        max_tile_viewport_ratio: 0.45,
        max_tile_aspect_ratio: 2.2,
        add_tile_length_px: 44.0,
        end_clearance_px: 0.0,
        default_aspect: 1.0,
    },
    RailModeRule {
        mode: RailMode::Top,
        rail_fraction: 0.2,
        min_thickness_px: 92.0,
        max_thickness_px: 168.0,
        min_tile_length_px: 64.0,
        max_tile_viewport_ratio: 0.45,
        max_tile_aspect_ratio: 2.2,
        add_tile_length_px: 44.0,
        end_clearance_px: 0.0,
        default_aspect: 1.0,
    },
    RailModeRule {
        mode: RailMode::Left,
        rail_fraction: 0.22,
        min_thickness_px: 112.0,
        max_thickness_px: 220.0,
        min_tile_length_px: 56.0,
        max_tile_viewport_ratio: 0.45,
        max_tile_aspect_ratio: 1.8,
        add_tile_length_px: 44.0,
        end_clearance_px: 64.0,
        default_aspect: 1.0,
    },
    RailModeRule {
        mode: RailMode::Right,
        rail_fraction: 0.22,
        min_thickness_px: 112.0,
        max_thickness_px: 220.0,
        min_tile_length_px: 56.0,
        max_tile_viewport_ratio: 0.45,
        max_tile_aspect_ratio: 1.8,
        add_tile_length_px: 44.0,
        end_clearance_px: 64.0,
        default_aspect: 1.0,
    },
];

// @table:decisions id=l1_workspace_projection.overscroll_rules hit=unique
// Wire order: [started_at_edge, dominant_primary, at_start, at_end, pulling_positive]
pub const DEFAULT_OVERSCROLL_ROWS: &[FlagRow<u16, 5>] = &[
    FlagRow { when: [NOT, ANY, ANY, ANY, ANY], out: OverscrollEdge::None as u16 },
    FlagRow { when: [IS, NOT, ANY, ANY, ANY], out: OverscrollEdge::None as u16 },
    FlagRow { when: [IS, IS, IS, ANY, IS], out: OverscrollEdge::Start as u16 },
    FlagRow { when: [IS, IS, NOT, ANY, IS], out: OverscrollEdge::None as u16 },
    FlagRow { when: [IS, IS, ANY, IS, NOT], out: OverscrollEdge::End as u16 },
    FlagRow { when: [IS, IS, ANY, NOT, NOT], out: OverscrollEdge::None as u16 },
];

pub const OVERSCROLL_EDGE_LABELS: &[(u16, OverscrollEdge)] = &[
    (OverscrollEdge::None as u16, OverscrollEdge::None),
    (OverscrollEdge::Start as u16, OverscrollEdge::Start),
    (OverscrollEdge::End as u16, OverscrollEdge::End),
];

// @table:decisions id=l1_workspace_projection.clipboard_filter hit=unique
// Wire order: [is_mixed, is_text_only, is_text_entry]
pub const DEFAULT_CLIPBOARD_FILTER_ROWS: &[FlagRow<u16, 3>] = &[
    FlagRow { when: [IS, ANY, ANY], out: 1 },
    FlagRow { when: [NOT, IS, IS], out: 1 },
    FlagRow { when: [NOT, IS, NOT], out: 0 },
    FlagRow { when: [NOT, NOT, IS], out: 0 },
    FlagRow { when: [NOT, NOT, NOT], out: 1 },
];

pub const CLIPBOARD_FILTER_LABELS: &[(u16, bool)] = &[(0, false), (1, true)];

pub const DEFAULT_CLIPBOARD_SYNC_ACTIONS: &[(MarkerClass, ClipboardSyncLoopAction)] = &[
    (MarkerClass::Empty, ClipboardSyncLoopAction::IgnoreEmpty),
    (MarkerClass::Echo, ClipboardSyncLoopAction::IgnoreHubEcho),
    (MarkerClass::Duplicate, ClipboardSyncLoopAction::IgnoreDuplicate),
    (MarkerClass::New, ClipboardSyncLoopAction::PublishToHub),
];

pub const DEFAULT_CLIPBOARD_IDEMPOTENT_POLICY: RetryDlqPolicyTable = RetryDlqPolicyTable {
    breaker: CircuitBreakerConfig {
        failure_threshold: 3,
        success_threshold: 1,
        open_timeout_ms: 1_000,
    },
    ring_capacity: 16,
    max_attempts: 3,
    quarantine_on_duplicate: false,
    reject_empty_marker: true,
};

#[derive(Debug, Clone, Copy)]
pub struct PreviewRailPolicy<'a> {
    pub mode_rules: &'a [RailModeRule],
    pub overscroll_rows: &'a [FlagRow<u16, 5>],
    pub clipboard_filter_rows: &'a [FlagRow<u16, 3>],
    pub clipboard_sync_actions: &'a [(MarkerClass, ClipboardSyncLoopAction)],
    pub clipboard_idempotent: RetryDlqPolicyTable,
}

pub const DEFAULT_PREVIEW_RAIL_POLICY: PreviewRailPolicy<'static> = PreviewRailPolicy {
    mode_rules: DEFAULT_RAIL_MODE_RULES,
    overscroll_rows: DEFAULT_OVERSCROLL_ROWS,
    clipboard_filter_rows: DEFAULT_CLIPBOARD_FILTER_ROWS,
    clipboard_sync_actions: DEFAULT_CLIPBOARD_SYNC_ACTIONS,
    clipboard_idempotent: DEFAULT_CLIPBOARD_IDEMPOTENT_POLICY,
};

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RailRect {
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RailSlotIn {
    pub id: String,
    pub is_active: bool,
    pub source_aspect: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RailItemOut {
    pub id: String,
    pub index: usize,
    pub is_active_slot: bool,
    pub rect: RailRect,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RailMainSlotOut {
    pub id: String,
    pub rect: RailRect,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ProportionalRailReq<'a> {
    pub mode: RailMode,
    pub slots: &'a [RailSlotIn],
    pub stage_width: f64,
    pub stage_height: f64,
    pub show_add_button: bool,
    pub max_slots: usize,
    pub main_pane_ids: &'a [String],
    pub rail_bottom_reserve_px: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ProportionalRailResult {
    pub rail_rect: RailRect,
    pub main_rect: RailRect,
    pub main_slot_rects: Vec<RailMainSlotOut>,
    pub track_width: f64,
    pub track_height: f64,
    pub average_step_px: f64,
    pub scrollable: bool,
    pub items: Vec<RailItemOut>,
    pub add_button_rect: Option<RailRect>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct OverscrollOut {
    pub edge: OverscrollEdge,
    pub pull_px: f64,
    pub armed: bool,
}

pub fn normalize_preview_source_aspect(raw: Option<f64>, fallback: f64) -> f64 {
    raw.filter(|v| logic::and(v.is_finite(), *v > 0.0))
        .map(|v| v.clamp(0.35, 3.2))
        .unwrap_or(fallback)
}

pub fn project_proportional_preview_rail(
    policy: &PreviewRailPolicy<'_>,
    req: ProportionalRailReq<'_>,
) -> Result<ProportionalRailResult, &'static str> {
    let max_slots = mux::mux2(cmp::eq(req.max_slots as u64, 0), 16, req.max_slots);
    let main_idx_opt = req.slots.iter().position(|slot| slot.is_active);
    let valid = logic::and3(
        main_idx_opt.is_some(),
        cmp::ge(req.slots.len() as u64, 2),
        cmp::le(req.slots.len() as u64, max_slots as u64),
    );
    mux::require(valid, "INVALID_PREVIEW_RAIL_SLOTS")?;
    let rule = lut::lookup_unique(policy.mode_rules, |r| r.mode == req.mode)?;
    let width = req.stage_width.max(0.0);
    let height = req.stage_height.max(0.0);
    let safe_reserve = req.rail_bottom_reserve_px.round().max(0.0);
    let rail_stage_h = (height - safe_reserve).max(0.0);
    let gap = 4.0_f64.min(width / 8.0).min(height / 8.0);
    let is_horizontal = logic::or(req.mode == RailMode::Bottom, req.mode == RailMode::Top);
    let axis_span = mux::mux2(is_horizontal, height, width);
    let lo_thickness = rule.min_thickness_px.min(axis_span);
    let hi_thickness = rule.max_thickness_px.min((axis_span * 0.34).max(0.0));
    let rail_thickness = (axis_span * rule.rail_fraction)
        .round()
        .max(lo_thickness)
        .min(hi_thickness);
    let rail_rect = mux::mux2(
        req.mode == RailMode::Left,
        RailRect { left: (width - rail_thickness).max(0.0), top: 0.0, width: rail_thickness, height: rail_stage_h },
        mux::mux2(
            req.mode == RailMode::Right,
            RailRect { left: 0.0, top: 0.0, width: rail_thickness, height: rail_stage_h },
            mux::mux2(
                req.mode == RailMode::Top,
                RailRect { left: 0.0, top: (rail_stage_h - rail_thickness).max(0.0), width, height: rail_thickness },
                RailRect { left: 0.0, top: 0.0, width, height: rail_thickness },
            ),
        ),
    );
    let main_rect = mux::mux2(
        req.mode == RailMode::Left,
        RailRect { left: 0.0, top: 0.0, width: (width - rail_thickness - gap).max(0.0), height },
        mux::mux2(
            req.mode == RailMode::Right,
            RailRect { left: width.min(rail_thickness + gap), top: 0.0, width: (width - rail_thickness - gap).max(0.0), height },
            mux::mux2(
                req.mode == RailMode::Top,
                RailRect { left: 0.0, top: 0.0, width, height: (rail_stage_h - rail_thickness - gap).max(0.0) },
                RailRect { left: 0.0, top: rail_thickness + gap, width, height: (height - rail_thickness - gap).max(0.0) },
            ),
        ),
    );
    let primary_viewport = mux::mux2(is_horizontal, width, rail_stage_h);
    let max_tile_len = rule.min_tile_length_px.max(
        (primary_viewport * rule.max_tile_viewport_ratio)
            .round()
            .min((rail_thickness * rule.max_tile_aspect_ratio).round()),
    );
    let mut cursor = 0.0_f64;
    let items: Vec<RailItemOut> = req
        .slots
        .iter()
        .enumerate()
        .map(|(index, slot)| {
            let aspect = normalize_preview_source_aspect(slot.source_aspect, rule.default_aspect);
            let raw_len = mux::mux2(is_horizontal, rail_thickness * aspect, rail_thickness / aspect);
            let tile_len = raw_len.round().max(rule.min_tile_length_px).min(max_tile_len);
            let rect = mux::mux2(
                is_horizontal,
                RailRect { left: cursor, top: 0.0, width: tile_len, height: rail_thickness },
                RailRect { left: 0.0, top: cursor, width: rail_thickness, height: tile_len },
            );
            cursor += tile_len + gap;
            RailItemOut {
                id: slot.id.clone(),
                index,
                is_active_slot: slot.is_active,
                rect,
            }
        })
        .collect();
    let has_add = logic::and(req.show_add_button, (req.slots.len()) < max_slots);
    let add_button_rect = mux::mux2(
        has_add,
        Some(mux::mux2(
            is_horizontal,
            RailRect { left: cursor, top: 0.0, width: rule.add_tile_length_px, height: rail_thickness },
            RailRect { left: 0.0, top: cursor, width: rail_thickness, height: rule.add_tile_length_px },
        )),
        None,
    );
    let eff_clearance = mux::mux2(safe_reserve > 0.0, 0.0, rule.end_clearance_px);
    let total_cursor = cursor + mux::mux2(has_add, rule.add_tile_length_px + eff_clearance + gap, 0.0);
    let content_span = (total_cursor - gap).max(0.0);
    let scrollable = content_span > primary_viewport + 1.0;
    let track_width = mux::mux2(is_horizontal, width.max(content_span), rail_thickness);
    let track_height = mux::mux2(logic::not(is_horizontal), rail_stage_h.max(content_span), rail_thickness);
    let denom = (items.len() + usize::from(add_button_rect.is_some())).max(1) as f64;
    let average_step_px = mux::mux2(items.is_empty(), 1.0, (content_span / denom).max(1.0));
    let active_id = req.slots[main_idx_opt.unwrap_or(0)].id.clone();
    let dedup_main: Vec<String> = req
        .main_pane_ids
        .iter()
        .enumerate()
        .filter(|(idx, id)| {
            let first_seen = req.main_pane_ids.iter().position(|other| other == *id) == Some(*idx);
            let exists = req.slots.iter().any(|slot| slot.id == **id);
            logic::and(first_seen, exists)
        })
        .map(|(_, id)| id.clone())
        .collect();
    let resolved_main = mux::mux2_owned(dedup_main.is_empty(), vec![active_id], dedup_main);
    let main_count = resolved_main.len().max(1);
    let slot_w = mux::mux2(
        main_count > 1,
        ((main_rect.width - ((main_count - 1) as f64 * gap).max(0.0)) / main_count as f64).max(0.0),
        main_rect.width,
    );
    let main_slot_rects = resolved_main
        .into_iter()
        .enumerate()
        .map(|(idx, id)| RailMainSlotOut {
            id,
            rect: RailRect {
                left: main_rect.left + idx as f64 * (slot_w + gap),
                top: main_rect.top,
                width: slot_w,
                height: main_rect.height,
            },
        })
        .collect();
    Ok(ProportionalRailResult {
        rail_rect,
        main_rect,
        main_slot_rects,
        track_width,
        track_height,
        average_step_px,
        scrollable,
        items,
        add_button_rect,
    })
}

pub fn resolve_preview_rail_overscroll(
    policy: &PreviewRailPolicy<'_>,
    at_start: bool,
    at_end: bool,
    started_at_edge: bool,
    delta_primary_px: f64,
    delta_cross_px: f64,
) -> Result<OverscrollOut, &'static str> {
    let abs_primary = delta_primary_px.abs();
    let abs_cross = delta_cross_px.abs();
    let dominant_primary = logic::and(
        abs_primary > PREVIEW_RAIL_OVERSCROLL_DEADZONE_PX,
        abs_primary >= abs_cross * 1.6,
    );
    let pulling_positive = delta_primary_px > 0.0;
    let edge = eval_ws_flag_decode(
        policy.overscroll_rows,
        [started_at_edge, dominant_primary, at_start, at_end, pulling_positive],
        OVERSCROLL_EDGE_LABELS,
        OverscrollEdge::None,
    )?;
    let raw_pull = PREVIEW_RAIL_OVERSCROLL_MAX_PULL_PX
        .min((abs_primary - PREVIEW_RAIL_OVERSCROLL_DEADZONE_PX).max(0.0) * 0.42);
    let active = edge != OverscrollEdge::None;
    Ok(OverscrollOut {
        edge,
        pull_px: mux::mux2(active, raw_pull, 0.0),
        armed: logic::and(active, raw_pull >= PREVIEW_RAIL_OVERSCROLL_ARM_PX),
    })
}

pub fn resolve_preview_rail_reorder_target(
    item_count: usize,
    step_px: f64,
    pointer_track_offset_px: f64,
    from_index: usize,
) -> usize {
    let max_idx = item_count.saturating_sub(1);
    let fallback = from_index.min(max_idx);
    let passthrough = logic::or3(item_count <= 1, step_px <= 0.0, logic::not(pointer_track_offset_px.is_finite()));
    let computed = (pointer_track_offset_px / step_px.max(1e-9)).floor().max(0.0) as usize;
    mux::mux2(passthrough, fallback, computed.min(max_idx))
}

pub fn reorder_ids_by_id(items: &[String], from_id: &str, to_id: &str) -> Vec<String> {
    let from_opt = items.iter().position(|id| id == from_id);
    let to_opt = items.iter().position(|id| id == to_id);
    let can_move = logic::and3(
        from_id != to_id,
        from_opt.is_some(),
        to_opt.is_some(),
    );
    let mut next = items.to_vec();
    let moved = can_move.then(|| next.remove(from_opt.unwrap_or(0)));
    let _inserted = moved
        .map(|val| next.insert(to_opt.unwrap_or(0).min(next.len()), val))
        .is_some();
    mux::mux2_owned(can_move, next, items.to_vec())
}

pub fn clipboard_filter_include(
    policy: &PreviewRailPolicy<'_>,
    filter_mode: &str,
    entry_kind: &str,
) -> Result<bool, &'static str> {
    let is_mixed = filter_mode == "mixed-chronological";
    let is_text_only = filter_mode == "text-only";
    let is_text_entry = entry_kind == "text";
    eval_ws_flag_decode(
        policy.clipboard_filter_rows,
        [is_mixed, is_text_only, is_text_entry],
        CLIPBOARD_FILTER_LABELS,
        true,
    )
}

pub fn compute_clipboard_content_hash(
    entry_kind: &str,
    text: &str,
    image_png_base64: &str,
) -> String {
    let raw = mux::mux2(entry_kind == "text", text, image_png_base64);
    let len = raw.encode_utf16().count();
    let hash = raw.encode_utf16().fold(0xcbf2_9ce4_8422_2325u64, |acc, unit| {
        (acc ^ u64::from(unit)).wrapping_mul(0x0000_0100_0000_01b3u64)
    });
    mux::mux2_owned(
        raw.is_empty(),
        String::new(),
        format!("{entry_kind}:{len}:{hash:x}"),
    )
}

pub fn decide_clipboard_idempotent_sync(
    policy: &PreviewRailPolicy<'_>,
    content_hash: &str,
    last_applied_from_hub_hash: Option<&str>,
    last_synced_hash: Option<&str>,
) -> Result<ClipboardSyncLoopAction, &'static str> {
    let (marker, _) = classify_idempotent_marker(
        &policy.clipboard_idempotent,
        content_hash,
        last_applied_from_hub_hash,
        last_synced_hash,
    )?;
    lut::map_key_or(
        policy.clipboard_sync_actions,
        &marker,
        ClipboardSyncLoopAction::PublishToHub,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rail_layout_handles_small_floating_and_pip_viewports_without_panic() {
        let slots = vec![
            RailSlotIn { id: "s1".to_owned(), is_active: true, source_aspect: Some(1.6) },
            RailSlotIn { id: "s2".to_owned(), is_active: false, source_aspect: Some(0.75) },
        ];
        for (w, h) in [(0.0, 0.0), (160.0, 240.0), (200.0, 300.0), (280.0, 500.0), (320.0, 200.0)] {
            for mode in [RailMode::Bottom, RailMode::Top, RailMode::Left, RailMode::Right] {
                let res = project_proportional_preview_rail(
                    &DEFAULT_PREVIEW_RAIL_POLICY,
                    ProportionalRailReq {
                        mode,
                        slots: &slots,
                        stage_width: w,
                        stage_height: h,
                        show_add_button: true,
                        max_slots: 16,
                        main_pane_ids: &[],
                        rail_bottom_reserve_px: 0.0,
                    },
                )
                .unwrap();
                assert!(res.rail_rect.width.is_finite() && res.rail_rect.width >= 0.0);
                assert!(res.rail_rect.height.is_finite() && res.rail_rect.height >= 0.0);
                assert!(res.main_rect.width.is_finite() && res.main_rect.width >= 0.0);
                assert!(res.main_rect.height.is_finite() && res.main_rect.height >= 0.0);
                for item in &res.items {
                    assert!(item.rect.width.is_finite() && item.rect.width >= 0.0);
                    assert!(item.rect.height.is_finite() && item.rect.height >= 0.0);
                }
            }
        }
    }

    #[test]
    fn rail_layout_overscroll_and_reorder() {
        let slots = vec![
            RailSlotIn { id: "s1".to_owned(), is_active: true, source_aspect: Some(1.5) },
            RailSlotIn { id: "s2".to_owned(), is_active: false, source_aspect: Some(1.0) },
        ];
        let res = project_proportional_preview_rail(
            &DEFAULT_PREVIEW_RAIL_POLICY,
            ProportionalRailReq {
                mode: RailMode::Bottom,
                slots: &slots,
                stage_width: 400.0,
                stage_height: 800.0,
                show_add_button: true,
                max_slots: 16,
                main_pane_ids: &[],
                rail_bottom_reserve_px: 0.0,
            },
        )
        .unwrap();
        assert_eq!(res.items.len(), 2);
        assert!(res.add_button_rect.is_some());
        assert_eq!(res.main_slot_rects.len(), 1);

        let pull = resolve_preview_rail_overscroll(&DEFAULT_PREVIEW_RAIL_POLICY, true, false, true, 200.0, 10.0).unwrap();
        assert_eq!((pull.edge, pull.armed), (OverscrollEdge::Start, true));
        assert_eq!(resolve_preview_rail_reorder_target(4, 100.0, 250.0, 0), 2);
        assert_eq!(
            reorder_ids_by_id(&["a".to_owned(), "b".to_owned(), "c".to_owned()], "a", "c"),
            vec!["b", "c", "a"]
        );
    }

    #[test]
    fn clipboard_filter_hash_idempotent_sync_and_table_swap() {
        let pol = &DEFAULT_PREVIEW_RAIL_POLICY;
        assert_eq!(clipboard_filter_include(pol, "text-only", "text"), Ok(true));
        assert_eq!(clipboard_filter_include(pol, "text-only", "image"), Ok(false));
        assert_eq!(clipboard_filter_include(pol, "images-only", "image"), Ok(true));
        assert_eq!(compute_clipboard_content_hash("text", "", ""), "");
        let h = compute_clipboard_content_hash("text", "hi", "");
        assert!(h.starts_with("text:2:"));
        assert_eq!(
            decide_clipboard_idempotent_sync(pol, " ", None, None),
            Ok(ClipboardSyncLoopAction::IgnoreEmpty)
        );
        assert_eq!(
            decide_clipboard_idempotent_sync(pol, "abc", Some("abc"), None),
            Ok(ClipboardSyncLoopAction::IgnoreHubEcho)
        );
        assert_eq!(
            decide_clipboard_idempotent_sync(pol, "abc", None, Some("abc")),
            Ok(ClipboardSyncLoopAction::IgnoreDuplicate)
        );
        assert_eq!(
            decide_clipboard_idempotent_sync(pol, "xyz", Some("abc"), Some("def")),
            Ok(ClipboardSyncLoopAction::PublishToHub)
        );

        // Table-swap: invert clipboard filter rows
        const INVERT_FILTER: &[FlagRow<u16, 3>] = &[FlagRow { when: [ANY, ANY, ANY], out: 0 }];
        let alt_pol = PreviewRailPolicy {
            clipboard_filter_rows: INVERT_FILTER,
            ..*pol
        };
        assert_eq!(clipboard_filter_include(&alt_pol, "mixed-chronological", "text"), Ok(false));
    }
}
