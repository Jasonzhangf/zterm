// @chip:circuit-pure
//! Pure policy chips for mobile host bridge admission, device lifecycle projection,
//! host command/event/snapshot validation & generation fencing, permission validation,
//! and desktop workspace persistence schema validation.
//!
//! Zero I/O, zero platform names in code or comments, zero handwritten branches
//! outside `#[cfg(test)]`.

use crate::workspace_split::eval_ws_flag_decode;
use pipeline_runtime::operators::{
    cmp,
    flag_lut::{FlagRow, ANY, IS, NOT},
    logic, mux,
};

pub const L1_MOBILE_DESKTOP_HOST_CHIP_ID: &str = "l1.workspace_projection.mobile_desktop_host";

pub const DEFAULT_DEVICE_LIFECYCLE_SIGNALS: &[&str] = &[
    "foreground-resume",
    "background-entered",
    "memory-warning",
    "low-battery",
    "network-status-change",
];
pub const DEFAULT_HOST_LIFECYCLE_SIGNALS: &[&str] = &["foreground-resume", "background-entered"];
pub const DEFAULT_KNOWN_HOST_COMMANDS: &[&str] = &[
    "session.open",
    "session.close",
    "session.list",
];
pub const DEFAULT_FORBIDDEN_CONTROL_KEYS: &[&str] = &[
    "connected",
    "connectionType",
    "connectivity",
    "debug",
    "health",
    "metadata",
    "provider",
    "retry",
    "scope",
    "snapshot",
    "stopless",
    "servertool",
    "transport",
];
pub const DEFAULT_PERMISSION_KINDS: &[&str] = &[
    "camera",
    "microphone",
    "location",
    "notification",
];
pub const DEFAULT_PERMISSION_STATES: &[&str] = &["granted", "denied", "prompt", "restricted"];
pub const DEFAULT_LOW_BATTERY_THRESHOLD: f64 = 0.2;
pub const DEFAULT_WORKSPACE_SCHEMA_VERSION: u64 = 1;
pub const DEFAULT_SPLIT_RATIO_MIN: f64 = 0.1;
pub const DEFAULT_SPLIT_RATIO_MAX: f64 = 0.9;

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BridgeAdmissionVerdict {
    Admitted = 0,
    MissingCore = 1,
    MissingCapabilities = 2,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AdapterSubscribeVerdict {
    Configured = 0,
    MissingListeners = 1,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AppStateSignal {
    Invalid = 0,
    ForegroundResume = 1,
    BackgroundEntered = 2,
    LowBattery = 3,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostCommandAdmission {
    Admitted = 0,
    EmptyCommandType = 1,
    UnknownCommand = 2,
    EmptyCommandId = 3,
    EmptyCorrelationId = 4,
    MissingParams = 5,
    ControlFieldRejected = 6,
    InvalidGeneration = 7,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostEventAdmission {
    Admitted = 0,
    EmptyEventType = 1,
    MissingPayload = 2,
    ControlFieldRejected = 3,
    InvalidCorrelationId = 4,
    InvalidGeneration = 5,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostSnapshotAdmission {
    Admitted = 0,
    InvalidRevision = 1,
    InvalidData = 2,
    ControlFieldRejected = 3,
    InvalidGeneration = 4,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostGenerationVerdict {
    Accept = 0,
    StaleGeneration = 1,
    IdentityMismatch = 2,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PermissionCheckVerdict {
    Valid = 0,
    InvalidKind = 1,
    InvalidState = 2,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorkspaceTabVerdict {
    Invalid = 0,
    ValidEmptyTarget = 1,
    ValidWithTarget = 2,
}

// @table:decisions id=l1_workspace_projection.mobile_bridge_admission hit=unique
// Wire order: [has_bridge, has_transport, has_lifecycle, has_permissions, has_ime]
pub const DEFAULT_BRIDGE_ADMISSION_ROWS: &[FlagRow<u16, 5>] = &[
    FlagRow { when: [NOT, ANY, ANY, ANY, ANY], out: BridgeAdmissionVerdict::MissingCore as u16 },
    FlagRow { when: [IS, NOT, ANY, ANY, ANY], out: BridgeAdmissionVerdict::MissingCore as u16 },
    FlagRow { when: [IS, IS, NOT, ANY, ANY], out: BridgeAdmissionVerdict::MissingCapabilities as u16 },
    FlagRow { when: [IS, IS, IS, NOT, ANY], out: BridgeAdmissionVerdict::MissingCapabilities as u16 },
    FlagRow { when: [IS, IS, IS, IS, NOT], out: BridgeAdmissionVerdict::MissingCapabilities as u16 },
    FlagRow { when: [IS, IS, IS, IS, IS], out: BridgeAdmissionVerdict::Admitted as u16 },
];

pub const BRIDGE_ADMISSION_LABELS: &[(u16, BridgeAdmissionVerdict)] = &[
    (BridgeAdmissionVerdict::Admitted as u16, BridgeAdmissionVerdict::Admitted),
    (BridgeAdmissionVerdict::MissingCore as u16, BridgeAdmissionVerdict::MissingCore),
    (BridgeAdmissionVerdict::MissingCapabilities as u16, BridgeAdmissionVerdict::MissingCapabilities),
];

// @table:decisions id=l1_workspace_projection.mobile_app_state_projection hit=unique
// Wire order: [has_state, is_active, battery_present, battery_low]
pub const DEFAULT_APP_STATE_PROJECTION_ROWS: &[FlagRow<u16, 4>] = &[
    FlagRow { when: [NOT, ANY, ANY, ANY], out: AppStateSignal::Invalid as u16 },
    FlagRow { when: [IS, NOT, ANY, ANY], out: AppStateSignal::BackgroundEntered as u16 },
    FlagRow { when: [IS, IS, IS, IS], out: AppStateSignal::LowBattery as u16 },
    FlagRow { when: [IS, IS, IS, NOT], out: AppStateSignal::ForegroundResume as u16 },
    FlagRow { when: [IS, IS, NOT, ANY], out: AppStateSignal::ForegroundResume as u16 },
];

pub const APP_STATE_SIGNAL_LABELS: &[(u16, AppStateSignal)] = &[
    (AppStateSignal::Invalid as u16, AppStateSignal::Invalid),
    (AppStateSignal::ForegroundResume as u16, AppStateSignal::ForegroundResume),
    (AppStateSignal::BackgroundEntered as u16, AppStateSignal::BackgroundEntered),
    (AppStateSignal::LowBattery as u16, AppStateSignal::LowBattery),
];

// @table:decisions id=l1_workspace_projection.mobile_host_command_admission hit=unique
// Wire order: [type_ok, known_cmd, id_ok, corr_ok, has_params, control_clean, gen_ok]
pub const DEFAULT_HOST_COMMAND_ROWS: &[FlagRow<u16, 7>] = &[
    FlagRow { when: [NOT, ANY, ANY, ANY, ANY, ANY, ANY], out: HostCommandAdmission::EmptyCommandType as u16 },
    FlagRow { when: [IS, NOT, ANY, ANY, ANY, ANY, ANY], out: HostCommandAdmission::UnknownCommand as u16 },
    FlagRow { when: [IS, IS, NOT, ANY, ANY, ANY, ANY], out: HostCommandAdmission::EmptyCommandId as u16 },
    FlagRow { when: [IS, IS, IS, NOT, ANY, ANY, ANY], out: HostCommandAdmission::EmptyCorrelationId as u16 },
    FlagRow { when: [IS, IS, IS, IS, NOT, ANY, ANY], out: HostCommandAdmission::MissingParams as u16 },
    FlagRow { when: [IS, IS, IS, IS, IS, NOT, ANY], out: HostCommandAdmission::ControlFieldRejected as u16 },
    FlagRow { when: [IS, IS, IS, IS, IS, IS, NOT], out: HostCommandAdmission::InvalidGeneration as u16 },
    FlagRow { when: [IS, IS, IS, IS, IS, IS, IS], out: HostCommandAdmission::Admitted as u16 },
];

pub const HOST_COMMAND_ADMISSION_LABELS: &[(u16, HostCommandAdmission)] = &[
    (HostCommandAdmission::Admitted as u16, HostCommandAdmission::Admitted),
    (HostCommandAdmission::EmptyCommandType as u16, HostCommandAdmission::EmptyCommandType),
    (HostCommandAdmission::UnknownCommand as u16, HostCommandAdmission::UnknownCommand),
    (HostCommandAdmission::EmptyCommandId as u16, HostCommandAdmission::EmptyCommandId),
    (HostCommandAdmission::EmptyCorrelationId as u16, HostCommandAdmission::EmptyCorrelationId),
    (HostCommandAdmission::MissingParams as u16, HostCommandAdmission::MissingParams),
    (HostCommandAdmission::ControlFieldRejected as u16, HostCommandAdmission::ControlFieldRejected),
    (HostCommandAdmission::InvalidGeneration as u16, HostCommandAdmission::InvalidGeneration),
];

// @table:decisions id=l1_workspace_projection.mobile_host_event_admission hit=unique
// Wire order: [type_ok, has_payload, control_clean, corr_valid, gen_ok]
pub const DEFAULT_HOST_EVENT_ROWS: &[FlagRow<u16, 5>] = &[
    FlagRow { when: [NOT, ANY, ANY, ANY, ANY], out: HostEventAdmission::EmptyEventType as u16 },
    FlagRow { when: [IS, NOT, ANY, ANY, ANY], out: HostEventAdmission::MissingPayload as u16 },
    FlagRow { when: [IS, IS, NOT, ANY, ANY], out: HostEventAdmission::ControlFieldRejected as u16 },
    FlagRow { when: [IS, IS, IS, NOT, ANY], out: HostEventAdmission::InvalidCorrelationId as u16 },
    FlagRow { when: [IS, IS, IS, IS, NOT], out: HostEventAdmission::InvalidGeneration as u16 },
    FlagRow { when: [IS, IS, IS, IS, IS], out: HostEventAdmission::Admitted as u16 },
];

pub const HOST_EVENT_ADMISSION_LABELS: &[(u16, HostEventAdmission)] = &[
    (HostEventAdmission::Admitted as u16, HostEventAdmission::Admitted),
    (HostEventAdmission::EmptyEventType as u16, HostEventAdmission::EmptyEventType),
    (HostEventAdmission::MissingPayload as u16, HostEventAdmission::MissingPayload),
    (HostEventAdmission::ControlFieldRejected as u16, HostEventAdmission::ControlFieldRejected),
    (HostEventAdmission::InvalidCorrelationId as u16, HostEventAdmission::InvalidCorrelationId),
    (HostEventAdmission::InvalidGeneration as u16, HostEventAdmission::InvalidGeneration),
];

// @table:decisions id=l1_workspace_projection.mobile_host_snapshot_admission hit=unique
// Wire order: [rev_ok, data_ok, control_clean, gen_ok]
pub const DEFAULT_HOST_SNAPSHOT_ROWS: &[FlagRow<u16, 4>] = &[
    FlagRow { when: [NOT, ANY, ANY, ANY], out: HostSnapshotAdmission::InvalidRevision as u16 },
    FlagRow { when: [IS, NOT, ANY, ANY], out: HostSnapshotAdmission::InvalidData as u16 },
    FlagRow { when: [IS, IS, NOT, ANY], out: HostSnapshotAdmission::ControlFieldRejected as u16 },
    FlagRow { when: [IS, IS, IS, NOT], out: HostSnapshotAdmission::InvalidGeneration as u16 },
    FlagRow { when: [IS, IS, IS, IS], out: HostSnapshotAdmission::Admitted as u16 },
];

pub const HOST_SNAPSHOT_ADMISSION_LABELS: &[(u16, HostSnapshotAdmission)] = &[
    (HostSnapshotAdmission::Admitted as u16, HostSnapshotAdmission::Admitted),
    (HostSnapshotAdmission::InvalidRevision as u16, HostSnapshotAdmission::InvalidRevision),
    (HostSnapshotAdmission::InvalidData as u16, HostSnapshotAdmission::InvalidData),
    (HostSnapshotAdmission::ControlFieldRejected as u16, HostSnapshotAdmission::ControlFieldRejected),
    (HostSnapshotAdmission::InvalidGeneration as u16, HostSnapshotAdmission::InvalidGeneration),
];

// @table:decisions id=l1_workspace_projection.mobile_host_generation_fence hit=unique
// Wire order: [ge_current, require_exact, identity_matches]
pub const DEFAULT_HOST_GENERATION_ROWS: &[FlagRow<u16, 3>] = &[
    FlagRow { when: [NOT, ANY, ANY], out: HostGenerationVerdict::StaleGeneration as u16 },
    FlagRow { when: [IS, IS, NOT], out: HostGenerationVerdict::IdentityMismatch as u16 },
    FlagRow { when: [IS, IS, IS], out: HostGenerationVerdict::Accept as u16 },
    FlagRow { when: [IS, NOT, ANY], out: HostGenerationVerdict::Accept as u16 },
];

pub const HOST_GENERATION_LABELS: &[(u16, HostGenerationVerdict)] = &[
    (HostGenerationVerdict::Accept as u16, HostGenerationVerdict::Accept),
    (HostGenerationVerdict::StaleGeneration as u16, HostGenerationVerdict::StaleGeneration),
    (HostGenerationVerdict::IdentityMismatch as u16, HostGenerationVerdict::IdentityMismatch),
];

// @table:decisions id=l1_workspace_projection.mobile_permission_check hit=unique
// Wire order: [kind_valid, state_valid]
pub const DEFAULT_PERMISSION_CHECK_ROWS: &[FlagRow<u16, 2>] = &[
    FlagRow { when: [NOT, ANY], out: PermissionCheckVerdict::InvalidKind as u16 },
    FlagRow { when: [IS, NOT], out: PermissionCheckVerdict::InvalidState as u16 },
    FlagRow { when: [IS, IS], out: PermissionCheckVerdict::Valid as u16 },
];

pub const PERMISSION_CHECK_LABELS: &[(u16, PermissionCheckVerdict)] = &[
    (PermissionCheckVerdict::Valid as u16, PermissionCheckVerdict::Valid),
    (PermissionCheckVerdict::InvalidKind as u16, PermissionCheckVerdict::InvalidKind),
    (PermissionCheckVerdict::InvalidState as u16, PermissionCheckVerdict::InvalidState),
];

// @table:decisions id=l1_workspace_projection.desktop_workspace_tab_check hit=unique
// Wire order: [id_and_title_ok, has_target, target_valid]
pub const DEFAULT_WORKSPACE_TAB_CHECK_ROWS: &[FlagRow<u16, 3>] = &[
    FlagRow { when: [NOT, ANY, ANY], out: WorkspaceTabVerdict::Invalid as u16 },
    FlagRow { when: [IS, NOT, ANY], out: WorkspaceTabVerdict::ValidEmptyTarget as u16 },
    FlagRow { when: [IS, IS, NOT], out: WorkspaceTabVerdict::Invalid as u16 },
    FlagRow { when: [IS, IS, IS], out: WorkspaceTabVerdict::ValidWithTarget as u16 },
];

pub const WORKSPACE_TAB_CHECK_LABELS: &[(u16, WorkspaceTabVerdict)] = &[
    (WorkspaceTabVerdict::Invalid as u16, WorkspaceTabVerdict::Invalid),
    (WorkspaceTabVerdict::ValidEmptyTarget as u16, WorkspaceTabVerdict::ValidEmptyTarget),
    (WorkspaceTabVerdict::ValidWithTarget as u16, WorkspaceTabVerdict::ValidWithTarget),
];

#[derive(Debug, Clone, Copy)]
pub struct MobileDesktopHostPolicy<'a> {
    pub bridge_rows: &'a [FlagRow<u16, 5>],
    pub app_state_rows: &'a [FlagRow<u16, 4>],
    pub command_rows: &'a [FlagRow<u16, 7>],
    pub event_rows: &'a [FlagRow<u16, 5>],
    pub snapshot_rows: &'a [FlagRow<u16, 4>],
    pub generation_rows: &'a [FlagRow<u16, 3>],
    pub permission_rows: &'a [FlagRow<u16, 2>],
    pub workspace_tab_rows: &'a [FlagRow<u16, 3>],
    pub device_signals: &'a [&'a str],
    pub host_signals: &'a [&'a str],
    pub known_commands: &'a [&'a str],
    pub forbidden_control_keys: &'a [&'a str],
    pub permission_kinds: &'a [&'a str],
    pub permission_states: &'a [&'a str],
    pub low_battery_threshold: f64,
    pub workspace_schema_version: u64,
    pub split_ratio_min: f64,
    pub split_ratio_max: f64,
}

pub const DEFAULT_MOBILE_DESKTOP_HOST_POLICY: MobileDesktopHostPolicy<'static> =
    MobileDesktopHostPolicy {
        bridge_rows: DEFAULT_BRIDGE_ADMISSION_ROWS,
        app_state_rows: DEFAULT_APP_STATE_PROJECTION_ROWS,
        command_rows: DEFAULT_HOST_COMMAND_ROWS,
        event_rows: DEFAULT_HOST_EVENT_ROWS,
        snapshot_rows: DEFAULT_HOST_SNAPSHOT_ROWS,
        generation_rows: DEFAULT_HOST_GENERATION_ROWS,
        permission_rows: DEFAULT_PERMISSION_CHECK_ROWS,
        workspace_tab_rows: DEFAULT_WORKSPACE_TAB_CHECK_ROWS,
        device_signals: DEFAULT_DEVICE_LIFECYCLE_SIGNALS,
        host_signals: DEFAULT_HOST_LIFECYCLE_SIGNALS,
        known_commands: DEFAULT_KNOWN_HOST_COMMANDS,
        forbidden_control_keys: DEFAULT_FORBIDDEN_CONTROL_KEYS,
        permission_kinds: DEFAULT_PERMISSION_KINDS,
        permission_states: DEFAULT_PERMISSION_STATES,
        low_battery_threshold: DEFAULT_LOW_BATTERY_THRESHOLD,
        workspace_schema_version: DEFAULT_WORKSPACE_SCHEMA_VERSION,
        split_ratio_min: DEFAULT_SPLIT_RATIO_MIN,
        split_ratio_max: DEFAULT_SPLIT_RATIO_MAX,
    };

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HostCommandCheckIn<'a> {
    pub command_type: &'a str,
    pub command_id: &'a str,
    pub correlation_id: &'a str,
    pub has_params: bool,
    pub has_control_key: bool,
    pub generation: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HostEventCheckIn<'a> {
    pub event_type: &'a str,
    pub has_payload: bool,
    pub has_control_key: bool,
    pub correlation_id_valid: bool,
    pub generation: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HostGenerationCheckIn {
    pub current_generation: i64,
    pub expected_generation: i64,
    pub incoming_generation: i64,
    pub command_id_matches: bool,
    pub require_exact_match: bool,
}

const _: () = assert!(core::mem::size_of::<HostCommandCheckIn<'_>>() <= 128);
const _: () = assert!(core::mem::size_of::<HostEventCheckIn<'_>>() <= 128);
const _: () = assert!(core::mem::size_of::<HostGenerationCheckIn>() <= 128);

fn is_non_empty(raw: &str) -> bool {
    logic::not(raw.trim().is_empty())
}

pub fn admit_native_bridges(
    policy: &MobileDesktopHostPolicy<'_>,
    has_bridge: bool,
    has_transport: bool,
    has_lifecycle: bool,
    has_permissions: bool,
    has_ime: bool,
) -> Result<BridgeAdmissionVerdict, &'static str> {
    eval_ws_flag_decode(
        policy.bridge_rows,
        [has_bridge, has_transport, has_lifecycle, has_permissions, has_ime],
        BRIDGE_ADMISSION_LABELS,
        BridgeAdmissionVerdict::MissingCore,
    )
}

pub fn validate_adapter_subscribe(
    has_on_message: bool,
    has_off_message: bool,
) -> AdapterSubscribeVerdict {
    mux::mux2(
        logic::and(has_on_message, has_off_message),
        AdapterSubscribeVerdict::Configured,
        AdapterSubscribeVerdict::MissingListeners,
    )
}

pub fn is_device_lifecycle_signal(policy: &MobileDesktopHostPolicy<'_>, value: &str) -> bool {
    policy.device_signals.contains(&value)
}

pub fn is_host_lifecycle_signal(policy: &MobileDesktopHostPolicy<'_>, value: &str) -> bool {
    policy.host_signals.contains(&value)
}

pub fn project_app_state_change(
    policy: &MobileDesktopHostPolicy<'_>,
    has_state: bool,
    is_active: bool,
    battery_level: Option<f64>,
) -> Result<AppStateSignal, &'static str> {
    let battery_present = battery_level.is_some();
    let battery_low = battery_level
        .map_or(false, |lvl| logic::and(lvl.is_finite(), lvl < policy.low_battery_threshold));
    eval_ws_flag_decode(
        policy.app_state_rows,
        [has_state, is_active, battery_present, battery_low],
        APP_STATE_SIGNAL_LABELS,
        AppStateSignal::Invalid,
    )
}

pub fn find_forbidden_control_key<'a>(
    policy: &MobileDesktopHostPolicy<'_>,
    key: &'a str,
) -> Option<&'a str> {
    mux::mux2(policy.forbidden_control_keys.contains(&key), Some(key), None)
}

