pub(crate) use crate::stream_start_policy::*;
use crate::encoder_pool::{
    classify_encoder_quality_lane, classify_encoding_tier, host_max_encoders,
    reconcile_shared_encoder, release_stream_owner,
    schedule_desktop_stage_release_if_unused, ActiveStreamOwner, AppState,
    EncoderKey, EncoderQualityLane, EncodingDemand, ReservationError,
    MIN_ENCODER_BITRATE_BPS, RELAY_MAX_BITRATE_BPS, STAGE_ATLAS_PID,
};
use crate::input_dispatch::handle_remote_input_envelope;
use crate::virtual_stage::DesktopStageManager;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tokio::sync::mpsc;
use zterm_capture_vt::{
    capture_display_bounds, CaptureConfig, CaptureVtSession, VideoCodec, APP_WINDOW_CAPTURE_AVAILABLE,
};
use zterm_protocol::{
    RemoteWindowInputEventPayload, RemoteWindowStreamCaptureInfo,
    RemoteWindowStreamIceCandidatePayload, RemoteWindowStreamMediaBinding,
    RemoteWindowStreamOfferPayload, RemoteWindowStreamRtcDescription,
    RemoteWindowStreamStartRequestV2Payload, RemoteWindowStreamTransportInfo, RemoteWindowVideoTarget,
};
use zterm_webrtc::{
    has_udp_media_turn, RTCPeerConnectionState, VideoQualityPreference, WebRtcEvent,
    WebRtcStreamSession,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CaptureSource {
    Desktop,
    Display(u32),
    VirtualDisplay(u32, u32),
    AutoLaunchBrowser,
    Window { pid: i32, id: u32 },
}

// The catalog publishes display:<id>, browser:auto, or an app's numeric window ID.
fn capture_source(target: &RemoteWindowVideoTarget) -> Option<CaptureSource> {
    if target.window_id.starts_with("display:virtual:") {
        if target.pid != 0 || target.app_bundle_id.as_deref() != Some("com.zterm.virtual-display") {
            return None;
        }
        return parse_virtual_display_id(&target.window_id).map(|(w, h)| CaptureSource::VirtualDisplay(w, h));
    }
    if target.window_id == crate::browser_launch::AUTO_LAUNCH_BROWSER_WINDOW_ID {
        return (target.pid == 0).then_some(CaptureSource::AutoLaunchBrowser);
    }
    if let Some(id) = target.window_id.strip_prefix("display:") {
        return match (target.pid, id.parse::<u32>()) {
            (0, Ok(id)) if id != 0 => Some(CaptureSource::Display(id)),
            _ => None,
        };
    }
    match (target.pid, target.window_id.parse::<u32>()) {
        (0, Ok(_)) => Some(CaptureSource::Desktop),
        (0, _) if target.window_id.is_empty() => Some(CaptureSource::Desktop),
        (pid, Ok(id)) if pid > 0 && id != 0 => Some(CaptureSource::Window { pid, id }),
        _ => None,
    }
}

use crate::virtual_display::{
    parse_virtual_display_id, place_app_on_virtual_display,
    restore_pinned_apps_to_virtual_display,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum VirtualAdaptedTarget {
    Window { pid: i32, id: u32 },
    AutoLaunchBrowser,
}

impl VirtualAdaptedTarget {
    /// Catalog source -> the single app a virtual display may adapt (type projection only).
    pub(crate) fn from_source(source: CaptureSource) -> Option<Self> {
        match source {
            CaptureSource::Window { pid, id } => Some(Self::Window { pid, id }),
            CaptureSource::AutoLaunchBrowser => Some(Self::AutoLaunchBrowser),
            CaptureSource::Desktop | CaptureSource::Display(_) | CaptureSource::VirtualDisplay(..) => None,
        }
    }
}

/// Parses the selected manifests at the protocol boundary, then lets
/// `media.stream_start.virtual_admission` decide.
fn virtual_stream_admission(
    source: Option<CaptureSource>,
    selected_targets: &[zterm_protocol::RemoteWindowStreamTargetManifest],
) -> Result<Option<VirtualAdaptedTarget>, &'static str> {
    use crate::media_chips::{virtual_admission_chips, VirtualAdmissionHotInput, DEFAULT_VIRTUAL_ADMISSION_COLD_POLICY};
    use pipeline_runtime::ontology::CompositeChip as _;
    virtual_admission_chips()
        .run(
            &DEFAULT_VIRTUAL_ADMISSION_COLD_POLICY,
            VirtualAdmissionHotInput {
                source,
                selected_count: selected_targets.len(),
                first_selected: selected_targets.first().and_then(|t| capture_source(&t.video_target)),
            },
        )
        .expect("complete virtual display admission policy")
}

/// `media.stream_start.focus_claim`: whether a new stream takes the connection's subscriber
/// focus, and whether the host OS window should be focused for it.
fn plan_stream_start_focus(
    candidate: bool,
    overview: bool,
    has_other_focused_slot: bool,
    target_pid: i32,
    target_window_id: u32,
) -> crate::media_chips::FocusClaimPlan {
    use crate::media_chips::{focus_claim_chips, FocusClaimHotInput, DEFAULT_FOCUS_CLAIM_COLD_POLICY};
    use pipeline_runtime::ontology::CompositeChip as _;
    focus_claim_chips()
        .run(
            &DEFAULT_FOCUS_CLAIM_COLD_POLICY,
            FocusClaimHotInput {
                candidate,
                overview,
                has_other_focused_slot,
                host_focus_enabled: crate::ontology::decide_host_os_focus(
                    crate::ontology::HostOsFocusTrigger::StreamStart,
                ) == crate::ontology::HostOsFocusDecision::FocusInteractedWindow,
                target_pid,
                target_window_id,
            },
        )
        .expect("complete stream-start focus claim policy")
        .value
}

// Workspace tiles always represent exact windows, even when their desktop
// registration is shared. Only a legacy single-app page follows popup membership.
fn stage_page_key(targets: &[(i32,u32,String)], plan: Option<&crate::workspace_atlas::Plan>) -> (i32,u32) {
    if let Some(plan) = plan { return plan.key(); }
    if let Some((pid, _, _)) = targets.first() {
        if *pid > 0 && targets.iter().all(|(p,_,_)| p == pid) {
            return (STAGE_ATLAS_PID, *pid as u32);
        }
    }
    let mut sorted: Vec<_> = targets.iter().map(|(p,w,_)| (*p,*w)).collect();
    sorted.sort_unstable();
    sorted.dedup();
    let mut h: u32 = 2166136261;
    for (p, w) in sorted {
        h = (h ^ (p as u32)).wrapping_mul(16777619);
        h = (h ^ w).wrapping_mul(16777619);
    }
    (STAGE_ATLAS_PID, h | 0x8000_0000)
}

pub(crate) fn fit_capture_resolution_for_host(
    raw_w: u32,
    raw_h: u32,
    display_bounds: Option<(f64, f64, f64, f64)>,
    is_smooth: bool,
    relay_only: bool,
    is_fullscreen_display: bool,
) -> (u32, u32) {
    let clamped_w = raw_w.clamp(320, 3840) & !1;
    let clamped_h = raw_h.clamp(240, 2160) & !1;
    let is_portrait = display_bounds
        .map(|(_, _, dw, dh)| dh > dw)
        .unwrap_or(clamped_h > clamped_w);
    let (eff_w, eff_h) = match display_bounds {
        Some((_, _, dw, dh)) if (dh > dw) != (clamped_h > clamped_w) => (
            (dw.round() as u32).clamp(320, 3840) & !1,
            (dh.round() as u32).clamp(240, 2160) & !1,
        ),
        _ => (clamped_w, clamped_h),
    };
    let is_linux = cfg!(target_os = "linux");
    // Fullscreen display capture on macOS/Windows never auto-changes resolution (4K stays 4K).
    if is_fullscreen_display && !is_linux {
        return (eff_w, eff_h);
    }
    let wan_or_smooth = if is_linux { is_smooth || relay_only } else { is_smooth };
    let explicit_high_res = clamped_w > 1920 || clamped_h > 1080;
    let cap_box = appsdk_table_engine::find_rule(STREAM_CAPTURE_BOX_CAP_RULES, |r| {
        r.is_linux == is_linux
            && r.wan_or_smooth.is_none_or(|v| v == wan_or_smooth)
            && r.explicit_high_res.is_none_or(|v| v == explicit_high_res)
            && r.is_portrait.is_none_or(|v| v == is_portrait)
    })
    .ok()
    .flatten()
    .and_then(|r| r.cap_box);
    match cap_box {
        Some((cap_w, cap_h)) if eff_w > cap_w || eff_h > cap_h => {
            let scale = (cap_w as f64 / eff_w as f64).min(cap_h as f64 / eff_h as f64);
            (
                (((eff_w as f64 * scale).round() as u32).clamp(320, cap_w)) & !1,
                (((eff_h as f64 * scale).round() as u32).clamp(240, cap_h)) & !1,
            )
        }
        _ => (eff_w, eff_h),
    }
}

pub(crate) fn resolve_virtual_display_capture_size(
    is_linux: bool,
    requested_virtual_size: Option<(u32, u32)>,
    display_bounds: Option<(f64, f64, f64, f64)>,
    max_capture_w: u32,
    max_capture_h: u32,
    fallback: (u32, u32),
) -> (u32, u32) {
    let Some((req_w, req_h)) = requested_virtual_size else {
        return fallback;
    };
    if is_linux {
        return crate::linux_browser_policy::select_linux_virtual_display_capture_size(
            true,
            requested_virtual_size,
            fallback,
        );
    }
    let (raw_w, raw_h) = match display_bounds {
        Some((_, _, bw, bh)) if bw >= 320.0 && bh >= 240.0 => {
            (bw.round() as u32, bh.round() as u32)
        }
        _ => (req_w, req_h),
    };
    let vw = raw_w.clamp(320, 3840) & !1;
    let vh = raw_h.clamp(240, 2160) & !1;
    if max_capture_w >= 320 && max_capture_h >= 240 && (max_capture_w < vw || max_capture_h < vh) {
        let scale = (max_capture_w as f64 / vw as f64).min(max_capture_h as f64 / vh as f64);
        let scaled_w = (((vw as f64 * scale).round() as u32).clamp(320, max_capture_w)) & !1;
        let scaled_h = (((vh as f64 * scale).round() as u32).clamp(240, max_capture_h)) & !1;
        (scaled_w, scaled_h)
    } else {
        (vw, vh)
    }
}

fn initial_bitrate(workspace: bool, pixels: u64, requested: u32, limit: u32) -> u32 {
    use crate::media_chips::{initial_budget_chips, InitialBudgetColdPolicy, InitialBudgetHotInput};
    use pipeline_runtime::ontology::CompositeChip as _;
    initial_budget_chips()
        .run(
            &InitialBudgetColdPolicy {
                floors: INITIAL_ENCODER_BUDGET_FLOORS,
            },
            InitialBudgetHotInput {
                workspace,
                pixels,
                requested_bps: requested,
                limit_bps: limit,
            },
        )
        .expect("complete initial budget floors")
}

use crate::media_chips::StageFallbackAction;

fn should_subsume_standalone_stream(
    hot: crate::media_chips::StandaloneSubsumeHotInput,
) -> bool {
    use crate::media_chips::{standalone_subsume_chips, DEFAULT_STANDALONE_SUBSUME_COLD_POLICY};
    use pipeline_runtime::ontology::CompositeChip as _;
    standalone_subsume_chips()
        .run(&DEFAULT_STANDALONE_SUBSUME_COLD_POLICY, hot)
        .expect("complete standalone stream subsumption policy")
        .value
}

fn resolve_stage_placement_fallback(
    hot: crate::media_chips::StageFallbackHotInput,
) -> StageFallbackAction {
    use crate::media_chips::{stage_fallback_chips, DEFAULT_STAGE_FALLBACK_COLD_POLICY};
    use pipeline_runtime::ontology::CompositeChip as _;
    stage_fallback_chips()
        .run(&DEFAULT_STAGE_FALLBACK_COLD_POLICY, hot)
        .expect("complete stage placement fallback policy")
        .value
}

fn collect_live_window_slots(
    requested: &[(i32, u32, String)],
) -> Option<Vec<crate::encoder_pool::ActiveStagedSlot>> {
    if requested.is_empty() {
        return None;
    }
    let mut slots = Vec::with_capacity(requested.len());
    for (pid, wid, tid) in requested {
        if *pid <= 0 || *wid == 0 {
            return None;
        }
        let bounds = zterm_input::ensure_window_capturable(*pid, *wid);
        let (x, y, w, h) = bounds?;
        if w < 32.0 || h < 32.0 {
            return None;
        }
        slots.push(crate::encoder_pool::ActiveStagedSlot {
            anchor: true,
            pid: *pid,
            window_id: *wid,
            target_id: tid.clone(),
            x,
            y,
            w,
            h,
        });
    }
    Some(slots)
}

fn slot_base_key(slot_key: &str) -> &str {
    slot_key.split("/candidate/").next().unwrap_or(slot_key)
}

fn pending_collides_with_request(
    active_stream_id: &str,
    active: &ActiveStreamOwner,
    conn_id: u64,
    slot_key: &str,
    stream_id: &str,
    candidate: bool,
    incoming_windows: &[(i32, u32)],
) -> bool {
    if active.owner_conn_id != conn_id
        || !active.workspace_attempt.as_ref().is_some_and(|a| a.pending())
    {
        return false;
    }
    if !candidate {
        return true;
    }
    slot_base_key(&active.slot_key) == slot_base_key(slot_key)
        || active_stream_id == stream_id
        || active
            .requested_windows
            .iter()
            .any(|&(p, w, _)| incoming_windows.contains(&(p, w)))
}

#[cfg(test)]
mod source_tests {
    use super::*;
    use crate::virtual_display::valid_virtual_display_size;

    #[test]
    fn atlas_budget_is_not_raised_to_a_single_window_pixel_floor() {
        assert_eq!(initial_bitrate(true, 1920 * 1080, 1_000_000, 30_000_000), 1_000_000);
        assert_eq!(initial_bitrate(false, 1920 * 1080, 1_000_000, 30_000_000), 2_500_000);
        assert_eq!(initial_bitrate(true, 900 * 1000, 12_000_000, 30_000_000), 12_000_000);
    }

    #[test]
    fn stream_start_focus_table_preserves_other_focused_slot() {
        assert!(plan_stream_start_focus(false, false, false, 10, 20).claim_subscriber_focus);
        // Host OS focus policy is PreserveCurrentOsFocus for StreamStart.
        assert!(!plan_stream_start_focus(false, false, false, 10, 20).focus_host_window);
        assert!(!plan_stream_start_focus(false, false, false, 0, 20).focus_host_window);
        assert!(!plan_stream_start_focus(false, false, true, 10, 20).claim_subscriber_focus);
        assert!(!plan_stream_start_focus(false, true, false, 10, 20).claim_subscriber_focus);
        assert!(!plan_stream_start_focus(true, false, false, 10, 20).claim_subscriber_focus);
    }

    #[test]
    fn stage_placement_fallback_never_blocks_live_windows_on_grid_fit() {
        use crate::media_chips::StageFallbackHotInput;
        let fallback = |stage_ok, has_live_bounds, has_atlas_plan, target_pid, target_window_id, window_capture_available| {
            resolve_stage_placement_fallback(StageFallbackHotInput {
                stage_ok,
                has_live_bounds,
                has_atlas_plan,
                target_pid,
                target_window_id,
                window_capture_available,
            })
        };
        assert_eq!(fallback(true, false, false, 0, 0, false), StageFallbackAction::UseStaged);
        assert_eq!(fallback(false, true, true, 10, 20, false), StageFallbackAction::CaptureAtlasLiveBounds);
        assert_eq!(fallback(false, true, false, 10, 20, true), StageFallbackAction::CaptureDirectWindowLiveBounds);
        assert_eq!(fallback(false, true, false, 10, 20, false), StageFallbackAction::RejectUnavailable);
        assert_eq!(fallback(false, true, false, 0, 0, true), StageFallbackAction::RejectUnavailable);
        assert_eq!(fallback(false, false, true, 10, 20, true), StageFallbackAction::RejectUnavailable);
    }

    #[test]
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    fn same_pid_workspace_does_not_open_a_popup_page_or_change_key_on_focus() {
        let window = |w| (7, w, format!("app-window:7:{w}"));
        let catalog = crate::with_virtual_display_target(json!({"windows":
            (11..=13).map(|w| json!({"pid":7,"windowId":w.to_string(),"appBundleId":"test.app"})).collect::<Vec<_>>()
        }));
        let key = |a,b,numbers: [u8;2]| {
            let targets = [window(a),window(b)];
            let plan = crate::workspace_atlas::prepare(&catalog,&targets[0],&targets,&numbers).unwrap();
            stage_page_key(&targets,Some(&plan))
        };
        let page = key(11,12,[1,4]);
        assert_eq!(page.0, crate::workspace_atlas::ATLAS_PID);
        assert_ne!(page.1 & 0x8000_0000, 0);
        assert_eq!(page, key(12,11,[4,1]));
        assert_ne!(page, key(11,13,[1,4]));
        assert_eq!(page, key(11,12,[1,2]));
        assert_eq!(page, key(12,11,[1,4]));
        assert_eq!(stage_page_key(&[window(11), window(12)], None), (STAGE_ATLAS_PID, 7));
    }

    #[test]
    fn resolves_catalog_sources_without_aliasing_displays_and_windows() {
        let cases = [
            (0, "", Some(CaptureSource::Desktop)),
            (0, "1", Some(CaptureSource::Desktop)),
            (0, "display:2", Some(CaptureSource::Display(2))),
            (0, "display:3", Some(CaptureSource::Display(3))),
            (0, "display:virtual:1280x800", Some(CaptureSource::VirtualDisplay(1280, 800))),
            (0, "browser:auto", Some(CaptureSource::AutoLaunchBrowser)),
            (81, "2", Some(CaptureSource::Window { pid: 81, id: 2 })),
            (0, "display:0", None),
            (0, "display:expired", None),
            (81, "display:2", None),
            (81, "browser:auto", None),
            (0, "display:virtual:321x800", None),
            (0, "display:virtual:4096x2050", None),
            (81, "", None),
        ];
        for (pid, id, expected) in cases {
            let target = RemoteWindowVideoTarget {
                pid,
                window_id: id.to_string(),
                app_bundle_id: if id.starts_with("display:virtual:") { Some("com.zterm.virtual-display".into()) } else { None },
                ..Default::default()
            };
            assert_eq!(capture_source(&target), expected, "pid={pid}, id={id}");
        }
        let mismatched = RemoteWindowVideoTarget { window_id: "display:virtual:1280x800".into(), ..Default::default() };
        assert_eq!(capture_source(&mismatched), None);
    }

    #[test]
    fn virtual_display_admission_allows_pure_and_single_adapted_app_only() {
        use zterm_protocol::RemoteWindowStreamTargetManifest;
        let v_src = Some(CaptureSource::VirtualDisplay(900, 1950));
        let app_manifest = RemoteWindowStreamTargetManifest {
            stream_target_id: "app-window:21652:2753030".into(),
            video_target: RemoteWindowVideoTarget {
                pid: 21652,
                window_id: "2753030".into(),
                ..Default::default()
            },
            ..Default::default()
        };
        let disp_manifest = RemoteWindowStreamTargetManifest {
            stream_target_id: "app-window:0:display:1".into(),
            video_target: RemoteWindowVideoTarget {
                pid: 0,
                window_id: "display:1".into(),
                ..Default::default()
            },
            ..Default::default()
        };
        let auto_browser_manifest = RemoteWindowStreamTargetManifest {
            stream_target_id: "app-window:0:browser:auto".into(),
            video_target: RemoteWindowVideoTarget {
                pid: 0,
                window_id: "browser:auto".into(),
                app_bundle_id: Some("com.citrolabs.ego.lite".into()),
                ..Default::default()
            },
            ..Default::default()
        };
        assert_eq!(virtual_stream_admission(v_src, &[]), Ok(None));
        assert_eq!(
            virtual_stream_admission(v_src, std::slice::from_ref(&app_manifest)),
            Ok(Some(VirtualAdaptedTarget::Window { pid: 21652, id: 2753030 }))
        );
        assert_eq!(
            virtual_stream_admission(v_src, std::slice::from_ref(&auto_browser_manifest)),
            Ok(Some(VirtualAdaptedTarget::AutoLaunchBrowser))
        );
        assert!(virtual_stream_admission(v_src, std::slice::from_ref(&disp_manifest)).is_err());
        assert!(virtual_stream_admission(v_src, &[app_manifest.clone(), app_manifest]).is_err());
        assert_eq!(virtual_stream_admission(Some(CaptureSource::Display(2)), &[disp_manifest.clone(), disp_manifest]), Ok(None));
        assert!(valid_virtual_display_size(1280, 800));
    }

    #[test]
    fn project_existing_atlas_layout_uses_encoder_dimensions_and_preserves_target_ids() {
        let existing_tiles = [[10, 100, 0, 0, 1045, 1002], [20, 200, 1045, 0, 900, 800]];
        let requested_layout = zterm_protocol::RemoteWindowTiledLayout {
            cols: 2,
            rows: 2,
            slots: vec![
                zterm_protocol::RemoteWindowTiledSlot {
                    target_id: "custom-target-a".to_string(),
                    pid: 10,
                    window_id: 100,
                    nx: 0.0,
                    ny: 0.0,
                    nw: 0.5,
                    nh: 0.5,
                },
                zterm_protocol::RemoteWindowTiledSlot {
                    target_id: "custom-target-b".to_string(),
                    pid: 20,
                    window_id: 200,
                    nx: 0.5,
                    ny: 0.0,
                    nw: 0.5,
                    nh: 0.5,
                },
            ],
            mask_rects: vec![],
        };
        let projected = project_existing_atlas_layout(
            (2090, 2004),
            &existing_tiles,
            Some(&requested_layout),
        )
        .expect("layout");
        assert_eq!(projected.slots.len(), 2);
        assert_eq!(projected.slots[0].target_id, "custom-target-a");
        assert!((projected.slots[0].nx - 0.0).abs() < 1e-9);
        assert!((projected.slots[0].nw - 0.5).abs() < 1e-9);
        assert!((projected.slots[0].nh - 0.5).abs() < 1e-9);
        assert_eq!(projected.slots[1].target_id, "custom-target-b");
        assert!((projected.slots[1].nx - 0.5).abs() < 1e-9);
        assert!((projected.slots[1].nw - (900.0 / 2090.0)).abs() < 1e-9);
    }

    #[test]
    fn concurrent_same_conn_candidate_collision_and_stage_transition_rules() {
        assert_eq!(slot_base_key("6:book/atlas/candidate/3m1itr"), "6:book/atlas");
        assert_eq!(slot_base_key("6:book/pane-5/candidate/iflh7p"), "6:book/pane-5");
        assert_eq!(
            decide_stage_transition_pending(false, false, true),
            StageTransitionPendingDecision::Allow
        );
        assert_eq!(
            decide_stage_transition_pending(true, true, true),
            StageTransitionPendingDecision::Allow
        );
        assert_eq!(
            decide_stage_transition_pending(true, true, false),
            StageTransitionPendingDecision::Reject
        );
        assert_eq!(
            decide_stage_transition_pending(true, false, true),
            StageTransitionPendingDecision::Reject
        );
    }

    #[test]
    fn atlas_placement_and_standalone_subsumption_tables_cover_all_cases() {
        assert_eq!(
            resolve_atlas_stage_placement_policy(true, false),
            AtlasStagePlacementPolicy::PreserveNativeLiveBounds
        );
        assert_eq!(
            resolve_atlas_stage_placement_policy(true, true),
            AtlasStagePlacementPolicy::StageOnDesktop
        );
        assert_eq!(
            resolve_atlas_stage_placement_policy(false, false),
            AtlasStagePlacementPolicy::StageOnDesktop
        );
        assert_eq!(
            resolve_atlas_stage_placement_policy(false, true),
            AtlasStagePlacementPolicy::StageOnDesktop
        );

        use crate::media_chips::StandaloneSubsumeHotInput;
        let base = StandaloneSubsumeHotInput {
            is_group_start: true,
            same_conn: true,
            slot_differs: true,
            stream_differs: true,
            active_overview: false,
            active_has_atlas: false,
            active_display_id: 0,
            active_requested_count: 1,
            active_focused_window_id: 42,
            member_overlap: true,
        };
        assert!(should_subsume_standalone_stream(base));
        assert!(!should_subsume_standalone_stream(StandaloneSubsumeHotInput { is_group_start: false, ..base }));
        assert!(!should_subsume_standalone_stream(StandaloneSubsumeHotInput { same_conn: false, ..base }));
        assert!(!should_subsume_standalone_stream(StandaloneSubsumeHotInput { slot_differs: false, ..base }));
        assert!(!should_subsume_standalone_stream(StandaloneSubsumeHotInput { stream_differs: false, ..base }));
        assert!(!should_subsume_standalone_stream(StandaloneSubsumeHotInput { active_overview: true, ..base }));
        assert!(!should_subsume_standalone_stream(StandaloneSubsumeHotInput { active_has_atlas: true, ..base }));
        assert!(!should_subsume_standalone_stream(StandaloneSubsumeHotInput { active_display_id: 2, ..base }));
        assert!(!should_subsume_standalone_stream(StandaloneSubsumeHotInput { active_requested_count: 2, ..base }));
        assert!(!should_subsume_standalone_stream(StandaloneSubsumeHotInput { active_focused_window_id: 0, ..base }));
        assert!(!should_subsume_standalone_stream(StandaloneSubsumeHotInput { member_overlap: false, ..base }));
    }

    #[test]
    fn rebind_request_windows_rebinds_offscreen_and_stale_apps_without_collisions() {
        let catalog = json!({
            "windows": [
                {
                    "pid": 443,
                    "windowId": "51",
                    "appBundleId": "com.googlecode.iterm2",
                    "ownerName": "iTerm2",
                    "title": "Profiles",
                    "isOnScreen": false
                },
                {
                    "pid": 443,
                    "windowId": "40",
                    "appBundleId": "com.googlecode.iterm2",
                    "ownerName": "iTerm2",
                    "title": "Default (tmux)",
                    "isOnScreen": true
                },
                {
                    "pid": 1234,
                    "windowId": "77",
                    "appBundleId": "com.google.antigravity",
                    "ownerName": "Antigravity",
                    "title": "workspace",
                    "isOnScreen": true
                },
                {
                    "pid": 1234,
                    "windowId": "78",
                    "appBundleId": "com.google.antigravity",
                    "ownerName": "Antigravity",
                    "title": "secondary",
                    "isOnScreen": true
                }
            ]
        });

        let make_manifest = |pid: i32, wid: &str, bundle: &str, owner: &str, title: &str| {
            zterm_protocol::RemoteWindowStreamTargetManifest {
                stream_target_id: format!("app-window:{pid}:{wid}"),
                video_target: RemoteWindowVideoTarget {
                    kind: "app-window".into(),
                    pid,
                    window_id: wid.into(),
                    app_bundle_id: Some(bundle.into()),
                    owner_name: Some(owner.into()),
                    title: title.into(),
                    ..Default::default()
                },
                ..Default::default()
            }
        };

        let make_req = |target: zterm_protocol::RemoteWindowStreamTargetManifest,
                        selected_targets: Vec<zterm_protocol::RemoteWindowStreamTargetManifest>| {
            RemoteWindowStreamStartRequestV2Payload {
                request_id: "req-1".into(),
                stream_id: "stream-1".into(),
                client_instance_id: None,
                takeover: None,
                purpose: None,
                media_plan: "single-focus".into(),
                media_plan_version: 2,
                target,
                selected_targets,
                fullscreen_app: None,
                ice_servers: Vec::new(),
                ice_transport_policy: None,
                evict_stream_id: None,
                join_group_id: None,
                audio_enabled: None,
                manual_connect: None,
                network_path_hint: None,
                network_priority_preference: None,
                probe_only: None,
                video_profile: zterm_protocol::RemoteWindowVideoProfile {
                    preferred_codec: None,
                    supported_codecs: None,
                    preference: "balanced".into(),
                    max_capture_width: 1920,
                    max_capture_height: 1080,
                    max_frame_age_ms: 200,
                    interaction_active: true,
                    overview_max_bitrate_bps: 1_000_000,
                    overview_max_frame_rate_fps: 10,
                    max_frame_rate_fps: 30,
                    max_bitrate_bps: 4_000_000,
                    keyframe_interval_sec: None,
                    cursor_mode: None,
                    game_mode: None,
                    video_paused: None,
                    user_initiated: None,
                },
            }
        };

        let mut req = make_req(
            make_manifest(443, "51", "com.googlecode.iterm2", "iTerm2", "Profiles"),
            vec![
                make_manifest(443, "51", "com.googlecode.iterm2", "iTerm2", "Profiles"),
                make_manifest(999, "888", "com.google.antigravity", "Antigravity", "old"),
                make_manifest(999, "889", "com.google.antigravity", "Antigravity", "old-2"),
            ],
        );

        rebind_request_windows_from_catalog(&catalog, &mut req);

        // Off-screen iTerm2 Profiles (wid=51) rebound to live on-screen wid=40 in both target & selected_targets.
        assert_eq!(req.target.video_target.pid, 443);
        assert_eq!(req.target.video_target.window_id, "40");
        assert_eq!(req.selected_targets[0].stream_target_id, "app-window:443:40");
        // Two stale Antigravity windows bind to two distinct live sibling windows without colliding.
        assert_eq!(req.selected_targets[1].stream_target_id, "app-window:1234:77");
        assert_eq!(req.selected_targets[2].stream_target_id, "app-window:1234:78");

        // Live exact on-screen window stays untouched.
        let mut live_req = make_req(
            make_manifest(1234, "78", "com.google.antigravity", "Antigravity", "secondary"),
            Vec::new(),
        );
        rebind_request_windows_from_catalog(&catalog, &mut live_req);
        assert_eq!(live_req.target.stream_target_id, "app-window:1234:78");

        // Off-screen wid=51 with missing bundle and alias owner "iTerm" rebinds to live wid=40 and updates bounds.
        let alias_catalog = json!({
            "windows": [
                {
                    "pid": 443,
                    "windowId": "51",
                    "appBundleId": "com.googlecode.iterm2",
                    "ownerName": "iTerm2",
                    "title": "Profiles",
                    "isOnScreen": false,
                    "frame": { "x": 908, "y": 38, "width": 900, "height": 1000 }
                },
                {
                    "pid": 443,
                    "windowId": "40",
                    "appBundleId": "com.googlecode.iterm2",
                    "ownerName": "iTerm2",
                    "title": "Default (rccv3) — ~",
                    "isOnScreen": true,
                    "frame": { "x": 1816, "y": 38, "width": 900, "height": 1000 }
                },
                {
                    "pid": 5200,
                    "windowId": "91",
                    "appBundleId": "com.google.antigravity",
                    "ownerName": "Antigravity",
                    "title": "workspace",
                    "isOnScreen": true,
                    "frame": { "x": 10, "y": 20, "width": 1200, "height": 800 }
                },
                {
                    "pid": 6200,
                    "windowId": "92",
                    "appBundleId": "com.google.gemini",
                    "ownerName": "Gemini",
                    "title": "Daily Brief",
                    "isOnScreen": true,
                    "frame": { "x": 30, "y": 40, "width": 1000, "height": 900 }
                }
            ]
        });
        let make_missing_bundle = |pid: i32, wid: &str, owner: &str, title: &str| {
            let mut m = make_manifest(pid, wid, "", owner, title);
            m.video_target.app_bundle_id = None;
            m
        };
        let mut iterm_alias_req = make_req(
            make_missing_bundle(443, "51", "iTerm", "Profiles"),
            Vec::new(),
        );
        rebind_request_windows_from_catalog(&alias_catalog, &mut iterm_alias_req);
        assert_eq!(iterm_alias_req.target.stream_target_id, "app-window:443:40");
        assert_eq!(iterm_alias_req.target.video_target.window_bounds_top_left_px.x, 1816.0);
        assert_eq!(iterm_alias_req.target.video_target.window_bounds_top_left_px.width, 900.0);

        // Cross-PID alias rebind ("Anti Gravity" -> "Antigravity", "Gemini Desktop" -> "Gemini").
        let mut cross_pid_req = make_req(
            make_missing_bundle(111, "11", "Anti Gravity", "old"),
            vec![
                make_missing_bundle(111, "11", "Anti Gravity", "old"),
                make_missing_bundle(222, "22", "Gemini Desktop", "old-gemini"),
            ],
        );
        rebind_request_windows_from_catalog(&alias_catalog, &mut cross_pid_req);
        assert_eq!(cross_pid_req.target.stream_target_id, "app-window:5200:91");
        assert_eq!(cross_pid_req.selected_targets[0].stream_target_id, "app-window:5200:91");
        assert_eq!(cross_pid_req.selected_targets[1].stream_target_id, "app-window:6200:92");
    }

    #[test]
    fn superset_atlas_lookup_and_subset_projection_share_smallest_live_encoder() {
        let atlas_pid = crate::workspace_atlas::ATLAS_PID;
        let k_four = EncoderKey { target_pid: atlas_pid, target_window_id: 0x8000_0004, target_display_id: 0, codec_id: 0 };
        let k_two_exact = EncoderKey { target_pid: atlas_pid, target_window_id: 0x8000_0002, target_display_id: 0, codec_id: 0 };
        let k_wedged = EncoderKey { target_pid: atlas_pid, target_window_id: 0x8000_0001, target_display_id: 0, codec_id: 0 };
        let tiles_four = [
            [10, 100, 0, 0, 1000, 1000],
            [20, 200, 1000, 0, 1000, 1000],
            [30, 300, 0, 1000, 1000, 1000],
            [40, 400, 1000, 1000, 1000, 1000],
        ];
        let tiles_two = [
            [10, 100, 0, 0, 1000, 1000],
            [30, 300, 1000, 0, 1000, 1000],
        ];

        // Prefers exact smaller live encoder over larger superset, skipping wedged/zero-sub/wrong-codec.
        let picked_exact = find_reusable_superset_atlas_key(
            &[
                (k_four, &tiles_four[..], true, false),
                (k_wedged, &tiles_two[..], true, true),
                (k_two_exact, &tiles_two[..], true, false),
            ],
            0,
            &[(10, 100), (30, 300)],
        );
        assert_eq!(picked_exact, Some(k_two_exact));

        // When exact encoder absent, shares the active 4-window superset encoder.
        let picked_superset = find_reusable_superset_atlas_key(
            &[
                (k_four, &tiles_four[..], true, false),
                (k_two_exact, &tiles_two[..], false, false),
            ],
            0,
            &[(10, 100), (30, 300)],
        );
        assert_eq!(picked_superset, Some(k_four));

        // Wrong codec: H.264 superset is reusable for HEVC requester (fallback priority 1).
        assert_eq!(
            find_reusable_superset_atlas_key(&[(k_four, &tiles_four[..], true, false)], 1, &[(10, 100), (30, 300)]),
            Some(k_four)
        );
        // Wrong codec: HEVC superset is NOT reusable for H.264 requester.
        let k_four_hevc = EncoderKey { codec_id: 1, ..k_four };
        assert_eq!(
            find_reusable_superset_atlas_key(&[(k_four_hevc, &tiles_four[..], true, false)], 0, &[(10, 100), (30, 300)]),
            None
        );
        // Prefers exact HEVC match over H.264 fallback when both exist.
        assert_eq!(
            find_reusable_superset_atlas_key(
                &[
                    (k_four, &tiles_four[..], true, false),
                    (k_four_hevc, &tiles_four[..], true, false),
                ],
                1,
                &[(10, 100), (30, 300)],
            ),
            Some(k_four_hevc)
        );

        assert_eq!(parse_active_group_id("app-group:-11:3650797821:0"), Some((-11, 3650797821, 0)));
        assert_eq!(parse_active_group_id("standalone-app:123:456:0"), Some((123, 456, 0)));
        assert_eq!(parse_active_group_id("display:0:0:1"), Some((0, 0, 1)));
        assert_eq!(parse_active_group_id("unknown:1:2:0"), None);
        assert_eq!(parse_active_group_id("app-group:-11:abc:0"), None);
        assert_eq!(parse_active_group_id("app-group:-11:1:0:extra"), None);

        // Subset layout projection filters [A, B, C, D] down to requested [A, C] with exact canvas coordinates.
        let req_layout = zterm_protocol::RemoteWindowTiledLayout {
            cols: 2,
            rows: 1,
            slots: vec![
                zterm_protocol::RemoteWindowTiledSlot {
                    target_id: "app-window:10:100".into(),
                    pid: 10,
                    window_id: 100,
                    nx: 0.0,
                    ny: 0.0,
                    nw: 0.5,
                    nh: 1.0,
                },
                zterm_protocol::RemoteWindowTiledSlot {
                    target_id: "app-window:30:300".into(),
                    pid: 30,
                    window_id: 300,
                    nx: 0.5,
                    ny: 0.0,
                    nw: 0.5,
                    nh: 1.0,
                },
            ],
            mask_rects: vec![],
        };
        let projected = project_existing_atlas_layout((2000, 2000), &tiles_four, Some(&req_layout)).expect("subset layout");
        assert_eq!(projected.slots.len(), 2);
        assert_eq!(projected.slots[0].target_id, "app-window:10:100");
        assert!((projected.slots[0].nx - 0.0).abs() < 1e-9);
        assert!((projected.slots[0].ny - 0.0).abs() < 1e-9);
        assert_eq!(projected.slots[1].target_id, "app-window:30:300");
        assert!((projected.slots[1].nx - 0.0).abs() < 1e-9);
        assert!((projected.slots[1].ny - 0.5).abs() < 1e-9);
        assert!((projected.slots[1].nw - 0.5).abs() < 1e-9);
        assert!((projected.slots[1].nh - 0.5).abs() < 1e-9);
    }
}

pub(crate) const STREAM_HEARTBEAT_INTERVAL_SECS: u64 = 45;
pub(crate) const STREAM_MAX_MISSED_HEARTBEATS: u32 = 3;

#[cfg(test)]
mod watchdog_tests {
    use super::*;

    #[test]
    fn heartbeat_liveness_closes_only_after_three_consecutive_misses() {
        assert!((30..=60).contains(&STREAM_HEARTBEAT_INTERVAL_SECS));
        assert_eq!(STREAM_MAX_MISSED_HEARTBEATS, 3);
        assert_eq!(resolve_stream_heartbeat_action(0), StreamHeartbeatAction::KeepAlive);
        assert_eq!(resolve_stream_heartbeat_action(1), StreamHeartbeatAction::KeepAlive);
        assert_eq!(resolve_stream_heartbeat_action(2), StreamHeartbeatAction::KeepAlive);
        assert_eq!(resolve_stream_heartbeat_action(3), StreamHeartbeatAction::CloseExpired);
        assert_eq!(resolve_stream_heartbeat_action(4), StreamHeartbeatAction::CloseExpired);
    }

    #[test]
    fn group_conflict_candidates_and_shared_group_mutation_tables_cover_all_cases() {
        assert_eq!(
            decide_group_conflict_candidates(true, false),
            GroupConflictCandidateAction::IncludeActiveAndSuggested
        );
        assert_eq!(
            decide_group_conflict_candidates(true, true),
            GroupConflictCandidateAction::IncludeActiveOnly
        );
        assert_eq!(
            decide_group_conflict_candidates(false, false),
            GroupConflictCandidateAction::IncludeActiveOnly
        );

        let active_group = json!({
            "groupId": "app-group:-11:100:0",
            "kind": "app-group",
            "members": [
                { "targetId": "app-window:1:10", "pid": 1, "windowId": "10", "title": "A" },
                { "targetId": "app-window:2:20", "pid": 2, "windowId": "20", "title": "B" },
            ]
        });
        let same_suggestion = vec![
            (2, 20, "app-window:2:20".into(), "B".into()),
            (1, 10, "app-window:1:10".into(), "A".into()),
        ];
        assert_eq!(
            build_conflict_groups_with_suggestion(vec![active_group.clone()], Some(same_suggestion)).len(),
            1
        );
        let diff_suggestion = vec![
            (1, 10, "app-window:1:10".into(), "A".into()),
            (3, 30, "app-window:3:30".into(), "C".into()),
        ];
        let merged = build_conflict_groups_with_suggestion(vec![active_group], Some(diff_suggestion));
        assert_eq!(merged.len(), 2);
        assert_eq!(merged[1]["suggested"], true);
        assert_eq!(merged[1]["kind"], "app-group");

        assert_eq!(
            decide_shared_group_mutation(true, true, true, true, true),
            SharedGroupMutationAction::MigrateSiblingsInPlace
        );
        assert_eq!(
            decide_shared_group_mutation(true, true, true, true, false),
            SharedGroupMutationAction::KeepSeparate
        );
        assert_eq!(
            decide_shared_group_mutation(true, false, true, true, true),
            SharedGroupMutationAction::KeepSeparate
        );
        assert_eq!(
            decide_shared_group_mutation(false, true, true, true, true),
            SharedGroupMutationAction::KeepSeparate
        );
    }

    #[test]
    fn stream_start_failure_policy_table_and_tcc_classifier_are_exhaustive() {
        for is_group in [false, true] {
            for has_live in [false, true] {
                let tcc = resolve_stream_start_failure_plan(
                    StreamStartFailureKind::ScreenRecordingPermissionDenied,
                    is_group,
                    has_live,
                );
                assert_eq!(tcc.code, "remote_window_screen_recording_denied");
                assert!(!tcc.attach_live_groups);
                assert!(!tcc.allow_suggested_group);

                let budget = resolve_stream_start_failure_plan(
                    StreamStartFailureKind::EncoderBudgetExceeded,
                    is_group,
                    has_live,
                );
                assert_eq!(budget.code, "remote_window_encoder_budget_exceeded");
                assert_eq!(budget.attach_live_groups, has_live);
                assert!(!budget.allow_suggested_group);

                let group_conflict = resolve_stream_start_failure_plan(
                    StreamStartFailureKind::GroupConflict,
                    is_group,
                    has_live,
                );
                if is_group {
                    assert_eq!(group_conflict.code, "remote_window_group_conflict");
                    assert!(group_conflict.attach_live_groups);
                    assert!(group_conflict.allow_suggested_group);
                } else {
                    assert_eq!(group_conflict.code, "remote_window_source_unavailable");
                    assert!(!group_conflict.attach_live_groups);
                    assert!(!group_conflict.allow_suggested_group);
                }

                let pending = resolve_stream_start_failure_plan(
                    StreamStartFailureKind::ForeignPendingLayout,
                    is_group,
                    has_live,
                );
                if is_group && has_live {
                    assert_eq!(pending.code, "remote_window_group_conflict");
                    assert!(pending.attach_live_groups);
                } else {
                    assert_eq!(pending.code, "remote_window_source_unavailable");
                    assert!(!pending.attach_live_groups);
                }
                assert!(!pending.allow_suggested_group);

                for (kind, expected_code) in [
                    (StreamStartFailureKind::SourceUnavailable, "remote_window_source_unavailable"),
                    (StreamStartFailureKind::StartFailed, "remote_window_start_failed"),
                    (StreamStartFailureKind::TurnUnavailable, "remote_window_turn_unavailable"),
                    (
                        StreamStartFailureKind::SubscriptionBudgetExceeded,
                        "remote_window_subscription_budget_exceeded",
                    ),
                    (StreamStartFailureKind::EncoderPolicyError, "remote_window_encoder_policy_error"),
                ] {
                    let plan = resolve_stream_start_failure_plan(kind, is_group, has_live);
                    assert_eq!(plan.code, expected_code);
                    assert!(!plan.attach_live_groups);
                    assert!(!plan.allow_suggested_group);
                }
            }
        }

        assert!(is_screen_recording_tcc_error(
            "ScreenCaptureKit start failed: The user declined TCCs for application, window, display capture"
        ));
        assert!(is_screen_recording_tcc_error("Screen Recording permission required"));
        assert!(is_screen_recording_tcc_error("Display capture not permitted"));
        assert!(!is_screen_recording_tcc_error("Window closed by user"));
        assert!(!is_screen_recording_tcc_error("ICE negotiation timeout"));
    }

    #[tokio::test]
    async fn clone_atlas_meta_to_key_does_not_self_deadlock() {
        let old_key = EncoderKey {
            target_pid: crate::workspace_atlas::ATLAS_PID,
            target_window_id: 100,
            target_display_id: 0,
            codec_id: 0,
        };
        let new_key = EncoderKey {
            target_window_id: 0x8000_0065,
            ..old_key
        };
        let meta = crate::workspace_atlas::AtlasMeta {
            members: vec![(10, 100, "app-window:10:100".into(), 800, 600)],
            cols: 1,
            rows: 1,
            primary: (10, 100),
            primaries: vec![(10, 100)],
            mode: crate::workspace_atlas::AtlasPackingMode::UniformNative,
            secondary_fps_divisor: 1,
            policy_override: crate::workspace_atlas::AtlasPolicyOverride::Auto,
        };
        let metas = tokio::sync::Mutex::new(std::collections::HashMap::from([(old_key, meta.clone())]));

        let copied = tokio::time::timeout(
            std::time::Duration::from_secs(2),
            clone_atlas_meta_to_key(&metas, old_key, new_key),
        )
        .await
        .expect("clone_atlas_meta_to_key must not deadlock on atlas_metas mutex");
        assert!(copied);

        let guard = metas.lock().await;
        assert!(guard.contains_key(&old_key));
        let cloned = guard.get(&new_key).expect("new_key must receive cloned AtlasMeta");
        assert_eq!(cloned.primary, meta.primary);
        assert_eq!(cloned.mode, meta.mode);
        assert_eq!(cloned.members.len(), 1);
    }

    #[test]
    fn sync_offer_atlas_overwrites_stale_uniform_layout_and_suppresses_joining_broadcast() {
        let stale_layout = zterm_protocol::RemoteWindowTiledLayout {
            cols: 2,
            rows: 2,
            slots: vec![zterm_protocol::RemoteWindowTiledSlot {
                pid: 10,
                window_id: 100,
                target_id: "app-window:10:100".into(),
                nx: 0.0,
                ny: 0.0,
                nw: 0.5,
                nh: 0.5,
            }],
            mask_rects: vec![],
        };
        let reconciled_layout = zterm_protocol::RemoteWindowTiledLayout {
            cols: 2,
            rows: 1,
            slots: vec![zterm_protocol::RemoteWindowTiledSlot {
                pid: 10,
                window_id: 100,
                target_id: "app-window:10:100".into(),
                nx: 0.0,
                ny: 0.0,
                nw: 0.6,
                nh: 1.0,
            }],
            mask_rects: vec![],
        };
        let (w, h, layout) = sync_offer_atlas_from_active(
            2700,
            2000,
            Some(stale_layout),
            1800,
            1000,
            Some(&reconciled_layout),
        );
        assert_eq!((w, h), (1800, 1000));
        let updated = layout.expect("reconciled layout must be preserved");
        assert_eq!(updated.cols, 2);
        assert_eq!(updated.rows, 1);
        assert_eq!(updated.slots[0].nw, 0.6);

        let (kept_w, kept_h, kept_layout) =
            sync_offer_atlas_from_active(2700, 2000, Some(reconciled_layout), 0, 0, None);
        assert_eq!((kept_w, kept_h), (2700, 2000));
        assert!(kept_layout.is_some());

        assert!(!should_broadcast_atlas_layout_to_stream("stream-join", Some("stream-join")));
        assert!(should_broadcast_atlas_layout_to_stream("stream-peer", Some("stream-join")));
        assert!(should_broadcast_atlas_layout_to_stream("stream-peer", None));
    }

    #[test]
    fn align_tiled_layout_to_plan_reorders_slots_and_preserves_extra_tiles() {
        let layout = zterm_protocol::RemoteWindowTiledLayout {
            cols: 3,
            rows: 2,
            slots: vec![
                zterm_protocol::RemoteWindowTiledSlot {
                    pid: 30,
                    window_id: 300,
                    target_id: "app-window:30:300".into(),
                    nx: 0.66,
                    ny: 0.0,
                    nw: 0.33,
                    nh: 0.5,
                },
                zterm_protocol::RemoteWindowTiledSlot {
                    pid: 20,
                    window_id: 200,
                    target_id: "app-window:20:200".into(),
                    nx: 0.33,
                    ny: 0.0,
                    nw: 0.33,
                    nh: 0.5,
                },
                zterm_protocol::RemoteWindowTiledSlot {
                    pid: 10,
                    window_id: 100,
                    target_id: "app-window:10:100".into(),
                    nx: 0.0,
                    ny: 0.0,
                    nw: 0.33,
                    nh: 0.5,
                },
            ],
            mask_rects: vec![],
        };
        let plan_windows = vec![
            (10, 100, "app-window:10:100".to_string()),
            (20, 200, "app-window:20:200".to_string()),
        ];
        let aligned = align_tiled_layout_to_plan(&plan_windows, layout);
        assert_eq!(aligned.cols, 3);
        assert_eq!(aligned.rows, 2);
        assert_eq!(aligned.slots.len(), 3);
        assert_eq!(aligned.slots[0].pid, 10);
        assert_eq!(aligned.slots[0].nx, 0.0);
        assert_eq!(aligned.slots[1].pid, 20);
        assert_eq!(aligned.slots[1].nx, 0.33);
        assert_eq!(aligned.slots[2].pid, 30);
        assert_eq!(aligned.slots[2].nx, 0.66);
    }

    #[cfg(not(target_os = "linux"))]
    #[test]
    fn fit_capture_resolution_preserves_requested_resolution_for_all_modes_on_desktop_hosts() {
        for is_smooth in [false, true] {
            for relay_only in [false, true] {
                assert_eq!(
                    fit_capture_resolution_for_host(1920, 1080, None, is_smooth, relay_only, false),
                    (1920, 1080)
                );
                assert_eq!(
                    fit_capture_resolution_for_host(2560, 1440, None, is_smooth, relay_only, false),
                    (2560, 1440)
                );
                assert_eq!(
                    fit_capture_resolution_for_host(900, 1000, None, is_smooth, relay_only, false),
                    (900, 1000)
                );
            }
        }
    }

    #[test]
    fn resolve_virtual_display_capture_size_uses_actual_bounds_and_never_upscales() {
        // Non-virtual display delegates to fallback unchanged.
        assert_eq!(
            resolve_virtual_display_capture_size(false, None, Some((0.0, 0.0, 500.0, 600.0)), 1920, 1080, (1280, 720)),
            (1280, 720)
        );
        // 500x600 manual virtual display stays exact even when client profile caps are much larger.
        assert_eq!(
            resolve_virtual_display_capture_size(
                false,
                Some((500, 600)),
                Some((0.0, 0.0, 500.0, 600.0)),
                1080,
                1920,
                (1080, 1920),
            ),
            (500, 600)
        );
        assert_eq!(
            resolve_virtual_display_capture_size(
                false,
                Some((500, 600)),
                Some((0.0, 0.0, 500.0, 600.0)),
                1920,
                1080,
                (1920, 1080),
            ),
            (500, 600)
        );
        // Smaller client cap downscales proportionally without distortion (even dims, >= 320x240).
        assert_eq!(
            resolve_virtual_display_capture_size(
                false,
                Some((500, 600)),
                Some((0.0, 0.0, 500.0, 600.0)),
                376,
                450,
                (1920, 1080),
            ),
            (374, 450)
        );
        // Falls back to requested virtual dims if display_bounds is missing.
        assert_eq!(
            resolve_virtual_display_capture_size(
                false,
                Some((500, 600)),
                None,
                1920,
                1080,
                (1920, 1080),
            ),
            (500, 600)
        );
    }
}

fn should_broadcast_atlas_layout_to_stream(sid: &str, suppress_sid: Option<&str>) -> bool {
    suppress_sid != Some(sid)
}

fn sync_offer_atlas_from_active(
    canvas_w: u32,
    canvas_h: u32,
    tiled_layout: Option<zterm_protocol::RemoteWindowTiledLayout>,
    active_w: u32,
    active_h: u32,
    active_layout: Option<&zterm_protocol::RemoteWindowTiledLayout>,
) -> (u32, u32, Option<zterm_protocol::RemoteWindowTiledLayout>) {
    let next_w = if active_w > 0 && active_h > 0 { active_w } else { canvas_w };
    let next_h = if active_w > 0 && active_h > 0 { active_h } else { canvas_h };
    let next_layout = active_layout.cloned().or(tiled_layout);
    (next_w, next_h, next_layout)
}

fn align_tiled_layout_to_plan(
    plan_windows: &[(i32, u32, String)],
    mut layout: zterm_protocol::RemoteWindowTiledLayout,
) -> zterm_protocol::RemoteWindowTiledLayout {
    let mut ordered = Vec::with_capacity(layout.slots.len());
    for (pid, wid, target_id) in plan_windows {
        if let Some(pos) = layout.slots.iter().position(|slot| {
            slot.pid == *pid && slot.window_id == *wid && slot.target_id == *target_id
        }) {
            ordered.push(layout.slots.remove(pos));
        }
    }
    ordered.extend(layout.slots);
    layout.slots = ordered;
    layout
}

async fn clone_atlas_meta_to_key(
    metas: &tokio::sync::Mutex<std::collections::HashMap<EncoderKey, crate::workspace_atlas::AtlasMeta>>,
    old_key: EncoderKey,
    new_key: EncoderKey,
) -> bool {
    let mut guard = metas.lock().await;
    if let Some(meta) = guard.get(&old_key).cloned() {
        guard.insert(new_key, meta);
        true
    } else {
        false
    }
}

struct EncoderBudgetErrorExtra {
    max_encoders: usize,
    active_streams: Vec<Value>,
}

async fn collect_current_live_groups(state: &Arc<AppState>) -> Vec<Value> {
    let cached_windows = state.targets_cache.lock().ok().and_then(|guard| {
        guard
            .as_ref()
            .and_then(|(_, val)| val.get("windows").and_then(Value::as_array).cloned())
    });
    crate::collect_live_active_encoder_groups(state, cached_windows.as_deref()).await
}

fn send_window_error(outbox: &crate::encoder_pool::OutboundWsTx, payload: Value) {
    let _ = outbox.send(json!({
        "type": "remote-window-error",
        "payload": payload,
    }));
}

fn stream_error_payload(
    request: &RemoteWindowStreamStartRequestV2Payload,
    code: &str,
    message: &str,
) -> Value {
    json!({
        "requestId": request.request_id,
        "streamId": request.stream_id,
        "code": code,
        "message": message,
    })
}

fn send_stream_error(
    request: &RemoteWindowStreamStartRequestV2Payload,
    outbox: &crate::encoder_pool::OutboundWsTx,
    code: &str,
    message: &str,
) {
    send_window_error(outbox, stream_error_payload(request, code, message));
}

#[allow(clippy::too_many_arguments)]
async fn emit_stream_start_failure(
    request: &RemoteWindowStreamStartRequestV2Payload,
    outbox: &crate::encoder_pool::OutboundWsTx,
    state: &Arc<AppState>,
    kind: StreamStartFailureKind,
    is_group_request: bool,
    message: &str,
    empty_groups_message: Option<&str>,
    suggested_members: Option<Vec<(i32, u32, String, String)>>,
    encoder_budget_extra: Option<EncoderBudgetErrorExtra>,
) {
    let live_groups = match kind {
        StreamStartFailureKind::EncoderBudgetExceeded
        | StreamStartFailureKind::GroupConflict
        | StreamStartFailureKind::ForeignPendingLayout => collect_current_live_groups(state).await,
        _ => Vec::new(),
    };
    let plan = resolve_stream_start_failure_plan(kind, is_group_request, !live_groups.is_empty());
    let conflict_groups = if plan.allow_suggested_group {
        build_conflict_groups_with_suggestion(live_groups, suggested_members)
    } else if plan.attach_live_groups {
        live_groups
    } else {
        Vec::new()
    };
    let effective_message = if conflict_groups.is_empty() {
        empty_groups_message.unwrap_or(message)
    } else {
        message
    };
    tracing::warn!(
        request_id = %request.request_id,
        stream_id = %request.stream_id,
        code = plan.code,
        ?kind,
        is_group_request,
        active_group_count = conflict_groups.len(),
        message = effective_message,
        "rejecting remote window stream start"
    );
    let mut payload = stream_error_payload(request, plan.code, effective_message);
    if !conflict_groups.is_empty() {
        payload["activeGroups"] = json!(conflict_groups);
    }
    if let Some(extra) = encoder_budget_extra {
        payload["maxEncoders"] = json!(extra.max_encoders);
        payload["activeStreams"] = json!(extra.active_streams);
    }
    send_window_error(outbox, payload);
}

fn reject_unavailable_source(
    request: &RemoteWindowStreamStartRequestV2Payload,
    outbox: &crate::encoder_pool::OutboundWsTx,
    message: &str,
) {
    tracing::warn!(
        request_id = %request.request_id,
        stream_id = %request.stream_id,
        message,
        "rejecting remote window stream start"
    );
    send_stream_error(request, outbox, "remote_window_source_unavailable", message);
}

const SCREEN_RECORDING_DENIED_MESSAGE: &str =
    "主机未授予“屏幕录制”权限，请在主机「系统设置 → 隐私与安全性 → 屏幕录制」中允许 ZTerm 并重启服务。";

async fn handle_capture_open_error(
    request: &RemoteWindowStreamStartRequestV2Payload,
    outbox: &crate::encoder_pool::OutboundWsTx,
    state: &Arc<AppState>,
    err: CaptureOpenError,
) {
    let err_str = err.to_string();
    tracing::warn!(
        request_id = %request.request_id,
        stream_id = %request.stream_id,
        error = %err_str,
        is_startup = err.is_startup(),
        "could not open selected capture source"
    );
    if is_screen_recording_tcc_error(&err_str)
        || (cfg!(target_os = "macos") && !crate::query_tcc_permissions().1)
    {
        emit_stream_start_failure(
            request,
            outbox,
            state,
            StreamStartFailureKind::ScreenRecordingPermissionDenied,
            false,
            SCREEN_RECORDING_DENIED_MESSAGE,
            None,
            None,
            None,
        )
        .await;
    } else if err.is_startup() {
        emit_stream_start_failure(
            request,
            outbox,
            state,
            StreamStartFailureKind::SourceUnavailable,
            false,
            "无法打开所选来源，请刷新来源列表后重试。",
            None,
            None,
            None,
        )
        .await;
    } else {
        emit_stream_start_failure(
            request,
            outbox,
            state,
            StreamStartFailureKind::StartFailed,
            false,
            &err_str,
            None,
            None,
            None,
        )
        .await;
    }
}

fn apply_atlas_strategy_from_state(state: &Arc<AppState>, cap: &Arc<CaptureVtSession>) {
    let atlas_strategy = state
        .desktop_stage
        .lock()
        .map_or(crate::workspace_atlas::AtlasBandwidthStrategy::PrimaryHighFps, |g| {
            g.font_tier_config().atlas_bandwidth_strategy
        });
    let spec = crate::workspace_atlas::resolve_atlas_bandwidth_strategy(atlas_strategy);
    cap.set_atlas_strategy(
        spec.strategy.code(),
        spec.secondary_fps_divisor,
        spec.allow_dynamic_resolution_scale,
    );
}

#[derive(Debug)]
enum CaptureOpenError {
    Start(anyhow::Error),
    Startup(anyhow::Error),
}

impl CaptureOpenError {
    fn is_startup(&self) -> bool {
        matches!(self, Self::Startup(_))
    }
}

impl std::fmt::Display for CaptureOpenError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Start(error) | Self::Startup(error) => error.fmt(f),
        }
    }
}

