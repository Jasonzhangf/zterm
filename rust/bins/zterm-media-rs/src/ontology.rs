//! Authoritative V1 Media Service Ontology, Scoped Populations, WS Permissions,
//! and Compiled `CompositeChip` (`#[compile_chips(typed)]`) Stream Admission Pipeline (`media.stream.admit`).
//! Typed circuits expand to `#[compile_chips(typed)]` + `StaticChain::bind_chips` via `zterm_chip_wrapper` macros.
include!("../../../crates/zterm-protocol/src/ontology_objects.rs");
include!("generated/ontology_tables.rs");
use appsdk_table_engine as table_engine;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{
    BoundRelation, Chip, CompositeChip, Effect, ObjectRule, Ontology, Ownership, RelationRule,
    StaticChain,
};
use serde_json::{json, Value};
use std::sync::OnceLock;
use zterm_chip_wrapper::zterm_chips_stages;
pub struct WsPermissionRule {
    pub actor: &'static str,
    pub channel: &'static str,
    pub target: &'static str,
    pub effect: &'static str,
    pub guard: fn(&WsUpgradeFacts) -> bool,
}
pub struct WsUpgradeFacts {
    pub has_cross_origin_header: bool,
    pub token_valid: bool,
}
fn same_origin_and_token_valid(facts: &WsUpgradeFacts) -> bool {
    !facts.has_cross_origin_header && facts.token_valid
}
pub fn model() -> Result<&'static Ontology<'static>, &'static str> {
    static MODEL: OnceLock<Result<Ontology<'static>, &'static str>> = OnceLock::new();
    MODEL
        .get_or_init(|| Ontology::load(OBJECTS, RELATIONS))
        .as_ref()
        .map_err(|e| *e)
}
pub struct StreamOntologyBinding {
    pub subscription_population: BoundRelation<'static>,
    #[cfg_attr(not(test), allow(dead_code))]
    pub subscription_ownership: Ownership<'static>,
    #[cfg_attr(not(test), allow(dead_code))]
    pub encoder_population: BoundRelation<'static>,
}
pub fn stream_binding() -> Result<&'static StreamOntologyBinding, &'static str> {
    static BINDING: OnceLock<Result<StreamOntologyBinding, &'static str>> = OnceLock::new();
    BINDING
        .get_or_init(|| {
            let m = model()?;
            let sub_rel = m.relation("HostNode", "owns", "RemoteWindowStream")?;
            let enc_rel = m.relation("HostNode", "owns", "DesktopStage")?;
            Ok(StreamOntologyBinding {
                subscription_population: sub_rel.bind("downward")?,
                subscription_ownership: Ownership::bind(sub_rel.from, sub_rel.rule, sub_rel.to)?,
                encoder_population: enc_rel.bind("downward")?,
            })
        })
        .as_ref()
        .map_err(|e| *e)
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WsAuthError {
    ForbiddenOrigin,
    UnauthorizedToken,
}
pub struct WsAuthRule {
    pub has_cross_origin_header: bool,
    pub token_valid: bool,
    pub error: Option<WsAuthError>,
}
pub fn authorize_ws_upgrade(
    has_cross_origin_header: bool,
    token_valid: bool,
) -> Result<(), WsAuthError> {
    WS_UPGRADE_AUTH_RULES
        .iter()
        .find(|row| {
            row.has_cross_origin_header == has_cross_origin_header && row.token_valid == token_valid
        })
        .map(|row| row.error)
        .unwrap_or(Some(WsAuthError::UnauthorizedToken))
        .map_or(Ok(()), Err)
}
#[derive(Debug, Clone, Copy)]
pub struct StreamAdmissionRule {
    pub has_composite_virtual_display: Option<bool>,
    pub requires_window_capture: Option<bool>,
    pub window_capture_available: Option<bool>,
    pub relay_only: Option<bool>,
    pub has_udp_turn: Option<bool>,
    pub rejection: Option<&'static str>,
}
#[derive(Debug, Clone, Copy)]
pub struct StreamAdmissionColdPolicy {
    pub rules: &'static [StreamAdmissionRule],
    pub capacity_exceeded_error: &'static str,
}
pub const DEFAULT_STREAM_ADMISSION_COLD_POLICY: StreamAdmissionColdPolicy =
    StreamAdmissionColdPolicy {
        rules: STREAM_START_ADMISSION_RULES,
        capacity_exceeded_error:
            "CAPACITY:主机串流订阅数量已达上限（上限 32 路），请先关闭闲置串流。",
    };
#[derive(Debug, Clone, Copy)]
pub struct StreamAdmissionInput {
    pub has_composite_virtual_display: bool,
    pub virtual_admission_error: Option<&'static str>,
    pub requires_window_capture: bool,
    pub window_capture_available: bool,
    pub relay_only: bool,
    pub has_udp_turn: bool,
    pub next_subscription_count: usize,
}
#[derive(Debug, Clone, Copy)]
pub struct SourceCheckedStreamFacts {
    pub relay_only: bool,
    pub next_subscription_count: usize,
    pub table_rejection: Option<&'static str>,
}
#[derive(Debug, Clone, Copy)]
pub struct TransportCheckedStreamFacts {
    pub relay_only: bool,
    pub next_subscription_count: usize,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AdmittedStreamReceipt {
    pub relay_only: bool,
    pub next_subscription_count: usize,
}
fn chip_validate_capture_source(
    cold: &StreamAdmissionColdPolicy,
    hot: StreamAdmissionInput,
) -> Result<SourceCheckedStreamFacts, String> {
    let virtual_rejection = hot
        .virtual_admission_error
        .filter(|_| !hot.has_composite_virtual_display)
        .map(|msg| format!("SOURCE:{msg}"));
    let matched = cold
        .rules
        .iter()
        .find(|r| {
            r.has_composite_virtual_display
                .is_none_or(|v| v == hot.has_composite_virtual_display)
                && r.requires_window_capture
                    .is_none_or(|v| v == hot.requires_window_capture)
                && r.window_capture_available
                    .is_none_or(|v| v == hot.window_capture_available)
                && r.relay_only.is_none_or(|v| v == hot.relay_only)
                && r.has_udp_turn.is_none_or(|v| v == hot.has_udp_turn)
        })
        .ok_or_else(|| "SOURCE:串流准入规则未命中。".to_string())?;
    let rejection = matched
        .rejection
        .filter(|rej| rej.starts_with("SOURCE:"))
        .map(str::to_string);
    virtual_rejection
        .or(rejection)
        .map(|reason| Err(reason))
        .unwrap_or(Ok(SourceCheckedStreamFacts {
            relay_only: hot.relay_only,
            next_subscription_count: hot.next_subscription_count,
            table_rejection: matched.rejection,
        }))
}
fn chip_validate_turn_transport(
    _cold: &StreamAdmissionColdPolicy,
    facts: SourceCheckedStreamFacts,
) -> Result<TransportCheckedStreamFacts, String> {
    facts
        .table_rejection
        .map(|reason| Err(reason.to_string()))
        .unwrap_or(Ok(TransportCheckedStreamFacts {
            relay_only: facts.relay_only,
            next_subscription_count: facts.next_subscription_count,
        }))
}
fn chip_enforce_subscription_population(
    cold: &StreamAdmissionColdPolicy,
    facts: TransportCheckedStreamFacts,
) -> Result<AdmittedStreamReceipt, String> {
    let binding = stream_binding().map_err(str::to_string)?;
    binding
        .subscription_population
        .check_count(facts.next_subscription_count)
        .map_err(|_| cold.capacity_exceeded_error.to_string())?;
    Ok(AdmittedStreamReceipt {
        relay_only: facts.relay_only,
        next_subscription_count: facts.next_subscription_count,
    })
}
zterm_chips_stages!(
    stream_admit_pipeline, CompositeChip<StreamAdmissionColdPolicy, StreamAdmissionInput, AdmittedStreamReceipt>,
    chain "media.stream.admit", "request", "admitted",
    [
        ("validate_capture_source", "request", "source_checked", Effect::Pure, chip_validate_capture_source),
        ("validate_turn_transport", "source_checked", "transport_checked", Effect::Pure, chip_validate_turn_transport),
        ("enforce_subscription_population", "transport_checked", "admitted", Effect::Read, chip_enforce_subscription_population),
    ],
);
pub fn admit_stream_start(input: &StreamAdmissionInput) -> Result<AdmittedStreamReceipt, String> {
    stream_admit_pipeline().run(&DEFAULT_STREAM_ADMISSION_COLD_POLICY, *input)
}
pub fn inspect_media_dagpipe() -> Result<Value, String> {
    let _ = stream_binding().map_err(str::to_string)?;
    let mut execution = serde_json::Map::new();
    let mut graphs = Vec::with_capacity(10);
    let admit_insp = stream_admit_pipeline().inspect();
    execution.insert(
        admit_insp.graph.id.clone(),
        serde_json::to_value(&admit_insp.execution).map_err(|e| e.to_string())?,
    );
    graphs.push(serde_json::to_value(&admit_insp.graph).map_err(|e| e.to_string())?);
    for insp in crate::media_chips::inspect_all_media_chips() {
        execution.insert(
            insp.graph.id.clone(),
            serde_json::to_value(&insp.execution).map_err(|e| e.to_string())?,
        );
        graphs.push(serde_json::to_value(&insp.graph).map_err(|e| e.to_string())?);
    }
    let objects: Vec<Value> = OBJECTS
        .iter()
        .map(|o| {
            json!({
                "object": o.object,
                "id_field": o.id_field,
                "authority_store": o.authority_store,
                "derived_views": o.derived_views,
                "owner": o.owner,
                "stateful": o.stateful,
            })
        })
        .collect();
    let relations: Vec<Value> = RELATIONS
        .iter()
        .map(|r| {
            json!({
                "from": r.from,
                "relation": r.relation,
                "to": r.to,
                "cardinality": r.cardinality,
                "direction": r.direction,
            })
        })
        .collect();
    Ok(json!({
        "objects": objects,
        "relations": relations,
        "execution": Value::Object(execution),
        "graphs": graphs,
    }))
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ServerReentryDecision {
    RejectForeignStreamId,
    RejectCandidateSlotCollision,
    ReleaseSameConnAndRestart,
    RejectForeignPendingWorkspace,
    Proceed,
}

#[derive(Debug, Clone, Copy)]
pub struct ServerStreamReentryFacts {
    pub foreign_stream_id_conflict: bool,
    pub foreign_pending_workspace: bool,
    pub touches_workspace_stage: bool,
    pub same_conn_stale_pending_workspace: bool,
    pub same_slot_active_non_pending: bool,
    pub candidate_request: bool,
}

pub struct ServerStreamReentryRule {
    pub when: fn(&ServerStreamReentryFacts) -> bool,
    pub op: ServerReentryDecision,
}


pub fn decide_server_stream_reentry(facts: ServerStreamReentryFacts) -> ServerReentryDecision {
    table_engine::decide(
        SERVER_STREAM_REENTRY_RULES,
        table_engine::Mode::Unique,
        |row| (row.when)(&facts),
        |row| Ok(row.op),
    )
    .expect("complete disjoint ServerStreamReentry rules")[0]
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ServerEncoderReuseDecision {
    CreateFresh,
    EvictStaleAndCreateFresh,
    ReuseExisting,
    CreateDistinctEncoder,
}

#[derive(Debug, Clone, Copy)]
pub struct ServerEncoderReuseFacts {
    pub has_existing_encoder: bool,
    pub subscriber_count_zero: bool,
    pub encoder_wedged: bool,
    pub workspace_matches: bool,
    pub route_compatible: bool,
}

pub struct ServerEncoderReuseRule {
    pub when: fn(&ServerEncoderReuseFacts) -> bool,
    pub op: ServerEncoderReuseDecision,
}


pub fn decide_server_encoder_reuse(facts: ServerEncoderReuseFacts) -> ServerEncoderReuseDecision {
    table_engine::decide(
        SERVER_ENCODER_REUSE_RULES,
        table_engine::Mode::Unique,
        |row| (row.when)(&facts),
        |row| Ok(row.op),
    )
    .expect("complete disjoint ServerEncoderReuse rules")[0]
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostOsFocusTrigger {
    StreamStart,
    StagePlacement,
    WorkspaceCommit,
    StreamViewFocusUpdate,
    StreamHotSwitch,
    VirtualDisplayPlacement,
    PassiveScroll,
    OccludedScroll,
    UserClickOrPointerDown,
    UserKeyDown,
    UserGamepadButton,
    UserExplicitPaste,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostOsFocusDecision {
    PreserveCurrentOsFocus,
    FocusInteractedWindow,
}


pub fn decide_host_os_focus(trigger: HostOsFocusTrigger) -> HostOsFocusDecision {
    table_engine::decide(
        HOST_OS_FOCUS_RULES,
        table_engine::Mode::Unique,
        |row| row.0 == trigger,
        |row| Ok(row.1),
    )
    .expect("complete disjoint WindowFocus host OS focus rules")[0]
}


pub fn decide_scroll_host_os_focus(point_occluded_by_foreign_app: bool) -> HostOsFocusTrigger {
    table_engine::decide(
        SCROLL_HOST_OS_FOCUS_RULES,
        table_engine::Mode::Unique,
        |row| row.0 == point_occluded_by_foreign_app,
        |row| Ok(row.1),
    )
    .expect("complete disjoint WindowFocus scroll occlusion rules")[0]
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransientFocusLeaseAcquireAction {
    NoLeaseDesktopStream,
    NoLeaseKeepFocus,
    ExtendActiveLease,
    AcquireAndScheduleRelease,
    NoLeaseTargetAlreadyFrontmost,
}

#[derive(Clone, Copy)]
pub struct TransientFocusLeaseAcquireRule {
    pub is_app_window: bool,
    pub allow_transient_release: bool,
    pub has_active_lease_for_target: bool,
    pub previous_is_competing_user_window: bool,
    pub action: TransientFocusLeaseAcquireAction,
}


pub const NON_COMPETING_SHELL_PROCESS_NAMES: &[&str] = &[
    "finder",
    "dock",
    "loginwindow",
    "windowserver",
    "controlcenter",
    "notificationcenter",
    "spotlight",
    "systemuiserver",
    "zterm",
    "zterm daemon",
    "zterm-media-rs",
    "zterm-daemon-lite",
];

fn process_path_matches_names(path: &str, names: &[&str]) -> bool {
    let trimmed = path.trim();
    let lowered = trimmed.to_ascii_lowercase();
    let basename = lowered.rsplit(['/', '\\']).next().unwrap_or(lowered.as_str());
    let basename_no_ext = basename.strip_suffix(".exe").unwrap_or(basename);
    let bundled = lowered
        .split(['/', '\\'])
        .filter_map(|seg| seg.strip_suffix(".app"))
        .any(|bundle| names.contains(&bundle));
    !trimmed.is_empty() && (names.contains(&basename_no_ext) || bundled)
}

pub fn is_non_competing_shell_process_path(path: &str) -> bool {
    process_path_matches_names(path, NON_COMPETING_SHELL_PROCESS_NAMES)
}

pub const LOCK_SCREEN_PROCESS_NAMES: &[&str] = &[
    "loginwindow",
    "screensaverengine",
    "lockscreen",
    "logonui",
];

pub fn is_lock_screen_process_path(path: &str) -> bool {
    process_path_matches_names(path, LOCK_SCREEN_PROCESS_NAMES)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PasteFocusMismatchDisposition {
    QueueScreenLocked,
    QueueWindowFocusBusy,
    RejectTargetClosed,
}

const PASTE_FOCUS_MISMATCH_TABLE: &[(bool, bool, PasteFocusMismatchDisposition)] = &[
    (false, false, PasteFocusMismatchDisposition::RejectTargetClosed),
    (false, true, PasteFocusMismatchDisposition::RejectTargetClosed),
    (true, true, PasteFocusMismatchDisposition::QueueScreenLocked),
    (true, false, PasteFocusMismatchDisposition::QueueWindowFocusBusy),
];

pub fn classify_paste_focus_mismatch(
    target_alive: bool,
    foreground_is_lock_screen: bool,
) -> PasteFocusMismatchDisposition {
    PASTE_FOCUS_MISMATCH_TABLE
        .iter()
        .find(|&&(a, l, _)| a == target_alive && l == foreground_is_lock_screen)
        .map_or(PasteFocusMismatchDisposition::RejectTargetClosed, |&(_, _, d)| d)
}

const PASTE_FOCUS_MISMATCH_META_TABLE: &[(PasteFocusMismatchDisposition, &str, &str)] = &[
    (
        PasteFocusMismatchDisposition::QueueScreenLocked,
        "host_screen_locked",
        "目标主机当前已锁屏，图片已写入剪贴板并缓存，解锁后将自动粘贴到目标窗口",
    ),
    (
        PasteFocusMismatchDisposition::QueueWindowFocusBusy,
        "window_focus_busy",
        "目标窗口暂未切到前台，图片已写入剪贴板并缓存，就绪后将自动重试粘贴",
    ),
    (
        PasteFocusMismatchDisposition::RejectTargetClosed,
        "target_window_closed",
        "目标窗口已关闭",
    ),
];

pub fn paste_focus_mismatch_wire_meta(d: PasteFocusMismatchDisposition) -> (&'static str, &'static str) {
    PASTE_FOCUS_MISMATCH_META_TABLE
        .iter()
        .find(|&&(kind, _, _)| kind == d)
        .map_or(("target_window_closed", "目标窗口已关闭"), |&(_, code, msg)| (code, msg))
}
pub fn decide_app_stream_focus_lease_acquire(
    is_app_window: bool,
    allow_transient_release: bool,
    has_active_lease_for_target: bool,
    previous_is_competing_user_window: bool,
) -> TransientFocusLeaseAcquireAction {
    table_engine::decide(
        APP_STREAM_FOCUS_LEASE_ACQUIRE_RULES,
        table_engine::Mode::Unique,
        |row| {
            row.is_app_window == is_app_window
                && row.allow_transient_release == allow_transient_release
                && row.has_active_lease_for_target == has_active_lease_for_target
                && row.previous_is_competing_user_window == previous_is_competing_user_window
        },
        |row| Ok(row.action),
    )
    .expect("complete disjoint WindowFocus transient focus acquire rules")[0]
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransientFocusLeaseReleaseAction {
    SkipStaleGeneration,
    RestorePreviousWindow,
    DropLeaseUserChangedFocus,
}

#[derive(Clone, Copy)]
pub struct TransientFocusLeaseReleaseRule {
    pub generation_matches: bool,
    pub current_frontmost_matches_leased: bool,
    pub action: TransientFocusLeaseReleaseAction,
}


pub fn decide_app_stream_focus_lease_release(
    generation_matches: bool,
    current_frontmost_matches_leased: bool,
) -> TransientFocusLeaseReleaseAction {
    table_engine::decide(
        APP_STREAM_FOCUS_LEASE_RELEASE_RULES,
        table_engine::Mode::Unique,
        |row| {
            row.generation_matches == generation_matches
                && row.current_frontmost_matches_leased == current_frontmost_matches_leased
        },
        |row| Ok(row.action),
    )
    .expect("complete disjoint WindowFocus transient focus release rules")[0]
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransientFocusReleaseKind {
    KeyOrText,
    ClickOrPointerUp,
    PointerDownHold,
    ScrollGesture,
    ExplicitPaste,
    ImmediateErrorCleanup,
}


pub fn resolve_transient_focus_release_delay_ms(kind: TransientFocusReleaseKind) -> u64 {
    table_engine::decide(
        APP_STREAM_FOCUS_RELEASE_DELAY_RULES,
        table_engine::Mode::Unique,
        |row| row.0 == kind,
        |row| Ok(row.1),
    )
    .expect("complete disjoint WindowFocus transient focus delay rules")[0]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transient_focus_lease_tables_are_exhaustive() {
        for is_app_window in [false, true] {
            for allow_transient_release in [false, true] {
                for has_active_lease in [false, true] {
                    for prev_competing in [false, true] {
                        let action = decide_app_stream_focus_lease_acquire(
                            is_app_window,
                            allow_transient_release,
                            has_active_lease,
                            prev_competing,
                        );
                        if !is_app_window {
                            assert_eq!(action, TransientFocusLeaseAcquireAction::NoLeaseDesktopStream);
                        } else if !allow_transient_release {
                            assert_eq!(action, TransientFocusLeaseAcquireAction::NoLeaseKeepFocus);
                        } else if has_active_lease {
                            assert_eq!(action, TransientFocusLeaseAcquireAction::ExtendActiveLease);
                        } else if prev_competing {
                            assert_eq!(action, TransientFocusLeaseAcquireAction::AcquireAndScheduleRelease);
                        } else {
                            assert_eq!(action, TransientFocusLeaseAcquireAction::NoLeaseTargetAlreadyFrontmost);
                        }
                    }
                }
            }
        }
        assert!(is_non_competing_shell_process_path("/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder"));
        assert!(is_non_competing_shell_process_path("/Applications/ZTerm Daemon.app/Contents/MacOS/ZTerm Daemon"));
        assert!(is_non_competing_shell_process_path("/usr/local/bin/zterm-media-rs"));
        assert!(!is_non_competing_shell_process_path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"));
        assert!(!is_non_competing_shell_process_path("/Applications/Antigravity.app/Contents/MacOS/Antigravity"));
        assert_eq!(decide_app_stream_focus_lease_release(false, false), TransientFocusLeaseReleaseAction::SkipStaleGeneration);
        assert_eq!(decide_app_stream_focus_lease_release(false, true), TransientFocusLeaseReleaseAction::SkipStaleGeneration);
        assert_eq!(decide_app_stream_focus_lease_release(true, true), TransientFocusLeaseReleaseAction::RestorePreviousWindow);
        assert_eq!(decide_app_stream_focus_lease_release(true, false), TransientFocusLeaseReleaseAction::DropLeaseUserChangedFocus);
        assert_eq!(resolve_transient_focus_release_delay_ms(TransientFocusReleaseKind::ImmediateErrorCleanup), 0);
        assert!(resolve_transient_focus_release_delay_ms(TransientFocusReleaseKind::KeyOrText) > 0);
        assert!(resolve_transient_focus_release_delay_ms(TransientFocusReleaseKind::ClickOrPointerUp) > 0);
        assert!(resolve_transient_focus_release_delay_ms(TransientFocusReleaseKind::PointerDownHold) >= 1000);
        assert_eq!(resolve_transient_focus_release_delay_ms(TransientFocusReleaseKind::ScrollGesture), 450);
        assert!(resolve_transient_focus_release_delay_ms(TransientFocusReleaseKind::ExplicitPaste) > 0);
    }

    #[test]
    fn server_encoder_reuse_evicts_wedged_encoder_and_is_exhaustive() {
        let mut seen = 0;
        for has_existing_encoder in [false, true] {
            for subscriber_count_zero in [false, true] {
                for encoder_wedged in [false, true] {
                    for workspace_matches in [false, true] {
                        for route_compatible in [false, true] {
                            let decision = decide_server_encoder_reuse(ServerEncoderReuseFacts {
                                has_existing_encoder,
                                subscriber_count_zero,
                                encoder_wedged,
                                workspace_matches,
                                route_compatible,
                            });
                            seen += 1;
                            if has_existing_encoder && !subscriber_count_zero && encoder_wedged {
                                assert_eq!(
                                    decision,
                                    ServerEncoderReuseDecision::EvictStaleAndCreateFresh
                                );
                            }
                            if has_existing_encoder
                                && !subscriber_count_zero
                                && !encoder_wedged
                                && (!workspace_matches || !route_compatible)
                            {
                                assert_eq!(
                                    decision,
                                    ServerEncoderReuseDecision::CreateDistinctEncoder
                                );
                            }
                            if has_existing_encoder
                                && !subscriber_count_zero
                                && !encoder_wedged
                                && workspace_matches
                                && route_compatible
                            {
                                assert_eq!(decision, ServerEncoderReuseDecision::ReuseExisting);
                            }
                        }
                    }
                }
            }
        }
        assert_eq!(seen, 32);
    }

    #[test]
    fn host_os_focus_table_only_allows_explicit_user_input_triggers() {
        for trigger in [
            HostOsFocusTrigger::StreamStart,
            HostOsFocusTrigger::StagePlacement,
            HostOsFocusTrigger::WorkspaceCommit,
            HostOsFocusTrigger::StreamHotSwitch,
            HostOsFocusTrigger::VirtualDisplayPlacement,
            HostOsFocusTrigger::PassiveScroll,
        ] {
            assert_eq!(
                decide_host_os_focus(trigger),
                HostOsFocusDecision::PreserveCurrentOsFocus
            );
        }
        for trigger in [
            HostOsFocusTrigger::StreamViewFocusUpdate,
            HostOsFocusTrigger::OccludedScroll,
            HostOsFocusTrigger::UserClickOrPointerDown,
            HostOsFocusTrigger::UserKeyDown,
            HostOsFocusTrigger::UserGamepadButton,
            HostOsFocusTrigger::UserExplicitPaste,
        ] {
            assert_eq!(
                decide_host_os_focus(trigger),
                HostOsFocusDecision::FocusInteractedWindow
            );
        }
        assert_eq!(decide_scroll_host_os_focus(false), HostOsFocusTrigger::PassiveScroll);
        assert_eq!(decide_scroll_host_os_focus(true), HostOsFocusTrigger::OccludedScroll);
    }

    #[test]
    fn media_ontology_and_10_compiled_chips_enforce_bounds_permissions_and_cold_swap() {
        let inspected = inspect_media_dagpipe().expect("inspect media dagpipe");
        assert_eq!(inspected["objects"].as_array().unwrap().len(), OBJECTS.len());
        assert_eq!(inspected["relations"].as_array().unwrap().len(), RELATIONS.len());
        assert_eq!(inspected["graphs"].as_array().unwrap().len(), 12);
        assert_eq!(
            inspected["execution"]["media.stream.admit"]
                .as_array()
                .unwrap()
                .len(),
            3
        );

        let binding = stream_binding().expect("stream binding");
        assert_eq!(
            binding
                .subscription_ownership
                .keys(&json!({ "hostId": "macbookair", "streamId": "rw-1" })),
            Ok(("macbookair", "rw-1"))
        );
        assert!(binding.encoder_population.check_count(16).is_ok());
        assert_eq!(
            binding.encoder_population.check_count(17),
            Err("ONTOLOGY_CARDINALITY_MISMATCH")
        );

        let ok = admit_stream_start(&StreamAdmissionInput {
            has_composite_virtual_display: false,
            virtual_admission_error: None,
            requires_window_capture: true,
            window_capture_available: true,
            relay_only: true,
            has_udp_turn: true,
            next_subscription_count: 32,
        })
        .expect("32 subscriptions allowed");
        assert_eq!(ok.next_subscription_count, 32);

        // Cold-Table swap proof on stream_admit_pipeline
        let relay_no_turn = StreamAdmissionInput {
            has_composite_virtual_display: false,
            virtual_admission_error: None,
            requires_window_capture: false,
            window_capture_available: true,
            relay_only: true,
            has_udp_turn: false,
            next_subscription_count: 1,
        };
        assert!(stream_admit_pipeline()
            .run(&DEFAULT_STREAM_ADMISSION_COLD_POLICY, relay_no_turn)
            .is_err());
        static ALLOW_TCP_TURN_RULES: &[StreamAdmissionRule] = &[StreamAdmissionRule {
            has_composite_virtual_display: None,
            requires_window_capture: None,
            window_capture_available: None,
            relay_only: None,
            has_udp_turn: None,
            rejection: None,
        }];
        let swapped_policy = StreamAdmissionColdPolicy {
            rules: ALLOW_TCP_TURN_RULES,
            ..DEFAULT_STREAM_ADMISSION_COLD_POLICY
        };
        assert!(stream_admit_pipeline()
            .run(&swapped_policy, relay_no_turn)
            .is_ok());

        let over = admit_stream_start(&StreamAdmissionInput {
            has_composite_virtual_display: false,
            virtual_admission_error: None,
            requires_window_capture: false,
            window_capture_available: true,
            relay_only: false,
            has_udp_turn: false,
            next_subscription_count: 33,
        })
        .expect_err("33rd subscription must be refused");
        assert!(over.starts_with("CAPACITY:"));

        assert_eq!(authorize_ws_upgrade(false, true), Ok(()));
        assert_eq!(
            authorize_ws_upgrade(true, true),
            Err(WsAuthError::ForbiddenOrigin)
        );
        assert_eq!(
            authorize_ws_upgrade(false, false),
            Err(WsAuthError::UnauthorizedToken)
        );
    }

    #[test]
    fn lock_screen_classifier_and_paste_focus_mismatch_table_cover_all_rows() {
        assert!(is_lock_screen_process_path(
            "/System/Library/CoreServices/loginwindow.app/Contents/MacOS/loginwindow"
        ));
        assert!(is_lock_screen_process_path(
            "/System/Library/CoreServices/ScreenSaverEngine.app/Contents/MacOS/ScreenSaverEngine"
        ));
        assert!(is_lock_screen_process_path("C:\\Windows\\System32\\LogonUI.exe"));
        assert!(!is_lock_screen_process_path(
            "/Applications/Antigravity.app/Contents/MacOS/Antigravity"
        ));
        assert!(!is_lock_screen_process_path(""));

        assert_eq!(
            classify_paste_focus_mismatch(false, false),
            PasteFocusMismatchDisposition::RejectTargetClosed
        );
        assert_eq!(
            classify_paste_focus_mismatch(false, true),
            PasteFocusMismatchDisposition::RejectTargetClosed
        );
        assert_eq!(
            classify_paste_focus_mismatch(true, true),
            PasteFocusMismatchDisposition::QueueScreenLocked
        );
        assert_eq!(
            classify_paste_focus_mismatch(true, false),
            PasteFocusMismatchDisposition::QueueWindowFocusBusy
        );
        assert_eq!(
            paste_focus_mismatch_wire_meta(PasteFocusMismatchDisposition::QueueScreenLocked).0,
            "host_screen_locked"
        );
    }
}


