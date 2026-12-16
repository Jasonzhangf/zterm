use crate::virtual_stage::DesktopStageManager;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Weak};
use tokio::sync::Mutex;
use zterm_capture_vt::CaptureVtSession;
use crate::virtual_display::VirtualDisplayLease;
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

#[derive(Clone, Copy)]
struct EncoderRule<F, O> {
    state: bool,
    fact: F,
    op: O,
}
type AdmissionRule = EncoderRule<bool, bool>;
// (key already active, capacity available) -> admit
// @table:decisions object=EncoderAdmission module=encoder_pool
const ADMISSION: &[AdmissionRule] = &[
    AdmissionRule { state: true, fact: true, op: true },
    AdmissionRule { state: true, fact: false, op: true },
    AdmissionRule { state: false, fact: true, op: true },
    AdmissionRule { state: false, fact: false, op: false },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ReservationError {
    Capacity(usize),
    Policy(&'static str),
}

fn can_admit_encoder(
    rules: &[AdmissionRule],
    active_keys: &[EncoderKey],
    requested: EncoderKey,
    max_encoders: usize,
) -> Result<bool, &'static str> {
    let facts = (active_keys.contains(&requested), active_keys.len() < max_encoders.max(1));
    appsdk_table_engine::decide(
        rules,
        appsdk_table_engine::Mode::Unique,
        |row| (row.state, row.fact) == facts,
        |row| Ok(row.op),
    ).map(|plan| plan[0])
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

type TierRule = EncoderRule<std::ops::RangeInclusive<u32>, EncodingTier>;
// (relay only, requested bits per second) -> encoder tier
// @table:decisions object=EncodingTier module=encoder_pool
const TIERS: &[TierRule] = &[
    TierRule { state: true, fact: 0..=u32::MAX, op: EncodingTier::Low },
    TierRule { state: false, fact: 0..=3_000_000, op: EncodingTier::Low },
    TierRule { state: false, fact: 3_000_001..=8_000_000, op: EncodingTier::Mid },
    TierRule { state: false, fact: 8_000_001..=u32::MAX, op: EncodingTier::High },
];

pub(crate) fn classify_encoding_tier(bitrate_bps: u32, relay_only: bool) -> EncodingTier {
    classify_with(TIERS, bitrate_bps, relay_only).expect("one tier per route and bitrate")
}

fn classify_with(rules: &[TierRule], bitrate_bps: u32, relay_only: bool) -> Result<EncodingTier, &'static str> {
    appsdk_table_engine::decide(
        rules,
        appsdk_table_engine::Mode::Unique,
        |row| row.state == relay_only && row.fact.contains(&bitrate_bps),
        |row| Ok(row.op),
    ).map(|plan| plan[0])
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
        published_keys: Vec<EncoderKey>,
        requested: EncoderKey,
        max_encoders: usize,
    ) -> Result<Arc<Mutex<()>>, ReservationError> {
        self.reserve_with(ADMISSION, published_keys, requested, max_encoders)
    }

    fn reserve_with(
        &mut self,
        rules: &[AdmissionRule],
        mut published_keys: Vec<EncoderKey>,
        requested: EncoderKey,
        max_encoders: usize,
    ) -> Result<Arc<Mutex<()>>, ReservationError> {
        for (key, opening) in &self.0 {
            if opening.strong_count() != 0 && !published_keys.contains(key) {
                published_keys.push(*key);
            }
        }
        match can_admit_encoder(rules, &published_keys, requested, max_encoders) {
            Ok(true) => {}
            Ok(false) => return Err(ReservationError::Capacity(published_keys.len())),
            Err(error) => return Err(ReservationError::Policy(error)),
        }
        self.0.retain(|_, opening| opening.strong_count() != 0);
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
    pub anchor: bool,
    pub pid: i32,
    pub window_id: u32,
    pub target_id: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

pub(crate) struct ActiveStreamOwner {
    pub ime_click_revision: u64,
    // The exact capture instance. Encoder keys may be reused by replacements.
    #[cfg(target_os = "macos")]
    pub source_slot: Weak<zterm_capture_vt::LatestFrameSlot>,
    pub overview: bool,
    pub workspace_attempt: Option<crate::workspace_attempt::Attempt>,
    pub workspace_atlas: Option<zterm_protocol::RemoteWindowTiledLayout>,
    pub adapt_geometry: bool,
    pub owner_conn_id: u64,
    pub slot_key: String,
    pub epoch: u64,
    pub encoder_key: EncoderKey,
    pub crop_rect: Option<(f64, f64, f64, f64)>,
    pub display_bounds: Option<(f64, f64, f64, f64)>,
    pub staged_slots: Vec<ActiveStagedSlot>,
    // Per-subscriber intent. staged_slots is the shared page projection.
    pub requested_windows: Vec<(i32, u32, String)>,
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
    // Drop the screen before permitting its replacement.
    pub _virtual_display: Option<(VirtualDisplayLease, crate::virtual_display::VirtualDisplayReservation)>,
}

impl ActiveStreamOwner {
    pub(crate) fn stage_keys(&self) -> impl Iterator<Item = (i32,u32)> + '_ {
        self.staged_slots.iter().map(|s| (s.pid,s.window_id))
            .filter(|&(p,w)| p > 0 && w > 0)
    }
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
    // A staged open owns the desktop until its encoder publishes the new subscriber.
    pub stage_transition: Mutex<()>,
    pub stage_release_gen: AtomicU64,
    pub last_written_clipboard_sig: std::sync::Mutex<Option<String>>,
    pub last_written_clipboard_change_count: std::sync::Mutex<Option<i64>>,
    pub targets_cache: std::sync::Mutex<Option<(std::time::Instant, serde_json::Value)>>,
    pub virtual_display_admission: crate::virtual_display::VirtualDisplayAdmission,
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
    use crate::media_chips::{
        encoder_uplink_scale_chips, EncoderUplinkColdPolicy, EncoderUplinkHotInput,
        ENCODER_UPLINK_ALLOCATION_TABLE,
    };
    use pipeline_runtime::ontology::CompositeChip as _;
    let total_bps: u64 = demands.values().map(|d| d.bitrate_bps as u64).sum();
    let cold = EncoderUplinkColdPolicy {
        rules: ENCODER_UPLINK_ALLOCATION_TABLE,
        min_encoder_bitrate_bps: MIN_ENCODER_BITRATE_BPS,
    };
    let pipeline = encoder_uplink_scale_chips();
    demands
        .iter()
        .map(|(key, demand)| {
            let bitrate_bps = pipeline
                .run(
                    &cold,
                    EncoderUplinkHotInput {
                        demand_bitrate_bps: demand.bitrate_bps,
                        total_demanded_bps: total_bps,
                        max_uplink_bps,
                    },
                )
                .expect("complete uplink allocation policy");
            (*key, EncodingDemand { bitrate_bps, ..*demand })
        })
        .collect()
}

pub(crate) fn plan_demands(
    rules: &[crate::encoder_fsm::EncoderTransitionRule],
    streams: impl Iterator<Item = (u64, EncoderKey, EncodingDemand, bool)> + Clone,
) -> Result<HashMap<EncoderKey, EncodingDemand>, &'static str> {
    // Count active streams per client so ROI priority throttles unfocused/background
    // panels (35% bitrate, <= 8fps, longer GOP) while keeping the focused App at full
    // bitrate and full FPS.
    let mut streams_per_conn: HashMap<u64, usize> = HashMap::new();
    for (owner, ..) in streams.clone() {
        *streams_per_conn.entry(owner).or_insert(0) += 1;
    }
    let mut grouped: HashMap<EncoderKey, Vec<EncodingDemand>> = HashMap::new();
    for (owner, key, demand, is_focused) in streams {
        let fsm_mem =
            crate::encoder_fsm::EncoderMemory::initial(demand.bitrate_bps, demand.fps, demand.gop);
        let plan = crate::encoder_fsm::apply_with(
            rules,
            fsm_mem,
            crate::encoder_fsm::EncoderEvent::SubscriberAttached {
                is_focused,
                connection_streams: streams_per_conn[&owner],
            },
        )?;
        grouped.entry(key).or_default().push(EncodingDemand {
            bitrate_bps: plan.effective_bitrate_bps.max(MIN_ENCODER_BITRATE_BPS),
            fps: plan.effective_fps,
            gop: plan.effective_gop_sec,
            shows_cursor: demand.shows_cursor,
        });
    }
    Ok(grouped
        .into_iter()
        .filter_map(|(k, ds)| aggregate_encoding_demands(ds).map(|agg| (k, agg)))
        .collect())
}