async fn open_capture_session(
    capture_cfg: CaptureConfig,
    capture_budget: (u32, u32),
    tiles: &[[u32; 6]],
    startup_timeout_ms: u32,
) -> Result<Arc<CaptureVtSession>, CaptureOpenError> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    let started = CaptureVtSession::start_with_tiles(capture_cfg, capture_budget, tiles);
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let started = {
        let _ = (capture_budget, tiles, startup_timeout_ms);
        CaptureVtSession::start(capture_cfg)
    };
    let (cap, _default_slot) = started.map_err(CaptureOpenError::Start)?;
    let arc_cap = Arc::new(cap);
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        let opening_capture = Arc::clone(&arc_cap);
        let startup = tokio::task::spawn_blocking(move || opening_capture.wait_for_startup(startup_timeout_ms))
            .await
            .map_err(anyhow::Error::from)
            .and_then(|result| result);
        if let Err(error) = startup {
            crate::encoder_pool::drop_captures_blocking(vec![arc_cap]).await;
            return Err(CaptureOpenError::Startup(error));
        }
    }
    Ok(arc_cap)
}

fn shared_atlas_capture_config(
    state: &Arc<AppState>,
    encoder_key: EncoderKey,
    canvas: (u32, u32),
    applied_demand: EncodingDemand,
    audio_enabled: bool,
    is_lan_direct: bool,
) -> CaptureConfig {
    CaptureConfig {
        codec: if encoder_key.codec_id == 1 { VideoCodec::Hevc } else { VideoCodec::H264 },
        width: canvas.0,
        height: canvas.1,
        fps: applied_demand.fps.clamp(10, 144),
        bitrate_bps: applied_demand.bitrate_bps.max(500_000),
        keyframe_interval_sec: applied_demand.gop.clamp(1, 30),
        target_pid: crate::workspace_atlas::ATLAS_PID,
        target_window_id: encoder_key.target_window_id,
        target_display_id: encoder_key.target_display_id,
        crop_x: 0.0,
        crop_y: 0.0,
        crop_w: 0.0,
        crop_h: 0.0,
        shows_cursor: applied_demand.shows_cursor,
        game_mode: applied_demand.game_mode,
        is_lan_direct,
    }
}

