// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Terminal buffer-sync frame assembly circuits (`terminal.frame.*`), migrated from
//! `packages/shared/src/terminal/buffer-frame-assembly/session-buffer-frame-assembly.ts`.
//!
//! Zero IO: the TypeScript shell owns the `Map<number, TerminalBufferPayload>` container,
//! payload byte measurement and `receivedAt` contract validation; stale/expiry checks,
//! metadata validation, line-density checks, duplicate-chunk equality and complete-frame
//! contiguity all evaluate through this crate's table/flag circuits exported via
//! `terminal_wasm`.

use zterm_chip_wrapper::zterm_chips_linear;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::operators::{logic, mux};
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Number, Value};
use std::cmp::Ordering;

use crate::terminal_planner::TerminalColdPolicy;

pub const FRAME_MAX_AGE_MS: f64 = 15_000.0;
pub const FRAME_MAX_CHUNKS: f64 = 512.0;
pub const FRAME_MAX_SPAN_LINES: f64 = 4096.0;
pub const FRAME_MAX_RETAINED_BYTES: f64 = 64.0 * 1024.0 * 1024.0;
const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;
const COMPACT_DEFAULT_FG: i64 = 256;
const COMPACT_DEFAULT_BG: i64 = 256;
const COMPACT_DEFAULT_FLAGS: i64 = 0;

