//! Cold-path JSON dispatch handlers for Wave A2 transport ops (`26..=34`):
//! `tailscale_probe`, `traversal_helpers`, and `foreground_resume`.

use serde::{Deserialize, Serialize};
use zterm_v3_l1_transport_mux::{
    classify_and_describe_initial_failure, compute_traversal_reconnect_delay,
    eval_route_commit_preference, eval_tailscale_liveness_verdict, filter_rtc_direct_ice_candidate,
    resolve_candidate_timeout_ms, resolve_phase_label, resolve_rtc_disconnected_grace_ms,
    step_foreground_resume_telemetry, strip_rtc_direct_sdp, FailureAction,
    ForegroundResumeEventIn, ForegroundResumeEventKind, ForegroundResumePhase,
    ForegroundResumeSnapshot, InitialFailureIn, InitialFailureKind, RouteCommitAction,
    RouteCommitPreferenceIn, TailscaleLivenessIn, TailscaleProbeAction, TerminateCategory,
    TraversalCandidateKind, TraversalCandidatePath, DEFAULT_TAILSCALE_PROBE_POLICY,
};

use crate::cold_ops::{run_json, ERR_BAD_INPUT};

pub const COLD_OP_TAILSCALE_LIVENESS_VERDICT: u32 = 26;
pub const COLD_OP_ROUTE_COMMIT_PREFERENCE: u32 = 27;
pub const COLD_OP_TRAVERSAL_RTC_DISCONNECTED_GRACE: u32 = 28;
pub const COLD_OP_TRAVERSAL_RECONNECT_DELAY: u32 = 29;
pub const COLD_OP_TRAVERSAL_CANDIDATE_TIMEOUT: u32 = 30;
pub const COLD_OP_TRAVERSAL_INITIAL_FAILURE_CLASSIFY: u32 = 31;
pub const COLD_OP_TRAVERSAL_ICE_CANDIDATE_EVAL: u32 = 32;
pub const COLD_OP_TRAVERSAL_STRIP_RTC_DIRECT_SDP: u32 = 33;
pub const COLD_OP_FOREGROUND_RESUME_STEP: u32 = 34;

macro_rules! transport_enum {
    ($wire:ident <-> $domain:ident { $($variant:ident),+ $(,)? }) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
        #[serde(rename_all = "kebab-case")]
        enum $wire { $($variant),+ }
        impl From<$wire> for $domain {
            fn from(v: $wire) -> Self { match v { $($wire::$variant => $domain::$variant),+ } }
        }
        impl From<$domain> for $wire {
            fn from(v: $domain) -> Self { match v { $($domain::$variant => $wire::$variant),+ } }
        }
    };
}