fn build_active_group_id(encoder_key: EncoderKey) -> String {
    format!(
        "app-group:{}:{}:{}",
        encoder_key.target_pid, encoder_key.target_window_id, encoder_key.target_display_id
    )
}

fn build_members_json(
    catalog_windows: Option<&[Value]>,
    windows: &[(i32, u32, String)],
) -> Vec<Value> {
    windows
        .iter()
        .map(|(pid, wid, tid)| {
            let title = crate::lookup_catalog_window_title(catalog_windows, *pid, *wid, tid);
            json!({
                "targetId": tid,
                "pid": *pid,
                "windowId": wid.to_string(),
                "title": title,
            })
        })
        .collect()
}

fn build_conflict_groups_with_suggestion(
    mut active_groups: Vec<Value>,
    suggested_members: Option<Vec<(i32, u32, String, String)>>,
) -> Vec<Value> {
    let matches_active = suggested_members.as_ref().is_some_and(|suggested| {
        let mut req_set: Vec<(i32, u32)> = suggested.iter().map(|(p, w, _, _)| (*p, *w)).collect();
        req_set.sort_unstable();
        active_groups.iter().any(|group| {
            if group.get("kind").and_then(Value::as_str) != Some("app-group") {
                return false;
            }
            let Some(members) = group.get("members").and_then(Value::as_array) else {
                return false;
            };
            let mut act_set: Vec<(i32, u32)> = members
                .iter()
                .filter_map(|m| {
                    let p = m.get("pid").and_then(Value::as_i64)? as i32;
                    let w = m.get("windowId").and_then(Value::as_str)?.parse::<u32>().ok()?;
                    Some((p, w))
                })
                .collect();
            act_set.sort_unstable();
            act_set == req_set
        })
    });
    if decide_group_conflict_candidates(suggested_members.is_some(), matches_active)
        == GroupConflictCandidateAction::IncludeActiveAndSuggested
    {
        if let Some(members) = suggested_members {
            let mut hash: u32 = 2166136261;
            for (p, w, _, _) in &members {
                hash = (hash ^ (*p as u32)).wrapping_mul(16777619);
                hash = (hash ^ *w).wrapping_mul(16777619);
            }
            let members_json: Vec<Value> = members
                .iter()
                .map(|(p, w, tid, title)| {
                    json!({
                        "targetId": tid,
                        "pid": *p,
                        "windowId": w.to_string(),
                        "title": title,
                    })
                })
                .collect();
            active_groups.push(json!({
                "groupId": format!("suggested-app-group:{hash:08x}"),
                "kind": "app-group",
                "title": format!("主机支持的组合 ({} 个窗口)", members.len()),
                "subscriberCount": 0,
                "streamIds": [],
                "width": 0,
                "height": 0,
                "fps": 0,
                "bitrateBps": 0,
                "suggested": true,
                "members": members_json,
            }));
        }
    }
    active_groups
}

fn row_is_live_on_screen(row: &Value) -> bool {
    row.get("isOnScreen").and_then(Value::as_bool) != Some(false)
}

fn row_pid_wid(row: &Value) -> Option<(i32, u32)> {
    let pid = i32::try_from(row.get("pid").and_then(Value::as_i64)?).ok()?;
    let wid = row.get("windowId").and_then(Value::as_str)?.parse::<u32>().ok()?;
    (pid > 0 && wid > 0).then_some((pid, wid))
}

fn is_excluded_rebind_bundle(bundle: &str) -> bool {
    matches!(bundle, "com.zterm.desktop" | "com.zterm.virtual-display")
}

struct CanonicalAppAliasRule {
    canonical_key: &'static str,
    aliases: &'static [&'static str],
    bundle_ids: &'static [&'static str],
}

const CANONICAL_APP_ALIAS_RULES: &[CanonicalAppAliasRule] = &[
    CanonicalAppAliasRule {
        canonical_key: "antigravity",
        aliases: &["antigravity", "anti gravity", "anti-gravity", "anti_gravity"],
        bundle_ids: &["com.google.antigravity", "com.antigravity.app"],
    },
    CanonicalAppAliasRule {
        canonical_key: "gemini-desktop",
        aliases: &["gemini", "gemini desktop", "gemini-desktop", "google gemini"],
        bundle_ids: &["com.google.gemini", "com.gemini.desktop"],
    },
    CanonicalAppAliasRule {
        canonical_key: "google-chrome",
        aliases: &["google chrome", "chrome", "google-chrome", "chromium", "google-chrome-stable"],
        bundle_ids: &["com.google.chrome", "org.chromium.chromium", "google-chrome", "chromium"],
    },
    CanonicalAppAliasRule {
        canonical_key: "iterm2",
        aliases: &["iterm", "iterm2", "iterm 2"],
        bundle_ids: &["com.googlecode.iterm2"],
    },
    CanonicalAppAliasRule {
        canonical_key: "wechat",
        aliases: &["wechat", "weixin", "微信"],
        bundle_ids: &["com.tencent.xinwechat"],
    },
    CanonicalAppAliasRule {
        canonical_key: "visual-studio-code",
        aliases: &["visual studio code", "vscode", "vs code", "code"],
        bundle_ids: &["com.microsoft.vscode", "code"],
    },
    CanonicalAppAliasRule {
        canonical_key: "zterm",
        aliases: &["zterm", "zterm mac", "zterm-mac"],
        bundle_ids: &["com.zterm.mac", "com.jsonstudio.zterm"],
    },
    CanonicalAppAliasRule {
        canonical_key: "cursor",
        aliases: &["cursor"],
        bundle_ids: &["com.todesktop.230313mzl4w4u92", "cursor"],
    },
    CanonicalAppAliasRule {
        canonical_key: "finder",
        aliases: &["finder", "访达"],
        bundle_ids: &["com.apple.finder"],
    },
    CanonicalAppAliasRule {
        canonical_key: "deepseek-harness",
        aliases: &["deepseek harness", "deepseek-harness"],
        bundle_ids: &[],
    },
];

fn collapse_app_token(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut prev_space = true;
    for ch in raw.trim().chars() {
        if ch.is_whitespace() || ch == '_' || ch == '-' {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            for lc in ch.to_lowercase() {
                out.push(lc);
            }
            prev_space = false;
        }
    }
    if out.ends_with(' ') {
        out.pop();
    }
    out
}

fn clean_app_name_candidate(raw: &str) -> String {
    let trimmed = raw.trim();
    let head = trimmed.split(" · ").next().unwrap_or(trimmed).trim();
    let lower = head.to_lowercase();
    if lower.ends_with(".app") || lower.ends_with(".exe") {
        head[..head.len() - 4].trim().to_string()
    } else {
        head.to_string()
    }
}

fn canonical_app_key(owner_or_title: Option<&str>, bundle: Option<&str>) -> Option<&'static str> {
    if let Some(b) = bundle.map(str::trim).filter(|s| !s.is_empty()) {
        let lower_b = b.to_lowercase();
        if lower_b != "unknown-app" {
            if let Some(rule) = CANONICAL_APP_ALIAS_RULES
                .iter()
                .find(|r| r.bundle_ids.iter().any(|id| *id == lower_b))
            {
                return Some(rule.canonical_key);
            }
        }
    }
    let raw = owner_or_title?;
    let candidates = [
        clean_app_name_candidate(raw),
        raw.rsplit(" — ").next().map(str::trim).unwrap_or("").to_string(),
    ];
    for cand in candidates {
        if cand.is_empty() {
            continue;
        }
        let collapsed = collapse_app_token(&cand);
        let compact: String = collapsed.chars().filter(|c| *c != ' ').collect();
        if let Some(rule) = CANONICAL_APP_ALIAS_RULES.iter().find(|r| {
            r.aliases.iter().any(|alias| {
                let a = collapse_app_token(alias);
                let a_compact: String = a.chars().filter(|c| *c != ' ').collect();
                a == collapsed || a_compact == compact
            })
        }) {
            return Some(rule.canonical_key);
        }
    }
    None
}

fn find_live_on_screen_replacement<'a>(
    rows: &'a [Value],
    req_pid: i32,
    req_bundle: Option<&str>,
    req_owner: Option<&str>,
    req_title: Option<&str>,
    claimed: &std::collections::HashSet<(i32, u32)>,
) -> Option<&'a Value> {
    let norm_bundle = req_bundle
        .map(str::trim)
        .filter(|b| !b.is_empty() && !is_excluded_rebind_bundle(b));
    let norm_owner = req_owner.map(str::trim).filter(|o| !o.is_empty());
    let req_canonical = canonical_app_key(norm_owner, norm_bundle)
        .or_else(|| canonical_app_key(req_title, None));

    let eligible = |row: &&Value| -> bool {
        if !row_is_live_on_screen(row) {
            return false;
        }
        let Some((pid, wid)) = row_pid_wid(row) else {
            return false;
        };
        if claimed.contains(&(pid, wid)) {
            return false;
        }
        let bundle = row.get("appBundleId").and_then(Value::as_str).unwrap_or("");
        !is_excluded_rebind_bundle(bundle)
    };

    if let Some(target_bundle) = norm_bundle {
        if let Some(found) = rows.iter().filter(eligible).find(|row| {
            row.get("appBundleId")
                .and_then(Value::as_str)
                .is_some_and(|b| b.eq_ignore_ascii_case(target_bundle))
        }) {
            return Some(found);
        }
    }
    if req_pid > 0 {
        if let Some(found) = rows
            .iter()
            .filter(eligible)
            .find(|row| row_pid_wid(row).is_some_and(|(p, _)| p == req_pid))
        {
            return Some(found);
        }
    }
    if let Some(target_owner) = norm_owner {
        if let Some(found) = rows.iter().filter(eligible).find(|row| {
            row.get("ownerName")
                .and_then(Value::as_str)
                .is_some_and(|o| o.eq_ignore_ascii_case(target_owner))
        }) {
            return Some(found);
        }
    }
    if let Some(target_key) = req_canonical {
        if let Some(found) = rows.iter().filter(eligible).find(|row| {
            let row_key = canonical_app_key(
                row.get("ownerName").and_then(Value::as_str),
                row.get("appBundleId").and_then(Value::as_str),
            )
            .or_else(|| canonical_app_key(row.get("title").and_then(Value::as_str), None));
            row_key == Some(target_key)
        }) {
            return Some(found);
        }
    }
    None
}

fn rebind_manifest_from_catalog(
    catalog: &Value,
    manifest: &mut zterm_protocol::RemoteWindowStreamTargetManifest,
    claimed: &mut std::collections::HashSet<(i32, u32)>,
) -> bool {
    let Some(CaptureSource::Window { pid, id }) = capture_source(&manifest.video_target) else {
        return false;
    };
    let Some(rows) = catalog.get("windows").and_then(Value::as_array) else {
        return false;
    };
    let exact_found_on_screen = !claimed.contains(&(pid, id))
        && rows.iter().any(|row| {
            row_pid_wid(row) == Some((pid, id)) && row_is_live_on_screen(row)
        });
    let replacement = if exact_found_on_screen {
        None
    } else {
        let exact_offscreen_row = rows.iter().find(|row| row_pid_wid(row) == Some((pid, id)));
        let hint_bundle = manifest
            .video_target
            .app_bundle_id
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                exact_offscreen_row
                    .and_then(|r| r.get("appBundleId").and_then(Value::as_str))
                    .filter(|s| !s.trim().is_empty())
            });
        let hint_owner = manifest
            .video_target
            .owner_name
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                exact_offscreen_row
                    .and_then(|r| r.get("ownerName").and_then(Value::as_str))
                    .filter(|s| !s.trim().is_empty())
            });
        find_live_on_screen_replacement(
            rows,
            pid,
            hint_bundle,
            hint_owner,
            Some(manifest.video_target.title.as_str()),
            claimed,
        )
    };
    let action = WINDOW_TARGET_REBIND_POLICY
        .decide([exact_found_on_screen, replacement.is_some()])
        .unwrap_or(WindowTargetRebindAction::KeepUnresolved);
    match action {
        WindowTargetRebindAction::KeepExact | WindowTargetRebindAction::KeepUnresolved => {
            claimed.insert((pid, id));
            false
        }
        WindowTargetRebindAction::RebindToLiveOnScreenSibling => {
            let Some(row) = replacement else {
                claimed.insert((pid, id));
                return false;
            };
            let Some((new_pid, new_wid)) = row_pid_wid(row) else {
                claimed.insert((pid, id));
                return false;
            };
            tracing::info!(
                old_pid = pid,
                old_wid = id,
                new_pid,
                new_wid,
                bundle = ?manifest.video_target.app_bundle_id,
                owner = ?manifest.video_target.owner_name,
                "auto-rebound stale or off-screen window target to live on-screen window"
            );
            manifest.video_target.pid = new_pid;
            manifest.video_target.window_id = new_wid.to_string();
            manifest.stream_target_id = format!("app-window:{new_pid}:{new_wid}");
            if let Some(title) = row.get("title").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                manifest.video_target.title = title.to_string();
            }
            if let Some(owner) = row.get("ownerName").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                manifest.video_target.owner_name = Some(owner.to_string());
            }
            if let Some(bundle) = row.get("appBundleId").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                manifest.video_target.app_bundle_id = Some(bundle.to_string());
            }
            if let Some(frame) = row.get("frame") {
                if let (Some(x), Some(y), Some(w), Some(h)) = (
                    frame.get("x").and_then(Value::as_f64),
                    frame.get("y").and_then(Value::as_f64),
                    frame.get("width").and_then(Value::as_f64),
                    frame.get("height").and_then(Value::as_f64),
                ) {
                    if w > 0.0 && h > 0.0 {
                        manifest.video_target.window_bounds_top_left_px = zterm_protocol::RemoteWindowStreamRect {
                            x,
                            y,
                            width: w,
                            height: h,
                        };
                    }
                }
            }
            claimed.insert((new_pid, new_wid));
            true
        }
    }
}

fn rebind_request_windows_from_catalog(
    catalog: &Value,
    req: &mut RemoteWindowStreamStartRequestV2Payload,
) {
    let mut claimed = std::collections::HashSet::new();
    let original_primary = match capture_source(&req.target.video_target) {
        Some(CaptureSource::Window { pid, id }) => Some((pid, id)),
        _ => None,
    };
    let mut primary_synced_from_selected = false;
    for target in &mut req.selected_targets {
        let original = match capture_source(&target.video_target) {
            Some(CaptureSource::Window { pid, id }) => Some((pid, id)),
            _ => None,
        };
        rebind_manifest_from_catalog(catalog, target, &mut claimed);
        if original.is_some() && original == original_primary {
            req.target = target.clone();
            primary_synced_from_selected = true;
        }
    }
    if !primary_synced_from_selected {
        rebind_manifest_from_catalog(catalog, &mut req.target, &mut claimed);
    }
}

pub(crate) fn parse_active_group_id(group_id: &str) -> Option<(i32, u32, u32)> {
    let mut parts = group_id.trim().split(':');
    let kind = parts.next()?;
    if !matches!(kind, "display" | "app-group" | "standalone-app") {
        return None;
    }
    let pid = parts.next()?.parse::<i32>().ok()?;
    let wid = parts.next()?.parse::<u32>().ok()?;
    let disp = parts.next()?.parse::<u32>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((pid, wid, disp))
}

fn find_reusable_superset_atlas_key(
    candidates: &[(EncoderKey, &[[u32; 6]], bool, bool)],
    codec_id: u8,
    requested_windows: &[(i32, u32)],
) -> Option<EncoderKey> {
    if requested_windows.is_empty() {
        return None;
    }
    candidates
        .iter()
        .filter_map(|(key, tiles, has_subscribers, wedged)| {
            if key.target_pid != crate::workspace_atlas::ATLAS_PID
                || !*has_subscribers
                || *wedged
                || !zterm_capture_vt::CaptureVtSession::tiles_cover_window_pairs(tiles, requested_windows)
            {
                return None;
            }
            let priority = eval_atlas_superset_reuse(key.codec_id, codec_id)?;
            Some(((priority, tiles.len(), key.target_window_id), *key))
        })
        .min_by_key(|(rank, _)| *rank)
        .map(|(_, key)| key)
}

#[cfg(any(target_os = "macos", target_os = "windows", test))]
fn project_existing_atlas_layout(
    dimensions: (u32, u32),
    existing_tiles: &[[u32; 6]],
    requested_layout: Option<&zterm_protocol::RemoteWindowTiledLayout>,
) -> Option<zterm_protocol::RemoteWindowTiledLayout> {
    let (canvas_w, canvas_h) = dimensions;
    if canvas_w == 0 || canvas_h == 0 || existing_tiles.is_empty() {
        return None;
    }
    let slots: Vec<zterm_protocol::RemoteWindowTiledSlot> = if let Some(req_layout) = requested_layout {
        req_layout
            .slots
            .iter()
            .filter_map(|req_slot| {
                let &[_, _, x, y, w, h] = existing_tiles.iter().find(|t| {
                    t[0] as i32 == req_slot.pid && t[1] == req_slot.window_id
                })?;
                Some(zterm_protocol::RemoteWindowTiledSlot {
                    target_id: req_slot.target_id.clone(),
                    pid: req_slot.pid,
                    window_id: req_slot.window_id,
                    nx: x as f64 / canvas_w as f64,
                    ny: y as f64 / canvas_h as f64,
                    nw: w as f64 / canvas_w as f64,
                    nh: h as f64 / canvas_h as f64,
                })
            })
            .collect()
    } else {
        existing_tiles
            .iter()
            .map(|&[pid_u32, wid, x, y, w, h]| {
                let pid = pid_u32 as i32;
                zterm_protocol::RemoteWindowTiledSlot {
                    target_id: format!("app-window:{pid}:{wid}"),
                    pid,
                    window_id: wid,
                    nx: x as f64 / canvas_w as f64,
                    ny: y as f64 / canvas_h as f64,
                    nw: w as f64 / canvas_w as f64,
                    nh: h as f64 / canvas_h as f64,
                }
            })
            .collect()
    };
    if slots.is_empty() {
        return None;
    }
    Some(zterm_protocol::RemoteWindowTiledLayout {
        cols: requested_layout.map(|l| l.cols).unwrap_or(2),
        rows: requested_layout.map(|l| l.rows).unwrap_or(2),
        slots,
        mask_rects: vec![],
    })
}

async fn current_catalog() -> Option<Value> {
    tokio::task::spawn_blocking(|| {
        let raw = zterm_capture_vt::list_window_targets_json();
        serde_json::from_str(&raw).map(crate::with_virtual_display_target)
    }).await.ok()?.ok()
}

fn decide_codec_negotiation(
    profile: &zterm_protocol::RemoteWindowVideoProfile,
    existing_group_codec: crate::media_chips::ExistingGroupCodec,
) -> crate::media_chips::CodecNegotiationAction {
    use crate::media_chips::{
        classify_client_codec_capabilities, codec_negotiation_chips, CodecNegotiationHotInput,
        DEFAULT_CODEC_NEGOTIATION_COLD_POLICY,
    };
    use pipeline_runtime::ontology::CompositeChip as _;
    let (client_initiated_hevc, client_supports_hevc) = classify_client_codec_capabilities(
        profile.preferred_codec.as_deref(),
        profile.supported_codecs.as_deref(),
    );
    codec_negotiation_chips()
        .run(
            &DEFAULT_CODEC_NEGOTIATION_COLD_POLICY,
            CodecNegotiationHotInput {
                host_supports_hevc: cfg!(target_os = "macos"),
                client_initiated_hevc,
                client_supports_hevc,
                existing_group_codec,
            },
        )
        .expect("complete codec negotiation rules")
}

/// Downgrades a shared HEVC encoder group back to H.264 when a joining/sharing
/// client does not support H.265 (e.g. legacy HarmonyOS or non-HEVC client).
#[allow(clippy::too_many_arguments)]
async fn downgrade_shared_group_to_h264(
    state: &Arc<AppState>,
    hevc_key: EncoderKey,
    target_pid: i32,
    target_window_id: u32,
    target_display_id: u32,
    crop_rect: Option<(f64, f64, f64, f64)>,
    fallback_demand: EncodingDemand,
    audio_enabled: bool,
) -> Option<(EncoderKey, Arc<CaptureVtSession>)> {
    let h264_key = EncoderKey {
        codec_id: 0,
        ..hevc_key
    };
    if let Some(existing_h264) = state
        .shared_encoders
        .lock()
        .await
        .get(&h264_key)
        .filter(|c| !c.is_encoder_wedged())
        .cloned()
    {
        return Some((h264_key, existing_h264));
    }
    let old_hevc = state.shared_encoders.lock().await.get(&hevc_key).cloned()?;
    let (dims_w, dims_h) = old_hevc.dimensions();
    let tiles = old_hevc.tiles();
    let is_atlas = !tiles.is_empty() || hevc_key.target_pid == crate::workspace_atlas::ATLAS_PID;
    let applied_demand = state
        .shared_encoder_applied
        .lock()
        .await
        .get(&hevc_key)
        .copied()
        .unwrap_or(fallback_demand);
    let capture_cfg = CaptureConfig {
        codec: VideoCodec::H264,
        width: dims_w.max(320),
        height: dims_h.max(240),
        fps: applied_demand.fps.clamp(10, 144),
        bitrate_bps: applied_demand.bitrate_bps.max(500_000),
        keyframe_interval_sec: applied_demand.gop.clamp(1, 30),
        target_pid: if is_atlas { crate::workspace_atlas::ATLAS_PID } else { target_pid },
        target_window_id: if is_atlas { hevc_key.target_window_id } else { target_window_id },
        target_display_id,
        crop_x: if is_atlas { 0.0 } else { crop_rect.map(|r| r.0).unwrap_or(0.0) },
        crop_y: if is_atlas { 0.0 } else { crop_rect.map(|r| r.1).unwrap_or(0.0) },
        crop_w: if is_atlas { 0.0 } else { crop_rect.map(|r| r.2).unwrap_or(0.0) },
        crop_h: if is_atlas { 0.0 } else { crop_rect.map(|r| r.3).unwrap_or(0.0) },
        shows_cursor: applied_demand.shows_cursor,
        game_mode: applied_demand.game_mode,
        is_lan_direct: false,
    };
    let arc_new = match open_capture_session(capture_cfg, (dims_w, dims_h), &tiles, 8000).await {
        Ok(cap) => cap,
        Err(err) => {
            tracing::warn!(?hevc_key, %err, "failed to start H.264 fallback capture for shared HEVC group");
            return None;
        }
    };
    apply_atlas_strategy_from_state(state, &arc_new);
    tracing::info!(
        ?hevc_key,
        ?h264_key,
        "downgrading shared HEVC encoder group to H.264 for non-HEVC client compatibility"
    );
    {
        let mut encoders = state.shared_encoders.lock().await;
        encoders.insert(h264_key, Arc::clone(&arc_new));
        encoders.remove(&hevc_key);
    }
    {
        let mut applied = state.shared_encoder_applied.lock().await;
        applied.insert(h264_key, applied_demand);
        applied.remove(&hevc_key);
    }
    {
        let mut metas = state.atlas_metas.lock().await;
        if let Some(meta) = metas.remove(&hevc_key) {
            metas.insert(h264_key, meta);
        }
    }
    let evicted: Vec<(String, ActiveStreamOwner)> = {
        let mut guard = state.active_streams.lock().await;
        let ids: Vec<String> = guard
            .iter()
            .filter(|(_, s)| s.encoder_key == hevc_key)
            .map(|(sid, _)| sid.clone())
            .collect();
        ids.into_iter()
            .filter_map(|sid| guard.remove(&sid).map(|owner| (sid, owner)))
            .collect()
    };
    for (sid, owner) in evicted {
        send_window_error(&owner.out_tx, json!({
            "streamId": sid,
            "code": "remote_window_codec_fallback_h264",
            "message": "共享组合已为兼容客户端回退至 H.264，正在自动重连",
        }));
        release_stream_owner(owner, state).await;
    }
    crate::encoder_pool::drop_captures_blocking(vec![old_hevc]).await;
    Some((h264_key, arc_new))
}

type EncoderSubscriber = (
    String,
    Arc<WebRtcStreamSession>,
    crate::encoder_pool::OutboundWsTx,
    Vec<(i32, u32, String)>,
);

struct EncoderDemandSnapshot {
    has_any: bool,
    is_lan_direct: bool,
    audio_enabled: bool,
    max_bps: u32,
    max_fps: u32,
    min_gop: u32,
    shows_cursor: bool,
    game_mode: bool,
    focus_acc: Option<Option<(i32, u32)>>,
}

impl EncoderDemandSnapshot {
    fn fallback_demand(&self) -> EncodingDemand {
        EncodingDemand {
            bitrate_bps: self.max_bps.max(1_500_000),
            fps: self.max_fps.clamp(10, 144),
            gop: self.min_gop.clamp(1, 30),
            shows_cursor: self.shows_cursor,
            game_mode: self.game_mode,
        }
    }

    fn has_divergent_focus(&self) -> bool {
        matches!(self.focus_acc, Some(None))
    }
}

async fn collect_encoder_demand_snapshot(
    state: &Arc<AppState>,
    encoder_key: EncoderKey,
) -> EncoderDemandSnapshot {
    let guard = state.active_streams.lock().await;
    let mut snapshot = EncoderDemandSnapshot {
        has_any: false,
        is_lan_direct: false,
        audio_enabled: false,
        max_bps: 0,
        max_fps: 0,
        min_gop: 20,
        shows_cursor: false,
        game_mode: false,
        focus_acc: None,
    };
    for active in guard.values().filter(|a| !a.overview && a.encoder_key == encoder_key) {
        snapshot.has_any = true;
        if active.network_tier == crate::encoder_pool::SubscriberNetworkTier::LanDirect {
            snapshot.is_lan_direct = true;
        }
        if active.remote_audio_enabled.load(Ordering::Relaxed) {
            snapshot.audio_enabled = true;
        }
        if !active.video_paused {
            let f = (active.focused_pid, active.focused_window_id);
            snapshot.focus_acc = Some(match snapshot.focus_acc {
                None => Some(f),
                Some(Some(prev)) if prev == f => Some(prev),
                _ => None,
            });
        }
        snapshot.max_bps = snapshot.max_bps.max(active.demand.bitrate_bps);
        snapshot.max_fps = snapshot.max_fps.max(active.demand.fps);
        snapshot.min_gop = snapshot.min_gop.min(active.demand.gop);
        snapshot.shows_cursor |= active.demand.shows_cursor;
        snapshot.game_mode |= active.demand.game_mode;
    }
    snapshot
}

