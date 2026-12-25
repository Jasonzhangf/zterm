//! Authoritative V1 Media Service Ontology, Scoped Populations, WS Permissions,
//! and Compiled `CompositeChip` (`#[compile_chips(typed)]`) Stream Admission Pipeline (`media.stream.admit`).
include!("generated/ontology_tables.rs");
use zterm_chip_wrapper::zterm_chips_typed;
use appsdk_table_engine as table_engine;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{
    BoundRelation, Chip, CompositeChip, Effect, ObjectRule, Ontology, Ownership, RelationRule,
    StaticChain,
};
use serde_json::{json, Value};
use std::sync::OnceLock;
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
            let sub_rel = m.relation("MediaHost", "owns", "StreamSubscription")?;
            let enc_rel = m.relation("MediaHost", "owns", "HardwareEncoder")?;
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
zterm_chips_typed!(
    stream_admit_pipeline,
    CompositeChip<StreamAdmissionColdPolicy, StreamAdmissionInput, AdmittedStreamReceipt>,
    StaticChain::bind_chips(
        "media.stream.admit",
        "request",
        "admitted",
        [
            Chip::new(
                "validate_capture_source",
                "request",
                "source_checked",
                Effect::Pure,
                chip_validate_capture_source,
            ),
            Chip::new(
                "validate_turn_transport",
                "source_checked",
                "transport_checked",
                Effect::Pure,
                chip_validate_turn_transport,
            ),
            Chip::new(
                "enforce_subscription_population",
                "transport_checked",
                "admitted",
                Effect::Read,
                chip_enforce_subscription_population,
            ),
        ],
    )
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

pub fn is_non_competing_shell_process_path(path: &str) -> bool {
    let trimmed = path.trim();
    let lowered = trimmed.to_ascii_lowercase();
    let basename = lowered.rsplit(['/', '\\']).next().unwrap_or(lowered.as_str());
    let basename_no_ext = basename.strip_suffix(".exe").unwrap_or(basename);
    let bundled = lowered
        .split(['/', '\\'])
        .filter_map(|seg| seg.strip_suffix(".app"))
        .any(|bundle| NON_COMPETING_SHELL_PROCESS_NAMES.contains(&bundle));
    !trimmed.is_empty()
        && (NON_COMPETING_SHELL_PROCESS_NAMES.contains(&basename_no_ext) || bundled)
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
#[path = "ontology_tests_test.rs"]
mod tests;

/// One authoritative `@table:chips` row per compiled circuit in this crate.
#[allow(dead_code)]
pub struct ChipRegistryRow {
    pub chip_id: &'static str,
    pub tier: &'static str,
    pub cold_policy: &'static str,
    pub in_port: &'static str,
    pub out_port: &'static str,
    pub effect: &'static str,
    pub owner: &'static str,
    pub sealed_ref: &'static str,
}