pub(crate) async fn reconcile_all_encoders(state: &Arc<AppState>) {
    let raw_by_key = {
        let guard = state.active_streams.lock().await;
        let streams = guard
            .values()
            .map(|s| (s.owner_conn_id, s.encoder_key, s.demand, s.is_focused));
        plan_demands(crate::encoder_fsm::ENCODER_TRANSITIONS, streams)
    };
    if let Err(reason) = publish_demands(
        raw_by_key,
        host_max_uplink_bps(),
        &state.shared_encoder_applied,
        &state.shared_encoders,
        |cap, demand| {
            cap.update_encoding(
                demand.bitrate_bps,
                demand.fps,
                demand.gop,
                demand.shows_cursor,
            );
        },
    )
    .await
    {
        tracing::error!(
            reason,
            "Encoder reconciliation rejected before applying demands"
        );
        return;
    }
    // A focus switch need not change the aggregate rate. Refresh the ROI
    // from committed owners even when publish_demands sent no rate update.
    #[cfg(target_os = "macos")]
    {
        let captures = state.shared_encoders.lock().await.clone();
        let owners = state.active_streams.lock().await;
        for (key, cap) in captures {
            if key.target_pid != crate::workspace_atlas::ATLAS_PID { continue; }
            let mut windows = owners.values()
                .filter(|s| s.encoder_key == key)
                .map(|s| s.focused_window_id);
            if let Some(window) = windows.next() {
                cap.set_atlas_primary(window, windows.next().is_none());
            }
        }
    }
}

