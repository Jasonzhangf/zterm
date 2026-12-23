// @chip:circuit-pure
//! Pure policy circuit for WebRTC pump `write_sample` consecutive-timeout handling.
//!
//! When a subscriber stalls and repeatedly hits the 4s `write_sample` timeout,
//! keeping it attached forces repeated encoded-queue overflows and compact IDR
//! requests onto the shared hardware encoder. This table decides when to drop
//! and warn versus closing only the wedged subscriber.

use pipeline_runtime::operators::{cmp, mux};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WriteSampleTimeoutAction {
    Ok,
    DropAndWarn,
    CloseWedgedSubscriber,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WriteSampleTimeoutRule {
    pub id: &'static str,
    pub min_consecutive_timeouts: u32,
    pub action: WriteSampleTimeoutAction,
}

// Ordered from highest threshold down: first matching row wins.
// @table:decisions object=WebRtcPumpWriteTimeoutPolicy module=zterm_webrtc::pump_policy
pub const WRITE_SAMPLE_TIMEOUT_POLICY_RULES: &[WriteSampleTimeoutRule] = &[
    WriteSampleTimeoutRule {
        id: "close-wedged-subscriber-after-4-timeouts",
        min_consecutive_timeouts: 4,
        action: WriteSampleTimeoutAction::CloseWedgedSubscriber,
    },
    WriteSampleTimeoutRule {
        id: "drop-and-warn-on-timeout",
        min_consecutive_timeouts: 1,
        action: WriteSampleTimeoutAction::DropAndWarn,
    },
    WriteSampleTimeoutRule {
        id: "ok-when-zero-timeouts",
        min_consecutive_timeouts: 0,
        action: WriteSampleTimeoutAction::Ok,
    },
];

pub fn decide_write_sample_timeout_with_rules(
    consecutive_timeouts: u32,
    rules: &[WriteSampleTimeoutRule],
) -> WriteSampleTimeoutAction {
    rules
        .iter()
        .find(|rule| cmp::ge(consecutive_timeouts, rule.min_consecutive_timeouts))
        .map(|rule| rule.action)
        .unwrap_or(WriteSampleTimeoutAction::DropAndWarn)
}

pub fn decide_write_sample_timeout(consecutive_timeouts: u32) -> WriteSampleTimeoutAction {
    decide_write_sample_timeout_with_rules(consecutive_timeouts, WRITE_SAMPLE_TIMEOUT_POLICY_RULES)
}

pub fn should_log_write_sample_timeout(consecutive_timeouts: u32) -> bool {
    let first = cmp::eq(consecutive_timeouts, 1u32);
    let every_second = cmp::eq(consecutive_timeouts % 2, 0u32);
    mux::mux2(first, true, every_second)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_table_closes_wedged_subscriber_at_threshold() {
        assert_eq!(decide_write_sample_timeout(0), WriteSampleTimeoutAction::Ok);
        assert_eq!(decide_write_sample_timeout(1), WriteSampleTimeoutAction::DropAndWarn);
        assert_eq!(decide_write_sample_timeout(3), WriteSampleTimeoutAction::DropAndWarn);
        assert_eq!(decide_write_sample_timeout(4), WriteSampleTimeoutAction::CloseWedgedSubscriber);
        assert_eq!(decide_write_sample_timeout(25), WriteSampleTimeoutAction::CloseWedgedSubscriber);
    }

    #[test]
    fn cold_table_swap_changes_close_threshold() {
        let custom_rules = &[
            WriteSampleTimeoutRule {
                id: "custom-close-at-2",
                min_consecutive_timeouts: 2,
                action: WriteSampleTimeoutAction::CloseWedgedSubscriber,
            },
            WriteSampleTimeoutRule {
                id: "custom-warn-at-1",
                min_consecutive_timeouts: 1,
                action: WriteSampleTimeoutAction::DropAndWarn,
            },
            WriteSampleTimeoutRule {
                id: "custom-ok",
                min_consecutive_timeouts: 0,
                action: WriteSampleTimeoutAction::Ok,
            },
        ];
        assert_eq!(
            decide_write_sample_timeout_with_rules(1, custom_rules),
            WriteSampleTimeoutAction::DropAndWarn
        );
        assert_eq!(
            decide_write_sample_timeout_with_rules(2, custom_rules),
            WriteSampleTimeoutAction::CloseWedgedSubscriber
        );
    }
}
