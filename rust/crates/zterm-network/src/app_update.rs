// @chip:circuit-pure
//! Pure OTA update delivery, download completion, and update lifecycle FSM chips
//! (`update.*`).
//!
//! Migrated from `packages/shared/src/fsm/app-update-ota-fsm.ts`.
//! Zero IO: all decisions evaluate through `pipeline_runtime` cold tables and
//! chips exported via `network_wasm`.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{logic, lut};
use pipeline_runtime::operators::mux;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AppUpdateDeliveryRule {
    pub trigger: &'static str,
    pub suppressed: Option<bool>,
    pub has_staged_ready_package: Option<bool>,
    pub update_available: Option<bool>,
    pub already_downloading: Option<bool>,
    pub action: &'static str,
}

// @table:decisions object=AppUpdateDeliveryPolicy module=zterm_network
pub const APP_UPDATE_DELIVERY_RULES: &[AppUpdateDeliveryRule] = &[
    AppUpdateDeliveryRule { trigger: "manual", suppressed: None, has_staged_ready_package: Some(true), update_available: Some(true), already_downloading: None, action: "prompt-staged-upgrade" },
    AppUpdateDeliveryRule { trigger: "manual", suppressed: None, has_staged_ready_package: Some(false), update_available: Some(true), already_downloading: None, action: "prompt-manual-update" },
    AppUpdateDeliveryRule { trigger: "manual", suppressed: None, has_staged_ready_package: None, update_available: Some(false), already_downloading: None, action: "none" },
    AppUpdateDeliveryRule { trigger: "startup", suppressed: Some(true), has_staged_ready_package: None, update_available: None, already_downloading: None, action: "none" },
    AppUpdateDeliveryRule { trigger: "startup", suppressed: Some(false), has_staged_ready_package: Some(true), update_available: None, already_downloading: None, action: "prompt-staged-upgrade" },
    AppUpdateDeliveryRule { trigger: "startup", suppressed: Some(false), has_staged_ready_package: Some(false), update_available: Some(true), already_downloading: Some(false), action: "silent-background-download" },
    AppUpdateDeliveryRule { trigger: "startup", suppressed: Some(false), has_staged_ready_package: Some(false), update_available: Some(true), already_downloading: Some(true), action: "none" },
    AppUpdateDeliveryRule { trigger: "startup", suppressed: Some(false), has_staged_ready_package: Some(false), update_available: Some(false), already_downloading: None, action: "none" },
    AppUpdateDeliveryRule { trigger: "periodic-background", suppressed: Some(true), has_staged_ready_package: None, update_available: None, already_downloading: None, action: "none" },
    AppUpdateDeliveryRule { trigger: "periodic-background", suppressed: Some(false), has_staged_ready_package: Some(true), update_available: None, already_downloading: None, action: "none" },
    AppUpdateDeliveryRule { trigger: "periodic-background", suppressed: Some(false), has_staged_ready_package: Some(false), update_available: Some(true), already_downloading: Some(false), action: "silent-background-download" },
    AppUpdateDeliveryRule { trigger: "periodic-background", suppressed: Some(false), has_staged_ready_package: Some(false), update_available: Some(true), already_downloading: Some(true), action: "none" },
    AppUpdateDeliveryRule { trigger: "periodic-background", suppressed: Some(false), has_staged_ready_package: Some(false), update_available: Some(false), already_downloading: None, action: "none" },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AppUpdateDownloadCompletionRule {
    pub initiated_silently: bool,
    pub action: &'static str,
}

// @table:decisions object=AppUpdateDownloadCompletionPolicy module=zterm_network
pub const APP_UPDATE_DOWNLOAD_COMPLETION_RULES: &[AppUpdateDownloadCompletionRule] = &[
    AppUpdateDownloadCompletionRule { initiated_silently: true, action: "stage-for-next-startup" },
    AppUpdateDownloadCompletionRule { initiated_silently: false, action: "prompt-install-immediately" },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AppUpdateEnabledOpRule {
    pub op: &'static str,
    pub allowed_states: &'static [&'static str],
    pub needs_package_url: bool,
    pub reason_kind: u8,
}

// @table:decisions object=AppUpdateOtaEnabledOps module=zterm_network
pub const APP_UPDATE_ENABLED_OP_RULES: &[AppUpdateEnabledOpRule] = &[
    AppUpdateEnabledOpRule { op: "check", allowed_states: &["IDLE", "UP_TO_DATE", "UPDATE_AVAILABLE", "ERROR"], needs_package_url: false, reason_kind: 0 },
    AppUpdateEnabledOpRule { op: "downloadAndInstall", allowed_states: &["UPDATE_AVAILABLE"], needs_package_url: true, reason_kind: 1 },
    AppUpdateEnabledOpRule { op: "cancel", allowed_states: &["CHECKING", "DOWNLOADING"], needs_package_url: false, reason_kind: 2 },
    AppUpdateEnabledOpRule { op: "retry", allowed_states: &["ERROR"], needs_package_url: false, reason_kind: 3 },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AppUpdateTransitionRule {
    pub from: &'static str,
    pub op: &'static str,
    pub to: &'static str,
    pub effect: u8,
    pub guard: u8,
    pub reason: &'static str,
    pub should_release_lock: bool,
    pub should_force_relaunch: bool,
}

const GUARD_NONE: u8 = 0;
const GUARD_PACKAGE_URL: u8 = 1;
const GUARD_HAS_VERSION: u8 = 2;
const GUARD_NO_VERSION: u8 = 3;

// Effects: 0 CHECK_START, 1 CHECK_UP_TO_DATE, 2 CHECK_AVAILABLE,
// 3 DOWNLOAD_START, 4 DOWNLOAD_PROGRESS, 5 DOWNLOAD_COMPLETE,
// 6 EXTRACT_COMPLETE, 7 INSTALL_COMPLETE, 8 CANCEL, 9 FAIL.
// @table:transitions object=AppUpdateOta module=zterm_network initial=IDLE terminal=RESTARTING
pub const APP_UPDATE_TRANSITION_RULES: &[AppUpdateTransitionRule] = &[
    AppUpdateTransitionRule { from: "IDLE", op: "CHECK_START", to: "CHECKING", effect: 0, guard: GUARD_NONE, reason: "检查最新版本中", should_release_lock: false, should_force_relaunch: false },
    AppUpdateTransitionRule { from: "UP_TO_DATE", op: "CHECK_START", to: "CHECKING", effect: 0, guard: GUARD_NONE, reason: "检查最新版本中", should_release_lock: false, should_force_relaunch: false },
    AppUpdateTransitionRule { from: "UPDATE_AVAILABLE", op: "CHECK_START", to: "CHECKING", effect: 0, guard: GUARD_NONE, reason: "检查最新版本中", should_release_lock: false, should_force_relaunch: false },
    AppUpdateTransitionRule { from: "ERROR", op: "CHECK_START", to: "CHECKING", effect: 0, guard: GUARD_NONE, reason: "检查最新版本中", should_release_lock: false, should_force_relaunch: false },
    AppUpdateTransitionRule { from: "CHECKING", op: "CHECK_UP_TO_DATE", to: "UP_TO_DATE", effect: 1, guard: GUARD_NONE, reason: "当前已是最新版本", should_release_lock: true, should_force_relaunch: false },
    AppUpdateTransitionRule { from: "CHECKING", op: "CHECK_AVAILABLE", to: "UPDATE_AVAILABLE", effect: 2, guard: GUARD_NONE, reason: "", should_release_lock: true, should_force_relaunch: false },
    AppUpdateTransitionRule { from: "UPDATE_AVAILABLE", op: "DOWNLOAD_START", to: "DOWNLOADING", effect: 3, guard: GUARD_PACKAGE_URL, reason: "", should_release_lock: false, should_force_relaunch: false },
    AppUpdateTransitionRule { from: "DOWNLOADING", op: "DOWNLOAD_PROGRESS", to: "DOWNLOADING", effect: 4, guard: GUARD_NONE, reason: "", should_release_lock: false, should_force_relaunch: false },
    AppUpdateTransitionRule { from: "DOWNLOADING", op: "DOWNLOAD_COMPLETE", to: "VERIFYING_AND_EXTRACTING", effect: 5, guard: GUARD_NONE, reason: "校验并解压安装包", should_release_lock: false, should_force_relaunch: false },
    AppUpdateTransitionRule { from: "VERIFYING_AND_EXTRACTING", op: "EXTRACT_COMPLETE", to: "INSTALLING", effect: 6, guard: GUARD_NONE, reason: "安装新版本应用中", should_release_lock: false, should_force_relaunch: false },
    AppUpdateTransitionRule { from: "INSTALLING", op: "INSTALL_COMPLETE", to: "RESTARTING", effect: 7, guard: GUARD_NONE, reason: "安装完成，强制重启到新版本", should_release_lock: true, should_force_relaunch: true },
    AppUpdateTransitionRule { from: "CHECKING", op: "CANCEL", to: "UPDATE_AVAILABLE", effect: 8, guard: GUARD_HAS_VERSION, reason: "已取消更新操作", should_release_lock: true, should_force_relaunch: false },
    AppUpdateTransitionRule { from: "CHECKING", op: "CANCEL", to: "IDLE", effect: 8, guard: GUARD_NO_VERSION, reason: "已取消更新操作", should_release_lock: true, should_force_relaunch: false },
    AppUpdateTransitionRule { from: "DOWNLOADING", op: "CANCEL", to: "UPDATE_AVAILABLE", effect: 8, guard: GUARD_HAS_VERSION, reason: "已取消更新操作", should_release_lock: true, should_force_relaunch: false },
    AppUpdateTransitionRule { from: "DOWNLOADING", op: "CANCEL", to: "IDLE", effect: 8, guard: GUARD_NO_VERSION, reason: "已取消更新操作", should_release_lock: true, should_force_relaunch: false },
    AppUpdateTransitionRule { from: "CHECKING", op: "FAIL", to: "ERROR", effect: 9, guard: GUARD_NONE, reason: "", should_release_lock: true, should_force_relaunch: false },
    AppUpdateTransitionRule { from: "UP_TO_DATE", op: "FAIL", to: "ERROR", effect: 9, guard: GUARD_NONE, reason: "", should_release_lock: true, should_force_relaunch: false },
    AppUpdateTransitionRule { from: "UPDATE_AVAILABLE", op: "FAIL", to: "ERROR", effect: 9, guard: GUARD_NONE, reason: "", should_release_lock: true, should_force_relaunch: false },
    AppUpdateTransitionRule { from: "DOWNLOADING", op: "FAIL", to: "ERROR", effect: 9, guard: GUARD_NONE, reason: "", should_release_lock: true, should_force_relaunch: false },
    AppUpdateTransitionRule { from: "VERIFYING_AND_EXTRACTING", op: "FAIL", to: "ERROR", effect: 9, guard: GUARD_NONE, reason: "", should_release_lock: true, should_force_relaunch: false },
    AppUpdateTransitionRule { from: "INSTALLING", op: "FAIL", to: "ERROR", effect: 9, guard: GUARD_NONE, reason: "", should_release_lock: true, should_force_relaunch: false },
    AppUpdateTransitionRule { from: "ERROR", op: "FAIL", to: "ERROR", effect: 9, guard: GUARD_NONE, reason: "", should_release_lock: true, should_force_relaunch: false },
];

#[derive(Debug, Clone, Copy)]
pub struct AppUpdateColdPolicy {
    pub delivery: &'static [AppUpdateDeliveryRule],
    pub download_completion: &'static [AppUpdateDownloadCompletionRule],
    pub enabled_ops: &'static [AppUpdateEnabledOpRule],
    pub transitions: &'static [AppUpdateTransitionRule],
}

pub const DEFAULT_APP_UPDATE_COLD_POLICY: AppUpdateColdPolicy = AppUpdateColdPolicy {
    delivery: APP_UPDATE_DELIVERY_RULES,
    download_completion: APP_UPDATE_DOWNLOAD_COMPLETION_RULES,
    enabled_ops: APP_UPDATE_ENABLED_OP_RULES,
    transitions: APP_UPDATE_TRANSITION_RULES,
};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateDeliveryTableRow {
    pub trigger: String,
    #[serde(default)]
    pub suppressed: Option<bool>,
    #[serde(default)]
    pub has_staged_ready_package: Option<bool>,
    #[serde(default)]
    pub update_available: Option<bool>,
    #[serde(default)]
    pub already_downloading: Option<bool>,
    pub action: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateDeliveryRequest {
    pub trigger: String,
    pub suppressed: bool,
    pub has_staged_ready_package: bool,
    pub update_available: bool,
    pub already_downloading: bool,
    #[serde(default)]
    pub table: Option<Vec<AppUpdateDeliveryTableRow>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppUpdateActionOutcome {
    pub action: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateDownloadCompletionTableRow {
    pub initiated_silently: bool,
    pub action: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateDownloadCompletionRequest {
    pub initiated_silently: bool,
    #[serde(default)]
    pub table: Option<Vec<AppUpdateDownloadCompletionTableRow>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateOtaMemory {
    pub state: String,
    pub current_version: String,
    pub available_version: Option<String>,
    pub available_version_code: Option<u64>,
    pub package_url: Option<String>,
    pub download_percent: f64,
    pub entered_state_at_ms: f64,
    pub error_message: Option<String>,
    pub last_transition_reason: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateOtaEnabledOpsRequest {
    pub memory: AppUpdateOtaMemory,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateOtaEnabledOpOutcome {
    pub op: String,
    pub enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppUpdateOtaEnabledOpsOutcome {
    pub operations: Vec<AppUpdateOtaEnabledOpOutcome>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateOtaEventInput {
    #[serde(rename = "type")]
    pub event_type: String,
    #[serde(default)]
    pub version_name: Option<String>,
    #[serde(default)]
    pub version_code: Option<u64>,
    #[serde(default)]
    pub package_url: Option<String>,
    #[serde(default)]
    pub percent: Option<f64>,
    #[serde(default)]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateOtaEvalContext {
    pub now_ms: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateOtaTransitionRequest {
    pub memory: AppUpdateOtaMemory,
    pub event: AppUpdateOtaEventInput,
    pub ctx: AppUpdateOtaEvalContext,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AppUpdateTransitionFacts {
    pub memory: AppUpdateOtaMemory,
    pub event: AppUpdateOtaEventInput,
    pub now_ms: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateOtaTransitionOutcome {
    pub ok: bool,
    pub refusal_reason: Option<String>,
    pub next_memory: Option<AppUpdateOtaMemory>,
    pub reason: String,
    pub should_force_relaunch: bool,
    pub should_release_lock: bool,
}

fn delivery_static_matches(rule: &AppUpdateDeliveryRule, request: &AppUpdateDeliveryRequest) -> bool {
    logic::and(
        rule.trigger == request.trigger,
        logic::and(
            rule.suppressed.map_or(true, |v| v == request.suppressed),
            logic::and(
                rule.has_staged_ready_package.map_or(true, |v| v == request.has_staged_ready_package),
                logic::and(
                    rule.update_available.map_or(true, |v| v == request.update_available),
                    rule.already_downloading.map_or(true, |v| v == request.already_downloading),
                ),
            ),
        ),
    )
}

fn delivery_row_matches(rule: &AppUpdateDeliveryTableRow, request: &AppUpdateDeliveryRequest) -> bool {
    logic::and(
        rule.trigger == request.trigger,
        logic::and(
            rule.suppressed.map_or(true, |v| v == request.suppressed),
            logic::and(
                rule.has_staged_ready_package.map_or(true, |v| v == request.has_staged_ready_package),
                logic::and(
                    rule.update_available.map_or(true, |v| v == request.update_available),
                    rule.already_downloading.map_or(true, |v| v == request.already_downloading),
                ),
            ),
        ),
    )
}

fn chip_prepare_delivery(
    _cold: &AppUpdateColdPolicy,
    request: AppUpdateDeliveryRequest,
) -> Result<AppUpdateDeliveryRequest, String> {
    Ok(request)
}

fn chip_decide_delivery(
    cold: &AppUpdateColdPolicy,
    request: AppUpdateDeliveryRequest,
) -> Result<AppUpdateActionOutcome, String> {
    let dynamic = request.table.as_ref().map(|rows| {
        lut::pla_unique(
            rows,
            |rule| delivery_row_matches(rule, &request),
            |rule| Ok(rule.action.clone()),
        )
        .map_err(str::to_string)
    });
    let action = dynamic.transpose()?.map_or_else(
        || {
            lut::pla_unique(
                cold.delivery,
                |rule| delivery_static_matches(rule, &request),
                |rule| Ok(rule.action.to_string()),
            )
            .map_err(str::to_string)
        },
        Ok,
    )?;
    Ok(AppUpdateActionOutcome { action })
}

#[compile_chips(typed)]
pub fn app_update_delivery_chips() -> impl CompositeChip<
    AppUpdateColdPolicy,
    AppUpdateDeliveryRequest,
    AppUpdateActionOutcome,
> {
    StaticChain::bind_chips(
        "update.delivery_policy",
        "app_update_delivery_request",
        "app_update_delivery_outcome",
        [
            Chip::new(
                "prepare_app_update_delivery",
                "app_update_delivery_request",
                "app_update_delivery_facts",
                Effect::Pure,
                chip_prepare_delivery,
            ),
            Chip::new(
                "decide_app_update_delivery",
                "app_update_delivery_facts",
                "app_update_delivery_outcome",
                Effect::Pure,
                chip_decide_delivery,
            ),
        ],
    )
}

fn chip_prepare_download_completion(
    _cold: &AppUpdateColdPolicy,
    request: AppUpdateDownloadCompletionRequest,
) -> Result<AppUpdateDownloadCompletionRequest, String> {
    Ok(request)
}

fn chip_decide_download_completion(
    cold: &AppUpdateColdPolicy,
    request: AppUpdateDownloadCompletionRequest,
) -> Result<AppUpdateActionOutcome, String> {
    let dynamic = request.table.as_ref().map(|rows| {
        lut::pla_unique(
            rows,
            |rule| rule.initiated_silently == request.initiated_silently,
            |rule| Ok(rule.action.clone()),
        )
        .map_err(str::to_string)
    });
    let action = dynamic.transpose()?.map_or_else(
        || {
            lut::pla_unique(
                cold.download_completion,
                |rule| rule.initiated_silently == request.initiated_silently,
                |rule| Ok(rule.action.to_string()),
            )
            .map_err(str::to_string)
        },
        Ok,
    )?;
    Ok(AppUpdateActionOutcome { action })
}

#[compile_chips(typed)]
pub fn app_update_download_completion_chips() -> impl CompositeChip<
    AppUpdateColdPolicy,
    AppUpdateDownloadCompletionRequest,
    AppUpdateActionOutcome,
> {
    StaticChain::bind_chips(
        "update.download_completion",
        "app_update_download_completion_request",
        "app_update_action_outcome",
        [
            Chip::new(
                "prepare_app_update_download_completion",
                "app_update_download_completion_request",
                "app_update_download_completion_facts",
                Effect::Pure,
                chip_prepare_download_completion,
            ),
            Chip::new(
                "decide_app_update_download_completion",
                "app_update_download_completion_facts",
                "app_update_action_outcome",
                Effect::Pure,
                chip_decide_download_completion,
            ),
        ],
    )
}

fn update_reason_for_op(kind: u8, state: &str) -> String {
    let busy = format!("update busy in {state}");
    let no_install = format!("no installable update in {state}");
    let cannot_cancel = format!("cannot cancel in {state}");
    let not_error = format!("not in ERROR ({state})");
    (kind == 0)
        .then_some(busy)
        .or((kind == 1).then_some(no_install))
        .or((kind == 2).then_some(cannot_cancel))
        .or((kind == 3).then_some(not_error))
        .unwrap_or_default()
}

fn has_non_empty(value: &Option<String>) -> bool {
    value.as_deref().is_some_and(|text| !text.is_empty())
}

fn chip_prepare_update_enabled_ops(
    _cold: &AppUpdateColdPolicy,
    request: AppUpdateOtaEnabledOpsRequest,
) -> Result<AppUpdateOtaEnabledOpsRequest, String> {
    Ok(request)
}

fn chip_decide_update_enabled_ops(
    cold: &AppUpdateColdPolicy,
    request: AppUpdateOtaEnabledOpsRequest,
) -> Result<AppUpdateOtaEnabledOpsOutcome, String> {
    let package_url_present = has_non_empty(&request.memory.package_url);
    let operations = cold
        .enabled_ops
        .iter()
        .map(|rule| {
            let state_allowed = rule.allowed_states.contains(&request.memory.state.as_str());
            let guard_ok = logic::or(!rule.needs_package_url, package_url_present);
            let enabled = logic::and(state_allowed, guard_ok);
            AppUpdateOtaEnabledOpOutcome {
                op: rule.op.to_string(),
                enabled,
                reason: mux::mux2_lazy(logic::not(enabled), (), |_| Some( {
                    update_reason_for_op(rule.reason_kind, &request.memory.state)
                }), |_| None),
            }
        })
        .collect();
    Ok(AppUpdateOtaEnabledOpsOutcome { operations })
}

#[compile_chips(typed)]
pub fn app_update_ota_enabled_ops_chips() -> impl CompositeChip<
    AppUpdateColdPolicy,
    AppUpdateOtaEnabledOpsRequest,
    AppUpdateOtaEnabledOpsOutcome,
> {
    StaticChain::bind_chips(
        "update.fsm_enabled_ops",
        "app_update_ota_enabled_ops_request",
        "app_update_ota_enabled_ops_outcome",
        [
            Chip::new(
                "prepare_app_update_ota_enabled_ops",
                "app_update_ota_enabled_ops_request",
                "app_update_ota_enabled_ops_facts",
                Effect::Pure,
                chip_prepare_update_enabled_ops,
            ),
            Chip::new(
                "decide_app_update_ota_enabled_ops",
                "app_update_ota_enabled_ops_facts",
                "app_update_ota_enabled_ops_outcome",
                Effect::Pure,
                chip_decide_update_enabled_ops,
            ),
        ],
    )
}

fn chip_prepare_update_transition(
    _cold: &AppUpdateColdPolicy,
    request: AppUpdateOtaTransitionRequest,
) -> Result<AppUpdateTransitionFacts, String> {
    Ok(AppUpdateTransitionFacts {
        memory: request.memory,
        event: request.event,
        now_ms: request.ctx.now_ms,
    })
}

fn update_guard_ok(guard: u8, memory: &AppUpdateOtaMemory) -> bool {
    let package_url_present = has_non_empty(&memory.package_url);
    let has_version = has_non_empty(&memory.available_version);
    let no_version = logic::not(has_version);
    logic::or(
        guard == GUARD_NONE,
        logic::or(
            logic::and(guard == GUARD_PACKAGE_URL, package_url_present),
            logic::or(
                logic::and(guard == GUARD_HAS_VERSION, has_version),
                logic::and(guard == GUARD_NO_VERSION, no_version),
            ),
        ),
    )
}

fn find_update_transition<'a>(
    cold: &'a AppUpdateColdPolicy,
    state: &str,
    event_type: &str,
    memory: &AppUpdateOtaMemory,
) -> Result<Option<&'a AppUpdateTransitionRule>, String> {
    let matched = lut::lookup_unique(cold.transitions, |rule| {
        logic::and3(
            rule.from == state,
            rule.op == event_type,
            update_guard_ok(rule.guard, memory),
        )
    });
    mux::mux_result_lazy(
        matched,
        |rule| Ok(Some(rule)),
        |err| mux::mux2_owned(err == "TABLE_NO_MATCH", Ok(None), Err(err)),
    )
    .map_err(str::to_string)
}

fn chip_decide_update_transition(
    cold: &AppUpdateColdPolicy,
    facts: AppUpdateTransitionFacts,
) -> Result<AppUpdateOtaTransitionOutcome, String> {
    let event_type = facts.event.event_type.as_str();
    let refusal_reason = format!("{event_type} invalid in {}", facts.memory.state);
    let outcome = find_update_transition(cold, &facts.memory.state, event_type, &facts.memory)?.map(
        |rule| {
            let now_ms = facts.now_ms;
            let mut next = facts.memory.clone();
            next.state = rule.to.to_string();
            let _ = mux::mux2_lazy((rule.effect != 4), (), |_| Some( next.entered_state_at_ms = now_ms), |_| None);
            let base_reason = rule.reason.to_string();
            next.last_transition_reason = Some(base_reason);
            let _ = mux::mux2_lazy((rule.effect == 0), (), |_| Some( {
                next.error_message = None;
                next.last_transition_reason = Some("检查最新版本中".to_string());
            }), |_| None);
            let _ = mux::mux2_lazy((rule.effect == 1), (), |_| Some( {
                next.available_version = None;
                next.available_version_code = None;
                next.package_url = None;
                next.error_message = None;
                next.last_transition_reason = Some("当前已是最新版本".to_string());
            }), |_| None);
            let _ = mux::mux2_lazy((rule.effect == 2), (), |_| Some( {
                let version_name = facts.event.version_name.clone().unwrap_or_default();
                next.available_version = Some(version_name.clone());
                next.available_version_code = Some(facts.event.version_code.unwrap_or(0));
                next.package_url = Some(facts.event.package_url.clone().unwrap_or_default());
                next.download_percent = 0.0;
                next.error_message = None;
                next.last_transition_reason = Some(format!("发现新版本 {version_name}"));
            }), |_| None);
            let _ = mux::mux2_lazy((rule.effect == 3), (), |_| Some( {
                let version = facts
                    .memory
                    .available_version
                    .clone()
                    .unwrap_or("null".to_string());
                next.download_percent = 0.0;
                next.error_message = None;
                next.last_transition_reason = Some(format!("开始下载 {version}"));
            }), |_| None);
            let _ = mux::mux2_lazy((rule.effect == 4), (), |_| Some( {
                let raw_percent = facts
                    .event
                    .percent
                    .unwrap_or(facts.memory.download_percent);
                let percent = raw_percent.round().clamp(0.0, 100.0);
                next.download_percent = percent;
                next.last_transition_reason = Some(format!("下载进度 {percent}%"));
            }), |_| None);
            let _ = mux::mux2_lazy((rule.effect == 5), (), |_| Some( {
                next.download_percent = 100.0;
                next.last_transition_reason = Some("校验并解压安装包".to_string());
            }), |_| None);
            let _ = mux::mux2_lazy((rule.effect == 6), (), |_| Some( {
                next.last_transition_reason = Some("安装新版本应用中".to_string());
            }), |_| None);
            let _ = mux::mux2_lazy((rule.effect == 7), (), |_| Some( {
                next.last_transition_reason = Some("安装完成，强制重启到新版本".to_string());
            }), |_| None);
            let _ = mux::mux2_lazy((rule.effect == 8), (), |_| Some( {
                next.download_percent = 0.0;
                next.last_transition_reason = Some("已取消更新操作".to_string());
            }), |_| None);
            let _ = mux::mux2_lazy((rule.effect == 9), (), |_| Some( {
                let message = facts
                    .event
                    .message
                    .clone()
                    .unwrap_or("update failed".to_string());
                next.error_message = Some(message.clone());
                next.last_transition_reason = Some(message.clone());
            }), |_| None);
            let reason = next.last_transition_reason.clone().unwrap_or_default();
            AppUpdateOtaTransitionOutcome {
                ok: true,
                refusal_reason: None,
                next_memory: Some(next),
                reason,
                should_force_relaunch: rule.should_force_relaunch,
                should_release_lock: rule.should_release_lock,
            }
        },
    );
    Ok(outcome.unwrap_or(AppUpdateOtaTransitionOutcome {
        ok: false,
        refusal_reason: Some(refusal_reason),
        next_memory: None,
        reason: String::new(),
        should_force_relaunch: false,
        should_release_lock: false,
    }))
}

#[compile_chips(typed)]
pub fn app_update_ota_transition_chips() -> impl CompositeChip<
    AppUpdateColdPolicy,
    AppUpdateOtaTransitionRequest,
    AppUpdateOtaTransitionOutcome,
> {
    StaticChain::bind_chips(
        "update.fsm_transition",
        "app_update_ota_transition_request",
        "app_update_ota_transition_outcome",
        [
            Chip::new(
                "prepare_app_update_ota_transition",
                "app_update_ota_transition_request",
                "app_update_ota_transition_facts",
                Effect::Pure,
                chip_prepare_update_transition,
            ),
            Chip::new(
                "decide_app_update_ota_transition",
                "app_update_ota_transition_facts",
                "app_update_ota_transition_outcome",
                Effect::Pure,
                chip_decide_update_transition,
            ),
        ],
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn initial() -> AppUpdateOtaMemory {
        AppUpdateOtaMemory {
            state: "IDLE".to_string(),
            current_version: "0.1.0".to_string(),
            available_version: None,
            available_version_code: None,
            package_url: None,
            download_percent: 0.0,
            entered_state_at_ms: 0.0,
            error_message: None,
            last_transition_reason: None,
        }
    }

    #[test]
    fn delivery_and_download_completion_decide_through_tables() {
        let request = AppUpdateDeliveryRequest {
            trigger: "startup".to_string(),
            suppressed: false,
            has_staged_ready_package: false,
            update_available: true,
            already_downloading: false,
            table: None,
        };
        let out = app_update_delivery_chips()
            .run(&DEFAULT_APP_UPDATE_COLD_POLICY, request)
            .unwrap();
        assert_eq!(out.action, "silent-background-download");
        let completion = app_update_download_completion_chips()
            .run(
                &DEFAULT_APP_UPDATE_COLD_POLICY,
                AppUpdateDownloadCompletionRequest {
                    initiated_silently: true,
                    table: None,
                },
            )
            .unwrap();
        assert_eq!(completion.action, "stage-for-next-startup");
    }

    #[test]
    fn ota_transition_reports_reason_and_guards_invalid_events() {
        let req = AppUpdateOtaTransitionRequest {
            memory: initial(),
            event: AppUpdateOtaEventInput {
                event_type: "CHECK_START".to_string(),
                version_name: None,
                version_code: None,
                package_url: None,
                percent: None,
                message: None,
            },
            ctx: AppUpdateOtaEvalContext { now_ms: 50.0 },
        };
        let out = app_update_ota_transition_chips()
            .run(&DEFAULT_APP_UPDATE_COLD_POLICY, req)
            .unwrap();
        assert!(out.ok);
        assert_eq!(out.reason, "检查最新版本中");
        let refused = app_update_ota_transition_chips()
            .run(
                &DEFAULT_APP_UPDATE_COLD_POLICY,
                AppUpdateOtaTransitionRequest {
                    memory: initial(),
                    event: AppUpdateOtaEventInput {
                        event_type: "DOWNLOAD_START".to_string(),
                        version_name: None,
                        version_code: None,
                        package_url: None,
                        percent: None,
                        message: None,
                    },
                    ctx: AppUpdateOtaEvalContext { now_ms: 60.0 },
                },
            )
            .unwrap();
        assert!(!refused.ok);
    }
}
