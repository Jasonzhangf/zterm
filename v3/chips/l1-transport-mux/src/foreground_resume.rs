// @chip:circuit-pure
//! Pure foreground-resume telemetry state machine mirroring
//! `foreground-resume-telemetry.ts`.
//! Zero I/O, zero platform names, zero handwritten control flow outside `#[cfg(test)]`.

use pipeline_runtime::operators::{
    cmp,
    flag_lut::{FlagRow, FlagRowPolicy, ANY, IS, NOT},
    logic, lut, mux,
};
use zterm_v3_l0::decide_flag_priority;

pub const FOREGROUND_RESUME_CHIP_ID: &str = "l1.transport_mux.foreground_resume";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ForegroundResumePhase {
    Idle,
    ProbingWs,
    ReconnectingWs,
    ProbingMedia,
    RenegotiatingWebrtc,
    AwaitingFirstFrame,
    Ready,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ForegroundResumeEventKind {
    Start,
    WsState,
    WsSettled,
    MediaState,
    WebRtcStart,
    FirstFrame,
    Failed,
}

// @table:protocols id=zterm_v3_l1_transport_mux.fg_resume_phase_labels direction=ui
pub const FOREGROUND_RESUME_PHASE_LABELS: &[(ForegroundResumePhase, &str)] = &[
    (ForegroundResumePhase::Idle, "空闲"),
    (ForegroundResumePhase::ProbingWs, "控制链路探测(WS)"),
    (ForegroundResumePhase::ReconnectingWs, "控制链路重连"),
    (ForegroundResumePhase::ProbingMedia, "媒体连接检测(WebRTC)"),
    (ForegroundResumePhase::RenegotiatingWebrtc, "WebRTC 重协商"),
    (ForegroundResumePhase::AwaitingFirstFrame, "等待首帧解码"),
    (ForegroundResumePhase::Ready, "已恢复"),
    (ForegroundResumePhase::Failed, "恢复失败"),
];

// @table:protocols id=zterm_v3_l1_transport_mux.ws_ready_state_labels direction=ui
pub const WS_READY_STATE_LABELS: &[(u8, &str)] = &[
    (0, "CONNECTING"),
    (1, "OPEN"),
    (2, "CLOSING"),
    (3, "CLOSED"),
];

// Facts: [is_start, is_ws_state, is_ws_settled, is_media_state, is_webrtc_start, is_first_frame, is_failed, flag_a]
// flag_a semantics: ws-state -> reconnecting; ws-settled -> ok_is_false.
// @table:decisions id=zterm_v3_l1_transport_mux.fg_resume_phase_rules hit=ordered
pub const FOREGROUND_RESUME_PHASE_RULES: &[FlagRow<Option<ForegroundResumePhase>, 8>] = &[
    FlagRow { when: [IS, NOT, NOT, NOT, NOT, NOT, NOT, ANY], out: Some(ForegroundResumePhase::ProbingWs) },
    FlagRow { when: [NOT, IS, NOT, NOT, NOT, NOT, NOT, IS], out: Some(ForegroundResumePhase::ReconnectingWs) },
    FlagRow { when: [NOT, IS, NOT, NOT, NOT, NOT, NOT, NOT], out: None },
    FlagRow { when: [NOT, NOT, IS, NOT, NOT, NOT, NOT, IS], out: Some(ForegroundResumePhase::ReconnectingWs) },
    FlagRow { when: [NOT, NOT, IS, NOT, NOT, NOT, NOT, NOT], out: Some(ForegroundResumePhase::ProbingMedia) },
    FlagRow { when: [NOT, NOT, NOT, IS, NOT, NOT, NOT, IS], out: None },
    FlagRow { when: [NOT, NOT, NOT, IS, NOT, NOT, NOT, NOT], out: Some(ForegroundResumePhase::ProbingMedia) },
    FlagRow { when: [NOT, NOT, NOT, NOT, IS, NOT, NOT, ANY], out: Some(ForegroundResumePhase::RenegotiatingWebrtc) },
    FlagRow { when: [NOT, NOT, NOT, NOT, NOT, IS, NOT, ANY], out: Some(ForegroundResumePhase::Ready) },
    FlagRow { when: [NOT, NOT, NOT, NOT, NOT, NOT, IS, ANY], out: Some(ForegroundResumePhase::Failed) },
];

#[derive(Debug, Clone, Copy)]
pub struct ForegroundResumePolicy<'a> {
    pub phase_rules: &'a [FlagRow<Option<ForegroundResumePhase>, 8>],
    pub phase_labels: &'a [(ForegroundResumePhase, &'static str)],
    pub ws_ready_state_labels: &'a [(u8, &'static str)],
}

