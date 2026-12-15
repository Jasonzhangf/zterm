use crate::encoder_pool::{
    classify_encoding_tier, host_max_encoders, reconcile_shared_encoder,
    release_stream_owner, schedule_desktop_stage_release_if_unused, ActiveStreamOwner, AppState,
    EncoderKey, EncodingDemand, ReservationError, MIN_ENCODER_BITRATE_BPS, RELAY_MAX_BITRATE_BPS, STAGE_ATLAS_PID,
};
use crate::input_dispatch::handle_remote_input_envelope;
use crate::virtual_stage::DesktopStageManager;
use base64::Engine as _;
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
use zterm_webrtc::{has_udp_media_turn, RTCPeerConnectionState, WebRtcEvent, WebRtcStreamSession};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CaptureSource {
    Desktop,
    Display(u32),
    VirtualDisplay(u32, u32),
    Window { pid: i32, id: u32 },
}

// The catalog publishes display:<id> or an app's numeric window ID.
fn capture_source(target: &RemoteWindowVideoTarget) -> Option<CaptureSource> {
    if target.window_id.starts_with("display:virtual:") {
        if target.pid != 0 || target.app_bundle_id.as_deref() != Some("com.zterm.virtual-display") {
            return None;
        }
        return parse_virtual_display_id(&target.window_id).map(|(w, h)| CaptureSource::VirtualDisplay(w, h));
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

use crate::virtual_display::{create as create_virtual_display, parse_virtual_display_id};

fn virtual_stream_admission(source: Option<CaptureSource>, selected_target_count: usize) -> Result<(), &'static str> {
    match source {
        Some(CaptureSource::VirtualDisplay(_, _)) if selected_target_count != 0 => Err("触控扩展屏仅支持单一交互目标，不能同时选择其他窗口。"),
        None => Err("来源 ID 无效。请刷新来源列表。"),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod source_tests {
    use super::*;
    use crate::virtual_display::valid_virtual_display_size;

    #[test]
    fn resolves_catalog_sources_without_aliasing_displays_and_windows() {
        let cases = [
            (0, "", Some(CaptureSource::Desktop)),
            (0, "1", Some(CaptureSource::Desktop)),
            (0, "display:2", Some(CaptureSource::Display(2))),
            (0, "display:3", Some(CaptureSource::Display(3))),
            (0, "display:virtual:1280x800", Some(CaptureSource::VirtualDisplay(1280, 800))),
            (81, "2", Some(CaptureSource::Window { pid: 81, id: 2 })),
            (0, "display:0", None),
            (0, "display:expired", None),
            (81, "display:2", None),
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
    fn virtual_display_admission_is_one_interactive_target_only() {
        let source = Some(CaptureSource::VirtualDisplay(1280, 800));
        assert_eq!(virtual_stream_admission(source, 0), Ok(()));
        assert!(virtual_stream_admission(source, 1).is_err());
        assert!(virtual_stream_admission(source, 2).is_err());
        assert_eq!(virtual_stream_admission(Some(CaptureSource::Display(2)), 2), Ok(()));
        assert!(valid_virtual_display_size(1280, 800));
    }
}

fn reject_unavailable_source(
    request: &RemoteWindowStreamStartRequestV2Payload,
    outbox: &mpsc::UnboundedSender<Value>,
    message: &str,
) {
    let _ = outbox.send(json!({
        "type": "remote-window-error",
        "payload": {
            "requestId": request.request_id,
            "streamId": request.stream_id,
            "code": "remote_window_source_unavailable",
            "message": message,
        }
    }));
}

pub(crate) async fn handle_start_v2(
    conn_id: u64,
    req: RemoteWindowStreamStartRequestV2Payload,
    state: &Arc<AppState>,
    out_tx: &mpsc::UnboundedSender<Value>,
) {
    let source = capture_source(&req.target.video_target);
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
    let admission = crate::ontology::admit_stream_start(&crate::ontology::StreamAdmissionInput {
        has_composite_virtual_display: req
            .selected_targets
            .iter()
            .any(|target| target.video_target.window_id.starts_with("display:virtual:")),
        virtual_admission_error: virtual_stream_admission(source, req.selected_targets.len()).err(),
        requires_window_capture: matches!(source, Some(CaptureSource::Window { .. }))
            || req.selected_targets.iter().any(|target| {
                matches!(capture_source(&target.video_target), Some(CaptureSource::Window { .. }))
            }),
        window_capture_available: APP_WINDOW_CAPTURE_AVAILABLE,
        relay_only,
        has_udp_turn: !relay_only || has_udp_media_turn(&req.ice_servers),
        next_subscription_count,
    });
    if let Err(err) = admission {
        if let Some(msg) = err.strip_prefix("TURN:") {
            let _ = out_tx.send(json!({
                "type": "remote-window-error",
                "payload": {
                    "requestId": req.request_id,
                    "streamId": req.stream_id,
                    "code": "remote_window_turn_unavailable",
                    "message": msg,
                }
            }));
        } else if let Some(msg) = err.strip_prefix("CAPACITY:") {
            let _ = out_tx.send(json!({
                "type": "remote-window-error",
                "payload": {
                    "requestId": req.request_id,
                    "streamId": req.stream_id,
                    "code": "remote_window_subscription_budget_exceeded",
                    "message": msg,
                }
            }));
        } else {
            let msg = err.strip_prefix("SOURCE:").unwrap_or(&err);
            reject_unavailable_source(&req, out_tx, msg);
        }
        return;
    }
    let prev_owned: Vec<ActiveStreamOwner> = {
        let mut guard = state.active_streams.lock().await;
        let ids: Vec<String> = guard
            .iter()
            .filter(|(k, v)| v.slot_key == slot_key || k.as_str() == req.stream_id.as_str())
            .map(|(k, _)| k.clone())
            .collect();
        ids.into_iter().filter_map(|id| guard.remove(&id)).collect()
    };
    for old in prev_owned {
        release_stream_owner(old, state).await;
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
    let mut virtual_display = None;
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
            let Some(permit) = state.virtual_display_admission.reserve() else {
                reject_unavailable_source(&req, out_tx, "触控扩展屏正在使用中，请先停止该串流。");
                return;
            };
            let result = tokio::task::spawn_blocking(move || {
                create_virtual_display(width, height).map(|display| (display, permit))
            }).await;
            let owned = match result {
                Ok(Ok(owned)) => owned,
                Ok(Err(message)) => {
                    reject_unavailable_source(&req, out_tx, message);
                    return;
                }
                Err(error) => {
                    tracing::error!(%error, "virtual display creation task failed");
                    reject_unavailable_source(&req, out_tx, "扩展屏创建任务中断。");
                    return;
                }
            };
            let resolved = (0, 0, owned.0.display_id, Some(owned.0.bounds));
            virtual_display = Some(owned);
            resolved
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

    let codec = match req.video_profile.preferred_codec.as_deref() {
        Some("hevc") | Some("h265") => VideoCodec::Hevc,
        _ => VideoCodec::H264,
    };
    let max_allowed_bps = if relay_only {
        RELAY_MAX_BITRATE_BPS
    } else {
        30_000_000
    };
    let is_smooth = req.video_profile.preference.eq_ignore_ascii_case("smooth");
    let (raw_w, raw_h) = (
        req.video_profile.max_capture_width.clamp(320, 3840),
        req.video_profile.max_capture_height.clamp(240, 2160),
    );
    // Resolution lock policy: only `smooth` mode may cap capture resolution to 1920x1080
    // over public TURN relay. `balanced` / `quality` keep the requested rendering resolution
    // and shed FPS aggressively instead.
    let (capture_width, capture_height) = if relay_only && is_smooth && (raw_w > 1920 || raw_h > 1080) {
        let scale = (1920.0 / raw_w as f64).min(1080.0 / raw_h as f64);
        (
            (((raw_w as f64 * scale).round() as u32).clamp(320, 1920)) & !1,
            (((raw_h as f64 * scale).round() as u32).clamp(240, 1080)) & !1,
        )
    } else {
        (raw_w, raw_h)
    };
    let pixels = (capture_width as u64) * (capture_height as u64);
    let pixel_bitrate_floor = if pixels >= 2_000_000 {
        2_500_000
    } else if pixels >= 1_000_000 {
        1_500_000
    } else {
        MIN_ENCODER_BITRATE_BPS
    };
    let effective_bitrate_bps = req
        .video_profile
        .max_bitrate_bps
        .max(pixel_bitrate_floor.min(max_allowed_bps))
        .clamp(MIN_ENCODER_BITRATE_BPS, max_allowed_bps);
    let tier = classify_encoding_tier(effective_bitrate_bps, relay_only);
    let effective_multi_targets: Vec<(i32, u32, String)> = req
        .selected_targets
        .iter()
        .filter_map(|target| match capture_source(&target.video_target) {
            Some(CaptureSource::Window { pid, id }) if target_display_id == 0 => {
                Some((pid, id, target.stream_target_id.clone()))
            }
            _ => None,
        })
        .take(10)
        .collect();

    let effective_stage_targets: Vec<(i32, u32, String)> = if !effective_multi_targets.is_empty() {
        effective_multi_targets
    } else if target_pid > 0 && target_window_id > 0 {
        vec![(target_pid, target_window_id, req.target.stream_target_id.clone())]
    } else {
        Vec::new()
    };

    // Unified Stage Atlas: all APP streams on the desktop stage share 1 single Push encoder
    // Per-transmission-page StageAtlas key:
    // - Single-app page (1..=N windows of the same `pid`): `(STAGE_ATLAS_PID, primary_pid as u32)`
    //   so multiple clients watching the same app share 1 encoder while other apps never leak in.
    // - Explicit multi-app page (`>= 2` distinct PIDs): `(STAGE_ATLAS_PID, page_hash | 0x8000_0000)`.
    let (enc_pid, enc_wid) = if !effective_stage_targets.is_empty() && DesktopStageManager::is_enabled() {
        let mut distinct_pids: Vec<i32> = effective_stage_targets.iter().map(|(p, _, _)| *p).collect();
        distinct_pids.sort_unstable();
        distinct_pids.dedup();
        if distinct_pids.len() == 1 && distinct_pids[0] > 0 {
            (STAGE_ATLAS_PID, distinct_pids[0] as u32)
        } else {
            let mut sorted_targets: Vec<(i32, u32)> = effective_stage_targets
                .iter()
                .map(|(p, w, _)| (*p, *w))
                .collect();
            sorted_targets.sort_unstable();
            sorted_targets.dedup();
            let mut h: u32 = 2166136261;
            for (p, w) in sorted_targets {
                h = (h ^ (p as u32)).wrapping_mul(16777619);
                h = (h ^ w).wrapping_mul(16777619);
            }
            (STAGE_ATLAS_PID, h | 0x8000_0000)
        }
    } else if effective_stage_targets.len() >= 2 {
        let mut h: u32 = 2166136261;
        for (p, w, _) in &effective_stage_targets {
            h = (h ^ (*p as u32)).wrapping_mul(16777619);
            h = (h ^ *w).wrapping_mul(16777619);
        }
        (-(effective_stage_targets.len() as i32), h)
    } else {
        (target_pid, target_window_id)
    };
    let encoder_key = EncoderKey {
        target_pid: enc_pid,
        target_window_id: enc_wid,
        target_display_id,
        codec_id: if codec == VideoCodec::Hevc { 1 } else { 0 },
    };

    // Host encoder budget gate: counts ONLY distinct hardware encoders (target_pid + window_id + codec).
    // Sharing an existing encoder across unlimited clients (Mac/Phone/Relay/Direct) is ALWAYS free.
    // Also prune any 0-subscriber stale encoders and exclude an encoder exclusively owned by the
    // slot_key being replaced right now so target switching never hits false budget exhaustion.
    let max_encoders = host_max_encoders();
    let reservation = {
        let mut encoders = state.shared_encoders.lock().await;
        let stale_keys: Vec<EncoderKey> = encoders
            .iter()
            .filter(|(_, cap)| cap.subscriber_count() == 0 && Arc::strong_count(cap) == 1)
            .map(|(k, _)| *k)
            .collect();
        for k in &stale_keys {
            encoders.remove(k);
        }
        if !stale_keys.is_empty() {
            let mut applied = state.shared_encoder_applied.lock().await;
            for k in &stale_keys {
                applied.remove(k);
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
            .filter(|k| replacing_exclusive_key != Some(*k))
            .collect();
        state.encoder_starts.lock().unwrap().reserve(
            existing_encoder_keys,
            encoder_key,
            max_encoders,
        )
    };
    let opening = match reservation {
        Ok(opening) => opening,
        Err(ReservationError::Policy(reason)) => {
            let _ = out_tx.send(json!({
                "type": "remote-window-error",
                "payload": {
                    "requestId": req.request_id,
                    "streamId": req.stream_id,
                    "code": "remote_window_encoder_policy_error",
                    "message": reason,
                }
            }));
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
            let _ = out_tx.send(json!({
                "type": "remote-window-error",
                "payload": {
                    "requestId": req.request_id,
                    "streamId": req.stream_id,
                    "code": "remote_window_encoder_budget_exceeded",
                    "message": format!("主机编码资源已满（上限 {max_encoders} 路独立编码），请选择要下线的串流"),
                    "maxEncoders": max_encoders,
                    "activeStreams": active_streams_summary,
                }
            }));
            return;
        }
    };
    // Only same-key requests wait here. Other streams can open, update or close.
    let _opening = opening.lock().await;

    // Desktop viewers never participate in app placement.
    let transition = if enc_pid == STAGE_ATLAS_PID {
        Some(state.stage_transition.lock().await)
    } else { None };
    let keep_visible_windows: Vec<_> = state.active_streams.lock().await.values()
        .flat_map(ActiveStreamOwner::stage_keys).collect();
    let mut staged_slots: Vec<crate::encoder_pool::ActiveStagedSlot> = Vec::new();
    let mut tiled_layout: Option<zterm_protocol::RemoteWindowTiledLayout> = None;
    let crop_rect: Option<(f64, f64, f64, f64)> = if target_display_id == 0 && DesktopStageManager::is_enabled() {
        if effective_stage_targets.is_empty() {
            None
        } else {
            // Transmission-page scoped Stage Atlas target merge:
            // 1) Only single-app pages have a popup membership monitor.
            // 2) Only merge `staged_slots` from subscribers sharing the EXACT same `(enc_pid, enc_wid)`
            //    so windows from other apps/streams never leak onto this transmission page.
            let mut atlas_targets: Vec<(i32, u32, String)> = Vec::new();
            let mut shared_anchors = Vec::new();
            let single_app_page = enc_wid & 0x8000_0000 == 0;
            #[cfg(target_os = "macos")]
            let Ok(Ok(visible_siblings)) = tokio::task::spawn_blocking(crate::virtual_stage::visible_windows).await else {
                reject_unavailable_source(&req, &out_tx, "无法读取主机窗口列表。");
                return;
            };
            #[cfg(not(target_os = "macos"))]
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
                    if active.encoder_key.target_pid == enc_pid
                        && active.encoder_key.target_window_id == enc_wid
                        && active.encoder_key.target_display_id == target_display_id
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
            let ds = Arc::clone(&state.desktop_stage);
            let targets_for_stage = atlas_targets;
            let requested = effective_stage_targets.clone();
            let protected = keep_visible_windows.iter().copied().collect();
            let multi_opt = tokio::task::spawn_blocking(move || {
                let mut guard = ds.lock().ok()?;
                guard.ensure_stage()?;
                guard.select_on_desktop(&targets_for_stage, &requested, &shared_anchors, &visible_siblings, protected)
            })
            .await
            .ok()
            .flatten();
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
            } else {
                schedule_desktop_stage_release_if_unused(state).await;
                reject_unavailable_source(&req, out_tx, "无法安全排入固定格位，请检查窗口最小尺寸和可用格位");
                return;
            }
        }
    } else {
        None
    };

    // 3-Phase Smooth Atlas Expansion Handoff (Table 2B):
    // When a newly added APP/window expands the shared StageAtlas bounding rectangle:
    //   Phase 1: Broadcast `remote-window-atlas-expanding` so clients enter ReauthorizingPrimary
    //   Phase 2: Update `sourceRect` + force immediate IDR on the shared encoder (zero reconnect)
    //   Phase 3: Broadcast authoritative `remote-window-atlas-layout` with monotonic `layoutRev`
    if let Some((rx, ry, rw, rh)) = crop_rect {
        let next_layout_rev = state.atlas_layout_rev.fetch_add(1, Ordering::Relaxed) + 1;
        let (existing_subscribers, bbox_changed): (Vec<tokio::sync::mpsc::UnboundedSender<Value>>, bool) = {
            let mut guard = state.active_streams.lock().await;
            let mut subs = Vec::new();
            let mut changed = false;
            for active in guard.values_mut() {
                if active.encoder_key.target_pid == enc_pid
                    && active.encoder_key.target_window_id == enc_wid
                    && active.encoder_key.target_display_id == target_display_id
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
            let expanding_msg = json!({
                "type": "remote-window-atlas-expanding",
                "payload": {
                    "nextLayoutRev": next_layout_rev,
                    "nextAtlasBounds": { "x": rx, "y": ry, "w": rw, "h": rh },
                }
            });
            for tx in &existing_subscribers {
                let _ = tx.send(expanding_msg.clone());
            }
        }
        let matching_caps: Vec<_> = {
            let encoders = state.shared_encoders.lock().await;
            encoders
                .iter()
                .filter(|(k, _)| {
                    k.target_pid == enc_pid
                        && k.target_window_id == enc_wid
                        && k.target_display_id == target_display_id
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
                let layout_msg = json!({
                    "type": "remote-window-atlas-layout",
                    "payload": {
                        "layoutRev": next_layout_rev,
                        "atlasBounds": { "x": rx, "y": ry, "w": rw, "h": rh },
                        "tiledLayout": tl,
                    }
                });
                for tx in &existing_subscribers {
                    let _ = tx.send(layout_msg.clone());
                }
            }
        }
    }

    // Match capture canvas aspect ratio to the uniform tiled slot (or multi-app union rect)
    // so SCStream renders 1:1 pixels with zero letterboxing or cropping.
    let (final_width, final_height) = if let Some((_cx, _cy, cw, ch)) = crop_rect.or(display_bounds) {
        let ratio = cw / ch;
        let mut w = ((capture_height as f64) * ratio).round();
        let mut h = capture_height as f64;
        if w > capture_width as f64 {
            w = capture_width as f64;
            h = (w / ratio).round();
        }
        (
            (w.clamp(320.0, 3840.0) as u32) & !1,
            (h.clamp(240.0, 2160.0) as u32) & !1,
        )
    } else {
        (capture_width, capture_height)
    };
    let initial_fps = if relay_only && !is_smooth {
        req.video_profile.max_frame_rate_fps.clamp(1, 15)
    } else {
        req.video_profile.max_frame_rate_fps.clamp(1, 60)
    };
    let capture_cfg = CaptureConfig {
        codec,
        width: final_width,
        height: final_height,
        fps: initial_fps,
        bitrate_bps: effective_bitrate_bps,
        keyframe_interval_sec: req.video_profile.keyframe_interval_sec.unwrap_or(6).clamp(1, 30),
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
        on_audio: None,
    };
    let initial_demand = EncodingDemand {
        bitrate_bps: capture_cfg.bitrate_bps,
        fps: capture_cfg.fps,
        gop: capture_cfg.keyframe_interval_sec,
        shows_cursor: capture_cfg.shows_cursor,
    };
    let existing_capture = state.shared_encoders.lock().await.get(&encoder_key).cloned();
    let shared_capture = if let Some(existing) = existing_capture {
        tracing::info!(
            ?encoder_key,
            subs = existing.subscriber_count(),
            "reusing shared hardware encoder for multi-client fan-out"
        );
        existing
    } else {
        let (cap, _default_slot) = match CaptureVtSession::start(capture_cfg.clone()) {
            Ok(res) => res,
            Err(err) => {
                if crop_rect.is_some() {
                    schedule_desktop_stage_release_if_unused(state).await;
                }
                let _ = out_tx.send(json!({
                    "type": "remote-window-error",
                    "payload": {
                        "code": "remote_window_start_failed",
                        "message": err.to_string(),
                    }
                }));
                return;
            }
        };
        let arc_cap = Arc::new(cap);
        #[cfg(target_os = "macos")]
        {
            let opening_capture = Arc::clone(&arc_cap);
            let startup = tokio::task::spawn_blocking(move || opening_capture.wait_for_startup(5000))
                .await
                .map_err(anyhow::Error::from)
                .and_then(|result| result);
            if let Err(error) = startup {
                if crop_rect.is_some() {
                    schedule_desktop_stage_release_if_unused(state).await;
                }
                tracing::warn!(%error, "could not open selected capture source");
                reject_unavailable_source(&req, out_tx, "无法打开所选来源。请刷新来源列表。");
                return;
            }
        }
        // A concurrent open of this key may have completed in the meantime.
        let published_capture = {
            let mut encoders = state.shared_encoders.lock().await;
            if let Some(existing) = encoders.get(&encoder_key) {
                Arc::clone(existing)
            } else {
                encoders.insert(encoder_key, Arc::clone(&arc_cap));
                state
                    .shared_encoder_applied
                    .lock()
                    .await
                    .insert(encoder_key, initial_demand);
                Arc::clone(&arc_cap)
            }
        };
        published_capture
    };

    let (ev_tx, mut ev_rx) = mpsc::unbounded_channel::<WebRtcEvent>();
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
    let (webrtc, offer_sdp) = match WebRtcStreamSession::start_shared(
        Arc::clone(&shared_capture),
        codec,
        req.ice_servers.clone(),
        relay_only,
        ev_tx,
    )
    .await
    {
        Ok(res) => res,
        Err(err) => {
            if crop_rect.is_some() {
                schedule_desktop_stage_release_if_unused(state).await;
            }
            let _ = out_tx.send(json!({
                "type": "remote-window-error",
                "payload": {
                    "code": "remote_window_start_failed",
                    "message": err.to_string(),
                }
            }));
            return;
        }
    };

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
    let canvas_w = if actual_canvas_w > 0 { actual_canvas_w } else { capture_cfg.width & !1 };
    let canvas_h = if actual_canvas_h > 0 { actual_canvas_h } else { capture_cfg.height & !1 };
    let epoch = state.next_epoch.fetch_add(1, Ordering::Relaxed);
    let remote_audio_enabled = Arc::new(AtomicBool::new(false));
    {
        let mut guard = state.active_streams.lock().await;
        for active in guard.values_mut() {
            if active.owner_conn_id == conn_id {
                active.is_focused = false;
            }
        }
        guard.insert(
            req.stream_id.clone(),
            ActiveStreamOwner {
                owner_conn_id: conn_id,
                slot_key,
                epoch,
                encoder_key,
                crop_rect,
                display_bounds,
                staged_slots,
                requested_windows: effective_stage_targets,
                focused_pid: target_pid,
                focused_window_id: target_window_id,
                target_id: target_id.clone(),
                target_title,
                relay_only,
                canvas_width: canvas_w,
                canvas_height: canvas_h,
                is_focused: true,
                demand: initial_demand,
                webrtc: Arc::clone(&webrtc),
                out_tx: out_tx.clone(),
                remote_audio_enabled: Arc::clone(&remote_audio_enabled),
                _virtual_display: virtual_display,
            },
        );
    }
    drop(transition);
    reconcile_shared_encoder(encoder_key, state).await;
    let lane_role = match req.purpose.as_deref() {
        Some("overview") => "overview".to_string(),
        _ => "focus".to_string(),
    };
    let offer_msg = RemoteWindowStreamOfferPayload {
        request_id: req.request_id.clone(),
        stream_id: req.stream_id.clone(),
        purpose: req.purpose.clone(),
        media_plan: "single-focus".to_string(),
        media_plan_version: 2,
        target_id,
        offer: RemoteWindowStreamRtcDescription {
            sdp_type: "offer".to_string(),
            sdp: offer_sdp,
        },
        media_bindings: vec![RemoteWindowStreamMediaBinding {
            role: lane_role,
            epoch: 0,
            media_stream_id: "zterm-remote-window".to_string(),
            track_id: "video".to_string(),
        }],
        capture: RemoteWindowStreamCaptureInfo {
            source: if cfg!(target_os = "linux") { "X11" } else { "ScreenCaptureKit" }.into(),
            frame_width: canvas_w,
            frame_height: canvas_h,
            frame_rate: capture_cfg.fps,
            target_kind: if target_window_id == 0 { "desktop" } else { "app-window" }.to_string(),
        },
        tiled_layout,
        transport: RemoteWindowStreamTransportInfo {
            kind: "webrtc-video".to_string(),
        },
    };
    let _ = out_tx.send(json!({
        "type": "remote-window-stream-offer-v2",
        "payload": offer_msg,
    }));

    let state_clone = Arc::clone(state);
    let out_clone = out_tx.clone();
    let stream_id = req.stream_id.clone();
    let (dc_input_tx, mut dc_input_rx) =
        mpsc::unbounded_channel::<(RemoteWindowInputEventPayload, Option<String>)>();
    {
        let input_state = Arc::clone(&state_clone);
        let input_out = out_clone.clone();
        tokio::spawn(async move {
            while let Some((input_payload, seq)) = dc_input_rx.recv().await {
                handle_remote_input_envelope(&input_state, &input_out, input_payload, seq).await;
            }
        });
    }
    tokio::spawn(async move {
        while let Some(ev) = ev_rx.recv().await {
            match ev {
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
                WebRtcEvent::AudioPcm {
                    sample_rate,
                    pcm16le,
                } => {
                    if remote_audio_enabled.load(Ordering::Relaxed) && !pcm16le.is_empty() {
                        let b64 = base64::engine::general_purpose::STANDARD.encode(&pcm16le);
                        let _ = out_clone.send(json!({
                            "type": "remote-audio-data",
                            "payload": {
                                "sampleRate": sample_rate,
                                "channels": 1,
                                "dataBase64": b64,
                            }
                        }));
                    }
                }
                WebRtcEvent::StateChanged(s) => {
                    tracing::info!(
                        stream_id = %stream_id,
                        state = ?s,
                        dropped = webrtc.dropped_frames(),
                        "webrtc state changed"
                    );
                    if s == RTCPeerConnectionState::Connected {
                        webrtc.replay_keyframe_and_force().await;
                        let webrtc_delayed = Arc::clone(&webrtc);
                        tokio::spawn(async move {
                            tokio::time::sleep(std::time::Duration::from_millis(400)).await;
                            webrtc_delayed.force_keyframe().await;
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
                        RTCPeerConnectionState::Failed | RTCPeerConnectionState::Closed
                    ) {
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
