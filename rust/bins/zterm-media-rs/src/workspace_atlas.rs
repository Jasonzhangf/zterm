use crate::encoder_pool::ActiveStagedSlot;
use zterm_protocol::{RemoteWindowTiledLayout, RemoteWindowTiledSlot};

// Isolated from desktop crop keys and legacy multi-window keys (-2 through -10).
pub(crate) const ATLAS_PID: i32 = -11;
pub(crate) const HOST_WORKSPACE_ATLAS_AVAILABLE: bool = cfg!(any(target_os = "macos", target_os = "windows"));

use appsdk_table_engine::find_rule;

// (container, column, row). Container identity is independent of the focused
// window, the user's physical desktop cell and the client's preview direction.
const CELLS: &[(u8, u32, u32)] = &[
    (1, 0, 0),
    (2, 1, 0),
    (3, 0, 1),
    (4, 1, 1),
    (5, 2, 0),
    (6, 2, 1),
    (7, 3, 0),
    (8, 3, 1),
];
const GROUP_SIZES: &[usize] = &[2, 3, 4, 5, 6, 7, 8];
const MAX_ATLAS_AXIS: u32 = 4096;
const MAX_ATLAS_PIXELS: u64 = 4096 * 2304;

// @table:decisions object=DesktopStage module=workspace_atlas
const ATLAS_GRID_RULES: &[(u8, u8, u32, u32)] = &[
    (1, 4, 2, 2),
    (5, 6, 3, 2),
    (7, 8, 4, 2),
];

#[derive(Clone, Copy, PartialEq, Eq)]
enum AtlasCanvasFitPolicy {
    NativeExact,
    DownscaleTo4kEnvelope,
}

// @table:decisions object=DesktopStage module=workspace_atlas
const ATLAS_CANVAS_FIT_RULES: &[(bool, AtlasCanvasFitPolicy)] = &[
    (true, AtlasCanvasFitPolicy::NativeExact),
    (false, AtlasCanvasFitPolicy::DownscaleTo4kEnvelope),
];
const EXCLUDED_BUNDLES: &[&str] = &[
    "com.zterm.desktop",
    "com.zterm.virtual-display",
];

#[derive(Clone, Copy)]
struct CatalogGrant {
    stage: bool,
    pid: bool,
    window: bool,
    excluded: bool,
    capture: bool,
}
const CATALOG_GRANTS: &[CatalogGrant] = &[CatalogGrant {
    stage: true,
    pid: true,
    window: true,
    excluded: false,
    capture: true,
}];

pub(crate) fn catalog_grant(row: &serde_json::Value, stage: bool) -> bool {
    match grant_with_rules(row, stage, CATALOG_GRANTS) {
        Ok(capture) => capture,
        Err(reason) => {
            tracing::error!(reason, "workspace catalog rule conflict");
            false
        }
    }
}

fn grant_with_rules(
    row: &serde_json::Value,
    stage: bool,
    rules: &[CatalogGrant],
) -> Result<bool, &'static str> {
    let Some(bundle) = row["appBundleId"].as_str() else {
        return Ok(false);
    };
    let excluded = find_rule(EXCLUDED_BUNDLES, |id| *id == bundle)?.is_some();
    let pid = row["pid"].as_i64().is_some_and(|pid| pid > 0);
    let window = row["windowId"]
        .as_str()
        .and_then(|id| id.parse::<u32>().ok())
        .is_some_and(|id| id > 0);
    Ok(find_rule(rules, |r| {
        (stage, pid, window, excluded) == (r.stage, r.pid, r.window, r.excluded)
    })?
    .is_some_and(|r| r.capture))
}

type Window = (i32, u32, String);
pub(crate) struct Plan(Vec<((u8, u32, u32), Window)>);

pub(crate) struct Atlas {
    pub canvas: (u32, u32),
    pub tiles: Vec<[u32; 6]>,
    pub layout: RemoteWindowTiledLayout,
}

// Exact member grants, independent of the client-supplied capability booleans.
// (macOS, identity matches, unique window, unique cell, capture, fixed cells).
const MEMBER_GRANTS: &[(bool, bool, bool, bool, bool, bool)] =
    &[(true, true, true, true, true, true)];

