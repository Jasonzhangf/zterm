//! Shared SESE adapters and `OnceLock`-memoized compiled graph plans used by
//! project Graphs migrated to the DAGpipe single-input/single-output contract.

use pipeline_runtime::*;
use serde_json::{json, Map, Value};
use std::collections::{BTreeSet, HashMap};

const EXTRACT_PREFIX: &str = "dagpipe.extract.";
const COLLECT_PREFIX: &str = "dagpipe.collect.";

struct RequestExtract;

impl Operator for RequestExtract {
    fn name(&self) -> &'static str {
        "dagpipe.request.extract"
    }

    fn version(&self) -> &'static str {
        "0.1"
    }

    fn input_type(&self) -> ValueType {
        ValueType::Object
    }

    fn output_type(&self) -> ValueType {
        ValueType::Any
    }

    fn execute(&self, input: Value, context: &OperatorContext) -> Result<Value, String> {
        let request = input
            .as_object()
            .ok_or("dagpipe extract requires an object input")?;
        let field = context
            .node_id
            .strip_prefix(EXTRACT_PREFIX)
            .ok_or_else(|| format!("invalid extract node id `{}`", context.node_id))?;
        request
            .get(field)
            .cloned()
            .ok_or_else(|| format!("dagpipe request is missing extracted field `{field}`"))
    }
}

struct ResultCollect;

impl Operator for ResultCollect {
    fn name(&self) -> &'static str {
        "dagpipe.result.collect"
    }

    fn version(&self) -> &'static str {
        "0.1"
    }

    fn input_type(&self) -> ValueType {
        ValueType::Array
    }

    fn output_type(&self) -> ValueType {
        ValueType::Object
    }

    fn execute(&self, input: Value, context: &OperatorContext) -> Result<Value, String> {
        let values = input
            .as_array()
            .cloned()
            .ok_or("dagpipe result collect requires an array input")?;
        let keys: Vec<&str> = context
            .node_id
            .strip_prefix(COLLECT_PREFIX)
            .ok_or_else(|| format!("invalid collect node id `{}`", context.node_id))?
            .split(',')
            .collect();
        if keys.len() != values.len() {
            return Err(format!(
                "dagpipe result collect arity mismatch for `{}`: keys={} values={}",
                context.node_id,
                keys.len(),
                values.len()
            ));
        }
        let mut result = Map::new();
        for (key, value) in keys.into_iter().zip(values) {
            result.insert(key.to_string(), value);
        }
        Ok(Value::Object(result))
    }
}

pub fn register_sese_operators(registry: &mut Registry) {
    registry
        .register(RequestExtract)
        .expect("register dagpipe.request.extract");
    registry
        .register(ResultCollect)
        .expect("register dagpipe.result.collect");
}

fn parse_extract_fields(graph_json: &Value) -> Vec<String> {
    graph_json
        .get("nodes")
        .and_then(Value::as_array)
        .map(|nodes| {
            nodes
                .iter()
                .filter(|node| {
                    node.get("operator")
                        .and_then(Value::as_str)
                        .is_some_and(|op| op == "dagpipe.request.extract")
                })
                .filter_map(|node| {
                    node.get("id")
                        .and_then(Value::as_str)
                        .and_then(|id| id.strip_prefix(EXTRACT_PREFIX))
                        .map(|field| field.to_string())
                })
                .collect()
        })
        .unwrap_or_default()
}

fn wrap_fields(extract_fields: &[String], inputs: &mut HashMap<String, Value>) -> bool {
    if inputs.contains_key("arc.request") || extract_fields.is_empty() {
        return false;
    }
    let mut request = Map::new();
    for field in extract_fields {
        let value = inputs
            .remove(field)
            .unwrap_or_else(|| Value::Object(Map::new()));
        request.insert(field.clone(), value);
    }
    inputs.insert("arc.request".to_string(), Value::Object(request));
    true
}

/// Builds the single request ARC from caller-supplied legacy module arcs when
/// the graph contains request-extract nodes. Returns true when wrapping was
/// applied; callers leave `inputs` otherwise untouched.
pub fn wrap_request_inputs(graph_json: &Value, inputs: &mut HashMap<String, Value>) -> bool {
    let fields = parse_extract_fields(graph_json);
    wrap_fields(&fields, inputs)
}

