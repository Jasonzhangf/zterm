use serde_json::{json, Value};
use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Output, Stdio};

struct StateDir(PathBuf);

impl StateDir {
    fn new() -> Self {
        let directory =
            std::env::temp_dir().join(format!("zterm-relay-config-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&directory).unwrap();
        Self(directory)
    }

    fn config(&self) -> PathBuf {
        self.0.join("config.json")
    }

    fn configure(&self, args: &[&str]) -> Output {
        let mut child = Command::new(env!("CARGO_BIN_EXE_zterm-daemon-lite"))
            .arg("--state-dir")
            .arg(&self.0)
            .args([
                "configure-relay",
                "--relay-url",
                "https://new.example.invalid",
                "--username",
                "new-user",
                "--host-id",
                "new-host",
                "--device-id",
                "new-device",
                "--password-stdin",
            ])
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let input = child
            .stdin
            .take()
            .unwrap()
            .write_all("isolated-test-钥匙\n".as_bytes());
        let output = child.wait_with_output().unwrap();
        if output.status.success() {
            input.unwrap();
        }
        output
    }
}

impl Drop for StateDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[cfg(target_os = "macos")]
#[test]
fn macos_configure_relay_resolves_restart_in_the_configuration_command() {
    let state = StateDir::new();

    let cancelled = state.configure(&["--restart-service", "--no-restart"]);
    assert!(
        cancelled.status.success(),
        "{}",
        String::from_utf8_lossy(&cancelled.stderr)
    );
    assert_eq!(
        serde_json::from_slice::<Value>(&fs::read(state.config()).unwrap()).unwrap()["mobile"]
            ["relay"]["hostId"],
        "new-host"
    );

    fs::remove_file(state.config()).unwrap();
    let requested = state.configure(&["--no-restart", "--restart-service"]);
    assert!(!requested.status.success());
    assert!(
        String::from_utf8_lossy(&requested.stderr)
            .contains("Use the executable inside the installed ZTerm Daemon application"),
        "{}",
        String::from_utf8_lossy(&requested.stderr)
    );
    assert_eq!(
        serde_json::from_slice::<Value>(&fs::read(state.config()).unwrap()).unwrap()["mobile"]
            ["relay"]["hostId"],
        "new-host"
    );
}

#[test]
fn native_configure_relay_updates_the_effective_legacy_record() {
    let state = StateDir::new();
    let original = json!({
        "zterm": {"android": {"relay": {"hostId": "old-host", "deviceName": "Keep this name", "extra": 7}}},
        "mobile": {"relay": {"hostId": "inactive-host"}},
        "sentinel": true,
    });
    fs::write(state.config(), original.to_string()).unwrap();

    let result = state.configure(&[]);
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    let after: Value = serde_json::from_slice(&fs::read(state.config()).unwrap()).unwrap();
    let relay = &after["zterm"]["android"]["relay"];
    assert_eq!(relay["hostId"], "new-host");
    assert_eq!(relay["deviceId"], "new-device");
    assert_eq!(relay["deviceName"], "Keep this name");
    assert_eq!(relay["password"], "isolated-test-钥匙");
    assert_eq!(relay["extra"], 7);
    assert_eq!(after["mobile"], original["mobile"]);
    assert_eq!(after["sentinel"], original["sentinel"]);
    assert_eq!(fs::read_dir(&state.0).unwrap().count(), 1);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::metadata(state.config()).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
}

#[test]
fn native_configure_relay_creates_a_mobile_record_and_protects_invalid_data() {
    let state = StateDir::new();
    let result = state.configure(&["--device-name", "Explicit display name"]);
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    let after: Value = serde_json::from_slice(&fs::read(state.config()).unwrap()).unwrap();
    assert_eq!(
        after["mobile"]["relay"]["deviceName"],
        "Explicit display name"
    );
    assert!(after.get("zterm").is_none());

    fs::write(state.config(), b"[]").unwrap();
    let result = state.configure(&[]);
    assert!(!result.status.success());
    assert_eq!(fs::read(state.config()).unwrap(), b"[]");
    assert!(!state.0.join("config.json.lock").exists());

    let result = state.configure(&["--password=argument-secret"]);
    assert!(!result.status.success());
    let error = String::from_utf8_lossy(&result.stderr);
    assert!(error.contains("--password-stdin"));
    assert!(!error.contains("argument-secret"));
}

#[test]
fn native_configure_relay_respects_the_shared_writer_lock() {
    let state = StateDir::new();
    let lock_path = state.0.join("config.json.lock");
    fs::write(state.config(), b"{}").unwrap();
    fs::write(&lock_path, b"another-writer").unwrap();

    let result = state.configure(&[]);
    assert!(!result.status.success());
    assert!(String::from_utf8_lossy(&result.stderr).contains("config_busy"));
    assert_eq!(fs::read(state.config()).unwrap(), b"{}");
    assert_eq!(fs::read(lock_path).unwrap(), b"another-writer");
}
