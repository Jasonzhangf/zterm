use crate::encoder_pool::ActiveStagedSlot;
use pipeline_runtime::ontology::CompositeChip;
use zterm_protocol::{RemoteWindowTiledLayout, RemoteWindowTiledSlot};

// Isolated from desktop crop keys and legacy multi-window keys (-2 through -10).
pub(crate) const ATLAS_PID: i32 = -11;
pub(crate) const HOST_WORKSPACE_ATLAS_AVAILABLE: bool = cfg!(any(target_os = "macos", target_os = "windows"));

use appsdk_table_engine::find_rule;

// (container, column, row). Container identity is independent of the focused
// window, the user's physical desktop cell and the client's preview direction.
// Supports 2..=9 windows packed into rectangular Workspace Atlas grids.
const CELLS: &[(u8, u32, u32)] = &[
    (1, 0, 0),
    (2, 1, 0),
    (3, 0, 1),
    (4, 1, 1),
    (5, 2, 0),
    (6, 2, 1),
    (7, 0, 2),
    (8, 1, 2),
    (9, 2, 2),
];
const GROUP_SIZES: &[usize] = &[2, 3, 4, 5, 6, 7, 8, 9];
use crate::workspace_atlas_chips::{MAX_ATLAS_AXIS, MAX_ATLAS_PIXELS};

pub(crate) use crate::workspace_atlas_policy::*;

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
pub(crate) struct Plan {
    primary: (i32, u32),
    members: Vec<((u8, u32, u32), Window)>,
}

/// Immutable per-encoder metadata needed to promote any secondary window(s) back
/// to full native primary resolution without restarting capture or WebRTC.
#[derive(Clone, Debug)]
pub(crate) struct AtlasMeta {
    /// Ordered in `plan.numbers()` / client slot order: (pid, window_id, target_id, native_w, native_h).
    pub members: Vec<(i32, u32, String, u32, u32)>,
    pub cols: u32,
    pub rows: u32,
    /// Legacy single primary field kept synchronized with `primaries[0]`.
    pub primary: (i32, u32),
    /// Ordered unique active primary keys (`1..=3` in `PrimaryPlusQuarter`).
    pub primaries: Vec<(i32, u32)>,
    pub mode: AtlasPackingMode,
    pub secondary_fps_divisor: u32,
    pub policy_override: AtlasPolicyOverride,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct AtlasStartOptions {
    pub primary_target_ids: Vec<String>,
    pub policy_override: AtlasPolicyOverride,
}

fn host_default_atlas_policy_override_cell() -> &'static std::sync::atomic::AtomicU8 {
    static CELL: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(0);
    &CELL
}

pub(crate) fn host_default_atlas_policy_override() -> AtlasPolicyOverride {
    let raw = host_default_atlas_policy_override_cell().load(std::sync::atomic::Ordering::Relaxed);
    [
        AtlasPolicyOverride::Auto,
        AtlasPolicyOverride::UniformNative,
        AtlasPolicyOverride::MultiPrimaryQuarter,
    ]
    .get(raw as usize)
    .copied()
    .unwrap_or(AtlasPolicyOverride::Auto)
}

pub(crate) fn set_host_default_atlas_policy_override(next: AtlasPolicyOverride) {
    host_default_atlas_policy_override_cell()
        .store(next as u8, std::sync::atomic::Ordering::Relaxed);
}