pub const DEFAULT_FOREGROUND_RESUME_POLICY: ForegroundResumePolicy<'static> =
    ForegroundResumePolicy {
        phase_rules: FOREGROUND_RESUME_PHASE_RULES,
        phase_labels: FOREGROUND_RESUME_PHASE_LABELS,
        ws_ready_state_labels: WS_READY_STATE_LABELS,
    };

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ForegroundResumeSnapshot {
    pub epoch: u64,
    pub resumed_at_ms: u64,
    pub ws_reconnect_started_at_ms: u64,
    pub webrtc_started_at_ms: u64,
    pub ws_probe_ms: Option<u32>,
    pub ws_reconnect_ms: Option<u32>,
    pub media_detect_ms: Option<u32>,
    pub webrtc_negotiate_ms: Option<u32>,
    pub first_frame_ms: Option<u32>,
    pub total_ms: Option<u32>,
    pub phase: ForegroundResumePhase,
}

impl Default for ForegroundResumeSnapshot {
    fn default() -> Self {
        Self {
            epoch: 0,
            resumed_at_ms: 0,
            ws_reconnect_started_at_ms: 0,
            webrtc_started_at_ms: 0,
            ws_probe_ms: None,
            ws_reconnect_ms: None,
            media_detect_ms: None,
            webrtc_negotiate_ms: None,
            first_frame_ms: None,
            total_ms: None,
            phase: ForegroundResumePhase::Idle,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ForegroundResumeEventIn {
    pub kind: ForegroundResumeEventKind,
    pub reconnecting: bool,
    pub ok: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ForegroundResumeStepOut {
    pub snapshot: ForegroundResumeSnapshot,
    pub waiting_resource: &'static str,
    pub applied: bool,
}

const _: () = assert!(core::mem::size_of::<ForegroundResumeSnapshot>() <= 128);
const _: () = assert!(core::mem::size_of::<ForegroundResumeEventIn>() <= 128);
const _: () = assert!(core::mem::size_of::<ForegroundResumeStepOut>() <= 128);

fn elapsed_u32(start_ms: u64, end_ms: u64) -> u32 {
    mux::mux2(
        cmp::gt(start_ms, 0),
        u32::try_from(end_ms.saturating_sub(start_ms)).unwrap_or(u32::MAX),
        0,
    )
}

pub fn resolve_phase_label(phase: ForegroundResumePhase) -> Result<&'static str, &'static str> {
    resolve_phase_label_with(&DEFAULT_FOREGROUND_RESUME_POLICY, phase)
}

pub fn resolve_phase_label_with(
    policy: &ForegroundResumePolicy<'_>,
    phase: ForegroundResumePhase,
) -> Result<&'static str, &'static str> {
    lut::lookup_value(policy.phase_labels, &phase)?.ok_or("FOREGROUND_RESUME_PHASE_UNKNOWN")
}

pub fn format_ws_ready_state_label(
    ready_state_code: Option<u8>,
    raw_label: Option<&str>,
) -> String {
    format_ws_ready_state_label_with(&DEFAULT_FOREGROUND_RESUME_POLICY, ready_state_code, raw_label)
}

pub fn format_ws_ready_state_label_with(
    policy: &ForegroundResumePolicy<'_>,
    ready_state_code: Option<u8>,
    raw_label: Option<&str>,
) -> String {
    mux::mux_opt_lazy(
        raw_label,
        str::to_owned,
        || {
            mux::mux_opt_lazy(
                ready_state_code,
                |code| {
                    lut::lookup_value(policy.ws_ready_state_labels, &code)
                        .ok()
                        .flatten()
                        .unwrap_or("NONE")
                        .to_owned()
                },
                || "NONE".to_owned(),
            )
        },
    )
}

pub fn step_foreground_resume_telemetry(
    snapshot: ForegroundResumeSnapshot,
    event: ForegroundResumeEventIn,
    now_ms: u64,
) -> Result<ForegroundResumeStepOut, &'static str> {
    step_foreground_resume_telemetry_with(&DEFAULT_FOREGROUND_RESUME_POLICY, snapshot, event, now_ms)
}

pub fn step_foreground_resume_telemetry_with(
    policy: &ForegroundResumePolicy<'_>,
    snapshot: ForegroundResumeSnapshot,
    event: ForegroundResumeEventIn,
    now_ms: u64,
) -> Result<ForegroundResumeStepOut, &'static str> {
    let is_start = cmp::eq(event.kind, ForegroundResumeEventKind::Start);
    let is_ws_state = cmp::eq(event.kind, ForegroundResumeEventKind::WsState);
    let is_ws_settled = cmp::eq(event.kind, ForegroundResumeEventKind::WsSettled);
    let is_media_state = cmp::eq(event.kind, ForegroundResumeEventKind::MediaState);
    let is_webrtc_start = cmp::eq(event.kind, ForegroundResumeEventKind::WebRtcStart);
    let is_first_frame = cmp::eq(event.kind, ForegroundResumeEventKind::FirstFrame);
    let is_failed = cmp::eq(event.kind, ForegroundResumeEventKind::Failed);

    let has_epoch = cmp::gt(snapshot.epoch, 0);
    let already_ready = cmp::eq(snapshot.phase, ForegroundResumePhase::Ready);
    let blocked_by_ready = logic::and(
        already_ready,
        logic::or(is_webrtc_start, is_first_frame),
    );
    let applied = logic::or(is_start, logic::and(has_epoch, logic::not(blocked_by_ready)));

    let keep_media_phase = logic::or(
        cmp::eq(snapshot.phase, ForegroundResumePhase::RenegotiatingWebrtc),
        cmp::eq(snapshot.phase, ForegroundResumePhase::AwaitingFirstFrame),
    );
    let flag_a = mux::mux2(
        is_ws_state,
        event.reconnecting,
        mux::mux2(is_ws_settled, logic::not(event.ok), keep_media_phase),
    );

    let next_phase_opt = decide_flag_priority(
        &FlagRowPolicy {
            rules: policy.phase_rules,
        },
        [
            is_start,
            is_ws_state,
            is_ws_settled,
            is_media_state,
            is_webrtc_start,
            is_first_frame,
            is_failed,
            flag_a,
        ],
    )?;

    let next_snapshot = mux::mux2_lazy(
        applied,
        snapshot,
        |snap| {
            let phase = next_phase_opt.unwrap_or(snap.phase);
            let next_epoch = mux::mux2(is_start, snap.epoch.saturating_add(1), snap.epoch);
            let next_resumed_at = mux::mux2(is_start, now_ms, snap.resumed_at_ms);

            let ws_reconnect_started_at_ms = mux::mux2(
                is_start,
                0,
                mux::mux2(
                    logic::and(
                        logic::or(
                            logic::and(is_ws_state, event.reconnecting),
                            logic::and(is_ws_settled, logic::not(event.ok)),
                        ),
                        cmp::eq(snap.ws_reconnect_started_at_ms, 0),
                    ),
                    now_ms,
                    snap.ws_reconnect_started_at_ms,
                ),
            );
            let webrtc_started_at_ms = mux::mux2(
                is_start,
                0,
                mux::mux2(
                    logic::and(is_webrtc_start, cmp::eq(snap.webrtc_started_at_ms, 0)),
                    now_ms,
                    snap.webrtc_started_at_ms,
                ),
            );

            let ws_probe_ms = mux::mux2(
                is_start,
                None,
                mux::mux2(
                    logic::and(is_ws_settled, snap.ws_probe_ms.is_none()),
                    Some(elapsed_u32(snap.resumed_at_ms, now_ms)),
                    snap.ws_probe_ms,
                ),
            );
            let ws_reconnect_ms = mux::mux2(
                is_start,
                None,
                mux::mux2(
                    logic::and3(
                        is_ws_settled,
                        cmp::gt(snap.ws_reconnect_started_at_ms, 0),
                        snap.ws_reconnect_ms.is_none(),
                    ),
                    Some(elapsed_u32(snap.ws_reconnect_started_at_ms, now_ms)),
                    snap.ws_reconnect_ms,
                ),
            );
            let media_detect_ms = mux::mux2(
                is_start,
                None,
                mux::mux2(
                    logic::and(
                        logic::or(is_media_state, is_webrtc_start),
                        snap.media_detect_ms.is_none(),
                    ),
                    Some(elapsed_u32(snap.resumed_at_ms, now_ms)),
                    snap.media_detect_ms,
                ),
            );
            let webrtc_negotiate_ms = mux::mux2(
                is_start,
                None,
                mux::mux2(
                    logic::and3(
                        is_first_frame,
                        cmp::gt(snap.webrtc_started_at_ms, 0),
                        snap.webrtc_negotiate_ms.is_none(),
                    ),
                    Some(elapsed_u32(snap.webrtc_started_at_ms, now_ms)),
                    snap.webrtc_negotiate_ms,
                ),
            );
            let first_frame_ms = mux::mux2(
                is_start,
                None,
                mux::mux2(
                    is_first_frame,
                    Some(elapsed_u32(snap.resumed_at_ms, now_ms)),
                    snap.first_frame_ms,
                ),
            );
            let total_ms = mux::mux2(
                is_start,
                None,
                mux::mux2(
                    logic::or(is_first_frame, is_failed),
                    Some(elapsed_u32(snap.resumed_at_ms, now_ms)),
                    snap.total_ms,
                ),
            );

            ForegroundResumeSnapshot {
                epoch: next_epoch,
                resumed_at_ms: next_resumed_at,
                ws_reconnect_started_at_ms,
                webrtc_started_at_ms,
                ws_probe_ms,
                ws_reconnect_ms,
                media_detect_ms,
                webrtc_negotiate_ms,
                first_frame_ms,
                total_ms,
                phase,
            }
        },
        |snap| snap,
    );

    let waiting_resource = resolve_phase_label_with(policy, next_snapshot.phase)?;
    Ok(ForegroundResumeStepOut {
        snapshot: next_snapshot,
        waiting_resource,
        applied,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn phase_and_ws_ready_state_labels_match_ts() {
        assert_eq!(resolve_phase_label(ForegroundResumePhase::Idle).unwrap(), "空闲");
        assert_eq!(resolve_phase_label(ForegroundResumePhase::ProbingWs).unwrap(), "控制链路探测(WS)");
        assert_eq!(resolve_phase_label(ForegroundResumePhase::ReconnectingWs).unwrap(), "控制链路重连");
        assert_eq!(resolve_phase_label(ForegroundResumePhase::ProbingMedia).unwrap(), "媒体连接检测(WebRTC)");
        assert_eq!(resolve_phase_label(ForegroundResumePhase::RenegotiatingWebrtc).unwrap(), "WebRTC 重协商");
        assert_eq!(resolve_phase_label(ForegroundResumePhase::AwaitingFirstFrame).unwrap(), "等待首帧解码");
        assert_eq!(resolve_phase_label(ForegroundResumePhase::Ready).unwrap(), "已恢复");
        assert_eq!(resolve_phase_label(ForegroundResumePhase::Failed).unwrap(), "恢复失败");

        assert_eq!(format_ws_ready_state_label(Some(0), None), "CONNECTING");
        assert_eq!(format_ws_ready_state_label(Some(1), None), "OPEN");
        assert_eq!(format_ws_ready_state_label(Some(2), None), "CLOSING");
        assert_eq!(format_ws_ready_state_label(Some(3), None), "CLOSED");
        assert_eq!(format_ws_ready_state_label(Some(9), None), "NONE");
        assert_eq!(format_ws_ready_state_label(Some(1), Some("CUSTOM")), "CUSTOM");
    }

    #[test]
    fn full_foreground_resume_lifecycle_records_durations() {
        let ignored = step_foreground_resume_telemetry(
            ForegroundResumeSnapshot::default(),
            ForegroundResumeEventIn {
                kind: ForegroundResumeEventKind::WsSettled,
                reconnecting: false,
                ok: true,
            },
            1_000,
        )
        .unwrap();
        assert!(!ignored.applied);
        assert_eq!(ignored.snapshot.phase, ForegroundResumePhase::Idle);

        let s1 = step_foreground_resume_telemetry(
            ForegroundResumeSnapshot::default(),
            ForegroundResumeEventIn {
                kind: ForegroundResumeEventKind::Start,
                reconnecting: false,
                ok: true,
            },
            1_000,
        )
        .unwrap();
        assert!(s1.applied);
        assert_eq!((s1.snapshot.epoch, s1.snapshot.phase), (1, ForegroundResumePhase::ProbingWs));

        let s2 = step_foreground_resume_telemetry(
            s1.snapshot,
            ForegroundResumeEventIn {
                kind: ForegroundResumeEventKind::WsState,
                reconnecting: true,
                ok: false,
            },
            1_050,
        )
        .unwrap();
        assert_eq!(s2.snapshot.phase, ForegroundResumePhase::ReconnectingWs);
        assert_eq!(s2.snapshot.ws_reconnect_started_at_ms, 1_050);

        let s3 = step_foreground_resume_telemetry(
            s2.snapshot,
            ForegroundResumeEventIn {
                kind: ForegroundResumeEventKind::WsSettled,
                reconnecting: false,
                ok: true,
            },
            1_200,
        )
        .unwrap();
        assert_eq!(s3.snapshot.phase, ForegroundResumePhase::ProbingMedia);
        assert_eq!((s3.snapshot.ws_probe_ms, s3.snapshot.ws_reconnect_ms), (Some(200), Some(150)));

        let s4 = step_foreground_resume_telemetry(
            s3.snapshot,
            ForegroundResumeEventIn {
                kind: ForegroundResumeEventKind::WebRtcStart,
                reconnecting: false,
                ok: true,
            },
            1_300,
        )
        .unwrap();
        assert_eq!(s4.snapshot.phase, ForegroundResumePhase::RenegotiatingWebrtc);
        assert_eq!(s4.snapshot.media_detect_ms, Some(300));

        let s5 = step_foreground_resume_telemetry(
            s4.snapshot,
            ForegroundResumeEventIn {
                kind: ForegroundResumeEventKind::FirstFrame,
                reconnecting: false,
                ok: true,
            },
            1_750,
        )
        .unwrap();
        assert_eq!(s5.snapshot.phase, ForegroundResumePhase::Ready);
        assert_eq!(
            (s5.snapshot.webrtc_negotiate_ms, s5.snapshot.first_frame_ms, s5.snapshot.total_ms),
            (Some(450), Some(750), Some(750))
        );

        let after_ready = step_foreground_resume_telemetry(
            s5.snapshot,
            ForegroundResumeEventIn {
                kind: ForegroundResumeEventKind::WebRtcStart,
                reconnecting: false,
                ok: true,
            },
            2_000,
        )
        .unwrap();
        assert!(!after_ready.applied);
        assert_eq!(after_ready.snapshot.phase, ForegroundResumePhase::Ready);
    }

    #[test]
    fn table_swap_changes_phase_label() {
        const ALT_LABELS: &[(ForegroundResumePhase, &str)] = &[
            (ForegroundResumePhase::ProbingWs, "PROBING"),
        ];
        let alt = ForegroundResumePolicy {
            phase_labels: ALT_LABELS,
            ..DEFAULT_FOREGROUND_RESUME_POLICY
        };
        let out = step_foreground_resume_telemetry_with(
            &alt,
            ForegroundResumeSnapshot::default(),
            ForegroundResumeEventIn {
                kind: ForegroundResumeEventKind::Start,
                reconnecting: false,
                ok: true,
            },
            100,
        )
        .unwrap();
        assert_eq!(out.waiting_resource, "PROBING");
    }
}
