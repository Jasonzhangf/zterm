//! Cold-path JSON dispatch handlers for Wave A2 terminal ops (`35..=38`):
//! `layout_profile`, `quickbar_mic_label`, `tmux_picker_policy`, and `live_tui_runtime_policy`.

use serde::{Deserialize, Serialize};
use zterm_v3_l1_terminal_buffer::{
    eval_live_tui_runtime_policy, eval_tmux_picker_policy, normalize_session_group_layout_mode,
    resolve_session_group_layout_axis, resolve_session_group_layout_label,
    resolve_terminal_layout_profile_kind, resolve_virtual_mic_tool_label,
    AppDeepLinkRouteAction, LiveTuiHostSourceKind, LiveTuiOp, LiveTuiProfileRestoreAction,
    LiveTuiProfileSaveAction, LiveTuiRuntimeRequest, LiveTuiRuntimeResponse, LiveTuiToolRoute,
    SessionGroupLayoutAxis, SessionGroupLayoutMode, TerminalLayoutProfileKind,
    TmuxPickerCreateAction, TmuxPickerOp, TmuxPickerRefreshAction, TmuxPickerRenameAction,
    TmuxPickerRequest, TmuxPickerResponse, TmuxPickerRowClickMode, TmuxPickerRowPrimaryAction,
    DEFAULT_LIVE_TUI_RUNTIME_POLICY, DEFAULT_TMUX_PICKER_POLICY,
};

use crate::cold_ops::{run_json, ERR_BAD_INPUT};

pub const COLD_OP_TERMINAL_LAYOUT_PROFILE_RESOLVE: u32 = 35;
pub const COLD_OP_TERMINAL_QUICKBAR_MIC_LABEL: u32 = 36;
pub const COLD_OP_TMUX_PICKER_POLICY_EVAL: u32 = 37;
pub const COLD_OP_LIVE_TUI_RUNTIME_POLICY_EVAL: u32 = 38;