pub(crate) fn set_all_subscribers_atlas_policy_override(next: AtlasPolicyOverride) {
    let _ = subscriber_atlas_registry().lock().map(|mut guard| {
        guard.values_mut().for_each(|entry| {
            entry.policy_override = next;
        });
    });
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct SubscriberAtlasIntent {
    pub epoch: u64,
    pub primary_target_ids: Vec<String>,
    pub primary_keys: Vec<(i32, u32)>,
    pub policy_override: AtlasPolicyOverride,
    pub network_class: AtlasRouteClass,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct AggregatedAtlasSubscribers {
    pub has_any: bool,
    pub effective_override: AtlasPolicyOverride,
    pub effective_route_class: AtlasRouteClass,
    pub union_primaries: Vec<(i32, u32)>,
    pub union_primary_target_ids: Vec<String>,
}

fn subscriber_atlas_registry(
) -> &'static std::sync::Mutex<std::collections::HashMap<String, SubscriberAtlasIntent>> {
    static REGISTRY: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<String, SubscriberAtlasIntent>>,
    > = std::sync::OnceLock::new();
    REGISTRY.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

pub(crate) fn parse_app_window_key(target_id: &str) -> Option<(i32, u32)> {
    let mut parts = target_id.trim().split(':');
    let is_app_win = parts.next()? == "app-window";
    let pid = parts.next()?.parse::<i32>().ok()?;
    let wid = parts.next()?.parse::<u32>().ok()?;
    let valid = is_app_win && parts.next().is_none() && pid > 0 && wid > 0;
    valid.then_some((pid, wid))
}

pub(crate) fn dedupe_target_ids(raw: &[String]) -> Vec<String> {
    raw.iter().fold(Vec::new(), |mut acc, item| {
        let trimmed = item.trim();
        let should_push = !trimmed.is_empty() && !acc.iter().any(|existing| existing == trimmed);
        let _ = pipeline_runtime::operators::mux::mux2_lazy(
            should_push,
            (),
            |_| Some(acc.push(trimmed.to_string())),
            |_| None,
        );
        acc
    })
}

pub(crate) fn resolve_primary_keys_from_target_ids(
    members: &[(i32, u32, String)],
    primary_target_ids: &[String],
    fallback_primary: (i32, u32),
) -> Vec<(i32, u32)> {
    let resolved = dedupe_target_ids(primary_target_ids).into_iter().fold(
        Vec::<(i32, u32)>::new(),
        |mut acc, tid| {
            let matched = members
                .iter()
                .find(|m| m.2 == tid)
                .map(|m| (m.0, m.1))
                .or_else(|| {
                    parse_app_window_key(&tid)
                        .filter(|k| members.iter().any(|m| (m.0, m.1) == *k))
                });
            let _ = matched.map(|key| {
                let unique = !acc.contains(&key);
                pipeline_runtime::operators::mux::mux2_lazy(
                    unique,
                    (),
                    |_| Some(acc.push(key)),
                    |_| None,
                )
            });
            acc
        },
    );
    let fallback_valid = members.iter().any(|m| (m.0, m.1) == fallback_primary);
    let fallback = fallback_valid
        .then_some(vec![fallback_primary])
        .unwrap_or_else(|| members.first().map(|m| vec![(m.0, m.1)]).unwrap_or_default());
    pipeline_runtime::operators::mux::mux2_lazy(resolved.is_empty(), (), |_| fallback, |_| resolved)
}

pub(crate) fn upsert_subscriber_atlas_intent(stream_id: &str, intent: SubscriberAtlasIntent) {
    let _ = subscriber_atlas_registry().lock().map(|mut guard| {
        guard.insert(stream_id.to_string(), intent);
    });
}

pub(crate) fn update_subscriber_atlas_network_class(
    stream_id: &str,
    epoch: u64,
    network_class: AtlasRouteClass,
) {
    let _ = subscriber_atlas_registry().lock().map(|mut guard| {
        let _ = guard
            .get_mut(stream_id)
            .filter(|entry| entry.epoch == epoch)
            .map(|entry| entry.network_class = network_class);
    });
}

pub(crate) fn update_subscriber_atlas_focus_and_override(
    stream_id: &str,
    epoch: u64,
    primary_target_ids: Vec<String>,
    primary_keys: Vec<(i32, u32)>,
    policy_override: Option<AtlasPolicyOverride>,
) {
    let _ = subscriber_atlas_registry().lock().map(|mut guard| {
        let _ = guard
            .get_mut(stream_id)
            .filter(|entry| entry.epoch == epoch)
            .map(|entry| {
                entry.primary_target_ids = primary_target_ids;
                entry.primary_keys = primary_keys;
                let _ = policy_override.map(|ov| entry.policy_override = ov);
            });
    });
}

pub(crate) fn remove_subscriber_atlas_intent(stream_id: &str, epoch: u64) {
    let _ = subscriber_atlas_registry().lock().map(|mut guard| {
        let should_remove = guard
            .get(stream_id)
            .is_some_and(|entry| entry.epoch == epoch);
        let _ = pipeline_runtime::operators::mux::mux2_lazy(
            should_remove,
            (),
            |_| guard.remove(stream_id),
            |_| None,
        );
    });
}

pub(crate) fn get_subscriber_atlas_intent(stream_id: &str) -> Option<SubscriberAtlasIntent> {
    subscriber_atlas_registry()
        .lock()
        .ok()
        .and_then(|guard| guard.get(stream_id).cloned())
}

/// Aggregates active unpaused subscribers' primary sets, explicit overrides,
/// and route classes into one deterministic encoder-level snapshot.
///
/// Route isolation invariant: if ANY active unpaused subscriber is on `LanDirect`,
/// the shared Atlas packing route resolves to `LanDirect` (`UniformNative` under `auto`)
/// so a concurrent WAN phone never downgrades a LAN tablet's crispness.
pub(crate) fn aggregate_atlas_subscribers(
    subscribers: &[(String, (i32, u32), AtlasRouteClass, bool)],
    members: &[(i32, u32, String, u32, u32)],
) -> AggregatedAtlasSubscribers {
    let registry = subscriber_atlas_registry().lock().ok();
    let mut out = AggregatedAtlasSubscribers {
        has_any: false,
        effective_override: host_default_atlas_policy_override(),
        effective_route_class: AtlasRouteClass::WanRelay,
        union_primaries: Vec::new(),
        union_primary_target_ids: Vec::new(),
    };
    let mut any_lan = false;
    subscribers.iter().for_each(|(sid, fallback_focus, route_class, video_paused)| {
        out.has_any = true;
        let active_unpaused = !*video_paused;
        let _ = pipeline_runtime::operators::mux::mux2_lazy(
            active_unpaused,
            (),
            |_| {
                any_lan |= *route_class == AtlasRouteClass::LanDirect;
                let intent = registry.as_ref().and_then(|g| g.get(sid));
                let _ = intent.map(|it| {
                    out.effective_override = out
                        .effective_override
                        .merge_subscriber_override(it.policy_override);
                });
                let keys: Vec<(i32, u32)> = intent
                    .filter(|it| !it.primary_keys.is_empty())
                    .map(|it| {
                        it.primary_keys
                            .iter()
                            .copied()
                            .filter(|k| members.iter().any(|m| (m.0, m.1) == *k))
                            .collect::<Vec<_>>()
                    })
                    .filter(|ks| !ks.is_empty())
                    .unwrap_or_else(|| vec![*fallback_focus]);
                keys.into_iter().for_each(|key| {
                    let member_match = members.iter().find(|m| (m.0, m.1) == key);
                    let _ = member_match.map(|m| {
                        let is_new = !out.union_primaries.contains(&key);
                        pipeline_runtime::operators::mux::mux2_lazy(
                            is_new,
                            (),
                            |_| {
                                out.union_primaries.push(key);
                                out.union_primary_target_ids.push(m.2.clone());
                            },
                            |_| (),
                        )
                    });
                });
            },
            |_| (),
        );
    });
    out.effective_route_class = AtlasRouteClass::from_is_lan_direct(any_lan);
    out
}

/// Splits host windows beyond `MAX_ATLAS_GROUP_MEMBERS` (9) into sequential
/// bounded groups, preserving the first 9 windows in the primary group.
pub(crate) fn split_atlas_groups_with_overflow(members: &[Window]) -> Vec<Vec<Window>> {
    members
        .chunks(MAX_ATLAS_GROUP_MEMBERS)
        .map(|chunk| chunk.to_vec())
        .collect()
}

pub(crate) struct Atlas {
    pub canvas: (u32, u32),
    pub tiles: Vec<[u32; 6]>,
    pub layout: RemoteWindowTiledLayout,
    pub meta: AtlasMeta,
}

fn atlas_from_layout(
    members: &[(i32, u32, String, u32, u32)],
    primaries: &[(i32, u32)],
    cols: u32,
    rows: u32,
    mode: AtlasPackingMode,
    secondary_fps_divisor: u32,
    layout_data: crate::workspace_atlas_chips::AtlasTileLayout,
) -> Atlas {
    let slots = layout_data
        .slots
        .into_iter()
        .map(|slot| RemoteWindowTiledSlot {
            pid: slot.pid,
            window_id: slot.window_id,
            target_id: slot.target_id,
            nx: slot.nx,
            ny: slot.ny,
            nw: slot.nw,
            nh: slot.nh,
        })
        .collect();
    let primary_key = primaries
        .first()
        .copied()
        .or_else(|| members.first().map(|m| (m.0, m.1)))
        .unwrap_or((0, 0));
    let eff_fps_divisor = pipeline_runtime::operators::mux::mux2(
        mode == AtlasPackingMode::PrimaryPlusQuarter && secondary_fps_divisor > 0,
        secondary_fps_divisor,
        1,
    );
    Atlas {
        canvas: layout_data.canvas,
        tiles: layout_data.tiles,
        layout: RemoteWindowTiledLayout {
            cols: cols as usize,
            rows: rows as usize,
            slots,
            mask_rects: vec![],
        },
        meta: AtlasMeta {
            members: members.to_vec(),
            cols,
            rows,
            primary: primary_key,
            primaries: primaries.to_vec(),
            mode,
            secondary_fps_divisor: eff_fps_divisor,
            policy_override: AtlasPolicyOverride::Auto,
        },
    }
}

/// Thin shell over `media.atlas.primary_secondary_tiles` supporting `K ∈ {1,2,3}`
/// primaries and `2..=9` total members.
pub(crate) fn compute_multi_primary_secondary_tiles(
    members: &[(i32, u32, String, u32, u32)],
    primary_keys: &[(i32, u32)],
    cols: u32,
    rows: u32,
    secondary_fps_divisor: u32,
) -> Option<Atlas> {
    use crate::workspace_atlas_chips::{
        workspace_atlas_primary_secondary_chips, AtlasMemberInput, AtlasPrimarySecondaryRequest,
        DEFAULT_ATLAS_GEOMETRY_COLD_POLICY,
    };
    let primary_key = primary_keys.first().copied()?;
    let request = AtlasPrimarySecondaryRequest {
        members: members
            .iter()
            .map(|member| AtlasMemberInput {
                pid: member.0,
                window_id: member.1,
                target_id: member.2.clone(),
                native_w: member.3,
                native_h: member.4,
            })
            .collect(),
        primary: primary_key,
        primaries: primary_keys.to_vec(),
        secondary_fps_divisor,
        cols,
        rows,
    };
    let layout_data = workspace_atlas_primary_secondary_chips()
        .run(&DEFAULT_ATLAS_GEOMETRY_COLD_POLICY, request)
        .expect("workspace_atlas_primary_secondary_chips")?;
    Some(atlas_from_layout(
        members,
        primary_keys,
        cols,
        rows,
        AtlasPackingMode::PrimaryPlusQuarter,
        secondary_fps_divisor,
        layout_data,
    ))
}

/// Thin shell over `media.atlas.primary_secondary_tiles`: forwards members and
/// single primary selection to the pure Rust chip circuit and projects the tile layout.
pub(crate) fn compute_primary_secondary_tiles(
    members: &[(i32, u32, String, u32, u32)],
    primary_key: (i32, u32),
    cols: u32,
    rows: u32,
) -> Option<Atlas> {
    compute_multi_primary_secondary_tiles(
        members,
        &[primary_key],
        cols,
        rows,
        DEFAULT_SECONDARY_FPS_DIVISOR,
    )
}

/// Thin shell over `media.atlas.uniform_native_tiles`: forwards members to the
/// pure Rust chip circuit and projects the uniform native tile layout.
pub(crate) fn compute_uniform_native_tiles(
    members: &[(i32, u32, String, u32, u32)],
    primary_key: (i32, u32),
    cols: u32,
    rows: u32,
) -> Option<Atlas> {
    use crate::workspace_atlas_chips::{
        workspace_atlas_uniform_native_chips, AtlasMemberInput, AtlasUniformNativeRequest,
        DEFAULT_ATLAS_GEOMETRY_COLD_POLICY,
    };
    let request = AtlasUniformNativeRequest {
        members: members
            .iter()
            .map(|member| AtlasMemberInput {
                pid: member.0,
                window_id: member.1,
                target_id: member.2.clone(),
                native_w: member.3,
                native_h: member.4,
            })
            .collect(),
        primary: primary_key,
        cols,
        rows,
    };
    let layout_data = workspace_atlas_uniform_native_chips()
        .run(&DEFAULT_ATLAS_GEOMETRY_COLD_POLICY, request)
        .expect("workspace_atlas_uniform_native_chips")?;
    Some(atlas_from_layout(
        members,
        &[primary_key],
        cols,
        rows,
        AtlasPackingMode::UniformNative,
        1,
        layout_data,
    ))
}

pub(crate) fn compute_atlas_tiles_for_primaries(
    members: &[(i32, u32, String, u32, u32)],
    primary_keys: &[(i32, u32)],
    cols: u32,
    rows: u32,
    mode: AtlasPackingMode,
    secondary_fps_divisor: u32,
) -> Option<Atlas> {
    let fallback_key = primary_keys
        .first()
        .copied()
        .or_else(|| members.first().map(|m| (m.0, m.1)))?;
    let use_uniform = mode == AtlasPackingMode::UniformNative
        || primary_keys.is_empty()
        || primary_keys.len() > MAX_MULTI_PRIMARY_COUNT;
    pipeline_runtime::operators::mux::mux2_lazy(
        use_uniform,
        (),
        |_| compute_uniform_native_tiles(members, fallback_key, cols, rows),
        |_| compute_multi_primary_secondary_tiles(members, primary_keys, cols, rows, secondary_fps_divisor),
    )
}

pub(crate) fn compute_atlas_tiles(
    members: &[(i32, u32, String, u32, u32)],
    primary_key: (i32, u32),
    cols: u32,
    rows: u32,
    mode: AtlasPackingMode,
) -> Option<Atlas> {
    compute_atlas_tiles_for_primaries(
        members,
        &[primary_key],
        cols,
        rows,
        mode,
        DEFAULT_SECONDARY_FPS_DIVISOR,
    )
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
    Some(Plan {
        primary: (primary.0, primary.1),
        members,
    })
}

/// Builds a host-supported group suggestion (`primary` + up to 8 valid distinct
/// windows from `targets`, max 9 total) when a requested combination conflicts
/// with host limits or contains stale/disallowed windows.
pub(crate) fn build_supported_group_suggestion(
    catalog: &serde_json::Value,
    primary: &Window,
    targets: &[Window],
) -> Option<Vec<(i32, u32, String, String)>> {
    if !HOST_WORKSPACE_ATLAS_AVAILABLE {
        return None;
    }
    let rows = catalog["windows"].as_array()?;
    let mut members: Vec<(i32, u32, String, String)> = Vec::with_capacity(MAX_ATLAS_GROUP_MEMBERS);
    let mut seen_wids: std::collections::HashSet<u32> = std::collections::HashSet::new();
    let ordered = std::iter::once(primary).chain(targets.iter());
    for (pid, wid, id) in ordered {
        if members.len() >= MAX_ATLAS_GROUP_MEMBERS {
            break;
        }
        if !seen_wids.insert(*wid) {
            continue;
        }
        let wid_str = wid.to_string();
        let Some(row) = rows
            .iter()
            .find(|r| r["pid"] == *pid && r["windowId"] == wid_str)
        else {
            continue;
        };
        if row["workspaceAtlas"] != true || row["workspaceAtlasSlots"] != true {
            continue;
        }
        let expected_id = format!("app-window:{pid}:{wid}");
        let canonical_id = if id == &expected_id {
            id.clone()
        } else {
            expected_id
        };
        let title = crate::lookup_catalog_window_title(Some(rows), *pid, *wid, &canonical_id);
        members.push((*pid, *wid, canonical_id, title));
    }
    (members.len() >= 2).then_some(members)
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PersistedSharedGroupMember {
    pub target_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app_bundle_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PersistedSharedGroup {
    pub members: Vec<PersistedSharedGroupMember>,
    pub updated_at_ms: u64,
}

pub(crate) fn shared_group_store_path() -> Option<std::path::PathBuf> {
    let home = std::env::var_os("HOME")?;
    Some(std::path::PathBuf::from(home).join(".zterm").join("shared-app-group.json"))
}

pub(crate) fn save_persisted_shared_group(
    path: &std::path::Path,
    catalog_windows: Option<&[serde_json::Value]>,
    windows: &[(i32, u32, String)],
) -> std::io::Result<()> {
    if !(2..=MAX_ATLAS_GROUP_MEMBERS).contains(&windows.len()) {
        return Ok(());
    }
    let members: Vec<PersistedSharedGroupMember> = windows
        .iter()
        .map(|(pid, wid, tid)| {
            let wid_str = wid.to_string();
            let row = catalog_windows.and_then(|rows| {
                rows.iter().find(|r| {
                    r.get("pid").and_then(serde_json::Value::as_i64) == Some(*pid as i64)
                        && r.get("windowId").and_then(serde_json::Value::as_str) == Some(wid_str.as_str())
                })
            });
            let app_bundle_id = row
                .and_then(|r| r.get("appBundleId").and_then(serde_json::Value::as_str))
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let owner_name = row
                .and_then(|r| r.get("ownerName").and_then(serde_json::Value::as_str))
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let title = row
                .and_then(|r| r.get("title").and_then(serde_json::Value::as_str))
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            PersistedSharedGroupMember {
                target_id: tid.clone(),
                app_bundle_id,
                owner_name,
                title,
            }
        })
        .collect();
    let updated_at_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let payload = PersistedSharedGroup { members, updated_at_ms };
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("json.tmp");
    let bytes = serde_json::to_vec_pretty(&payload)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
    std::fs::write(&tmp, bytes)?;
    std::fs::rename(tmp, path)?;
    Ok(())
}

pub(crate) fn load_persisted_shared_group(path: &std::path::Path) -> Option<PersistedSharedGroup> {
    let raw = std::fs::read(path).ok()?;
    let parsed: PersistedSharedGroup = serde_json::from_slice(&raw).ok()?;
    if parsed.members.len() < 2 {
        return None;
    }
    Some(parsed)
}

pub(crate) fn resolve_persisted_shared_group_against_catalog(
    saved: &PersistedSharedGroup,
    catalog_windows: &[serde_json::Value],
) -> Option<serde_json::Value> {
    let mut matched: Vec<(i32, u32, String, String)> = Vec::with_capacity(MAX_ATLAS_GROUP_MEMBERS);
    let mut seen_wids = std::collections::HashSet::<u32>::new();
    let eligible = |row: &&serde_json::Value| -> bool {
        row["workspaceAtlas"] == true && row["workspaceAtlasSlots"] == true
    };
    let row_identity = |row: &serde_json::Value| -> Option<(i32, u32, String, String)> {
        let pid = i32::try_from(row.get("pid")?.as_i64()?).ok()?;
        let wid = row.get("windowId")?.as_str()?.parse::<u32>().ok()?;
        if pid <= 0 || wid == 0 {
            return None;
        }
        let target_id = format!("app-window:{pid}:{wid}");
        let title = crate::lookup_catalog_window_title(Some(catalog_windows), pid, wid, &target_id);
        Some((pid, wid, target_id, title))
    };

    for member in &saved.members {
        if matched.len() >= MAX_ATLAS_GROUP_MEMBERS {
            break;
        }
        let exact = catalog_windows.iter().filter(eligible).find(|row| {
            row_identity(row).is_some_and(|(_, wid, tid, _)| !seen_wids.contains(&wid) && tid == member.target_id)
        });
        let by_bundle = exact.or_else(|| {
            let bundle = member.app_bundle_id.as_deref().map(str::trim).filter(|s| !s.is_empty())?;
            catalog_windows.iter().filter(eligible).find(|row| {
                row.get("appBundleId").and_then(serde_json::Value::as_str).is_some_and(|b| b.eq_ignore_ascii_case(bundle))
                    && row_identity(row).is_some_and(|(_, wid, _, _)| !seen_wids.contains(&wid))
            })
        });
        let by_owner = by_bundle.or_else(|| {
            let owner = member.owner_name.as_deref().map(str::trim).filter(|s| !s.is_empty())?;
            catalog_windows.iter().filter(eligible).find(|row| {
                row.get("ownerName").and_then(serde_json::Value::as_str).is_some_and(|o| o.eq_ignore_ascii_case(owner))
                    && row_identity(row).is_some_and(|(_, wid, _, _)| !seen_wids.contains(&wid))
            })
        });
        let Some(row) = by_owner else {
            continue;
        };
        if let Some((pid, wid, tid, title)) = row_identity(row) {
            if seen_wids.insert(wid) {
                matched.push((pid, wid, tid, title));
            }
        }
    }
    if matched.len() < 2 {
        return None;
    }
    let mut hash: u32 = 2166136261;
    for (p, w, _, _) in &matched {
        hash = (hash ^ (*p as u32)).wrapping_mul(16777619);
        hash = (hash ^ *w).wrapping_mul(16777619);
    }
    let members_json: Vec<serde_json::Value> = matched
        .iter()
        .map(|(p, w, tid, title)| {
            serde_json::json!({
                "targetId": tid,
                "pid": *p,
                "windowId": w.to_string(),
                "title": title,
            })
        })
        .collect();
    Some(serde_json::json!({
        "groupId": format!("saved-app-group:{hash:08x}"),
        "kind": "app-group",
        "title": format!("上次共享组合 ({} 个窗口)", matched.len()),
        "subscriberCount": 0,
        "streamIds": [],
        "width": 0,
        "height": 0,
        "fps": 0,
        "bitrateBps": 0,
        "suggested": true,
        "members": members_json,
    }))
}

impl Plan {
    /// The system may move a window while another selected window is being
    /// restored. Only a fresh exact match may reach the native capture boundary.
    pub(crate) fn confirm(
        &self,
        catalog: &serde_json::Value,
        sources: &[ActiveStagedSlot],
    ) -> Option<Atlas> {
        self.confirm_with_mode(catalog, sources, AtlasPackingMode::PrimaryPlusQuarter)
    }

    pub(crate) fn confirm_with_mode(
        &self,
        catalog: &serde_json::Value,
        sources: &[ActiveStagedSlot],
        mode: AtlasPackingMode,
    ) -> Option<Atlas> {
        self.confirm_with_mode_and_primaries(
            catalog,
            sources,
            mode,
            &[self.primary],
            DEFAULT_SECONDARY_FPS_DIVISOR,
        )
    }

    pub(crate) fn confirm_with_mode_and_primaries(
        &self,
        catalog: &serde_json::Value,
        sources: &[ActiveStagedSlot],
        mode: AtlasPackingMode,
        primary_keys: &[(i32, u32)],
        secondary_fps_divisor: u32,
    ) -> Option<Atlas> {
        if sources.len() != self.members.len() {
            return None;
        }
        let rows = catalog["windows"].as_array()?;
        let mut members = Vec::with_capacity(sources.len());
        for (_, (pid, window_id, id)) in &self.members {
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
            members.push((source.pid, source.window_id, source.target_id.clone(), width, height));
        }
        let max_slot = self.members.iter().map(|(cell, _)| cell.0).max()?;
        let (cols, rows) = resolve_atlas_grid(max_slot)?;
        compute_atlas_tiles_for_primaries(
            &members,
            primary_keys,
            cols,
            rows,
            mode,
            secondary_fps_divisor,
        )
    }

    pub(crate) fn numbers(&self) -> Vec<u8> {
        self.members.iter().map(|(cell, _)| cell.0).collect()
    }

    pub(crate) fn windows(&self) -> Vec<(i32, u32, String)> {
        self.members.iter().map(|(_, win)| win.clone()).collect()
    }

    pub(crate) fn key(&self) -> (i32, u32) {
        let mut members: Vec<(i32, u32)> = self
            .members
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
                let (cx, cy) = (tile.nx + tile.nw / 2., tile.ny + tile.nh / 2.);
                assert!(local_point(tile, cx, cy).is_some());
            }
            // Exactly one primary keeps native resolution (600x750) while secondaries are 1/4 area (300x374).
            let atlas = plan.confirm(&catalog, &sources).unwrap();
            let primary_count = atlas.tiles.iter().filter(|t| t[4] == 600 && t[5] == 750).count();
            let quarter_count = atlas.tiles.iter().filter(|t| t[4] == 300 && t[5] == 374).count();
            assert_eq!(primary_count, 1);
            assert_eq!(quarter_count, numbers.len() - 1);
            sources.pop();
            assert!(plan.confirm(&catalog, &sources).is_none());
        }
        let targets = [
            (1, 1, "app-window:1:1".into()),
            (4, 4, "app-window:4:4".into()),
        ];
        for numbers in [&[1u8, 1][..], &[0, 4], &[1, 10], &[4], &[]] {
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
            // 1 full-res primary (1200x1500) + 2x2 strip of 1/4-area secondaries (600x750) = 2400x1500.
            assert_eq!(atlas.canvas, (2400, 1500));
            let primary_tile = atlas
                .tiles
                .iter()
                .find(|t| t[0] == targets[0].0 as u32 && t[1] == targets[0].1)
                .unwrap();
            assert_eq!((primary_tile[2], primary_tile[3], primary_tile[4], primary_tile[5]), (0, 0, 1200, 1500));
            for other in atlas
                .tiles
                .iter()
                .filter(|t| !(t[0] == targets[0].0 as u32 && t[1] == targets[0].1))
            {
                assert_eq!((other[4], other[5]), (600, 750));
                assert!(other[2] >= 1200);
            }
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
        assert_eq!(layout.slots.len(), 2);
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
        // Primary is sources[0] = pid 2 (1200x1500); slot 0 is pid 1 (odd 601x751 secondary at 1/4 area: 300x374).
        let primary_slot = atlas.layout.slots.iter().find(|s| s.pid == 2).unwrap();
        assert!(local_point(primary_slot, primary_slot.nx + primary_slot.nw / 2., primary_slot.ny + primary_slot.nh / 2.).is_some());
        assert!(local_point(slot, 0., 0.25).is_none());
        assert!(local_point(slot, f64::NAN, 0.25).is_none());
        assert_eq!(atlas.canvas, (1800, 1500));
        assert_eq!(atlas.tiles[0], [1, 1, 1350, 188, 300, 374]);
        let (x, y) = local_point(slot, 1649.5 / 1800., 561.5 / 1500.).unwrap();
        assert!((x * 300. - 299.5).abs() < 1e-8 && (y * 374. - 373.5).abs() < 1e-8);
        assert!(local_point(slot, 1650.5 / 1800., 562.5 / 1500.).is_none());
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
            let (x, y) = local_point(slot, slot.nx + slot.nw / 2., slot.ny + slot.nh / 2.).unwrap();
            assert!((x - 0.5).abs() < 1e-8 && (y - 0.5).abs() < 1e-8);
            assert!(local_point(slot, 1.2, 1.2).is_none());
        }
        assert_eq!(project(&sources[..2]).unwrap().slots.len(), 2);
        sources[0] = source(1);
        assert!(project(&sources).is_none());
        assert!(project(&sources[..1]).is_none());
        assert!(project(&[source(1), source(2), source(3), source(4), source(5), source(6), source(7), source(8), source(9), source(10)]).is_none());
    }

    #[test]
    fn extends_asymmetric_1plus4_atlas_with_invariant_canvas_and_4k_envelope() {
        let five = [source(1), source(2), source(3), source(4), source(5)];
        let base_atlas = synthetic_plan(&five).unwrap().confirm(&readback(&five), &five).unwrap();
        assert_eq!((base_atlas.layout.cols, base_atlas.layout.rows), (3, 2));
        assert_eq!(base_atlas.layout.slots.len(), 5);
        assert_eq!(base_atlas.layout.slots[4].pid, 5);
        let (fx, fy) = local_point(
            &base_atlas.layout.slots[4],
            base_atlas.layout.slots[4].nx + base_atlas.layout.slots[4].nw / 2.,
            base_atlas.layout.slots[4].ny + base_atlas.layout.slots[4].nh / 2.,
        )
        .unwrap();
        assert!((fx - 0.5).abs() < 1e-8 && (fy - 0.5).abs() < 1e-8);
        assert_eq!(base_atlas.canvas, (1200, 750));

        // Promoting each of the 4 small panes back to primary preserves exact canvas dimensions.
        for member in &base_atlas.meta.members {
            let promoted = compute_primary_secondary_tiles(
                &base_atlas.meta.members,
                (member.0, member.1),
                base_atlas.meta.cols,
                base_atlas.meta.rows,
            )
            .unwrap();
            assert_eq!(promoted.canvas, base_atlas.canvas);
            assert_eq!(promoted.layout.slots.len(), 5);
            let p_tile = promoted.tiles.iter().find(|t| t[0] == member.0 as u32 && t[1] == member.1).unwrap();
            assert_eq!((p_tile[2], p_tile[3], p_tile[4], p_tile[5]), (0, 0, member.3, member.4));
            for s_tile in promoted.tiles.iter().filter(|t| !(t[0] == member.0 as u32 && t[1] == member.1)) {
                assert_eq!((s_tile[4], s_tile[5]), (300, 374));
            }
        }

        // 6 windows are now supported in rectangular atlas; 10 windows are rejected (max 9).
        let six = [source(1), source(2), source(3), source(4), source(5), source(6)];
        assert_eq!(project(&six).unwrap().slots.len(), 6);
        let ten: Vec<_> = (1..=10).map(source).collect();
        assert!(project(&ten).is_none());

        // Odd pixel width produces even canvas dimensions.
        let mut odd_five = five.clone();
        odd_five[0].w = 601.;
        let odd_atlas = synthetic_plan(&odd_five).unwrap().confirm(&readback(&odd_five), &odd_five).unwrap();
        assert_eq!(odd_atlas.canvas.0 % 2, 0);
        assert_eq!(odd_atlas.canvas.1 % 2, 0);

        // Large Retina windows in 1+4 layout clamp safely within 4K encoder envelope.
        let retina: Vec<_> = (1..=5).map(|n| ActiveStagedSlot { w: 1800., h: 1500., ..source(n) }).collect();
        let atlas = synthetic_plan(&retina).unwrap().confirm(&readback(&retina), &retina).unwrap();
        assert_eq!(atlas.canvas.0 % 2, 0);
        assert_eq!(atlas.canvas.1 % 2, 0);
        assert!(atlas.canvas.0 <= MAX_ATLAS_AXIS);
        assert!(atlas.canvas.1 <= MAX_ATLAS_AXIS);
        assert!((atlas.canvas.0 as u64) * (atlas.canvas.1 as u64) <= MAX_ATLAS_PIXELS);
        assert_eq!(atlas.tiles.len(), 5);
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

    #[test]
    fn builds_supported_1plus4_group_suggestion_preserving_primary() {
        let ten: Vec<_> = (1..=10).map(source).collect();
        let catalog = readback(&ten);
        let targets: Vec<_> = ten.iter().map(|s| (s.pid, s.window_id, s.target_id.clone())).collect();
        let suggested = build_supported_group_suggestion(&catalog, &targets[2], &targets).unwrap();
        assert_eq!(suggested.len(), MAX_ATLAS_GROUP_MEMBERS);
        assert_eq!((suggested[0].0, suggested[0].1), (targets[2].0, targets[2].1));
        assert!(suggested.iter().all(|m| m.0 != 10));

        let mut partial_cat = catalog.clone();
        partial_cat["windows"][1]["workspaceAtlas"] = serde_json::json!(false);
        let filtered = build_supported_group_suggestion(&partial_cat, &targets[0], &targets).unwrap();
        assert_eq!(filtered.len(), MAX_ATLAS_GROUP_MEMBERS);
        assert!(filtered.iter().all(|m| m.0 != 2));
        assert_eq!(filtered[0].0, 1);
    }

    #[test]
    fn multi_primary_packing_covers_1plus4_2plus4_2plus6_3plus6_without_overlap() {
        use crate::workspace_atlas_chips::{
            workspace_atlas_primary_secondary_chips, AtlasMemberInput,
            AtlasPrimarySecondaryRequest, DEFAULT_ATLAS_GEOMETRY_COLD_POLICY,
        };

        let assert_layout_invariants = |name: &str, members: Vec<(i32, u32, String, u32, u32)>, primaries: &[(i32, u32)], expect_unscaled: bool| {
            let member_w = members[0].3;
            let member_h = members[0].4;
            let req = AtlasPrimarySecondaryRequest {
                members: members
                    .iter()
                    .map(|m| AtlasMemberInput {
                        pid: m.0,
                        window_id: m.1,
                        target_id: m.2.clone(),
                        native_w: m.3,
                        native_h: m.4,
                    })
                    .collect(),
                primary: primaries[0],
                primaries: primaries.to_vec(),
                secondary_fps_divisor: 3,
                cols: 3,
                rows: 3,
            };
            let layout = workspace_atlas_primary_secondary_chips()
                .run(&DEFAULT_ATLAS_GEOMETRY_COLD_POLICY, req)
                .expect("chip run")
                .expect(name);

            assert_eq!(layout.primary_count, primaries.len(), "{name}: primary_count");
            assert_eq!(layout.secondary_count, members.len() - primaries.len(), "{name}: secondary_count");
            assert_eq!(layout.canvas.0 % 2, 0, "{name}: even canvas width");
            assert_eq!(layout.canvas.1 % 2, 0, "{name}: even canvas height");
            assert!(layout.canvas.0 <= MAX_ATLAS_AXIS, "{name}: canvas width <= MAX_ATLAS_AXIS");
            assert!(layout.canvas.1 <= MAX_ATLAS_AXIS, "{name}: canvas height <= MAX_ATLAS_AXIS");
            assert!(
                (layout.canvas.0 as u64) * (layout.canvas.1 as u64) <= MAX_ATLAS_PIXELS,
                "{name}: canvas pixels <= MAX_ATLAS_PIXELS"
            );

            let primary_tiles: Vec<_> = layout
                .tiles
                .iter()
                .zip(layout.slots.iter())
                .filter(|(_, s)| s.is_primary)
                .collect();
            let secondary_tiles: Vec<_> = layout
                .tiles
                .iter()
                .zip(layout.slots.iter())
                .filter(|(_, s)| !s.is_primary)
                .collect();
            assert_eq!(primary_tiles.len(), primaries.len(), "{name}: primary tile count");
            assert_eq!(secondary_tiles.len(), members.len() - primaries.len(), "{name}: secondary tile count");

            let p0_w = primary_tiles[0].0[4];
            let p0_h = primary_tiles[0].0[5];
            primary_tiles.iter().for_each(|(t, s)| {
                assert_eq!(s.fps_divisor, 1, "{name}: primary fps_divisor must be 1");
                assert_eq!(t[4], p0_w, "{name}: all primaries must share full width");
                assert_eq!(t[5], p0_h, "{name}: all primaries must share full height");
                let _ = expect_unscaled.then(|| {
                    assert_eq!((t[4], t[5]), (member_w, member_h), "{name}: primary must remain full native");
                });
            });
            secondary_tiles.iter().for_each(|(t, s)| {
                assert_eq!(s.fps_divisor, 3, "{name}: secondary fps_divisor must be 3");
                // Secondary tiles are 1/2 edge (1/4 area) of primary tiles (within 2px even rounding).
                assert!(
                    t[4] * 2 >= p0_w.saturating_sub(4) && t[4] * 2 <= p0_w + 4,
                    "{name}: secondary width {} not ~1/2 of primary width {}",
                    t[4],
                    p0_w
                );
                assert!(
                    t[5] * 2 >= p0_h.saturating_sub(4) && t[5] * 2 <= p0_h + 4,
                    "{name}: secondary height {} not ~1/2 of primary height {}",
                    t[5],
                    p0_h
                );
                let _ = expect_unscaled.then(|| {
                    assert_eq!(
                        (t[4], t[5]),
                        (((member_w / 2) & !1).max(2), ((member_h / 2) & !1).max(2)),
                        "{name}: secondary must be exact 1/2 edge"
                    );
                });
            });

            layout.tiles.iter().enumerate().for_each(|(i, a)| {
                assert!(a[2] + a[4] <= layout.canvas.0, "{name}: tile {i} overflows canvas x");
                assert!(a[3] + a[5] <= layout.canvas.1, "{name}: tile {i} overflows canvas y");
                layout.tiles.iter().enumerate().skip(i + 1).for_each(|(j, b)| {
                    let overlap_x = a[2] < b[2] + b[4] && a[2] + a[4] > b[2];
                    let overlap_y = a[3] < b[3] + b[5] && a[3] + a[5] > b[3];
                    assert!(!(overlap_x && overlap_y), "{name}: tiles {i} and {j} overlapped");
                });
            });
            layout
        };

        let make_members = |n: usize, w: u32, h: u32| -> Vec<(i32, u32, String, u32, u32)> {
            (1..=n)
                .map(|i| (i as i32, i as u32 * 10, format!("app-window:{i}:{}", i * 10), w, h))
                .collect()
        };

        // 1+4 native 600x750
        assert_layout_invariants("1+4 portrait", make_members(5, 600, 750), &[(1, 10)], true);
        // 2+4 native 1200x1500 AND 1920x1080 both fit 1.0x unscaled!
        let l24 = assert_layout_invariants("2+4 portrait", make_members(6, 1200, 1500), &[(1, 10), (2, 20)], true);
        assert_layout_invariants("2+4 1080p", make_members(6, 1920, 1080), &[(1, 10), (3, 30)], true);
        // Swapping which 2 members are primary keeps canvas invariant!
        let l24_swapped = assert_layout_invariants("2+4 portrait swapped", make_members(6, 1200, 1500), &[(5, 50), (6, 60)], true);
        assert_eq!(l24.canvas, l24_swapped.canvas);
        // 2+6 native 1200x1500 fits 1.0x unscaled; 1920x1080 scales uniformly within 4K envelope.
        assert_layout_invariants("2+6 portrait", make_members(8, 1200, 1500), &[(1, 10), (2, 20)], true);
        assert_layout_invariants("2+6 1080p", make_members(8, 1920, 1080), &[(1, 10), (4, 40)], false);
        // 3+6 (9 total) fits cleanly inside 4096x2304 with all 3 primaries at identical large size.
        assert_layout_invariants("3+6 portrait", make_members(9, 1200, 1500), &[(1, 10), (2, 20), (3, 30)], false);
        assert_layout_invariants("3+6 1080p", make_members(9, 1920, 1080), &[(1, 10), (5, 50), (9, 90)], false);
        // 3+0 (all primary) fits cleanly with no secondary strip.
        assert_layout_invariants("3+0 1080p", make_members(3, 1920, 1080), &[(1, 10), (2, 20), (3, 30)], false);

        // >3 divergent primaries fall back cleanly to UniformNative via compute_atlas_tiles_for_primaries.
        let nine = make_members(9, 1200, 1000);
        let fallback = compute_atlas_tiles_for_primaries(
            &nine,
            &[(1, 10), (2, 20), (3, 30), (4, 40)],
            3,
            3,
            AtlasPackingMode::PrimaryPlusQuarter,
            3,
        )
        .expect("4-primary fallback must succeed");
        assert_eq!(fallback.meta.mode, AtlasPackingMode::UniformNative);
        assert_eq!(fallback.meta.secondary_fps_divisor, 1);
        assert!(fallback.tiles.iter().all(|t| t[4] == fallback.tiles[0][4] && t[5] == fallback.tiles[0][5]));

        // Single-primary backward-compat request (empty primaries Vec) still works.
        let legacy_req = AtlasPrimarySecondaryRequest {
            members: make_members(5, 600, 750)
                .into_iter()
                .map(|m| AtlasMemberInput { pid: m.0, window_id: m.1, target_id: m.2, native_w: m.3, native_h: m.4 })
                .collect(),
            primary: (1, 10),
            primaries: vec![],
            secondary_fps_divisor: 0,
            cols: 3,
            rows: 2,
        };
        let legacy = workspace_atlas_primary_secondary_chips()
            .run(&DEFAULT_ATLAS_GEOMETRY_COLD_POLICY, legacy_req)
            .expect("legacy chip run")
            .expect("legacy layout");
        assert_eq!(legacy.canvas, (1200, 750));
        assert_eq!(legacy.primary_count, 1);
        assert_eq!(legacy.secondary_count, 4);
    }

    #[test]
    fn overflow_beyond_nine_members_splits_into_subsequent_groups() {
        let win = |n: i32| (n, n as u32 * 10, format!("app-window:{n}:{}", n * 10));
        let nine: Vec<_> = (1..=9).map(win).collect();
        let ten: Vec<_> = (1..=10).map(win).collect();
        let eleven: Vec<_> = (1..=11).map(win).collect();
        let eighteen: Vec<_> = (1..=18).map(win).collect();

        let s9 = split_atlas_groups_with_overflow(&nine);
        assert_eq!(s9.len(), 1);
        assert_eq!(s9[0].len(), 9);

        let s10 = split_atlas_groups_with_overflow(&ten);
        assert_eq!(s10.len(), 2);
        assert_eq!(s10[0].len(), 9);
        assert_eq!(s10[1].len(), 1);
        assert_eq!(s10[1][0].0, 10);

        let s11 = split_atlas_groups_with_overflow(&eleven);
        assert_eq!(s11.len(), 2);
        assert_eq!(s11[0].len(), 9);
        assert_eq!(s11[1].len(), 2);

        let s18 = split_atlas_groups_with_overflow(&eighteen);
        assert_eq!(s18.len(), 2);
        assert_eq!(s18[0].len(), 9);
        assert_eq!(s18[1].len(), 9);
    }

    #[test]
    fn persisted_shared_group_accepts_up_to_nine_members_and_ignores_ten() {
        let dir = std::env::temp_dir().join(format!("zterm-shared-group-cap9-{}", std::process::id()));
        let path = dir.join("shared-app-group.json");
        let _ = std::fs::remove_dir_all(&dir);
        let catalog: Vec<serde_json::Value> = (1..=10)
            .map(|i| {
                serde_json::json!({
                    "pid": i * 10,
                    "windowId": format!("{}", i * 100),
                    "appBundleId": format!("com.test.app{i}"),
                    "ownerName": format!("App{i}"),
                    "title": format!("Win{i}"),
                    "workspaceAtlas": true,
                    "workspaceAtlasSlots": true,
                })
            })
            .collect();
        let nine: Vec<_> = (1..=9)
            .map(|i| (i * 10, (i * 100) as u32, format!("app-window:{}:{}", i * 10, i * 100)))
            .collect();
        let ten: Vec<_> = (1..=10)
            .map(|i| (i * 10, (i * 100) as u32, format!("app-window:{}:{}", i * 10, i * 100)))
            .collect();

        // 10 members exceed cap=9 and are not persisted as a single group.
        save_persisted_shared_group(&path, Some(&catalog), &ten).unwrap();
        assert!(load_persisted_shared_group(&path).is_none());

        // 9 members persist and resolve cleanly back to 9 members.
        save_persisted_shared_group(&path, Some(&catalog), &nine).unwrap();
        let loaded = load_persisted_shared_group(&path).unwrap();
        assert_eq!(loaded.members.len(), 9);
        let resolved = resolve_persisted_shared_group_against_catalog(&loaded, &catalog).unwrap();
        assert_eq!(resolved["members"].as_array().unwrap().len(), 9);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn aggregate_subscribers_computes_primary_union_and_protects_lan_from_wan() {
        let members: Vec<_> = (1..=6)
            .map(|i| (i, i as u32 * 10, format!("app-window:{i}:{}", i * 10), 1200, 1000))
            .collect();
        let sid_tablet = format!("test-tablet-{}", std::process::id());
        let sid_phone = format!("test-phone-{}", std::process::id());
        let sid_paused = format!("test-paused-{}", std::process::id());

        upsert_subscriber_atlas_intent(
            &sid_tablet,
            SubscriberAtlasIntent {
                epoch: 1,
                primary_target_ids: vec!["app-window:1:10".into(), "app-window:2:20".into()],
                primary_keys: vec![(1, 10), (2, 20)],
                policy_override: AtlasPolicyOverride::Auto,
                network_class: AtlasRouteClass::LanDirect,
            },
        );
        upsert_subscriber_atlas_intent(
            &sid_phone,
            SubscriberAtlasIntent {
                epoch: 1,
                primary_target_ids: vec!["app-window:3:30".into()],
                primary_keys: vec![(3, 30)],
                policy_override: AtlasPolicyOverride::Auto,
                network_class: AtlasRouteClass::WanRelay,
            },
        );
        upsert_subscriber_atlas_intent(
            &sid_paused,
            SubscriberAtlasIntent {
                epoch: 1,
                primary_target_ids: vec!["app-window:4:40".into()],
                primary_keys: vec![(4, 40)],
                policy_override: AtlasPolicyOverride::UniformNative,
                network_class: AtlasRouteClass::WanRelay,
            },
        );

        // Concurrent LAN tablet + WAN phone (plus paused 4th window):
        // - Paused subscriber ignored
        // - Union primaries = [1, 2, 3] (3 <= 3)
        // - Effective route class = LanDirect (WAN phone does NOT downgrade LAN tablet!)
        // - Effective mode under auto = UniformNative
        let agg_mixed = aggregate_atlas_subscribers(
            &[
                (sid_tablet.clone(), (1, 10), AtlasRouteClass::LanDirect, false),
                (sid_phone.clone(), (3, 30), AtlasRouteClass::WanRelay, false),
                (sid_paused.clone(), (4, 40), AtlasRouteClass::WanRelay, true),
            ],
            &members,
        );
        assert_eq!(agg_mixed.union_primaries, vec![(1, 10), (2, 20), (3, 30)]);
        assert_eq!(agg_mixed.effective_route_class, AtlasRouteClass::LanDirect);
        assert_eq!(agg_mixed.effective_override, AtlasPolicyOverride::Auto);
        assert_eq!(
            resolve_atlas_packing_mode_for_policy(
                agg_mixed.effective_override,
                agg_mixed.effective_route_class,
                agg_mixed.union_primaries.len()
            ),
            AtlasPackingMode::UniformNative
        );

        // Unpausing 4th subscriber pushes union to 4 (>3), forcing UniformNative even under MultiPrimaryQuarter!
        update_subscriber_atlas_focus_and_override(
            &sid_phone,
            1,
            vec!["app-window:3:30".into()],
            vec![(3, 30)],
            Some(AtlasPolicyOverride::MultiPrimaryQuarter),
        );
        let agg_four = aggregate_atlas_subscribers(
            &[
                (sid_tablet.clone(), (1, 10), AtlasRouteClass::WanRelay, false),
                (sid_phone.clone(), (3, 30), AtlasRouteClass::WanRelay, false),
                (sid_paused.clone(), (4, 40), AtlasRouteClass::WanRelay, false),
            ],
            &members,
        );
        assert_eq!(agg_four.union_primaries.len(), 4);
        assert_eq!(
            resolve_atlas_packing_mode_for_policy(
                agg_four.effective_override,
                agg_four.effective_route_class,
                agg_four.union_primaries.len()
            ),
            AtlasPackingMode::UniformNative
        );

        // Single WAN subscriber with 2 primaries under Auto resolves to PrimaryPlusQuarter (2+4)!
        update_subscriber_atlas_focus_and_override(
            &sid_tablet,
            1,
            vec!["app-window:1:10".into(), "app-window:2:20".into()],
            vec![(1, 10), (2, 20)],
            Some(AtlasPolicyOverride::Auto),
        );
        let agg_wan = aggregate_atlas_subscribers(
            &[(sid_tablet.clone(), (1, 10), AtlasRouteClass::WanRelay, false)],
            &members,
        );
        assert_eq!(agg_wan.union_primaries, vec![(1, 10), (2, 20)]);
        assert_eq!(agg_wan.effective_route_class, AtlasRouteClass::WanRelay);
        assert_eq!(
            resolve_atlas_packing_mode_for_policy(
                agg_wan.effective_override,
                agg_wan.effective_route_class,
                agg_wan.union_primaries.len()
            ),
            AtlasPackingMode::PrimaryPlusQuarter
        );

        // Epoch fencing prevents stale remove from deleting a newer epoch.
        remove_subscriber_atlas_intent(&sid_tablet, 999);
        assert!(get_subscriber_atlas_intent(&sid_tablet).is_some());
        remove_subscriber_atlas_intent(&sid_tablet, 1);
        assert!(get_subscriber_atlas_intent(&sid_tablet).is_none());
        remove_subscriber_atlas_intent(&sid_phone, 1);
        remove_subscriber_atlas_intent(&sid_paused, 1);
    }

    #[test]
    fn persists_and_resolves_shared_group_across_pid_and_window_id_changes() {
        let dir = std::env::temp_dir().join(format!("zterm-shared-group-test-{}", std::process::id()));
        let path = dir.join("shared-app-group.json");
        let _ = std::fs::remove_dir_all(&dir);
        let initial_catalog = serde_json::json!([
            { "pid": 10, "windowId": "101", "appBundleId": "com.google.Chrome", "ownerName": "Chrome", "title": "Docs", "workspaceAtlas": true, "workspaceAtlasSlots": true },
            { "pid": 20, "windowId": "202", "appBundleId": "com.googlecode.iterm2", "ownerName": "iTerm2", "title": "Shell", "workspaceAtlas": true, "workspaceAtlasSlots": true },
        ]);
        let windows = vec![
            (10, 101, "app-window:10:101".to_string()),
            (20, 202, "app-window:20:202".to_string()),
        ];
        save_persisted_shared_group(&path, initial_catalog.as_array().map(|v| v.as_slice()), &windows).unwrap();
        let loaded = load_persisted_shared_group(&path).unwrap();
        assert_eq!(loaded.members.len(), 2);

        let restarted_catalog = serde_json::json!([
            { "pid": 900, "windowId": "901", "appBundleId": "com.google.Chrome", "ownerName": "Chrome", "title": "New Tab", "workspaceAtlas": true, "workspaceAtlasSlots": true },
            { "pid": 950, "windowId": "952", "appBundleId": "com.other.iterm", "ownerName": "iTerm2", "title": "Main", "workspaceAtlas": true, "workspaceAtlasSlots": true },
        ]);
        let resolved = resolve_persisted_shared_group_against_catalog(
            &loaded,
            restarted_catalog.as_array().unwrap(),
        )
        .unwrap();
        assert_eq!(resolved["kind"], "app-group");
        assert_eq!(resolved["suggested"], true);
        assert!(resolved["groupId"].as_str().unwrap().starts_with("saved-app-group:"));
        let members = resolved["members"].as_array().unwrap();
        assert_eq!(members.len(), 2);
        assert_eq!(members[0]["targetId"], "app-window:900:901");
        assert_eq!(members[1]["targetId"], "app-window:950:952");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn decide_atlas_packing_mode_covers_all_combinations() {
        for has_divergent in [false, true] {
            for has_mobile in [false, true] {
                for bw_ok in [false, true] {
                    assert_eq!(
                        decide_atlas_packing_mode(false, has_divergent, has_mobile, bw_ok),
                        AtlasPackingMode::UniformNative,
                        "global primary/secondary scaling OFF must always use UniformNative"
                    );
                }
            }
        }
        for has_mobile in [false, true] {
            for bw_ok in [false, true] {
                assert_eq!(
                    decide_atlas_packing_mode(true, true, has_mobile, bw_ok),
                    AtlasPackingMode::UniformNative,
                    "divergent subscriber focus must never crush any main window to quarter size"
                );
                assert_eq!(
                    decide_atlas_packing_mode(true, false, has_mobile, bw_ok),
                    AtlasPackingMode::PrimaryPlusQuarter,
                    "global primary/secondary scaling ON with agreed focus must use PrimaryPlusQuarter"
                );
            }
        }
    }

    #[test]
    fn uniform_native_tiles_keep_full_resolution_and_fit_4k_without_overlap() {
        let two = vec![
            (1, 10, "app-window:1:10".to_string(), 1200, 900),
            (2, 20, "app-window:2:20".to_string(), 1000, 800),
        ];
        let atlas2 = compute_uniform_native_tiles(&two, (1, 10), 2, 2).unwrap();
        assert_eq!(atlas2.meta.mode, AtlasPackingMode::UniformNative);
        assert_eq!(atlas2.canvas, (2200, 900));
        assert_eq!(atlas2.tiles[0][4], 1200);
        assert_eq!(atlas2.tiles[0][5], 900);
        assert_eq!(atlas2.tiles[1][4], 1000);
        assert_eq!(atlas2.tiles[1][5], 800);

        for count in 2usize..=9 {
            let members: Vec<_> = (1..=count)
                .map(|i| (i as i32, i as u32 * 10, format!("app-window:{i}:{}", i * 10), 1920, 1080))
                .collect();
            let atlas = compute_uniform_native_tiles(&members, (1, 10), 3, 3).unwrap();
            assert_eq!(atlas.tiles.len(), count);
            assert!(atlas.canvas.0 <= MAX_ATLAS_AXIS);
            assert!(atlas.canvas.1 <= MAX_ATLAS_AXIS);
            assert!((atlas.canvas.0 as u64) * (atlas.canvas.1 as u64) <= MAX_ATLAS_PIXELS);
            assert!(atlas.tiles.iter().all(|t| t[4] == atlas.tiles[0][4] && t[5] == atlas.tiles[0][5]));
            for (i, a) in atlas.tiles.iter().enumerate() {
                let s = &atlas.layout.slots[i];
                assert!(s.nx >= 0.0 && s.ny >= 0.0 && s.nw > 0.0 && s.nh > 0.0);
                assert!(s.nx + s.nw <= 1.0001 && s.ny + s.nh <= 1.0001);
                for b in &atlas.tiles[i + 1..] {
                    let overlap_x = a[2] < b[2] + b[4] && a[2] + a[4] > b[2];
                    let overlap_y = a[3] < b[3] + b[5] && a[3] + a[5] > b[3];
                    assert!(!(overlap_x && overlap_y), "tiles overlapped for count={count}");
                }
            }
        }

        // Verify all 5 strategy table rows and divergent-focus invariant.
        assert_eq!(ATLAS_BANDWIDTH_STRATEGY_RULES.len(), 5);
        assert_eq!(
            decide_atlas_packing_mode_for_strategy(AtlasBandwidthStrategy::UniformNative, false),
            AtlasPackingMode::UniformNative
        );
        assert_eq!(
            decide_atlas_packing_mode_for_strategy(AtlasBandwidthStrategy::PrimaryQuarter, false),
            AtlasPackingMode::PrimaryPlusQuarter
        );
        assert_eq!(
            decide_atlas_packing_mode_for_strategy(AtlasBandwidthStrategy::PrimaryQuarter, true),
            AtlasPackingMode::UniformNative
        );
        let high_fps = resolve_atlas_bandwidth_strategy(AtlasBandwidthStrategy::PrimaryHighFps);
        assert_eq!(high_fps.packing_mode, AtlasPackingMode::UniformNative);
        assert!(high_fps.secondary_fps_throttle && high_fps.secondary_fps_divisor == 3);
        let quarter_low_fps = resolve_atlas_bandwidth_strategy(AtlasBandwidthStrategy::PrimaryQuarterLowFps);
        assert_eq!(quarter_low_fps.packing_mode, AtlasPackingMode::PrimaryPlusQuarter);
        assert!(quarter_low_fps.secondary_fps_throttle && quarter_low_fps.secondary_fps_divisor == 3);
        assert!(!quarter_low_fps.allow_dynamic_resolution_scale);
        let extreme = resolve_atlas_bandwidth_strategy(AtlasBandwidthStrategy::ExtremeDynamicScale);
        assert_eq!(extreme.packing_mode, AtlasPackingMode::PrimaryPlusQuarter);
        assert!(extreme.secondary_fps_throttle && extreme.allow_dynamic_resolution_scale);
    }

    #[test]
    fn updating_host_policy_override_clears_stale_subscriber_override() {
        let sid = "test-policy-override-reset-sub";
        let members = vec![
            (1, 10, "app-window:1:10".to_string(), 900, 1000),
            (2, 20, "app-window:2:20".to_string(), 900, 1000),
        ];
        upsert_subscriber_atlas_intent(
            sid,
            SubscriberAtlasIntent {
                epoch: 7,
                primary_target_ids: vec!["app-window:1:10".to_string()],
                primary_keys: vec![(1, 10)],
                policy_override: AtlasPolicyOverride::UniformNative,
                network_class: AtlasRouteClass::WanRelay,
            },
        );
        set_host_default_atlas_policy_override(AtlasPolicyOverride::Auto);
        set_all_subscribers_atlas_policy_override(AtlasPolicyOverride::Auto);
        let agg = aggregate_atlas_subscribers(
            &[(sid.to_string(), (1, 10), AtlasRouteClass::WanRelay, false)],
            &members,
        );
        assert_eq!(agg.effective_override, AtlasPolicyOverride::Auto);
        remove_subscriber_atlas_intent(sid, 7);
    }

    #[test]
    fn focus_promotion_action_table_is_exhaustive_and_checks_canvas_dims() {
        for mode_is_primary_quarter in [false, true] {
            for primaries_changed in [false, true] {
                for canvas_matches_capture in [false, true] {
                    let expected = match (mode_is_primary_quarter, primaries_changed, canvas_matches_capture) {
                        (true, true, true) => AtlasFocusPromotionAction::UpdateTilesInPlace,
                        (true, true, false) => AtlasFocusPromotionAction::RebuildCaptureInReconcile,
                        _ => AtlasFocusPromotionAction::Skip,
                    };
                    assert_eq!(
                        decide_atlas_focus_promotion_action(
                            mode_is_primary_quarter,
                            primaries_changed,
                            canvas_matches_capture,
                        ),
                        expected,
                    );
                }
            }
        }
        // Canvas growth (1440x800 -> 1800x800) and shrink (1800x800 -> 1440x800) must rebuild capture.
        assert_eq!(
            decide_atlas_focus_promotion_action(true, true, (1440, 800) == (1800, 800)),
            AtlasFocusPromotionAction::RebuildCaptureInReconcile,
        );
        assert_eq!(
            decide_atlas_focus_promotion_action(true, true, (1800, 800) == (1440, 800)),
            AtlasFocusPromotionAction::RebuildCaptureInReconcile,
        );
    }
}
