use crate::virtual_stage::DesktopStageManager;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Weak};
use tokio::sync::Mutex;
use zterm_capture_vt::CaptureVtSession;
use zterm_input::InputExecutor;
use zterm_virtual_mic::VirtualMicManager;
use zterm_webrtc::WebRtcStreamSession;

pub(crate) const RELAY_MAX_BITRATE_BPS: u32 = 8_000_000;
pub(crate) const MIN_ENCODER_BITRATE_BPS: u32 = 500_000;
/// Sentinel `target_pid` for the unified rectangular multi-APP / multi-window Stage Atlas encoder.
pub(crate) const STAGE_ATLAS_PID: i32 = -1;
const DEFAULT_HOST_MAX_UPLINK_MBPS: u32 = 100;
/// Default concurrent distinct hardware encoders per Host (e.g. 1x 4K desktop + 3x distinct APPs).
/// Clients watching the SAME target/APP ALWAYS share 1 push encoder (unlimited subscribers).
const DEFAULT_HOST_MAX_ENCODERS: usize = 4;

pub(crate) fn host_max_encoders() -> usize {
    std::env::var("ZTERM_MAX_ENCODERS")
        .ok()
        .and_then(|v| v.trim().parse::<usize>().ok())
        .map(|v| v.clamp(1, 8))
        .unwrap_or(DEFAULT_HOST_MAX_ENCODERS)
}

/// Returns `true` if `requested` can be admitted under `max_encoders`.
/// Reusing an already-active `EncoderKey` (same APP/desktop + tier) is always free.
pub(crate) fn can_admit_encoder(
    active_keys: &[EncoderKey],
    requested: EncoderKey,
    max_encoders: usize,
) -> bool {
    active_keys.contains(&requested) || active_keys.len() < max_encoders.max(1)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum EncodingTier {
    Low,
    Mid,
    High,
}

impl EncodingTier {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            EncodingTier::Low => "low",
            EncodingTier::Mid => "mid",
            EncodingTier::High => "high",
        }
    }
}

pub(crate) fn classify_encoding_tier(bitrate_bps: u32, relay_only: bool) -> EncodingTier {
    if relay_only || bitrate_bps <= 3_000_000 {
        EncodingTier::Low
    } else if bitrate_bps <= 8_000_000 {
        EncodingTier::Mid
    } else {
        EncodingTier::High
    }
}

pub(crate) fn host_max_uplink_mbps() -> u32 {
    std::env::var("ZTERM_HOST_MAX_UPLINK_MBPS")
        .ok()
        .and_then(|v| v.trim().parse::<u32>().ok())
        .map(|v| v.clamp(4, 200))
        .unwrap_or(DEFAULT_HOST_MAX_UPLINK_MBPS)
}

pub(crate) fn host_max_uplink_bps() -> u32 {
    host_max_uplink_mbps().saturating_mul(1_000_000)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) struct EncoderKey {
    pub target_pid: i32,
    pub target_window_id: u32,
    pub target_display_id: u32,
    pub codec_id: u8,
}

#[derive(Default)]
pub(crate) struct EncoderStarts(HashMap<EncoderKey, Weak<Mutex<()>>>);