pub fn validate_host_command(
    policy: &MobileDesktopHostPolicy<'_>,
    input: HostCommandCheckIn<'_>,
) -> Result<HostCommandAdmission, &'static str> {
    let type_ok = is_non_empty(input.command_type);
    let known_cmd = policy.known_commands.contains(&input.command_type);
    let id_ok = is_non_empty(input.command_id);
    let corr_ok = is_non_empty(input.correlation_id);
    let control_clean = logic::not(input.has_control_key);
    let gen_ok = input.generation >= 1;
    eval_ws_flag_decode(
        policy.command_rows,
        [
            type_ok,
            known_cmd,
            id_ok,
            corr_ok,
            input.has_params,
            control_clean,
            gen_ok,
        ],
        HOST_COMMAND_ADMISSION_LABELS,
        HostCommandAdmission::EmptyCommandType,
    )
}

pub fn validate_host_event(
    policy: &MobileDesktopHostPolicy<'_>,
    input: HostEventCheckIn<'_>,
) -> Result<HostEventAdmission, &'static str> {
    eval_ws_flag_decode(
        policy.event_rows,
        [
            is_non_empty(input.event_type),
            input.has_payload,
            logic::not(input.has_control_key),
            input.correlation_id_valid,
            input.generation >= 1,
        ],
        HOST_EVENT_ADMISSION_LABELS,
        HostEventAdmission::EmptyEventType,
    )
}