transport_enum!(WireTailscaleAction <-> TailscaleProbeAction {
    NoTailscaleCandidate, FallbackToWebrtc, DeferForWebrtc, UseTailscale,
});
transport_enum!(WireCommitAction <-> RouteCommitAction { CommitNow, HoldForHigherRank });
transport_enum!(WireCandidateKind <-> TraversalCandidateKind { Ws, Rtc });
transport_enum!(WireCandidatePath <-> TraversalCandidatePath {
    Lan, Ipv4, Ipv6, Tailscale, RtcDirect, RtcRelay, Other,
});
transport_enum!(WireFailureKind <-> InitialFailureKind {
    System, Timeout, RtcState, WsClose, Http, Protocol, Binding,
    RtcRejection, MuxRejection, Unknown,
});
transport_enum!(WireFailureAction <-> FailureAction { Advance, Terminate });
transport_enum!(WireTerminateCategory <-> TerminateCategory {
    Auth, Protocol, Binding, Service, Unknown,
});
transport_enum!(WireResumePhase <-> ForegroundResumePhase {
    Idle, ProbingWs, ReconnectingWs, ProbingMedia, RenegotiatingWebrtc,
    AwaitingFirstFrame, Ready, Failed,
});
transport_enum!(WireResumeEventKind <-> ForegroundResumeEventKind {
    Start, WsState, WsSettled, MediaState, WebRtcStart, FirstFrame, Failed,
});

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TailscaleLivenessReq {
    has_tailscale_ip: bool,
    probe_responded: bool,
    #[serde(default)]
    probe_rtt_ms: Option<u64>,
    #[serde(default)]
    probe_timeout_ms: u64,
    webrtc_available: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TailscaleLivenessResp {
    tailscale_usable: bool,
    action: WireTailscaleAction,
    record_failure: bool,
    effective_timeout_ms: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RouteCommitReq {
    candidate_rank: u8,
    highest_in_flight_rank: u8,
    webrtc_in_flight: bool,
    #[serde(default)]
    hold_elapsed_ms: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RouteCommitResp {
    action: WireCommitAction,
    hold_ms: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GraceReq {
    signal_open: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct GraceResp {
    grace_ms: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReconnectDelayReq {
    attempt: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ReconnectDelayResp {
    delay_ms: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CandidateTimeoutReq {
    kind: WireCandidateKind,
    path: WireCandidatePath,
    #[serde(default)]
    health_status: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CandidateTimeoutResp {
    timeout_ms: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct InitialFailureReq {
    kind: WireFailureKind,
    #[serde(default)]
    code: Option<String>,
    #[serde(default)]
    numeric_code: Option<u16>,
    #[serde(default)]
    reason: Option<String>,
    #[serde(default)]
    timer: Option<String>,
    #[serde(default)]
    state: Option<String>,
    #[serde(default)]
    actual_daemon_host_id: Option<String>,
    #[serde(default)]
    expected_daemon_host_id: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct InitialFailureResp {
    action: WireFailureAction,
    category: Option<WireTerminateCategory>,
    description: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct IceCandidateReq {
    candidate: String,
    #[serde(default)]
    address: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct IceCandidateResp {
    is_tailscale: bool,
    is_ipv6: bool,
    candidate_type: String,
    allowed: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StripSdpReq {
    sdp: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StripSdpResp {
    sdp: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct WireResumeSnapshot {
    #[serde(default)]
    epoch: u64,
    #[serde(default)]
    resumed_at_ms: u64,
    #[serde(default)]
    ws_reconnect_started_at_ms: u64,
    #[serde(default)]
    webrtc_started_at_ms: u64,
    #[serde(default)]
    ws_probe_ms: Option<u32>,
    #[serde(default)]
    ws_reconnect_ms: Option<u32>,
    #[serde(default)]
    media_detect_ms: Option<u32>,
    #[serde(default)]
    webrtc_negotiate_ms: Option<u32>,
    #[serde(default)]
    first_frame_ms: Option<u32>,
    #[serde(default)]
    total_ms: Option<u32>,
    #[serde(default = "default_resume_phase")]
    phase: WireResumePhase,
}

fn default_resume_phase() -> WireResumePhase {
    WireResumePhase::Idle
}

impl From<WireResumeSnapshot> for ForegroundResumeSnapshot {
    fn from(w: WireResumeSnapshot) -> Self {
        Self {
            epoch: w.epoch,
            resumed_at_ms: w.resumed_at_ms,
            ws_reconnect_started_at_ms: w.ws_reconnect_started_at_ms,
            webrtc_started_at_ms: w.webrtc_started_at_ms,
            ws_probe_ms: w.ws_probe_ms,
            ws_reconnect_ms: w.ws_reconnect_ms,
            media_detect_ms: w.media_detect_ms,
            webrtc_negotiate_ms: w.webrtc_negotiate_ms,
            first_frame_ms: w.first_frame_ms,
            total_ms: w.total_ms,
            phase: w.phase.into(),
        }
    }
}

impl From<ForegroundResumeSnapshot> for WireResumeSnapshot {
    fn from(s: ForegroundResumeSnapshot) -> Self {
        Self {
            epoch: s.epoch,
            resumed_at_ms: s.resumed_at_ms,
            ws_reconnect_started_at_ms: s.ws_reconnect_started_at_ms,
            webrtc_started_at_ms: s.webrtc_started_at_ms,
            ws_probe_ms: s.ws_probe_ms,
            ws_reconnect_ms: s.ws_reconnect_ms,
            media_detect_ms: s.media_detect_ms,
            webrtc_negotiate_ms: s.webrtc_negotiate_ms,
            first_frame_ms: s.first_frame_ms,
            total_ms: s.total_ms,
            phase: s.phase.into(),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ResumeStepReq {
    snapshot: WireResumeSnapshot,
    event_kind: WireResumeEventKind,
    #[serde(default)]
    reconnecting: bool,
    #[serde(default)]
    ok: bool,
    now_ms: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ResumeStepResp {
    snapshot: WireResumeSnapshot,
    waiting_resource: String,
    phase_label: String,
    applied: bool,
}

/// Dispatches Wave A2 transport cold opcodes (`26..=34`). Returns `None` if unrecognized.
pub(crate) fn dispatch_transport_op(op_code: u32, req_bytes: &[u8]) -> Option<Result<Vec<u8>, i32>> {
    match op_code {
        COLD_OP_TAILSCALE_LIVENESS_VERDICT => Some(run_json(req_bytes, |req: TailscaleLivenessReq| {
            let out = eval_tailscale_liveness_verdict(
                &DEFAULT_TAILSCALE_PROBE_POLICY,
                TailscaleLivenessIn {
                    has_tailscale_ip: req.has_tailscale_ip,
                    probe_responded: req.probe_responded,
                    probe_rtt_ms: req.probe_rtt_ms,
                    probe_timeout_ms: req.probe_timeout_ms,
                    webrtc_available: req.webrtc_available,
                },
            )
            .map_err(|_| ERR_BAD_INPUT)?;
            Ok(TailscaleLivenessResp {
                tailscale_usable: out.tailscale_usable,
                action: out.action.into(),
                record_failure: out.record_failure,
                effective_timeout_ms: out.effective_timeout_ms,
            })
        })),
        COLD_OP_ROUTE_COMMIT_PREFERENCE => Some(run_json(req_bytes, |req: RouteCommitReq| {
            let out = eval_route_commit_preference(
                &DEFAULT_TAILSCALE_PROBE_POLICY,
                RouteCommitPreferenceIn {
                    candidate_rank: req.candidate_rank,
                    highest_in_flight_rank: req.highest_in_flight_rank,
                    webrtc_in_flight: req.webrtc_in_flight,
                    hold_elapsed_ms: req.hold_elapsed_ms,
                },
            )
            .map_err(|_| ERR_BAD_INPUT)?;
            Ok(RouteCommitResp {
                action: out.action.into(),
                hold_ms: out.hold_ms,
            })
        })),
        COLD_OP_TRAVERSAL_RTC_DISCONNECTED_GRACE => Some(run_json(req_bytes, |req: GraceReq| {
            let grace_ms = resolve_rtc_disconnected_grace_ms(req.signal_open)
                .map_err(|_| ERR_BAD_INPUT)?;
            Ok(GraceResp { grace_ms })
        })),
        COLD_OP_TRAVERSAL_RECONNECT_DELAY => Some(run_json(req_bytes, |req: ReconnectDelayReq| {
            let delay_ms = compute_traversal_reconnect_delay(req.attempt);
            Ok(ReconnectDelayResp { delay_ms })
        })),
        COLD_OP_TRAVERSAL_CANDIDATE_TIMEOUT => Some(run_json(req_bytes, |req: CandidateTimeoutReq| {
            let timeout_ms = resolve_candidate_timeout_ms(
                req.kind.into(),
                req.path.into(),
                req.health_status.as_deref(),
            )
            .map_err(|_| ERR_BAD_INPUT)?;
            Ok(CandidateTimeoutResp { timeout_ms })
        })),
        COLD_OP_TRAVERSAL_INITIAL_FAILURE_CLASSIFY => Some(run_json(req_bytes, |req: InitialFailureReq| {
            let out = classify_and_describe_initial_failure(InitialFailureIn {
                kind: req.kind.into(),
                code: req.code.as_deref(),
                numeric_code: req.numeric_code,
                reason: req.reason.as_deref(),
                timer: req.timer.as_deref(),
                state: req.state.as_deref(),
                actual_daemon_host_id: req.actual_daemon_host_id.as_deref(),
                expected_daemon_host_id: req.expected_daemon_host_id.as_deref(),
            })
            .map_err(|_| ERR_BAD_INPUT)?;
            Ok(InitialFailureResp {
                action: out.action.into(),
                category: out.category.map(Into::into),
                description: out.description,
            })
        })),
        COLD_OP_TRAVERSAL_ICE_CANDIDATE_EVAL => Some(run_json(req_bytes, |req: IceCandidateReq| {
            let out = filter_rtc_direct_ice_candidate(&req.candidate, &req.address);
            Ok(IceCandidateResp {
                is_tailscale: out.is_tailscale,
                is_ipv6: out.is_ipv6,
                candidate_type: out.candidate_type,
                allowed: out.allowed,
            })
        })),
        COLD_OP_TRAVERSAL_STRIP_RTC_DIRECT_SDP => Some(run_json(req_bytes, |req: StripSdpReq| {
            let sdp = strip_rtc_direct_sdp(&req.sdp);
            Ok(StripSdpResp { sdp })
        })),
        COLD_OP_FOREGROUND_RESUME_STEP => Some(run_json(req_bytes, |req: ResumeStepReq| {
            let out = step_foreground_resume_telemetry(
                req.snapshot.into(),
                ForegroundResumeEventIn {
                    kind: req.event_kind.into(),
                    reconnecting: req.reconnecting,
                    ok: req.ok,
                },
                req.now_ms,
            )
            .map_err(|_| ERR_BAD_INPUT)?;
            let phase_label = resolve_phase_label(out.snapshot.phase)
                .map_err(|_| ERR_BAD_INPUT)?
                .to_owned();
            Ok(ResumeStepResp {
                snapshot: out.snapshot.into(),
                waiting_resource: out.waiting_resource.to_owned(),
                phase_label,
                applied: out.applied,
            })
        })),
        _ => None,
    }
}
