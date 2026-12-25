// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure stream-intent recovery and re-entry decision table (`window.stream_recovery`).
//!
//! Migrated from `packages/shared/src/fsm/stream-recovery-table.ts`.
//! Zero IO: fact encoding and ordered decision-table evaluation evaluate through
//! `pipeline_runtime` cold tables and chips exported via `network_wasm`.

use zterm_chip_wrapper::zterm_chips_typed;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{logic, lut};
use serde::{Deserialize, Serialize};

const OP_DELETE_LAYOUT: u8 = 1;
const OP_LOAD_LAYOUT: u8 = 2;
const OP_OPEN_SAVED_APP: u8 = 4;
const OP_RESELECT_SAME_APP: u8 = 8;
const OP_RECOVER_STREAM: u8 = 16;
const OP_RETRY: u8 = 32;
const OP_STREAM_OR_RETRY: u8 =
    OP_OPEN_SAVED_APP | OP_RESELECT_SAME_APP | OP_RECOVER_STREAM | OP_RETRY;
const OP_ACTIVE_REBUILD: u8 = OP_RESELECT_SAME_APP | OP_RECOVER_STREAM | OP_RETRY;

const HOST_ANY: u8 = 3;
const HOST_UNREACHABLE: u8 = 1;
const HOST_REACHABLE: u8 = 2;

const RECOVERY_ANY: u8 = 7;
const RECOVERY_NOT_FAILED: u8 = 3;
const RECOVERY_FAILED: u8 = 4;

const CONNECTION_ANY: u8 = 3;
const CONNECTION_VALID: u8 = 1;
const CONNECTION_INVALID: u8 = 2;

const STREAM_ANY: u8 = 15;
const STREAM_HEALTHY: u8 = 1;
const STREAM_STALLED: u8 = 2;
const STREAM_FAILED_OR_NONE: u8 = 12;

const WINDOW_ANY: u8 = 31;
const WINDOW_EXACT: u8 = 1;
const WINDOW_REBOUND: u8 = 2;
const WINDOW_MINIMIZED: u8 = 4;
const WINDOW_EXITED: u8 = 8;
const WINDOW_MISSING: u8 = 16;

const STREAM_RECOVERY_OP_BITS: &[(&str, u8)] = &[
    ("delete-layout", OP_DELETE_LAYOUT),
    ("load-layout", OP_LOAD_LAYOUT),
    ("open-saved-app", OP_OPEN_SAVED_APP),
    ("reselect-same-app", OP_RESELECT_SAME_APP),
    ("recover-stream", OP_RECOVER_STREAM),
    ("retry", OP_RETRY),
];

const STREAM_RECOVERY_RECOVERY_BITS: &[(&str, u8)] = &[
    ("idle", 1),
    ("in-progress", 2),
    ("failed", RECOVERY_FAILED),
];

const STREAM_RECOVERY_CONNECTION_BITS: &[(&str, u8)] = &[
    ("valid", CONNECTION_VALID),
    ("invalid", CONNECTION_INVALID),
];

const STREAM_RECOVERY_HEALTH_BITS: &[(&str, u8)] = &[
    ("healthy", STREAM_HEALTHY),
    ("stalled-or-muted", STREAM_STALLED),
    ("failed-or-stale", 4),
    ("none", 8),
];