pub fn validate_host_snapshot(
    policy: &MobileDesktopHostPolicy<'_>,
    revision: i64,
    has_object_data: bool,
    has_control_key: bool,
    generation: i64,
) -> Result<HostSnapshotAdmission, &'static str> {
    eval_ws_flag_decode(
        policy.snapshot_rows,
        [
            revision >= 0,
            has_object_data,
            logic::not(has_control_key),
            generation >= 1,
        ],
        HOST_SNAPSHOT_ADMISSION_LABELS,
        HostSnapshotAdmission::InvalidRevision,
    )
}

pub fn check_host_generation(
    policy: &MobileDesktopHostPolicy<'_>,
    input: HostGenerationCheckIn,
) -> Result<HostGenerationVerdict, &'static str> {
    let ge_current = input.incoming_generation >= input.current_generation;
    let identity_ok = logic::and(
        input.incoming_generation == input.expected_generation,
        input.command_id_matches,
    );
    eval_ws_flag_decode(
        policy.generation_rows,
        [ge_current, input.require_exact_match, identity_ok],
        HOST_GENERATION_LABELS,
        HostGenerationVerdict::StaleGeneration,
    )
}

pub fn validate_permission_kind(policy: &MobileDesktopHostPolicy<'_>, kind: &str) -> bool {
    policy.permission_kinds.contains(&kind)
}