async fn collect_encoder_subscribers(
    state: &Arc<AppState>,
    encoder_key: EncoderKey,
) -> Vec<EncoderSubscriber> {
    let guard = state.active_streams.lock().await;
    guard
        .iter()
        .filter(|(_, a)| a.encoder_key == encoder_key)
        .map(|(sid, a)| {
            (
                sid.clone(),
                Arc::clone(&a.webrtc),
                a.out_tx.clone(),
                a.requested_windows.clone(),
            )
        })
        .collect()
}

async fn replace_shared_capture(
    state: &Arc<AppState>,
    encoder_key: EncoderKey,
    new_cap: &Arc<CaptureVtSession>,
    atlas: &crate::workspace_atlas::Atlas,
    update_meta: impl FnOnce(&mut crate::workspace_atlas::AtlasMeta),
) -> Vec<EncoderSubscriber> {
    let subs = collect_encoder_subscribers(state, encoder_key).await;
    for (_, webrtc, _, _) in &subs {
        let slot = new_cap.subscribe();
        webrtc
            .swap_shared_group_capture(Arc::clone(new_cap), slot)
            .await;
    }
    let old_cap = state
        .shared_encoders
        .lock()
        .await
        .insert(encoder_key, Arc::clone(new_cap));
    {
        let mut metas = state.atlas_metas.lock().await;
        if let Some(meta) = metas.get_mut(&encoder_key) {
            update_meta(meta);
        }
    }
    {
        let mut guard = state.active_streams.lock().await;
        for active in guard.values_mut().filter(|a| a.encoder_key == encoder_key) {
            #[cfg(target_os = "macos")]
            {
                active.source_slot = new_cap.source_slot();
            }
            active.workspace_atlas = Some(atlas.layout.clone());
            active.canvas_width = atlas.canvas.0;
            active.canvas_height = atlas.canvas.1;
        }
    }
    if let Some(prev) = old_cap {
        crate::encoder_pool::drop_captures_blocking(vec![prev]).await;
    }
    subs
}

fn broadcast_atlas_layout(
    state: &Arc<AppState>,
    encoder_key: EncoderKey,
    atlas: &crate::workspace_atlas::Atlas,
    subs: &[EncoderSubscriber],
    catalog_windows: Option<&[Value]>,
    suppress_sid: Option<&str>,
    primary_target_ids: &[String],
    policy_override: crate::workspace_atlas::AtlasPolicyOverride,
) {
    let group_id = build_active_group_id(encoder_key);
    let rev = state.atlas_layout_rev.fetch_add(1, Ordering::Relaxed) + 1;
    let packing_mode = atlas.meta.mode.as_wire();
    let override_wire = policy_override.as_wire();
    let fps_divisor = atlas.meta.secondary_fps_divisor;
    for (sid, _, tx, req_windows) in subs {
        if !should_broadcast_atlas_layout_to_stream(sid, suppress_sid) {
            continue;
        }
        let members_json = build_members_json(catalog_windows, req_windows);
        let _ = tx.send(json!({
            "type": "remote-window-atlas-layout",
            "payload": {
                "streamId": sid,
                "layoutRev": rev,
                "groupId": group_id,
                "packingMode": packing_mode,
                "atlasPolicyOverride": override_wire,
                "primaryTargetIds": primary_target_ids,
                "secondaryFpsDivisor": fps_divisor,
                "members": members_json,
                "atlasBounds": { "x": 0, "y": 0, "w": atlas.canvas.0, "h": atlas.canvas.1 },
                "tiledLayout": atlas.layout,
            }
        }));
    }
}

fn initial_subscriber_network_tier(
    request: &RemoteWindowStreamStartRequestV2Payload,
    relay_only: bool,
) -> crate::encoder_pool::SubscriberNetworkTier {
    if relay_only {
        crate::encoder_pool::SubscriberNetworkTier::Relay
    } else if request
        .network_path_hint
        .as_deref()
        .is_some_and(|h| h.eq_ignore_ascii_case("lan"))
    {
        crate::encoder_pool::SubscriberNetworkTier::LanDirect
    } else {
        crate::encoder_pool::SubscriberNetworkTier::WanDirect
    }
}

fn subscriber_client_class(
    request: &RemoteWindowStreamStartRequestV2Payload,
    adapt_geometry: bool,
) -> crate::encoder_pool::SubscriberClientClass {
    crate::encoder_pool::classify_subscriber_client_class(
        request.client_instance_id.as_deref(),
        if adapt_geometry { Some("adapt") } else { Some("preserve") },
    )
}

fn claim_subscriber_focus(
    active_streams: &mut std::collections::HashMap<String, ActiveStreamOwner>,
    conn_id: u64,
    slot_key: &str,
    candidate: bool,
    overview: bool,
    target_pid: i32,
    target_window_id: u32,
) -> bool {
    let has_other_focused_slot = active_streams
        .values()
        .any(|a| a.owner_conn_id == conn_id && a.is_focused && a.slot_key != slot_key);
    let claim = plan_stream_start_focus(
        candidate,
        overview,
        has_other_focused_slot,
        target_pid,
        target_window_id,
    )
    .claim_subscriber_focus;
    if claim {
        for active in active_streams.values_mut() {
            if active.owner_conn_id == conn_id {
                active.is_focused = false;
            }
        }
    }
    claim
}

fn register_stream_audio(
    state: &Arc<AppState>,
    stream_id: &str,
    epoch: u64,
    out_tx: &crate::encoder_pool::OutboundWsTx,
    webrtc: &Arc<WebRtcStreamSession>,
    enabled: bool,
    game_mode: bool,
) -> (
    Arc<AtomicBool>,
    Arc<AtomicBool>,
    crate::host_audio_hub::HostAudioSubscriptionGuard,
) {
    let (remote_audio_enabled, remote_audio_game_mode, audio_subscription) = state
        .host_audio_hub
        .subscribe(stream_id, epoch, webrtc, enabled, game_mode);
    if enabled {
        let _ = out_tx.send(json!({
            "type": "remote-audio-state",
            "payload": { "active": true, "sampleRate": 48000, "channels": 2, "codec": "opus" },
        }));
    }
    (remote_audio_enabled, remote_audio_game_mode, audio_subscription)
}

#[allow(clippy::too_many_arguments)]
fn build_offer_envelope(
    request: &RemoteWindowStreamStartRequestV2Payload,
    target_id: String,
    offer_sdp: String,
    media_binding: RemoteWindowStreamMediaBinding,
    capture: RemoteWindowStreamCaptureInfo,
    tiled_layout: Option<zterm_protocol::RemoteWindowTiledLayout>,
    transport_kind: &str,
) -> Value {
    let offer_msg = RemoteWindowStreamOfferPayload {
        request_id: request.request_id.clone(),
        stream_id: request.stream_id.clone(),
        purpose: request.purpose.clone(),
        media_plan: "single-focus".to_string(),
        media_plan_version: 2,
        target_id,
        offer: RemoteWindowStreamRtcDescription {
            sdp_type: "offer".to_string(),
            sdp: offer_sdp,
        },
        media_bindings: vec![media_binding],
        capture,
        tiled_layout,
        transport: RemoteWindowStreamTransportInfo {
            kind: transport_kind.to_string(),
        },
    };
    json!({
        "type": "remote-window-stream-offer-v2",
        "payload": offer_msg,
    })
}

pub(crate) async fn collect_atlas_subscriber_tuples(
    state: &Arc<AppState>,
    encoder_key: EncoderKey,
) -> Vec<(String, (i32, u32), crate::workspace_atlas::AtlasRouteClass, bool)> {
    let guard = state.active_streams.lock().await;
    guard
        .iter()
        .filter(|(_, a)| !a.overview && a.encoder_key == encoder_key)
        .map(|(sid, a)| {
            let route = crate::workspace_atlas::AtlasRouteClass::from_is_lan_direct(
                a.network_tier == crate::encoder_pool::SubscriberNetworkTier::LanDirect,
            );
            (sid.clone(), (a.focused_pid, a.focused_window_id), route, a.video_paused)
        })
        .collect()
}

#[allow(clippy::too_many_arguments)]
async fn resolve_initial_atlas_packing(
    state: &Arc<AppState>,
    shared_group_source_key: Option<EncoderKey>,
    effective_stage_targets: &[(i32, u32, String)],
    atlas_opts: &crate::workspace_atlas::AtlasStartOptions,
    fallback_primary: (i32, u32),
    req_is_lan: bool,
) -> (
    crate::workspace_atlas::AtlasPackingMode,
    Vec<(i32, u32)>,
    u32,
    crate::workspace_atlas::AtlasPolicyOverride,
) {
    let mut any_lan = req_is_lan;
    let mut merged_override = crate::workspace_atlas::host_default_atlas_policy_override()
        .merge_subscriber_override(atlas_opts.policy_override);
    let mut union_primaries: Vec<(i32, u32)> = Vec::new();
    let siblings: Vec<(String, (i32, u32), bool)> = match shared_group_source_key {
        Some(src_key) => {
            let guard = state.active_streams.lock().await;
            guard
                .iter()
                .filter(|(_, a)| !a.overview && a.encoder_key == src_key && !a.video_paused)
                .map(|(sid, a)| {
                    (
                        sid.clone(),
                        (a.focused_pid, a.focused_window_id),
                        a.network_tier == crate::encoder_pool::SubscriberNetworkTier::LanDirect,
                    )
                })
                .collect()
        }
        None => Vec::new(),
    };
    for (sid, fallback_focus, sib_is_lan) in siblings {
        any_lan |= sib_is_lan;
        let intent = crate::workspace_atlas::get_subscriber_atlas_intent(&sid);
        let _ = intent.as_ref().map(|it| {
            merged_override = merged_override.merge_subscriber_override(it.policy_override);
        });
        let sib_keys = intent
            .filter(|it| !it.primary_keys.is_empty())
            .map(|it| it.primary_keys)
            .unwrap_or_else(|| vec![fallback_focus]);
        for k in sib_keys {
            let valid_pos = k.0 > 0 && k.1 > 0 && !union_primaries.contains(&k);
            let _ = pipeline_runtime::operators::mux::mux2_lazy(
                valid_pos,
                (),
                |_| Some(union_primaries.push(k)),
                |_| None,
            );
        }
    }
    let req_primary_keys = crate::workspace_atlas::resolve_primary_keys_from_target_ids(
        effective_stage_targets,
        &atlas_opts.primary_target_ids,
        fallback_primary,
    );
    for k in req_primary_keys {
        let is_new = !union_primaries.contains(&k);
        let _ = pipeline_runtime::operators::mux::mux2_lazy(
            is_new,
            (),
            |_| Some(union_primaries.push(k)),
            |_| None,
        );
    }
    let route_class = crate::workspace_atlas::AtlasRouteClass::from_is_lan_direct(any_lan);
    let atlas_strategy = state
        .desktop_stage
        .lock()
        .map_or(crate::workspace_atlas::AtlasBandwidthStrategy::PrimaryHighFps, |g| {
            g.font_tier_config().atlas_bandwidth_strategy
        });
    let atlas_spec = crate::workspace_atlas::resolve_atlas_bandwidth_strategy(atlas_strategy);
    let mode = crate::workspace_atlas::resolve_atlas_packing_mode_for_policy(
        merged_override,
        route_class,
        union_primaries.len(),
    );
    let fps_divisor = pipeline_runtime::operators::mux::mux2(
        mode == crate::workspace_atlas::AtlasPackingMode::PrimaryPlusQuarter,
        atlas_spec
            .secondary_fps_divisor
            .max(crate::workspace_atlas::DEFAULT_SECONDARY_FPS_DIVISOR),
        1,
    );
    (mode, union_primaries, fps_divisor, merged_override)
}

pub(crate) async fn reconcile_atlas_packing_mode(
    encoder_key: EncoderKey,
    state: &Arc<AppState>,
    suppress_layout_broadcast_stream_id: Option<&str>,
) {
    if encoder_key.target_pid != crate::workspace_atlas::ATLAS_PID {
        return;
    }
    let atlas_strategy = state
        .desktop_stage
        .lock()
        .map_or(crate::workspace_atlas::AtlasBandwidthStrategy::PrimaryHighFps, |g| {
            g.font_tier_config().atlas_bandwidth_strategy
        });
    let atlas_spec = crate::workspace_atlas::resolve_atlas_bandwidth_strategy(atlas_strategy);
    let snapshot = collect_encoder_demand_snapshot(state, encoder_key).await;
    if !snapshot.has_any {
        return;
    }
    let meta = state.atlas_metas.lock().await.get(&encoder_key).cloned();
    let Some(meta) = meta else {
        return;
    };
    let sub_tuples = collect_atlas_subscriber_tuples(state, encoder_key).await;
    let agg = crate::workspace_atlas::aggregate_atlas_subscribers(&sub_tuples, &meta.members);
    let desired_mode = crate::workspace_atlas::resolve_atlas_packing_mode_for_policy(
        agg.effective_override,
        agg.effective_route_class,
        agg.union_primaries.len(),
    );
    let desired_fps_divisor = pipeline_runtime::operators::mux::mux2(
        desired_mode == crate::workspace_atlas::AtlasPackingMode::PrimaryPlusQuarter,
        atlas_spec
            .secondary_fps_divisor
            .max(crate::workspace_atlas::DEFAULT_SECONDARY_FPS_DIVISOR),
        1,
    );
    let desired_primaries = pipeline_runtime::operators::mux::mux2_lazy(
        desired_mode == crate::workspace_atlas::AtlasPackingMode::PrimaryPlusQuarter
            && !agg.union_primaries.is_empty(),
        (),
        |_| agg.union_primaries.clone(),
        |_| {
            pipeline_runtime::operators::mux::mux2_lazy(
                meta.primaries.is_empty(),
                (),
                |_| vec![meta.primary],
                |_| meta.primaries.clone(),
            )
        },
    );
    let unchanged = meta.mode == desired_mode
        && meta.secondary_fps_divisor == desired_fps_divisor
        && (desired_mode != crate::workspace_atlas::AtlasPackingMode::PrimaryPlusQuarter
            || meta.primaries == desired_primaries);
    if unchanged {
        let mut metas = state.atlas_metas.lock().await;
        let _ = metas
            .get_mut(&encoder_key)
            .map(|m| m.policy_override = agg.effective_override);
        return;
    }
    let is_lan_direct = snapshot.is_lan_direct;
    let audio_enabled = snapshot.audio_enabled;
    let fallback_demand = snapshot.fallback_demand();
    let Some(atlas) = crate::workspace_atlas::compute_atlas_tiles_for_primaries(
        &meta.members,
        &desired_primaries,
        meta.cols,
        meta.rows,
        desired_mode,
        desired_fps_divisor,
    ) else {
        return;
    };
    let applied_demand = state
        .shared_encoder_applied
        .lock()
        .await
        .get(&encoder_key)
        .copied()
        .unwrap_or(fallback_demand);
    let capture_cfg = shared_atlas_capture_config(state, encoder_key, atlas.canvas, applied_demand, audio_enabled, is_lan_direct);
    let arc_new = match open_capture_session(capture_cfg, atlas.canvas, &atlas.tiles, 8000).await {
        Ok(cap) => cap,
        Err(err) => {
            tracing::warn!(?encoder_key, ?desired_mode, %err, "failed to start replacement capture for atlas packing mode change");
            return;
        }
    };
    apply_atlas_strategy_from_state(state, &arc_new);
    let recheck_tuples = collect_atlas_subscriber_tuples(state, encoder_key).await;
    let recheck_agg =
        crate::workspace_atlas::aggregate_atlas_subscribers(&recheck_tuples, &meta.members);
    let recheck_mode = crate::workspace_atlas::resolve_atlas_packing_mode_for_policy(
        recheck_agg.effective_override,
        recheck_agg.effective_route_class,
        recheck_agg.union_primaries.len(),
    );
    let still_desired = recheck_agg.has_any && recheck_mode == desired_mode;
    if !still_desired {
        crate::encoder_pool::drop_captures_blocking(vec![arc_new]).await;
        return;
    }
    let next_primary = desired_primaries.first().copied().unwrap_or(meta.primary);
    let next_primaries_for_meta = desired_primaries.clone();
    let subs = replace_shared_capture(state, encoder_key, &arc_new, &atlas, |meta| {
        meta.mode = desired_mode;
        meta.primary = next_primary;
        meta.primaries = next_primaries_for_meta;
        meta.secondary_fps_divisor = desired_fps_divisor;
        meta.policy_override = recheck_agg.effective_override;
    })
    .await;
    let cached_windows = state.targets_cache.lock().ok().and_then(|guard| {
        guard
            .as_ref()
            .and_then(|(_, val)| val.get("windows").and_then(Value::as_array).cloned())
    });
    broadcast_atlas_layout(
        state,
        encoder_key,
        &atlas,
        &subs,
        cached_windows.as_deref(),
        suppress_layout_broadcast_stream_id,
        &recheck_agg.union_primary_target_ids,
        recheck_agg.effective_override,
    );
    tracing::info!(
        ?encoder_key,
        ?desired_mode,
        primary_count = desired_primaries.len(),
        secondary_fps_divisor = desired_fps_divisor,
        canvas_w = atlas.canvas.0,
        canvas_h = atlas.canvas.1,
        subscribers = subs.len(),
        "switched shared atlas packing mode in-place"
    );
}

/// Recomputes atlas tile dimensions and re-crops clients after host window bounds change
/// (for example when switching APP font tier between small 1.0x / medium 0.8x / large 0.6x).
pub(crate) async fn refresh_atlas_layout_after_bounds_change(
    state: &Arc<AppState>,
    changed: &[(i32, u32, f64, f64, f64, f64)],
) {
    if changed.is_empty() {
        return;
    }
    let matching_keys: Vec<EncoderKey> = {
        let metas = state.atlas_metas.lock().await;
        metas
            .iter()
            .filter(|(k, meta)| {
                k.target_pid == crate::workspace_atlas::ATLAS_PID
                    && meta.members.iter().any(|m| changed.iter().any(|c| c.0 == m.0 && c.1 == m.1))
            })
            .map(|(k, _)| *k)
            .collect()
    };
    if matching_keys.is_empty() {
        return;
    }
    let catalog = current_catalog().await;
    let catalog_rows = catalog
        .as_ref()
        .and_then(|c| c.get("windows"))
        .and_then(Value::as_array);
    for encoder_key in matching_keys {
        let meta_opt = state.atlas_metas.lock().await.get(&encoder_key).cloned();
        let Some(meta) = meta_opt else {
            continue;
        };
        let mut updated_members = meta.members.clone();
        let mut any_resized = false;
        for m in &mut updated_members {
            let wid_str = m.1.to_string();
            let cat_px = catalog_rows.and_then(|rows| {
                rows.iter().find_map(|r| {
                    let match_pid = r.get("pid").and_then(Value::as_i64) == Some(m.0 as i64);
                    let match_wid = r.get("windowId").and_then(Value::as_str) == Some(wid_str.as_str());
                    if match_pid && match_wid {
                        let pw = r.get("sourcePixelWidth").and_then(Value::as_f64).filter(|v| *v >= 32.0)?;
                        let ph = r.get("sourcePixelHeight").and_then(Value::as_f64).filter(|v| *v >= 32.0)?;
                        Some((pw.round() as u32 & !1, ph.round() as u32 & !1))
                    } else {
                        None
                    }
                })
            });
            let next_px = cat_px.or_else(|| {
                changed
                    .iter()
                    .find(|c| c.0 == m.0 && c.1 == m.1)
                    .map(|c| ((c.4.round() as u32).max(32) & !1, (c.5.round() as u32).max(32) & !1))
            });
            if let Some((nw, nh)) = next_px {
                if nw != m.3 || nh != m.4 {
                    m.3 = nw.max(32);
                    m.4 = nh.max(32);
                    any_resized = true;
                }
            }
        }
        if !any_resized {
            continue;
        }
        let primaries_for_refresh = pipeline_runtime::operators::mux::mux2_lazy(
            meta.primaries.is_empty(),
            (),
            |_| vec![meta.primary],
            |_| meta.primaries.clone(),
        );
        let Some(atlas) = crate::workspace_atlas::compute_atlas_tiles_for_primaries(
            &updated_members,
            &primaries_for_refresh,
            meta.cols,
            meta.rows,
            meta.mode,
            meta.secondary_fps_divisor,
        ) else {
            continue;
        };
        let snapshot = collect_encoder_demand_snapshot(state, encoder_key).await;
        let is_lan_direct = snapshot.is_lan_direct;
        let audio_enabled = snapshot.audio_enabled;
        let fallback_demand = snapshot.fallback_demand();
        let applied_demand = state
            .shared_encoder_applied
            .lock()
            .await
            .get(&encoder_key)
            .copied()
            .unwrap_or(fallback_demand);
        let capture_cfg = shared_atlas_capture_config(state, encoder_key, atlas.canvas, applied_demand, audio_enabled, is_lan_direct);
        let arc_new = match open_capture_session(capture_cfg, atlas.canvas, &atlas.tiles, 8000).await {
            Ok(cap) => cap,
            Err(err) => {
                tracing::warn!(?encoder_key, %err, "failed to restart atlas capture after bounds/font change");
                continue;
            }
        };
        apply_atlas_strategy_from_state(state, &arc_new);
        let subs = replace_shared_capture(state, encoder_key, &arc_new, &atlas, |meta| {
            meta.members = updated_members;
        })
        .await;
        let primary_target_ids: Vec<String> = atlas
            .meta
            .members
            .iter()
            .filter(|m| primaries_for_refresh.contains(&(m.0, m.1)))
            .map(|m| m.2.clone())
            .collect();
        broadcast_atlas_layout(
            state,
            encoder_key,
            &atlas,
            &subs,
            catalog_rows.map(Vec::as_slice),
            None,
            &primary_target_ids,
            meta.policy_override,
        );
        tracing::info!(
            ?encoder_key,
            canvas_w = atlas.canvas.0,
            canvas_h = atlas.canvas.1,
            subscribers = subs.len(),
            "refreshed shared atlas layout after window font/bounds resize"
        );
    }
}

