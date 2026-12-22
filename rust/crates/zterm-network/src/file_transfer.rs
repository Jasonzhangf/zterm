// @chip:circuit-pure
//! Pure resumable file-transfer lifecycle FSM (`transfer.fsm_*`).
//!
//! Migrated from `packages/shared/src/fsm/file-transfer-fsm.ts`.
//! Zero IO: enabled-operation projection and guarded transition evaluation
//! evaluate through `pipeline_runtime` cold tables and chips exported via
//! `network_wasm`.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{logic, lut};
use pipeline_runtime::operators::mux;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FileTransferEnabledOpRule {
    pub op: &'static str,
    pub allowed_states: &'static [&'static str],
    pub reason_kind: u8,
}

// @table:decisions object=FileTransferEnabledOps module=zterm_network
pub const FILE_TRANSFER_ENABLED_OP_RULES: &[FileTransferEnabledOpRule] = &[
    FileTransferEnabledOpRule {
        op: "start",
        allowed_states: &["IDLE"],
        reason_kind: 0,
    },
    FileTransferEnabledOpRule {
        op: "pause",
        allowed_states: &["TRANSFERRING"],
        reason_kind: 1,
    },
    FileTransferEnabledOpRule {
        op: "resume",
        allowed_states: &["PAUSED"],
        reason_kind: 2,
    },
    FileTransferEnabledOpRule {
        op: "retry",
        allowed_states: &["ERROR"],
        reason_kind: 3,
    },
    FileTransferEnabledOpRule {
        op: "cancel",
        allowed_states: &["TRANSFERRING", "PAUSED", "ERROR"],
        reason_kind: 4,
    },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FileTransferTransitionRule {
    pub states: &'static [&'static str],
    pub op: &'static str,
    pub to: &'static str,
    pub effect: u8,
    pub reason: &'static str,
    pub should_finalize_handle: bool,
}

// Effects: 0 START, 1 CHUNK_PROGRESS, 2 PAUSE, 3 RESUME, 4 RETRY,
// 5 BEGIN_SAVE, 6 COMPLETE, 7 CANCEL, 8 FAIL.
// @table:decisions object=FileTransferTransitions module=zterm_network
pub const FILE_TRANSFER_TRANSITION_RULES: &[FileTransferTransitionRule] = &[
    FileTransferTransitionRule {
        states: &["IDLE"],
        op: "START",
        to: "TRANSFERRING",
        effect: 0,
        reason: "开始文件传输",
        should_finalize_handle: false,
    },
    FileTransferTransitionRule {
        states: &["TRANSFERRING"],
        op: "CHUNK_PROGRESS",
        to: "TRANSFERRING",
        effect: 1,
        reason: "传输进度推进",
        should_finalize_handle: false,
    },
    FileTransferTransitionRule {
        states: &["TRANSFERRING"],
        op: "PAUSE",
        to: "PAUSED",
        effect: 2,
        reason: "已暂停传输",
        should_finalize_handle: false,
    },
    FileTransferTransitionRule {
        states: &["PAUSED"],
        op: "RESUME",
        to: "TRANSFERRING",
        effect: 3,
        reason: "从暂停位置续传",
        should_finalize_handle: false,
    },
    FileTransferTransitionRule {
        states: &["ERROR"],
        op: "RETRY",
        to: "TRANSFERRING",
        effect: 4,
        reason: "从错误态断点重试",
        should_finalize_handle: false,
    },
    FileTransferTransitionRule {
        states: &["TRANSFERRING"],
        op: "BEGIN_SAVE",
        to: "SAVING",
        effect: 5,
        reason: "传输完成，落盘校验中",
        should_finalize_handle: false,
    },
    FileTransferTransitionRule {
        states: &["TRANSFERRING"],
        op: "COMPLETE",
        to: "DONE",
        effect: 6,
        reason: "文件传输完成",
        should_finalize_handle: true,
    },
    FileTransferTransitionRule {
        states: &["SAVING"],
        op: "COMPLETE",
        to: "DONE",
        effect: 6,
        reason: "文件传输完成",
        should_finalize_handle: true,
    },
    FileTransferTransitionRule {
        states: &["TRANSFERRING"],
        op: "CANCEL",
        to: "CANCELLED",
        effect: 7,
        reason: "用户取消传输",
        should_finalize_handle: true,
    },
    FileTransferTransitionRule {
        states: &["PAUSED"],
        op: "CANCEL",
        to: "CANCELLED",
        effect: 7,
        reason: "用户取消传输",
        should_finalize_handle: true,
    },
    FileTransferTransitionRule {
        states: &["ERROR"],
        op: "CANCEL",
        to: "CANCELLED",
        effect: 7,
        reason: "用户取消传输",
        should_finalize_handle: true,
    },
    FileTransferTransitionRule {
        states: &["TRANSFERRING"],
        op: "FAIL",
        to: "ERROR",
        effect: 8,
        reason: "transfer failed",
        should_finalize_handle: true,
    },
    FileTransferTransitionRule {
        states: &["SAVING"],
        op: "FAIL",
        to: "ERROR",
        effect: 8,
        reason: "transfer failed",
        should_finalize_handle: true,
    },
];

