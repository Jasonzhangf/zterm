// @chip:circuit-pure
//! Pure Android single-writer input lease arbitration policy (no IO).
//!
//! Enforces `Lease & Fencing Token` semantics across human controllers,
//! `remote-cu-*` agents, explicit takeover, and local physical pause.

use pipeline_runtime::operators::logic;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum InputLeaseDecision {
    Grant,
    Renew,
    Takeover,
    Reject,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum InputLeaseRejectReason {
    None,
    InvalidHolder,
    LocalPauseActive,
    HeldByOther,
    StaleFencingToken,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InputLeaseFacts<'a> {
    pub current_holder: Option<&'a str>,
    pub incoming_holder: &'a str,
    pub fencing_token: u64,
    pub incoming_token: u64,
    pub lease_expired: bool,
    pub takeover_requested: bool,
    pub local_pause_active: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InputLeaseResult {
    pub decision: InputLeaseDecision,
    pub reject_reason: InputLeaseRejectReason,
    pub next_fencing_token: u64,
    pub advance_token: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct InputLeaseRule {
    pub incoming_holder_valid: Option<bool>,
    pub local_pause_active: Option<bool>,
    pub has_active_holder: Option<bool>,
    pub same_holder: Option<bool>,
    pub token_matches_current: Option<bool>,
    pub takeover_requested: Option<bool>,
    pub decision: InputLeaseDecision,
    pub reject_reason: InputLeaseRejectReason,
    pub advance_token: bool,
}

// @table:decisions id=daemon_lite.android_input_lease_rules object=AndroidInputLeasePolicy module=daemon_lite
pub const ANDROID_INPUT_LEASE_RULES: &[InputLeaseRule] = &[
    InputLeaseRule {
        incoming_holder_valid: Some(false),
        local_pause_active: None,
        has_active_holder: None,
        same_holder: None,
        token_matches_current: None,
        takeover_requested: None,
        decision: InputLeaseDecision::Reject,
        reject_reason: InputLeaseRejectReason::InvalidHolder,
        advance_token: false,
    },
    InputLeaseRule {
        incoming_holder_valid: Some(true),
        local_pause_active: Some(true),
        has_active_holder: None,
        same_holder: None,
        token_matches_current: None,
        takeover_requested: None,
        decision: InputLeaseDecision::Reject,
        reject_reason: InputLeaseRejectReason::LocalPauseActive,
        advance_token: false,
    },
    InputLeaseRule {
        incoming_holder_valid: Some(true),
        local_pause_active: Some(false),
        has_active_holder: Some(false),
        same_holder: None,
        token_matches_current: None,
        takeover_requested: None,
        decision: InputLeaseDecision::Grant,
        reject_reason: InputLeaseRejectReason::None,
        advance_token: true,
    },
    InputLeaseRule {
        incoming_holder_valid: Some(true),
        local_pause_active: Some(false),
        has_active_holder: Some(true),
        same_holder: Some(true),
        token_matches_current: Some(true),
        takeover_requested: None,
        decision: InputLeaseDecision::Renew,
        reject_reason: InputLeaseRejectReason::None,
        advance_token: false,
    },
    InputLeaseRule {
        incoming_holder_valid: Some(true),
        local_pause_active: Some(false),
        has_active_holder: Some(true),
        same_holder: Some(true),
        token_matches_current: Some(false),
        takeover_requested: None,
        decision: InputLeaseDecision::Reject,
        reject_reason: InputLeaseRejectReason::StaleFencingToken,
        advance_token: false,
    },
    InputLeaseRule {
        incoming_holder_valid: Some(true),
        local_pause_active: Some(false),
        has_active_holder: Some(true),
        same_holder: Some(false),
        token_matches_current: None,
        takeover_requested: Some(true),
        decision: InputLeaseDecision::Takeover,
        reject_reason: InputLeaseRejectReason::None,
        advance_token: true,
    },
    InputLeaseRule {
        incoming_holder_valid: Some(true),
        local_pause_active: Some(false),
        has_active_holder: Some(true),
        same_holder: Some(false),
        token_matches_current: None,
        takeover_requested: Some(false),
        decision: InputLeaseDecision::Reject,
        reject_reason: InputLeaseRejectReason::HeldByOther,
        advance_token: false,
    },
];

#[derive(Debug, Clone, Copy)]
pub struct AndroidInputLeasePolicyTable {
    pub rules: &'static [InputLeaseRule],
}

pub const DEFAULT_ANDROID_INPUT_LEASE_POLICY: AndroidInputLeasePolicyTable =
    AndroidInputLeasePolicyTable {
        rules: ANDROID_INPUT_LEASE_RULES,
    };

pub fn decide_input_lease_with_table(
    table: &AndroidInputLeasePolicyTable,
    facts: InputLeaseFacts<'_>,
) -> InputLeaseResult {
    let incoming_trimmed = facts.incoming_holder.trim();
    let incoming_holder_valid = !incoming_trimmed.is_empty();
    let active_holder = facts
        .current_holder
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let has_active_holder = logic::and(active_holder.is_some(), !facts.lease_expired);
    let same_holder = active_holder.is_some_and(|h| h == incoming_trimmed);
    let token_matches_current = facts.incoming_token == facts.fencing_token;

    let fallback = InputLeaseResult {
        decision: InputLeaseDecision::Reject,
        reject_reason: InputLeaseRejectReason::HeldByOther,
        next_fencing_token: facts.fencing_token,
        advance_token: false,
    };
    table_engine::decide(
        table.rules,
        table_engine::Mode::Ordered,
        |r| {
            r.incoming_holder_valid
                .is_none_or(|v| v == incoming_holder_valid)
                && r.local_pause_active
                    .is_none_or(|v| v == facts.local_pause_active)
                && r.has_active_holder.is_none_or(|v| v == has_active_holder)
                && r.same_holder.is_none_or(|v| v == same_holder)
                && r.token_matches_current
                    .is_none_or(|v| v == token_matches_current)
                && r.takeover_requested
                    .is_none_or(|v| v == facts.takeover_requested)
        },
        |r| {
            let next_fencing_token =
                [facts.fencing_token, facts.fencing_token.saturating_add(1)]
                    [usize::from(r.advance_token)];
            Ok(InputLeaseResult {
                decision: r.decision,
                reject_reason: r.reject_reason,
                next_fencing_token,
                advance_token: r.advance_token,
            })
        },
    )
    .ok()
    .and_then(|plan| plan.into_iter().next())
    .unwrap_or(fallback)
}

pub fn decide_input_lease(facts: InputLeaseFacts<'_>) -> InputLeaseResult {
    decide_input_lease_with_table(&DEFAULT_ANDROID_INPUT_LEASE_POLICY, facts)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arbitrates_grant_renew_stale_takeover_and_local_pause() {
        let granted = decide_input_lease(InputLeaseFacts {
            current_holder: None,
            incoming_holder: "mac-ctrl-1",
            fencing_token: 4,
            incoming_token: 0,
            lease_expired: false,
            takeover_requested: false,
            local_pause_active: false,
        });
        assert_eq!(granted.decision, InputLeaseDecision::Grant);
        assert_eq!(granted.next_fencing_token, 5);
        assert!(granted.advance_token);

        let expired_grant = decide_input_lease(InputLeaseFacts {
            current_holder: Some("old-ctrl"),
            incoming_holder: "agent-cu-1",
            fencing_token: 5,
            incoming_token: 0,
            lease_expired: true,
            takeover_requested: false,
            local_pause_active: false,
        });
        assert_eq!(expired_grant.decision, InputLeaseDecision::Grant);
        assert_eq!(expired_grant.next_fencing_token, 6);

        let renewed = decide_input_lease(InputLeaseFacts {
            current_holder: Some("mac-ctrl-1"),
            incoming_holder: "mac-ctrl-1",
            fencing_token: 5,
            incoming_token: 5,
            lease_expired: false,
            takeover_requested: false,
            local_pause_active: false,
        });
        assert_eq!(renewed.decision, InputLeaseDecision::Renew);
        assert_eq!(renewed.next_fencing_token, 5);
        assert!(!renewed.advance_token);

        let stale = decide_input_lease(InputLeaseFacts {
            current_holder: Some("mac-ctrl-1"),
            incoming_holder: "mac-ctrl-1",
            fencing_token: 5,
            incoming_token: 4,
            lease_expired: false,
            takeover_requested: false,
            local_pause_active: false,
        });
        assert_eq!(stale.decision, InputLeaseDecision::Reject);
        assert_eq!(stale.reject_reason, InputLeaseRejectReason::StaleFencingToken);
        assert_eq!(stale.next_fencing_token, 5);

        let blocked_other = decide_input_lease(InputLeaseFacts {
            current_holder: Some("mac-ctrl-1"),
            incoming_holder: "agent-cu-1",
            fencing_token: 5,
            incoming_token: 5,
            lease_expired: false,
            takeover_requested: false,
            local_pause_active: false,
        });
        assert_eq!(blocked_other.decision, InputLeaseDecision::Reject);
        assert_eq!(blocked_other.reject_reason, InputLeaseRejectReason::HeldByOther);

        let takeover = decide_input_lease(InputLeaseFacts {
            current_holder: Some("mac-ctrl-1"),
            incoming_holder: "agent-cu-1",
            fencing_token: 5,
            incoming_token: 0,
            lease_expired: false,
            takeover_requested: true,
            local_pause_active: false,
        });
        assert_eq!(takeover.decision, InputLeaseDecision::Takeover);
        assert_eq!(takeover.next_fencing_token, 6);

        let paused = decide_input_lease(InputLeaseFacts {
            current_holder: Some("mac-ctrl-1"),
            incoming_holder: "mac-ctrl-1",
            fencing_token: 5,
            incoming_token: 5,
            lease_expired: false,
            takeover_requested: true,
            local_pause_active: true,
        });
        assert_eq!(paused.decision, InputLeaseDecision::Reject);
        assert_eq!(paused.reject_reason, InputLeaseRejectReason::LocalPauseActive);

        let invalid = decide_input_lease(InputLeaseFacts {
            current_holder: None,
            incoming_holder: "   ",
            fencing_token: 1,
            incoming_token: 0,
            lease_expired: false,
            takeover_requested: false,
            local_pause_active: false,
        });
        assert_eq!(invalid.decision, InputLeaseDecision::Reject);
        assert_eq!(invalid.reject_reason, InputLeaseRejectReason::InvalidHolder);
    }

    #[test]
    fn table_swap_disables_takeover_without_code_changes() {
        const NO_TAKEOVER_RULES: &[InputLeaseRule] = &[InputLeaseRule {
            incoming_holder_valid: Some(true),
            local_pause_active: Some(false),
            has_active_holder: Some(true),
            same_holder: Some(false),
            token_matches_current: None,
            takeover_requested: Some(true),
            decision: InputLeaseDecision::Reject,
            reject_reason: InputLeaseRejectReason::HeldByOther,
            advance_token: false,
        }];
        let swapped = AndroidInputLeasePolicyTable {
            rules: NO_TAKEOVER_RULES,
        };
        let facts = InputLeaseFacts {
            current_holder: Some("mac-ctrl-1"),
            incoming_holder: "phone-ctrl-2",
            fencing_token: 10,
            incoming_token: 0,
            lease_expired: false,
            takeover_requested: true,
            local_pause_active: false,
        };
        assert_eq!(decide_input_lease(facts).decision, InputLeaseDecision::Takeover);
        let denied = decide_input_lease_with_table(&swapped, facts);
        assert_eq!(denied.decision, InputLeaseDecision::Reject);
        assert_eq!(denied.next_fencing_token, 10);
    }
}
