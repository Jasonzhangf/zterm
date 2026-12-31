use jni::objects::{JClass, JObject, JString};
use jni::sys::jstring;
use jni::JNIEnv;

fn read_string(env: &mut JNIEnv, input: jstring) -> String {
    let object = unsafe { JObject::from_raw(input) };
    env.get_string(&JString::from(object))
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn string_result(result: Result<String, serde_json::Error>) -> String {
    match result {
        Ok(value) => value,
        Err(error) => format!(
            "{{\"ok\":false,\"error\":{}}}",
            serde_json::to_string(&error.to_string()).unwrap_or_else(|_| "encode_error".into())
        ),
    }
}

macro_rules! jni_gate {
    ($jni_fn:ident, $rust_fn:path, $err_tag:literal) => {
        #[no_mangle]
        pub extern "system" fn $jni_fn(
            mut env: JNIEnv,
            _class: JClass,
            input_json: jstring,
        ) -> jstring {
            let input = read_string(&mut env, input_json);
            let result = string_result($rust_fn(input).map(|value| value.to_string()));
            env.new_string(result).expect($err_tag).into_raw()
        }
    };
}

#[no_mangle]
pub extern "system" fn Java_com_zterm_android_DagpipeCoreBridge_inspectDagpipe(
    env: JNIEnv,
    _class: JClass,
) -> jstring {
    let result = match crate::ontology::inspect_dagpipe_json() {
        Ok(value) => serde_json::to_string(&value)
            .unwrap_or_else(|_| r#"{"ok":false,"error":"json encode failed"}"#.into()),
        Err(error) => serde_json::json!({ "ok": false, "error": error }).to_string(),
    };
    env.new_string(result)
        .expect("jni new_string inspect_dagpipe")
        .into_raw()
}

#[no_mangle]
pub extern "system" fn Java_com_zterm_android_DagpipeCoreBridge_compilePhase0(
    env: JNIEnv,
    class: JClass,
) -> jstring {
    Java_com_zterm_android_DagpipeCoreBridge_compileAllDagpipePhases(env, class)
}

#[no_mangle]
pub extern "system" fn Java_com_zterm_android_DagpipeCoreBridge_compileAllDagpipePhases(
    env: JNIEnv,
    _class: JClass,
) -> jstring {
    let result = match crate::compile_all_dagpipe_phases_result() {
        Ok(graphs) => serde_json::to_string(&serde_json::json!({ "ok": true, "graphs": graphs }))
            .unwrap_or_else(|_| r#"{"ok":false,"error":"json encode failed"}"#.into()),
        Err(error) => serde_json::json!({ "ok": false, "error": error }).to_string(),
    };
    env.new_string(result)
        .expect("jni new_string compile_all_dagpipe_phases")
        .into_raw()
}

jni_gate!(
    Java_com_zterm_android_DagpipeCoreBridge_runPhase2Relay,
    crate::phase2_core::run_phase2_relay_json,
    "jni run_phase2_relay"
);
jni_gate!(
    Java_com_zterm_android_DagpipeCoreBridge_runPhase2DaemonConnection,
    crate::phase2_core::run_phase2_daemon_connection_json,
    "jni run_phase2_daemon_connection"
);
jni_gate!(
    Java_com_zterm_android_DagpipeCoreBridge_runPhase3Upload,
    crate::phase3_core::run_phase3_upload_json,
    "jni run_phase3_upload"
);
jni_gate!(
    Java_com_zterm_android_DagpipeCoreBridge_runPhase3Attachment,
    crate::phase3_core::run_phase3_attachment_json,
    "jni run_phase3_attachment"
);
jni_gate!(
    Java_com_zterm_android_DagpipeCoreBridge_runPhase3Screenshot,
    crate::phase3_core::run_phase3_screenshot_json,
    "jni run_phase3_screenshot"
);
jni_gate!(
    Java_com_zterm_android_DagpipeCoreBridge_runPhase4RemoteWindow,
    crate::phase4_core::run_phase4_remote_window_json,
    "jni run_phase4_remote_window"
);
jni_gate!(
    Java_com_zterm_android_DagpipeCoreBridge_runPhase5ShellLifecycle,
    crate::phase5_core::run_phase5_shell_lifecycle_json,
    "jni run_phase5_shell_lifecycle"
);
jni_gate!(
    Java_com_zterm_android_DagpipeCoreBridge_runPhase5PreviewLattice,
    crate::phase5_core::run_phase5_preview_lattice_json,
    "jni run_phase5_preview_lattice"
);
jni_gate!(
    Java_com_zterm_android_DagpipeCoreBridge_runPhase6Composition,
    crate::phase6_core::run_phase6_composition_json,
    "jni run_phase6_composition"
);
jni_gate!(
    Java_com_zterm_android_DagpipeCoreBridge_runPhase6Control,
    crate::phase6_core::run_phase6_control_json,
    "jni run_phase6_control"
);
jni_gate!(
    Java_com_zterm_android_DagpipeCoreBridge_runPhase6ConfigExport,
    crate::phase6_core::run_phase6_config_export_json,
    "jni run_phase6_config_export"
);
jni_gate!(
    Java_com_zterm_android_DagpipeCoreBridge_runPhase6ConfigImport,
    crate::phase6_core::run_phase6_config_import_json,
    "jni run_phase6_config_import"
);
jni_gate!(
    Java_com_zterm_android_DagpipeCoreBridge_runPhase7Release,
    crate::phase7_core::run_phase7_release_json,
    "jni run_phase7_release"
);
jni_gate!(
    Java_com_zterm_android_DagpipeCoreBridge_runPhase7Update,
    crate::phase7_core::run_phase7_update_json,
    "jni run_phase7_update"
);
jni_gate!(
    Java_com_zterm_android_DagpipeCoreBridge_runPhase7Debug,
    crate::phase7_core::run_phase7_debug_json,
    "jni run_phase7_debug"
);

fn return_jni_string(env: JNIEnv, result: String, err_tag: &str) -> jstring {
    env.new_string(result).expect(err_tag).into_raw()
}

#[no_mangle]
pub extern "system" fn Java_com_zterm_android_DagpipeCoreBridge_validatePolicyTable(
    mut env: JNIEnv,
    _class: JClass,
    spec_json: jstring,
) -> jstring {
    let spec = read_string(&mut env, spec_json);
    return_jni_string(
        env,
        crate::android_policy_table::validate_policy_table_spec_json(&spec),
        "jni validate_policy_table",
    )
}

#[no_mangle]
pub extern "system" fn Java_com_zterm_android_DagpipeCoreBridge_evaluatePolicyTable(
    mut env: JNIEnv,
    _class: JClass,
    spec_json: jstring,
    table_name: jstring,
    facts_json: jstring,
) -> jstring {
    let [spec, table, facts] =
        [spec_json, table_name, facts_json].map(|raw| read_string(&mut env, raw));
    return_jni_string(
        env,
        crate::android_policy_table::evaluate_policy_table_json(&spec, &table, &facts),
        "jni evaluate_policy_table",
    )
}