/// The catalog is freshly enumerated and annotated by the host, never from the peer.
pub(crate) fn prepare(
    catalog: &serde_json::Value,
    primary: &Window,
    targets: &[Window],
    numbers: &[u8],
) -> Option<Plan> {
    let rows = catalog["windows"].as_array()?;
    find_rule(GROUP_SIZES, |n| *n == targets.len() && *n == numbers.len()).ok()??;
    find_rule(targets, |t| t == primary).ok()??;
    let mut members = Vec::with_capacity(targets.len());
    for (i, (pid, wid, id)) in targets.iter().enumerate() {
        let key = wid.to_string();
        let row = find_rule(rows, |row| row["pid"] == *pid && row["windowId"] == key).ok()??;
        let cell = find_rule(CELLS, |cell| cell.0 == numbers[i]).ok()??;
        let facts = (
            HOST_WORKSPACE_ATLAS_AVAILABLE,
            *id == format!("app-window:{pid}:{wid}"),
            !targets[..i].iter().any(|(_, other, _)| other == wid),
            !numbers[..i].contains(&numbers[i]),
            row["workspaceAtlas"] == true,
            row["workspaceAtlasSlots"] == true,
        );
        find_rule(MEMBER_GRANTS, |grant| *grant == facts).ok()??;
        members.push((*cell, targets[i].clone()));
    }
    members.sort_by_key(|(cell, _)| cell.0);
    Some(Plan(members))
}

