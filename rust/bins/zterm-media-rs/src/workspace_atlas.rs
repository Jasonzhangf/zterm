use crate::encoder_pool::ActiveStagedSlot;
use zterm_protocol::{RemoteWindowTiledLayout, RemoteWindowTiledSlot};

// Isolated from desktop crop keys and legacy multi-window keys (-2 through -10).
pub(crate) const ATLAS_PID: i32 = -11;

use appsdk_table_engine::find_rule;

// (container, column, row). Container identity is independent of the focused
// window, the user's physical desktop cell and the client's preview direction.
const CELLS: &[(u8, u32, u32)] = &[(1, 0, 0), (2, 1, 0), (3, 0, 1), (4, 1, 1)];
const GROUP_SIZES: &[usize] = &[2, 3, 4];
const EXCLUDED_BUNDLES: &[&str] = &[
    "com.googlecode.iterm2",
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
            cfg!(target_os = "macos"),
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
        side: u32,
    ) -> Option<RemoteWindowTiledLayout> {
        let rows = catalog["windows"].as_array()?;
        for source in sources {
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
        }
        self.project(sources, side)
    }

    pub(crate) fn numbers(&self) -> Vec<u8> {
        self.0.iter().map(|(cell, _)| cell.0).collect()
    }

    pub(crate) fn key(&self) -> (i32, u32) {
        let mut h: u32 = 2166136261;
        for ((number, _, _), (pid, wid, _)) in &self.0 {
            for value in [*number as u32, *pid as u32, *wid] {
                h = (h ^ value).wrapping_mul(16777619);
            }
        }
        (ATLAS_PID, h | 0x8000_0000)
    }

    fn project(&self, sources: &[ActiveStagedSlot], side: u32) -> Option<RemoteWindowTiledLayout> {
        if sources.len() != self.0.len() || side < 4 || side % 4 != 0 {
            return None;
        }
        let mut slots = Vec::new();
        let cell = side / 2;
        for ((_, col, row), (pid, wid, id)) in &self.0 {
            let source = find_rule(sources, |s| {
                s.anchor && s.pid == *pid && s.window_id == *wid && s.target_id == *id
            })
            .ok()??;
            if !source.x.is_finite()
                || !source.y.is_finite()
                || !source.w.is_finite()
                || !source.h.is_finite()
                || source.w <= 0.
                || source.h <= 0.
            {
                return None;
            }
            let scale = cell as f64 / source.w.max(source.h);
            let width = (source.w * scale).round() as u32 & !1;
            let height = (source.h * scale).round() as u32 & !1;
            if width == 0 || height == 0 {
                return None;
            }
            let norm = |n: u32| n as f64 / side as f64;
            slots.push(RemoteWindowTiledSlot {
                pid: source.pid,
                window_id: source.window_id,
                target_id: source.target_id.clone(),
                nx: norm(col * cell + (cell - width) / 2),
                ny: norm(row * cell + (cell - height) / 2),
                nw: norm(width),
                nh: norm(height),
            });
        }
        Some(RemoteWindowTiledLayout {
            cols: 2,
            rows: 2,
            slots,
            mask_rects: vec![],
        })
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn pixels(layout: &RemoteWindowTiledLayout, side: u32) -> Vec<[u32; 6]> {
    let pixel = |v: f64| (v * side as f64).round() as u32;
    layout
        .slots
        .iter()
        .map(|s| {
            [
                s.pid as u32,
                s.window_id,
                pixel(s.nx),
                pixel(s.ny),
                pixel(s.nw),
                pixel(s.nh),
            ]
        })
        .collect()
}

pub(crate) fn local_point(slot: &RemoteWindowTiledSlot, x: f64, y: f64) -> Option<(f64, f64)> {
    let x = (x - slot.nx) / slot.nw;
    let y = (y - slot.ny) / slot.nh;
    ((0.0..1.0).contains(&x) && (0.0..1.0).contains(&y)).then_some((x, y))
}

#[cfg(all(test, target_os = "macos"))]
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
    fn project(slots: &[ActiveStagedSlot]) -> Option<RemoteWindowTiledLayout> {
        synthetic_plan(slots)?.project(slots, 1024)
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
            let layout = plan.project(&sources, 1024).unwrap();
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
            assert!(plan.project(&sources, 1024).is_none());
        }
        let targets = [
            (1, 1, "app-window:1:1".into()),
            (4, 4, "app-window:4:4".into()),
        ];
        for numbers in [&[1u8, 1][..], &[0, 4], &[1, 5], &[4], &[]] {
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
            let layout = plan.confirm(&catalog, &sources, 1080).unwrap();
            assert_eq!(
                pixels(&layout, 1080),
                [
                    [84, 27, 54, 0, 432, 540],
                    [71, 16, 594, 0, 432, 540],
                    [92, 31, 54, 540, 432, 540],
                    [71, 12, 594, 540, 432, 540],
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
        let mut catalog = crate::with_virtual_display_target(serde_json::json!({"windows":
            sources.iter().map(|s| serde_json::json!({"pid":s.pid,"windowId":s.window_id.to_string(),
                "appBundleId":"test.app","frame":{"x":s.x,"y":s.y,"width":s.w,"height":s.h}})).collect::<Vec<_>>()
        }));
        assert!(plan.confirm(&catalog, &sources, 1024).is_some());
        for (key, value) in [
            ("pid", serde_json::json!(9)),
            ("workspaceAtlas", serde_json::json!(false)),
            (
                "frame",
                serde_json::json!({"x":101,"y":150,"width":600,"height":750}),
            ),
        ] {
            let mut changed = catalog.clone();
            changed["windows"][1][key] = value;
            assert!(plan.confirm(&changed, &sources, 1024).is_none());
        }
        catalog["windows"].as_array_mut().unwrap().remove(1);
        assert!(plan.confirm(&catalog, &sources, 1024).is_none());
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
            {"pid":7,"windowId":"12","appBundleId":"test.app"},
            {"pid":9,"windowId":"13","appBundleId":"com.googlecode.iterm2","workspaceAtlas":true}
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
    fn refuses_observed_windows_and_does_not_route_margin_clicks() {
        let mut sources = [source(2), source(1), source(3)];
        let layout = synthetic_plan(&sources)
            .unwrap()
            .project(&sources, 1080)
            .unwrap();
        let slot = &layout.slots[0];
        assert_eq!(slot.pid, 1);
        assert!(local_point(slot, 0., 0.25).is_none());
        assert!(local_point(slot, 0.75, 0.25).is_none());
        assert!(local_point(slot, f64::NAN, 0.25).is_none());
        #[cfg(target_os = "macos")]
        assert_eq!(pixels(&layout, 1080)[0], [1, 1, 54, 0, 432, 540]);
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
        assert!(project(&[source(1), source(2), source(3), source(4), source(5)]).is_none());
    }
}
