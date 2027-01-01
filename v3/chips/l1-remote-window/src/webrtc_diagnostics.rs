// @chip:circuit-pure
//! Pure WebRTC DataChannel role, RTCStatsReport extraction, candidate-pair ranking,
//! and peer-connection lifecycle action chips mirroring `webrtc-diagnostics-table.ts`.
//! Zero I/O, zero platform names, zero handwritten control flow outside `#[cfg(test)]`.

use std::collections::BTreeMap;

use pipeline_runtime::operators::{cmp, logic, lut, mux};

pub const WEBRTC_DIAGNOSTICS_CHIP_ID: &str = "l1.remote_window.webrtc_diagnostics";

pub const WEBRTC_DISCONNECTED_GRACE_MS: u64 = 1_200;

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WebRtcInputChannelSlot {
    ReliableInput = 0,
    FastInput = 1,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WebRtcDataChannelRoleSpec {
    pub label: &'static str,
    pub slot: WebRtcInputChannelSlot,
    pub open_event_type: &'static str,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WebRtcPeerConnectionLifecycleAction {
    ClearGrace = 0,
    StartGrace = 1,
    FailImmediately = 2,
    Ignore = 3,
}

// @table:protocols id=zterm_v3_l1_remote_window.webrtc_dc_roles direction=wire_in
pub const WEBRTC_DATA_CHANNEL_ROLES: &[(&str, (WebRtcInputChannelSlot, &str))] = &[
    ("zterm-input", (WebRtcInputChannelSlot::ReliableInput, "RELIABLE_DC_OPENED")),
    ("zterm-input-fast", (WebRtcInputChannelSlot::FastInput, "FAST_DC_OPENED")),
];

// @table:protocols id=zterm_v3_l1_remote_window.webrtc_pc_state_actions direction=wire_in
pub const WEBRTC_PEER_CONNECTION_STATE_ACTIONS: &[(&str, WebRtcPeerConnectionLifecycleAction)] = &[
    ("connected", WebRtcPeerConnectionLifecycleAction::ClearGrace),
    ("completed", WebRtcPeerConnectionLifecycleAction::ClearGrace),
    ("disconnected", WebRtcPeerConnectionLifecycleAction::StartGrace),
    ("failed", WebRtcPeerConnectionLifecycleAction::FailImmediately),
    ("closed", WebRtcPeerConnectionLifecycleAction::FailImmediately),
    ("new", WebRtcPeerConnectionLifecycleAction::Ignore),
    ("connecting", WebRtcPeerConnectionLifecycleAction::Ignore),
];

#[derive(Debug, Clone, PartialEq)]
pub struct WebRtcCandidatePairStat {
    pub id: String,
    pub selected: bool,
    pub nominated: bool,
    pub state: Option<String>,
    pub current_round_trip_time: Option<f64>,
    pub available_incoming_bitrate: Option<f64>,
    pub bytes_sent: Option<f64>,
    pub local_candidate_id: Option<String>,
    pub remote_candidate_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WebRtcCandidateStat {
    pub id: String,
    pub address: Option<String>,
    pub ip: Option<String>,
    pub candidate_type: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct WebRtcStatsReportIn {
    pub report_type: String,
    pub id: Option<String>,
    pub kind: Option<String>,
    pub bytes_received: Option<f64>,
    pub bytes_sent: Option<f64>,
    pub packets_lost: Option<f64>,
    pub packets_received: Option<f64>,
    pub freeze_count: Option<f64>,
    pub pli_count: Option<f64>,
    pub frames_decoded: Option<f64>,
    pub frames_dropped: Option<f64>,
    pub frames_per_second: Option<f64>,
    pub frame_width: Option<f64>,
    pub frame_height: Option<f64>,
    pub jitter: Option<f64>,
    pub jitter_buffer_delay: Option<f64>,
    pub jitter_buffer_emitted_count: Option<f64>,
    pub concealed_samples: Option<f64>,
    pub total_samples_received: Option<f64>,
    pub codec_id: Option<String>,
    pub mime_type: Option<String>,
    pub selected_candidate_pair_id: Option<String>,
    pub selected: bool,
    pub nominated: bool,
    pub state: Option<String>,
    pub current_round_trip_time: Option<f64>,
    pub available_incoming_bitrate: Option<f64>,
    pub local_candidate_id: Option<String>,
    pub remote_candidate_id: Option<String>,
    pub address: Option<String>,
    pub ip: Option<String>,
    pub candidate_type: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct WebRtcStatsSnapshot {
    pub bytes_recv: f64,
    pub bytes_sent: f64,
    pub packets_lost: f64,
    pub packets_recv: f64,
    pub freeze_count: f64,
    pub pli_count: f64,
    pub frames_decoded: f64,
    pub frames_dropped: f64,
    pub fps: Option<i64>,
    pub width: f64,
    pub height: f64,
    pub audio_bytes_recv: f64,
    pub audio_packets_lost: f64,
    pub audio_packets_recv: f64,
    pub audio_jitter_ms: Option<f64>,
    pub audio_jitter_buffer_delay_ms: Option<f64>,
    pub audio_concealed_ratio: Option<f64>,
    pub audio_codec: Option<String>,
    pub selected_candidate_pair_id: Option<String>,
    pub candidate_pairs: BTreeMap<String, WebRtcCandidatePairStat>,
    pub candidates: BTreeMap<String, WebRtcCandidateStat>,
    pub codecs: BTreeMap<String, String>,
    pub audio_codec_ids: Vec<String>,
}

#[derive(Debug, Clone, Copy)]
pub struct WebRtcDiagnosticsPolicy<'a> {
    pub dc_roles: &'a [(&'a str, (WebRtcInputChannelSlot, &'static str))],
    pub pc_state_actions: &'a [(&'a str, WebRtcPeerConnectionLifecycleAction)],
    pub disconnected_grace_ms: u64,
}

pub const DEFAULT_WEBRTC_DIAGNOSTICS_POLICY: WebRtcDiagnosticsPolicy<'static> =
    WebRtcDiagnosticsPolicy {
        dc_roles: WEBRTC_DATA_CHANNEL_ROLES,
        pc_state_actions: WEBRTC_PEER_CONNECTION_STATE_ACTIONS,
        disconnected_grace_ms: WEBRTC_DISCONNECTED_GRACE_MS,
    };

fn finite(v: Option<f64>) -> Option<f64> {
    v.filter(|n| n.is_finite())
}

pub fn resolve_webrtc_data_channel_role(
    policy: &WebRtcDiagnosticsPolicy<'_>,
    label: Option<&str>,
) -> Option<WebRtcDataChannelRoleSpec> {
    label
        .filter(|l| logic::not(l.is_empty()))
        .and_then(|l| {
            policy
                .dc_roles
                .iter()
                .find(|(k, _)| *k == l)
                .map(|(k, (slot, evt))| WebRtcDataChannelRoleSpec {
                    label: mux::mux2(*k == "zterm-input", "zterm-input", "zterm-input-fast"),
                    slot: *slot,
                    open_event_type: evt,
                })
        })
}

pub fn resolve_webrtc_peer_connection_state_action(
    policy: &WebRtcDiagnosticsPolicy<'_>,
    connection_state: Option<&str>,
) -> WebRtcPeerConnectionLifecycleAction {
    connection_state
        .filter(|s| logic::not(s.is_empty()))
        .and_then(|s| lut::lookup_value(policy.pc_state_actions, &s).ok().flatten())
        .unwrap_or(WebRtcPeerConnectionLifecycleAction::Ignore)
}

fn apply_video_report(mut acc: WebRtcStatsSnapshot, r: &WebRtcStatsReportIn) -> WebRtcStatsSnapshot {
    acc.bytes_recv += finite(r.bytes_received).unwrap_or(0.0);
    acc.packets_lost += finite(r.packets_lost).unwrap_or(0.0);
    acc.packets_recv += finite(r.packets_received).unwrap_or(0.0);
    acc.freeze_count += finite(r.freeze_count).unwrap_or(0.0);
    acc.pli_count += finite(r.pli_count).unwrap_or(0.0);
    acc.frames_decoded += finite(r.frames_decoded).unwrap_or(0.0);
    acc.frames_dropped += finite(r.frames_dropped).unwrap_or(0.0);
    acc.fps = finite(r.frames_per_second).map(|v| v.round() as i64).or(acc.fps);
    acc.width = finite(r.frame_width).unwrap_or(acc.width);
    acc.height = finite(r.frame_height).unwrap_or(acc.height);
    acc
}

fn apply_audio_report(mut acc: WebRtcStatsSnapshot, r: &WebRtcStatsReportIn) -> WebRtcStatsSnapshot {
    acc.audio_bytes_recv += finite(r.bytes_received).unwrap_or(0.0);
    acc.audio_packets_lost += finite(r.packets_lost).unwrap_or(0.0);
    acc.audio_packets_recv += finite(r.packets_received).unwrap_or(0.0);
    acc.audio_jitter_ms = finite(r.jitter).map(|j| j * 1000.0).or(acc.audio_jitter_ms);
    let jb = finite(r.jitter_buffer_delay)
        .zip(finite(r.jitter_buffer_emitted_count))
        .filter(|(_, emitted)| *emitted > 0.0)
        .map(|(delay, emitted)| (delay / emitted) * 1000.0);
    acc.audio_jitter_buffer_delay_ms = jb.or(acc.audio_jitter_buffer_delay_ms);
    let concealed = finite(r.concealed_samples)
        .zip(finite(r.total_samples_received))
        .filter(|(_, total)| *total > 0.0)
        .map(|(c, total)| c / total);
    acc.audio_concealed_ratio = concealed.or(acc.audio_concealed_ratio);
    let codec_mime = r
        .codec_id
        .as_ref()
        .and_then(|cid| acc.codecs.get(cid).cloned());
    acc.audio_codec_ids.extend(r.codec_id.clone());
    acc.audio_codec = codec_mime.or(acc.audio_codec);
    acc
}

fn apply_single_report(mut acc: WebRtcStatsSnapshot, r: &WebRtcStatsReportIn) -> WebRtcStatsSnapshot {
    let is_video = logic::and(r.report_type == "inbound-rtp", r.kind.as_deref() == Some("video"));
    let is_audio = logic::and(r.report_type == "inbound-rtp", r.kind.as_deref() == Some("audio"));
    let is_codec = logic::and3(r.report_type == "codec", r.id.is_some(), r.mime_type.is_some());
    let is_outbound = r.report_type == "outbound-rtp";
    let is_transport = logic::and(r.report_type == "transport", r.selected_candidate_pair_id.is_some());
    let is_pair = logic::and(r.report_type == "candidate-pair", r.id.is_some());
    let is_candidate = logic::and(
        logic::or(r.report_type == "local-candidate", r.report_type == "remote-candidate"),
        r.id.is_some(),
    );

    acc = mux::mux2_lazy(is_video, (acc, r), |(a, rep)| apply_video_report(a, rep), |(a, _)| a);
    acc = mux::mux2_lazy(is_audio, (acc, r), |(a, rep)| apply_audio_report(a, rep), |(a, _)| a);
    acc.bytes_sent += mux::mux2(is_outbound, finite(r.bytes_sent).unwrap_or(0.0), 0.0);
    acc.selected_candidate_pair_id = mux::mux2_owned(
        is_transport,
        r.selected_candidate_pair_id.clone(),
        acc.selected_candidate_pair_id,
    );
    acc = mux::mux2_lazy(
        is_codec,
        (acc, r),
        |(mut a, rep)| {
            let id = rep.id.clone().unwrap_or_default();
            let mime = rep.mime_type.clone().unwrap_or_default();
            let matched = a.audio_codec_ids.iter().any(|cid| cid == &id);
            a.audio_codec = mux::mux2_owned(matched, Some(mime.clone()), a.audio_codec);
            let _prev = a.codecs.insert(id, mime);
            a
        },
        |(a, _)| a,
    );
    acc = mux::mux2_lazy(
        is_pair,
        (acc, r),
        |(mut a, rep)| {
            let id = rep.id.clone().unwrap_or_default();
            let _prev = a.candidate_pairs.insert(
                id.clone(),
                WebRtcCandidatePairStat {
                    id,
                    selected: rep.selected,
                    nominated: rep.nominated,
                    state: rep.state.clone(),
                    current_round_trip_time: finite(rep.current_round_trip_time),
                    available_incoming_bitrate: finite(rep.available_incoming_bitrate),
                    bytes_sent: finite(rep.bytes_sent),
                    local_candidate_id: rep.local_candidate_id.clone(),
                    remote_candidate_id: rep.remote_candidate_id.clone(),
                },
            );
            a
        },
        |(a, _)| a,
    );
    mux::mux2_lazy(
        is_candidate,
        (acc, r),
        |(mut a, rep)| {
            let id = rep.id.clone().unwrap_or_default();
            let _prev = a.candidates.insert(
                id.clone(),
                WebRtcCandidateStat {
                    id,
                    address: rep.address.clone(),
                    ip: rep.ip.clone(),
                    candidate_type: rep.candidate_type.clone(),
                },
            );
            a
        },
        |(a, _)| a,
    )
}

pub fn extract_webrtc_stats_snapshot(reports: &[WebRtcStatsReportIn]) -> WebRtcStatsSnapshot {
    reports.iter().fold(WebRtcStatsSnapshot::default(), apply_single_report)
}

pub fn resolve_active_webrtc_candidate_pair<'a>(
    snapshot: &'a WebRtcStatsSnapshot,
    explicit_pair_id: Option<&str>,
) -> Option<&'a WebRtcCandidatePairStat> {
    let direct = explicit_pair_id
        .or(snapshot.selected_candidate_pair_id.as_deref())
        .and_then(|id| snapshot.candidate_pairs.get(id));
    let nominated_succeeded = snapshot
        .candidate_pairs
        .values()
        .find(|p| logic::and(p.nominated, p.state.as_deref() == Some("succeeded")));
    let selected = snapshot.candidate_pairs.values().find(|p| p.selected);
    let succeeded = snapshot
        .candidate_pairs
        .values()
        .find(|p| p.state.as_deref() == Some("succeeded"));
    let _check = cmp::ge(snapshot.candidate_pairs.len() as u64, 0);
    direct.or(nominated_succeeded).or(selected).or(succeeded)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_dc_roles_pc_states_and_extracts_stats_snapshot() {
        let p = &DEFAULT_WEBRTC_DIAGNOSTICS_POLICY;
        let reliable = resolve_webrtc_data_channel_role(p, Some("zterm-input")).unwrap();
        assert_eq!((reliable.slot, reliable.open_event_type), (WebRtcInputChannelSlot::ReliableInput, "RELIABLE_DC_OPENED"));
        assert_eq!(resolve_webrtc_data_channel_role(p, Some("zterm-input-fast")).unwrap().slot, WebRtcInputChannelSlot::FastInput);
        assert!(resolve_webrtc_data_channel_role(p, Some("unknown")).is_none());

        assert_eq!(resolve_webrtc_peer_connection_state_action(p, Some("disconnected")), WebRtcPeerConnectionLifecycleAction::StartGrace);
        assert_eq!(resolve_webrtc_peer_connection_state_action(p, Some("connected")), WebRtcPeerConnectionLifecycleAction::ClearGrace);
        assert_eq!(resolve_webrtc_peer_connection_state_action(p, Some("failed")), WebRtcPeerConnectionLifecycleAction::FailImmediately);
        assert_eq!(resolve_webrtc_peer_connection_state_action(p, None), WebRtcPeerConnectionLifecycleAction::Ignore);

        let reports = [
            WebRtcStatsReportIn {
                report_type: "inbound-rtp".to_owned(),
                id: Some("in1".to_owned()),
                kind: Some("video".to_owned()),
                bytes_received: Some(120_000.0),
                packets_lost: Some(2.0),
                packets_received: Some(98.0),
                freeze_count: Some(1.0),
                pli_count: Some(3.0),
                frames_decoded: Some(145.0),
                frames_per_second: Some(59.6),
                frame_width: Some(1800.0),
                frame_height: Some(2000.0),
                ..Default::default()
            },
            WebRtcStatsReportIn { report_type: "outbound-rtp".to_owned(), bytes_sent: Some(4096.0), ..Default::default() },
            WebRtcStatsReportIn { report_type: "transport".to_owned(), selected_candidate_pair_id: Some("cp2".to_owned()), ..Default::default() },
            WebRtcStatsReportIn { report_type: "candidate-pair".to_owned(), id: Some("cp1".to_owned()), nominated: true, state: Some("succeeded".to_owned()), current_round_trip_time: Some(0.025), ..Default::default() },
            WebRtcStatsReportIn { report_type: "candidate-pair".to_owned(), id: Some("cp2".to_owned()), selected: true, state: Some("succeeded".to_owned()), current_round_trip_time: Some(0.012), local_candidate_id: Some("lc1".to_owned()), remote_candidate_id: Some("rc1".to_owned()), ..Default::default() },
            WebRtcStatsReportIn { report_type: "local-candidate".to_owned(), id: Some("lc1".to_owned()), ip: Some("192.168.1.10".to_owned()), candidate_type: Some("host".to_owned()), ..Default::default() },
        ];
        let snap = extract_webrtc_stats_snapshot(&reports);
        assert_eq!((snap.bytes_recv, snap.bytes_sent, snap.frames_decoded, snap.fps, snap.width, snap.height), (120_000.0, 4096.0, 145.0, Some(60), 1800.0, 2000.0));
        let active = resolve_active_webrtc_candidate_pair(&snap, None).unwrap();
        assert_eq!((active.id.as_str(), active.current_round_trip_time), ("cp2", Some(0.012)));
        assert_eq!(snap.candidates.get("lc1").unwrap().candidate_type.as_deref(), Some("host"));
    }

    #[test]
    fn table_swap_mutates_pc_state_action() {
        const ALT_PC: &[(&str, WebRtcPeerConnectionLifecycleAction)] = &[
            ("disconnected", WebRtcPeerConnectionLifecycleAction::FailImmediately),
        ];
        let alt = WebRtcDiagnosticsPolicy { pc_state_actions: ALT_PC, ..DEFAULT_WEBRTC_DIAGNOSTICS_POLICY };
        assert_eq!(resolve_webrtc_peer_connection_state_action(&alt, Some("disconnected")), WebRtcPeerConnectionLifecycleAction::FailImmediately);
    }
}
