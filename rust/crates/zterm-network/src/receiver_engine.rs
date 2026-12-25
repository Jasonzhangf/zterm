// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure client WebRTC receiver engine stats/health/recovery circuits.
//!
//! Migrated from `packages/shared/src/remote-window/receiver-engine-chips.ts`.
//! All cold policy rows and transition specs are supplied as data; this module
//! only performs deterministic arithmetic, table lookup and state reduction.

use zterm_chip_wrapper::zterm_chips_chain;
use zterm_chip_wrapper::zterm_chips_typed;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{cmp, logic};
use pipeline_runtime::operators::mux;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default)]
pub struct ReceiverEngineColdPolicy;

pub const DEFAULT_RECEIVER_ENGINE_COLD_POLICY: ReceiverEngineColdPolicy = ReceiverEngineColdPolicy;

// ---------------------------------------------------------------------------
// Shared data
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReceiverRawCounters {
    #[serde(default)]
    pub bytes_received: Option<f64>,
    #[serde(default)]
    pub bytes_sent: Option<f64>,
    #[serde(default)]
    pub packets_received: Option<f64>,
    #[serde(default)]
    pub packets_lost: Option<f64>,
    #[serde(default)]
    pub frames_received: Option<f64>,
    #[serde(default)]
    pub frames_decoded: Option<f64>,
    #[serde(default)]
    pub frames_dropped: Option<f64>,
    #[serde(default)]
    pub freeze_count: Option<f64>,
    #[serde(default)]
    pub pli_count: Option<f64>,
    #[serde(default)]
    pub jitter_buffer_delay: Option<f64>,
    #[serde(default)]
    pub jitter_buffer_emitted_count: Option<f64>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReceiverStatsBaseline {
    pub sampled_at_ms: f64,
    pub counters: ReceiverRawCounters,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReceiverStatsDeltas {
    pub elapsed_ms: Option<f64>,
    pub received_bitrate_bps: Option<f64>,
    pub sent_bitrate_bps: Option<f64>,
    pub packet_loss_ratio: Option<f64>,
    pub frames_received_delta: Option<f64>,
    pub frames_decoded_delta: Option<f64>,
    pub frames_dropped_delta: Option<f64>,
    pub freeze_delta: Option<f64>,
    pub pli_delta: Option<f64>,
    pub jitter_buffer_delay_ms: Option<f64>,
}

const MIN_RATE_WINDOW_MS: f64 = 200.0;

fn counter_delta(current: Option<f64>, previous: Option<f64>) -> Option<f64> {
    current.zip(previous).map(|(cur, prev)| cur - prev)
}

fn clamped_delta(current: Option<f64>, previous: Option<f64>) -> Option<f64> {
    counter_delta(current, previous).map(|delta| delta.max(0.0))
}

fn monotonic_delta(current: Option<f64>, previous: Option<f64>) -> Option<f64> {
    counter_delta(current, previous).filter(|delta| cmp::ge(*delta, 0.0))
}

fn empty_deltas() -> ReceiverStatsDeltas {
    ReceiverStatsDeltas {
        elapsed_ms: None,
        received_bitrate_bps: None,
        sent_bitrate_bps: None,
        packet_loss_ratio: None,
        frames_received_delta: None,
        frames_decoded_delta: None,
        frames_dropped_delta: None,
        freeze_delta: None,
        pli_delta: None,
        jitter_buffer_delay_ms: None,
    }
}

fn fold_receiver_stats_deltas(
    previous: Option<&ReceiverStatsBaseline>,
    counters: &ReceiverRawCounters,
    now_ms: f64,
) -> ReceiverStatsDeltas {
    previous.map_or_else(empty_deltas, |previous| {
        let prev = &previous.counters;
        let elapsed_ms = now_ms - previous.sampled_at_ms;
        let rate_window_ms = mux::mux2_lazy(cmp::gt(elapsed_ms, 0.0), (), |_| Some( elapsed_ms.max(MIN_RATE_WINDOW_MS)), |_| None);
        let rate = |current: Option<f64>, before: Option<f64>| {
            clamped_delta(current, before)
                .zip(rate_window_ms)
                .map(|(delta, window)| (delta * 8.0 * 1000.0) / window)
        };
        let received_delta = counter_delta(counters.packets_received, prev.packets_received);
        let lost_delta = counter_delta(counters.packets_lost, prev.packets_lost);
        let packet_loss_ratio = mux::mux2_lazy(cmp::gt(elapsed_ms, 0.0), (), |_| Some( received_delta.zip(lost_delta).map(|(received, lost)| (received, lost, received + lost))), |_| None)
            .flatten()
            .filter(|(received, lost, total)| {
                logic::and(
                    logic::and(cmp::ge(*received, 0.0), cmp::ge(*lost, 0.0)),
                    cmp::gt(*total, 0.0),
                )
            })
            .map(|(_, lost, total)| lost / total);
        let jitter_delay =
            clamped_delta(counters.jitter_buffer_delay, prev.jitter_buffer_delay);
        let jitter_emitted =
            clamped_delta(counters.jitter_buffer_emitted_count, prev.jitter_buffer_emitted_count);
        let jitter_buffer_delay_ms = jitter_delay
            .zip(jitter_emitted)
            .filter(|(_, emitted)| cmp::gt(*emitted, 0.0))
            .map(|(delay, emitted)| (delay / emitted) * 1000.0);
        ReceiverStatsDeltas {
            elapsed_ms: Some(elapsed_ms),
            received_bitrate_bps: rate(counters.bytes_received, prev.bytes_received),
            sent_bitrate_bps: rate(counters.bytes_sent, prev.bytes_sent),
            packet_loss_ratio,
            frames_received_delta: monotonic_delta(counters.frames_received, prev.frames_received),
            frames_decoded_delta: monotonic_delta(counters.frames_decoded, prev.frames_decoded),
            frames_dropped_delta: clamped_delta(counters.frames_dropped, prev.frames_dropped),
            freeze_delta: clamped_delta(counters.freeze_count, prev.freeze_count),
            pli_delta: clamped_delta(counters.pli_count, prev.pli_count),
            jitter_buffer_delay_ms,
        }
    })
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiverStatsFoldRequest {
    #[serde(default)]
    pub previous: Option<ReceiverStatsBaseline>,
    pub counters: ReceiverRawCounters,
    pub now_ms: f64,
}

pub fn receiver_stats_fold(request: ReceiverStatsFoldRequest) -> ReceiverStatsDeltas {
    fold_receiver_stats_deltas(request.previous.as_ref(), &request.counters, request.now_ms)
}

// ---------------------------------------------------------------------------
// 1. Decode-stall recovery
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiverDecodeStallPolicyRow {
    pub id: String,
    pub evidence: String,
    #[serde(default)]
    pub already_escalated: Option<bool>,
    pub min_stalled_ticks: i64,
    pub min_stall_duration_ms: f64,
    pub action: String,
    pub media_stalled: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReceiverDecodeStallMemory {
    pub stalled_ticks: i64,
    #[serde(default)]
    pub stall_started_at_ms: Option<f64>,
    pub escalated: bool,
    #[serde(default)]
    pub last_decode_progress_at_ms: Option<f64>,
}

fn initial_decode_stall_memory() -> ReceiverDecodeStallMemory {
    ReceiverDecodeStallMemory {
        stalled_ticks: 0,
        stall_started_at_ms: None,
        escalated: false,
        last_decode_progress_at_ms: None,
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiverStatsTickInput {
    pub memory: ReceiverDecodeStallMemory,
    #[serde(default)]
    pub previous: Option<ReceiverStatsBaseline>,
    pub counters: ReceiverRawCounters,
    pub now_ms: f64,
    pub armed: bool,
    pub track_ended: bool,
    #[serde(default)]
    pub last_input_at_ms: Option<f64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiverStatsRecoveryRequest {
    #[serde(default)]
    pub table: Vec<ReceiverDecodeStallPolicyRow>,
    pub input: ReceiverStatsTickInput,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiverStatsTickOutput {
    pub deltas: ReceiverStatsDeltas,
    pub baseline: ReceiverStatsBaseline,
    pub memory: ReceiverDecodeStallMemory,
    pub decision_id: String,
    pub action: String,
    pub media_stalled: bool,
}

#[derive(Debug, Clone)]
struct ReceiverStatsFolded {
    input: ReceiverStatsTickInput,
    deltas: ReceiverStatsDeltas,
    baseline: ReceiverStatsBaseline,
}

#[derive(Debug, Clone)]
struct ReceiverDecodeFacts {
    folded: ReceiverStatsFolded,
    evidence: String,
    stalled_ticks: i64,
    stall_started_at_ms: Option<f64>,
    stall_duration_ms: f64,
    last_decode_progress_at_ms: Option<f64>,
}

const INPUT_PENDING_WINDOW_MS: f64 = 15_000.0;

fn chip_fold_receiver_stats(
    _: &ReceiverEngineColdPolicy,
    request: ReceiverStatsRecoveryRequest,
) -> Result<ReceiverStatsFolded, String> {
    let table_empty = request.table.is_empty();
    mux::mux_opt_lazy(mux::mux2_lazy(table_empty, (), |_| Some( Err("RECEIVER_DECODE_STALL_EMPTY_COLD_TABLE".to_string())), |_| None), |value| value, || {
            let deltas = fold_receiver_stats_deltas(
                request.input.previous.as_ref(),
                &request.input.counters,
                request.input.now_ms,
            );
            let baseline = ReceiverStatsBaseline {
                sampled_at_ms: request.input.now_ms,
                counters: request.input.counters.clone(),
            };
            Ok(ReceiverStatsFolded {
                input: request.input,
                deltas,
                baseline,
            })
        })
}

fn chip_classify_receiver_decode_evidence(
    _: &ReceiverEngineColdPolicy,
    folded: ReceiverStatsFolded,
) -> Result<ReceiverDecodeFacts, String> {
    let decoded = mux::mux2_lazy(folded
        .input
        .armed, (), |_| Some( folded.deltas.frames_decoded_delta), |_| None)
        .flatten();
    let receive_progressed = logic::and(
        !folded.input.track_ended,
        cmp::gt(folded.deltas.frames_received_delta.unwrap_or(0.0), 0.0),
    );
    let distress = logic::or(
        cmp::gt(folded.deltas.pli_delta.unwrap_or(0.0), 0.0),
        cmp::gt(folded.deltas.freeze_delta.unwrap_or(0.0), 0.0),
    );
    let input_pending_frame = folded
        .input
        .last_input_at_ms
        .map(|inp| {
            let age_ms = folded.input.now_ms - inp;
            let in_window = logic::and(cmp::ge(age_ms, 0.0), cmp::le(age_ms, INPUT_PENDING_WINDOW_MS));
            let after_last_decode = folded
                .input
                .memory
                .last_decode_progress_at_ms
                .map_or(true, |prog| cmp::gt(inp, prog));
            logic::and(in_window, after_last_decode)
        })
        .unwrap_or(false);
    let evidence = decoded.map_or_else(
        || "decode-unknown".to_string(),
        |decoded| {
            mux::mux_opt_lazy(
                cmp::gt(decoded, 0.0).then_some("decode-progress"),
                |value| value,
                || {
                    mux::mux_opt_lazy(
                        logic::or(receive_progressed, distress).then_some("decode-stalled"),
                        |value| value,
                        || {
                            input_pending_frame
                                .then_some("input-no-frame")
                                .unwrap_or("decode-idle")
                        },
                    )
                },
            )
            .to_string()
        },
    );
    let stalled = logic::or(
        cmp::eq(evidence.as_str(), "decode-stalled"),
        cmp::eq(evidence.as_str(), "input-no-frame"),
    );
    let last_decode_progress_at_ms = mux::mux2(
        cmp::eq(evidence.as_str(), "decode-progress"),
        Some(folded.input.now_ms),
        folded.input.memory.last_decode_progress_at_ms,
    );
    let stall_started_at_ms = mux::mux2_lazy(stalled, (), |_| Some( {
            folded
                .input
                .memory
                .stall_started_at_ms
                .or(folded.input.previous.as_ref().map(|previous| previous.sampled_at_ms))
                .unwrap_or(folded.input.now_ms)
        }), |_| None);
    let stalled_ticks = mux::mux2_lazy(stalled, (), |_| folded.input.memory.stalled_ticks + 1, |_| 0);
    let stall_duration_ms = stall_started_at_ms.map_or(0.0, |started| {
        (folded.input.now_ms - started).max(0.0)
    });
    Ok(ReceiverDecodeFacts {
        folded,
        evidence,
        stalled_ticks,
        stall_started_at_ms,
        stall_duration_ms,
        last_decode_progress_at_ms,
    })
}

fn chip_decide_receiver_decode_recovery(
    _: &ReceiverEngineColdPolicy,
    request: ReceiverStatsRecoveryRequest,
    facts: ReceiverDecodeFacts,
) -> Result<ReceiverStatsTickOutput, String> {
    let already_escalated = facts.folded.input.memory.escalated;
    let _ = &request.table;
    let row = request
        .table
        .iter()
        .find(|candidate| {
            logic::and(
                logic::and(
                    cmp::eq(candidate.evidence.as_str(), facts.evidence.as_str()),
                    candidate
                        .already_escalated
                        .map_or(true, |escalated| cmp::eq(escalated, already_escalated)),
                ),
                logic::and(
                    cmp::ge(facts.stalled_ticks, candidate.min_stalled_ticks),
                    cmp::ge(facts.stall_duration_ms, candidate.min_stall_duration_ms),
                ),
            )
        })
        .ok_or_else(|| "TABLE_NO_MATCH".to_string())?;
    let is_reset = cmp::eq(row.action.as_str(), "reset");
    let memory = mux::mux2_owned(
        is_reset,
        ReceiverDecodeStallMemory {
            last_decode_progress_at_ms: facts.last_decode_progress_at_ms,
            ..initial_decode_stall_memory()
        },
        ReceiverDecodeStallMemory {
            stalled_ticks: facts.stalled_ticks,
            stall_started_at_ms: facts.stall_started_at_ms,
            escalated: logic::or(already_escalated, cmp::eq(row.action.as_str(), "escalate")),
            last_decode_progress_at_ms: facts.last_decode_progress_at_ms,
        },
    );
    Ok(ReceiverStatsTickOutput {
        deltas: facts.folded.deltas,
        baseline: facts.folded.baseline,
        memory,
        decision_id: row.id.clone(),
        action: row.action.clone(),
        media_stalled: row.media_stalled,
    })
}

// Two-request chain helper: the first chip must carry the cold table forward.
#[derive(Debug, Clone)]
struct ReceiverStatsFoldedWithTable {
    table: Vec<ReceiverDecodeStallPolicyRow>,
    folded: ReceiverStatsFolded,
}

fn chip_fold_receiver_stats_with_table(
    _: &ReceiverEngineColdPolicy,
    request: ReceiverStatsRecoveryRequest,
) -> Result<ReceiverStatsFoldedWithTable, String> {
    let table = request.table.clone();
    let folded = chip_fold_receiver_stats(
        &DEFAULT_RECEIVER_ENGINE_COLD_POLICY,
        request,
    )?;
    Ok(ReceiverStatsFoldedWithTable { table, folded })
}

fn chip_classify_with_table(
    _: &ReceiverEngineColdPolicy,
    carried: ReceiverStatsFoldedWithTable,
) -> Result<ReceiverDecodeFactsWithTable, String> {
    let table = carried.table;
    let facts = chip_classify_receiver_decode_evidence(
        &DEFAULT_RECEIVER_ENGINE_COLD_POLICY,
        carried.folded,
    )?;
    Ok(ReceiverDecodeFactsWithTable { table, facts })
}

#[derive(Debug, Clone)]
struct ReceiverDecodeFactsWithTable {
    table: Vec<ReceiverDecodeStallPolicyRow>,
    facts: ReceiverDecodeFacts,
}

fn chip_decide_with_table(
    _: &ReceiverEngineColdPolicy,
    carried: ReceiverDecodeFactsWithTable,
) -> Result<ReceiverStatsTickOutput, String> {
    chip_decide_receiver_decode_recovery(
        &DEFAULT_RECEIVER_ENGINE_COLD_POLICY,
        ReceiverStatsRecoveryRequest {
            table: carried.table,
            input: ReceiverStatsTickInput {
                memory: carried.facts.folded.input.memory.clone(),
                previous: None,
                counters: carried.facts.folded.input.counters.clone(),
                now_ms: carried.facts.folded.input.now_ms,
                armed: carried.facts.folded.input.armed,
                track_ended: carried.facts.folded.input.track_ended,
                last_input_at_ms: carried.facts.folded.input.last_input_at_ms,
            },
        },
        carried.facts,
    )
}

zterm_chips_chain!(
    pub receiver_stats_recovery_chips, CompositeChip< ReceiverEngineColdPolicy, ReceiverStatsRecoveryRequest, ReceiverStatsTickOutput, >,
    chain "receiver_engine.stats_recovery", "receiver_stats_tick", "receiver_recovery_plan",
    stages [
        ("receiver_engine.fold_stats_deltas", "receiver_stats_tick", "receiver_stats_folded", chip_fold_receiver_stats_with_table),
        ("receiver_engine.classify_decode_evidence", "receiver_stats_folded", "receiver_decode_facts", chip_classify_with_table),
        ("receiver_engine.decide_decode_recovery", "receiver_decode_facts", "receiver_recovery_plan", chip_decide_with_table),
    ],
);

// ---------------------------------------------------------------------------
// 2. Peer health + lifecycle
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiverPeerHealthRow {
    pub id: String,
    #[serde(default)]
    pub any_dead: Option<bool>,
    #[serde(default)]
    pub any_disconnected: Option<bool>,
    #[serde(default)]
    pub any_connected: Option<bool>,
    pub health: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiverPeerHealthResolveRequest {
    #[serde(default)]
    pub connection_state: Option<String>,
    #[serde(default)]
    pub ice_connection_state: Option<String>,
    pub table: Vec<ReceiverPeerHealthRow>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiverPeerHealthOutcome {
    pub health: String,
}

fn is_dead_state(state: &str) -> bool {
    logic::or(cmp::eq(state, "failed"), cmp::eq(state, "closed"))
}

fn is_connected_state(state: &str) -> bool {
    logic::or(cmp::eq(state, "connected"), cmp::eq(state, "completed"))
}

fn resolve_receiver_peer_health(
    connection_state: Option<&str>,
    ice_connection_state: Option<&str>,
    table: &[ReceiverPeerHealthRow],
) -> Result<String, String> {
    let states = [
        connection_state.unwrap_or(""),
        ice_connection_state.unwrap_or(""),
    ];
    let any_dead = states.iter().any(|state| is_dead_state(state));
    let any_disconnected = states.iter().any(|state| cmp::eq(*state, "disconnected"));
    let any_connected = states.iter().any(|state| is_connected_state(state));
    let row = table
        .iter()
        .find(|candidate| {
            logic::and(
                logic::and(
                    candidate.any_dead.map_or(true, |value| cmp::eq(value, any_dead)),
                    candidate
                        .any_disconnected
                        .map_or(true, |value| cmp::eq(value, any_disconnected)),
                ),
                candidate
                    .any_connected
                    .map_or(true, |value| cmp::eq(value, any_connected)),
            )
        })
        .ok_or_else(|| "TABLE_NO_MATCH".to_string())?;
    Ok(row.health.clone())
}

pub fn receiver_peer_health_resolve(
    request: ReceiverPeerHealthResolveRequest,
) -> Result<ReceiverPeerHealthOutcome, String> {
    let health = resolve_receiver_peer_health(
        request.connection_state.as_deref(),
        request.ice_connection_state.as_deref(),
        &request.table,
    )?;
    Ok(ReceiverPeerHealthOutcome { health })
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReceiverPeerLifecycleMemory {
    pub state: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiverPeerLifecycleInput {
    pub memory: ReceiverPeerLifecycleMemory,
    pub trigger: String,
    #[serde(default)]
    pub connection_state: Option<String>,
    #[serde(default)]
    pub ice_connection_state: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiverPeerTransitionRow {
    #[serde(default)]
    pub from: Vec<String>,
    #[serde(default)]
    pub on: Vec<String>,
    #[serde(default)]
    pub guard: Vec<String>,
    pub to: String,
    #[serde(default)]
    pub actions: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiverPeerLifecycleRequest {
    #[serde(default)]
    pub health: Vec<ReceiverPeerHealthRow>,
    #[serde(default)]
    pub transitions: Vec<ReceiverPeerTransitionRow>,
    pub input: ReceiverPeerLifecycleInput,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiverPeerLifecycleOutput {
    pub memory: ReceiverPeerLifecycleMemory,
    pub health: String,
    pub actions: Vec<String>,
}

#[derive(Debug, Clone)]
struct ReceiverPeerLifecycleFacts {
    transitions: Vec<ReceiverPeerTransitionRow>,
    memory: ReceiverPeerLifecycleMemory,
    trigger: String,
    health: String,
}

fn chip_classify_peer_health(
    _: &ReceiverEngineColdPolicy,
    request: ReceiverPeerLifecycleRequest,
) -> Result<ReceiverPeerLifecycleFacts, String> {
    let health = resolve_receiver_peer_health(
        request.input.connection_state.as_deref(),
        request.input.ice_connection_state.as_deref(),
        &request.health,
    )?;
    Ok(ReceiverPeerLifecycleFacts {
        transitions: request.transitions,
        memory: request.input.memory,
        trigger: request.input.trigger,
        health,
    })
}

fn chip_transition_peer_lifecycle(
    _: &ReceiverEngineColdPolicy,
    facts: ReceiverPeerLifecycleFacts,
) -> Result<ReceiverPeerLifecycleOutput, String> {
    let row = facts
        .transitions
        .iter()
        .find(|row| {
            logic::and(
                logic::and(
                    row.from
                        .iter()
                        .any(|state| cmp::eq(state.as_str(), facts.memory.state.as_str())),
                    row.on
                        .iter()
                        .any(|op| cmp::eq(op.as_str(), facts.trigger.as_str())),
                ),
                row.guard
                    .iter()
                    .any(|health| cmp::eq(health.as_str(), facts.health.as_str())),
            )
        })
        .ok_or_else(|| {
            format!(
                "RECEIVER_PEER_LIFECYCLE_UNMAPPED:{}:{}:{}",
                facts.memory.state, facts.trigger, facts.health
            )
        })?;
    Ok(ReceiverPeerLifecycleOutput {
        memory: ReceiverPeerLifecycleMemory {
            state: row.to.clone(),
        },
        health: facts.health,
        actions: row.actions.clone(),
    })
}

zterm_chips_chain!(
    pub receiver_peer_lifecycle_chips, CompositeChip< ReceiverEngineColdPolicy, ReceiverPeerLifecycleRequest, ReceiverPeerLifecycleOutput, >,
    chain "receiver_engine.peer_lifecycle", "receiver_peer_states", "receiver_peer_plan",
    stages [
        ("receiver_engine.classify_peer_health", "receiver_peer_states", "receiver_peer_facts", chip_classify_peer_health),
        ("receiver_engine.transition_peer_lifecycle", "receiver_peer_facts", "receiver_peer_plan", chip_transition_peer_lifecycle),
    ],
);

#[cfg(test)]
#[path = "receiver_engine_tests_test.rs"]
mod tests;