pub(crate) async fn publish_demands<C: Clone>(
    plans: Result<HashMap<EncoderKey, EncodingDemand>, &'static str>,
    budget: u32,
    applied: &Mutex<HashMap<EncoderKey, EncodingDemand>>,
    encoders: &Mutex<HashMap<EncoderKey, C>>,
    mut update: impl FnMut(C, EncodingDemand),
) -> Result<(), &'static str> {
    let budgeted = allocate_uplink_budget(&plans?, budget);
    let mut updates: Vec<(EncoderKey, EncodingDemand)> = Vec::new();
    {
        let mut applied = applied.lock().await;
        for (key, target_demand) in budgeted {
            if applied.get(&key) != Some(&target_demand) {
                applied.insert(key, target_demand);
                updates.push((key, target_demand));
            }
        }
    }
    if updates.is_empty() {
        return Ok(());
    }
    let caps: Vec<_> = {
        let encoders = encoders.lock().await;
        updates
            .into_iter()
            .filter_map(|(k, d)| encoders.get(&k).cloned().map(|c| (c, d)))
            .collect()
    };
    for (cap, target_demand) in caps {
        update(cap, target_demand);
    }
    Ok(())
}

pub(crate) async fn reconcile_shared_encoder(_encoder_key: EncoderKey, state: &Arc<AppState>) {
    reconcile_all_encoders(state).await;
}

pub(crate) async fn release_stream_owner(removed: ActiveStreamOwner, state: &Arc<AppState>) {
    if release_stream_resources(removed, state).await {
        crate::sync_new_same_app_popups_to_active_streams(state).await;
    }
}

/// Return whether a shared page still needs its membership refreshed.
pub(crate) async fn release_stream_resources(mut removed: ActiveStreamOwner, state: &Arc<AppState>) -> bool {
    // Restore an unconfirmed candidate before the first asynchronous close.
    drop(removed.workspace_attempt.take());
    removed.webrtc.close().await;
    let release = {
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
            let decision = crate::encoder_fsm::apply_encoder_event(
                detach_mem,
                crate::encoder_fsm::EncoderEvent::SubscriberDetached,
            )
            .and_then(|plan| {
                if plan.should_stop_capture {
                    crate::encoder_fsm::apply_encoder_event(
                        plan.next_memory,
                        crate::encoder_fsm::EncoderEvent::ReleaseConfirmed,
                    )?;
                }
                Ok(plan.should_stop_capture)
            });
            if decision == Ok(true) {
                encoders.remove(&removed.encoder_key);
                state
                    .shared_encoder_applied
                    .lock()
                    .await
                    .remove(&removed.encoder_key);
            }
            decision
        } else {
            Ok(true)
        }
    };
    match release {
        Ok(_) => reconcile_all_encoders(state).await,
        Err(reason) => tracing::error!(reason, "Encoder release rejected"),
    }
    if release == Ok(true) && removed.encoder_key.target_pid > 0 && removed.encoder_key.target_window_id > 0 {
        let win_key = (
            removed.encoder_key.target_pid,
            removed.encoder_key.target_window_id,
        );
        state.original_window_bounds.lock().await.remove(&win_key);
    }
    if state.active_streams.lock().await.is_empty() {
        state.input.release_all();
    }
    if removed.stage_keys().next().is_some() {
        schedule_desktop_stage_release_if_unused(state).await;
        return release == Ok(false);
    }
    false
}

