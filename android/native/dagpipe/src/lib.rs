pub mod ontology;
pub mod phase2_core;
pub mod phase3_core;
pub mod phase4_core;
pub mod phase5_core;
pub mod phase6_core;
pub mod phase7_core;

#[cfg(feature = "napi")]
use napi_derive::napi;

#[cfg(feature = "android-jni")]
mod android_jni;

#[cfg(feature = "napi")]
fn json_to_string(result: serde_json::Result<serde_json::Value>) -> String {
    match result {
        Ok(value) => serde_json::to_string(&value)
            .unwrap_or_else(|_| r#"{"ok":false,"error":"json encode failed"}"#.into()),
        Err(error) => serde_json::to_string(&serde_json::json!({
            "ok": false,
            "error": error.to_string(),
        }))
        .unwrap_or_default(),
    }
}

pub fn compile_all_dagpipe_phases_result() -> Result<Vec<String>, String> {
    let mut graphs = Vec::new();
    graphs.extend(phase2_core::compile_phase2_graphs().map_err(|error| error.message)?);
    graphs.extend(phase3_core::compile_phase3_graphs().map_err(|error| error.message)?);
    graphs.extend(phase4_core::compile_phase4_graphs().map_err(|error| error.message)?);
    graphs.extend(phase5_core::compile_phase5_graphs().map_err(|error| error.message)?);
    graphs.extend(phase6_core::compile_phase6_graphs().map_err(|error| error.message)?);
    graphs.extend(phase7_core::compile_phase7_graphs().map_err(|error| error.message)?);
    Ok(graphs)
}

#[cfg(feature = "napi")]
#[napi]
pub fn inspect_dagpipe() -> String {
    match ontology::inspect_dagpipe_json() {
        Ok(value) => serde_json::to_string(&value)
            .unwrap_or_else(|_| r#"{"ok":false,"error":"json encode failed"}"#.into()),
        Err(error) => serde_json::to_string(&serde_json::json!({
            "ok": false,
            "error": error,
        }))
        .unwrap_or_else(|_| r#"{"ok":false,"error":"json encode failed"}"#.into()),
    }
}

#[cfg(feature = "napi")]
#[napi]
pub fn compile_phase0() -> String {
    compile_all_dagpipe_phases()
}

#[cfg(feature = "napi")]
#[napi]
pub fn compile_all_dagpipe_phases() -> String {
    match compile_all_dagpipe_phases_result() {
        Ok(graphs) => serde_json::to_string(&serde_json::json!({
            "ok": true,
            "graphs": graphs,
        }))
        .unwrap_or_else(|_| r#"{"ok":false,"error":"json encode failed"}"#.into()),
        Err(error) => serde_json::to_string(&serde_json::json!({
            "ok": false,
            "error": error,
        }))
        .unwrap_or_else(|_| r#"{"ok":false,"error":"json encode failed"}"#.into()),
    }
}

#[cfg(feature = "napi")]
#[napi]
pub fn compile_phase2() -> String {
    match phase2_core::compile_phase2_graphs() {
        Ok(graphs) => json_to_string(Ok(serde_json::json!({ "ok": true, "graphs": graphs }))),
        Err(error) => {
            serde_json::to_string(&serde_json::json!({ "ok": false, "error": error.message }))
                .unwrap_or_default()
        }
    }
}

#[cfg(feature = "napi")]
#[napi]
pub fn run_phase2_relay(input_json: String) -> String {
    json_to_string(phase2_core::run_phase2_relay_json(input_json))
}

#[cfg(feature = "napi")]
#[napi]
pub fn run_phase2_daemon_connection(input_json: String) -> String {
    json_to_string(phase2_core::run_phase2_daemon_connection_json(input_json))
}

#[cfg(feature = "napi")]
#[napi]
pub fn compile_phase3() -> String {
    match phase3_core::compile_phase3_graphs() {
        Ok(graphs) => json_to_string(Ok(serde_json::json!({ "ok": true, "graphs": graphs }))),
        Err(error) => {
            serde_json::to_string(&serde_json::json!({ "ok": false, "error": error.message }))
                .unwrap_or_default()
        }
    }
}

#[cfg(feature = "napi")]
#[napi]
pub fn run_phase3_upload(input_json: String) -> String {
    json_to_string(phase3_core::run_phase3_upload_json(input_json))
}

#[cfg(feature = "napi")]
#[napi]
pub fn run_phase3_attachment(input_json: String) -> String {
    json_to_string(phase3_core::run_phase3_attachment_json(input_json))
}

#[cfg(feature = "napi")]
#[napi]
pub fn run_phase3_screenshot(input_json: String) -> String {
    json_to_string(phase3_core::run_phase3_screenshot_json(input_json))
}

#[cfg(feature = "napi")]
#[napi]
pub fn compile_phase4() -> String {
    match phase4_core::compile_phase4_graphs() {
        Ok(graphs) => json_to_string(Ok(serde_json::json!({ "ok": true, "graphs": graphs }))),
        Err(error) => {
            serde_json::to_string(&serde_json::json!({ "ok": false, "error": error.message }))
                .unwrap_or_default()
        }
    }
}

#[cfg(feature = "napi")]
#[napi]
pub fn run_phase4_remote_window(input_json: String) -> String {
    json_to_string(phase4_core::run_phase4_remote_window_json(input_json))
}

#[cfg(feature = "napi")]
#[napi]
pub fn compile_phase5() -> String {
    match phase5_core::compile_phase5_graphs() {
        Ok(graphs) => json_to_string(Ok(serde_json::json!({ "ok": true, "graphs": graphs }))),
        Err(error) => {
            serde_json::to_string(&serde_json::json!({ "ok": false, "error": error.message }))
                .unwrap_or_default()
        }
    }
}

#[cfg(feature = "napi")]
#[napi]
pub fn run_phase5_shell_lifecycle(input_json: String) -> String {
    json_to_string(phase5_core::run_phase5_shell_lifecycle_json(input_json))
}

#[cfg(feature = "napi")]
#[napi]
pub fn run_phase5_preview_lattice(input_json: String) -> String {
    json_to_string(phase5_core::run_phase5_preview_lattice_json(input_json))
}

#[cfg(feature = "napi")]
#[napi]
pub fn compile_phase6() -> String {
    match phase6_core::compile_phase6_graphs() {
        Ok(graphs) => json_to_string(Ok(serde_json::json!({ "ok": true, "graphs": graphs }))),
        Err(error) => {
            serde_json::to_string(&serde_json::json!({ "ok": false, "error": error.message }))
                .unwrap_or_default()
        }
    }
}

#[cfg(feature = "napi")]
#[napi]
pub fn run_phase6_composition(input_json: String) -> String {
    json_to_string(phase6_core::run_phase6_composition_json(input_json))
}

#[cfg(feature = "napi")]
#[napi]
pub fn run_phase6_control(input_json: String) -> String {
    json_to_string(phase6_core::run_phase6_control_json(input_json))
}

#[cfg(feature = "napi")]
#[napi]
pub fn run_phase6_config_export(input_json: String) -> String {
    json_to_string(phase6_core::run_phase6_config_export_json(input_json))
}

#[cfg(feature = "napi")]
#[napi]
pub fn run_phase6_config_import(input_json: String) -> String {
    json_to_string(phase6_core::run_phase6_config_import_json(input_json))
}

#[cfg(feature = "napi")]
#[napi]
pub fn compile_phase7() -> String {
    match phase7_core::compile_phase7_graphs() {
        Ok(graphs) => json_to_string(Ok(serde_json::json!({ "ok": true, "graphs": graphs }))),
        Err(error) => {
            serde_json::to_string(&serde_json::json!({ "ok": false, "error": error.message }))
                .unwrap_or_default()
        }
    }
}

#[cfg(feature = "napi")]
#[napi]
pub fn run_phase7_release(input_json: String) -> String {
    json_to_string(phase7_core::run_phase7_release_json(input_json))
}

#[cfg(feature = "napi")]
#[napi]
pub fn run_phase7_update(input_json: String) -> String {
    json_to_string(phase7_core::run_phase7_update_json(input_json))
}

#[cfg(feature = "napi")]
#[napi]
pub fn run_phase7_debug(input_json: String) -> String {
    json_to_string(phase7_core::run_phase7_debug_json(input_json))
}