pub fn validate_permission_state(policy: &MobileDesktopHostPolicy<'_>, state: &str) -> bool {
    policy.permission_states.contains(&state)
}

pub fn project_permission_status(
    policy: &MobileDesktopHostPolicy<'_>,
    kind: &str,
    state: &str,
) -> Result<PermissionCheckVerdict, &'static str> {
    eval_ws_flag_decode(
        policy.permission_rows,
        [
            validate_permission_kind(policy, kind),
            validate_permission_state(policy, state),
        ],
        PERMISSION_CHECK_LABELS,
        PermissionCheckVerdict::InvalidKind,
    )
}

pub fn is_supported_workspace_schema_version(
    policy: &MobileDesktopHostPolicy<'_>,
    version: u64,
) -> bool {
    cmp::eq(version, policy.workspace_schema_version)
}

pub fn validate_terminal_target(
    bridge_host: &str,
    bridge_port: f64,
    session_name: &str,
) -> Option<(String, u32, String)> {
    let host_trim = bridge_host.trim();
    let session_trim = session_name.trim();
    let port_ok = logic::and(bridge_port.is_finite(), bridge_port > 0.0);
    let ok = logic::and3(is_non_empty(host_trim), port_ok, is_non_empty(session_trim));
    mux::mux2_owned(
        ok,
        Some((host_trim.to_owned(), bridge_port.floor() as u32, session_trim.to_owned())),
        None,
    )
}