pub(crate) async fn schedule_desktop_stage_release_if_unused(state: &Arc<AppState>) {
    if state.active_streams.lock().await.values().flat_map(ActiveStreamOwner::stage_keys).next().is_some() {
        return;
    }
    let gen = state.stage_release_gen.fetch_add(1, Ordering::Relaxed) + 1;
    let state_clone = Arc::clone(state);
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(3)).await;
        let _transition = state_clone.stage_transition.lock().await;
        if state_clone.stage_release_gen.load(Ordering::Relaxed) != gen {
            return;
        }
        let still_unused = state_clone.active_streams.lock().await.values()
            .flat_map(ActiveStreamOwner::stage_keys).next().is_none();
        if still_unused {
            let ds = Arc::clone(&state_clone.desktop_stage);
            let release_state = Arc::clone(&state_clone);
            let _ = tokio::task::spawn_blocking(move || {
                if let Ok(mut guard) = ds.lock() {
                    if release_state.stage_release_gen.load(Ordering::SeqCst) == gen {
                        guard.finish_stream_session();
                    }
                }
            })
            .await;
        }
    });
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
            ReservationError::Capacity(2)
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
    fn rejected_reservation_does_not_prune_or_insert() {
        let key = |id| EncoderKey {
            target_pid: 0, target_window_id: 0, target_display_id: id, codec_id: 0,
        };
        let mut starts = EncoderStarts::default();
        drop(starts.reserve(vec![], key(1), 0).unwrap());
        assert_eq!(starts.reserve(vec![key(2)], key(3), 1).unwrap_err(), ReservationError::Capacity(1));
        assert!(starts.0.contains_key(&key(1)));
        assert_eq!(starts.0.len(), 1);
    }

    #[test]
    fn conflicting_admission_rules_do_not_mutate_reservations() {
        let key = |id| EncoderKey {
            target_pid: 0, target_window_id: 0, target_display_id: id, codec_id: 0,
        };
        let mut starts = EncoderStarts::default();
        let _opening = starts.reserve(vec![], key(1), 2).unwrap();
        let mut rules = ADMISSION.to_vec();
        rules[2].op = false;
        assert_eq!(
            starts.reserve_with(&rules, vec![], key(2), 2).unwrap_err(),
            ReservationError::Capacity(1)
        );
        rules.push(ADMISSION[2]);
        assert_eq!(
            starts.reserve_with(&rules, vec![], key(2), 2).unwrap_err(),
            ReservationError::Policy("TABLE_RULE_AMBIGUOUS")
        );
        assert!(starts.0.contains_key(&key(1)));
        assert_eq!(starts.0.len(), 1);
    }

    #[test]
    fn classifies_encoding_tiers_and_isolates_relay_clients() {
        assert_eq!(classify_encoding_tier(3_000_000, false), EncodingTier::Low);
        assert_eq!(classify_encoding_tier(3_000_001, false), EncodingTier::Mid);
        assert_eq!(classify_encoding_tier(8_000_000, false), EncodingTier::Mid);
        assert_eq!(classify_encoding_tier(8_000_001, false), EncodingTier::High);
        assert_eq!(classify_encoding_tier(22_000_000, false), EncodingTier::High);
        assert_eq!(classify_encoding_tier(6_000_000, false), EncodingTier::Mid);
        assert_eq!(classify_encoding_tier(2_500_000, false), EncodingTier::Low);
        assert_eq!(classify_encoding_tier(12_000_000, true), EncodingTier::Low);
    }

    #[test]
    fn changing_or_conflicting_tier_rules_changes_resolution() {
        let mut rules = TIERS.to_vec();
        rules[1].op = EncodingTier::High;
        assert_eq!(classify_with(&rules, 2_500_000, false), Ok(EncodingTier::High));
        rules[1].fact = 0..=2_000_000;
        assert_eq!(classify_with(&rules, 2_500_000, false), Err("TABLE_NO_MATCH"));
        rules.push(TIERS[1].clone());
        rules.push(TierRule { state: false, fact: 2_000_001..=3_000_000, op: EncodingTier::High });
        assert_eq!(classify_with(&rules, 2_500_000, false), Err("TABLE_RULE_AMBIGUOUS"));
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
        assert_eq!(can_admit_encoder(ADMISSION, &active, app_a, 2), Ok(true));
        let secondary_display = EncoderKey { target_display_id: 2, ..desktop_key };
        assert_eq!(can_admit_encoder(ADMISSION, &active, secondary_display, 2), Ok(false));
        // A new distinct APP B exceeds 2/2 budget -> blocked for user eviction choice!
        assert_eq!(can_admit_encoder(ADMISSION, &active, app_b, 2), Ok(false));
        // Once APP A or desktop is evicted -> admitted!
        assert_eq!(can_admit_encoder(ADMISSION, &[desktop_key], app_b, 2), Ok(true));
    }
}