pub(crate) async fn handle_start_v2(
    conn_id: u64,
    mut req: RemoteWindowStreamStartRequestV2Payload,
    adapt_geometry: bool,
    atlas_request: Result<Option<Vec<u8>>, &'static str>,
    atlas_opts: crate::workspace_atlas::AtlasStartOptions,
    attempt: Option<Value>,
    state: &Arc<AppState>,
    out_tx: &crate::encoder_pool::OutboundWsTx,
) {
    // Lightweight probe-only WebRTC DataChannel session (zero capture, zero encoder).
    if req.probe_only == Some(true) {
        let relay_only = req.ice_transport_policy.as_deref() == Some("relay");
        if relay_only && !has_udp_media_turn(&req.ice_servers) {
            send_stream_error(&req, out_tx, "remote_window_turn_unavailable", "中继测速需要可用的 UDP TURN 服务器。");
            return;
        }
        let (ev_tx, ev_rx) = mpsc::unbounded_channel::<WebRtcEvent>();
        let (webrtc, offer_sdp) = match WebRtcStreamSession::start_probe_only(
            req.ice_servers.clone(),
            relay_only,
            ev_tx,
        )
        .await
        {
            Ok(res) => res,
            Err(err) => {
                reject_unavailable_source(&req, out_tx, &format!("探针 WebRTC 创建失败：{err}"));
                return;
            }
        };
        let encoder_key = EncoderKey {
            target_pid: -99,
            target_window_id: 0,
            target_display_id: 0,
            codec_id: 0,
        };
        let epoch = state.next_epoch.fetch_add(1, Ordering::Relaxed);
        let last_heartbeat_at_ms = Arc::new(std::sync::atomic::AtomicU64::new(
            crate::encoder_pool::current_epoch_ms(),
        ));
        let (remote_audio_enabled, remote_audio_game_mode, audio_subscription) =
            register_stream_audio(state, &req.stream_id, epoch, out_tx, &webrtc, false, false);
        webrtc.set_heartbeat_tracker(Arc::clone(&last_heartbeat_at_ms));
        {
            let mut guard = state.active_streams.lock().await;
            guard.insert(
                req.stream_id.clone(),
                ActiveStreamOwner {
                    ime_click_revision: 0,
                    #[cfg(target_os = "macos")]
                    source_slot: std::sync::Weak::new(),
                    overview: false,
                    workspace_attempt: None,
                    workspace_atlas: None,
                    adapt_geometry: false,
                    owner_conn_id: conn_id,
                    slot_key: format!("{conn_id}:probe:{}", req.stream_id),
                    epoch,
                    encoder_key,
                    crop_rect: None,
                    display_bounds: None,
                    target_display_id: 0,
                    staged_slots: Vec::new(),
                    requested_windows: Vec::new(),
                    focused_pid: -99,
                    focused_window_id: 0,
                    target_id: "probe:zterm-diag".to_string(),
                    target_title: "WebRTC 链路探针".to_string(),
                    relay_only,
                    network_tier: if relay_only {
                        crate::encoder_pool::SubscriberNetworkTier::Relay
                    } else {
                        crate::encoder_pool::SubscriberNetworkTier::WanDirect
                    },
                    quality_lane: EncoderQualityLane::Smooth,
                    client_class: crate::encoder_pool::SubscriberClientClass::Desktop,
                    requested_virtual_size: None,
                    last_active_ms: 0,
                    last_heartbeat_at_ms,
                    canvas_width: 0,
                    canvas_height: 0,
                    is_focused: false,
                    video_paused: true,
                    demand: EncodingDemand {
                        bitrate_bps: 0,
                        fps: 0,
                        gop: 10,
                        shows_cursor: false,
                        game_mode: false,
                    },
                    webrtc: Arc::clone(&webrtc),
                    out_tx: out_tx.clone(),
                    remote_audio_enabled,
                    remote_audio_game_mode,
                    manual_connect: false,
                    _audio_subscription: audio_subscription,
                    _virtual_app_placements: Vec::new(),
                    _virtual_display: None,
                },
            );
        }
        let offer = build_offer_envelope(
            &req,
            "probe:zterm-diag".to_string(),
            offer_sdp,
            RemoteWindowStreamMediaBinding {
                role: "focus".to_string(),
                epoch: epoch as u32,
                media_stream_id: req.stream_id.clone(),
                track_id: "probe-only".to_string(),
            },
            RemoteWindowStreamCaptureInfo {
                source: "Probe".to_string(),
                frame_width: 0,
                frame_height: 0,
                frame_rate: 0,
                target_kind: "probe".to_string(),
            },
            None,
            "webrtc-probe",
        );
        let _ = out_tx.send(offer);
        spawn_webrtc_event_loop(
            conn_id,
            epoch,
            req.stream_id,
            encoder_key,
            false,
            relay_only,
            None,
            Arc::clone(state),
            out_tx.clone(),
            webrtc,
            ev_rx,
        );
        return;
    }

    // Explicit zero-copy fan-out join into an active encoder group.
    if let Some(join_group_id) = req
        .join_group_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
    {
        if let Some(target_tuple) = parse_active_group_id(&join_group_id) {
            let slot_suffix = req
                .client_instance_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(&req.stream_id);
            let slot_key = format!("{conn_id}:{slot_suffix}");
            let relay_only = req.ice_transport_policy.as_deref() == Some("relay");
            if relay_only && !has_udp_media_turn(&req.ice_servers) {
                send_stream_error(&req, out_tx, "remote_window_turn_unavailable", "中继模式需要可用的 UDP TURN 服务器。");
                return;
            }
            let joined = {
                let guard = state.active_streams.lock().await;
                if guard.get(&req.stream_id).is_some_and(|a| a.owner_conn_id != conn_id) {
                    reject_unavailable_source(&req, out_tx, "串流标识已由其他连接使用。");
                    return;
                }
                let mut matches: Vec<(&String, &ActiveStreamOwner)> = guard
                    .iter()
                    .filter(|(_, s)| {
                        (
                            s.encoder_key.target_pid,
                            s.encoder_key.target_window_id,
                            s.encoder_key.target_display_id,
                        ) == target_tuple
                    })
                    .collect();
                matches.sort_by(|a, b| a.0.cmp(b.0));
                matches.first().map(|(_, rep)| {
                    (
                        rep.encoder_key,
                        rep.workspace_atlas.clone(),
                        rep.staged_slots.clone(),
                        rep.requested_windows.clone(),
                        rep.target_id.clone(),
                        rep.target_title.clone(),
                        rep.focused_pid,
                        rep.focused_window_id,
                        rep.crop_rect,
                        rep.display_bounds,
                        rep.canvas_width,
                        rep.canvas_height,
                        rep.demand,
                    )
                })
            };
            if let Some((
                mut encoder_key,
                mut tiled_layout,
                staged_slots,
                requested_windows,
                target_id,
                target_title,
                focused_pid,
                focused_window_id,
                crop_rect,
                display_bounds,
                canvas_w,
                canvas_h,
                demand,
            )) = joined
            {
                let audio_default =
                    crate::stream_privacy_policy::resolve_default_remote_audio_enabled(req.audio_enabled);
                let existing_group_codec = if encoder_key.codec_id == 1 {
                    crate::media_chips::ExistingGroupCodec::Hevc
                } else {
                    crate::media_chips::ExistingGroupCodec::H264
                };
                let codec_action = decide_codec_negotiation(&req.video_profile, existing_group_codec);
                let resolved_join = match codec_action {
                    crate::media_chips::CodecNegotiationAction::FallbackSharedGroupToH264 => {
                        downgrade_shared_group_to_h264(
                            state,
                            encoder_key,
                            focused_pid,
                            focused_window_id,
                            encoder_key.target_display_id,
                            crop_rect,
                            demand,
                            audio_default,
                        )
                        .await
                        .map(|(h264_key, cap)| (h264_key, cap, VideoCodec::H264))
                    }
                    crate::media_chips::CodecNegotiationAction::ReuseExistingHevc => {
                        state
                            .shared_encoders
                            .lock()
                            .await
                            .get(&encoder_key)
                            .filter(|c| !c.is_encoder_wedged())
                            .cloned()
                            .map(|cap| (encoder_key, cap, VideoCodec::Hevc))
                    }
                    _ => {
                        state
                            .shared_encoders
                            .lock()
                            .await
                            .get(&encoder_key)
                            .filter(|c| !c.is_encoder_wedged())
                            .cloned()
                            .map(|cap| (encoder_key, cap, VideoCodec::H264))
                    }
                };
                if let Some((joined_key, shared_capture, codec)) = resolved_join {
                    encoder_key = joined_key;
                    let is_smooth = req.video_profile.preference.eq_ignore_ascii_case("smooth");
                    let lane = classify_encoder_quality_lane(relay_only, is_smooth, demand.bitrate_bps);
                    let quality_preference = match lane {
                        EncoderQualityLane::Sharp => VideoQualityPreference::Quality,
                        EncoderQualityLane::Balanced => VideoQualityPreference::Balanced,
                        EncoderQualityLane::Smooth => VideoQualityPreference::Smooth,
                    };
                    let (ev_tx, ev_rx) = mpsc::unbounded_channel::<WebRtcEvent>();
                    tracing::info!(
                        conn_id,
                        stream_id = %req.stream_id,
                        join_group_id = %join_group_id,
                        ?encoder_key,
                        codec = ?codec,
                        "joining live encoder group via zero-copy fan-out"
                    );
                    let (webrtc, offer_sdp) = match WebRtcStreamSession::start_shared_with_preference(
                        Arc::clone(&shared_capture),
                        codec,
                        req.ice_servers.clone(),
                        relay_only,
                        quality_preference,
                        ev_tx,
                    )
                    .await
                    {
                        Ok(res) => res,
                        Err(err) => {
                            emit_stream_start_failure(
                                &req,
                                out_tx,
                                state,
                                StreamStartFailureKind::StartFailed,
                                false,
                                &err.to_string(),
                                None,
                                None,
                                None,
                            )
                            .await;
                            return;
                        }
                    };
                    let prev_owned: Vec<ActiveStreamOwner> = {
                        let mut guard = state.active_streams.lock().await;
                        let ids: Vec<String> = guard
                            .iter()
                            .filter(|(k, v)| {
                                v.owner_conn_id == conn_id
                                    && (v.slot_key == slot_key || k.as_str() == req.stream_id.as_str())
                            })
                            .map(|(k, _)| k.clone())
                            .collect();
                        ids.into_iter().filter_map(|id| guard.remove(&id)).collect()
                    };
                    for old in prev_owned {
                        release_stream_owner(old, state).await;
                    }
                    let (actual_w, actual_h) = shared_capture.dimensions();
                    let mut final_w = if actual_w > 0 { actual_w } else { canvas_w };
                    let mut final_h = if actual_h > 0 { actual_h } else { canvas_h };
                    let epoch = state.next_epoch.fetch_add(1, Ordering::Relaxed);
                    let (remote_audio_enabled, remote_audio_game_mode, audio_subscription) =
                        register_stream_audio(
                            state,
                            &req.stream_id,
                            epoch,
                            out_tx,
                            &webrtc,
                            audio_default,
                            req.video_profile.game_mode.unwrap_or(false),
                        );
                    let is_display = encoder_key.target_display_id > 0
                        || (encoder_key.target_pid == 0 && encoder_key.target_window_id == 0)
                        || encoder_key.target_pid == crate::encoder_pool::VIRTUAL_DISPLAY_ENCODER_PID;
                    let overview = req.purpose.as_deref() == Some("overview");
                    let incoming_hint_class = if relay_only {
                        Some(crate::encoder_pool::EncoderNetworkClass::Wan)
                    } else {
                        req.network_path_hint
                            .as_deref()
                            .and_then(crate::encoder_pool::EncoderNetworkClass::from_wire)
                    };
                    let requested_priority = req
                        .network_priority_preference
                        .as_deref()
                        .and_then(crate::encoder_pool::EncoderNetworkClass::from_wire);
                    if let Some(pref) = requested_priority {
                        let mut prio = state.encoder_priority.lock().await;
                        prio.entry(encoder_key).or_default().primary_network = Some(pref);
                    } else if !overview {
                        if let Some(incoming_class) = incoming_hint_class {
                            let existing_primary = state
                                .encoder_priority
                                .lock()
                                .await
                                .get(&encoder_key)
                                .and_then(|p| p.primary_network);
                            if existing_primary.is_none() {
                                let opposite_existing = {
                                    let guard = state.active_streams.lock().await;
                                    guard.values().find_map(|s| {
                                        if s.encoder_key == encoder_key
                                            && s.owner_conn_id != conn_id
                                            && !s.video_paused
                                            && s.network_tier.network_class() != incoming_class
                                        {
                                            Some(s.network_tier.network_class())
                                        } else {
                                            None
                                        }
                                    })
                                };
                                if let Some(existing_class) = opposite_existing {
                                    send_window_error(out_tx, json!({
                                        "requestId": req.request_id,
                                        "streamId": req.stream_id,
                                        "code": "LAN_WAN_PRIORITY_CONFLICT",
                                        "existingNetworkClass": existing_class.as_str(),
                                        "incomingNetworkClass": incoming_class.as_str(),
                                        "targetKind": if is_display { "display" } else { "app" },
                                        "message": "当前这一路目标同时存在局域网与广域网连接，请选择本路以哪方为主（仅影响当前路，不影响其他窗口策略）",
                                    }));
                                    return;
                                }
                            }
                        }
                    }
                    let last_heartbeat_at_ms = Arc::new(std::sync::atomic::AtomicU64::new(crate::encoder_pool::current_epoch_ms()));
                    webrtc.set_heartbeat_tracker(Arc::clone(&last_heartbeat_at_ms));
                    {
                        let mut guard = state.active_streams.lock().await;
                        let claim = claim_subscriber_focus(
                            &mut guard,
                            conn_id,
                            &slot_key,
                            false,
                            overview,
                            focused_pid,
                            focused_window_id,
                        );
                        let now_ms = std::time::SystemTime::now()
                            .duration_since(std::time::UNIX_EPOCH)
                            .map(|d| d.as_millis() as u64)
                            .unwrap_or(0);
                        let initial_network_tier = initial_subscriber_network_tier(&req, relay_only);
                        let join_primary_keys = crate::workspace_atlas::resolve_primary_keys_from_target_ids(
                            &requested_windows,
                            &atlas_opts.primary_target_ids,
                            (focused_pid, focused_window_id),
                        );
                        crate::workspace_atlas::upsert_subscriber_atlas_intent(
                            &req.stream_id,
                            crate::workspace_atlas::SubscriberAtlasIntent {
                                epoch,
                                primary_target_ids: crate::workspace_atlas::dedupe_target_ids(&atlas_opts.primary_target_ids),
                                primary_keys: join_primary_keys,
                                policy_override: atlas_opts.policy_override,
                                network_class: crate::workspace_atlas::AtlasRouteClass::from_is_lan_direct(
                                    initial_network_tier == crate::encoder_pool::SubscriberNetworkTier::LanDirect,
                                ),
                            },
                        );
                        guard.insert(
                            req.stream_id.clone(),
                            ActiveStreamOwner {
                                ime_click_revision: 0,
                                #[cfg(target_os = "macos")]
                                source_slot: shared_capture.source_slot(),
                                overview,
                                workspace_attempt: None,
                                workspace_atlas: tiled_layout.clone(),
                                adapt_geometry: false,
                                owner_conn_id: conn_id,
                                slot_key,
                                epoch,
                                encoder_key,
                                crop_rect,
                                display_bounds,
                                target_display_id: 0,
                                staged_slots,
                                requested_windows,
                                focused_pid,
                                focused_window_id,
                                target_id: target_id.clone(),
                                target_title,
                                relay_only,
                                network_tier: initial_network_tier,
                                quality_lane: lane,
                                client_class: subscriber_client_class(&req, adapt_geometry),
                                requested_virtual_size: None,
                                last_active_ms: if claim { now_ms } else { 0 },
                                last_heartbeat_at_ms: Arc::clone(&last_heartbeat_at_ms),
                                canvas_width: final_w,
                                canvas_height: final_h,
                                is_focused: claim,
                                video_paused: req.video_profile.video_paused.unwrap_or(false),
                                demand,
                                webrtc: Arc::clone(&webrtc),
                                out_tx: out_tx.clone(),
                                remote_audio_enabled: Arc::clone(&remote_audio_enabled),
                                remote_audio_game_mode: Arc::clone(&remote_audio_game_mode),
                                manual_connect: req.manual_connect.unwrap_or(false),
                                _audio_subscription: audio_subscription,
                                _virtual_app_placements: Vec::new(),
                                _virtual_display: None,
                            },
                        );
                    }
                    reconcile_shared_encoder(encoder_key, state).await;
                    crate::host_privacy_audio::reconcile_state(state).await;
                    reconcile_atlas_packing_mode(encoder_key, state, Some(&req.stream_id)).await;
                    if let Some(active) = state.active_streams.lock().await.get(&req.stream_id) {
                        let (synced_w, synced_h, synced_layout) = sync_offer_atlas_from_active(
                            final_w,
                            final_h,
                            tiled_layout,
                            active.canvas_width,
                            active.canvas_height,
                            active.workspace_atlas.as_ref(),
                        );
                        final_w = synced_w;
                        final_h = synced_h;
                        tiled_layout = synced_layout;
                    }
                    let lane_role = match req.purpose.as_deref() {
                        Some("overview") => "overview",
                        _ => "focus",
                    };
                    let mut offer = build_offer_envelope(
                        &req,
                        target_id,
                        offer_sdp,
                        RemoteWindowStreamMediaBinding {
                            role: lane_role.to_string(),
                            epoch: 0,
                            media_stream_id: "zterm-remote-window".to_string(),
                            track_id: "video".to_string(),
                        },
                        RemoteWindowStreamCaptureInfo {
                            source: if cfg!(target_os = "linux") { "X11" } else { "ScreenCaptureKit" }.into(),
                            frame_width: final_w,
                            frame_height: final_h,
                            frame_rate: demand.fps,
                            target_kind: if is_display { "desktop" } else { "app-window" }.to_string(),
                        },
                        tiled_layout,
                        "webrtc-video",
                    );
                    if encoder_key.target_pid == crate::workspace_atlas::ATLAS_PID {
                        offer["payload"]["groupId"] = json!(build_active_group_id(encoder_key));
                        if let Some(meta) = state.atlas_metas.lock().await.get(&encoder_key).cloned() {
                            let primary_ids: Vec<String> = meta
                                .members
                                .iter()
                                .filter(|m| meta.primaries.contains(&(m.0, m.1)) || (meta.primaries.is_empty() && (m.0, m.1) == meta.primary))
                                .map(|m| m.2.clone())
                                .collect();
                            offer["payload"]["packingMode"] = json!(meta.mode.as_wire());
                            offer["payload"]["atlasPolicyOverride"] = json!(meta.policy_override.as_wire());
                            offer["payload"]["primaryTargetIds"] = json!(primary_ids);
                            offer["payload"]["secondaryFpsDivisor"] = json!(meta.secondary_fps_divisor);
                        }
                    }
                    let _ = out_tx.send(offer);
                    spawn_webrtc_event_loop(
                        conn_id,
                        epoch,
                        req.stream_id,
                        encoder_key,
                        false,
                        relay_only,
                        None,
                        Arc::clone(state),
                        out_tx.clone(),
                        webrtc,
                        ev_rx,
                    );
                    return;
                }
            }
            tracing::warn!(
                conn_id,
                join_group_id = %join_group_id,
                "requested joinGroupId no longer active; falling through to normal stream start"
            );
        }
    }
    let needs_window_rebind = matches!(capture_source(&req.target.video_target), Some(CaptureSource::Window { .. }))
        || req
            .selected_targets
            .iter()
            .any(|t| matches!(capture_source(&t.video_target), Some(CaptureSource::Window { .. })));
    let prefetched_catalog = if needs_window_rebind {
        let cat = current_catalog().await;
        if let Some(ref catalog) = cat {
            rebind_request_windows_from_catalog(catalog, &mut req);
        }
        cat
    } else {
        None
    };
    let source = capture_source(&req.target.video_target);
    use crate::workspace_access::{Action, Resource, Session};
    let overview = req.purpose.as_deref() == Some("overview");
    let session = Session { conn: conn_id, owner: conn_id, overview, pending: false };
    // An overview captures the exact source directly. It must not raise or
    // rearrange windows, or displace the interactive stream's focus.
    // On Windows, single-window streams capture the exact HWND via PrintWindow directly;
    // only Windows multi-window atlas mode uses DesktopStageManager.
    use crate::media_chips::{
        candidate_preflight_chips, CandidatePreflightHotInput, CandidatePreflightVerdict,
        DEFAULT_CANDIDATE_PREFLIGHT_COLD_POLICY,
    };
    use pipeline_runtime::ontology::CompositeChip as _;
    let stage_eligible_for_platform = DesktopStageManager::is_enabled()
        && (!cfg!(target_os = "windows") || atlas_request.as_ref().is_ok_and(|o| o.is_some()));
    let (use_stage, candidate) = match candidate_preflight_chips()
        .run(
            &DEFAULT_CANDIDATE_PREFLIGHT_COLD_POLICY,
            CandidatePreflightHotInput {
                is_overview: overview,
                desktop_stage_enabled: stage_eligible_for_platform,
                has_attempt: attempt.is_some(),
                attempt_matches_stream_id: attempt
                    .as_ref()
                    .is_some_and(|id| id.as_str() == Some(&req.stream_id)),
                stream_id_non_empty: !req.stream_id.trim().is_empty(),
                request_id_non_empty: !req.request_id.trim().is_empty(),
                has_evict_stream_id: req.evict_stream_id.is_some(),
            },
        )
        .expect("complete candidate preflight table")
    {
        CandidatePreflightVerdict::RejectInvalidCandidate(reason) => {
            reject_unavailable_source(&req, out_tx, reason);
            return;
        }
        CandidatePreflightVerdict::AdmitOverview => (false, attempt.is_some()),
        CandidatePreflightVerdict::AdmitInteractive {
            use_stage,
            candidate,
        } => (use_stage, candidate),
    };
    let mut effective_multi_targets: Vec<_> = req.selected_targets.iter().filter_map(|t| {
        match capture_source(&t.video_target) {
            Some(CaptureSource::Window { pid, id }) => Some((pid, id, t.stream_target_id.clone())),
            _ => None,
        }
    }).take(10).collect();
    let numbers = match atlas_request {
        Ok(request) => request,
        Err(message) => {
            emit_stream_start_failure(
                &req,
                out_tx,
                state,
                StreamStartFailureKind::SourceUnavailable,
                false,
                message,
                None,
                None,
                None,
            )
            .await;
            return;
        }
    };
    let atlas_plan = if let Some(numbers) = numbers {
        if let Err(reason) = session.check(Action::ReadCatalog, Resource::Catalog) {
            reject_unavailable_source(&req, out_tx, reason);
            return;
        }
        let Some(CaptureSource::Window { pid, id }) = source else {
            emit_stream_start_failure(
                &req,
                out_tx,
                state,
                StreamStartFailureKind::SourceUnavailable,
                false,
                "组合串流需要选择主窗口。",
                None,
                None,
                None,
            )
            .await;
            return;
        };
        // Do not release the previous stream, wake the display or change placement until
        // every exact member has permission in a fresh, uncached host catalog.
        let primary = (pid, id, req.target.stream_target_id.clone());
        let catalog = match prefetched_catalog {
            Some(c) => c,
            None => {
                let Some(c) = current_catalog().await else {
                    reject_unavailable_source(&req, out_tx, "无法读取主机当前窗口目录。");
                    return;
                };
                c
            }
        };
        if effective_multi_targets.len() != req.selected_targets.len() {
            emit_stream_start_failure(
                &req,
                out_tx,
                state,
                StreamStartFailureKind::SourceUnavailable,
                false,
                "组合串流只接受应用窗口。",
                None,
                None,
                None,
            )
            .await;
            return;
        }
        let Some(plan) = crate::workspace_atlas::prepare(&catalog,&primary,&effective_multi_targets,&numbers) else {
            let suggested = crate::workspace_atlas::build_supported_group_suggestion(
                &catalog,
                &primary,
                &effective_multi_targets,
            );
            emit_stream_start_failure(
                &req,
                out_tx,
                state,
                StreamStartFailureKind::GroupConflict,
                true,
                "当前组合超过主机限制（最多支持 1+4 共 5 个窗口），是否选择主机已支持的组合？",
                Some("当前组合超过主机限制（最多支持 1+4 共 5 个窗口），请调整所选窗口后重试。"),
                suggested,
                None,
            )
            .await;
            return;
        };
        // The stage raises its first requested window, independent of canonical tile order.
        effective_multi_targets.sort_by_key(|target| target != &primary);
        Some(plan)
    } else { None };
    let workspace = atlas_plan.is_some();
    let authorize_capture = || -> Result<(), &'static str> {
        let check = |resource| -> Result<(), &'static str> {
            if overview { session.check(Action::Preview, resource)?; }
            match resource {
                Resource::Window(..) => {
                    session.check(Action::CaptureWindow, resource)?;
                    if workspace || effective_multi_targets.len() > 1 {
                        session.check(Action::Compose, resource)?;
                    }
                    if use_stage {
                        session.check(Action::Place, resource)?;
                    }
                }
                Resource::Display => session.check(Action::CaptureDisplay, resource)?,
                Resource::Catalog => unreachable!(),
            }
            Ok(())
        };
        match source {
            Some(CaptureSource::Window { pid, id }) => check(Resource::Window(pid, id))?,
            Some(_) => check(Resource::Display)?,
            None => return Err("workspace_source_invalid"),
        }
        for (pid, wid, _) in &effective_multi_targets {
            check(Resource::Window(*pid, *wid))?;
        }
        Ok(())
    };
    if let Err(reason) = authorize_capture() {
        reject_unavailable_source(&req, out_tx, reason);
        return;
    }
    // Isolate per client instance / panel slot so multiple panels on the same
    // transport can stream concurrently without kicking each other out.
    let slot_suffix = req
        .client_instance_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&req.stream_id);
    let slot_key = format!("{conn_id}:{slot_suffix}");
    let next_subscription_count = {
        let guard = state.active_streams.lock().await;
        let remaining = guard
            .iter()
            .filter(|(k, v)| v.slot_key != slot_key && k.as_str() != req.stream_id.as_str())
            .count();
        remaining + 1
    };
    let relay_only = req.ice_transport_policy.as_deref() == Some("relay");
    let virtual_admission = virtual_stream_admission(source, &req.selected_targets);
    let virtual_adapted_app = virtual_admission.ok().flatten();
    let admission = crate::ontology::admit_stream_start(&crate::ontology::StreamAdmissionInput {
        has_composite_virtual_display: req
            .selected_targets
            .iter()
            .any(|target| target.video_target.window_id.starts_with("display:virtual:")),
        virtual_admission_error: virtual_admission.err(),
        requires_window_capture: matches!(source, Some(CaptureSource::Window { .. }))
            || (APP_WINDOW_CAPTURE_AVAILABLE && matches!(source, Some(CaptureSource::AutoLaunchBrowser)))
            || (virtual_adapted_app.is_none()
                && req.selected_targets.iter().any(|target| {
                    matches!(capture_source(&target.video_target), Some(CaptureSource::Window { .. }))
                })),
        window_capture_available: APP_WINDOW_CAPTURE_AVAILABLE,
        relay_only,
        has_udp_turn: !relay_only || has_udp_media_turn(&req.ice_servers),
        next_subscription_count,
    });
    if let Err(err) = admission {
        if let Some(msg) = err.strip_prefix("TURN:") {
            send_stream_error(&req, out_tx, "remote_window_turn_unavailable", msg);
        } else if let Some(msg) = err.strip_prefix("CAPACITY:") {
            send_stream_error(&req, out_tx, "remote_window_subscription_budget_exceeded", msg);
        } else {
            let msg = err.strip_prefix("SOURCE:").unwrap_or(&err);
            reject_unavailable_source(&req, out_tx, msg);
        }
        return;
    }
    let incoming_windows: Vec<(i32, u32)> = if !effective_multi_targets.is_empty() {
        effective_multi_targets.iter().map(|&(p, w, _)| (p, w)).collect()
    } else if let Some(CaptureSource::Window { pid, id }) = source {
        vec![(pid, id)]
    } else {
        Vec::new()
    };
    let (prev_owned, shared_group_source_key): (Vec<ActiveStreamOwner>, Option<EncoderKey>) = {
        let mut guard = state.active_streams.lock().await;
        let foreign_stream_id_conflict = guard
            .get(&req.stream_id)
            .is_some_and(|active| active.owner_conn_id != conn_id);
        let same_conn_stale_pending_workspace = guard.iter().any(|(active_id, active)| {
            pending_collides_with_request(
                active_id,
                active,
                conn_id,
                &slot_key,
                &req.stream_id,
                candidate,
                &incoming_windows,
            )
        });
        let foreign_pending_workspace = guard.values().any(|active| {
            active.owner_conn_id != conn_id
                && active.workspace_attempt.as_ref().is_some_and(|a| a.pending())
        });
        let slot_ids: Vec<String> = guard
            .iter()
            .filter(|(k, v)| v.slot_key == slot_key || k.as_str() == req.stream_id.as_str())
            .map(|(k, _)| k.clone())
            .collect();
        let same_slot_active_non_pending = slot_ids.iter().any(|id| {
            guard.get(id).is_some_and(|s| {
                s.owner_conn_id == conn_id
                    && !s.workspace_attempt.as_ref().is_some_and(|a| a.pending())
            })
        });
        let removed_prev: Vec<ActiveStreamOwner> = match crate::ontology::decide_server_stream_reentry(
            crate::ontology::ServerStreamReentryFacts {
                foreign_stream_id_conflict,
                foreign_pending_workspace,
                touches_workspace_stage: (workspace && adapt_geometry) || (candidate && use_stage && adapt_geometry),
                same_conn_stale_pending_workspace,
                same_slot_active_non_pending,
                candidate_request: candidate,
            },
        ) {
            crate::ontology::ServerReentryDecision::RejectForeignStreamId => {
                reject_unavailable_source(&req, out_tx, "串流标识已由其他连接使用。");
                return;
            }
            crate::ontology::ServerReentryDecision::RejectCandidateSlotCollision => {
                reject_unavailable_source(&req, out_tx, "候选布局不能复用活动串流或面板标识。");
                return;
            }
            crate::ontology::ServerReentryDecision::RejectForeignPendingWorkspace => {
                drop(guard);
                emit_stream_start_failure(
                    &req,
                    out_tx,
                    state,
                    StreamStartFailureKind::ForeignPendingLayout,
                    workspace,
                    "主机正在等待其他设备的布局确认，是否选择已支持的组合？",
                    Some("主机正在等待其他设备的布局确认，请稍后重试。"),
                    None,
                    None,
                )
                .await;
                return;
            }
            crate::ontology::ServerReentryDecision::ReleaseSameConnAndRestart => {
                let ids: Vec<String> = guard
                    .iter()
                    .filter(|(k, v)| {
                        (v.owner_conn_id == conn_id
                            && (v.slot_key == slot_key || k.as_str() == req.stream_id.as_str()))
                            || pending_collides_with_request(
                                k,
                                v,
                                conn_id,
                                &slot_key,
                                &req.stream_id,
                                candidate,
                                &incoming_windows,
                            )
                    })
                    .map(|(k, _)| k.clone())
                    .collect();
                ids.into_iter().filter_map(|id| guard.remove(&id)).collect()
            }
            crate::ontology::ServerReentryDecision::Proceed => {
                slot_ids.into_iter().filter_map(|id| guard.remove(&id)).collect()
            }
        };
        let shared_source = if workspace && !candidate && !overview {
            removed_prev
                .iter()
                .find_map(|old| {
                    if old.encoder_key.target_pid == crate::workspace_atlas::ATLAS_PID
                        && guard.values().any(|a| !a.overview && a.encoder_key == old.encoder_key)
                    {
                        Some(old.encoder_key)
                    } else {
                        None
                    }
                })
                .or_else(|| {
                    guard
                        .values()
                        .find(|a| {
                            !a.overview
                                && a.encoder_key.target_pid == crate::workspace_atlas::ATLAS_PID
                        })
                        .map(|a| a.encoder_key)
                })
        } else {
            None
        };
        (removed_prev, shared_source)
    };
    for old in prev_owned {
        release_stream_owner(old, state).await;
    }
    if !candidate && !overview && incoming_windows.len() >= 2 {
        let subsumed_owners: Vec<(String, ActiveStreamOwner)> = {
            let mut guard = state.active_streams.lock().await;
            let subsumed_ids: Vec<String> = guard
                .iter()
                .filter(|(sid, active)| {
                    should_subsume_standalone_stream(crate::media_chips::StandaloneSubsumeHotInput {
                        is_group_start: true,
                        same_conn: active.owner_conn_id == conn_id,
                        slot_differs: active.slot_key != slot_key,
                        stream_differs: sid.as_str() != req.stream_id.as_str(),
                        active_overview: active.overview,
                        active_has_atlas: active.workspace_atlas.is_some(),
                        active_display_id: active.encoder_key.target_display_id,
                        active_requested_count: active.requested_windows.len(),
                        active_focused_window_id: active.focused_window_id,
                        member_overlap: incoming_windows
                            .iter()
                            .any(|&(p, w)| p == active.focused_pid && w == active.focused_window_id),
                    })
                })
                .map(|(sid, _)| sid.clone())
                .collect();
            subsumed_ids
                .into_iter()
                .filter_map(|sid| guard.remove(&sid).map(|owner| (sid, owner)))
                .collect()
        };
        for (sub_sid, old) in subsumed_owners {
            let notify_tx = old.out_tx.clone();
            let sub_target_id = old.target_id.clone();
            tracing::info!(
                subsumed_stream_id = %sub_sid,
                target_id = %sub_target_id,
                "canceling standalone window stream subsumed into multi-app group"
            );
            release_stream_owner(old, state).await;
            let _ = notify_tx.send(json!({
                "type": "remote-window-stream-status",
                "payload": {
                    "streamId": sub_sid,
                    "targetId": sub_target_id,
                    "phase": "stopped",
                    "reason": "subsumed_by_group",
                    "message": "窗口已并入 App 组合，独立流已自动取消",
                    "cleanup": { "status": "released" },
                }
            }));
        }
    }
    if !matches!(source, Some(CaptureSource::Display(_))) && zterm_capture_vt::is_display_asleep(0) {
        for _ in 0..8 {
            zterm_capture_vt::wake_display_now();
            tokio::time::sleep(std::time::Duration::from_millis(150)).await;
            if !zterm_capture_vt::is_display_asleep(0) {
                break;
            }
        }
    }
    let mut virtual_display: Option<Arc<crate::virtual_display::VirtualDisplayLease>> = None;
    let virtual_app_placements: Vec<crate::virtual_display::VirtualDisplayAppPlacementGuard> = Vec::new();
    let mut focused_app_override: Option<(i32, u32)> = None;
    let mut requested_virtual_size: Option<(u32, u32)> = None;
    let (target_pid, target_window_id, target_display_id, display_bounds) = match source {
        Some(CaptureSource::Display(id)) => {
            if zterm_capture_vt::is_display_asleep(id) { zterm_capture_vt::wake_display_now(); }
            let mut bounds = capture_display_bounds(id);
            if bounds.is_none() || zterm_capture_vt::is_display_asleep(id) {
                for _ in 0..10 {
                    zterm_capture_vt::wake_display_now();
                    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
                    bounds = capture_display_bounds(id);
                    if bounds.is_some() && !zterm_capture_vt::is_display_asleep(id) { break; }
                }
            }
            match bounds {
                Some(bounds) => (0, 0, id, Some(bounds)),
                None => { reject_unavailable_source(&req, out_tx, "所选显示器已断开。请刷新来源列表。"); return; }
            }
        }
        Some(CaptureSource::VirtualDisplay(width, height)) => {
            #[cfg(target_os = "linux")]
            let (width, height) = crate::linux_browser_policy::resolve_linux_virtual_display_size(width, height);
            requested_virtual_size = Some((width, height));
            let result = state.virtual_display_manager.acquire_or_create(width, height).await;
            let (lease, reused) = match result {
                Ok(acquired) => acquired,
                Err(message) => {
                    reject_unavailable_source(&req, out_tx, message);
                    return;
                }
            };
            if reused {
                let (cur_w, cur_h) = lease.pixel_size();
                if cur_w.abs_diff(width) > 2 || cur_h.abs_diff(height) > 2 {
                    let has_other_vdd_stream = {
                        let guard = state.active_streams.lock().await;
                        guard
                            .iter()
                            .any(|(sid, s)| sid.as_str() != req.stream_id.as_str() && s._virtual_display.is_some())
                    };
                    if !has_other_vdd_stream {
                        let _lifecycle_guard = state.virtual_display_manager.lock_lifecycle().await;
                        let lease_clone = Arc::clone(&lease);
                        let _resize_guard = state.virtual_display_resize_gate.lock().await;
                        match tokio::task::spawn_blocking(move || lease_clone.swap_resolution(width, height)).await {
                            Ok(Ok(Some((new_id, new_bounds, old_display)))) => {
                                let new_w = new_bounds.2.round().max(320.0) as u32;
                                let new_h = new_bounds.3.round().max(240.0) as u32;
                                {
                                    let mut guard = state.active_streams.lock().await;
                                    for active in guard.values_mut() {
                                        if active._virtual_display.is_some() {
                                            active.target_display_id = new_id;
                                            active.display_bounds = Some(new_bounds);
                                            active.canvas_width = new_w;
                                            active.canvas_height = new_h;
                                        }
                                    }
                                }
                                let encoders_to_switch: Vec<_> = {
                                    let encoders = state.shared_encoders.lock().await;
                                    encoders
                                        .iter()
                                        .filter(|(k, _)| k.target_pid == crate::encoder_pool::VIRTUAL_DISPLAY_ENCODER_PID)
                                        .map(|(_, c)| Arc::clone(c))
                                        .collect()
                                };
                                let switched_any = !encoders_to_switch.is_empty();
                                for cap in encoders_to_switch {
                                    cap.switch_display(new_id, new_w, new_h);
                                }
                                if let Ok(mut cache) = state.targets_cache.lock() {
                                    *cache = None;
                                }
                                if let Some(old) = old_display {
                                    if switched_any {
                                        tokio::spawn(async move {
                                            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
                                            let _ = tokio::task::spawn_blocking(move || drop(old)).await;
                                        });
                                    } else {
                                        drop(old);
                                    }
                                }
                                let preferred_bundle = req
                                    .selected_targets
                                    .first()
                                    .and_then(|t| t.video_target.app_bundle_id.clone());
                                crate::linux_browser_pin::relaunch_browser_after_linux_swap(
                                    matches!(virtual_adapted_app, Some(VirtualAdaptedTarget::AutoLaunchBrowser)),
                                    preferred_bundle,
                                    new_id,
                                    width,
                                    height,
                                );
                                tracing::info!(
                                    req_w = width,
                                    req_h = height,
                                    prev_w = cur_w,
                                    prev_h = cur_h,
                                    new_id,
                                    bounds_w = new_bounds.2,
                                    bounds_h = new_bounds.3,
                                    switched_encoders = switched_any,
                                    "resized reused virtual display to match requested dimensions"
                                );
                            }
                            Ok(Ok(None)) => {}
                            Ok(Err(message)) => {
                                drop(lease);
                                reject_unavailable_source(&req, out_tx, message);
                                return;
                            }
                            Err(err) => {
                                drop(lease);
                                tracing::error!(%err, "virtual display resize task failed");
                                reject_unavailable_source(&req, out_tx, "虚拟扩展屏分辨率调整任务中断。");
                                return;
                            }
                        }
                    }
                }
                focused_app_override = lease.first_app_target();
            } else {
                let mut linux_virtual_browser_launched = false;
                if let Some(adapted_target) = virtual_adapted_app {
                    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
                    if let VirtualAdaptedTarget::AutoLaunchBrowser = adapted_target {
                        let preferred_bundle = req
                            .selected_targets
                            .first()
                            .and_then(|t| t.video_target.app_bundle_id.clone());
                        let disp_id = lease.display_id();
                        let launched = tokio::task::spawn_blocking(move || {
                            crate::browser_launch::launch_browser_on_linux_virtual_display(
                                preferred_bundle.as_deref(),
                                disp_id,
                                width,
                                height,
                            )
                        })
                        .await;
                        match launched {
                            Ok(Ok(())) => {
                                linux_virtual_browser_launched = true;
                            }
                            Ok(Err(message)) => {
                                drop(lease);
                                reject_unavailable_source(&req, out_tx, message);
                                return;
                            }
                            Err(error) => {
                                drop(lease);
                                tracing::error!(%error, "linux virtual display browser launch failed");
                                reject_unavailable_source(&req, out_tx, "虚拟适配屏浏览器启动任务中断。");
                                return;
                            }
                        }
                    }
                    if !linux_virtual_browser_launched {
                        let (app_pid, app_wid) = match adapted_target {
                            VirtualAdaptedTarget::Window { pid, id } => (pid, id),
                            VirtualAdaptedTarget::AutoLaunchBrowser => {
                                let preferred_bundle = req
                                    .selected_targets
                                    .first()
                                    .and_then(|t| t.video_target.app_bundle_id.clone());
                                let launched = tokio::task::spawn_blocking(move || {
                                    crate::browser_launch::ensure_and_discover_browser_window(
                                        preferred_bundle.as_deref(),
                                    )
                                })
                                .await;
                                if let Ok(mut guard) = state.targets_cache.lock() {
                                    *guard = None;
                                }
                                match launched {
                                    Ok(Ok(Some((pid, wid)))) => (pid, wid),
                                    Ok(Ok(None)) => {
                                        drop(lease);
                                        reject_unavailable_source(&req, out_tx, "主机不支持单窗口适配串流。");
                                        return;
                                    }
                                    Ok(Err(message)) => {
                                        drop(lease);
                                        reject_unavailable_source(&req, out_tx, message);
                                        return;
                                    }
                                    Err(error) => {
                                        drop(lease);
                                        tracing::error!(%error, "virtual display browser auto-launch task failed");
                                        reject_unavailable_source(&req, out_tx, "浏览器自动启动任务中断。");
                                        return;
                                    }
                                }
                            }
                        };
                        let vbounds = lease.bounds();
                        let placed = tokio::task::spawn_blocking(move || {
                            place_app_on_virtual_display(app_pid, app_wid, vbounds)
                        })
                        .await;
                        match placed {
                            Ok(Ok(guard)) => {
                                lease.add_app_placement(guard);
                                focused_app_override = Some((app_pid, app_wid));
                            }
                            Ok(Err(message)) => {
                                drop(lease);
                                reject_unavailable_source(&req, out_tx, message);
                                return;
                            }
                            Err(error) => {
                                drop(lease);
                                tracing::error!(%error, "virtual display app placement task failed");
                                reject_unavailable_source(&req, out_tx, "虚拟适配屏窗口放置任务中断。");
                                return;
                            }
                        }
                    }
                } else {
                    let vbounds = lease.bounds();
                    if let Ok(guards) = tokio::task::spawn_blocking(move || {
                        let pinned = restore_pinned_apps_to_virtual_display(vbounds);
                        let tracked: Vec<(i32, u32)> =
                            pinned.iter().map(|g| (g.pid(), g.window_id())).collect();
                        crate::virtual_display::maximize_windows_on_virtual_display(
                            None,
                            vbounds,
                            &tracked,
                        );
                        pinned
                    })
                    .await
                    {
                        if focused_app_override.is_none() {
                            if let Some(last) = guards.last() {
                                focused_app_override = Some((last.pid(), last.window_id()));
                            }
                        }
                        lease.extend_app_placements(guards);
                    }
                }
            }
            let resolved = (0, 0, lease.display_id(), Some(lease.bounds()));
            virtual_display = Some(lease);
            resolved
        }
        Some(CaptureSource::AutoLaunchBrowser) => {
            let preferred_bundle = req.target.video_target.app_bundle_id.clone();
            let launched = tokio::task::spawn_blocking(move || {
                crate::browser_launch::ensure_and_discover_browser_window(preferred_bundle.as_deref())
            })
            .await;
            if let Ok(mut guard) = state.targets_cache.lock() {
                *guard = None;
            }
            match launched {
                Ok(Ok(Some((pid, wid)))) => {
                    focused_app_override = Some((pid, wid));
                    (pid, wid, 0, None)
                }
                Ok(Ok(None)) => (0, 0, 0, capture_display_bounds(0)),
                Ok(Err(message)) => {
                    reject_unavailable_source(&req, out_tx, message);
                    return;
                }
                Err(error) => {
                    tracing::error!(%error, "browser auto-launch task failed");
                    reject_unavailable_source(&req, out_tx, "浏览器自动启动任务中断。");
                    return;
                }
            }
        }
        Some(CaptureSource::Window { pid, id }) => (pid, id, 0, None),
        Some(CaptureSource::Desktop) => (0, 0, 0, None),
        None => { reject_unavailable_source(&req, out_tx, "来源 ID 无效。请刷新来源列表。"); return; }
    };
    // Explicit user-confirmed eviction: release the chosen active stream before
    // checking encoder budget so the freed encoder slot can be reused immediately.
    if let Some(evict_id) = req
        .evict_stream_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let evicted = {
            let mut guard = state.active_streams.lock().await;
            guard.remove(evict_id)
        };
        if let Some(owner) = evicted {
            tracing::info!(
                evicted_stream_id = %evict_id,
                evicted_target = %owner.target_title,
                "evicting active stream by explicit user selection"
            );
            release_stream_owner(owner, state).await;
        }
    }

    // Client-initiated codec negotiation (H.265 MUST be initiated by client; legacy clients stay on H.264).
    let mut codec = match decide_codec_negotiation(
        &req.video_profile,
        crate::media_chips::ExistingGroupCodec::None,
    ) {
        crate::media_chips::CodecNegotiationAction::StartFreshHevc => VideoCodec::Hevc,
        _ => VideoCodec::H264,
    };
    let game_mode = req.video_profile.game_mode.unwrap_or(false);
    let is_smooth = req.video_profile.preference.eq_ignore_ascii_case("smooth");
    let high_fps_or_game = game_mode || req.video_profile.max_frame_rate_fps >= 60;
    let max_allowed_bps = resolve_stream_max_bitrate_cap(relay_only, is_smooth, high_fps_or_game);
    let (capture_width, capture_height) = resolve_virtual_display_capture_size(
        cfg!(target_os = "linux"),
        requested_virtual_size,
        display_bounds,
        req.video_profile.max_capture_width,
        req.video_profile.max_capture_height,
        fit_capture_resolution_for_host(
            req.video_profile.max_capture_width,
            req.video_profile.max_capture_height,
            display_bounds,
            is_smooth,
            relay_only,
            target_display_id != 0 || (target_window_id == 0 && !workspace),
        ),
    );
    let pixels = (capture_width as u64) * (capture_height as u64);
    let effective_bitrate_bps = initial_bitrate(workspace, pixels, req.video_profile.max_bitrate_bps, max_allowed_bps);
    let lane = classify_encoder_quality_lane(relay_only, is_smooth, effective_bitrate_bps);
    let quality_preference = match lane {
        EncoderQualityLane::Sharp => VideoQualityPreference::Quality,
        EncoderQualityLane::Balanced => VideoQualityPreference::Balanced,
        EncoderQualityLane::Smooth => VideoQualityPreference::Smooth,
    };
    let tier = classify_encoding_tier(effective_bitrate_bps, relay_only);
    let effective_stage_targets: Vec<(i32, u32, String)> = if target_display_id == 0 && !effective_multi_targets.is_empty() {
        effective_multi_targets.clone()
    } else if target_pid > 0 && target_window_id > 0 {
        vec![(target_pid, target_window_id, req.target.stream_target_id.clone())]
    } else {
        Vec::new()
    };

    // A pending single window must not expand a live single-app capture, even
    // when both windows belong to the same PID. Its source is the exact SCWindow.
    let independent_candidate = candidate && !workspace && target_window_id > 0
        && effective_stage_targets.len() == 1 && use_stage && cfg!(target_os = "macos");
    let (enc_pid, enc_wid, enc_display_id) = if virtual_display.is_some() {
        (crate::encoder_pool::VIRTUAL_DISPLAY_ENCODER_PID, 0, 0)
    } else if independent_candidate {
        (crate::workspace_attempt::WINDOW_PID, target_window_id, target_display_id)
    } else if !effective_stage_targets.is_empty() && use_stage {
        let (p, w) = stage_page_key(&effective_stage_targets, atlas_plan.as_ref());
        (p, w, target_display_id)
    } else if effective_stage_targets.len() >= 2 {
        let mut h: u32 = 2166136261;
        for (p, w, _) in &effective_stage_targets {
            h = (h ^ (*p as u32)).wrapping_mul(16777619);
            h = (h ^ *w).wrapping_mul(16777619);
        }
        (-(effective_stage_targets.len() as i32), h, target_display_id)
    } else {
        (target_pid, target_window_id, target_display_id)
    };
    let mut encoder_key = EncoderKey {
        target_pid: enc_pid,
        target_window_id: enc_wid,
        target_display_id: enc_display_id,
        codec_id: if codec == VideoCodec::Hevc { 1 } else { 0 },
    };
    // Reconcile against any active encoder already serving this exact target (or superset atlas)
    // across H.264 (0) and HEVC (1) so legacy clients never collide with or upgrade H.264 groups,
    // and non-HEVC joiners cleanly downgrade conflicting HEVC groups back to H.264.
    let matched_existing_key: Option<EncoderKey> = {
        let encoders = state.shared_encoders.lock().await;
        let h264_exact = EncoderKey { codec_id: 0, ..encoder_key };
        let hevc_exact = EncoderKey { codec_id: 1, ..encoder_key };
        if encoders.get(&h264_exact).is_some_and(|c| c.subscriber_count() > 0 && !c.is_encoder_wedged()) {
            Some(h264_exact)
        } else if encoders.get(&hevc_exact).is_some_and(|c| c.subscriber_count() > 0 && !c.is_encoder_wedged()) {
            Some(hevc_exact)
        } else if workspace && !effective_stage_targets.is_empty() {
            let requested_pairs: Vec<(i32, u32)> = effective_stage_targets
                .iter()
                .map(|&(p, w, _)| (p, w))
                .collect();
            let owned_entries: Vec<(EncoderKey, Vec<[u32; 6]>, bool, bool)> = encoders
                .iter()
                .map(|(k, cap)| {
                    (*k, cap.tiles(), cap.subscriber_count() > 0, cap.is_encoder_wedged())
                })
                .collect();
            let entries: Vec<(EncoderKey, &[[u32; 6]], bool, bool)> = owned_entries
                .iter()
                .map(|(k, tiles, active, wedged)| (*k, tiles.as_slice(), *active, *wedged))
                .collect();
            find_reusable_superset_atlas_key(&entries, 0, &requested_pairs)
                .or_else(|| find_reusable_superset_atlas_key(&entries, 1, &requested_pairs))
        } else {
            None
        }
    };
    if let Some(matched_key) = matched_existing_key {
        let existing_codec = if matched_key.codec_id == 1 {
            crate::media_chips::ExistingGroupCodec::Hevc
        } else {
            crate::media_chips::ExistingGroupCodec::H264
        };
        let negotiated = decide_codec_negotiation(&req.video_profile, existing_codec);
        match negotiated {
            crate::media_chips::CodecNegotiationAction::FallbackSharedGroupToH264 => {
                let fallback_demand = EncodingDemand {
                    bitrate_bps: effective_bitrate_bps,
                    fps: req.video_profile.max_frame_rate_fps.clamp(10, 144),
                    gop: req.video_profile.keyframe_interval_sec.unwrap_or(20).clamp(1, 30),
                    shows_cursor: matches!(
                        req.video_profile.cursor_mode.as_deref(),
                        Some("both") | Some("remote-only")
                    ),
                    game_mode,
                };
                if let Some((h264_key, _)) = downgrade_shared_group_to_h264(
                    state,
                    matched_key,
                    target_pid,
                    target_window_id,
                    target_display_id,
                    None,
                    fallback_demand,
                    crate::stream_privacy_policy::resolve_default_remote_audio_enabled(req.audio_enabled),
                )
                .await
                {
                    codec = VideoCodec::H264;
                    encoder_key = h264_key;
                } else {
                    codec = VideoCodec::H264;
                    encoder_key = EncoderKey { codec_id: 0, ..matched_key };
                }
            }
            crate::media_chips::CodecNegotiationAction::ReuseExistingH264 => {
                codec = VideoCodec::H264;
                encoder_key = matched_key;
            }
            crate::media_chips::CodecNegotiationAction::ReuseExistingHevc => {
                codec = VideoCodec::Hevc;
                encoder_key = matched_key;
            }
            _ => {}
        }
    }

    // Host encoder budget gate: counts ONLY distinct hardware encoders (target_pid + window_id + codec).
    // Sharing an existing encoder across unlimited clients (Mac/Phone/Relay/Direct) is ALWAYS free.
    // Also prune any 0-subscriber stale encoders and exclude an encoder exclusively owned by the
    // slot_key being replaced right now so target switching never hits false budget exhaustion.
    let max_encoders = host_max_encoders();
    let mut stale_captures = Vec::new();
    let reservation = {
        let mut encoders = state.shared_encoders.lock().await;
        let stale_keys: Vec<EncoderKey> = encoders
            .iter()
            .filter(|(_, cap)| cap.subscriber_count() == 0 && Arc::strong_count(cap) == 1)
            .map(|(k, _)| *k)
            .collect();
        for k in &stale_keys {
            if let Some(old_cap) = encoders.remove(k) {
                stale_captures.push(old_cap);
            }
        }
        if !stale_keys.is_empty() {
            let mut applied = state.shared_encoder_applied.lock().await;
            let mut metas = state.atlas_metas.lock().await;
            for k in &stale_keys {
                applied.remove(k);
                metas.remove(k);
            }
        }
        let replacing_exclusive_key: Option<EncoderKey> = {
            let guard = state.active_streams.lock().await;
            guard
                .values()
                .find(|s| s.slot_key == slot_key)
                .map(|s| s.encoder_key)
                .filter(|k| encoders.get(k).is_some_and(|c| c.subscriber_count() <= 1))
        };
        let existing_encoder_keys = encoders
            .keys()
            .copied()
            .filter(|k| replacing_exclusive_key != Some(*k) && shared_group_source_key != Some(*k))
            .collect();
        state.encoder_starts.lock().unwrap().reserve(
            existing_encoder_keys,
            encoder_key,
            max_encoders,
        )
    };
    crate::encoder_pool::drop_captures_blocking(stale_captures).await;
    let opening = match reservation {
        Ok(opening) => opening,
        Err(ReservationError::Policy(reason)) => {
            send_stream_error(&req, out_tx, "remote_window_encoder_policy_error", &reason);
            return;
        }
        Err(ReservationError::Capacity(active_encoders)) => {
            let active_streams_summary: Vec<Value> = {
                let guard = state.active_streams.lock().await;
                let mut sub_counts: std::collections::HashMap<EncoderKey, usize> =
                    std::collections::HashMap::new();
                for s in guard.values() {
                    *sub_counts.entry(s.encoder_key).or_insert(0) += 1;
                }
                guard
                    .iter()
                    .map(|(sid, s)| {
                        json!({
                            "streamId": sid,
                            "targetId": s.target_id,
                            "targetTitle": s.target_title,
                            "width": s.canvas_width,
                            "height": s.canvas_height,
                            "subscriberCount": sub_counts.get(&s.encoder_key).copied().unwrap_or(1),
                            "isDesktop": s.focused_pid <= 0 || s.focused_window_id == 0,
                        })
                    })
                    .collect()
            };
            tracing::warn!(
                max_encoders,
                active_encoders,
                requested_pid = enc_pid,
                requested_wid = enc_wid,
                "rejecting stream start: host encoder budget exceeded"
            );
            emit_stream_start_failure(
                &req,
                out_tx,
                state,
                StreamStartFailureKind::EncoderBudgetExceeded,
                workspace,
                &format!("当前主机编码资源已满（上限 {max_encoders} 路独立编码），是否选择已经支持的组合？"),
                Some(&format!("当前主机编码资源已满（上限 {max_encoders} 路独立编码），请先关闭其他串流后重试。")),
                None,
                Some(EncoderBudgetErrorExtra {
                    max_encoders,
                    active_streams: active_streams_summary,
                }),
            )
            .await;
            return;
        }
    };
    // Only same-key requests wait here. Other streams can open, update or close.
    let _opening = opening.lock().await;

    // Desktop viewers never participate in app placement.
    let transition = if enc_pid == STAGE_ATLAS_PID || workspace || independent_candidate {
        Some(state.stage_transition.lock().await)
    } else { None };
    if transition.is_some() {
        let decision = match state.desktop_stage.lock() {
            Ok(m) => decide_stage_transition_pending(
                m.has_pending_workspace(),
                m.is_pending_workspace_owned_by(conn_id),
                candidate,
            ),
            Err(_) => StageTransitionPendingDecision::Reject,
        };
        if decision == StageTransitionPendingDecision::Reject {
            emit_stream_start_failure(
                &req,
                out_tx,
                state,
                StreamStartFailureKind::ForeignPendingLayout,
                workspace,
                "主机正在等待上一份布局确认，是否选择已支持的组合？",
                Some("主机正在等待上一份布局确认，请稍后重试。"),
                None,
                None,
            )
            .await;
            return;
        }
    }
    if let Err(reason) = authorize_capture() {
        reject_unavailable_source(&req, out_tx, reason);
        return;
    }
    let mut placement = if transition.is_some() && candidate {
        let Some(attempt) = crate::virtual_stage::WorkspacePlacement::begin_for_conn(&state.desktop_stage, conn_id) else {
            reject_unavailable_source(&req, out_tx, "主机桌面状态不可用。");
            return;
        };
        Some(attempt)
    } else { None };
    let keep_visible_windows: Vec<_> = state.active_streams.lock().await.values()
        .flat_map(ActiveStreamOwner::stage_keys).collect();
    let mut staged_slots: Vec<crate::encoder_pool::ActiveStagedSlot> = Vec::new();
    let mut tiled_layout: Option<zterm_protocol::RemoteWindowTiledLayout> = None;
    let mut atlas_capture = None;
    let mut atlas_meta: Option<crate::workspace_atlas::AtlasMeta> = None;
    let mut direct_window_capture = independent_candidate;
    let crop_rect: Option<(f64, f64, f64, f64)> = if target_display_id == 0 && use_stage {
        if effective_stage_targets.is_empty() {
            None
        } else {
            // Transmission-page scoped Stage Atlas target merge:
            // 1) Only single-app pages have a popup membership monitor.
            // 2) Only merge `staged_slots` from subscribers sharing the EXACT same `(enc_pid, enc_wid)`
            //    so windows from other apps/streams never leak onto this transmission page.
            let mut atlas_targets: Vec<(i32, u32, String)> = Vec::new();
            let mut shared_anchors = Vec::new();
            let single_app_page = !independent_candidate && enc_wid & 0x8000_0000 == 0;
            #[cfg(target_os = "macos")]
            let Ok(Ok(visible_siblings)) = tokio::task::spawn_blocking(crate::virtual_stage::visible_windows).await else {
                reject_unavailable_source(&req, &out_tx, "无法读取主机窗口列表。");
                return;
            };
            #[cfg(target_os = "windows")]
            let visible_siblings: Vec<(i32, u32)> = tokio::task::spawn_blocking(crate::virtual_stage::visible_windows)
                .await
                .ok()
                .and_then(|r| r.ok())
                .unwrap_or_default();
            #[cfg(not(any(target_os = "macos", target_os = "windows")))]
            let visible_siblings: Vec<(i32, u32)> = Vec::new();
            for &(pid, wid, ref tid) in &effective_stage_targets {
                if !atlas_targets.iter().any(|(p, w, _)| *p == pid && *w == wid) {
                    atlas_targets.push((pid, wid, tid.clone()));
                }
                if !single_app_page {
                    continue;
                }
                for &(sp, sw) in &visible_siblings {
                    if sp == pid
                        && sw > 0
                        && !atlas_targets.iter().any(|(p, w, _)| *p == sp && *w == sw)
                    {
                        atlas_targets.push((sp, sw, format!("app-window:{sp}:{sw}")));
                    }
                }
            }
            state.stage_release_gen.fetch_add(1, Ordering::SeqCst);
            {
                let guard = state.active_streams.lock().await;
                for active in guard.values() {
                    if active.slot_key == slot_key {
                        continue;
                    }
                    if !workspace && !independent_candidate && active.encoder_key.target_pid == enc_pid
                        && active.encoder_key.target_window_id == enc_wid
                        && active.encoder_key.target_display_id == enc_display_id
                    {
                        for target in &active.requested_windows {
                            shared_anchors.push(target.clone());
                            if !atlas_targets.iter().any(|(p, w, _)| *p == target.0 && *w == target.1) {
                                atlas_targets.push(target.clone());
                            }
                        }
                    }
                }
            }
            let atlas_placement_policy = resolve_atlas_stage_placement_policy(workspace, adapt_geometry);
            let multi_opt = if atlas_placement_policy == AtlasStagePlacementPolicy::PreserveNativeLiveBounds {
                None
            } else {
                let ds = Arc::clone(&state.desktop_stage);
                let targets_for_stage = atlas_targets;
                let requested = effective_stage_targets.clone();
                let protected = keep_visible_windows.iter().copied().collect();
                tokio::task::spawn_blocking(move || {
                    let mut guard = ds.lock().ok()?;
                    guard.ensure_stage()?;
                    guard.select_on_desktop(&targets_for_stage, &requested, &shared_anchors, &visible_siblings, protected)
                })
                .await
                .ok()
                .flatten()
            };
            if let Some(multi) = multi_opt {
                staged_slots = multi
                    .slots
                    .iter()
                    .map(|s| crate::encoder_pool::ActiveStagedSlot {
                        anchor: s.anchor,
                        pid: s.pid,
                        window_id: s.window_id,
                        target_id: s.target_id.clone(),
                        x: s.slot.x,
                        y: s.slot.y,
                        w: s.slot.w,
                        h: s.slot.h,
                    })
                    .collect();
                if independent_candidate {
                    if staged_slots.len() != 1 || staged_slots[0].pid != target_pid
                        || staged_slots[0].window_id != target_window_id || !staged_slots[0].anchor {
                        reject_unavailable_source(&req, out_tx, "主机没有确认所选候选窗口。");
                        return;
                    }
                    None
                } else if let Some(plan) = &atlas_plan {
                    let req_is_lan = initial_subscriber_network_tier(&req, relay_only)
                        == crate::encoder_pool::SubscriberNetworkTier::LanDirect;
                    let (initial_packing_mode, union_primaries, initial_fps_divisor, initial_override) =
                        resolve_initial_atlas_packing(
                            state,
                            shared_group_source_key,
                            &effective_stage_targets,
                            &atlas_opts,
                            (target_pid, target_window_id),
                            req_is_lan,
                        )
                        .await;
                    let confirmed = current_catalog().await.and_then(|catalog| {
                        plan.confirm_with_mode_and_primaries(
                            &catalog,
                            &staged_slots,
                            initial_packing_mode,
                            &union_primaries,
                            initial_fps_divisor,
                        )
                    });
                    // Stacked windows share a physical cell only. Each SCWindow has a
                    // dedicated source, so the desktop crop fallback does not apply here.
                    let Some(mut atlas) = confirmed else {
                        schedule_desktop_stage_release_if_unused(state).await;
                        emit_stream_start_failure(
                            &req,
                            out_tx,
                            state,
                            StreamStartFailureKind::SourceUnavailable,
                            false,
                            "无法确认窗口权限、位置或原始像素尺寸，请刷新窗口列表。",
                            None,
                            None,
                            None,
                        )
                        .await;
                        return;
                    };
                    atlas.meta.policy_override = initial_override;
                    tiled_layout = Some(atlas.layout);
                    atlas_meta = Some(atlas.meta);
                    atlas_capture = Some((atlas.canvas, atlas.tiles));
                    None
                } else {
                tiled_layout = if multi.is_whole_frame_fallback {
                    None
                } else {
                    Some(zterm_protocol::RemoteWindowTiledLayout {
                        cols: multi.cols,
                        rows: multi.rows,
                        slots: multi
                            .slots
                            .iter()
                            .map(|s| zterm_protocol::RemoteWindowTiledSlot {
                                target_id: s.target_id.clone(),
                                pid: s.pid,
                                window_id: s.window_id,
                                nx: s.nx,
                                ny: s.ny,
                                nw: s.nw,
                                nh: s.nh,
                            })
                            .collect(),
                        mask_rects: multi
                            .mask_rects
                            .iter()
                            .map(|(nx, ny, nw, nh)| zterm_protocol::RemoteWindowNormalizedRect {
                                nx: *nx,
                                ny: *ny,
                                nw: *nw,
                                nh: *nh,
                            })
                            .collect(),
                    })
                };
                Some(multi.union_rect)
                }
            } else {
                let requested_for_fallback = effective_stage_targets.clone();
                let live_slots = tokio::task::spawn_blocking(move || collect_live_window_slots(&requested_for_fallback))
                    .await
                    .ok()
                    .flatten();
                match resolve_stage_placement_fallback(crate::media_chips::StageFallbackHotInput {
                    stage_ok: false,
                    has_live_bounds: live_slots.is_some(),
                    has_atlas_plan: atlas_plan.is_some(),
                    target_pid,
                    target_window_id,
                    window_capture_available: APP_WINDOW_CAPTURE_AVAILABLE,
                }) {
                    StageFallbackAction::CaptureAtlasLiveBounds => {
                        staged_slots = live_slots.expect("has_live_bounds checked by table");
                        let has_other_focused_slot = {
                            let guard = state.active_streams.lock().await;
                            guard.values().any(|a| {
                                a.owner_conn_id == conn_id && a.is_focused && a.slot_key != slot_key
                            })
                        };
                        if plan_stream_start_focus(candidate, overview, has_other_focused_slot, target_pid, target_window_id).focus_host_window {
                            let _ = tokio::task::spawn_blocking(move || {
                                zterm_input::focus_specific_window(target_pid, target_window_id)
                            })
                            .await;
                        }
                        let plan = atlas_plan.as_ref().expect("atlas_plan present for WorkspaceAtlas mode");
                        let catalog = current_catalog().await;
                        if let Some(rows) = catalog.as_ref().and_then(|c| c.get("windows")).and_then(Value::as_array) {
                            for slot in &mut staged_slots {
                                let wid_str = slot.window_id.to_string();
                                if let Some(frame) = rows
                                    .iter()
                                    .find(|r| {
                                        r.get("pid").and_then(Value::as_i64) == Some(slot.pid as i64)
                                            && r.get("windowId").and_then(Value::as_str) == Some(wid_str.as_str())
                                    })
                                    .and_then(|r| r.get("frame"))
                                {
                                    if let (Some(x), Some(y), Some(w), Some(h)) = (
                                        frame.get("x").and_then(Value::as_f64),
                                        frame.get("y").and_then(Value::as_f64),
                                        frame.get("width").and_then(Value::as_f64),
                                        frame.get("height").and_then(Value::as_f64),
                                    ) {
                                        if w >= 32.0 && h >= 32.0 {
                                            slot.x = x;
                                            slot.y = y;
                                            slot.w = w;
                                            slot.h = h;
                                        }
                                    }
                                }
                            }
                        }
                        let starting_client_class = crate::encoder_pool::classify_subscriber_client_class(
                            req.client_instance_id.as_deref(),
                            if adapt_geometry { Some("adapt") } else { Some("preserve") },
                        );
                        let req_is_lan = initial_subscriber_network_tier(&req, relay_only)
                            == crate::encoder_pool::SubscriberNetworkTier::LanDirect;
                        let (initial_packing_mode, union_primaries, initial_fps_divisor, initial_override) =
                            resolve_initial_atlas_packing(
                                state,
                                shared_group_source_key,
                                &effective_stage_targets,
                                &atlas_opts,
                                (target_pid, target_window_id),
                                req_is_lan,
                            )
                            .await;
                        let confirmed = catalog
                            .as_ref()
                            .and_then(|cat| {
                                plan.confirm_with_mode_and_primaries(
                                    cat,
                                    &staged_slots,
                                    initial_packing_mode,
                                    &union_primaries,
                                    initial_fps_divisor,
                                )
                            })
                            .map(|mut a| {
                                a.meta.policy_override = initial_override;
                                a
                            });
                        let Some(atlas) = confirmed else {
                            let catalog_rows = catalog
                                .as_ref()
                                .and_then(|c| c.get("windows"))
                                .and_then(Value::as_array);
                            let mismatches: Vec<Value> = staged_slots
                                .iter()
                                .map(|s| {
                                    let wid_str = s.window_id.to_string();
                                    let cat_row = catalog_rows.and_then(|rows| {
                                        rows.iter().find(|r| {
                                            r.get("pid").and_then(Value::as_i64) == Some(s.pid as i64)
                                                && r.get("windowId").and_then(Value::as_str) == Some(wid_str.as_str())
                                        })
                                    });
                                    json!({
                                        "pid": s.pid,
                                        "windowId": s.window_id,
                                        "live": { "x": s.x, "y": s.y, "w": s.w, "h": s.h },
                                        "catalogFrame": cat_row.and_then(|r| r.get("frame")).cloned(),
                                        "catalogSourcePx": cat_row.map(|r| json!({
                                            "w": r.get("sourcePixelWidth"),
                                            "h": r.get("sourcePixelHeight"),
                                            "atlas": r.get("workspaceAtlas"),
                                        })),
                                    })
                                })
                                .collect();
                            tracing::warn!(
                                stream_id = %req.stream_id,
                                ?mismatches,
                                "workspace_atlas plan.confirm rejected native live bounds"
                            );
                            schedule_desktop_stage_release_if_unused(state).await;
                            emit_stream_start_failure(
                                &req,
                                out_tx,
                                state,
                                StreamStartFailureKind::SourceUnavailable,
                                false,
                                "窗口状态已变化，请刷新窗口列表后重试。",
                                None,
                                None,
                                None,
                            )
                            .await;
                            return;
                        };
                        tiled_layout = Some(atlas.layout);
                        atlas_meta = Some(atlas.meta);
                        atlas_capture = Some((atlas.canvas, atlas.tiles));
                        None
                    }
                    StageFallbackAction::CaptureDirectWindowLiveBounds => {
                        staged_slots = live_slots.expect("has_live_bounds checked by table");
                        let has_other_focused_slot = {
                            let guard = state.active_streams.lock().await;
                            guard.values().any(|a| {
                                a.owner_conn_id == conn_id && a.is_focused && a.slot_key != slot_key
                            })
                        };
                        if plan_stream_start_focus(candidate, overview, has_other_focused_slot, target_pid, target_window_id).focus_host_window {
                            let _ = tokio::task::spawn_blocking(move || {
                                zterm_input::focus_specific_window(target_pid, target_window_id)
                            })
                            .await;
                        }
                        direct_window_capture = true;
                        tiled_layout = None;
                        None
                    }
                    StageFallbackAction::RejectUnavailable | StageFallbackAction::UseStaged => {
                        schedule_desktop_stage_release_if_unused(state).await;
                        emit_stream_start_failure(
                            &req,
                            out_tx,
                            state,
                            StreamStartFailureKind::SourceUnavailable,
                            false,
                            "所选窗口已关闭或无法唤起，请刷新窗口列表。",
                            None,
                            None,
                            None,
                        )
                        .await;
                        return;
                    }
                }
            }
        }
    } else {
        None
    };

    if target_display_id == 0 && !use_stage && !overview && target_pid > 0 && target_window_id > 0 {
        let ready = tokio::task::spawn_blocking(move || {
            let bounds = zterm_input::ensure_window_capturable(target_pid, target_window_id);
            let alive = bounds.is_some() || zterm_input::is_window_alive(target_window_id);
            (bounds, alive)
        })
        .await;
        match ready {
            Ok((Some((x, y, w, h)), _)) => {
                tracing::info!(
                    stream_id = %req.stream_id,
                    pid = target_pid,
                    wid = target_window_id,
                    x,
                    y,
                    w,
                    h,
                    "ensured single-window target is capturable"
                );
            }
            Ok((None, false)) => {
                tracing::warn!(
                    stream_id = %req.stream_id,
                    pid = target_pid,
                    wid = target_window_id,
                    "rejecting single-window stream start: target window is closed"
                );
                reject_unavailable_source(&req, out_tx, "所选窗口已关闭，请刷新窗口列表。");
                return;
            }
            Ok((None, true)) => {
                tracing::warn!(
                    stream_id = %req.stream_id,
                    pid = target_pid,
                    wid = target_window_id,
                    "single-window target is alive but bounds are still unavailable; continuing capture"
                );
            }
            Err(error) => {
                tracing::warn!(
                    stream_id = %req.stream_id,
                    pid = target_pid,
                    wid = target_window_id,
                    %error,
                    "ensure_window_capturable task failed"
                );
            }
        }
    }

    // 3-Phase Smooth Atlas Expansion Handoff (Table 2B):
    // When a newly added APP/window expands the shared StageAtlas bounding rectangle:
    //   Phase 1: Broadcast `remote-window-atlas-expanding` so clients enter ReauthorizingPrimary
    //   Phase 2: Update `sourceRect` + force immediate IDR on the shared encoder (zero reconnect)
    //   Phase 3: Broadcast authoritative `remote-window-atlas-layout` with monotonic `layoutRev`
    if let Some((rx, ry, rw, rh)) = crop_rect {
        let next_layout_rev = state.atlas_layout_rev.fetch_add(1, Ordering::Relaxed) + 1;
        let (existing_subscribers, bbox_changed): (Vec<crate::encoder_pool::OutboundWsTx>, bool) = {
            let mut guard = state.active_streams.lock().await;
            let mut subs = Vec::new();
            let mut changed = false;
            for active in guard.values_mut() {
                if active.encoder_key.target_pid == enc_pid
                    && active.encoder_key.target_window_id == enc_wid
                    && active.encoder_key.target_display_id == enc_display_id
                {
                    if let Some((px, py, pw, ph)) = active.crop_rect {
                        if (px - rx).abs() > 1.0
                            || (py - ry).abs() > 1.0
                            || (pw - rw).abs() > 1.0
                            || (ph - rh).abs() > 1.0
                        {
                            changed = true;
                        }
                    } else {
                        changed = true;
                    }
                    active.crop_rect = Some((rx, ry, rw, rh));
                    active.staged_slots = staged_slots.clone();
                    subs.push(active.out_tx.clone());
                }
            }
            (subs, changed)
        };
        if bbox_changed && !existing_subscribers.is_empty() {
            if let Ok(encoded) = serde_json::to_string(&json!({
                "type": "remote-window-atlas-expanding",
                "payload": {
                    "nextLayoutRev": next_layout_rev,
                    "nextAtlasBounds": { "x": rx, "y": ry, "w": rw, "h": rh },
                }
            })) {
                let raw: Arc<str> = Arc::from(encoded);
                for tx in &existing_subscribers {
                    let _ = tx.send_pre_serialized(Arc::clone(&raw));
                }
            }
        }
        let matching_caps: Vec<_> = {
            let encoders = state.shared_encoders.lock().await;
            encoders
                .iter()
                .filter(|(k, _)| {
                    k.target_pid == enc_pid
                        && k.target_window_id == enc_wid
                        && k.target_display_id == enc_display_id
                })
                .map(|(_, c)| Arc::clone(c))
                .collect()
        };
        for cap in matching_caps {
            cap.set_source_rect(rx, ry, rw, rh);
            if bbox_changed {
                cap.force_keyframe();
            }
        }
        if !existing_subscribers.is_empty() {
            if let Some(ref tl) = tiled_layout {
                if let Ok(encoded) = serde_json::to_string(&json!({
                    "type": "remote-window-atlas-layout",
                    "payload": {
                        "layoutRev": next_layout_rev,
                        "atlasBounds": { "x": rx, "y": ry, "w": rw, "h": rh },
                        "tiledLayout": tl,
                    }
                })) {
                    let raw: Arc<str> = Arc::from(encoded);
                    for tx in &existing_subscribers {
                        let _ = tx.send_pre_serialized(Arc::clone(&raw));
                    }
                }
            }
        }
    }

    // Match capture canvas aspect ratio to the uniform tiled slot (or multi-app union rect)
    // so SCStream renders 1:1 pixels with zero letterboxing or cropping.
    let (final_width, final_height) = if direct_window_capture {
        let Some(slot) = staged_slots.first() else {
            reject_unavailable_source(&req, out_tx, "候选窗口缺少已确认的尺寸。");
            return;
        };
        zterm_capture_vt::fit_canvas((capture_width, capture_height), slot.w, slot.h)
    } else if let Some((canvas, _)) = &atlas_capture {
        *canvas
    } else if workspace {
        emit_stream_start_failure(
            &req,
            out_tx,
            state,
            StreamStartFailureKind::SourceUnavailable,
            false,
            "主机窗口组合暂不可用，请刷新窗口列表后重试。",
            None,
            None,
            None,
        )
        .await;
        return;
    } else if let Some((_cx, _cy, cw, ch)) = crop_rect.or(display_bounds) {
        zterm_capture_vt::fit_canvas((capture_width, capture_height), cw, ch)
    } else {
        (capture_width, capture_height)
    };
    let hint_is_wan = req
        .network_path_hint
        .as_deref()
        .is_some_and(|h| h.eq_ignore_ascii_case("wan"));
    let (init_bps_cap, init_fps_cap, init_is_lan_direct) =
        resolve_non_lan_initial_encoder_start(relay_only, hint_is_wan);
    let initial_fps = req
        .video_profile
        .max_frame_rate_fps
        .clamp(10, 144)
        .min(init_fps_cap.unwrap_or(144));
    let initial_capture_bitrate_bps = init_bps_cap
        .map_or(effective_bitrate_bps, |cap| effective_bitrate_bps.min(cap));
    let audio_default =
                    crate::stream_privacy_policy::resolve_default_remote_audio_enabled(req.audio_enabled);
    if let Err(reason) = authorize_capture() {
        reject_unavailable_source(&req, out_tx, reason);
        return;
    }
    let steady_path_class = zterm_network::classify_network_path(relay_only, init_is_lan_direct);
    let steady_is_mobile = crate::encoder_pool::classify_subscriber_client_class(
        req.client_instance_id.as_deref(),
        if adapt_geometry { Some("adapt") } else { Some("preserve") },
    ) == crate::encoder_pool::SubscriberClientClass::Mobile;
    let steady_gop_rate = zterm_network::resolve_steady_gop_rate_policy(
        steady_path_class,
        steady_is_mobile,
        game_mode,
        0,
    );
    let default_gop_sec = steady_gop_rate.gop_sec;
    let resolved_gop_sec = req
        .video_profile
        .keyframe_interval_sec
        .filter(|&v| v > 0)
        .unwrap_or(default_gop_sec)
        .clamp(1, 30);
    let capture_cfg = CaptureConfig {
        codec,
        width: final_width,
        height: final_height,
        fps: initial_fps,
        bitrate_bps: initial_capture_bitrate_bps.min(steady_gop_rate.effective_ceiling_bps),
        keyframe_interval_sec: resolved_gop_sec,
        target_pid,
        target_window_id,
        target_display_id,
        crop_x: crop_rect.map(|r| r.0).unwrap_or(0.0),
        crop_y: crop_rect.map(|r| r.1).unwrap_or(0.0),
        crop_w: crop_rect.map(|r| r.2).unwrap_or(0.0),
        crop_h: crop_rect.map(|r| r.3).unwrap_or(0.0),
        shows_cursor: matches!(
            req.video_profile.cursor_mode.as_deref(),
            Some("both") | Some("remote-only")
        ),
        game_mode,
        is_lan_direct: init_is_lan_direct,
    };
    let initial_demand = EncodingDemand {
        bitrate_bps: capture_cfg.bitrate_bps,
        fps: capture_cfg.fps,
        gop: capture_cfg.keyframe_interval_sec,
        shows_cursor: capture_cfg.shows_cursor,
        game_mode: capture_cfg.game_mode,
    };
    let existing_capture = state.shared_encoders.lock().await.get(&encoder_key).cloned();
    let had_existing_capture = existing_capture.is_some();
    let publish_workspace = (workspace || candidate) && !had_existing_capture;
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    let (capture_budget, tiles) = atlas_capture.unwrap_or(((capture_width, capture_height), Vec::new()));
    let existing_subscriber_zero = existing_capture
        .as_ref()
        .is_some_and(|c| c.subscriber_count() == 0);
    let existing_encoder_wedged = existing_capture
        .as_ref()
        .is_some_and(|c| c.is_encoder_wedged());
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    let existing_workspace_matches = existing_capture
        .as_ref()
        .is_some_and(|c| !workspace || c.covers_all_windows(&tiles));
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let existing_workspace_matches = existing_capture.is_some();
    let existing_has_lan = existing_capture
        .as_ref()
        .is_some_and(|c| c.lan_subscriber_count() > 0);
    let route_compatible = !existing_has_lan
        || (!relay_only
            && !is_smooth
            && existing_capture
                .as_ref()
                .is_none_or(|c| c.max_bitrate_bps() <= effective_bitrate_bps.saturating_mul(150) / 100));
    let reuse_decision = crate::ontology::decide_server_encoder_reuse(
        crate::ontology::ServerEncoderReuseFacts {
            has_existing_encoder: existing_capture.is_some(),
            subscriber_count_zero: existing_subscriber_zero,
            encoder_wedged: existing_encoder_wedged,
            workspace_matches: existing_workspace_matches,
            route_compatible,
        },
    );
    let publish_workspace = publish_workspace
        || ((workspace || candidate)
            && reuse_decision == crate::ontology::ServerEncoderReuseDecision::EvictStaleAndCreateFresh);
    let shared_capture = match reuse_decision {
        crate::ontology::ServerEncoderReuseDecision::ReuseExisting => {
            let existing = existing_capture.expect("existing encoder present");
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            if workspace && (existing.dimensions() != capture_budget || !existing.matches_tiles(&tiles)) {
                tiled_layout = project_existing_atlas_layout(
                    existing.dimensions(),
                    &existing.tiles(),
                    tiled_layout.as_ref(),
                )
                .or(tiled_layout);
                tracing::info!(
                    ?encoder_key,
                    existing_dims = ?existing.dimensions(),
                    requested_dims = ?capture_budget,
                    "reusing active workspace atlas encoder with existing pixel layout"
                );
            }
            tracing::info!(
                ?encoder_key,
                subs = existing.subscriber_count(),
                "reusing shared hardware encoder for multi-client fan-out"
            );
            existing
        }
        crate::ontology::ServerEncoderReuseDecision::CreateDistinctEncoder => {
            let mut next_wid = encoder_key.target_window_id;
            {
                let encoders = state.shared_encoders.lock().await;
                loop {
                    next_wid = next_wid.wrapping_add(1) | 0x8000_0000;
                    let candidate_key = EncoderKey {
                        target_window_id: next_wid,
                        ..encoder_key
                    };
                    if !encoders.contains_key(&candidate_key) {
                        encoder_key = candidate_key;
                        break;
                    }
                }
            }
            tracing::info!(
                ?encoder_key,
                "active encoder key had incompatible subscribers; allocating distinct encoder instead of refusing"
            );
            if cfg!(target_os = "macos") && !crate::query_tcc_permissions().1 {
                if workspace || crop_rect.is_some() {
                    schedule_desktop_stage_release_if_unused(state).await;
                }
                emit_stream_start_failure(
                    &req,
                    out_tx,
                    state,
                    StreamStartFailureKind::ScreenRecordingPermissionDenied,
                    false,
                    SCREEN_RECORDING_DENIED_MESSAGE,
                    None,
                    None,
                    None,
                )
                .await;
                return;
            }
            let startup_timeout_ms = if tiles.is_empty() { 5000 } else { 8000 };
            let arc_cap = match open_capture_session(capture_cfg.clone(), capture_budget, &tiles, startup_timeout_ms).await {
                Ok(cap) => cap,
                Err(err) => {
                    if workspace || crop_rect.is_some() {
                        schedule_desktop_stage_release_if_unused(state).await;
                    }
                    handle_capture_open_error(&req, out_tx, state, err).await;
                    return;
                }
            };
            if publish_workspace {
                arc_cap
            } else {
                let mut encoders = state.shared_encoders.lock().await;
                encoders.insert(encoder_key, Arc::clone(&arc_cap));
                state
                    .shared_encoder_applied
                    .lock()
                    .await
                    .insert(encoder_key, initial_demand);
                if let Some(ref meta) = atlas_meta {
                    state.atlas_metas.lock().await.insert(encoder_key, meta.clone());
                }
                arc_cap
            }
        }
        crate::ontology::ServerEncoderReuseDecision::EvictStaleAndCreateFresh
        | crate::ontology::ServerEncoderReuseDecision::CreateFresh => {
            if reuse_decision == crate::ontology::ServerEncoderReuseDecision::EvictStaleAndCreateFresh {
                if existing_encoder_wedged {
                    tracing::warn!(
                        ?encoder_key,
                        subs = existing_capture.as_ref().map_or(0, |c| c.subscriber_count()),
                        "evicting wedged hardware encoder (pending keyframe stalled >= 5s) and creating fresh encoder"
                    );
                }
                let mut evicted = Vec::new();
                if let Some(old_cap) = state.shared_encoders.lock().await.remove(&encoder_key) {
                    evicted.push(old_cap);
                }
                state.shared_encoder_applied.lock().await.remove(&encoder_key);
                state.atlas_metas.lock().await.remove(&encoder_key);
                if let Some(existing_cap) = existing_capture {
                    evicted.push(existing_cap);
                }
                crate::encoder_pool::drop_captures_blocking(evicted).await;
            }
            if cfg!(target_os = "macos") && !crate::query_tcc_permissions().1 {
                if workspace || crop_rect.is_some() {
                    schedule_desktop_stage_release_if_unused(state).await;
                }
                emit_stream_start_failure(
                    &req,
                    out_tx,
                    state,
                    StreamStartFailureKind::ScreenRecordingPermissionDenied,
                    false,
                    SCREEN_RECORDING_DENIED_MESSAGE,
                    None,
                    None,
                    None,
                )
                .await;
                return;
            }
            let startup_timeout_ms = if tiles.is_empty() { 5000 } else { 8000 };
            let arc_cap = match open_capture_session(capture_cfg.clone(), capture_budget, &tiles, startup_timeout_ms).await {
                Ok(cap) => cap,
                Err(err) => {
                    if workspace || crop_rect.is_some() {
                        schedule_desktop_stage_release_if_unused(state).await;
                    }
                    handle_capture_open_error(&req, out_tx, state, err).await;
                    return;
                }
            };
            // Workspace opens are serialized by _opening and stage_transition.
            // Until the transport is ready an abort must drop the unpublished VT session.
            if publish_workspace {
                arc_cap
            } else {
                let mut discarded = Vec::new();
                let selected = {
                    let mut encoders = state.shared_encoders.lock().await;
                    if let Some(existing) = encoders.get(&encoder_key) {
                        discarded.push(arc_cap);
                        Arc::clone(existing)
                    } else {
                        encoders.insert(encoder_key, Arc::clone(&arc_cap));
                        state
                            .shared_encoder_applied
                            .lock()
                            .await
                            .insert(encoder_key, initial_demand);
                        if let Some(ref meta) = atlas_meta {
                            state.atlas_metas.lock().await.insert(encoder_key, meta.clone());
                        }
                        Arc::clone(&arc_cap)
                    }
                };
                crate::encoder_pool::drop_captures_blocking(discarded).await;
                selected
            }
        }
    };

    let (ev_tx, ev_rx) = mpsc::unbounded_channel::<WebRtcEvent>();
    tracing::info!(
        conn_id,
        stream_id = %req.stream_id,
        slot_key = %slot_key,
        codec = ?codec,
        tier = tier.as_str(),
        width = capture_cfg.width,
        height = capture_cfg.height,
        fps = capture_cfg.fps,
        bitrate_bps = capture_cfg.bitrate_bps,
        ice_servers = req.ice_servers.len(),
        relay_only,
        "starting shared WebRtcStreamSession"
    );
    let (webrtc, offer_sdp) = match WebRtcStreamSession::start_shared_with_preference(
        Arc::clone(&shared_capture),
        codec,
        req.ice_servers.clone(),
        relay_only,
        quality_preference,
        ev_tx,
    )
    .await
    {
        Ok(res) => res,
        Err(err) => {
            if workspace || crop_rect.is_some() {
                schedule_desktop_stage_release_if_unused(state).await;
            }
            tracing::warn!(
                request_id = %req.request_id,
                stream_id = %req.stream_id,
                error = %err,
                "webrtc start_shared failed"
            );
            send_stream_error(&req, out_tx, "remote_window_start_failed", &err.to_string());
            return;
        }
    };

    if publish_workspace {
        let replaced = {
            let mut encoders = state.shared_encoders.lock().await;
            let mut applied = state.shared_encoder_applied.lock().await;
            let prev = encoders.insert(encoder_key, Arc::clone(&shared_capture));
            applied.insert(encoder_key, initial_demand);
            if let Some(ref meta) = atlas_meta {
                state.atlas_metas.lock().await.insert(encoder_key, meta.clone());
            }
            prev
        };
        if let Some(old_cap) = replaced {
            crate::encoder_pool::drop_captures_blocking(vec![old_cap]).await;
        }
    }
    let target_id = if req.target.stream_target_id.trim().is_empty() {
        req.stream_id.clone()
    } else {
        req.target.stream_target_id.clone()
    };
    let target_title = req
        .target
        .video_target
        .owner_name
        .as_deref()
        .map(str::trim)
        .filter(|s| target_display_id == 0 && !s.is_empty())
        .or_else(|| {
            let t = req.target.video_target.title.trim();
            if t.is_empty() { None } else { Some(t) }
        })
        .unwrap_or("Remote Window")
        .to_string();
    let (actual_canvas_w, actual_canvas_h) = shared_capture.dimensions();
    let mut canvas_w = if actual_canvas_w > 0 { actual_canvas_w } else { capture_cfg.width & !1 };
    let mut canvas_h = if actual_canvas_h > 0 { actual_canvas_h } else { capture_cfg.height & !1 };
    let epoch = state.next_epoch.fetch_add(1, Ordering::Relaxed);
    let (remote_audio_enabled, remote_audio_game_mode, audio_subscription) =
        register_stream_audio(
            state,
            &req.stream_id,
            epoch,
            out_tx,
            &webrtc,
            audio_default,
            game_mode,
        );
    // The independent SCWindow has no sourceRect. Retain host coordinates for
    // input and transfer, without ever applying a desktop crop to that filter.
    let input_bounds = if direct_window_capture {
        staged_slots.first().map(|slot| (slot.x,slot.y,slot.w,slot.h))
    } else { crop_rect };
    let staged_slots_for_migration = staged_slots.clone();
    let requested_windows_for_migration = effective_stage_targets.clone();
    let tiled_layout_for_migration = tiled_layout.clone();
    let primary_focused_pid = focused_app_override.map(|(p, _)| p).unwrap_or(target_pid);
    let primary_focused_wid = focused_app_override.map(|(_, w)| w).unwrap_or(target_window_id);
    let target_title_for_migration = target_title.clone();
    {
        let mut guard = state.active_streams.lock().await;
        let claim = claim_subscriber_focus(
            &mut guard,
            conn_id,
            &slot_key,
            candidate,
            overview,
            target_pid,
            target_window_id,
        );
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        if let Some(pref) = req
            .network_priority_preference
            .as_deref()
            .and_then(crate::encoder_pool::EncoderNetworkClass::from_wire)
        {
            state.encoder_priority.lock().await.entry(encoder_key).or_default().primary_network = Some(pref);
        }
        let initial_network_tier = initial_subscriber_network_tier(&req, relay_only);
        let init_primary_keys = crate::workspace_atlas::resolve_primary_keys_from_target_ids(
            &effective_stage_targets,
            &atlas_opts.primary_target_ids,
            (primary_focused_pid, primary_focused_wid),
        );
        crate::workspace_atlas::upsert_subscriber_atlas_intent(
            &req.stream_id,
            crate::workspace_atlas::SubscriberAtlasIntent {
                epoch,
                primary_target_ids: crate::workspace_atlas::dedupe_target_ids(&atlas_opts.primary_target_ids),
                primary_keys: init_primary_keys,
                policy_override: atlas_opts.policy_override,
                network_class: crate::workspace_atlas::AtlasRouteClass::from_is_lan_direct(
                    initial_network_tier == crate::encoder_pool::SubscriberNetworkTier::LanDirect,
                ),
            },
        );
        let last_heartbeat_at_ms = Arc::new(std::sync::atomic::AtomicU64::new(crate::encoder_pool::current_epoch_ms()));
        webrtc.set_heartbeat_tracker(Arc::clone(&last_heartbeat_at_ms));
        guard.insert(
            req.stream_id.clone(),
            ActiveStreamOwner {
                ime_click_revision: 0,
                #[cfg(target_os = "macos")]
                source_slot: shared_capture.source_slot(),
                overview,
                workspace_attempt: candidate.then(|| crate::workspace_attempt::Attempt::new(
                    &req.stream_id, &req.request_id, placement.take())),
                workspace_atlas: workspace.then(|| tiled_layout.clone()).flatten(),
                adapt_geometry,
                owner_conn_id: conn_id,
                slot_key,
                epoch,
                encoder_key,
                crop_rect: input_bounds,
                display_bounds,
                target_display_id,
                staged_slots,
                requested_windows: effective_stage_targets,
                focused_pid: primary_focused_pid,
                focused_window_id: primary_focused_wid,
                target_id: target_id.clone(),
                target_title,
                relay_only,
                network_tier: initial_network_tier,
                quality_lane: lane,
                client_class: subscriber_client_class(&req, adapt_geometry),
                requested_virtual_size,
                last_active_ms: if claim || requested_virtual_size.is_some() { now_ms } else { 0 },
                last_heartbeat_at_ms: Arc::clone(&last_heartbeat_at_ms),
                canvas_width: canvas_w,
                canvas_height: canvas_h,
                is_focused: claim,
                video_paused: req.video_profile.video_paused.unwrap_or(false),
                demand: initial_demand,
                webrtc: Arc::clone(&webrtc),
                out_tx: out_tx.clone(),
                remote_audio_enabled: Arc::clone(&remote_audio_enabled),
                remote_audio_game_mode: Arc::clone(&remote_audio_game_mode),
                manual_connect: req.manual_connect.unwrap_or(false),
                _audio_subscription: audio_subscription,
                _virtual_app_placements: virtual_app_placements,
                _virtual_display: virtual_display,
            },
        );
    }
    drop(transition);
    crate::host_privacy_audio::reconcile_state(state).await;
    let unit_primary = state
        .encoder_priority
        .lock()
        .await
        .get(&encoder_key)
        .and_then(|p| p.primary_network);
    let _ = out_tx.send(json!({
        "type": "remote-window-encoder-priority-result",
        "payload": {
            "streamId": req.stream_id,
            "ok": true,
            "primaryNetwork": unit_primary.unwrap_or(crate::encoder_pool::EncoderNetworkClass::Wan).as_str(),
            "updatedAtMs": crate::encoder_pool::current_epoch_ms(),
            "global": false,
        }
    }));
    if requested_virtual_size.is_some() {
        crate::virtual_display::reconcile_virtual_display_size(&state).await;
    }
    if decide_shared_group_mutation(
        workspace,
        !candidate,
        !overview,
        shared_group_source_key.is_some(),
        shared_group_source_key.is_some_and(|old_k| old_k != encoder_key),
    ) == SharedGroupMutationAction::MigrateSiblingsInPlace
    {
        if let Some(old_key) = shared_group_source_key {
            let siblings: Vec<(String, Arc<WebRtcStreamSession>, crate::encoder_pool::OutboundWsTx)> = {
                let guard = state.active_streams.lock().await;
                guard
                    .iter()
                    .filter(|(sid, a)| {
                        sid.as_str() != req.stream_id.as_str()
                            && !a.overview
                            && a.encoder_key == old_key
                    })
                    .map(|(sid, a)| (sid.clone(), Arc::clone(&a.webrtc), a.out_tx.clone()))
                    .collect()
            };
            if !siblings.is_empty() {
                for (_, sib_webrtc, _) in &siblings {
                    let sib_slot = shared_capture.subscribe();
                    sib_webrtc
                        .swap_shared_group_capture(Arc::clone(&shared_capture), sib_slot)
                        .await;
                }
                let sib_ids: std::collections::HashSet<&str> =
                    siblings.iter().map(|(id, _, _)| id.as_str()).collect();
                {
                    let mut guard = state.active_streams.lock().await;
                    for (sid, active) in guard.iter_mut() {
                        if !sib_ids.contains(sid.as_str()) {
                            continue;
                        }
                        active.encoder_key = encoder_key;
                        #[cfg(target_os = "macos")]
                        {
                            active.source_slot = shared_capture.source_slot();
                        }
                        active.workspace_atlas = tiled_layout_for_migration.clone();
                        active.staged_slots = staged_slots_for_migration.clone();
                        active.requested_windows = requested_windows_for_migration.clone();
                        active.canvas_width = canvas_w;
                        active.canvas_height = canvas_h;
                        if !requested_windows_for_migration
                            .iter()
                            .any(|&(p, w, _)| p == active.focused_pid && w == active.focused_window_id)
                        {
                            active.focused_pid = primary_focused_pid;
                            active.focused_window_id = primary_focused_wid;
                            active.target_id = target_id.clone();
                            active.target_title = target_title_for_migration.clone();
                        }
                    }
                }
                let removed_old_cap = state.shared_encoders.lock().await.remove(&old_key);
                state.shared_encoder_applied.lock().await.remove(&old_key);
                state.atlas_metas.lock().await.remove(&old_key);
                if let Some(old_cap) = removed_old_cap {
                    crate::encoder_pool::drop_captures_blocking(vec![old_cap]).await;
                }
                let cached_windows = state.targets_cache.lock().ok().and_then(|guard| {
                    guard
                        .as_ref()
                        .and_then(|(_, val)| val.get("windows").and_then(Value::as_array).cloned())
                });
                let group_id = build_active_group_id(encoder_key);
                let members_json =
                    build_members_json(cached_windows.as_deref(), &requested_windows_for_migration);
                let rev = state
                    .atlas_layout_rev
                    .fetch_add(1, Ordering::Relaxed)
                    + 1;
                for (sib_sid, _, tx) in &siblings {
                    let _ = tx.send(json!({
                        "type": "remote-window-atlas-layout",
                        "payload": {
                            "streamId": sib_sid,
                            "layoutRev": rev,
                            "groupId": group_id,
                            "members": members_json,
                            "atlasBounds": { "x": 0, "y": 0, "w": canvas_w, "h": canvas_h },
                            "tiledLayout": tiled_layout_for_migration,
                        }
                    }));
                }
                tracing::info!(
                    ?old_key,
                    ?encoder_key,
                    migrated_siblings = siblings.len(),
                    group_id = %group_id,
                    "migrated shared group subscribers in-place after membership change"
                );
            }
        }
    }
    reconcile_shared_encoder(encoder_key, state).await;
    if workspace && !candidate && !overview && had_existing_capture {
        reconcile_atlas_packing_mode(encoder_key, state, Some(&req.stream_id)).await;
        if let Some(active) = state.active_streams.lock().await.get(&req.stream_id) {
            let (synced_w, synced_h, synced_layout) = sync_offer_atlas_from_active(
                canvas_w,
                canvas_h,
                tiled_layout,
                active.canvas_width,
                active.canvas_height,
                active.workspace_atlas.as_ref(),
            );
            canvas_w = synced_w;
            canvas_h = synced_h;
            tiled_layout = synced_layout;
        }
    }
    if workspace && !candidate && !overview && requested_windows_for_migration.len() >= 2 {
        if let Some(path) = crate::workspace_atlas::shared_group_store_path() {
            let cached_windows = state.targets_cache.lock().ok().and_then(|guard| {
                guard
                    .as_ref()
                    .and_then(|(_, val)| val.get("windows").and_then(Value::as_array).cloned())
            });
            let members_to_save = requested_windows_for_migration.clone();
            let _ = tokio::task::spawn_blocking(move || {
                if let Err(err) = crate::workspace_atlas::save_persisted_shared_group(
                    &path,
                    cached_windows.as_deref(),
                    &members_to_save,
                ) {
                    tracing::warn!(%err, "failed to persist canonical shared app group");
                }
            })
            .await;
        }
    }
    let tiled_layout = match (&atlas_plan, tiled_layout) {
        (Some(plan), Some(layout)) => Some(align_tiled_layout_to_plan(&plan.windows(), layout)),
        (_, other) => other,
    };
    let lane_role = match req.purpose.as_deref() {
        Some("overview") => "overview",
        _ => "focus",
    };
    let mut offer = build_offer_envelope(
        &req,
        target_id,
        offer_sdp,
        RemoteWindowStreamMediaBinding {
            role: lane_role.to_string(),
            epoch: 0,
            media_stream_id: "zterm-remote-window".to_string(),
            track_id: "video".to_string(),
        },
        RemoteWindowStreamCaptureInfo {
            source: if cfg!(target_os = "linux") { "X11" } else { "ScreenCaptureKit" }.into(),
            frame_width: canvas_w,
            frame_height: canvas_h,
            frame_rate: capture_cfg.fps,
            target_kind: if target_window_id == 0 { "desktop" } else { "app-window" }.to_string(),
        },
        tiled_layout,
        "webrtc-video",
    );
    if let Some(plan) = &atlas_plan {
        offer["payload"]["workspaceAtlasSlots"] = json!(plan.numbers());
    }
    if encoder_key.target_pid == crate::workspace_atlas::ATLAS_PID {
        offer["payload"]["groupId"] = json!(build_active_group_id(encoder_key));
        if let Some(meta) = state.atlas_metas.lock().await.get(&encoder_key).cloned() {
            let primary_ids: Vec<String> = meta
                .members
                .iter()
                .filter(|m| meta.primaries.contains(&(m.0, m.1)) || (meta.primaries.is_empty() && (m.0, m.1) == meta.primary))
                .map(|m| m.2.clone())
                .collect();
            offer["payload"]["packingMode"] = json!(meta.mode.as_wire());
            offer["payload"]["atlasPolicyOverride"] = json!(meta.policy_override.as_wire());
            offer["payload"]["primaryTargetIds"] = json!(primary_ids);
            offer["payload"]["secondaryFpsDivisor"] = json!(meta.secondary_fps_divisor);
        }
    }
    if candidate {
        offer["payload"]["workspaceAttemptId"] = json!(req.stream_id);
        offer["payload"]["workspaceEpoch"] = json!(epoch.to_string());
    }
    let _ = out_tx.send(offer);

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    let isolation_ctx = Some((capture_cfg.clone(), capture_budget, tiles.clone(), quality_preference));
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let isolation_ctx: Option<(CaptureConfig, (u32, u32), Vec<[u32; 6]>, VideoQualityPreference)> = None;
    spawn_webrtc_event_loop(
        conn_id,
        epoch,
        req.stream_id,
        encoder_key,
        candidate,
        relay_only,
        isolation_ctx,
        Arc::clone(state),
        out_tx.clone(),
        webrtc,
        ev_rx,
    );
}