// ---------------------------------------------------------------------------
// Public wire types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct StoredChunkSummary {
    #[serde(default)]
    pub chunk_index: f64,
    #[serde(default)]
    pub payload: Value,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FrameStateSummary {
    #[serde(default)]
    pub frame_key: String,
    #[serde(default)]
    pub revision: f64,
    #[serde(default)]
    pub frame_start_index: f64,
    #[serde(default)]
    pub frame_end_index: f64,
    #[serde(default)]
    pub frame_chunk_count: f64,
    #[serde(default)]
    pub generated_at: f64,
    #[serde(default)]
    pub first_received_at: f64,
    #[serde(default)]
    pub retained_bytes: f64,
    #[serde(default)]
    pub chunks: Vec<StoredChunkSummary>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FrameAssembleRequest {
    #[serde(default)]
    pub current: Option<FrameStateSummary>,
    #[serde(default)]
    pub payload: Value,
    #[serde(default)]
    pub payload_summary: Option<Value>,
    #[serde(default)]
    pub payload_line_indices: Vec<Value>,
    #[serde(default)]
    pub previous_chunk: Option<Value>,
    #[serde(default)]
    pub payload_bytes: f64,
    #[serde(default)]
    pub received_at: f64,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FrameExpireRequest {
    #[serde(default)]
    pub current: Option<FrameStateSummary>,
    #[serde(default)]
    pub received_at: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum FrameAssemblyError {
    InvalidFrameMetadata,
    InvalidChunkLines,
    ConflictingDuplicateChunk,
    InterleavedSameRevisionFrame,
    StaleFrame,
    InconsistentFrameMetadata,
    NonContiguousFrame,
    FrameResourceLimitExceeded,
    FrameAssemblyExpired,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum FrameStatePolicy {
    Keep,
    Clear,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameRepairRange {
    pub start_index: f64,
    pub end_index: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameStateOutput {
    pub frame_key: String,
    pub revision: f64,
    pub frame_start_index: f64,
    pub frame_end_index: f64,
    pub frame_chunk_count: f64,
    pub generated_at: f64,
    pub first_received_at: f64,
    pub retained_bytes: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum FrameChunkSource {
    Empty,
    Current,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all_fields = "camelCase")]
pub enum FrameAssemblyAction {
    #[serde(rename = "passthrough")]
    Passthrough,
    #[serde(rename = "pending-keep")]
    PendingKeep {
        state: FrameStateOutput,
        superseded_frame_key: Option<String>,
    },
    #[serde(rename = "pending-store")]
    PendingStore {
        state: FrameStateOutput,
        chunk_source: FrameChunkSource,
        superseded_frame_key: Option<String>,
    },
    #[serde(rename = "complete")]
    Complete {
        frame_start_index: f64,
        frame_end_index: f64,
        chunk_indices: Vec<f64>,
    },
    #[serde(rename = "rejected")]
    Rejected {
        error: FrameAssemblyError,
        state_policy: FrameStatePolicy,
        repair_range: Option<FrameRepairRange>,
        repair_revision: Option<f64>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all_fields = "camelCase")]
pub enum FrameExpireOutcome {
    #[serde(rename = "none")]
    None,
    #[serde(rename = "rejected")]
    Rejected {
        error: FrameAssemblyError,
        state_policy: FrameStatePolicy,
        repair_range: Option<FrameRepairRange>,
        repair_revision: Option<f64>,
    },
}

#[derive(Debug, Clone)]
pub struct ValidatedFrameChunk {
    pub frame_key: String,
    pub revision: f64,
    pub frame_start_index: f64,
    pub frame_end_index: f64,
    pub frame_chunk_index: f64,
    pub frame_chunk_count: f64,
    pub generated_at: f64,
    pub start_index: f64,
    pub end_index: f64,
}

// ---------------------------------------------------------------------------
// JS value helpers
// ---------------------------------------------------------------------------

fn json_number(value: i64) -> Value {
    Value::Number(Number::from(value))
}

fn field<'a>(obj: Option<&'a Map<String, Value>>, key: &str) -> Option<&'a Value> {
    obj.and_then(|map| map.get(key))
}

fn read_strict_integer(value: Option<&Value>) -> Option<f64> {
    value.and_then(Value::as_f64).filter(|v| {
        v.is_finite() && v.fract() == 0.0 && v.abs() <= MAX_SAFE_INTEGER
    })
}

fn js_number_to_string(value: f64) -> String {
    let integer_like = value.fract() == 0.0 && value.abs() <= MAX_SAFE_INTEGER;
    mux::mux2_lazy(integer_like, (), |_| (value as i64).to_string(), |_| format!("{value}"))
}

fn scalar_signature(value: Option<&Value>) -> String {
    let as_string = value.and_then(Value::as_str).map(str::to_string);
    let as_bool = value.and_then(Value::as_bool).map(|b| b.to_string());
    let as_number = value.and_then(Value::as_f64).map(js_number_to_string);
    as_string
        .or(as_bool)
        .or(as_number)
        .unwrap_or("null".to_string())
}

fn cursor_signature(cursor: Option<&Value>) -> String {
    let cursor_obj = cursor.and_then(Value::as_object);
    format!(
        "{}:{}:{}",
        scalar_signature(field(cursor_obj, "rowIndex")),
        scalar_signature(field(cursor_obj, "col")),
        scalar_signature(field(cursor_obj, "visible")),
    )
}

fn frame_metadata_signature(payload: &Value) -> String {
    let obj = payload.as_object();
    [
        scalar_signature(field(obj, "requestSentAt")),
        scalar_signature(field(obj, "availableStartIndex")),
        scalar_signature(field(obj, "availableEndIndex")),
        scalar_signature(field(obj, "cols")),
        scalar_signature(field(obj, "rows")),
        scalar_signature(field(obj, "cursorKeysApp")),
        cursor_signature(field(obj, "cursor")),
    ]
    .join(":")
}

fn nullish_eq(left: Option<&Value>, right: Option<&Value>) -> bool {
    left.filter(|value| !value.is_null()) == right.filter(|value| !value.is_null())
}

fn cursor_equal(left: Option<&Value>, right: Option<&Value>) -> bool {
    let left_obj = left.and_then(Value::as_object);
    let right_obj = right.and_then(Value::as_object);
    logic::all(&[
        nullish_eq(field(left_obj, "rowIndex"), field(right_obj, "rowIndex")),
        nullish_eq(field(left_obj, "col"), field(right_obj, "col")),
        nullish_eq(field(left_obj, "visible"), field(right_obj, "visible")),
    ])
}

fn frame_metadata_equal(left: &Value, right: &Value) -> bool {
    let left_obj = left.as_object();
    let right_obj = right.as_object();
    let keys = [
        "revision",
        "frameStartIndex",
        "frameEndIndex",
        "frameChunkCount",
        "generatedAt",
        "requestSentAt",
        "availableStartIndex",
        "availableEndIndex",
        "cols",
        "rows",
        "cursorKeysApp",
    ];
    logic::all(&[
        keys.iter()
            .all(|key| field(left_obj, key) == field(right_obj, key)),
        cursor_equal(field(left_obj, "cursor"), field(right_obj, "cursor")),
    ])
}

fn state_repair_range(state: Option<&FrameStateSummary>) -> Option<FrameRepairRange> {
    state.map(|value| FrameRepairRange {
        start_index: value.frame_start_index,
        end_index: value.frame_end_index,
    })
}

fn payload_frame_repair_range(payload: &Value) -> Option<FrameRepairRange> {
    let obj = payload.as_object();
    let start = read_strict_integer(field(obj, "frameStartIndex"));
    let end = read_strict_integer(field(obj, "frameEndIndex"));
    start
        .zip(end)
        .filter(|(start, end)| *start >= 0.0 && *end > *start)
        .map(|(start, end)| FrameRepairRange {
            start_index: start,
            end_index: end,
        })
}

fn rejected_frame_repair_range(
    current: Option<&FrameStateSummary>,
    payload: &Value,
) -> Option<FrameRepairRange> {
    state_repair_range(current).or(payload_frame_repair_range(payload))
}

fn rejected(
    error: FrameAssemblyError,
    state_policy: FrameStatePolicy,
    repair_range: Option<FrameRepairRange>,
    repair_revision: Option<f64>,
) -> FrameAssemblyAction {
    FrameAssemblyAction::Rejected {
        error,
        state_policy,
        repair_range,
        repair_revision,
    }
}

fn reject_if(
    condition: bool,
    make: impl FnOnce() -> FrameAssemblyAction,
) -> Result<(), FrameAssemblyAction> {
    mux::mux2_lazy(condition, (), |_| Err(make()), |_| Ok(()))
}

// ---------------------------------------------------------------------------
// Frame metadata validation & dense-line checks
// ---------------------------------------------------------------------------

fn validate_frame_chunk_metadata(payload: &Value) -> Option<ValidatedFrameChunk> {
    let obj = Some(payload.as_object()?);
    let frame_chunk_count = read_strict_integer(field(obj, "frameChunkCount")).filter(|v| *v > 1.0)?;
    let revision = read_strict_integer(field(obj, "revision")).filter(|v| *v > 0.0)?;
    let frame_start_index = read_strict_integer(field(obj, "frameStartIndex")).filter(|v| *v >= 0.0)?;
    let frame_end_index =
        read_strict_integer(field(obj, "frameEndIndex")).filter(|v| *v > frame_start_index)?;
    let frame_chunk_index = read_strict_integer(field(obj, "frameChunkIndex"))
        .filter(|v| *v >= 0.0 && *v < frame_chunk_count)?;
    let generated_at = read_strict_integer(field(obj, "generatedAt")).filter(|v| *v > 0.0)?;
    let start_index = read_strict_integer(field(obj, "startIndex")).filter(|v| *v >= frame_start_index)?;
    let end_index = read_strict_integer(field(obj, "endIndex"))
        .filter(|v| *v > start_index && *v <= frame_end_index)?;
    mux::mux2_lazy((frame_chunk_count <= frame_end_index - frame_start_index), (), |_| Some( ValidatedFrameChunk {
        frame_key: format!(
            "{}:{}:{}:{}:{}:{}",
            js_number_to_string(revision),
            js_number_to_string(frame_start_index),
            js_number_to_string(frame_end_index),
            js_number_to_string(generated_at),
            js_number_to_string(frame_chunk_count),
            frame_metadata_signature(payload),
        ),
        revision,
        frame_start_index,
        frame_end_index,
        frame_chunk_index,
        frame_chunk_count,
        generated_at,
        start_index,
        end_index,
    }), |_| None)
}

fn frame_metadata_exceeds_resource_limits(payload: &Value) -> bool {
    let obj = payload.as_object();
    let frame_chunk_count = read_strict_integer(field(obj, "frameChunkCount"));
    let frame_start_index = read_strict_integer(field(obj, "frameStartIndex"));
    let frame_end_index = read_strict_integer(field(obj, "frameEndIndex"));
    let has_span = frame_chunk_count.is_some()
        && frame_start_index.is_some()
        && frame_end_index.is_some()
        && frame_start_index.zip(frame_end_index).is_some_and(|(s, e)| e > s);
    has_span
        && logic::any(&[
            frame_chunk_count.is_some_and(|count| count > FRAME_MAX_CHUNKS),
            frame_start_index
                .zip(frame_end_index)
                .is_some_and(|(start, end)| end - start > FRAME_MAX_SPAN_LINES),
        ])
}

fn line_index_facts_from_payload(payload: &Value) -> Vec<Option<f64>> {
    let lines = field(payload.as_object(), "lines")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    lines
        .iter()
        .map(|line| {
            let obj = line.as_object();
            let has_i = obj.is_some_and(|map| map.contains_key("i"));
            mux::mux2(
                has_i,
                read_strict_integer(field(obj, "i")),
                read_strict_integer(field(obj, "index")),
            )
        })
        .collect()
}

fn chunk_lines_are_dense(line_index_facts: &[Option<f64>], chunk: &ValidatedFrameChunk) -> bool {
    let expected_len = (chunk.end_index - chunk.start_index) as usize;
    let all_present = line_index_facts.iter().all(Option::is_some);
    let ordered = line_index_facts
        .iter()
        .enumerate()
        .all(|(offset, value)| value == &Some(chunk.start_index + offset as f64));
    logic::all(&[all_present, line_index_facts.len() == expected_len, ordered])
}

// ---------------------------------------------------------------------------
// Chunk equality (normalizeWireLines + rowsEqual + frameMetadataEqual)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
struct NormalizedCell {
    char_v: Option<Value>,
    fg_v: Option<Value>,
    bg_v: Option<Value>,
    flags_v: Option<Value>,
    width_v: Option<Value>,
}

#[derive(Debug, Clone)]
struct NormalizedLine {
    index: f64,
    cells: Vec<Option<NormalizedCell>>,
}

fn js_truthy(value: &Value) -> bool {
    logic::all(&[
        !value.is_null(),
        value.as_bool() != Some(false),
        value.as_f64() != Some(0.0) || value.is_array() || value.is_object(),
        value.as_str() != Some(""),
    ])
}

fn js_to_length(value: Option<&Value>) -> usize {
    let raw = value
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite())
        .unwrap_or(0.0)
        .max(0.0)
        .floor();
    raw.min(1_000_000.0) as usize
}

fn cell_from_legacy(value: &Value) -> Option<NormalizedCell> {
    value.as_object().map(|obj| NormalizedCell {
        char_v: obj.get("char").cloned(),
        fg_v: obj.get("fg").cloned(),
        bg_v: obj.get("bg").cloned(),
        flags_v: obj.get("flags").cloned(),
        width_v: obj.get("width").cloned(),
    })
}

fn expand_compact_line(line: &Value, cols: usize) -> Vec<Option<NormalizedCell>> {
    let obj = line.as_object();
    let mut styles: Vec<(Value, Value, Value)> =
        vec![(json_number(COMPACT_DEFAULT_FG), json_number(COMPACT_DEFAULT_BG), json_number(COMPACT_DEFAULT_FLAGS)); cols];
    field(obj, "s")
        .and_then(Value::as_array)
        .map(|spans| {
            for span in spans {
                let arr = span.as_array();
                let start = arr
                    .and_then(|items| items.first())
                    .and_then(Value::as_f64)
                    .unwrap_or(0.0)
                    .floor() as i64;
                let end = arr
                    .and_then(|items| items.get(1))
                    .and_then(Value::as_f64)
                    .unwrap_or(0.0)
                    .floor() as i64;
                let fg = arr
                    .and_then(|items| items.get(2))
                    .filter(|value| !value.is_null())
                    .cloned()
                    .unwrap_or(json_number(COMPACT_DEFAULT_FG));
                let bg = arr
                    .and_then(|items| items.get(3))
                    .filter(|value| !value.is_null())
                    .cloned()
                    .unwrap_or(json_number(COMPACT_DEFAULT_BG));
                let flags = arr
                    .and_then(|items| items.get(4))
                    .filter(|value| !value.is_null())
                    .cloned()
                    .unwrap_or(json_number(COMPACT_DEFAULT_FLAGS));
                let mut cursor = start;
                while cursor < end {
                    mux::mux2_lazy((cursor >= 0 && (cursor as usize) < cols), (), |_| Some( {
                        styles[cursor as usize] = (fg.clone(), bg.clone(), flags.clone());
                    }), |_| None);
                    cursor += 1;
                }
            }
        });
    let mut cells: Vec<Option<NormalizedCell>> = (0..cols)
        .map(|col| {
            let (fg, bg, flags) = &styles[col];
            Some(NormalizedCell {
                char_v: Some(json_number(32)),
                fg_v: Some(fg.clone()),
                bg_v: Some(bg.clone()),
                flags_v: Some(flags.clone()),
                width_v: Some(json_number(1)),
            })
        })
        .collect();
    let code_points: Vec<char> = field(obj, "t")
        .and_then(Value::as_str)
        .unwrap_or("")
        .chars()
        .collect();
    let widths = field(obj, "w").and_then(Value::as_array);
    let mut col: usize = 0;
    let mut index: usize = 0;
    while index < code_points.len() && col < cols {
        let width = widths
            .and_then(|items| items.get(index))
            .and_then(Value::as_f64)
            .filter(|v| *v == 2.0)
            .map(|_| 2usize)
            .unwrap_or(1);
        let cp = code_points[index] as u32;
        let (fg, bg, flags) = styles[col].clone();
        cells[col] = Some(NormalizedCell {
            char_v: Some(json_number(cp as i64)),
            fg_v: Some(fg.clone()),
            bg_v: Some(bg.clone()),
            flags_v: Some(flags.clone()),
            width_v: Some(json_number(width as i64)),
        });
        mux::mux2_lazy((width == 2 && col + 1 < cols), (), |_| Some( {
            cells[col + 1] = Some(NormalizedCell {
                char_v: Some(json_number(32)),
                fg_v: Some(fg.clone()),
                bg_v: Some(bg.clone()),
                flags_v: Some(flags.clone()),
                width_v: Some(json_number(0)),
            });
        }), |_| None);
        col += width;
        index += 1;
    }
    cells
}

fn legacy_cells(value: Option<&Value>) -> Vec<Option<NormalizedCell>> {
    value
        .filter(|cells| js_truthy(cells))
        .and_then(Value::as_array)
        .map(|cells| cells.iter().map(cell_from_legacy).collect())
        .unwrap_or_default()
}

fn normalize_wire_line(line: &Value, cols: usize) -> Option<NormalizedLine> {
    let obj = line.as_object();
    let is_compact = field(obj, "t").and_then(Value::as_str).is_some();
    let compact_line = mux::mux2_lazy(is_compact, (), |_| Some( {
        let index = field(obj, "i")
            .and_then(Value::as_f64)
            .map(|value| value.floor().max(0.0))
            .unwrap_or(f64::NAN);
        NormalizedLine {
            index,
            cells: expand_compact_line(line, cols),
        }
    }), |_| None);
    mux::mux_opt_lazy(compact_line, |value| Some(value), || {
        let map = obj?;
        let raw_index = map.get("index").and_then(Value::as_f64).filter(|v| v.is_finite())?;
        Some(NormalizedLine {
            index: raw_index.floor().max(0.0),
            cells: legacy_cells(map.get("cells")),
        })
    })
}

fn normalize_wire_lines(lines: Option<&Vec<Value>>, cols_value: Option<&Value>) -> Vec<NormalizedLine> {
    let cols = js_to_length(cols_value);
    let mut normalized: Vec<NormalizedLine> = lines
        .map(Vec::as_slice)
        .unwrap_or(&[])
        .iter()
        .filter_map(|line| normalize_wire_line(line, cols))
        .collect();
    normalized.sort_by(|left, right| {
        left.index
            .partial_cmp(&right.index)
            .unwrap_or(Ordering::Equal)
    });
    normalized
}

fn rows_equal(
    left: &[Option<NormalizedCell>],
    right: &[Option<NormalizedCell>],
) -> bool {
    left.len() == right.len()
        && left
            .iter()
            .zip(right.iter())
            .all(|(a, b)| a.is_some() && a == b)
}

fn normalized_lines_equal(left: &[NormalizedLine], right: &[NormalizedLine]) -> bool {
    left.len() == right.len()
        && left.iter().zip(right.iter()).all(|(a, b)| {
            logic::all(&[a.index == b.index, rows_equal(&a.cells, &b.cells)])
        })
}

fn chunks_equal(left: &Value, right: &Value) -> bool {
    let left_obj = left.as_object();
    let right_obj = right.as_object();
    let base_equal = logic::all(&[
        field(left_obj, "startIndex") == field(right_obj, "startIndex"),
        field(left_obj, "endIndex") == field(right_obj, "endIndex"),
        frame_metadata_equal(left, right),
    ]);
    let left_lines = normalize_wire_lines(
        field(left_obj, "lines").and_then(Value::as_array),
        field(left_obj, "cols"),
    );
    let right_lines = normalize_wire_lines(
        field(right_obj, "lines").and_then(Value::as_array),
        field(right_obj, "cols"),
    );
    logic::all(&[base_equal, normalized_lines_equal(&left_lines, &right_lines)])
}

fn project_chunk_payload(payload: &Value) -> Value {
    let source = payload.as_object();
    let keys = [
        "startIndex",
        "endIndex",
        "revision",
        "frameStartIndex",
        "frameEndIndex",
        "frameChunkCount",
        "generatedAt",
        "requestSentAt",
        "availableStartIndex",
        "availableEndIndex",
        "cols",
        "rows",
        "cursorKeysApp",
        "cursor",
    ];
    let mut projected = Map::new();
    for key in keys {
        field(source, key).map(|value| projected.insert(key.to_string(), value.clone()));
    }
    Value::Object(projected)
}

// ---------------------------------------------------------------------------
// Assembly decision
// ---------------------------------------------------------------------------

fn state_output_from_summary(state: &FrameStateSummary) -> FrameStateOutput {
    FrameStateOutput {
        frame_key: state.frame_key.clone(),
        revision: state.revision,
        frame_start_index: state.frame_start_index,
        frame_end_index: state.frame_end_index,
        frame_chunk_count: state.frame_chunk_count,
        generated_at: state.generated_at,
        first_received_at: state.first_received_at,
        retained_bytes: state.retained_bytes,
    }
}

fn decide_assemble(req: &FrameAssembleRequest) -> Result<FrameAssemblyAction, FrameAssemblyAction> {
    let payload_meta = req.payload_summary.as_ref().unwrap_or(&req.payload);
    let payload_obj = payload_meta.as_object();
    let current = req.current.as_ref();
    let now = req.received_at;
    let payload_revision = read_strict_integer(field(payload_obj, "revision"));

    let revision_lt_current = payload_revision
        .zip(current.map(|state| state.revision))
        .is_some_and(|(incoming, existing)| incoming < existing);
    reject_if(
        current.is_some() && revision_lt_current,
        || rejected(FrameAssemblyError::StaleFrame, FrameStatePolicy::Keep, None, payload_revision),
    )?;

    let incoming_supersedes = current.is_some()
        && payload_revision
            .zip(current.map(|state| state.revision))
            .is_some_and(|(incoming, existing)| incoming > existing);
    let expired = logic::all(&[
        current.is_some(),
        !incoming_supersedes,
        current.is_some_and(|state| now - state.first_received_at > FRAME_MAX_AGE_MS),
    ]);
    reject_if(expired, || {
        rejected(
            FrameAssemblyError::FrameAssemblyExpired,
            FrameStatePolicy::Clear,
            state_repair_range(current),
            current.map(|state| state.revision),
        )
    })?;

    let retained_current = current.filter(|_| !incoming_supersedes);
    let repair_revision = retained_current
        .map(|state| state.revision)
        .or(payload_revision.filter(|revision| *revision > 0.0));
    let has_chunk_count_key = payload_obj.is_some_and(|map| map.contains_key("frameChunkCount"));
    let has_chunk_window_metadata = payload_obj.is_some_and(|map| {
        ["frameStartIndex", "frameEndIndex", "frameChunkIndex"]
            .iter()
            .any(|key| map.contains_key(*key))
    });
    let declared_chunk_count = read_strict_integer(field(payload_obj, "frameChunkCount"));

    let early_interleaved = logic::all(&[
        retained_current.is_some(),
        payload_revision
            .zip(retained_current.map(|state| state.revision))
            .is_some_and(|(incoming, existing)| incoming == existing),
        logic::any(&[
            !has_chunk_count_key,
            declared_chunk_count.is_none(),
            declared_chunk_count.is_some_and(|count| count <= 1.0),
        ]),
    ]);
    reject_if(early_interleaved, || {
        rejected(
            FrameAssemblyError::InterleavedSameRevisionFrame,
            FrameStatePolicy::Clear,
            state_repair_range(retained_current),
            retained_current.map(|state| state.revision),
        )
    })?;

    let chunk_count_undefined = !has_chunk_count_key;
    reject_if(chunk_count_undefined && has_chunk_window_metadata, || {
        rejected(
            FrameAssemblyError::InvalidFrameMetadata,
            FrameStatePolicy::Clear,
            rejected_frame_repair_range(retained_current, payload_meta),
            repair_revision,
        )
    })?;
    reject_if(chunk_count_undefined, || FrameAssemblyAction::Passthrough)?;

    let declared_invalid = logic::any(&[
        declared_chunk_count.is_none(),
        declared_chunk_count.is_some_and(|count| count < 1.0),
    ]);
    reject_if(declared_invalid, || {
        rejected(
            FrameAssemblyError::InvalidFrameMetadata,
            FrameStatePolicy::Clear,
            rejected_frame_repair_range(retained_current, payload_meta),
            repair_revision,
        )
    })?;

    let declared_one = declared_chunk_count == Some(1.0);
    let single_metadata_mismatch = logic::any(&[
        field(payload_obj, "frameStartIndex") != field(payload_obj, "startIndex"),
        field(payload_obj, "frameEndIndex") != field(payload_obj, "endIndex"),
        !field(payload_obj, "frameChunkIndex")
            .and_then(Value::as_f64)
            .is_some_and(|value| value == 0.0),
    ]);
    reject_if(declared_one && has_chunk_window_metadata && single_metadata_mismatch, || {
        rejected(
            FrameAssemblyError::InvalidFrameMetadata,
            FrameStatePolicy::Clear,
            payload_frame_repair_range(payload_meta),
            repair_revision,
        )
    })?;
    reject_if(declared_one, || FrameAssemblyAction::Passthrough)?;

    let chunk = validate_frame_chunk_metadata(payload_meta);
    let invalid_chunk_interleaved = logic::all(&[
        chunk.is_none(),
        retained_current.is_some(),
        payload_revision
            .zip(retained_current.map(|state| state.revision))
            .is_some_and(|(incoming, existing)| incoming == existing),
    ]);
    let invalid_chunk_error = mux::mux2(
        invalid_chunk_interleaved,
        FrameAssemblyError::InterleavedSameRevisionFrame,
        FrameAssemblyError::InvalidFrameMetadata,
    );
    let invalid_chunk_range = mux::mux2(
        invalid_chunk_interleaved,
        state_repair_range(retained_current),
        rejected_frame_repair_range(retained_current, payload_meta),
    );
    let invalid_chunk_revision = mux::mux2(
        invalid_chunk_interleaved,
        retained_current.map(|state| state.revision),
        repair_revision,
    );
    reject_if(chunk.is_none(), || {
        rejected(
            invalid_chunk_error,
            FrameStatePolicy::Clear,
            invalid_chunk_range,
            invalid_chunk_revision,
        )
    })?;
    let chunk = mux::mux_opt_lazy(chunk, |value| value, || unreachable!());

    let mismatch_state = retained_current.filter(|state| state.frame_key != chunk.frame_key);
    let mismatch_stale = mismatch_state.is_some_and(|state| chunk.revision < state.revision);
    reject_if(mismatch_stale, || {
        rejected(
            FrameAssemblyError::StaleFrame,
            FrameStatePolicy::Keep,
            None,
            Some(chunk.revision),
        )
    })?;
    let mismatch_same_revision = mismatch_state.is_some_and(|state| chunk.revision == state.revision);
    reject_if(mismatch_same_revision, || {
        rejected(
            FrameAssemblyError::InterleavedSameRevisionFrame,
            FrameStatePolicy::Clear,
            state_repair_range(mismatch_state),
            mismatch_state.map(|state| state.revision),
        )
    })?;
    let mismatch_newer = mismatch_state.is_some_and(|state| chunk.revision > state.revision);
    let superseded_frame_key = mux::mux_opt_lazy(mux::mux2_lazy(mismatch_newer, (), |_| Some( mismatch_state.map(|state| state.frame_key.clone())), |_| None)
        .flatten(), |value| Some(value), || {
            mux::mux2_lazy(incoming_supersedes, (), |_| Some( current.map(|state| state.frame_key.clone())), |_| None)
                .flatten()
        });
    let effective_state: Option<&FrameStateSummary> =
        mux::mux2(mismatch_newer, None, retained_current);

    reject_if(frame_metadata_exceeds_resource_limits(payload_meta), || {
        rejected(
            FrameAssemblyError::FrameResourceLimitExceeded,
            FrameStatePolicy::Clear,
            Some(FrameRepairRange {
                start_index: chunk.frame_start_index,
                end_index: chunk.frame_end_index,
            }),
            Some(chunk.revision),
        )
    })?;

    let line_index_facts = mux::mux2_lazy(
        req.payload_summary.is_some(),
        (),
        |_| {
            req.payload_line_indices
                .iter()
                .map(|value| read_strict_integer(Some(value)))
                .collect::<Vec<_>>()
        },
        |_| line_index_facts_from_payload(payload_meta),
    );
    let dense = chunk_lines_are_dense(&line_index_facts, &chunk);
    reject_if(!dense, || {
        let chunk_range = FrameRepairRange {
            start_index: chunk.frame_start_index,
            end_index: chunk.frame_end_index,
        };
        rejected(
            FrameAssemblyError::InvalidChunkLines,
            FrameStatePolicy::Clear,
            state_repair_range(effective_state).or(Some(chunk_range)),
            effective_state
                .map(|state| state.revision)
                .or(Some(chunk.revision)),
        )
    })?;

    let existing_state_output = effective_state.map(state_output_from_summary);
    let fresh_state_output = FrameStateOutput {
        frame_key: chunk.frame_key.clone(),
        revision: chunk.revision,
        frame_start_index: chunk.frame_start_index,
        frame_end_index: chunk.frame_end_index,
        frame_chunk_count: chunk.frame_chunk_count,
        generated_at: chunk.generated_at,
        first_received_at: now,
        retained_bytes: 0.0,
    };
    let next_state = existing_state_output.unwrap_or(fresh_state_output);

    let previous_present = logic::all(&[effective_state.is_some(), req.previous_chunk.is_some()]);
    let previous_equal = req
        .previous_chunk
        .as_ref()
        .map_or(false, |previous| chunks_equal(previous, &req.payload));
    reject_if(previous_present && !previous_equal, || {
        rejected(
            FrameAssemblyError::ConflictingDuplicateChunk,
            FrameStatePolicy::Clear,
            Some(FrameRepairRange {
                start_index: next_state.frame_start_index,
                end_index: next_state.frame_end_index,
            }),
            Some(next_state.revision),
        )
    })?;
    reject_if(previous_present, || FrameAssemblyAction::PendingKeep {
        state: next_state.clone(),
        superseded_frame_key: superseded_frame_key.clone(),
    })?;

    let next_retained = next_state.retained_bytes + req.payload_bytes;
    reject_if(next_retained > FRAME_MAX_RETAINED_BYTES, || {
        rejected(
            FrameAssemblyError::FrameResourceLimitExceeded,
            FrameStatePolicy::Clear,
            Some(FrameRepairRange {
                start_index: next_state.frame_start_index,
                end_index: next_state.frame_end_index,
            }),
            Some(next_state.revision),
        )
    })?;
    let mut stored_state = next_state;
    stored_state.retained_bytes = next_retained;

    let existing_chunk_count = effective_state.map_or(0.0, |state| state.chunks.len() as f64);
    let becomes_complete = existing_chunk_count + 1.0 == chunk.frame_chunk_count;
    let chunk_source = mux::mux2(
        effective_state.is_some(),
        FrameChunkSource::Current,
        FrameChunkSource::Empty,
    );
    reject_if(!becomes_complete, || FrameAssemblyAction::PendingStore {
        state: stored_state.clone(),
        chunk_source,
        superseded_frame_key: superseded_frame_key.clone(),
    })?;

    let mut summaries: Vec<StoredChunkSummary> = effective_state
        .map(|state| state.chunks.clone())
        .unwrap_or_default();
    summaries.push(StoredChunkSummary {
        chunk_index: chunk.frame_chunk_index,
        payload: project_chunk_payload(payload_meta),
    });
    summaries.sort_by(|left, right| {
        left.chunk_index
            .partial_cmp(&right.chunk_index)
            .unwrap_or(Ordering::Equal)
    });
    let first_payload = summaries
        .first()
        .map(|summary| summary.payload.clone())
        .ok_or_else(|| {
            rejected(
                FrameAssemblyError::NonContiguousFrame,
                FrameStatePolicy::Clear,
                Some(FrameRepairRange {
                    start_index: stored_state.frame_start_index,
                    end_index: stored_state.frame_end_index,
                }),
                Some(stored_state.revision),
            )
        })?;

    let mut expected_index = stored_state.frame_start_index;
    let mut failure: Option<FrameAssemblyError> = None;
    for (position, summary) in summaries.iter().enumerate() {
        let summary_obj = summary.payload.as_object();
        let actual_index_matches = summary.chunk_index == position as f64;
        let start_matches = field(summary_obj, "startIndex")
            .and_then(Value::as_f64)
            .is_some_and(|start| start == expected_index);
        let metadata_matches = frame_metadata_equal(&first_payload, &summary.payload);
        let step_ok = logic::all(&[actual_index_matches, start_matches, metadata_matches]);
        let step_error = mux::mux2(
            logic::any(&[!actual_index_matches, !start_matches]),
            FrameAssemblyError::NonContiguousFrame,
            FrameAssemblyError::InconsistentFrameMetadata,
        );
        failure = failure.or((!step_ok).then_some(step_error));
        expected_index = field(summary_obj, "endIndex")
            .and_then(Value::as_f64)
            .unwrap_or(f64::NAN);
    }
    let end_matches = expected_index == stored_state.frame_end_index;
    let final_error = failure.or((!end_matches).then_some(FrameAssemblyError::NonContiguousFrame));
    reject_if(final_error.is_some(), || {
        rejected(
            final_error.unwrap_or(FrameAssemblyError::NonContiguousFrame),
            FrameStatePolicy::Clear,
            Some(FrameRepairRange {
                start_index: stored_state.frame_start_index,
                end_index: stored_state.frame_end_index,
            }),
            Some(stored_state.revision),
        )
    })?;

    Ok(FrameAssemblyAction::Complete {
        frame_start_index: stored_state.frame_start_index,
        frame_end_index: stored_state.frame_end_index,
        chunk_indices: summaries.iter().map(|summary| summary.chunk_index).collect(),
    })
}

fn decide_expire(req: &FrameExpireRequest) -> FrameExpireOutcome {
    let current = req.current.as_ref();
    let expired = current.is_some_and(|state| {
        req.received_at - state.first_received_at > FRAME_MAX_AGE_MS
    });
    mux::mux2(
        expired,
        FrameExpireOutcome::Rejected {
            error: FrameAssemblyError::FrameAssemblyExpired,
            state_policy: FrameStatePolicy::Clear,
            repair_range: state_repair_range(current),
            repair_revision: current.map(|state| state.revision),
        },
        FrameExpireOutcome::None,
    )
}

// ---------------------------------------------------------------------------
// Circuits
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct FrameAssembleFacts {
    request: FrameAssembleRequest,
}

zterm_chips_linear!(
    pub frame_assemble_chips, CompositeChip<TerminalColdPolicy, FrameAssembleRequest, FrameAssemblyAction>,
    "terminal.frame.assemble", "terminal_frame_assemble_request", "terminal_frame_assemble_facts", "terminal_frame_assemble_action",
    ("terminal.prepare_frame_assemble_request", chip_prepare_frame_assemble_request), ("terminal.decide_frame_assemble_action", chip_decide_frame_assemble_action),
);

fn chip_prepare_frame_assemble_request(
    _cold: &TerminalColdPolicy,
    request: FrameAssembleRequest,
) -> Result<FrameAssembleFacts, String> {
    let received_at_valid = request.received_at.is_finite()
        && request.received_at.fract() == 0.0
        && request.received_at >= 0.0
        && request.received_at <= MAX_SAFE_INTEGER;
    received_at_valid
        .then_some(FrameAssembleFacts { request })
        .ok_or_else(|| {
            "buffer frame assembly receivedAt must be a non-negative safe integer".to_string()
        })
}

fn chip_decide_frame_assemble_action(
    _cold: &TerminalColdPolicy,
    facts: FrameAssembleFacts,
) -> Result<FrameAssemblyAction, String> {
    Ok(mux::mux_result_lazy(
        decide_assemble(&facts.request),
        |action| action,
        |action| action,
    ))
}

#[derive(Debug, Clone)]
pub struct FrameExpireFacts {
    request: FrameExpireRequest,
}

zterm_chips_linear!(
    pub frame_expire_chips, CompositeChip<TerminalColdPolicy, FrameExpireRequest, FrameExpireOutcome>,
    "terminal.frame.expire", "terminal_frame_expire_request", "terminal_frame_expire_facts", "terminal_frame_expire_action",
    ("terminal.prepare_frame_expire_request", chip_prepare_frame_expire_request), ("terminal.decide_frame_expire_action", chip_decide_frame_expire_action),
);

fn chip_prepare_frame_expire_request(
    _cold: &TerminalColdPolicy,
    request: FrameExpireRequest,
) -> Result<FrameExpireFacts, String> {
    let received_at_valid = request.received_at.is_finite()
        && request.received_at.fract() == 0.0
        && request.received_at >= 0.0
        && request.received_at <= MAX_SAFE_INTEGER;
    received_at_valid
        .then_some(FrameExpireFacts { request })
        .ok_or_else(|| {
            "buffer frame assembly receivedAt must be a non-negative safe integer".to_string()
        })
}

fn chip_decide_frame_expire_action(
    _cold: &TerminalColdPolicy,
    facts: FrameExpireFacts,
) -> Result<FrameExpireOutcome, String> {
    Ok(decide_expire(&facts.request))
}

#[cfg(test)]
mod tests {
    use super::*;
    use pipeline_runtime::ontology::CompositeChip;
    use serde_json::json;

    fn row(index: i64, text: &str) -> Value {
        let cells: Vec<Value> = text
            .chars()
            .map(|ch| {
                json!({
                    "char": ch as u32,
                    "fg": 256,
                    "bg": 256,
                    "flags": 0,
                    "width": 1,
                })
            })
            .collect();
        json!({ "index": index, "cells": cells })
    }

    fn payload(rev: i64, chunk_index: i64, start: i64, end: i64, prefix: &str) -> Value {
        let lines: Vec<Value> = (start..end)
            .map(|index| row(index, &format!("{prefix}-{index}")))
            .collect();
        json!({
            "revision": rev,
            "startIndex": start,
            "endIndex": end,
            "frameStartIndex": 100,
            "frameEndIndex": 104,
            "frameChunkIndex": chunk_index,
            "frameChunkCount": 2,
            "generatedAt": 1234,
            "availableStartIndex": 100,
            "availableEndIndex": 104,
            "cols": 80,
            "rows": 24,
            "cursorKeysApp": false,
            "cursor": null,
            "lines": lines,
        })
    }

    fn request(current: Option<FrameStateSummary>, payload: Value, previous: Option<Value>, received_at: f64) -> FrameAssembleRequest {
        FrameAssembleRequest {
            current,
            payload,
            payload_summary: None,
            payload_line_indices: Vec::new(),
            previous_chunk: previous,
            payload_bytes: 128.0,
            received_at,
        }
    }

    fn run(req: FrameAssembleRequest) -> FrameAssemblyAction {
        frame_assemble_chips()
            .run(&crate::terminal_planner::DEFAULT_TERMINAL_COLD_POLICY, req)
            .unwrap()
    }

    #[test]
    fn incomplete_then_complete_keeps_pending_and_assembles() {
        let first = run(request(None, payload(11, 0, 100, 102, "new"), None, 1000.0));
        let pending_state = match first {
            FrameAssemblyAction::PendingStore { state, chunk_source, .. } => {
                assert_eq!(chunk_source, FrameChunkSource::Empty);
                state
            }
            other => panic!("expected pending-store, got {other:?}"),
        };

        let second_payload = payload(11, 1, 102, 104, "new");
        let first_payload = payload(11, 0, 100, 102, "new");
        let current = FrameStateSummary {
            frame_key: pending_state.frame_key.clone(),
            revision: pending_state.revision,
            frame_start_index: pending_state.frame_start_index,
            frame_end_index: pending_state.frame_end_index,
            frame_chunk_count: pending_state.frame_chunk_count,
            generated_at: pending_state.generated_at,
            first_received_at: 1000.0,
            retained_bytes: 128.0,
            chunks: vec![StoredChunkSummary {
                chunk_index: 0.0,
                payload: project_chunk_payload(&first_payload),
            }],
        };
        let second = run(request(Some(current), second_payload, None, 1001.0));
        match second {
            FrameAssemblyAction::Complete { chunk_indices, .. } => {
                assert_eq!(chunk_indices, vec![0.0, 1.0]);
            }
            other => panic!("expected complete, got {other:?}"),
        }
    }

    #[test]
    fn rejects_conflicting_duplicate_chunk_and_stale_revision() {
        let first_payload = payload(11, 0, 100, 102, "new");
        let frame_key = validate_frame_chunk_metadata(&first_payload)
            .unwrap()
            .frame_key;
        let state = FrameStateSummary {
            frame_key,
            revision: 11.0,
            frame_start_index: 100.0,
            frame_end_index: 104.0,
            frame_chunk_count: 2.0,
            generated_at: 1234.0,
            first_received_at: 1000.0,
            retained_bytes: 128.0,
            chunks: vec![StoredChunkSummary {
                chunk_index: 0.0,
                payload: project_chunk_payload(&first_payload),
            }],
        };
        let stale = run(request(
            Some(state.clone()),
            payload(10, 1, 102, 104, "new"),
            None,
            1001.0,
        ));
        assert!(matches!(
            stale,
            FrameAssemblyAction::Rejected { error: FrameAssemblyError::StaleFrame, state_policy: FrameStatePolicy::Keep, .. }
        ));

        let conflict = run(request(
            Some(state),
            payload(11, 0, 100, 102, "conflict"),
            Some(first_payload),
            1001.0,
        ));
        assert!(matches!(
            conflict,
            FrameAssemblyAction::Rejected { error: FrameAssemblyError::ConflictingDuplicateChunk, .. }
        ));
    }

    fn payload_summary_only(payload: &Value) -> FrameAssembleRequest {
        let mut meta = payload.as_object().unwrap().clone();
        meta.remove("lines");
        let indices: Vec<Value> = payload
            .as_object()
            .and_then(|map| map.get("lines"))
            .and_then(Value::as_array)
            .map(|lines| {
                lines
                    .iter()
                    .map(|line| {
                        let obj = line.as_object();
                        field(obj, "i")
                            .or_else(|| field(obj, "index"))
                            .cloned()
                            .unwrap_or(Value::Null)
                    })
                    .collect()
            })
            .unwrap_or_default();
        FrameAssembleRequest {
            current: None,
            payload: Value::Null,
            payload_summary: Some(Value::Object(meta)),
            payload_line_indices: indices,
            previous_chunk: None,
            payload_bytes: 128.0,
            received_at: 1000.0,
        }
    }

    #[test]
    fn summary_only_request_keeps_frame_decisions_without_payload_lines() {
        let first_payload = payload(11, 0, 100, 102, "new");
        let first = run(payload_summary_only(&first_payload));
        let current = match first {
            FrameAssemblyAction::PendingStore { state, .. } => FrameStateSummary {
                frame_key: state.frame_key,
                revision: state.revision,
                frame_start_index: state.frame_start_index,
                frame_end_index: state.frame_end_index,
                frame_chunk_count: state.frame_chunk_count,
                generated_at: state.generated_at,
                first_received_at: state.first_received_at,
                retained_bytes: state.retained_bytes,
                chunks: vec![StoredChunkSummary {
                    chunk_index: 0.0,
                    payload: project_chunk_payload(&first_payload),
                }],
            },
            other => panic!("expected pending-store, got {other:?}"),
        };
        let second_payload = payload(11, 1, 102, 104, "new");
        let mut second = payload_summary_only(&second_payload);
        second.current = Some(current);
        second.received_at = 1001.0;
        match run(second) {
            FrameAssemblyAction::Complete { chunk_indices, .. } => {
                assert_eq!(chunk_indices, vec![0.0, 1.0]);
            }
            other => panic!("expected complete, got {other:?}"),
        }
        let mut invalid = payload_summary_only(&second_payload);
        invalid.payload_line_indices = vec![serde_json::json!(102), serde_json::json!(104)];
        assert!(matches!(
            run(invalid),
            FrameAssemblyAction::Rejected { error: FrameAssemblyError::InvalidChunkLines, .. }
        ));
    }

    #[test]
    fn expires_pending_frame_after_max_age() {
        let current = FrameStateSummary {
            frame_key: "key".to_string(),
            revision: 11.0,
            frame_start_index: 100.0,
            frame_end_index: 104.0,
            frame_chunk_count: 2.0,
            generated_at: 1234.0,
            first_received_at: 1000.0,
            retained_bytes: 128.0,
            chunks: vec![],
        };
        let outcome = frame_expire_chips()
            .run(
                &crate::terminal_planner::DEFAULT_TERMINAL_COLD_POLICY,
                FrameExpireRequest {
                    current: Some(current),
                    received_at: 1000.0 + FRAME_MAX_AGE_MS + 1.0,
                },
            )
            .unwrap();
        assert!(matches!(
            outcome,
            FrameExpireOutcome::Rejected { error: FrameAssemblyError::FrameAssemblyExpired, .. }
        ));
    }
}
