// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure Windows unlock policy tables and chips (no filesystem or process IO).

include!("generated/windows_unlock_policy_tables.rs");
use zterm_chip_wrapper::zterm_chips_typed;
use pipeline_runtime::ontology::CompositeChip;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UnlockMessageKind {
    StatusRequest,
    UnlockRequest,
}

#[derive(Debug, Clone, Copy)]
pub struct UnlockMessageRouteRule {
    pub wire_type: &'static str,
    pub kind: UnlockMessageKind,
    pub response_type: &'static str,
}


pub fn resolve_unlock_message_route(msg_type: &str) -> Option<&'static UnlockMessageRouteRule> {
    table_engine::find_rule(UNLOCK_MESSAGE_ROUTE_RULES, |r| r.wire_type == msg_type)
        .ok()
        .flatten()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AutoUnlockDecision {
    Skip,
    Attempt,
}

#[derive(Debug, Clone, Copy)]
pub struct AutoUnlockAttemptRule {
    pub is_windows: Option<bool>,
    pub has_saved_credential: Option<bool>,
    pub auto_unlock_enabled: Option<bool>,
    pub cred_file_exists: Option<bool>,
    pub in_cooldown: Option<bool>,
    pub decision: AutoUnlockDecision,
}


pub fn decide_auto_unlock_attempt(
    is_windows: bool,
    has_saved_credential: bool,
    auto_unlock_enabled: bool,
    cred_file_exists: bool,
    in_cooldown: bool,
) -> AutoUnlockDecision {
    table_engine::decide(
        UNLOCK_AUTO_ATTEMPT_RULES,
        table_engine::Mode::Ordered,
        |r| {
            r.is_windows.is_none_or(|v| v == is_windows)
                && r.has_saved_credential.is_none_or(|v| v == has_saved_credential)
                && r.auto_unlock_enabled.is_none_or(|v| v == auto_unlock_enabled)
                && r.cred_file_exists.is_none_or(|v| v == cred_file_exists)
                && r.in_cooldown.is_none_or(|v| v == in_cooldown)
        },
        |r| Ok(r.decision),
    )
    .map(|plan| plan[0])
    .unwrap_or(AutoUnlockDecision::Skip)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CredentialPersistMode {
    OnceOnly,
    PersistentManual,
    PersistentWithAutologon,
}

#[derive(Debug, Clone, Copy)]
pub struct CredentialPersistRule {
    pub remember: bool,
    pub auto_unlock: Option<bool>,
    pub mode: CredentialPersistMode,
    pub use_once_file: bool,
    pub enable_autologon: bool,
}


#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UnlockRequestAction {
    ClearSaved,
    RejectUnsupportedPlatform,
    RejectEmptyPassword,
    RejectMissingCredential,
    EncryptAndUnlock,
    UnlockWithSaved,
}

#[derive(Debug, Clone, Copy)]
pub struct UnlockRequestDecisionRule {
    pub clear_saved: Option<bool>,
    pub is_windows: Option<bool>,
    pub has_password: Option<bool>,
    pub password_non_empty: Option<bool>,
    pub has_saved_credential: Option<bool>,
    pub cred_file_exists: Option<bool>,
    pub action: UnlockRequestAction,
}


#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UnlockOutcomeKind {
    AlreadyUnlocked,
    UnlockedAfterTrigger,
    HelperStartFailed,
    DesktopTimeout,
}

#[derive(Debug, Clone, Copy)]
pub struct UnlockOutcomeMessageRule {
    pub outcome: UnlockOutcomeKind,
    pub auto_unlock_enabled: Option<bool>,
    pub ok: bool,
    pub unlocked: bool,
    pub message: &'static str,
}


pub fn resolve_unlock_outcome_message(
    outcome: UnlockOutcomeKind,
    auto_unlock_enabled: bool,
) -> UnlockOutcomeMessageRule {
    table_engine::decide(
        UNLOCK_OUTCOME_MESSAGE_RULES,
        table_engine::Mode::Ordered,
        |r| {
            r.outcome == outcome
                && r.auto_unlock_enabled.is_none_or(|v| v == auto_unlock_enabled)
        },
        |r| Ok(*r),
    )
    .map(|plan| plan[0])
    .unwrap_or(UNLOCK_OUTCOME_MESSAGE_RULES[UNLOCK_OUTCOME_MESSAGE_RULES.len() - 1])
}

