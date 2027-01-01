//! Pure native WebRTC / ICE transport executor shell (`zterm-v3-exec-webrtc`).
//!
//! Acts strictly as an Imperative Shell / dumb PEP around OS sockets and peer channels:
//! - Credential domain isolation (`signalToken` valid only when `signalUrlFromRelay` is true,
//!   strictly isolated from daemon `authToken`) delegates to `zterm_v3_l1_transport_mux`.
//! - 128 KiB / 64 KiB send-flow hysteresis delegates to `eval_transport_send_flow`; OPEN
//!   congestion pauses the sender only and never triggers transport reconnect.
//! - ICE candidate tier preference (`LAN -> UDP direct -> rtc-direct -> Tailscale -> rtc-relay`)
//!   and generation-fenced lifecycle transitions delegate to `zterm_v3_l1_transport_mux` /
//!   `zterm_v3_l2`.

use pipeline_runtime::operators::{range::RangeU32, timer::CircuitBreakerState};
use serde::{Deserialize, Serialize};
use thiserror::Error;
use zterm_v3_l0::{FlowSampleIn, RouteCandidateIn};
use zterm_v3_l1_transport_mux::{
    check_credential_domain_isolation, classify_transport_error, eval_transport_send_flow,
    select_best_ice_route, step_transport_lifecycle, CredentialCheckIn, CredentialCheckOut,
    CredentialDomain, CredentialTargetSurface, IceRouteSelectionOut, TransportErrorClassIn,
    TransportErrorClassOut, TransportEvent, TransportLifecycleIn, TransportLifecycleOut,
    TransportSendFlowOut, TransportState,
};
use zterm_v3_l2::{
    run_transport_mux_circuit, TransportMuxCircuitOut, TransportMuxCircuitPolicy,
    TransportMuxRequest,
};

#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum WebRtcExecError {
    #[error("transport policy rejected: {0}")]
    PolicyRejected(&'static str),
    #[error("transport circuit rejected: {0}")]
    CircuitRejected(String),
    #[error("credential domain violation for scope '{scope}'")]
    CredentialDomainDenied { scope: String },
}

/// Snapshot of the peer transport shell's physical lifecycle state.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct PeerTransportSnapshot {
    pub active_generation: u64,
    pub sender_paused: bool,
    pub reconnect_issued: bool,
}

/// Dumb PEP shell owning physical WebRTC generation tracking and delegating every
/// policy decision to `zterm-v3-l1-transport-mux` and `zterm-v3-l2`.
pub struct WebRtcPeerShell {
    policy: TransportMuxCircuitPolicy,
    state: TransportState,
    active_generation: u64,
    granted_at_ms: u64,
    last_beat_ms: u64,
    sender_paused: bool,
}

impl WebRtcPeerShell {
    pub fn new(initial_generation: u64, now_mono_ms: u64, policy: TransportMuxCircuitPolicy) -> Self {
        Self {
            policy,
            state: TransportState::Disconnected,
            active_generation: initial_generation,
            granted_at_ms: now_mono_ms,
            last_beat_ms: now_mono_ms,
            sender_paused: false,
        }
    }

    pub fn state(&self) -> TransportState {
        self.state
    }

    pub fn snapshot(&self) -> PeerTransportSnapshot {
        PeerTransportSnapshot {
            active_generation: self.active_generation,
            sender_paused: self.sender_paused,
            reconnect_issued: self.state == TransportState::Connecting,
        }
    }

    pub fn verify_signaling_credential(
        &self,
        domain: CredentialDomain,
        target_surface: CredentialTargetSurface,
        signal_url_from_relay: bool,
        scope_path: &str,
        endpoint: &str,
        ttl_token: &str,
    ) -> Result<CredentialCheckOut, WebRtcExecError> {
        let out = check_credential_domain_isolation(
            &zterm_v3_l1_transport_mux::DEFAULT_CREDENTIAL_ISOLATION_POLICY,
            &zterm_v3_l1_transport_mux::DEFAULT_CREDENTIAL_SCOPE_POLICY,
            CredentialCheckIn {
                domain,
                target_surface,
                signal_url_from_relay,
                scope_path,
                endpoint,
                ttl_token,
            },
        )
        .map_err(WebRtcExecError::PolicyRejected)?;
        if !out.admitted {
            return Err(WebRtcExecError::CredentialDomainDenied {
                scope: scope_path.to_owned(),
            });
        }
        Ok(out)
    }

