// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure CLI terminal-session command routing, connection-event routing,
//! exit synthesis and stage-failure policy circuits.
//!
//! Migrated from `packages/cli/src/operators/cli-terminal-session-chips.ts`.
//! Cold tables flow through the request; production code is zero handwritten
//! `if` / `match` and composes `pipeline_runtime::operators`.

use zterm_chip_wrapper::zterm_chips_typed;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::operators::lut;
use pipeline_runtime::operators::mux;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default)]
pub struct CliTerminalSessionColdPolicy;

pub const DEFAULT_CLI_TERMINAL_SESSION_COLD_POLICY: CliTerminalSessionColdPolicy =
    CliTerminalSessionColdPolicy;

fn decide_unique<F, O>(rows: &[F], pred: impl Fn(&F) -> bool, map: impl Fn(&F) -> O) -> Result<O, String> {
    lut::lookup_unique(rows, pred)
        .map(|row| map(row))
        .map_err(|error| error.to_string())
}

// ---------------------------------------------------------------------------
// 1. CLI session local command route policy
// ---------------------------------------------------------------------------

const KNOWN_LOCAL_COMMANDS: [&str; 7] = [
    "close",
    "scroll-up",
    "scroll-down",
    "page-up",
    "page-down",
    "pan-left",
    "pan-right",
];

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSessionLocalCommandRouteRow {
    pub command_key: String,
    pub action: String,
    pub delta: i64,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSessionLocalCommandRouteHotInput {
    #[serde(default)]
    pub command: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSessionLocalCommandRouteRequest {
    #[serde(default)]
    pub table: Vec<CliSessionLocalCommandRouteRow>,
    #[serde(default)]
    pub input: CliSessionLocalCommandRouteHotInput,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSessionLocalCommandRouteOutput {
    pub action: String,
    pub delta: i64,
}

#[derive(Debug, Clone)]
struct CliSessionLocalCommandRouteFacts {
    table: Vec<CliSessionLocalCommandRouteRow>,
    command_key: String,
}

fn classify_cli_local_command_key(
    _: &CliTerminalSessionColdPolicy,
    request: CliSessionLocalCommandRouteRequest,
) -> Result<CliSessionLocalCommandRouteFacts, String> {
    let trimmed = request.input.command.trim();
    let command_key = KNOWN_LOCAL_COMMANDS
        .contains(&trimmed)
        .then_some(trimmed)
        .unwrap_or("follow")
        .to_string();
    Ok(CliSessionLocalCommandRouteFacts {
        table: request.table,
        command_key,
    })
}

fn decide_cli_local_command_route(
    _: &CliTerminalSessionColdPolicy,
    facts: CliSessionLocalCommandRouteFacts,
) -> Result<CliSessionLocalCommandRouteOutput, String> {
    decide_unique(
        &facts.table,
        |row| row.command_key == facts.command_key,
        |row| CliSessionLocalCommandRouteOutput {
            action: row.action.clone(),
            delta: row.delta,
        },
    )
}

zterm_chips_typed!(
    pub cli_terminal_session_local_command_chips,
    CompositeChip< CliTerminalSessionColdPolicy, CliSessionLocalCommandRouteRequest, CliSessionLocalCommandRouteOutput, >,
    StaticChain::bind_chips(
        "cli_terminal_session.local_command_route",
        "cli_local_command_facts",
        "cli_local_command_route_plan",
        [
            Chip::new(
                "normalize_cli_local_command_key",
                "cli_local_command_facts",
                "normalized_cli_local_command_key",
                Effect::Pure,
                classify_cli_local_command_key,
            ),
            Chip::new(
                "decide_cli_local_command_route",
                "normalized_cli_local_command_key",
                "cli_local_command_route_plan",
                Effect::Pure,
                decide_cli_local_command_route,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// 2. CLI session connection event route
// ---------------------------------------------------------------------------

const KNOWN_CONNECTION_EVENTS: [&str; 6] = [
    "channel-opened",
    "channel-message",
    "input-ack",
    "channel-closed",
    "closed",
    "error",
];

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSessionConnectionEventRow {
    pub cleanup_started: bool,
    #[serde(default)]
    pub event_kind: Option<String>,
    #[serde(default)]
    pub eligible_for_current_session: Option<bool>,
    pub action: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSessionConnectionEventHotInput {
    pub cleanup_started: bool,
    #[serde(default)]
    pub event_type: String,
    pub matches_binding_session_and_stable_id: bool,
    pub has_opened_channel_id: bool,
    pub matches_opened_channel_id: bool,
    pub is_input_ack_channel_message: bool,
    pub has_reliable_queue: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSessionConnectionEventRequest {
    #[serde(default)]
    pub table: Vec<CliSessionConnectionEventRow>,
    #[serde(default)]
    pub input: CliSessionConnectionEventHotInput,
}

#[derive(Debug, Clone)]
struct CliSessionConnectionEventFacts {
    table: Vec<CliSessionConnectionEventRow>,
    cleanup_started: bool,
    event_kind: String,
    eligible_for_current_session: bool,
}

fn classify_cli_connection_event_facts(
    _: &CliTerminalSessionColdPolicy,
    request: CliSessionConnectionEventRequest,
) -> Result<CliSessionConnectionEventFacts, String> {
    let input = request.input;
    let event_kind = KNOWN_CONNECTION_EVENTS
        .contains(&input.event_type.as_str())
        .then_some(input.event_type.as_str())
        .unwrap_or("other")
        .to_string();
    let eligible_for_current_session = mux::mux_opt_lazy(mux::mux_opt_lazy(mux::mux_opt_lazy(mux::mux2_lazy((event_kind == "channel-opened"), (), |_| Some( input.matches_binding_session_and_stable_id && !input.has_opened_channel_id), |_| None), |value| Some(value), || {
            mux::mux2_lazy((event_kind == "channel-message"), (), |_| Some( input.matches_opened_channel_id && !input.is_input_ack_channel_message), |_| None)
        }), |value| Some(value), || {
            mux::mux2_lazy((event_kind == "input-ack"), (), |_| Some( input.matches_opened_channel_id && input.has_reliable_queue), |_| None)
        }), |value| Some(value), || {
            mux::mux2_lazy((event_kind == "channel-closed"), (), |_| Some( input.matches_opened_channel_id), |_| None)
        })
        .unwrap_or(true);
    Ok(CliSessionConnectionEventFacts {
        table: request.table,
        cleanup_started: input.cleanup_started,
        event_kind,
        eligible_for_current_session,
    })
}

fn decide_cli_connection_event_action(
    _: &CliTerminalSessionColdPolicy,
    facts: CliSessionConnectionEventFacts,
) -> Result<String, String> {
    decide_unique(
        &facts.table,
        |row| {
            row.cleanup_started == facts.cleanup_started
                && lut::cell_eq(row.event_kind.as_deref(), facts.event_kind.as_str())
                && lut::cell_eq(
                    row.eligible_for_current_session,
                    facts.eligible_for_current_session,
                )
        },
        |row| row.action.clone(),
    )
}

zterm_chips_typed!(
    pub cli_terminal_session_connection_event_chips,
    CompositeChip< CliTerminalSessionColdPolicy, CliSessionConnectionEventRequest, String, >,
    StaticChain::bind_chips(
        "cli_terminal_session.connection_event_route",
        "cli_connection_event_facts",
        "cli_connection_event_action",
        [
            Chip::new(
                "classify_cli_connection_event_facts",
                "cli_connection_event_facts",
                "classified_cli_connection_event_facts",
                Effect::Pure,
                classify_cli_connection_event_facts,
            ),
            Chip::new(
                "decide_cli_connection_event_action",
                "classified_cli_connection_event_facts",
                "cli_connection_event_action",
                Effect::Pure,
                decide_cli_connection_event_action,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// 3. CLI session terminal exit synthesis
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSessionTerminalExitRow {
    pub input_failure_kind: String,
    #[serde(default)]
    pub cleanup_failed: Option<bool>,
    pub force_non_zero_exit: bool,
    pub message_source: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSessionTerminalExitHotInput {
    #[serde(default)]
    pub terminal_exit_code: Option<i64>,
    #[serde(default)]
    pub terminal_message: Option<String>,
    #[serde(default)]
    pub input_failure_kind: Option<String>,
    #[serde(default)]
    pub input_failure_code: Option<String>,
    #[serde(default)]
    pub input_failure_message: Option<String>,
    pub cleanup_failed: bool,
    #[serde(default)]
    pub cleanup_stages_csv: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSessionTerminalExitRequest {
    #[serde(default)]
    pub table: Vec<CliSessionTerminalExitRow>,
    #[serde(default)]
    pub input: CliSessionTerminalExitHotInput,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSessionTerminalExitOutput {
    pub exit_code: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone)]
struct CliSessionTerminalExitFacts {
    table: Vec<CliSessionTerminalExitRow>,
    base_exit_code: i64,
    terminal_message: Option<String>,
    input_failure_kind: String,
    input_failure_code: String,
    input_failure_message: Option<String>,
    cleanup_failed: bool,
    cleanup_stages_label: String,
}

fn classify_cli_terminal_exit_facts(
    _: &CliTerminalSessionColdPolicy,
    request: CliSessionTerminalExitRequest,
) -> Result<CliSessionTerminalExitFacts, String> {
    let input = request.input;
    let input_failure_kind = input
        .input_failure_kind
        .as_deref()
        .filter(|kind| ["uncertain", "rejected"].contains(kind))
        .unwrap_or("none")
        .to_string();
    let input_failure_code = input
        .input_failure_code
        .filter(|code| !code.is_empty())
        .unwrap_or("unknown_error".to_string());
    let cleanup_stages_label = input
        .cleanup_stages_csv
        .as_deref()
        .map(str::trim)
        .filter(|label| !label.is_empty())
        .unwrap_or("cleanup")
        .to_string();
    Ok(CliSessionTerminalExitFacts {
        table: request.table,
        base_exit_code: input.terminal_exit_code.unwrap_or(0),
        terminal_message: input.terminal_message,
        input_failure_kind,
        input_failure_code,
        input_failure_message: input.input_failure_message,
        cleanup_failed: input.cleanup_failed,
        cleanup_stages_label,
    })
}

fn decide_cli_terminal_exit_result(
    _: &CliTerminalSessionColdPolicy,
    facts: CliSessionTerminalExitFacts,
) -> Result<CliSessionTerminalExitOutput, String> {
    let row = lut::lookup_unique(&facts.table, |row| {
        row.input_failure_kind == facts.input_failure_kind
            && lut::cell_eq(row.cleanup_failed, facts.cleanup_failed)
    })
    .map_err(|error| error.to_string())?;
    let exit_code = (row.force_non_zero_exit && facts.base_exit_code == 0)
        .then_some(1)
        .unwrap_or(facts.base_exit_code);
    let message = mux::mux_opt_lazy(mux::mux_opt_lazy(mux::mux_opt_lazy(mux::mux2_lazy((row.message_source == "uncertain-input-failure"), (), |_| Some( {
            format!(
                "部分输入可能已被远端接受，结果未确认。已停止后续输入并断开。请检查远端状态后重连。原因：{}",
                facts.input_failure_code
            )
        }), |_| None), |value| Some(value), || {
            mux::mux2_lazy((row.message_source == "rejected-input-failure"), (), |_| Some( {
                mux::mux_opt_lazy(facts
                    .input_failure_message
                    .clone()
                    .filter(|message| !message.is_empty()), |value| value, || {
                        format!("输入未被接受（{}）。", facts.input_failure_code)
                    })
            }), |_| None)
        }), |value| Some(value), || {
            mux::mux2_lazy((row.message_source == "terminal-or-cleanup-failure"), (), |_| Some( {
                mux::mux_opt_lazy(facts.terminal_message.clone(), |value| value, || {
                    format!("本地终端恢复失败（{}）。", facts.cleanup_stages_label)
                })
            }), |_| None)
        }), |value| Some(value), || {
            mux::mux2_lazy((row.message_source != "uncertain-input-failure"
                && row.message_source != "rejected-input-failure"
                && row.message_source != "terminal-or-cleanup-failure"), (), |_| Some( facts.terminal_message.clone()), |_| None)
                .flatten()
        });
    Ok(CliSessionTerminalExitOutput { exit_code, message })
}

zterm_chips_typed!(
    pub cli_terminal_session_exit_synthesis_chips,
    CompositeChip< CliTerminalSessionColdPolicy, CliSessionTerminalExitRequest, CliSessionTerminalExitOutput, >,
    StaticChain::bind_chips(
        "cli_terminal_session.exit_synthesis",
        "cli_terminal_exit_facts",
        "cli_terminal_exit_result",
        [
            Chip::new(
                "classify_cli_terminal_exit_facts",
                "cli_terminal_exit_facts",
                "classified_cli_terminal_exit_facts",
                Effect::Pure,
                classify_cli_terminal_exit_facts,
            ),
            Chip::new(
                "decide_cli_terminal_exit_result",
                "classified_cli_terminal_exit_facts",
                "cli_terminal_exit_result",
                Effect::Pure,
                decide_cli_terminal_exit_result,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// 4. CLI session stage failure and signal policy
// ---------------------------------------------------------------------------

const NAMED_FAILURE_STAGES: [&str; 4] = ["open", "input", "output", "auth"];

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSessionStageFailureRow {
    pub stage_key: String,
    pub exit_code: i64,
    pub cleanup_kind: String,
    #[serde(default)]
    pub message_prefix: Option<String>,
    pub include_safe_code: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSessionStageFailureHotInput {
    #[serde(default)]
    pub signal: Option<String>,
    #[serde(default)]
    pub stage: Option<String>,
    #[serde(default)]
    pub is_epipe: bool,
    #[serde(default)]
    pub safe_code: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSessionStageFailureRequest {
    #[serde(default)]
    pub table: Vec<CliSessionStageFailureRow>,
    #[serde(default)]
    pub input: CliSessionStageFailureHotInput,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSessionStageFailureOutput {
    pub exit_code: i64,
    pub cleanup_kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone)]
struct CliSessionStageFailureFacts {
    table: Vec<CliSessionStageFailureRow>,
    stage_key: String,
    safe_code: String,
}

fn classify_cli_stage_failure_facts(
    _: &CliTerminalSessionColdPolicy,
    request: CliSessionStageFailureRequest,
) -> Result<CliSessionStageFailureFacts, String> {
    let input = request.input;
    let signal = input.signal.as_deref();
    let stage = input.stage.as_deref();
    let stage_key = mux::mux_opt_lazy((signal == Some("SIGINT"))
        .then_some("signal-sigint")
        .or((signal == Some("SIGTERM")).then_some("signal-sigterm"))
        .or((signal == Some("SIGHUP")).then_some("signal-sighup")), |value| Some(value), || {
            (stage == Some("output") && input.is_epipe).then_some("output-epipe")
        })
        .or(stage.filter(|name| NAMED_FAILURE_STAGES.contains(name)))
        .unwrap_or("connection")
        .to_string();
    let safe_code = input
        .safe_code
        .as_deref()
        .map(str::trim)
        .filter(|code| !code.is_empty())
        .unwrap_or("unknown_error")
        .to_string();
    Ok(CliSessionStageFailureFacts {
        table: request.table,
        stage_key,
        safe_code,
    })
}

fn decide_cli_stage_failure_plan(
    _: &CliTerminalSessionColdPolicy,
    facts: CliSessionStageFailureFacts,
) -> Result<CliSessionStageFailureOutput, String> {
    let row = lut::lookup_unique(&facts.table, |row| row.stage_key == facts.stage_key)
        .map_err(|error| error.to_string())?;
    let message = row.message_prefix.as_ref().map(|prefix| {
        mux::mux2_lazy(row.include_safe_code, (), |_| format!("{prefix}（{}）。", facts.safe_code), |_| prefix.clone())
    });
    Ok(CliSessionStageFailureOutput {
        exit_code: row.exit_code,
        cleanup_kind: row.cleanup_kind.clone(),
        message,
    })
}

zterm_chips_typed!(
    pub cli_terminal_session_stage_failure_chips,
    CompositeChip< CliTerminalSessionColdPolicy, CliSessionStageFailureRequest, CliSessionStageFailureOutput, >,
    StaticChain::bind_chips(
        "cli_terminal_session.stage_failure_policy",
        "cli_stage_failure_facts",
        "cli_stage_failure_plan",
        [
            Chip::new(
                "classify_cli_stage_failure_facts",
                "cli_stage_failure_facts",
                "classified_cli_stage_failure_facts",
                Effect::Pure,
                classify_cli_stage_failure_facts,
            ),
            Chip::new(
                "decide_cli_stage_failure_plan",
                "classified_cli_stage_failure_facts",
                "cli_stage_failure_plan",
                Effect::Pure,
                decide_cli_stage_failure_plan,
            ),
        ],
    )
);

#[cfg(test)]
mod tests {
    use super::*;
    use pipeline_runtime::ontology::CompositeChip;

    fn eval<I, O>(chip: &impl CompositeChip<CliTerminalSessionColdPolicy, I, O>, input: I) -> O {
        chip.run(&DEFAULT_CLI_TERMINAL_SESSION_COLD_POLICY, input)
            .unwrap_or_else(|error| panic!("circuit failed: {error}"))
    }

    fn local_table() -> Vec<CliSessionLocalCommandRouteRow> {
        vec![
            CliSessionLocalCommandRouteRow {
                command_key: "close".into(),
                action: "request-normal-cleanup".into(),
                delta: 0,
            },
            CliSessionLocalCommandRouteRow {
                command_key: "page-up".into(),
                action: "scroll-pages".into(),
                delta: -1,
            },
            CliSessionLocalCommandRouteRow {
                command_key: "follow".into(),
                action: "follow-tail".into(),
                delta: 0,
            },
        ]
    }

    #[test]
    fn local_command_routes_known_and_default_follow() {
        let out = eval(
            &cli_terminal_session_local_command_chips(),
            CliSessionLocalCommandRouteRequest {
                table: local_table(),
                input: CliSessionLocalCommandRouteHotInput {
                    command: " page-up ".into(),
                },
            },
        );
        assert_eq!(out.action, "scroll-pages");
        assert_eq!(out.delta, -1);

        let out = eval(
            &cli_terminal_session_local_command_chips(),
            CliSessionLocalCommandRouteRequest {
                table: local_table(),
                input: CliSessionLocalCommandRouteHotInput {
                    command: "bogus".into(),
                },
            },
        );
        assert_eq!(out.action, "follow-tail");
        assert_eq!(out.delta, 0);
    }

    #[test]
    fn connection_event_routes_and_matches_optional_cells() {
        let table = vec![
            CliSessionConnectionEventRow {
                cleanup_started: true,
                event_kind: None,
                eligible_for_current_session: None,
                action: "ignore-event".into(),
            },
            CliSessionConnectionEventRow {
                cleanup_started: false,
                event_kind: Some("channel-message".into()),
                eligible_for_current_session: Some(true),
                action: "forward-mirror-message".into(),
            },
        ];
        let out = eval(
            &cli_terminal_session_connection_event_chips(),
            CliSessionConnectionEventRequest {
                table,
                input: CliSessionConnectionEventHotInput {
                    cleanup_started: false,
                    event_type: "channel-message".into(),
                    matches_binding_session_and_stable_id: false,
                    has_opened_channel_id: true,
                    matches_opened_channel_id: true,
                    is_input_ack_channel_message: false,
                    has_reliable_queue: true,
                },
            },
        );
        assert_eq!(out, "forward-mirror-message");
    }

    #[test]
    fn terminal_exit_synthesizes_messages_and_exit_code() {
        let table = vec![
            CliSessionTerminalExitRow {
                input_failure_kind: "uncertain".into(),
                cleanup_failed: None,
                force_non_zero_exit: true,
                message_source: "uncertain-input-failure".into(),
            },
            CliSessionTerminalExitRow {
                input_failure_kind: "none".into(),
                cleanup_failed: Some(false),
                force_non_zero_exit: false,
                message_source: "terminal-failure-only".into(),
            },
        ];
        let out = eval(
            &cli_terminal_session_exit_synthesis_chips(),
            CliSessionTerminalExitRequest {
                table,
                input: CliSessionTerminalExitHotInput {
                    terminal_exit_code: Some(0),
                    input_failure_kind: Some("uncertain".into()),
                    input_failure_code: Some("input_drain_timeout".into()),
                    cleanup_failed: false,
                    ..Default::default()
                },
            },
        );
        assert_eq!(out.exit_code, 1);
        assert_eq!(
            out.message.as_deref(),
            Some("部分输入可能已被远端接受，结果未确认。已停止后续输入并断开。请检查远端状态后重连。原因：input_drain_timeout")
        );
    }

    #[test]
    fn stage_failure_routes_signal_and_missing_prefix() {
        let table = vec![CliSessionStageFailureRow {
            stage_key: "signal-sigint".into(),
            exit_code: 130,
            cleanup_kind: "signal".into(),
            message_prefix: None,
            include_safe_code: false,
        }];
        let out = eval(
            &cli_terminal_session_stage_failure_chips(),
            CliSessionStageFailureRequest {
                table,
                input: CliSessionStageFailureHotInput {
                    signal: Some("SIGINT".into()),
                    ..Default::default()
                },
            },
        );
        assert_eq!(out.exit_code, 130);
        assert_eq!(out.cleanup_kind, "signal");
        assert!(out.message.is_none());
    }
}