/// Converts a DAGpipe result ARC back into the historical output ARC map so
/// existing Rust and TypeScript callers keep reading the same output keys.
pub fn unwrap_result_outputs(outputs: &HashMap<String, ArcValue>) -> HashMap<String, ArcValue> {
    let Some(result_arc) = outputs.get("arc.result") else {
        return outputs.clone();
    };
    let Some(result) = result_arc.payload.as_object() else {
        return outputs.clone();
    };
    let mut legacy = outputs
        .iter()
        .filter(|(id, _)| id.as_str() != "arc.result")
        .map(|(id, arc)| (id.clone(), arc.clone()))
        .collect::<HashMap<String, ArcValue>>();
    for (id, payload) in result {
        legacy.insert(
            id.clone(),
            ArcValue {
                id: id.clone(),
                version: result_arc.version,
                schema: ValueType::Any,
                payload: payload.clone(),
            },
        );
    }
    legacy
}

/// Memoized pre-compiled SESE graph plan eliminating per-request JSON graph
/// parsing, `Registry` construction, and graph compilation on hot paths.
pub struct CachedGraphPlan {
    pub compiled: CompiledGraph,
    pub extract_fields: Vec<String>,
}

pub fn build_cached_plan(
    graph_json: &str,
    registry: &Registry,
) -> Result<CachedGraphPlan, CompileError> {
    let graph = parse_graph_json(graph_json)?;
    let raw_value: Value = serde_json::from_str(graph_json).unwrap_or_default();
    let extract_fields = parse_extract_fields(&raw_value);
    let compiled = compile(graph, registry, &BTreeSet::new())?;
    Ok(CachedGraphPlan {
        compiled,
        extract_fields,
    })
}

pub fn run_cached_plan(
    plan: Result<&CachedGraphPlan, &CompileError>,
    request: Value,
) -> serde_json::Result<Value> {
    let plan = match plan {
        Ok(plan) => plan,
        Err(error) => return Ok(json!({ "ok": false, "error": error.message })),
    };
    let request_obj = match request {
        Value::Object(map) => map,
        _ => Map::new(),
    };
    let execution_id = request_obj
        .get("execution_id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or("execution")
        .to_string();
    let attempt_id = request_obj
        .get("attempt_id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or("attempt")
        .to_string();
    let mut inputs_map = request_obj
        .get("inputs")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .collect::<HashMap<String, Value>>();
    wrap_fields(&plan.extract_fields, &mut inputs_map);

    let identity = Identity {
        project_id: "zterm".into(),
        graph_id: plan.compiled.id().into(),
        graph_version: plan.compiled.version().into(),
        execution_id,
        attempt_id,
    };
    let runtime = Runtime::new(BTreeSet::new());
    match runtime.run(
        &plan.compiled,
        identity,
        inputs_map,
        &Cancellation::default(),
    ) {
        Ok(result) => {
            let mut outputs = Map::new();
            for (arc_id, arc) in unwrap_result_outputs(&result.outputs) {
                outputs.insert(arc_id, arc.payload);
            }
            Ok(json!({ "ok": true, "outputs": Value::Object(outputs) }))
        }
        Err(failure) => Ok(json!({
            "ok": false,
            "error": failure.error.message,
        })),
    }
}

pub fn run_cached_single_output(
    plan: Result<&CachedGraphPlan, &CompileError>,
    request: Value,
    output_arc: &str,
) -> serde_json::Result<Value> {
    let plan = match plan {
        Ok(plan) => plan,
        Err(error) => return Ok(json!({ "ok": false, "error": error.message })),
    };
    let execution_id = request
        .get("execution_id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or("execution")
        .to_string();
    let attempt_id = request
        .get("attempt_id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or("attempt")
        .to_string();
    let mut inputs_map = request
        .get("inputs")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .collect::<HashMap<String, Value>>();
    wrap_fields(&plan.extract_fields, &mut inputs_map);

    let identity = Identity {
        project_id: "zterm".into(),
        graph_id: plan.compiled.id().into(),
        graph_version: plan.compiled.version().into(),
        execution_id,
        attempt_id,
    };
    let runtime = Runtime::new(BTreeSet::new());
    match runtime.run(
        &plan.compiled,
        identity,
        inputs_map,
        &Cancellation::default(),
    ) {
        Ok(result) => {
            let output = unwrap_result_outputs(&result.outputs)
                .get(output_arc)
                .map(|arc| arc.payload.clone())
                .unwrap_or(Value::Null);
            Ok(json!({
                "ok": true,
                "outputs": {
                    output_arc: output,
                }
            }))
        }
        Err(failure) => Ok(json!({
            "ok": false,
            "error": failure.error.message,
            "journal": serde_json::to_value(failure.journal).unwrap_or(Value::Null),
        })),
    }
}