async fn abort_failed_encoder_subscribers(
    encoder_key: EncoderKey,
    old_cap: Option<Arc<CaptureVtSession>>,
    reason: &str,
    state: &Arc<AppState>,
) {
    {
        let mut encoders = state.shared_encoders.lock().await;
        let matches = match (&old_cap, encoders.get(&encoder_key)) {
            (Some(old), Some(cur)) => Arc::ptr_eq(old, cur),
            (None, Some(_)) => false,
            _ => false,
        };
        if matches {
            encoders.remove(&encoder_key);
        }
    }
    if let Some(cap) = old_cap {
        crate::encoder_pool::drop_captures_blocking(vec![cap]).await;
    }
    state.encoder_recovery_state.lock().await.remove(&encoder_key);
    let removed_subs: Vec<(String, crate::encoder_pool::ActiveStreamOwner)> = {
        let mut guard = state.active_streams.lock().await;
        let keys: Vec<String> = guard
            .iter()
            .filter(|(_, a)| a.encoder_key == encoder_key)
            .map(|(sid, _)| sid.clone())
            .collect();
        keys.into_iter()
            .filter_map(|sid| guard.remove(&sid).map(|owner| (sid, owner)))
            .collect()
    };
    for (sid, owner) in removed_subs {
        send_window_error(&owner.out_tx, json!({
            "streamId": sid,
            "code": "remote_window_capture_stopped",
            "message": format!("capture recovery failed: {reason}"),
        }));
        release_stream_owner(owner, state).await;
    }
}