impl Plan {
    /// The system may move a window while another selected window is being
    /// restored. Only a fresh exact match may reach the native capture boundary.
    pub(crate) fn confirm(
        &self,
        catalog: &serde_json::Value,
        sources: &[ActiveStagedSlot],
    ) -> Option<Atlas> {
        if sources.len() != self.0.len() {
            return None;
        }
        let rows = catalog["windows"].as_array()?;
        let mut members = Vec::with_capacity(sources.len());
        for ((_, col, row_index), (pid, window_id, id)) in &self.0 {
            let source = find_rule(sources, |s| {
                s.anchor && s.pid == *pid && s.window_id == *window_id && s.target_id == *id
            })
            .ok()??;
            let wid = source.window_id.to_string();
            let row =
                find_rule(rows, |r| r["pid"] == source.pid && r["windowId"] == wid).ok()??;
            let frame = &row["frame"];
            let facts = (
                row["workspaceAtlas"] == true,
                row["workspaceAtlasSlots"] == true,
                (frame["x"].as_f64()? - source.x).abs() <= 1.,
                (frame["y"].as_f64()? - source.y).abs() <= 1.,
                (frame["width"].as_f64()? - source.w).abs() <= 1.,
                (frame["height"].as_f64()? - source.h).abs() <= 1.,
            );
            const CONFIRMED: &[(bool, bool, bool, bool, bool, bool)] =
                &[(true, true, true, true, true, true)];
            find_rule(CONFIRMED, |row| *row == facts).ok()??;
            let width = u32::try_from(row["sourcePixelWidth"].as_u64()?).ok()?;
            let height = u32::try_from(row["sourcePixelHeight"].as_u64()?).ok()?;
            if width == 0 || height == 0 || source.w <= 0. || source.h <= 0. {
                return None;
            }
            members.push((source, *col, *row_index, width, height));
        }
        // CGWindow frames are in points. Use the native per-display pixel sizes
        // after placement, clamping total canvas into the 4K hardware encoder
        // envelope (max axis 4096, max pixels 4096*2304) and keeping both
        // canvas dimensions even. VideoToolbox takes signed 32-bit dimensions.
        let max_slot = self.0.iter().map(|(cell, _)| cell.0).max()?;
        let &(.., cols, rows) = find_rule(ATLAS_GRID_RULES, |r| max_slot >= r.0 && max_slot <= r.1)
            .ok()??;
        let cell_w = members.iter().map(|m| m.3).max()?;
        let cell_h = members.iter().map(|m| m.4).max()?;
        let base_cell_w = if cols % 2 == 1 && cell_w % 2 == 1 {
            cell_w.checked_add(1)?
        } else {
            cell_w
        };
        let base_cell_h = cell_h;
        let raw_w = i32::try_from(cols.checked_mul(base_cell_w)?).ok()? as u32;
        let raw_h = i32::try_from(rows.checked_mul(base_cell_h)?).ok()? as u32;
        let within_envelope = raw_w <= MAX_ATLAS_AXIS
            && raw_h <= MAX_ATLAS_AXIS
            && (raw_w as u64).saturating_mul(raw_h as u64) <= MAX_ATLAS_PIXELS;
        let fit_policy = find_rule(ATLAS_CANVAS_FIT_RULES, |r| r.0 == within_envelope)
            .ok()??
            .1;
        let (scale, eff_cell_w, eff_cell_h) = match fit_policy {
            AtlasCanvasFitPolicy::NativeExact => (1.0f64, base_cell_w, base_cell_h),
            AtlasCanvasFitPolicy::DownscaleTo4kEnvelope => {
                let s = (MAX_ATLAS_AXIS as f64 / raw_w as f64)
                    .min(MAX_ATLAS_AXIS as f64 / raw_h as f64)
                    .min((MAX_ATLAS_PIXELS as f64 / (raw_w as f64 * raw_h as f64)).sqrt());
                let cw = (((base_cell_w as f64 * s).floor() as u32) & !1).max(2);
                let ch = (((base_cell_h as f64 * s).floor() as u32) & !1).max(2);
                (s, cw, ch)
            }
        };
        let axis = |grid_n: u32, cell_len: u32| {
            i32::try_from(grid_n.checked_mul(cell_len)?).ok().map(|v| v as u32)
        };
        let canvas = (axis(cols, eff_cell_w)?, axis(rows, eff_cell_h)?);
        let mut slots = Vec::with_capacity(members.len());
        let mut tiles = Vec::with_capacity(members.len());
        for (source, col, row, width, height) in members {
            let (tw, th) = if fit_policy == AtlasCanvasFitPolicy::NativeExact {
                (width, height)
            } else {
                (
                    (((width as f64 * scale).round() as u32).max(2)).min(eff_cell_w),
                    (((height as f64 * scale).round() as u32).max(2)).min(eff_cell_h),
                )
            };
            let x = col * eff_cell_w + (eff_cell_w - tw) / 2;
            let y = row * eff_cell_h + (eff_cell_h - th) / 2;
            tiles.push([source.pid as u32, source.window_id, x, y, tw, th]);
            slots.push(RemoteWindowTiledSlot {
                pid: source.pid,
                window_id: source.window_id,
                target_id: source.target_id.clone(),
                nx: x as f64 / canvas.0 as f64,
                ny: y as f64 / canvas.1 as f64,
                nw: tw as f64 / canvas.0 as f64,
                nh: th as f64 / canvas.1 as f64,
            });
        }
        Some(Atlas {
            canvas,
            tiles,
            layout: RemoteWindowTiledLayout {
                cols: cols as usize,
                rows: rows as usize,
                slots,
                mask_rects: vec![],
            },
        })
    }

    pub(crate) fn numbers(&self) -> Vec<u8> {
        self.0.iter().map(|(cell, _)| cell.0).collect()
    }

    pub(crate) fn key(&self) -> (i32, u32) {
        let mut members: Vec<(i32, u32)> = self
            .0
            .iter()
            .map(|(_, (pid, wid, _))| (*pid, *wid))
            .collect();
        members.sort_unstable();
        let mut h: u32 = 2166136261;
        for (pid, wid) in members {
            for value in [pid as u32, wid] {
                h = (h ^ value).wrapping_mul(16777619);
            }
        }
        (ATLAS_PID, h | 0x8000_0000)
    }
}