impl EncoderStarts {
    pub(crate) fn reserve(
        &mut self,
        mut published_keys: Vec<EncoderKey>,
        requested: EncoderKey,
        max_encoders: usize,
    ) -> Result<Arc<Mutex<()>>, usize> {
        self.0.retain(|_, opening| opening.strong_count() != 0);
        for key in self.0.keys() {
            if !published_keys.contains(key) {
                published_keys.push(*key);
            }
        }
        if !can_admit_encoder(&published_keys, requested, max_encoders) {
            return Err(published_keys.len());
        }
        if let Some(opening) = self.0.get(&requested).and_then(Weak::upgrade) {
            return Ok(opening);
        }
        let opening = Arc::new(Mutex::new(()));
        self.0.insert(requested, Arc::downgrade(&opening));
        Ok(opening)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct EncodingDemand {
    pub bitrate_bps: u32,
    pub fps: u32,
    pub gop: u32,
    pub shows_cursor: bool,
}

#[derive(Debug, Clone)]
pub(crate) struct ActiveStagedSlot {
    pub pid: i32,
    pub window_id: u32,
    pub target_id: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

pub(crate) struct ActiveStreamOwner {
    pub owner_conn_id: u64,
    pub slot_key: String,
    pub epoch: u64,
    pub encoder_key: EncoderKey,
    pub crop_rect: Option<(f64, f64, f64, f64)>,
    pub display_bounds: Option<(f64, f64, f64, f64)>,
    pub staged_slots: Vec<ActiveStagedSlot>,
    pub focused_pid: i32,
    pub focused_window_id: u32,
    pub target_id: String,
    pub target_title: String,
    pub relay_only: bool,
    pub canvas_width: u32,
    pub canvas_height: u32,
    pub is_focused: bool,
    pub demand: EncodingDemand,
    pub webrtc: Arc<WebRtcStreamSession>,
    pub out_tx: tokio::sync::mpsc::UnboundedSender<serde_json::Value>,
    pub remote_audio_enabled: Arc<AtomicBool>,
}

pub(crate) struct AppState {
    pub next_conn_id: AtomicU64,
    pub next_epoch: AtomicU64,
    pub atlas_layout_rev: AtomicU64,
    pub ipc_token: Option<String>,
    pub active_streams: Mutex<HashMap<String, ActiveStreamOwner>>,
    pub shared_encoders: Mutex<HashMap<EncoderKey, Arc<CaptureVtSession>>>,
    pub encoder_starts: std::sync::Mutex<EncoderStarts>,
    pub shared_encoder_applied: Mutex<HashMap<EncoderKey, EncodingDemand>>,
    /// Original (width, height) of an app window before remote auto-resize,
    /// keyed by (pid, window_id). Restored when the last subscriber leaves.
    pub original_window_bounds: Mutex<HashMap<(i32, u32), (f64, f64)>>,
    pub desktop_stage: Arc<std::sync::Mutex<DesktopStageManager>>,
    pub stage_release_gen: AtomicU64,
    pub last_written_clipboard_sig: std::sync::Mutex<Option<String>>,
    pub last_written_clipboard_change_count: std::sync::Mutex<Option<i64>>,
    pub targets_cache: std::sync::Mutex<Option<(std::time::Instant, serde_json::Value)>>,
    pub input: InputExecutor,
    pub vmic: VirtualMicManager,
}

pub(crate) fn aggregate_encoding_demands(
    demands: impl IntoIterator<Item = EncodingDemand>,
) -> Option<EncodingDemand> {
    let mut agg: Option<EncodingDemand> = None;
    for demand in demands {
        agg = Some(match agg {
            None => demand,
            Some(cur) => EncodingDemand {
                bitrate_bps: cur.bitrate_bps.max(demand.bitrate_bps),
                fps: cur.fps.max(demand.fps),
                gop: cur.gop.min(demand.gop),
                shows_cursor: cur.shows_cursor || demand.shows_cursor,
            },
        });
    }
    agg
}

pub(crate) fn allocate_uplink_budget(
    demands: &HashMap<EncoderKey, EncodingDemand>,
    max_uplink_bps: u32,
) -> HashMap<EncoderKey, EncodingDemand> {
    if demands.is_empty() {
        return HashMap::new();
    }
    let total_bps: u64 = demands.values().map(|d| d.bitrate_bps as u64).sum();
    if total_bps <= max_uplink_bps as u64 {
        return demands.clone();
    }
    let mut allocated = HashMap::with_capacity(demands.len());
    for (key, demand) in demands {
        let scaled = ((demand.bitrate_bps as u64).saturating_mul(max_uplink_bps as u64)
            / total_bps.max(1)) as u32;
        let capped_bitrate = scaled.max(MIN_ENCODER_BITRATE_BPS).min(demand.bitrate_bps);
        allocated.insert(
            *key,
            EncodingDemand {
                bitrate_bps: capped_bitrate,
                ..*demand
            },
        );
    }
    allocated
}

pub(crate) async fn reconcile_all_encoders(state: &Arc<AppState>) {
    let raw_by_key: HashMap<EncoderKey, EncodingDemand> = {
        let guard = state.active_streams.lock().await;
        // Count active streams per client so ROI priority throttles unfocused/background
        // panels (35% bitrate, <= 8fps, longer GOP) while keeping the focused App at full
        // bitrate and full FPS.
        let mut streams_per_conn: HashMap<u64, usize> = HashMap::new();
        for active in guard.values() {
            *streams_per_conn.entry(active.owner_conn_id).or_insert(0) += 1;
        }
        let mut grouped: HashMap<EncoderKey, Vec<EncodingDemand>> = HashMap::new();
        for active in guard.values() {
            let conn_streams = streams_per_conn.get(&active.owner_conn_id).copied().unwrap_or(1);
            let is_focused_roi = !(conn_streams > 1 && !active.is_focused);
            let fsm_mem = crate::encoder_fsm::EncoderMemory::initial(
                active.demand.bitrate_bps,
                active.demand.fps,
                active.demand.gop,
            );
            let effective_demand = match crate::encoder_fsm::apply_encoder_event(
                fsm_mem,
                crate::encoder_fsm::EncoderEvent::SubscriberAttached {
                    is_focused: is_focused_roi,
                },
            ) {
                Ok(plan) => EncodingDemand {
                    bitrate_bps: plan.effective_bitrate_bps.max(MIN_ENCODER_BITRATE_BPS),
                    fps: plan.effective_fps,
                    gop: plan.effective_gop_sec,
                    shows_cursor: active.demand.shows_cursor,
                },
                Err(_) => active.demand,
            };
            grouped
                .entry(active.encoder_key)
                .or_default()
                .push(effective_demand);
        }
        grouped
            .into_iter()
            .filter_map(|(k, ds)| aggregate_encoding_demands(ds).map(|agg| (k, agg)))
            .collect()
    };
    let budgeted = allocate_uplink_budget(&raw_by_key, host_max_uplink_bps());
    let mut updates: Vec<(EncoderKey, EncodingDemand)> = Vec::new();
    {
        let mut applied = state.shared_encoder_applied.lock().await;
        for (key, target_demand) in budgeted {
            if applied.get(&key) != Some(&target_demand) {
                applied.insert(key, target_demand);
                updates.push((key, target_demand));
            }
        }
    }
    if updates.is_empty() {
        return;
    }
    let caps: Vec<(Arc<CaptureVtSession>, EncodingDemand)> = {
        let encoders = state.shared_encoders.lock().await;
        updates
            .into_iter()
            .filter_map(|(k, d)| encoders.get(&k).cloned().map(|c| (c, d)))
            .collect()
    };
    for (cap, target_demand) in caps {
        cap.update_encoding(
            target_demand.bitrate_bps,
            target_demand.fps,
            target_demand.gop,
            target_demand.shows_cursor,
        );
    }
}

pub(crate) async fn reconcile_shared_encoder(_encoder_key: EncoderKey, state: &Arc<AppState>) {
    reconcile_all_encoders(state).await;
}

pub(crate) async fn release_stream_owner(removed: ActiveStreamOwner, state: &Arc<AppState>) {
    removed.webrtc.close().await;
    let remaining_subs = {
        let mut encoders = state.shared_encoders.lock().await;
        if let Some(cap) = encoders.get(&removed.encoder_key) {
            let count = cap.subscriber_count();
            let mut detach_mem = crate::encoder_fsm::EncoderMemory::initial(
                removed.demand.bitrate_bps,
                removed.demand.fps,
                removed.demand.gop,
            );
            detach_mem.state = crate::encoder_fsm::EncoderLifecycleState::ActiveFocused;
            detach_mem.subscriber_count = count.saturating_add(1);
            let should_release = crate::encoder_fsm::apply_encoder_event(
                detach_mem,
                crate::encoder_fsm::EncoderEvent::SubscriberDetached,
            )
            .map(|plan| {
                let release = plan.should_stop_capture;
                if release {
                    let _ = crate::encoder_fsm::apply_encoder_event(
                        plan.next_memory,
                        crate::encoder_fsm::EncoderEvent::ReleaseConfirmed,
                    );
                }
                release
            })
            .unwrap_or(count == 0);
            if should_release {
                encoders.remove(&removed.encoder_key);
                state
                    .shared_encoder_applied
                    .lock()
                    .await
                    .remove(&removed.encoder_key);
            }
            count
        } else {
            0
        }
    };
    if remaining_subs > 0 {
        reconcile_all_encoders(state).await;
    } else {
        reconcile_all_encoders(state).await;
        if removed.encoder_key.target_pid > 0 && removed.encoder_key.target_window_id > 0 {
            let still_watched = state.active_streams.lock().await.values().any(|a| {
                a.encoder_key.target_pid == removed.encoder_key.target_pid
                    && a.encoder_key.target_window_id == removed.encoder_key.target_window_id
            });
            if !still_watched {
                let win_key = (
                    removed.encoder_key.target_pid,
                    removed.encoder_key.target_window_id,
                );
                let original = state.original_window_bounds.lock().await.remove(&win_key);
                if let Some((orig_w, orig_h)) = original {
                    let pid = removed.encoder_key.target_pid;
                    tracing::info!(
                        pid,
                        window_id = removed.encoder_key.target_window_id,
                        orig_w,
                        orig_h,
                        "restoring app window size after last stream subscriber disconnected"
                    );
                    tokio::spawn(async move {
                        let _ = tokio::task::spawn_blocking(move || {
                            zterm_input::resize_app_window(pid, orig_w, orig_h)
                        })
                        .await;
                    });
                }
            }
        }
    }
    if state.active_streams.lock().await.is_empty() {
        state.input.release_all();
    }
    schedule_desktop_stage_release_if_unused(state).await;
}

pub(crate) async fn schedule_desktop_stage_release_if_unused(state: &Arc<AppState>) {
    if state.active_streams.lock().await.values().any(|stream| stream.encoder_key.target_display_id == 0) {
        return;
    }
    let gen = state.stage_release_gen.fetch_add(1, Ordering::Relaxed) + 1;
    let state_clone = Arc::clone(state);
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(3)).await;
        if state_clone.stage_release_gen.load(Ordering::Relaxed) != gen {
            return;
        }
        let still_unused = !state_clone.active_streams.lock().await.values()
            .any(|stream| stream.encoder_key.target_display_id == 0);
        if still_unused {
            let ds = Arc::clone(&state_clone.desktop_stage);
            let _ = tokio::task::spawn_blocking(move || {
                if let Ok(mut guard) = ds.lock() {
                    guard.release_stage();
                }
            })
            .await;
        }
    });
}