pub fn validate_workspace_tab(
    policy: &MobileDesktopHostPolicy<'_>,
    tab_id: &str,
    has_title: bool,
    has_target: bool,
    target_valid: bool,
) -> Result<WorkspaceTabVerdict, &'static str> {
    let id_and_title_ok = logic::and(is_non_empty(tab_id), has_title);
    eval_ws_flag_decode(
        policy.workspace_tab_rows,
        [id_and_title_ok, has_target, target_valid],
        WORKSPACE_TAB_CHECK_LABELS,
        WorkspaceTabVerdict::Invalid,
    )
}

pub fn validate_split_node(
    policy: &MobileDesktopHostPolicy<'_>,
    direction: &str,
    ratio: f64,
    has_first: bool,
    has_second: bool,
) -> Option<(&'static str, f64)> {
    let dir_opt = mux::mux2(
        cmp::eq(direction, "row"),
        Some("row"),
        mux::mux2(cmp::eq(direction, "column"), Some("column"), None),
    );
    let ratio_ok = ratio.is_finite();
    let ok = logic::and3(dir_opt.is_some(), ratio_ok, logic::and(has_first, has_second));
    let lo = policy.split_ratio_min.min(policy.split_ratio_max);
    let hi = policy.split_ratio_max.max(policy.split_ratio_min);
    let clamped = ratio.max(lo).min(hi);
    mux::mux2(ok, dir_opt.map(|d| (d, clamped)), None)
}