pub(crate) async fn recover_shared_encoder_in_place(
    encoder_key: EncoderKey,
    reason: &'static str,
    state: &Arc<AppState>,
) {
    let Some(old_cap) = state.shared_encoders.lock().await.get(&encoder_key).cloned() else {
        return;
    };
    let has_active_subscribers = {
        let guard = state.active_streams.lock().await;
        guard.values().any(|a| a.encoder_key == encoder_key)
    };
    let source_stopped = old_cap.is_source_stopped();
    let encoder_wedged = old_cap.is_encoder_wedged();
    let now_ms = crate::encoder_pool::current_epoch_ms();
    let (action, attempts_now) = {
        let mut trackers = state.encoder_recovery_state.lock().await;
        let entry = trackers.entry(encoder_key).or_default();
        let decayed = crate::encoder_recovery_policy::next_attempts_in_window(
            entry.attempts_in_window,
            entry.last_attempt_ms,
            now_ms,
            crate::encoder_recovery_policy::ENCODER_RECOVERY_WINDOW_MS,
        );
        entry.attempts_in_window = decayed;
        let input = crate::encoder_recovery_policy::EncoderRecoveryInput {
            has_active_subscribers,
            source_stopped,
            encoder_wedged,
            recovery_in_flight: entry.in_flight,
            attempts_in_window: entry.attempts_in_window,
            ms_since_last_attempt: now_ms.saturating_sub(entry.last_attempt_ms),
        };
        let decision = crate::encoder_recovery_policy::decide_encoder_recovery(input);
        if decision == crate::encoder_recovery_policy::EncoderRecoveryAction::RebuildAndSwapInPlace {
            entry.in_flight = true;
            entry.attempts_in_window = entry.attempts_in_window.saturating_add(1);
            entry.last_attempt_ms = now_ms;
        }
        (decision, entry.attempts_in_window)
    };
    match action {
        crate::encoder_recovery_policy::EncoderRecoveryAction::Noop
        | crate::encoder_recovery_policy::EncoderRecoveryAction::DeferCooldown => {
            return;
        }
        crate::encoder_recovery_policy::EncoderRecoveryAction::AbortAndNotifyError => {
            tracing::error!(
                ?encoder_key,
                reason,
                attempts_now,
                "aborting encoder recovery after exhausting retry window; notifying subscribers"
            );
            abort_failed_encoder_subscribers(encoder_key, Some(old_cap), reason, state).await;
            return;
        }
        crate::encoder_recovery_policy::EncoderRecoveryAction::RebuildAndSwapInPlace => {}
    }

    tracing::warn!(
        ?encoder_key,
        reason,
        source_stopped,
        encoder_wedged,
        attempts_now,
        "attempting in-place hardware encoder recovery"
    );

    let cfg = old_cap.start_config();
    let budget = old_cap.dimensions();
    let tiles = old_cap.tiles();
    let start_res = tokio::task::spawn_blocking(move || {
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        let started = CaptureVtSession::start_with_tiles(cfg, budget, &tiles);
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        let started = CaptureVtSession::start(cfg);
        let (cap, _default_slot) = started?;
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        {
            let timeout_ms = if tiles.is_empty() { 5000 } else { 8000 };
            cap.wait_for_startup(timeout_ms)?;
        }
        Ok::<CaptureVtSession, anyhow::Error>(cap)
    })
    .await;

    let new_cap = match start_res {
        Ok(Ok(cap)) => Arc::new(cap),
        Ok(Err(err)) => {
            tracing::error!(?encoder_key, reason, attempts_now, error = %err, "in-place encoder recovery start failed");
            {
                let mut trackers = state.encoder_recovery_state.lock().await;
                if let Some(entry) = trackers.get_mut(&encoder_key) {
                    entry.in_flight = false;
                }
            }
            if attempts_now >= crate::encoder_recovery_policy::ENCODER_RECOVERY_MAX_ATTEMPTS {
                abort_failed_encoder_subscribers(encoder_key, Some(old_cap), reason, state).await;
            }
            return;
        }
        Err(join_err) => {
            tracing::error!(?encoder_key, reason, attempts_now, error = %join_err, "in-place encoder recovery task panicked");
            {
                let mut trackers = state.encoder_recovery_state.lock().await;
                if let Some(entry) = trackers.get_mut(&encoder_key) {
                    entry.in_flight = false;
                }
            }
            return;
        }
    };

    let subs: Vec<(String, Arc<WebRtcStreamSession>)> = {
        let guard = state.active_streams.lock().await;
        guard
            .iter()
            .filter(|(_, a)| a.encoder_key == encoder_key)
            .map(|(sid, a)| (sid.clone(), Arc::clone(&a.webrtc)))
            .collect()
    };
    if subs.is_empty() {
        crate::encoder_pool::drop_captures_blocking(vec![new_cap]).await;
        let mut trackers = state.encoder_recovery_state.lock().await;
        if let Some(entry) = trackers.get_mut(&encoder_key) {
            entry.in_flight = false;
        }
        return;
    }

    let replaced = {
        let mut encoders = state.shared_encoders.lock().await;
        match encoders.get(&encoder_key) {
            Some(cur) if Arc::ptr_eq(cur, &old_cap) => {
                encoders.insert(encoder_key, Arc::clone(&new_cap));
                true
            }
            None => {
                encoders.insert(encoder_key, Arc::clone(&new_cap));
                true
            }
            _ => false,
        }
    };
    if !replaced {
        crate::encoder_pool::drop_captures_blocking(vec![new_cap]).await;
        let mut trackers = state.encoder_recovery_state.lock().await;
        if let Some(entry) = trackers.get_mut(&encoder_key) {
            entry.in_flight = false;
        }
        return;
    }

    for (_, webrtc) in &subs {
        let slot = new_cap.subscribe();
        webrtc.swap_shared_group_capture(Arc::clone(&new_cap), slot).await;
    }
    #[cfg(target_os = "macos")]
    {
        let mut guard = state.active_streams.lock().await;
        for active in guard.values_mut().filter(|a| a.encoder_key == encoder_key) {
            active.source_slot = new_cap.source_slot();
        }
    }
    crate::encoder_pool::drop_captures_blocking(vec![old_cap]).await;
    reconcile_shared_encoder(encoder_key, state).await;
    {
        let mut trackers = state.encoder_recovery_state.lock().await;
        if let Some(entry) = trackers.get_mut(&encoder_key) {
            entry.in_flight = false;
        }
    }
    tracing::info!(
        ?encoder_key,
        reason,
        subs = subs.len(),
        "recovered shared hardware encoder in place"
    );
}