    pub fn on_send_queue_sample(
        &mut self,
        queued_bytes: u64,
        elapsed_ms: u64,
        available_tokens: u64,
        inflight_units: u32,
        ack_advance_units: u32,
    ) -> Result<TransportSendFlowOut, WebRtcExecError> {
        let flow = eval_transport_send_flow(
            &self.policy.flow,
            &self.policy.congestion_actions,
            FlowSampleIn {
                queued_bytes,
                elapsed_ms,
                available_tokens,
                request_cost: 1,
                inflight_units,
                ack_advance_units,
                currently_paused: self.sender_paused,
            },
        )
        .map_err(WebRtcExecError::PolicyRejected)?;
        self.sender_paused = flow.gate.paused;
        Ok(flow)
    }

    pub fn classify_signal_error(
        &self,
        is_transport_closed: bool,
        is_channel_closed: bool,
        open_congestion: bool,
    ) -> Result<TransportErrorClassOut, WebRtcExecError> {
        classify_transport_error(
            &zterm_v3_l1_transport_mux::DEFAULT_ERROR_DISPOSITION_POLICY,
            TransportErrorClassIn {
                is_transport_closed,
                is_channel_closed,
                open_congestion,
                transport_generation: self.active_generation,
            },
        )
        .map_err(WebRtcExecError::PolicyRejected)
    }

    pub fn on_transport_event(
        &mut self,
        event: TransportEvent,
        caller_generation: u64,
        now_mono_ms: u64,
        miss_streak: u8,
    ) -> Result<TransportLifecycleOut, WebRtcExecError> {
        let out = step_transport_lifecycle(
            &self.policy.lease,
            &self.policy.fsm,
            TransportLifecycleIn {
                current_state: self.state,
                event,
                now_mono_ms,
                granted_at_ms: self.granted_at_ms,
                last_beat_ms: self.last_beat_ms,
                active_generation: self.active_generation,
                caller_generation,
                miss_streak,
                active: true,
            },
        )
        .map_err(WebRtcExecError::PolicyRejected)?;
        if out.applied {
            self.state = out.next_state;
            self.last_beat_ms = now_mono_ms;
        }
        Ok(out)
    }

    pub fn choose_ice_candidate(
        &self,
        endpoint_url: &str,
        candidates: &[RouteCandidateIn],
    ) -> Result<IceRouteSelectionOut, WebRtcExecError> {
        select_best_ice_route(
            &self.policy.ice_score,
            &self.policy.ice_scope,
            endpoint_url,
            candidates,
        )
        .map_err(WebRtcExecError::PolicyRejected)
    }