pub fn validate_leaf_node(pane_id: &str, tab_count: usize, all_tabs_valid: bool) -> bool {
    logic::and3(is_non_empty(pane_id), tab_count > 0, all_tabs_valid)
}

pub fn select_active_tab_id<'a>(tab_ids: &'a [&'a str], requested: &str) -> Option<&'a str> {
    let trimmed = requested.trim();
    tab_ids
        .iter()
        .copied()
        .find(|id| *id == trimmed)
        .or_else(|| tab_ids.first().copied())
}

pub fn resolve_hydrated_pane_ids<'a>(
    leaf_ids: &'a [&'a str],
    requested_active: &str,
    requested_zoomed: &str,
) -> (Option<&'a str>, Option<&'a str>) {
    let active = leaf_ids
        .iter()
        .copied()
        .find(|id| *id == requested_active)
        .or_else(|| leaf_ids.first().copied());
    let zoomed = mux::mux2(
        is_non_empty(requested_zoomed),
        leaf_ids.iter().copied().find(|id| *id == requested_zoomed),
        None,
    );
    (active, zoomed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bridge_admission_adapter_and_lifecycle_plus_table_swap() {
        let pol = &DEFAULT_MOBILE_DESKTOP_HOST_POLICY;
        assert_eq!(admit_native_bridges(pol, true, true, true, true, true), Ok(BridgeAdmissionVerdict::Admitted));
        assert_eq!(admit_native_bridges(pol, false, true, true, true, true), Ok(BridgeAdmissionVerdict::MissingCore));
        assert_eq!(admit_native_bridges(pol, true, true, false, true, true), Ok(BridgeAdmissionVerdict::MissingCapabilities));
        assert_eq!(validate_adapter_subscribe(true, true), AdapterSubscribeVerdict::Configured);
        assert_eq!(validate_adapter_subscribe(true, false), AdapterSubscribeVerdict::MissingListeners);
        assert!(is_device_lifecycle_signal(pol, "low-battery"));
        assert!(!is_host_lifecycle_signal(pol, "low-battery"));
        assert_eq!(project_app_state_change(pol, false, true, None), Ok(AppStateSignal::Invalid));
        assert_eq!(project_app_state_change(pol, true, false, Some(0.1)), Ok(AppStateSignal::BackgroundEntered));
        assert_eq!(project_app_state_change(pol, true, true, Some(0.15)), Ok(AppStateSignal::LowBattery));
        assert_eq!(project_app_state_change(pol, true, true, Some(0.5)), Ok(AppStateSignal::ForegroundResume));

        // Table-swap: raise low battery threshold to 0.6
        let strict_bat = MobileDesktopHostPolicy {
            low_battery_threshold: 0.6,
            ..*pol
        };
        assert_eq!(project_app_state_change(&strict_bat, true, true, Some(0.5)), Ok(AppStateSignal::LowBattery));
    }

    #[test]
    fn host_contract_validation_generation_and_permissions() {
        let pol = &DEFAULT_MOBILE_DESKTOP_HOST_POLICY;
        let cmd = HostCommandCheckIn {
            command_type: "session.open",
            command_id: "c1",
            correlation_id: "r1",
            has_params: true,
            has_control_key: false,
            generation: 1,
        };
        assert_eq!(validate_host_command(pol, cmd), Ok(HostCommandAdmission::Admitted));
        assert_eq!(
            validate_host_command(pol, HostCommandCheckIn { command_type: "evil.op", ..cmd }),
            Ok(HostCommandAdmission::UnknownCommand)
        );
        assert_eq!(
            validate_host_command(pol, HostCommandCheckIn { has_control_key: true, ..cmd }),
            Ok(HostCommandAdmission::ControlFieldRejected)
        );
        assert_eq!(find_forbidden_control_key(pol, "transport"), Some("transport"));
        assert_eq!(find_forbidden_control_key(pol, "sessionName"), None);

        assert_eq!(
            validate_host_event(
                pol,
                HostEventCheckIn {
                    event_type: "term.out",
                    has_payload: true,
                    has_control_key: false,
                    correlation_id_valid: true,
                    generation: 2,
                },
            ),
            Ok(HostEventAdmission::Admitted)
        );
        assert_eq!(validate_host_snapshot(pol, 0, true, false, 1), Ok(HostSnapshotAdmission::Admitted));
        assert_eq!(validate_host_snapshot(pol, -1, true, false, 1), Ok(HostSnapshotAdmission::InvalidRevision));

        assert_eq!(
            check_host_generation(
                pol,
                HostGenerationCheckIn {
                    current_generation: 5,
                    expected_generation: 6,
                    incoming_generation: 4,
                    command_id_matches: true,
                    require_exact_match: true,
                },
            ),
            Ok(HostGenerationVerdict::StaleGeneration)
        );
        assert_eq!(
            check_host_generation(
                pol,
                HostGenerationCheckIn {
                    current_generation: 5,
                    expected_generation: 6,
                    incoming_generation: 6,
                    command_id_matches: false,
                    require_exact_match: true,
                },
            ),
            Ok(HostGenerationVerdict::IdentityMismatch)
        );

        assert_eq!(project_permission_status(pol, "camera", "granted"), Ok(PermissionCheckVerdict::Valid));
        assert_eq!(project_permission_status(pol, "bluetooth", "granted"), Ok(PermissionCheckVerdict::InvalidKind));
        assert_eq!(project_permission_status(pol, "camera", "unknown"), Ok(PermissionCheckVerdict::InvalidState));
    }

    #[test]
    fn desktop_workspace_persistence_validation_and_table_swap() {
        let pol = &DEFAULT_MOBILE_DESKTOP_HOST_POLICY;
        assert!(is_supported_workspace_schema_version(pol, 1));
        assert!(!is_supported_workspace_schema_version(pol, 2));
        assert_eq!(
            validate_terminal_target(" 127.0.0.1 ", 3333.9, " main "),
            Some(("127.0.0.1".to_owned(), 3333, "main".to_owned()))
        );
        assert_eq!(validate_terminal_target("", 3333.0, "main"), None);
        assert_eq!(validate_workspace_tab(pol, "t1", true, false, false), Ok(WorkspaceTabVerdict::ValidEmptyTarget));
        assert_eq!(validate_workspace_tab(pol, "t1", true, true, false), Ok(WorkspaceTabVerdict::Invalid));
        assert_eq!(validate_workspace_tab(pol, "t1", true, true, true), Ok(WorkspaceTabVerdict::ValidWithTarget));
        assert_eq!(validate_split_node(pol, "row", 0.99, true, true), Some(("row", 0.9)));
        assert_eq!(validate_split_node(pol, "diag", 0.5, true, true), None);
        assert!(validate_leaf_node("p1", 1, true));
        assert!(!validate_leaf_node("p1", 0, true));
        assert_eq!(select_active_tab_id(&["t1", "t2"], " t2 "), Some("t2"));
        assert_eq!(select_active_tab_id(&["t1", "t2"], "missing"), Some("t1"));
        assert_eq!(resolve_hydrated_pane_ids(&["p1", "p2"], "p9", "p2"), (Some("p1"), Some("p2")));

        // Table-swap: change split ratio clamp bounds
        let tight = MobileDesktopHostPolicy {
            split_ratio_min: 0.3,
            split_ratio_max: 0.7,
            ..*pol
        };
        assert_eq!(validate_split_node(&tight, "column", 0.05, true, true), Some(("column", 0.3)));
        assert_eq!(validate_split_node(&tight, "column", 0.95, true, true), Some(("column", 0.7)));
    }
}