#[derive(Debug, Clone, Copy)]
pub struct FileTransferColdPolicy {
    pub enabled_ops: &'static [FileTransferEnabledOpRule],
    pub transitions: &'static [FileTransferTransitionRule],
}

pub const DEFAULT_FILE_TRANSFER_COLD_POLICY: FileTransferColdPolicy = FileTransferColdPolicy {
    enabled_ops: FILE_TRANSFER_ENABLED_OP_RULES,
    transitions: FILE_TRANSFER_TRANSITION_RULES,
};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileTransferMemory {
    pub state: String,
    pub transfer_id: String,
    pub direction: String,
    pub bytes_transferred: f64,
    pub total_bytes: f64,
    pub entered_state_at_ms: f64,
    pub error_message: Option<String>,
    pub last_transition_reason: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileTransferEnabledOpsRequest {
    pub memory: FileTransferMemory,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileTransferEnabledOpOutcome {
    pub op: String,
    pub enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileTransferEnabledOpsOutcome {
    pub operations: Vec<FileTransferEnabledOpOutcome>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileTransferEventInput {
    #[serde(rename = "type")]
    pub event_type: String,
    #[serde(default)]
    pub total_bytes: Option<f64>,
    #[serde(default)]
    pub bytes_transferred: Option<f64>,
    #[serde(default)]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileTransferEvalContext {
    pub now_ms: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileTransferTransitionRequest {
    pub memory: FileTransferMemory,
    pub event: FileTransferEventInput,
    pub ctx: FileTransferEvalContext,
}

#[derive(Debug, Clone, PartialEq)]
pub struct FileTransferTransitionFacts {
    pub memory: FileTransferMemory,
    pub event: FileTransferEventInput,
    pub now_ms: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileTransferTransitionOutcome {
    pub ok: bool,
    pub refusal_reason: Option<String>,
    pub next_memory: Option<FileTransferMemory>,
    pub reason: String,
    pub should_finalize_handle: bool,
}

fn reason_for_disabled_op(kind: u8, state: &str) -> String {
    let start = format!("cannot start in {state}");
    let pause = format!("pause only allowed while TRANSFERRING ({state})");
    let resume = format!("resume only allowed while PAUSED ({state})");
    let retry = format!("retry only allowed while ERROR ({state})");
    let cancel = format!("cannot cancel in {state}");
    (kind == 0)
        .then_some(start)
        .or((kind == 1).then_some(pause))
        .or((kind == 2).then_some(resume))
        .or((kind == 3).then_some(retry))
        .or((kind == 4).then_some(cancel))
        .unwrap_or_default()
}

fn chip_prepare_enabled_ops(
    _cold: &FileTransferColdPolicy,
    request: FileTransferEnabledOpsRequest,
) -> Result<FileTransferEnabledOpsRequest, String> {
    Ok(request)
}

fn chip_decide_enabled_ops(
    cold: &FileTransferColdPolicy,
    request: FileTransferEnabledOpsRequest,
) -> Result<FileTransferEnabledOpsOutcome, String> {
    let operations = cold
        .enabled_ops
        .iter()
        .map(|rule| {
            let state_allowed = rule.allowed_states.contains(&request.memory.state.as_str());
            let enabled = logic::and(state_allowed, true);
            FileTransferEnabledOpOutcome {
                op: rule.op.to_string(),
                enabled,
                reason: mux::mux2_lazy(logic::not(enabled), (), |_| Some( {
                    reason_for_disabled_op(rule.reason_kind, &request.memory.state)
                }), |_| None),
            }
        })
        .collect();
    Ok(FileTransferEnabledOpsOutcome { operations })
}

#[compile_chips(typed)]
pub fn file_transfer_enabled_ops_chips() -> impl CompositeChip<
    FileTransferColdPolicy,
    FileTransferEnabledOpsRequest,
    FileTransferEnabledOpsOutcome,
> {
    StaticChain::bind_chips(
        "transfer.fsm_enabled_ops",
        "file_transfer_enabled_ops_request",
        "file_transfer_enabled_ops_outcome",
        [
            Chip::new(
                "prepare_file_transfer_enabled_ops",
                "file_transfer_enabled_ops_request",
                "file_transfer_enabled_ops_facts",
                Effect::Pure,
                chip_prepare_enabled_ops,
            ),
            Chip::new(
                "decide_file_transfer_enabled_ops",
                "file_transfer_enabled_ops_facts",
                "file_transfer_enabled_ops_outcome",
                Effect::Pure,
                chip_decide_enabled_ops,
            ),
        ],
    )
}

fn find_transition<'a>(
    cold: &'a FileTransferColdPolicy,
    state: &str,
    event_type: &str,
) -> Result<Option<&'a FileTransferTransitionRule>, String> {
    let matched = lut::lookup_unique(cold.transitions, |rule| {
        logic::and(rule.states.contains(&state), rule.op == event_type)
    });
    mux::mux_result_lazy(
        matched,
        |rule| Ok(Some(rule)),
        |err| mux::mux2_owned(err == "TABLE_NO_MATCH", Ok(None), Err(err)),
    )
    .map_err(str::to_string)
}

fn chip_prepare_transition(
    _cold: &FileTransferColdPolicy,
    request: FileTransferTransitionRequest,
) -> Result<FileTransferTransitionFacts, String> {
    Ok(FileTransferTransitionFacts {
        memory: request.memory,
        event: request.event,
        now_ms: request.ctx.now_ms,
    })
}

fn chip_decide_transition(
    cold: &FileTransferColdPolicy,
    facts: FileTransferTransitionFacts,
) -> Result<FileTransferTransitionOutcome, String> {
    let event_type = facts.event.event_type.as_str();
    let refusal_reason = format!("{event_type} invalid in {}", facts.memory.state);
    let outcome = find_transition(cold, &facts.memory.state, event_type)?.map(|rule| {
        let next_state = rule.to.to_string();
        let mut next = facts.memory.clone();
        next.state = next_state;
        next.entered_state_at_ms = facts.now_ms;
        let failure_message = facts
            .event
            .message
            .clone()
            .unwrap_or("transfer failed".to_string());
        let reason = mux::mux2_lazy((rule.effect == 8), (), |_| failure_message.clone(), |_| rule.reason.to_string());
        next.last_transition_reason = Some(reason.clone());
        let _ = mux::mux2_lazy((rule.effect == 0), (), |_| Some( {
            next.total_bytes = facts.event.total_bytes.unwrap_or(0.0).round().max(0.0);
            next.bytes_transferred = 0.0;
            next.error_message = None;
        }), |_| None);
        let _ = mux::mux2_lazy((rule.effect == 1), (), |_| Some( {
            let chunk_bytes = facts
                .event
                .bytes_transferred
                .unwrap_or(next.bytes_transferred)
                .round();
            next.bytes_transferred = next.bytes_transferred.max(chunk_bytes);
        }), |_| None);
        let _ = mux::mux2_lazy(logic::or(rule.effect == 3, rule.effect == 4), (), |_| Some( next.error_message = None), |_| None);
        let _ = mux::mux2_lazy((rule.effect == 6), (), |_| Some( {
            next.bytes_transferred = next.bytes_transferred.max(next.total_bytes);
            next.error_message = None;
        }), |_| None);
        let _ = mux::mux2_lazy((rule.effect == 8), (), |_| Some( next.error_message = Some(failure_message)), |_| None);
        FileTransferTransitionOutcome {
            ok: true,
            refusal_reason: None,
            next_memory: Some(next),
            reason,
            should_finalize_handle: rule.should_finalize_handle,
        }
    });
    Ok(outcome.unwrap_or(FileTransferTransitionOutcome {
        ok: false,
        refusal_reason: Some(refusal_reason),
        next_memory: None,
        reason: String::new(),
        should_finalize_handle: false,
    }))
}

#[compile_chips(typed)]
pub fn file_transfer_transition_chips() -> impl CompositeChip<
    FileTransferColdPolicy,
    FileTransferTransitionRequest,
    FileTransferTransitionOutcome,
> {
    StaticChain::bind_chips(
        "transfer.fsm_transition",
        "file_transfer_transition_request",
        "file_transfer_transition_outcome",
        [
            Chip::new(
                "prepare_file_transfer_transition",
                "file_transfer_transition_request",
                "file_transfer_transition_facts",
                Effect::Pure,
                chip_prepare_transition,
            ),
            Chip::new(
                "decide_file_transfer_transition",
                "file_transfer_transition_facts",
                "file_transfer_transition_outcome",
                Effect::Pure,
                chip_decide_transition,
            ),
        ],
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn initial(state: &str) -> FileTransferMemory {
        FileTransferMemory {
            state: state.to_string(),
            transfer_id: "tx".to_string(),
            direction: "upload".to_string(),
            bytes_transferred: 0.0,
            total_bytes: 0.0,
            entered_state_at_ms: 0.0,
            error_message: None,
            last_transition_reason: None,
        }
    }

    #[test]
    fn enabled_ops_separate_resume_from_retry_and_block_terminals() {
        let paused = file_transfer_enabled_ops_chips()
            .run(
                &DEFAULT_FILE_TRANSFER_COLD_POLICY,
                FileTransferEnabledOpsRequest {
                    memory: initial("PAUSED"),
                },
            )
            .unwrap();
        assert!(paused.operations.iter().any(|op| op.op == "resume" && op.enabled));
        assert!(paused.operations.iter().any(|op| op.op == "retry" && !op.enabled));
        let done = file_transfer_enabled_ops_chips()
            .run(
                &DEFAULT_FILE_TRANSFER_COLD_POLICY,
                FileTransferEnabledOpsRequest {
                    memory: initial("DONE"),
                },
            )
            .unwrap();
        assert!(done.operations.iter().all(|op| !op.enabled));
    }

    #[test]
    fn transition_applies_progress_fail_and_refusal_without_mutation() {
        let mut memory = initial("TRANSFERRING");
        memory.total_bytes = 1024.0;
        let progress = file_transfer_transition_chips()
            .run(
                &DEFAULT_FILE_TRANSFER_COLD_POLICY,
                FileTransferTransitionRequest {
                    memory: memory.clone(),
                    event: FileTransferEventInput {
                        event_type: "CHUNK_PROGRESS".to_string(),
                        total_bytes: None,
                        bytes_transferred: Some(5.6),
                        message: None,
                    },
                    ctx: FileTransferEvalContext { now_ms: 10.0 },
                },
            )
            .unwrap();
        assert_eq!(progress.next_memory.unwrap().bytes_transferred, 6.0);
        let failed = file_transfer_transition_chips()
            .run(
                &DEFAULT_FILE_TRANSFER_COLD_POLICY,
                FileTransferTransitionRequest {
                    memory: memory.clone(),
                    event: FileTransferEventInput {
                        event_type: "FAIL".to_string(),
                        total_bytes: None,
                        bytes_transferred: None,
                        message: Some("timeout".to_string()),
                    },
                    ctx: FileTransferEvalContext { now_ms: 20.0 },
                },
            )
            .unwrap();
        assert_eq!(failed.next_memory.unwrap().error_message.as_deref(), Some("timeout"));
        let refused = file_transfer_transition_chips()
            .run(
                &DEFAULT_FILE_TRANSFER_COLD_POLICY,
                FileTransferTransitionRequest {
                    memory: initial("DONE"),
                    event: FileTransferEventInput {
                        event_type: "CANCEL".to_string(),
                        total_bytes: None,
                        bytes_transferred: None,
                        message: None,
                    },
                    ctx: FileTransferEvalContext { now_ms: 30.0 },
                },
            )
            .unwrap();
        assert!(!refused.ok);
        assert!(refused.next_memory.is_none());
    }
}