#[derive(Debug, Clone, Copy)]
pub struct UnlockPolicyTable {
    pub request_rules: &'static [UnlockRequestDecisionRule],
    pub persist_rules: &'static [CredentialPersistRule],
    pub default_remember: bool,
    pub default_auto_unlock: bool,
    pub cooldown_secs: u64,
    pub desktop_wait_secs: u64,
}

pub const DEFAULT_UNLOCK_POLICY_TABLE: UnlockPolicyTable = UnlockPolicyTable {
    request_rules: UNLOCK_REQUEST_DECISION_RULES,
    persist_rules: UNLOCK_CREDENTIAL_PERSIST_RULES,
    default_remember: true,
    default_auto_unlock: true,
    cooldown_secs: 30,
    desktop_wait_secs: 15,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UnlockRequestFacts {
    pub clear_saved: bool,
    pub is_windows: bool,
    pub has_password: bool,
    pub password_non_empty: bool,
    pub has_saved_credential: bool,
    pub cred_file_exists: bool,
    pub remember_opt: Option<bool>,
    pub auto_unlock_opt: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ClassifiedUnlockFacts {
    pub raw: UnlockRequestFacts,
    pub remember: bool,
    pub auto_unlock: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UnlockRequestPlan {
    pub action: UnlockRequestAction,
    pub persist_mode: CredentialPersistMode,
    pub remember: bool,
    pub auto_unlock: bool,
    pub use_once_file: bool,
    pub enable_autologon: bool,
}

fn chip_classify_unlock_request(
    cold: &UnlockPolicyTable,
    facts: UnlockRequestFacts,
) -> Result<ClassifiedUnlockFacts, String> {
    let remember = facts.remember_opt.unwrap_or(cold.default_remember);
    let auto_unlock = [false, facts.auto_unlock_opt.unwrap_or(cold.default_auto_unlock)][remember as usize];
    Ok(ClassifiedUnlockFacts {
        raw: facts,
        remember,
        auto_unlock,
    })
}

fn chip_decide_unlock_action(
    cold: &UnlockPolicyTable,
    classified: ClassifiedUnlockFacts,
) -> Result<UnlockRequestPlan, String> {
    let f = classified.raw;
    let action_plan = table_engine::decide(
        cold.request_rules,
        table_engine::Mode::Ordered,
        |r| {
            r.clear_saved.is_none_or(|v| v == f.clear_saved)
                && r.is_windows.is_none_or(|v| v == f.is_windows)
                && r.has_password.is_none_or(|v| v == f.has_password)
                && r.password_non_empty.is_none_or(|v| v == f.password_non_empty)
                && r.has_saved_credential.is_none_or(|v| v == f.has_saved_credential)
                && r.cred_file_exists.is_none_or(|v| v == f.cred_file_exists)
        },
        |r| Ok(r.action),
    )
    .map_err(str::to_string)?;
    let persist_plan = table_engine::decide(
        cold.persist_rules,
        table_engine::Mode::Ordered,
        |r| {
            r.remember == classified.remember
                && r.auto_unlock.is_none_or(|v| v == classified.auto_unlock)
        },
        |r| Ok((r.mode, r.use_once_file, r.enable_autologon)),
    )
    .map_err(str::to_string)?;
    let (persist_mode, use_once_file, enable_autologon) = persist_plan[0];
    Ok(UnlockRequestPlan {
        action: action_plan[0],
        persist_mode,
        remember: classified.remember,
        auto_unlock: classified.auto_unlock,
        use_once_file,
        enable_autologon,
    })
}

zterm_chips_typed!(
    pub evaluate_unlock_request_pipeline,
    CompositeChip<UnlockPolicyTable, UnlockRequestFacts, UnlockRequestPlan>,
    pre {
use pipeline_runtime::ontology::{Chip, Effect, StaticChain};
    },
    StaticChain::bind_chips(
        "daemon.unlock.evaluate_request",
        "request_facts",
        "unlock_plan",
        [
            Chip::new(
                "classify_unlock_request",
                "request_facts",
                "classified_facts",
                Effect::Pure,
                chip_classify_unlock_request,
            ),
            Chip::new(
                "decide_unlock_action",
                "classified_facts",
                "unlock_plan",
                Effect::Pure,
                chip_decide_unlock_action,
            ),
        ],
    )
);

pub(crate) fn evaluate_unlock_request_inspection() -> pipeline_runtime::ontology::Inspection {
    evaluate_unlock_request_pipeline().inspect()
}