    pub fn admit_wire_packet(
        &self,
        frame: &[u8],
        version_text: &str,
        endpoint_url: &str,
        candidates: &[RouteCandidateIn],
        acked_segments: &[RangeU32],
        seen_ring: &[Option<u64>],
        breaker_state: CircuitBreakerState,
        queued_bytes: u64,
        now_mono_ms: u64,
        key_hash: u64,
        event: TransportEvent,
    ) -> Result<TransportMuxCircuitOut, WebRtcExecError> {
        let req = TransportMuxRequest {
            frame,
            version_text,
            endpoint_url,
            candidates,
            acked_segments,
            seen_ring,
            breaker_state,
            queued_bytes,
            now_mono_ms,
            active_generation: self.active_generation,
            caller_generation: self.active_generation,
            key_hash,
            current_state: self.state,
            event,
            attempt: 1,
            currently_paused: self.sender_paused,
        };
        run_transport_mux_circuit(&self.policy, &req).map_err(WebRtcExecError::CircuitRejected)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pipeline_runtime::operators::timer::CircuitState;
    use zterm_v3_l1_transport_mux::{
        ErrorDisposition, FlowAction, IceTier, TRANSPORT_HIGH_WATERMARK_BYTES,
        TRANSPORT_LOW_WATERMARK_BYTES,
    };
    use zterm_v3_protocol::TerminalErrorCode;

    #[test]
    fn open_congestion_pauses_sender_without_reconnect() {
        let mut shell = WebRtcPeerShell::new(3, 1_000, TransportMuxCircuitPolicy::default());
        shell
            .on_transport_event(TransportEvent::DialRequested, 3, 1_100, 0)
            .unwrap();
        shell
            .on_transport_event(TransportEvent::MuxAccepted, 3, 1_200, 0)
            .unwrap();
        assert_eq!(shell.state(), TransportState::Open);

        let high = shell
            .on_send_queue_sample(TRANSPORT_HIGH_WATERMARK_BYTES, 50, 16, 2, 0)
            .unwrap();
        assert_eq!(high.action, FlowAction::PauseSenderOnly);
        assert!(!high.triggers_reconnect);
        assert!(shell.snapshot().sender_paused);

        let err_class = shell.classify_signal_error(false, false, true).unwrap();
        assert_eq!(err_class.disposition, ErrorDisposition::KeepTransportAlive);
        assert!(!err_class.should_reconnect);

        let stale = shell
            .on_transport_event(TransportEvent::TransportLost, 2, 1_300, 0)
            .unwrap();
        assert!(stale.stale_fenced && !stale.applied);
        assert_eq!(shell.state(), TransportState::Open);

        let low = shell
            .on_send_queue_sample(TRANSPORT_LOW_WATERMARK_BYTES - 1, 50, 16, 0, 2)
            .unwrap();
        assert_eq!(low.action, FlowAction::SendNow);
        assert!(!shell.snapshot().sender_paused);
    }

    #[test]
    fn enforces_credential_domain_isolation_and_ice_tier_preference() {
        let shell = WebRtcPeerShell::new(1, 0, TransportMuxCircuitPolicy::default());

        let leaked = shell.verify_signaling_credential(
            CredentialDomain::RelaySignalToken,
            CredentialTargetSurface::DaemonRpc,
            true,
            "daemon/rpc",
            "100.77.11.8:8443",
            "30",
        );
        assert!(matches!(
            leaked,
            Err(WebRtcExecError::CredentialDomainDenied { .. })
        ));

        let unverified = shell.verify_signaling_credential(
            CredentialDomain::RelaySignalToken,
            CredentialTargetSurface::RelaySignaling,
            false,
            "relay/signal",
            "100.77.11.8:8443",
            "30",
        );
        assert!(unverified.is_err());

        let ok = shell
            .verify_signaling_credential(
                CredentialDomain::RelaySignalToken,
                CredentialTargetSurface::RelaySignaling,
                true,
                "relay/signal",
                "100.77.11.8:8443",
                "30",
            )
            .unwrap();
        assert!(ok.admitted);

        let err_chan = shell.classify_signal_error(false, true, false).unwrap();
        assert_eq!(err_chan.error_code, Some(TerminalErrorCode::TerminalChannelClosed));
        assert!(err_chan.close_channel_only && !err_chan.should_reconnect);

        let candidates = [
            RouteCandidateIn {
                prev_cost: Some(90),
                sample_cost: 90,
                weight_score: 10,
                candidate_id: 9,
                tier_order: 5,
                enabled: true,
            },
            RouteCandidateIn {
                prev_cost: Some(12),
                sample_cost: 12,
                weight_score: 40,
                candidate_id: 1,
                tier_order: 1,
                enabled: true,
            },
        ];
        let best = shell
            .choose_ice_candidate("ice://100.64.0.2:443", &candidates)
            .unwrap();
        assert_eq!(best.selected_tier, Some(IceTier::Lan));

        let admitted = shell
            .admit_wire_packet(
                b"ZTV3mux-channel-message",
                "v3.0.0",
                "ice://100.64.0.2:443",
                &candidates,
                &[RangeU32::new(0, 4)],
                &[None; 4],
                CircuitBreakerState {
                    phase: CircuitState::Closed,
                    failure_streak: 0,
                    success_streak: 0,
                    opened_at_ms: None,
                },
                0,
                100,
                77,
                TransportEvent::DialRequested,
            )
            .unwrap();
        assert_eq!(admitted.selected_tier, Some(IceTier::Lan));
        assert!(!admitted.triggers_reconnect);
    }
}