pub(crate) async fn release_desktop_stage_immediately_if_unused(state: &Arc<AppState>) {
    let any_staged_remaining = state
        .active_streams
        .lock()
        .await
        .values()
        .any(|a| a.crop_rect.is_some());
    if !any_staged_remaining {
        state.stage_release_gen.fetch_add(1, Ordering::Relaxed);
        let ds = Arc::clone(&state.desktop_stage);
        let _ = tokio::task::spawn_blocking(move || {
            if let Ok(mut guard) = ds.lock() {
                guard.release_stage();
            }
        })
        .await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_pending_displays_and_coalesces_simultaneous_opens_of_one_display() {
        let display = |id| EncoderKey {
            target_pid: 0,
            target_window_id: 0,
            target_display_id: id,
            codec_id: 0,
        };
        let mut starts = EncoderStarts::default();
        let external = starts.reserve(vec![display(1)], display(3), 2).unwrap();
        assert_eq!(
            starts.reserve(vec![display(1)], display(4), 2).unwrap_err(),
            2
        );
        let same_external = starts.reserve(vec![display(1)], display(3), 2).unwrap();
        assert!(Arc::ptr_eq(&external, &same_external));
        drop(external);
        drop(same_external);
        assert!(starts.reserve(vec![display(1)], display(4), 2).is_ok());
    }

    #[test]
    fn aggregates_concurrent_desktop_and_phone_demands_without_downgrading_peer() {
        let desktop = EncodingDemand {
            bitrate_bps: 10_000_000,
            fps: 30,
            gop: 6,
            shows_cursor: true,
        };
        let phone = EncodingDemand {
            bitrate_bps: 4_000_000,
            fps: 24,
            gop: 3,
            shows_cursor: false,
        };
        assert_eq!(
            aggregate_encoding_demands([desktop, phone]),
            Some(EncodingDemand {
                bitrate_bps: 10_000_000,
                fps: 30,
                gop: 3,
                shows_cursor: true,
            })
        );
        assert_eq!(aggregate_encoding_demands([]), None);
    }

    #[test]
    fn classifies_encoding_tiers_and_isolates_relay_clients() {
        assert_eq!(classify_encoding_tier(22_000_000, false), EncodingTier::High);
        assert_eq!(classify_encoding_tier(6_000_000, false), EncodingTier::Mid);
        assert_eq!(classify_encoding_tier(2_500_000, false), EncodingTier::Low);
        assert_eq!(classify_encoding_tier(12_000_000, true), EncodingTier::Low);
    }

    #[test]
    fn allocates_host_uplink_budget_proportionally_across_active_encoders() {
        let desktop_key = EncoderKey {
            target_pid: 100,
            target_window_id: 1,
            target_display_id: 0,
            codec_id: 1,
        };
        let phone_key = EncoderKey {
            target_pid: 100,
            target_window_id: 1,
            target_display_id: 0,
            codec_id: 0,
        };
        let mut demands = HashMap::new();
        demands.insert(
            desktop_key,
            EncodingDemand {
                bitrate_bps: 22_000_000,
                fps: 30,
                gop: 6,
                shows_cursor: true,
            },
        );
        demands.insert(
            phone_key,
            EncodingDemand {
                bitrate_bps: 10_000_000,
                fps: 24,
                gop: 4,
                shows_cursor: false,
            },
        );

        let allocated = allocate_uplink_budget(&demands, 24_000_000);
        let desktop_bps = allocated[&desktop_key].bitrate_bps;
        let phone_bps = allocated[&phone_key].bitrate_bps;
        assert!(desktop_bps + phone_bps <= 24_000_000);
        assert_eq!(desktop_bps, 16_500_000);
        assert_eq!(phone_bps, 7_500_000);
    }

    #[test]
    fn enforces_host_encoder_budget_while_allowing_unlimited_same_target_reuse() {
        let desktop_key = EncoderKey {
            target_pid: 0,
            target_window_id: 0,
            target_display_id: 0,
            codec_id: 0,
        };
        let app_a = EncoderKey {
            target_pid: 100,
            target_window_id: 1,
            target_display_id: 0,
            codec_id: 0,
        };
        let app_b = EncoderKey {
            target_pid: 200,
            target_window_id: 2,
            target_display_id: 0,
            codec_id: 0,
        };
        // 1x 4K desktop + 1x APP A active (2/2 budget used):
        let active = vec![desktop_key, app_a];
        // Another phone joining APP A shares the same encoder -> allowed!
        assert!(can_admit_encoder(&active, app_a, 2));
        let secondary_display = EncoderKey { target_display_id: 2, ..desktop_key };
        assert!(!can_admit_encoder(&active, secondary_display, 2));
        // A new distinct APP B exceeds 2/2 budget -> blocked for user eviction choice!
        assert!(!can_admit_encoder(&active, app_b, 2));
        // Once APP A or desktop is evicted -> admitted!
        assert!(can_admit_encoder(&[desktop_key], app_b, 2));
    }
}