macro_rules! term_enum {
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

term_enum!(WireLayoutMode <-> SessionGroupLayoutMode { Auto, Horizontal, Vertical });
term_enum!(WireLayoutAxis <-> SessionGroupLayoutAxis { Horizontal, Vertical });
term_enum!(WireProfileKind <-> TerminalLayoutProfileKind {
    SinglePane, PhonePortraitVerticalGroup, TabletPortraitHorizontalGroup,
    SplitDefault, SplitLandscape,
});
term_enum!(WireTmuxPickerOp <-> TmuxPickerOp { Refresh, Create, Rename, RowView });
term_enum!(WirePickerRefreshAction <-> TmuxPickerRefreshAction {
    RejectMissingHostRelayHint, RejectMissingHostDirectHint,
    RejectMissingAuthToken, ExecuteRemoteDiscovery,
});
term_enum!(WirePickerCreateAction <-> TmuxPickerCreateAction {
    RejectMissingTarget, RejectEmptySessionName, CreateAndOpenHerdr, CreateAndRefreshTmux,
});
term_enum!(WirePickerRenameAction <-> TmuxPickerRenameAction {
    IgnoreEmptyOrNoTarget, DismissUnchangedOpenTab, CommitOpenTabRename,
    IgnoreUnchangedRemoteSession, ExecuteRemoteSessionRename,
});
term_enum!(WirePickerClickMode <-> TmuxPickerRowClickMode {
    IgnoreMissingRemote, SwitchAndCloseOpenTab, ToggleRemoteSelection,
});
term_enum!(WirePickerPrimaryAction <-> TmuxPickerRowPrimaryAction {
    NoneMissingRemote, EnterOpenTab, OpenRemoteSession,
});
term_enum!(WireLiveTuiOp <-> LiveTuiOp {
    ToolActionRoute, HostSourceProjection, ProfileSaveTab,
    ProfileRestoreTab, DeepLinkSessionRoute,
});
term_enum!(WireToolRoute <-> LiveTuiToolRoute {
    OpenFileTransfer, TriggerImagePicker, ResumeTransport, RequestRemoteScreenshot,
    OpenScheduleSheet, SendAnsiSequence, OpenShortcutEditor, OpenQuickActionEditor, Noop,
});
term_enum!(WireHostSource <-> LiveTuiHostSourceKind { Relay, Bridge, Saved });
term_enum!(WireSaveAction <-> LiveTuiProfileSaveAction {
    RejectRexBackend, RejectUnsavedHost, AdmitSaveTab,
});
term_enum!(WireRestoreAction <-> LiveTuiProfileRestoreAction {
    RejectUnsupportedTargetType, RejectMissingHost, RejectMissingRexIdentity, AdmitRestoreTab,
});
term_enum!(WireDeepLinkAction <-> AppDeepLinkRouteAction {
    IgnoreEmpty, SwitchExistingSession, OpenHostTmuxSession,
    WarnMissingChannelSession, WarnMissingTargetSession,
});

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LayoutProfileReq {
    viewport_width: i32,
    viewport_height: i32,
    #[serde(default)]
    landscape: Option<bool>,
    #[serde(default)]
    raw_mode: String,
    #[serde(default)]
    split_visible: bool,
    #[serde(default)]
    session_group_visible: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LayoutProfileResp {
    mode: WireLayoutMode,
    mode_label: String,
    axis: WireLayoutAxis,
    profile_kind: WireProfileKind,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MicLabelReq {
    virtual_mic_active: bool,
    virtual_mic_pending: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct MicLabelResp {
    label: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TmuxPickerReq {
    op: WireTmuxPickerOp,
    #[serde(default)]
    bridge_host: String,
    #[serde(default)]
    auth_token: Option<String>,
    #[serde(default)]
    raw_name: String,
    #[serde(default)]
    previous_name: String,
    #[serde(default)]
    relay_enabled: bool,
    #[serde(default)]
    can_use_relay_transport: bool,
    #[serde(default)]
    is_herdr_backend: bool,
    #[serde(default)]
    has_target: bool,
    #[serde(default)]
    is_open_tab_kind: bool,
    #[serde(default)]
    remote_present: bool,
    #[serde(default)]
    has_open_tab: bool,
    #[serde(default)]
    is_active_tab: bool,
}

#[derive(Serialize)]
#[serde(tag = "op", rename_all = "kebab-case")]
enum TmuxPickerResp {
    #[serde(rename_all = "camelCase")]
    Refresh {
        action: WirePickerRefreshAction,
        error_message: Option<String>,
        allowed: bool,
    },
    #[serde(rename_all = "camelCase")]
    Create {
        action: WirePickerCreateAction,
        session_name: String,
        error_message: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Rename {
        action: WirePickerRenameAction,
        normalized_name: String,
    },
    #[serde(rename_all = "camelCase")]
    RowView {
        missing_remote: bool,
        open_status: String,
        show_checkbox: bool,
        click_mode: WirePickerClickMode,
        primary_action: WirePickerPrimaryAction,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LiveTuiReq {
    op: WireLiveTuiOp,
    #[serde(default)]
    primary: String,
    #[serde(default)]
    secondary: String,
    #[serde(default)]
    tertiary: String,
    #[serde(default)]
    opt_a: Option<String>,
    #[serde(default)]
    opt_b: Option<String>,
    #[serde(default)]
    flag_a: bool,
}

#[derive(Serialize)]
#[serde(tag = "op", rename_all = "kebab-case")]
enum LiveTuiResp {
    #[serde(rename_all = "camelCase")]
    ToolActionRoute {
        route: WireToolRoute,
        ansi_sequence: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    HostSourceProjection {
        source: WireHostSource,
    },
    #[serde(rename_all = "camelCase")]
    ProfileSaveTab {
        action: WireSaveAction,
    },
    #[serde(rename_all = "camelCase")]
    ProfileRestoreTab {
        action: WireRestoreAction,
    },
    #[serde(rename_all = "camelCase")]
    DeepLinkSessionRoute {
        action: WireDeepLinkAction,
        target_key: String,
        session_name: String,
        matching_session_id: Option<String>,
        warning_title: String,
        warning_message: Option<String>,
    },
}

/// Dispatches Wave A2 terminal cold opcodes (`35..=38`). Returns `None` if unrecognized.
pub(crate) fn dispatch_terminal_op(op_code: u32, req_bytes: &[u8]) -> Option<Result<Vec<u8>, i32>> {
    match op_code {
        COLD_OP_TERMINAL_LAYOUT_PROFILE_RESOLVE => Some(run_json(req_bytes, |req: LayoutProfileReq| {
            let mode = normalize_session_group_layout_mode(&req.raw_mode);
            let mode_label = resolve_session_group_layout_label(mode).to_owned();
            let axis = resolve_session_group_layout_axis(
                req.viewport_width,
                req.viewport_height,
                req.landscape,
                mode,
            )
            .map_err(|_| ERR_BAD_INPUT)?;
            let eff_landscape = req.landscape.unwrap_or(req.viewport_width >= req.viewport_height);
            let profile_kind = resolve_terminal_layout_profile_kind(
                req.split_visible,
                eff_landscape,
                req.session_group_visible,
                axis,
            )
            .map_err(|_| ERR_BAD_INPUT)?;
            Ok(LayoutProfileResp {
                mode: mode.into(),
                mode_label,
                axis: axis.into(),
                profile_kind: profile_kind.into(),
            })
        })),
        COLD_OP_TERMINAL_QUICKBAR_MIC_LABEL => Some(run_json(req_bytes, |req: MicLabelReq| {
            let label = resolve_virtual_mic_tool_label(
                req.virtual_mic_active,
                req.virtual_mic_pending,
            )
            .map_err(|_| ERR_BAD_INPUT)?
            .to_owned();
            Ok(MicLabelResp { label })
        })),
        COLD_OP_TMUX_PICKER_POLICY_EVAL => Some(run_json(req_bytes, |req: TmuxPickerReq| {
            let out = eval_tmux_picker_policy(
                &DEFAULT_TMUX_PICKER_POLICY,
                TmuxPickerRequest {
                    op: req.op.into(),
                    bridge_host: &req.bridge_host,
                    auth_token: req.auth_token.as_deref(),
                    raw_name: &req.raw_name,
                    previous_name: &req.previous_name,
                    relay_enabled: req.relay_enabled,
                    can_use_relay_transport: req.can_use_relay_transport,
                    is_herdr_backend: req.is_herdr_backend,
                    has_target: req.has_target,
                    is_open_tab_kind: req.is_open_tab_kind,
                    remote_present: req.remote_present,
                    has_open_tab: req.has_open_tab,
                    is_active_tab: req.is_active_tab,
                },
            )
            .map_err(|_| ERR_BAD_INPUT)?;
            Ok(match out {
                TmuxPickerResponse::Refresh { action, error_message, allowed } => TmuxPickerResp::Refresh {
                    action: action.into(),
                    error_message: error_message.map(str::to_owned),
                    allowed,
                },
                TmuxPickerResponse::Create { action, session_name, error_message } => TmuxPickerResp::Create {
                    action: action.into(),
                    session_name,
                    error_message: error_message.map(str::to_owned),
                },
                TmuxPickerResponse::Rename { action, normalized_name } => TmuxPickerResp::Rename {
                    action: action.into(),
                    normalized_name,
                },
                TmuxPickerResponse::RowView { missing_remote, open_status, show_checkbox, click_mode, primary_action } => {
                    TmuxPickerResp::RowView {
                        missing_remote,
                        open_status: open_status.to_owned(),
                        show_checkbox,
                        click_mode: click_mode.into(),
                        primary_action: primary_action.into(),
                    }
                }
            })
        })),
        COLD_OP_LIVE_TUI_RUNTIME_POLICY_EVAL => Some(run_json(req_bytes, |req: LiveTuiReq| {
            let out = eval_live_tui_runtime_policy(
                &DEFAULT_LIVE_TUI_RUNTIME_POLICY,
                LiveTuiRuntimeRequest {
                    op: req.op.into(),
                    primary: &req.primary,
                    secondary: &req.secondary,
                    tertiary: &req.tertiary,
                    opt_a: req.opt_a.as_deref(),
                    opt_b: req.opt_b.as_deref(),
                    flag_a: req.flag_a,
                },
            )
            .map_err(|_| ERR_BAD_INPUT)?;
            Ok(match out {
                LiveTuiRuntimeResponse::ToolActionRoute { route, ansi_sequence } => LiveTuiResp::ToolActionRoute {
                    route: route.into(),
                    ansi_sequence: ansi_sequence.map(str::to_owned),
                },
                LiveTuiRuntimeResponse::HostSourceProjection { source } => LiveTuiResp::HostSourceProjection {
                    source: source.into(),
                },
                LiveTuiRuntimeResponse::ProfileSaveTab { action } => LiveTuiResp::ProfileSaveTab {
                    action: action.into(),
                },
                LiveTuiRuntimeResponse::ProfileRestoreTab { action } => LiveTuiResp::ProfileRestoreTab {
                    action: action.into(),
                },
                LiveTuiRuntimeResponse::DeepLinkSessionRoute {
                    action, target_key, session_name, matching_session_id, warning_title, warning_message,
                } => LiveTuiResp::DeepLinkSessionRoute {
                    action: action.into(),
                    target_key,
                    session_name,
                    matching_session_id,
                    warning_title: warning_title.to_owned(),
                    warning_message,
                },
            })
        })),
        _ => None,
    }
}
