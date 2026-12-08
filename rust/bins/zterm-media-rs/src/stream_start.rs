use crate::encoder_pool::{
    classify_encoding_tier, reconcile_shared_encoder, release_stream_owner,
    schedule_desktop_stage_release_if_unused, ActiveStreamOwner, AppState, EncoderKey,
    EncodingDemand, MIN_ENCODER_BITRATE_BPS, RELAY_MAX_BITRATE_BPS,
};
use crate::input_dispatch::handle_remote_input_envelope;
use crate::virtual_stage::DesktopStageManager;
use base64::Engine as _;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tokio::sync::mpsc;
use zterm_capture_vt::{CaptureConfig, CaptureVtSession, VideoCodec};
use zterm_protocol::{
    RemoteWindowInputEventPayload, RemoteWindowStreamCaptureInfo,
    RemoteWindowStreamIceCandidatePayload, RemoteWindowStreamMediaBinding,
    RemoteWindowStreamOfferPayload, RemoteWindowStreamRtcDescription,
    RemoteWindowStreamStartRequestV2Payload, RemoteWindowStreamTransportInfo,
};
use zterm_webrtc::{RTCPeerConnectionState, WebRtcEvent, WebRtcStreamSession};

pub(crate) async fn handle_start_v2(
    conn_id: u64,
    req: RemoteWindowStreamStartRequestV2Payload,
    state: &Arc<AppState>,
    out_tx: &mpsc::UnboundedSender<Value>,
) {
    // Isolate per client instance / panel slot so multiple panels on the same
    // transport can stream concurrently without kicking each other out.
    let slot_suffix = req
        .client_instance_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&req.stream_id);
    let slot_key = format!("{conn_id}:{slot_suffix}");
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

    let codec = match req.video_profile.preferred_codec.as_deref() {
        Some("hevc") | Some("h265") => VideoCodec::Hevc,
        _ => VideoCodec::H264,
    };
    let relay_only = req.ice_transport_policy.as_deref() == Some("relay");
    let max_allowed_bps = if relay_only {
        RELAY_MAX_BITRATE_BPS
    } else {
        30_000_000
    };
    let capture_width = req.video_profile.max_capture_width.clamp(320, 3840);
    let capture_height = req.video_profile.max_capture_height.clamp(240, 2160);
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
    let target_pid = req.target.video_target.pid;
    let target_window_id: u32 = req.target.video_target.window_id.parse().unwrap_or(0);

    let effective_multi_targets: Vec<(i32, u32, String)> = req
        .selected_targets
        .iter()
        .filter_map(|t| {
            let pid = t.video_target.pid;
            let wid = t.video_target.window_id.parse::<u32>().unwrap_or(0);
            if pid > 0 && wid > 0 {
                Some((pid, wid, t.stream_target_id.clone()))
            } else {
                None
            }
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

    // Cancel any pending delayed stage restore when a new app stream starts
    // (e.g. phone/Mac switching apps via stop + start-v2).
    if !effective_stage_targets.is_empty() {
        state.stage_release_gen.fetch_add(1, Ordering::Relaxed);
    }

    let (enc_pid, enc_wid) = if effective_stage_targets.len() >= 2 {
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
        codec_id: if codec == VideoCodec::Hevc { 1 } else { 0 },
        tier,
        relay_only,
    };

    // Unified AppStageMode: for 1..N app windows on macOS, stage them in order onto the
    // fixed 16:9 2x2 grid (or portrait phone viewport), capture their exact union rect via
    // SCStreamConfiguration.sourceRect, and emit the authoritative tiled_layout.
    // Multi-client invariant: if another active subscriber is ALREADY staging this exact
    // target, NEVER re-stage/resize the host window behind its back; inherit the live
    // (crop_rect, staged_slots) so every subscriber's coordinate mapping stays 1:1 exact
    // with the actual captured video frame.
    let existing_staged = if !effective_stage_targets.is_empty() {
        let guard = state.active_streams.lock().await;
        guard
            .values()
            .find(|a| {
                a.encoder_key.target_pid == enc_pid
                    && a.encoder_key.target_window_id == enc_wid
                    && a.crop_rect.is_some()
            })
            .map(|a| (a.crop_rect, a.staged_slots.clone()))
    } else {
        None
    };

    let mut staged_slots: Vec<crate::encoder_pool::ActiveStagedSlot> = Vec::new();
    let mut tiled_layout: Option<zterm_protocol::RemoteWindowTiledLayout> = None;
    let crop_rect: Option<(f64, f64, f64, f64)> = if let Some((existing_crop, existing_slots)) =
        existing_staged
    {
        tracing::info!(
            enc_pid,
            enc_wid,
            crop = ?existing_crop,
            "reusing live staged window geometry for multi-client coordinate consistency"
        );
        if let Some((ux, uy, uw, uh)) = existing_crop {
            let safe_uw = uw.max(1.0);
            let safe_uh = uh.max(1.0);
            let cols = existing_slots.len().clamp(1, 3);
            let rows = if existing_slots.len() > 3 { 2 } else { 1 };
            tiled_layout = Some(zterm_protocol::RemoteWindowTiledLayout {
                cols,
                rows,
                slots: existing_slots
                    .iter()
                    .map(|s| zterm_protocol::RemoteWindowTiledSlot {
                        target_id: s.target_id.clone(),
                        pid: s.pid,
                        window_id: s.window_id,
                        nx: (s.x - ux) / safe_uw,
                        ny: (s.y - uy) / safe_uh,
                        nw: s.w / safe_uw,
                        nh: s.h / safe_uh,
                    })
                    .collect(),
                mask_rects: Vec::new(),
            });
        }
        staged_slots = existing_slots;
        existing_crop
    } else if !effective_stage_targets.is_empty() && DesktopStageManager::is_enabled() {
        let ds = Arc::clone(&state.desktop_stage);
        let targets_for_stage = effective_stage_targets.clone();
        let multi_opt = tokio::task::spawn_blocking(move || {
            let mut guard = ds.lock().ok()?;
            guard.ensure_stage(capture_width, capture_height)?;
            guard.stage_multiple_windows(&targets_for_stage)
        })
        .await
        .ok()
        .flatten();
        if let Some(multi) = multi_opt {
            staged_slots = multi
                .slots
                .iter()
                .map(|s| crate::encoder_pool::ActiveStagedSlot {
                    pid: s.pid,
                    window_id: s.window_id,
                    target_id: s.target_id.clone(),
                    x: s.slot.x,
                    y: s.slot.y,
                    w: s.slot.w,
                    h: s.slot.h,
                })
                .collect();
            tiled_layout = Some(zterm_protocol::RemoteWindowTiledLayout {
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
            });
            Some(multi.union_rect)
        } else {
            None
        }
    } else {
        None
    };

    // Match capture canvas aspect ratio to the uniform tiled slot (or multi-app union rect)
    // so SCStream renders 1:1 pixels with zero letterboxing or cropping.
    let (final_width, final_height) = if let Some((_cx, _cy, cw, ch)) = crop_rect {
        let ratio = (cw / ch.max(1.0)).clamp(0.25, 4.0);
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
    let capture_cfg = CaptureConfig {
        codec,
        width: final_width,
        height: final_height,
        fps: req.video_profile.max_frame_rate_fps.clamp(1, 60),
        bitrate_bps: effective_bitrate_bps,
        keyframe_interval_sec: req.video_profile.keyframe_interval_sec.unwrap_or(6).clamp(1, 30),
        target_pid,
        target_window_id,
        target_display_id: 0,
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
    let shared_capture = {
        let mut encoders = state.shared_encoders.lock().await;
        if let Some(existing) = encoders.get(&encoder_key) {
            tracing::info!(
                ?encoder_key,
                subs = existing.subscriber_count(),
                "reusing shared hardware encoder for multi-client fan-out"
            );
            Arc::clone(existing)
        } else {
            let (cap, _default_slot) = match CaptureVtSession::start(capture_cfg.clone()) {
                Ok(res) => res,
                Err(err) => {
                    drop(encoders);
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
            encoders.insert(encoder_key, Arc::clone(&arc_cap));
            state
                .shared_encoder_applied
                .lock()
                .await
                .insert(encoder_key, initial_demand);
            arc_cap
        }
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
        .filter(|s| !s.is_empty())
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
        guard.insert(
            req.stream_id.clone(),
            ActiveStreamOwner {
                owner_conn_id: conn_id,
                slot_key,
                epoch,
                encoder_key,
                crop_rect,
                staged_slots,
                focused_pid: target_pid,
                focused_window_id: target_window_id,
                target_id: target_id.clone(),
                target_title,
                relay_only,
                canvas_width: canvas_w,
                canvas_height: canvas_h,
                demand: initial_demand,
                webrtc: Arc::clone(&webrtc),
                remote_audio_enabled: Arc::clone(&remote_audio_enabled),
            },
        );
    }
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
            source: "ScreenCaptureKit".to_string(),
            frame_width: canvas_w,
            frame_height: canvas_h,
            frame_rate: capture_cfg.fps,
            target_kind: "app-window".to_string(),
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