const STREAM_RECOVERY_WINDOW_BITS: &[(&str, u8)] = &[
    ("exact", WINDOW_EXACT),
    ("rebound-by-app", WINDOW_REBOUND),
    ("minimized", WINDOW_MINIMIZED),
    ("app-exited-launchable", WINDOW_EXITED),
    ("missing", WINDOW_MISSING),
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StreamRecoveryRule {
    pub id: &'static str,
    pub action: &'static str,
    pub preserve_persisted_intent: bool,
    pub clear_stale_runtime: bool,
    pub op_mask: u8,
    pub host_reachable_mask: u8,
    pub recovery_state_mask: u8,
    pub connection_state_mask: u8,
    pub stream_health_mask: u8,
    pub window_match_mask: u8,
}

// @table:decisions object=StreamIntentRecovery module=zterm_network
pub const STREAM_RECOVERY_RULES: &[StreamRecoveryRule] = &[
    StreamRecoveryRule {
        id: "explicit-delete-layout",
        action: "delete-persisted-layout",
        preserve_persisted_intent: false,
        clear_stale_runtime: true,
        op_mask: OP_DELETE_LAYOUT,
        host_reachable_mask: HOST_ANY,
        recovery_state_mask: RECOVERY_ANY,
        connection_state_mask: CONNECTION_ANY,
        stream_health_mask: STREAM_ANY,
        window_match_mask: WINDOW_ANY,
    },
    StreamRecoveryRule {
        id: "load-layout-host-unreachable",
        action: "preserve-layout-allow-retry",
        preserve_persisted_intent: true,
        clear_stale_runtime: true,
        op_mask: OP_LOAD_LAYOUT,
        host_reachable_mask: HOST_UNREACHABLE,
        recovery_state_mask: RECOVERY_ANY,
        connection_state_mask: CONNECTION_ANY,
        stream_health_mask: STREAM_ANY,
        window_match_mask: WINDOW_ANY,
    },
    StreamRecoveryRule {
        id: "load-layout-partial-or-ready",
        action: "stream-available-preserve-bindings",
        preserve_persisted_intent: true,
        clear_stale_runtime: true,
        op_mask: OP_LOAD_LAYOUT,
        host_reachable_mask: HOST_REACHABLE,
        recovery_state_mask: RECOVERY_ANY,
        connection_state_mask: CONNECTION_ANY,
        stream_health_mask: STREAM_ANY,
        window_match_mask: WINDOW_ANY,
    },
    StreamRecoveryRule {
        id: "clear-previous-failed-recovery-first",
        action: "clear-failed-recovery-and-retry",
        preserve_persisted_intent: true,
        clear_stale_runtime: true,
        op_mask: OP_STREAM_OR_RETRY,
        host_reachable_mask: HOST_ANY,
        recovery_state_mask: RECOVERY_FAILED,
        connection_state_mask: CONNECTION_ANY,
        stream_health_mask: STREAM_ANY,
        window_match_mask: WINDOW_ANY,
    },
    StreamRecoveryRule {
        id: "reconnect-invalid-host-connection",
        action: "reconnect-host-then-restore",
        preserve_persisted_intent: true,
        clear_stale_runtime: true,
        op_mask: OP_STREAM_OR_RETRY,
        host_reachable_mask: HOST_ANY,
        recovery_state_mask: RECOVERY_NOT_FAILED,
        connection_state_mask: CONNECTION_INVALID,
        stream_health_mask: STREAM_ANY,
        window_match_mask: WINDOW_ANY,
    },
    StreamRecoveryRule {
        id: "focus-healthy-existing-stream",
        action: "focus-existing",
        preserve_persisted_intent: true,
        clear_stale_runtime: false,
        op_mask: OP_ACTIVE_REBUILD,
        host_reachable_mask: HOST_ANY,
        recovery_state_mask: RECOVERY_NOT_FAILED,
        connection_state_mask: CONNECTION_VALID,
        stream_health_mask: STREAM_HEALTHY,
        window_match_mask: WINDOW_ANY,
    },
    StreamRecoveryRule {
        id: "probe-or-rebuild-stalled-or-muted-stream",
        action: "probe-keyframe-or-rebuild-receiver",
        preserve_persisted_intent: true,
        clear_stale_runtime: false,
        op_mask: OP_ACTIVE_REBUILD,
        host_reachable_mask: HOST_ANY,
        recovery_state_mask: RECOVERY_NOT_FAILED,
        connection_state_mask: CONNECTION_VALID,
        stream_health_mask: STREAM_STALLED,
        window_match_mask: WINDOW_ANY,
    },
    StreamRecoveryRule {
        id: "release-and-restart-failed-or-absent-stream",
        action: "release-and-restart",
        preserve_persisted_intent: true,
        clear_stale_runtime: true,
        op_mask: OP_ACTIVE_REBUILD,
        host_reachable_mask: HOST_ANY,
        recovery_state_mask: RECOVERY_NOT_FAILED,
        connection_state_mask: CONNECTION_VALID,
        stream_health_mask: STREAM_FAILED_OR_NONE,
        window_match_mask: WINDOW_ANY,
    },
    StreamRecoveryRule {
        id: "open-saved-app-exact-window",
        action: "use-current-window",
        preserve_persisted_intent: true,
        clear_stale_runtime: true,
        op_mask: OP_OPEN_SAVED_APP,
        host_reachable_mask: HOST_ANY,
        recovery_state_mask: RECOVERY_NOT_FAILED,
        connection_state_mask: CONNECTION_VALID,
        stream_health_mask: STREAM_ANY,
        window_match_mask: WINDOW_EXACT,
    },
    StreamRecoveryRule {
        id: "open-saved-app-rebind-window",
        action: "rebind-window-and-stream",
        preserve_persisted_intent: true,
        clear_stale_runtime: true,
        op_mask: OP_OPEN_SAVED_APP,
        host_reachable_mask: HOST_ANY,
        recovery_state_mask: RECOVERY_NOT_FAILED,
        connection_state_mask: CONNECTION_VALID,
        stream_health_mask: STREAM_ANY,
        window_match_mask: WINDOW_REBOUND,
    },
    StreamRecoveryRule {
        id: "open-saved-app-unminimize-window",
        action: "unminimize-and-stream",
        preserve_persisted_intent: true,
        clear_stale_runtime: true,
        op_mask: OP_OPEN_SAVED_APP,
        host_reachable_mask: HOST_ANY,
        recovery_state_mask: RECOVERY_NOT_FAILED,
        connection_state_mask: CONNECTION_VALID,
        stream_health_mask: STREAM_ANY,
        window_match_mask: WINDOW_MINIMIZED,
    },
    StreamRecoveryRule {
        id: "open-saved-app-launch-exited",
        action: "launch-app-if-supported",
        preserve_persisted_intent: true,
        clear_stale_runtime: true,
        op_mask: OP_OPEN_SAVED_APP,
        host_reachable_mask: HOST_ANY,
        recovery_state_mask: RECOVERY_NOT_FAILED,
        connection_state_mask: CONNECTION_VALID,
        stream_health_mask: STREAM_ANY,
        window_match_mask: WINDOW_EXITED,
    },
    StreamRecoveryRule {
        id: "open-saved-app-missing-window",
        action: "preserve-layout-allow-retry",
        preserve_persisted_intent: true,
        clear_stale_runtime: true,
        op_mask: OP_OPEN_SAVED_APP,
        host_reachable_mask: HOST_ANY,
        recovery_state_mask: RECOVERY_NOT_FAILED,
        connection_state_mask: CONNECTION_VALID,
        stream_health_mask: STREAM_ANY,
        window_match_mask: WINDOW_MISSING,
    },
];

#[derive(Debug, Clone, Copy)]
pub struct StreamRecoveryColdPolicy {
    pub rules: &'static [StreamRecoveryRule],
}

pub const DEFAULT_STREAM_RECOVERY_COLD_POLICY: StreamRecoveryColdPolicy = StreamRecoveryColdPolicy {
    rules: STREAM_RECOVERY_RULES,
};

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamIntentRecoveryFacts {
    pub op: String,
    pub host_reachable: bool,
    #[serde(default)]
    pub layout_partial_missing: bool,
    pub connection_state: String,
    pub recovery_state: String,
    pub stream_health: String,
    pub window_match: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamIntentRecoveryDecision {
    pub id: String,
    pub action: String,
    pub preserve_persisted_intent: bool,
    pub clear_stale_runtime: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StreamRecoveryFactBits {
    pub op: u8,
    pub host_reachable: u8,
    pub recovery_state: u8,
    pub connection_state: u8,
    pub stream_health: u8,
    pub window_match: u8,
}

fn fact_bit(rows: &[(&str, u8)], key: &str) -> Result<u8, String> {
    lut::map_key_or(rows, &key, 0u8).map_err(str::to_string)
}

fn xor_mask(mask: u8, bit: u8) -> bool {
    (mask & bit) != 0
}

fn rule_matches(rule: &StreamRecoveryRule, facts: &StreamRecoveryFactBits) -> bool {
    logic::and4(
        xor_mask(rule.op_mask, facts.op),
        xor_mask(rule.host_reachable_mask, facts.host_reachable),
        xor_mask(rule.recovery_state_mask, facts.recovery_state),
        logic::and3(
            xor_mask(rule.connection_state_mask, facts.connection_state),
            xor_mask(rule.stream_health_mask, facts.stream_health),
            xor_mask(rule.window_match_mask, facts.window_match),
        ),
    )
}

fn chip_prepare_stream_recovery(
    _cold: &StreamRecoveryColdPolicy,
    facts: StreamIntentRecoveryFacts,
) -> Result<StreamRecoveryFactBits, String> {
    Ok(StreamRecoveryFactBits {
        op: fact_bit(STREAM_RECOVERY_OP_BITS, &facts.op)?,
        host_reachable: facts.host_reachable as u8 + 1,
        recovery_state: fact_bit(STREAM_RECOVERY_RECOVERY_BITS, &facts.recovery_state)?,
        connection_state: fact_bit(STREAM_RECOVERY_CONNECTION_BITS, &facts.connection_state)?,
        stream_health: fact_bit(STREAM_RECOVERY_HEALTH_BITS, &facts.stream_health)?,
        window_match: fact_bit(STREAM_RECOVERY_WINDOW_BITS, &facts.window_match)?,
    })
}

fn chip_decide_stream_recovery(
    cold: &StreamRecoveryColdPolicy,
    facts: StreamRecoveryFactBits,
) -> Result<StreamIntentRecoveryDecision, String> {
    lut::pla_unique(
        cold.rules,
        |rule| rule_matches(rule, &facts),
        |rule| {
            Ok(StreamIntentRecoveryDecision {
                id: rule.id.to_string(),
                action: rule.action.to_string(),
                preserve_persisted_intent: rule.preserve_persisted_intent,
                clear_stale_runtime: rule.clear_stale_runtime,
            })
        },
    )
    .map_err(str::to_string)
}

zterm_chips_typed!(
    pub stream_recovery_chips,
    CompositeChip< StreamRecoveryColdPolicy, StreamIntentRecoveryFacts, StreamIntentRecoveryDecision, >,
    StaticChain::bind_chips(
        "window.stream_recovery",
        "stream_recovery_request",
        "stream_recovery_decision",
        [
            Chip::new(
                "prepare_stream_recovery_facts",
                "stream_recovery_request",
                "stream_recovery_fact_bits",
                Effect::Pure,
                chip_prepare_stream_recovery,
            ),
            Chip::new(
                "decide_stream_recovery",
                "stream_recovery_fact_bits",
                "stream_recovery_decision",
                Effect::Pure,
                chip_decide_stream_recovery,
            ),
        ],
    )
);

#[cfg(test)]
mod tests {
    use super::*;

    fn base() -> StreamIntentRecoveryFacts {
        StreamIntentRecoveryFacts {
            op: "reselect-same-app".to_string(),
            host_reachable: true,
            layout_partial_missing: false,
            connection_state: "valid".to_string(),
            recovery_state: "idle".to_string(),
            stream_health: "healthy".to_string(),
            window_match: "exact".to_string(),
        }
    }

    #[test]
    fn selects_canonical_action_and_preserves_intent() {
        let healthy = stream_recovery_chips()
            .run(&DEFAULT_STREAM_RECOVERY_COLD_POLICY, base())
            .unwrap();
        assert_eq!(healthy.id, "focus-healthy-existing-stream");
        assert!(healthy.preserve_persisted_intent);

        let mut failed = base();
        failed.op = "retry".to_string();
        failed.recovery_state = "failed".to_string();
        let decision = stream_recovery_chips()
            .run(&DEFAULT_STREAM_RECOVERY_COLD_POLICY, failed)
            .unwrap();
        assert_eq!(decision.action, "clear-failed-recovery-and-retry");

        let mut deleted = base();
        deleted.op = "delete-layout".to_string();
        let decision = stream_recovery_chips()
            .run(&DEFAULT_STREAM_RECOVERY_COLD_POLICY, deleted)
            .unwrap();
        assert!(!decision.preserve_persisted_intent);
        assert_eq!(decision.action, "delete-persisted-layout");
    }
}