#[allow(clippy::too_many_arguments)]
fn spawn_webrtc_event_loop(
    conn_id: u64,
    epoch: u64,
    stream_id: String,
    mut encoder_key: EncoderKey,
    candidate: bool,
    relay_only: bool,
    isolation_ctx: Option<(CaptureConfig, (u32, u32), Vec<[u32; 6]>, VideoQualityPreference)>,
    state_clone: Arc<AppState>,
    out_clone: crate::encoder_pool::OutboundWsTx,
    webrtc: Arc<WebRtcStreamSession>,
    mut ev_rx: mpsc::UnboundedReceiver<WebRtcEvent>,
) {
    let vmic_owner_key = format!("ws-{conn_id}");
    let (dc_input_tx, mut dc_input_rx) =
        mpsc::unbounded_channel::<(RemoteWindowInputEventPayload, Option<String>)>();
    {
        let input_state = Arc::clone(&state_clone);
        let input_out = out_clone.clone();
        tokio::spawn(async move {
            while let Some((input_payload, seq)) = dc_input_rx.recv().await {
                handle_remote_input_envelope(conn_id, Some(epoch), &input_state, &input_out, input_payload, seq).await;
            }
        });
    }
    let _initial_encoder_key = encoder_key;
    let disconnect_seq = Arc::new(std::sync::atomic::AtomicU64::new(0));
    let hb_state = Arc::clone(&state_clone);
    let hb_stream_id = stream_id.clone();
    tokio::spawn(async move {
        let mut missed_heartbeats: u32 = 0;
        let interval = std::time::Duration::from_secs(STREAM_HEARTBEAT_INTERVAL_SECS);
        loop {
            tokio::time::sleep(interval).await;
            let hb_ref = {
                let guard = hb_state.active_streams.lock().await;
                guard
                    .get(&hb_stream_id)
                    .filter(|a| a.epoch == epoch)
                    .map(|a| Arc::clone(&a.last_heartbeat_at_ms))
            };
            let Some(hb_ref) = hb_ref else {
                break;
            };
            let elapsed_ms = crate::encoder_pool::current_epoch_ms().saturating_sub(hb_ref.load(Ordering::Relaxed));
            if elapsed_ms < STREAM_HEARTBEAT_INTERVAL_SECS * 1_000 {
                missed_heartbeats = 0;
            } else {
                missed_heartbeats = missed_heartbeats.saturating_add(1);
            }
            if resolve_stream_heartbeat_action(missed_heartbeats) == StreamHeartbeatAction::CloseExpired {
                let removed = {
                    let mut guard = hb_state.active_streams.lock().await;
                    if guard.get(&hb_stream_id).is_some_and(|a| a.epoch == epoch) {
                        guard.remove(&hb_stream_id)
                    } else {
                        None
                    }
                };
                if let Some(removed) = removed {
                    tracing::warn!(
                        stream_id = %hb_stream_id,
                        missed_heartbeats,
                        elapsed_ms,
                        "releasing stream after 3 consecutive missed heartbeats"
                    );
                    let _ = removed.out_tx.send(json!({
                        "type": "remote-window-stream-status",
                        "payload": {
                            "streamId": hb_stream_id,
                            "phase": "stopped",
                            "message": "heartbeat_expired",
                        }
                    }));
                    release_stream_owner(removed, &hb_state).await;
                }
                break;
            }
        }
    });
    let wd_state = Arc::clone(&state_clone);
    let wd_stream_id = stream_id.clone();
    tokio::spawn(async move {
        let interval = std::time::Duration::from_secs(5);
        loop {
            tokio::time::sleep(interval).await;
            let current_key = {
                let guard = wd_state.active_streams.lock().await;
                guard
                    .get(&wd_stream_id)
                    .filter(|a| a.epoch == epoch)
                    .map(|a| a.encoder_key)
            };
            let Some(current_key) = current_key else {
                break;
            };
            let needs_recovery = {
                let encoders = wd_state.shared_encoders.lock().await;
                encoders
                    .get(&current_key)
                    .is_some_and(|cap| cap.is_source_stopped() || cap.is_encoder_wedged())
            };
            if needs_recovery {
                recover_shared_encoder_in_place(current_key, "watchdog_encoder_wedged", &wd_state).await;
            }
        }
    });
    tokio::spawn(async move {
        while let Some(ev) = ev_rx.recv().await {
            match ev {
                WebRtcEvent::SourceStopped => {
                    let current_key = {
                        let guard = state_clone.active_streams.lock().await;
                        guard
                            .get(&stream_id)
                            .filter(|a| a.epoch == epoch)
                            .map(|a| a.encoder_key)
                    }
                    .unwrap_or(encoder_key);
                    let rec_state = Arc::clone(&state_clone);
                    tokio::spawn(async move {
                        recover_shared_encoder_in_place(current_key, "scstream_source_stopped", &rec_state).await;
                    });
                }
                WebRtcEvent::WriteSampleTimedOut { consecutive_timeouts } => {
                    tracing::warn!(
                        stream_id = %stream_id,
                        consecutive_timeouts,
                        "releasing wedged subscriber after repeated write_sample timeouts"
                    );
                    let removed = {
                        let mut guard = state_clone.active_streams.lock().await;
                        if guard.get(&stream_id).is_some_and(|a| a.epoch == epoch) {
                            guard.remove(&stream_id)
                        } else {
                            None
                        }
                    };
                    if let Some(removed) = removed {
                        let _ = removed.out_tx.send(json!({
                            "type": "remote-window-stream-status",
                            "payload": {
                                "streamId": stream_id,
                                "phase": "stopped",
                                "message": "write_sample_timeout",
                            }
                        }));
                        release_stream_owner(removed, &state_clone).await;
                    }
                    break;
                }
                WebRtcEvent::IceCandidate(candidate) => {
                    let msg = RemoteWindowStreamIceCandidatePayload {
                        request_id: None,
                        stream_id: stream_id.clone(),
                        purpose: Some("focus".to_string()),
                        candidate,
                    };
                    let _ = out_clone.send(json!({
                        "type": "remote-window-stream-ice-candidate",
                        "payload": msg,
                    }));
                }
                WebRtcEvent::DataChannelInput(raw) => {
                    if let Ok(val) = serde_json::from_slice::<Value>(&raw) {
                        if let Some(payload_val) = val.get("payload").cloned() {
                            if let Ok(input_payload) =
                                serde_json::from_value::<RemoteWindowInputEventPayload>(payload_val)
                            {
                                let seq = val
                                    .get("control")
                                    .and_then(|c| c.get("sequence"))
                                    .and_then(|s| s.as_str())
                                    .map(|s| s.to_string());
                                let _ = dc_input_tx.send((input_payload, seq));
                            }
                        } else if let Ok(input_payload) =
                            serde_json::from_value::<RemoteWindowInputEventPayload>(val)
                        {
                            let _ = dc_input_tx.send((input_payload, None));
                        }
                    }
                }
                WebRtcEvent::VirtualMicPcm {
                    sample_rate: _,
                    pcm_le,
                } => {
                    state_clone.vmic.push_audio_pcm16le(&vmic_owner_key, &pcm_le);
                }
                WebRtcEvent::StateChanged(s) => {
                    if candidate {
                        let mut streams = state_clone.active_streams.lock().await;
                        if let Some(attempt) = streams.get_mut(&stream_id)
                            .filter(|a| a.epoch == epoch).and_then(|a| a.workspace_attempt.as_mut()) {
                            attempt.connected = s == RTCPeerConnectionState::Connected;
                        }
                    }
                    tracing::info!(
                        stream_id = %stream_id,
                        state = ?s,
                        dropped = webrtc.dropped_frames(),
                        "webrtc state changed"
                    );
                    if s == RTCPeerConnectionState::Connected {
                        disconnect_seq.fetch_add(1, Ordering::Relaxed);
                        let is_lan = webrtc.is_lan_direct();
                        let is_relay = webrtc.is_relay_pair();
                        let tier = if is_lan {
                            crate::encoder_pool::SubscriberNetworkTier::LanDirect
                        } else if is_relay || relay_only {
                            crate::encoder_pool::SubscriberNetworkTier::Relay
                        } else {
                            crate::encoder_pool::SubscriberNetworkTier::WanDirect
                        };
                        crate::workspace_atlas::update_subscriber_atlas_network_class(
                            &stream_id,
                            epoch,
                            crate::workspace_atlas::AtlasRouteClass::from_is_lan_direct(is_lan),
                        );
                        let hb_now = crate::encoder_pool::current_epoch_ms();
                        {
                            let mut guard = state_clone.active_streams.lock().await;
                            if let Some(active) = guard.get_mut(&stream_id).filter(|a| a.epoch == epoch) {
                                active.network_tier = tier;
                                active.last_heartbeat_at_ms.store(hb_now, Ordering::Relaxed);
                                encoder_key = active.encoder_key;
                            }
                        }
                        reconcile_shared_encoder(encoder_key, &state_clone).await;
                        reconcile_atlas_packing_mode(encoder_key, &state_clone, None).await;
                        // Fullscreen always shares ONE hardware encoder (never silently split LAN/WAN).
                        // If ICE resolved to a network class opposing an existing subscriber on the same
                        // encoder and no primary network has been chosen yet, emit a non-destructive
                        // priority prompt without disconnecting either stream.
                        let _ = &isolation_ctx;
                        let existing_primary = state_clone
                            .encoder_priority
                            .lock()
                            .await
                            .get(&encoder_key)
                            .and_then(|p| p.primary_network);
                        if existing_primary.is_none() {
                            let my_class = tier.network_class();
                            let opposite_class = {
                                let guard = state_clone.active_streams.lock().await;
                                guard.values().find_map(|a| {
                                    if a.encoder_key == encoder_key
                                        && a.owner_conn_id != conn_id
                                        && !a.video_paused
                                        && a.network_tier.network_class() != my_class
                                    {
                                        Some(a.network_tier.network_class())
                                    } else {
                                        None
                                    }
                                })
                            };
                            if let Some(existing_class) = opposite_class {
                                let _ = out_clone.send(json!({
                                    "type": "remote-window-stream-status",
                                    "payload": {
                                        "streamId": stream_id,
                                        "phase": "streaming",
                                        "stage": "network-priority-prompt",
                                        "existingNetworkClass": existing_class.as_str(),
                                        "incomingNetworkClass": my_class.as_str(),
                                        "message": "当前目标同时存在局域网与广域网连接，请选择以哪路为主",
                                    }
                                }));
                            }
                        }
                        let webrtc_delayed = Arc::clone(&webrtc);
                        tokio::spawn(async move {
                            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
                            if webrtc_delayed.sent_frames() == 0 {
                                webrtc_delayed.force_keyframe().await;
                            }
                        });
                        let _ = out_clone.send(json!({
                            "type": "remote-window-stream-status",
                            "payload": {
                                "streamId": stream_id,
                                "phase": "streaming",
                            }
                        }));
                    } else if matches!(
                        s,
                        RTCPeerConnectionState::Disconnected | RTCPeerConnectionState::Failed
                    ) {
                        // Server only pushes media and tracks 45s x 3 missed heartbeats.
                        // Never proactively kill the stream channel on transient ICE state changes.
                        tracing::debug!(
                            stream_id = %stream_id,
                            state = ?s,
                            "ignoring non-closed ICE state transition; waiting for heartbeat or client reconnect"
                        );
                    } else if s == RTCPeerConnectionState::Closed {
                        disconnect_seq.fetch_add(1, Ordering::Relaxed);
                        let removed = {
                            let mut guard = state_clone.active_streams.lock().await;
                            if guard.get(&stream_id).is_some_and(|a| a.epoch == epoch) {
                                guard.remove(&stream_id)
                            } else {
                                None
                            }
                        };
                        if let Some(removed) = removed {
                            release_stream_owner(removed, &state_clone).await;
                        }
                        break;
                    }
                }
            }
        }
    });
}