pub(crate) fn local_point(slot: &RemoteWindowTiledSlot, x: f64, y: f64) -> Option<(f64, f64)> {
    let x = (x - slot.nx) / slot.nw;
    let y = (y - slot.ny) / slot.nh;
    ((0.0..1.0).contains(&x) && (0.0..1.0).contains(&y)).then_some((x, y))
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
mod tests {
    use super::*;
    fn synthetic_plan(slots: &[ActiveStagedSlot]) -> Option<Plan> {
        let catalog = crate::with_virtual_display_target(serde_json::json!({"windows":
            slots.iter().map(|s| serde_json::json!({"pid":s.pid,"windowId":s.window_id.to_string(),"appBundleId":"test.app"})).collect::<Vec<_>>()
        }));
        let targets: Vec<_> = slots
            .iter()
            .map(|s| (s.pid, s.window_id, s.target_id.clone()))
            .collect();
        let numbers: Vec<_> = slots.iter().map(|s| s.window_id as u8).collect();
        prepare(&catalog, targets.first()?, &targets, &numbers)
    }
    fn readback(slots: &[ActiveStagedSlot]) -> serde_json::Value {
        crate::with_virtual_display_target(serde_json::json!({"windows":
            slots.iter().map(|s| serde_json::json!({"pid":s.pid,"windowId":s.window_id.to_string(),
                "appBundleId":"test.app","frame":{"x":s.x,"y":s.y,"width":s.w,"height":s.h},
                "sourcePixelWidth":s.w as u32,"sourcePixelHeight":s.h as u32})).collect::<Vec<_>>()
        }))
    }
    fn project(slots: &[ActiveStagedSlot]) -> Option<RemoteWindowTiledLayout> {
        Some(
            synthetic_plan(slots)?
                .confirm(&readback(slots), slots)?
                .layout,
        )
    }
    fn source(n: i32) -> ActiveStagedSlot {
        ActiveStagedSlot {
            anchor: true,
            pid: n,
            window_id: n as u32,
            target_id: format!("app-window:{n}:{n}"),
            x: n as f64 * 700.,
            y: 150.,
            w: 600.,
            h: 750.,
        }
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn all_sparse_layouts_use_the_declared_cell_and_only_confirmed_exact_sources() {
        let catalog = crate::with_virtual_display_target(serde_json::json!({"windows":
            (1..=4).map(|n| serde_json::json!({"pid":n,"windowId":n.to_string(),"appBundleId":"test.app"})).collect::<Vec<_>>()
        }));
        for mask in 0u8..16 {
            let numbers: Vec<u8> = (1..=4)
                .filter(|n| mask & (1 << (n - 1)) != 0)
                .rev()
                .collect();
            let mut sources: Vec<_> = numbers.iter().map(|&n| source(5 - n as i32)).collect();
            let targets: Vec<_> = sources
                .iter()
                .map(|s| (s.pid, s.window_id, s.target_id.clone()))
                .collect();
            let primary = targets.first().cloned().unwrap_or_default();
            let plan = prepare(&catalog, &primary, &targets, &numbers);
            if numbers.len() < 2 {
                assert!(plan.is_none());
                continue;
            }
            let plan = plan.unwrap();
            sources.reverse();
            let catalog = readback(&sources);
            let layout = plan.confirm(&catalog, &sources).unwrap().layout;
            assert_eq!(
                plan.numbers(),
                numbers.iter().rev().copied().collect::<Vec<_>>()
            );
            for (tile, n) in layout.slots.iter().zip(plan.numbers()) {
                assert_eq!(tile.pid, 5 - n as i32);
                assert_eq!(tile.nx + tile.nw / 2., if n % 2 == 1 { 0.25 } else { 0.75 });
                assert_eq!(tile.ny + tile.nh / 2., if n <= 2 { 0.25 } else { 0.75 });
            }
            sources.pop();
            assert!(plan.confirm(&catalog, &sources).is_none());
        }
        let targets = [
            (1, 1, "app-window:1:1".into()),
            (4, 4, "app-window:4:4".into()),
        ];
        for numbers in [&[1u8, 1][..], &[0, 4], &[1, 9], &[4], &[]] {
            assert!(prepare(&catalog, &targets[0], &targets, numbers).is_none());
        }
    }

    #[test]
    fn browser_and_app_focus_share_one_encoder_key_and_exact_capture_cells() {
        let windows = [
            (71, 12, "com.google.Chrome"),
            (71, 16, "com.google.Chrome"),
            (84, 27, "com.openai.chat"),
            (92, 31, "com.apple.Safari"),
        ];
        let sources = windows.map(|(pid, window_id, _)| ActiveStagedSlot {
            pid,
            window_id,
            target_id: format!("app-window:{pid}:{window_id}"),
            ..source(window_id as i32)
        });
        let catalog = crate::with_virtual_display_target(serde_json::json!({"windows":
            sources.iter().zip(windows).map(|(s, (_, _, bundle))| serde_json::json!({
                "pid":s.pid, "windowId":s.window_id.to_string(), "appBundleId":bundle,
                "sourcePixelWidth":1200,"sourcePixelHeight":1500,
                "frame":{"x":s.x,"y":s.y,"width":s.w,"height":s.h}
            })).collect::<Vec<_>>()
        }));
        let mut targets = sources
            .each_ref()
            .map(|s| (s.pid, s.window_id, s.target_id.clone()));
        let mut numbers = [4, 2, 1, 3];
        let key = prepare(&catalog, &targets[0], &targets, &numbers)
            .unwrap()
            .key();
        for _ in 0..4 {
            targets.rotate_left(1);
            numbers.rotate_left(1);
            let plan = prepare(&catalog, &targets[0], &targets, &numbers).unwrap();
            assert_eq!(plan.key(), key);
            let atlas = plan.confirm(&catalog, &sources).unwrap();
            assert_eq!(atlas.canvas, (2400, 3000));
            assert_eq!(
                atlas.tiles,
                [
                    [84, 27, 0, 0, 1200, 1500],
                    [71, 16, 1200, 0, 1200, 1500],
                    [92, 31, 0, 1500, 1200, 1500],
                    [71, 12, 1200, 1500, 1200, 1500],
                ]
            );
        }
        targets[0].2 = "host-browser:71:12".into();
        assert!(prepare(&catalog, &targets[0], &targets, &numbers).is_none());
    }

    #[test]
    fn readback_refuses_moved_lost_and_revoked_sources_before_encoding() {
        let sources = [source(1), source(4)];
        let plan = synthetic_plan(&sources).unwrap();
        let mut catalog = readback(&sources);
        assert!(plan.confirm(&catalog, &sources).is_some());
        for (key, value) in [
            ("sourcePixelWidth", serde_json::Value::Null),
            ("sourcePixelWidth", serde_json::json!(0)),
            ("sourcePixelHeight", serde_json::json!(1u32 << 30)),
            ("sourcePixelWidth", serde_json::json!(u32::MAX)),
            ("pid", serde_json::json!(9)),
            ("workspaceAtlas", serde_json::json!(false)),
            (
                "frame",
                serde_json::json!({"x":101,"y":150,"width":600,"height":750}),
            ),
        ] {
            let mut changed = catalog.clone();
            changed["windows"][1][key] = value;
            assert!(plan.confirm(&changed, &sources).is_none());
        }
        catalog["windows"].as_array_mut().unwrap().remove(1);
        assert!(plan.confirm(&catalog, &sources).is_none());
    }

    #[test]
    fn conflicting_catalog_grants_refuse_before_authorizing_a_member() {
        let row = serde_json::json!({"pid":7,"windowId":"11","appBundleId":"test.app"});
        let allow = CATALOG_GRANTS[0];
        let deny = CatalogGrant {
            capture: false,
            ..allow
        };
        assert_eq!(grant_with_rules(&row, true, &[allow]), Ok(true));
        assert_eq!(grant_with_rules(&row, true, &[deny]), Ok(false));
        assert!(grant_with_rules(&row, true, &[allow, deny]).is_err());
        assert_eq!(grant_with_rules(&row, false, &[allow]), Ok(false));
    }

    #[test]
    fn same_app_windows_keep_independent_cells_and_focus_across_a_b_a() {
        let a = source(1);
        let b = ActiveStagedSlot {
            pid: 1,
            target_id: "app-window:1:2".into(),
            ..source(2)
        };
        let pair = [b.clone(), a.clone()];
        let layout = project(&pair).unwrap();
        assert_eq!(project(&[a.clone(), b.clone()]).unwrap(), layout);
        let mixed = project(&[source(4), a.clone(), b.clone(), source(3)]).unwrap();
        for selected in [&a, &b, &a] {
            let focused = mixed
                .slots
                .iter()
                .find(|slot| {
                    slot.pid == selected.pid
                        && slot.window_id == selected.window_id
                        && slot.target_id == selected.target_id
                })
                .unwrap();
            let x = focused.nx + focused.nw / 2.;
            let y = focused.ny + focused.nh / 2.;
            assert!(local_point(focused, x, y).is_some());
            assert!(mixed
                .slots
                .iter()
                .filter(|s| s.pid == 1 && s.window_id != selected.window_id)
                .all(|other| local_point(other, x, y).is_none()));
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn current_host_catalog_grants_only_exact_windows_before_staging() {
        let catalog = crate::with_virtual_display_target(serde_json::json!({"windows":[
            {"pid":7,"windowId":"11","appBundleId":"test.app"},
            {"pid":7,"windowId":"12","appBundleId":"com.googlecode.iterm2"},
            {"pid":9,"windowId":"13","appBundleId":"com.zterm.desktop","workspaceAtlas":true}
        ]}));
        let target = |pid, wid| (pid, wid, format!("app-window:{pid}:{wid}"));
        let a = target(7, 11);
        let b = target(7, 12);
        assert!(prepare(&catalog, &a, &[b.clone(), a.clone()], &[1, 4]).is_some());
        assert!(prepare(&catalog, &b, &[b.clone(), a.clone()], &[1, 4]).is_some());
        for invalid in [
            a.clone(),
            target(8, 12),
            target(9, 13),
            target(7, 14),
            (7, 12, a.2.clone()),
        ] {
            assert!(prepare(&catalog, &a, &[a.clone(), invalid], &[1, 4]).is_none());
        }
        assert!(prepare(&catalog, &target(7, 14), &[a, b], &[1, 4]).is_none());
    }

    #[test]
    fn mixed_scales_preserve_odd_edges_and_reject_margin_clicks_and_observers() {
        let mut sources = [source(2), source(1), source(3)];
        sources[1].w = 601.;
        sources[1].h = 751.;
        let mut catalog = readback(&sources);
        catalog["windows"][0]["sourcePixelWidth"] = serde_json::json!(1200);
        catalog["windows"][0]["sourcePixelHeight"] = serde_json::json!(1500);
        let atlas = synthetic_plan(&sources)
            .unwrap()
            .confirm(&catalog, &sources)
            .unwrap();
        let slot = &atlas.layout.slots[0];
        assert_eq!(slot.pid, 1);
        assert!(local_point(slot, 0., 0.25).is_none());
        assert!(local_point(slot, 0.75, 0.25).is_none());
        assert!(local_point(slot, f64::NAN, 0.25).is_none());
        assert_eq!(atlas.canvas, (2400, 3000));
        assert_eq!(atlas.tiles[0], [1, 1, 299, 374, 601, 751]);
        let (x, y) = local_point(slot, 899.5 / 2400., 1124.5 / 3000.).unwrap();
        assert!((x * 601. - 600.5).abs() < 1e-8 && (y * 751. - 750.5).abs() < 1e-8);
        assert!(local_point(slot, 900.5 / 2400., 1125.5 / 3000.).is_none());
        sources[0].anchor = false;
        assert!(project(&sources).is_none());
    }

    #[test]
    fn atlas_maps_only_selected_windows_to_four_cells_and_inverts_clicks() {
        let mut sources = vec![source(4), source(3), source(2), source(1)];
        sources[1].w = 1500.;
        let layout = project(&sources).unwrap();
        assert_eq!((layout.cols, layout.rows), (2, 2));
        assert_eq!(layout.slots.len(), 4);
        for (index, slot) in layout.slots.iter().enumerate() {
            assert_eq!(slot.pid, index as i32 + 1);
            assert_eq!(
                slot.nx + slot.nw / 2.,
                if index % 2 == 0 { 0.25 } else { 0.75 }
            );
            assert_eq!(slot.ny + slot.nh / 2., if index < 2 { 0.25 } else { 0.75 });
            assert!(slot.nw <= 0.5 && slot.nh <= 0.5);
            let (x, y) = local_point(slot, slot.nx + slot.nw / 2., slot.ny + slot.nh / 2.).unwrap();
            assert!((x - 0.5).abs() < 1e-8 && (y - 0.5).abs() < 1e-8);
            assert!(local_point(slot, 1.2, 1.2).is_none());
        }
        sources.reverse();
        assert_eq!(project(&sources).unwrap(), layout);
        assert_eq!(project(&sources[..2]).unwrap().slots.len(), 2);
        sources[3] = source(1);
        assert!(project(&sources).is_none());
        assert!(project(&sources[..1]).is_none());
        assert!(project(&[source(1), source(2), source(3), source(4), source(5), source(6), source(7), source(8), source(9)]).is_none());
    }

    #[test]
    fn extends_rectangular_atlas_to_5_6_and_8_windows_within_4k_encoder_envelope() {
        let five = [source(1), source(2), source(3), source(4), source(5)];
        let five_layout = project(&five).unwrap();
        assert_eq!((five_layout.cols, five_layout.rows), (3, 2));
        assert_eq!(five_layout.slots.len(), 5);
        assert_eq!(five_layout.slots[4].pid, 5);
        let (fx, fy) = local_point(&five_layout.slots[4], five_layout.slots[4].nx + five_layout.slots[4].nw / 2., five_layout.slots[4].ny + five_layout.slots[4].nh / 2.).unwrap();
        assert!((fx - 0.5).abs() < 1e-8 && (fy - 0.5).abs() < 1e-8);

        let six = [source(1), source(2), source(3), source(4), source(5), source(6)];
        let six_layout = project(&six).unwrap();
        assert_eq!((six_layout.cols, six_layout.rows), (3, 2));
        assert_eq!(six_layout.slots.len(), 6);

        let eight = [source(1), source(2), source(3), source(4), source(5), source(6), source(7), source(8)];
        let eight_layout = project(&eight).unwrap();
        assert_eq!((eight_layout.cols, eight_layout.rows), (4, 2));
        assert_eq!(eight_layout.slots.len(), 8);

        // Odd pixel width in 3-column layout produces even canvas dimensions.
        let mut odd_five = five.clone();
        odd_five[0].w = 601.;
        let odd_atlas = synthetic_plan(&odd_five).unwrap().confirm(&readback(&odd_five), &odd_five).unwrap();
        assert_eq!(odd_atlas.canvas.0 % 2, 0);
        assert_eq!(odd_atlas.canvas.1 % 2, 0);

        // Large Retina windows in 5-slot (3x2) and 8-slot (4x2) clamp safely within 4K encoder envelope.
        for count in [5, 8] {
            let retina: Vec<_> = (1..=count).map(|n| ActiveStagedSlot { w: 1800., h: 1500., ..source(n) }).collect();
            let atlas = synthetic_plan(&retina).unwrap().confirm(&readback(&retina), &retina).unwrap();
            assert_eq!(atlas.canvas.0 % 2, 0);
            assert_eq!(atlas.canvas.1 % 2, 0);
            assert!(atlas.canvas.0 <= MAX_ATLAS_AXIS);
            assert!(atlas.canvas.1 <= MAX_ATLAS_AXIS);
            assert!((atlas.canvas.0 as u64) * (atlas.canvas.1 as u64) <= MAX_ATLAS_PIXELS);
            assert_eq!(atlas.tiles.len(), count as usize);
        }
    }

    #[test]
    fn same_window_set_produces_identical_encoder_key_regardless_of_slot_numbers() {
        let slots = [source(1), source(2), source(3)];
        let catalog = readback(&slots);
        let targets: Vec<_> = slots
            .iter()
            .map(|s| (s.pid, s.window_id, s.target_id.clone()))
            .collect();
        let mac_plan = prepare(&catalog, &targets[0], &targets, &[1, 2, 3]).unwrap();
        let phone_plan = prepare(&catalog, &targets[1], &[targets[2].clone(), targets[0].clone(), targets[1].clone()], &[4, 1, 2]).unwrap();
        assert_eq!(mac_plan.key(), phone_plan.key());
    }
}
