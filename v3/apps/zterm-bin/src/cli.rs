//! CLI argument parser and client subcommands for the unified `zterm` v3 binary.

use std::path::PathBuf;

use serde_json::json;
use zterm_v3_exec_source_backend::contract_summary;
use zterm_v3_protocol::{
    HandshakeHello, PROTOCOL_MAJOR_VERSION, REQUIRED_V3_CAPABILITIES, REX_API_REVISION,
};

use crate::daemon::{run_daemon, DaemonConfig};
use crate::relay::{run_relay, RelayConfig};
use crate::store::{http_request_json, import_legacy_config, EnqueueDeliveryRequest};

fn take_flag_value(args: &[String], flag: &str) -> Result<Option<String>, String> {
    let mut i = 0;
    while i < args.len() {
        if args[i] == flag {
            let val = args
                .get(i + 1)
                .ok_or_else(|| format!("missing value for {flag}"))?;
            return Ok(Some(val.clone()));
        }
        i += 1;
    }
    Ok(None)
}

fn require_flag(args: &[String], flag: &str) -> Result<String, String> {
    take_flag_value(args, flag)?.ok_or_else(|| format!("missing required option {flag}"))
}

fn print_help() {
    println!(
        "zterm v3 unified native binary\n\
         \n\
         USAGE:\n\
         \x20 zterm version\n\
         \x20 zterm handshake --addr <host:port> --major <N> [--rex-revision <R>] [--client-id <ID>] [--caps <a,b,c>]\n\
         \x20 zterm daemon --bind <127.0.0.1:PORT> --state-dir <DIR> [--tmux-socket <SOCK>] [--host-id <ID>]\n\
         \x20 zterm relay --bind <127.0.0.1:PORT> --state-dir <DIR> [--relay-id <ID>]\n\
         \x20 zterm delivery send --addr <host:port> --client-request-id <ID> --payload <TEXT> [--target <T>] [--attempt-count <N>]\n\
         \x20 zterm delivery list --addr <host:port>\n\
         \x20 zterm import-legacy --input <PATH> --out <PATH>"
    );
}

fn probe_default_tmux_socket() -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("ZTERM_TMUX_SOCKET") {
        let p = PathBuf::from(explicit.trim());
        if !explicit.trim().is_empty() && p.exists() {
            return Some(p);
        }
    }
    let uid = std::process::Command::new("id")
        .arg("-u")
        .output()
        .ok()
        .filter(|out| out.status.success())
        .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_owned())
        .filter(|s| !s.is_empty())?;
    if let Ok(home) = std::env::var("HOME") {
        let candidate = PathBuf::from(home)
            .join(".tmux")
            .join("run")
            .join(format!("tmux-{uid}"))
            .join("default");
        if candidate.exists() {
            return Some(candidate);
        }
    }
    let tmp_candidate = PathBuf::from(format!("/tmp/tmux-{uid}/default"));
    if tmp_candidate.exists() {
        return Some(tmp_candidate);
    }
    None
}

pub fn run(args: &[String]) -> Result<(), String> {
    let cmd = args.first().map(String::as_str).unwrap_or("--help");
    let rest = if args.len() > 1 { &args[1..] } else { &[] };
    match cmd {
        "--help" | "-h" | "help" => {
            print_help();
            Ok(())
        }
        "version" => {
            let doc = json!({
                "ok": true,
                "name": "zterm",
                "protocol_major": PROTOCOL_MAJOR_VERSION,
                "rex_api_revision": REX_API_REVISION,
                "modes": ["cli", "daemon", "relay"],
                "backendContract": contract_summary(),
            });
            println!("{doc}");
            Ok(())
        }
        "handshake" => {
            let addr = require_flag(rest, "--addr")?;
            let major = require_flag(rest, "--major")?
                .parse::<u16>()
                .map_err(|err| format!("invalid --major: {err}"))?;
            let rex_revision = take_flag_value(rest, "--rex-revision")?
                .map(|s| s.parse::<u32>())
                .transpose()
                .map_err(|err| format!("invalid --rex-revision: {err}"))?
                .unwrap_or(REX_API_REVISION);
            let client_id = take_flag_value(rest, "--client-id")?
                .unwrap_or_else(|| "zterm-cli-v3".to_owned());
            let capabilities = match take_flag_value(rest, "--caps")? {
                Some(raw) => raw
                    .split(',')
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
                    .collect(),
                None => REQUIRED_V3_CAPABILITIES
                    .iter()
                    .map(|cap| (*cap).to_owned())
                    .collect(),
            };
            let hello = HandshakeHello {
                protocol_major: major,
                rex_api_revision: rex_revision,
                client_instance_id: client_id,
                capabilities,
            };
            let body = serde_json::to_vec(&hello).map_err(|err| err.to_string())?;
            let (status, resp_body) = http_request_json(&addr, "POST", "/v1/handshake", Some(&body))?;
            println!("{resp_body}");
            if status != 200 {
                return Err(format!("handshake rejected with HTTP {status}"));
            }
            Ok(())
        }
        "daemon" => {
            let bind = require_flag(rest, "--bind")?;
            let state_dir = PathBuf::from(require_flag(rest, "--state-dir")?);
            let tmux_socket = take_flag_value(rest, "--tmux-socket")?
                .map(PathBuf::from)
                .or_else(probe_default_tmux_socket);
            let host_id =
                take_flag_value(rest, "--host-id")?.unwrap_or_else(|| "zterm-host-v3".to_owned());
            run_daemon(DaemonConfig {
                bind,
                state_dir,
                tmux_socket,
                host_id,
            })
        }
        "relay" => {
            let bind = require_flag(rest, "--bind")?;
            let state_dir = PathBuf::from(require_flag(rest, "--state-dir")?);
            let relay_id =
                take_flag_value(rest, "--relay-id")?.unwrap_or_else(|| "zterm-relay-v3".to_owned());
            run_relay(RelayConfig {
                bind,
                state_dir,
                relay_id,
            })
        }
        "delivery" => {
            let sub = rest.first().map(String::as_str).unwrap_or("");
            let sub_rest = if rest.len() > 1 { &rest[1..] } else { &[] };
            match sub {
                "send" => {
                    let addr = require_flag(sub_rest, "--addr")?;
                    let client_request_id = require_flag(sub_rest, "--client-request-id")?;
                    let payload = require_flag(sub_rest, "--payload")?;
                    let target = take_flag_value(sub_rest, "--target")?;
                    let attempt_count = take_flag_value(sub_rest, "--attempt-count")?
                        .map(|s| s.parse::<u8>())
                        .transpose()
                        .map_err(|err| format!("invalid --attempt-count: {err}"))?;
                    let req = EnqueueDeliveryRequest {
                        client_request_id,
                        payload,
                        target,
                        attempt_count,
                    };
                    let body = serde_json::to_vec(&req).map_err(|err| err.to_string())?;
                    let (status, resp_body) =
                        http_request_json(&addr, "POST", "/api/v1/deliveries", Some(&body))?;
                    println!("{resp_body}");
                    if status != 200 {
                        return Err(format!("delivery send failed with HTTP {status}"));
                    }
                    Ok(())
                }
                "list" => {
                    let addr = require_flag(sub_rest, "--addr")?;
                    let (status, resp_body) =
                        http_request_json(&addr, "GET", "/api/v1/deliveries", None)?;
                    println!("{resp_body}");
                    if status != 200 {
                        return Err(format!("delivery list failed with HTTP {status}"));
                    }
                    Ok(())
                }
                _ => Err("usage: zterm delivery <send|list> ...".to_owned()),
            }
        }
        "import-legacy" => {
            let input = PathBuf::from(require_flag(rest, "--input")?);
            let out = PathBuf::from(require_flag(rest, "--out")?);
            let migrated = import_legacy_config(&input, &out)?;
            println!(
                "{}",
                json!({
                    "ok": true,
                    "out": out.to_string_lossy(),
                    "migrated": migrated,
                })
            );
            Ok(())
        }
        other => Err(format!("unknown subcommand: {other} (try --help)")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;
    use crate::daemon::{serve_daemon_with_stop, DaemonState};
    use crate::relay::{serve_relay_with_stop, RelayState};
    use std::fs;
    use std::net::TcpListener;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            let dir = std::env::temp_dir().join(format!(
                "zterm-bin-test-{label}-{}-{nanos}",
                std::process::id()
            ));
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }

    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            if let Err(err) = fs::remove_dir_all(&self.0) {
                eprintln!("temp cleanup warning {}: {err}", self.0.display());
            }
        }
    }

    #[test]
    fn daemon_http_handshake_sessions_outbox_dedupe_and_dlq() {
        let dir = TempDirGuard::new("daemon");
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        let state = Arc::new(
            DaemonState::open(&DaemonConfig {
                bind: addr.clone(),
                state_dir: dir.0.clone(),
                tmux_socket: Some(dir.0.join("missing.sock")),
                host_id: "host-test".to_owned(),
            })
            .unwrap(),
        );
        let stop = Arc::new(AtomicBool::new(false));
        let stop_bg = Arc::clone(&stop);
        let state_bg = Arc::clone(&state);
        let handle = std::thread::spawn(move || {
            serve_daemon_with_stop(listener, state_bg, stop_bg).unwrap();
        });

        // Health
        let (st, body) = http_request_json(&addr, "GET", "/v1/health", None).unwrap();
        assert_eq!(st, 200);
        let health: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(health["protocolMajor"], 3);
        assert_eq!(health["zeroClientState"], true);

        // Handshake accept (v3)
        let ok_hello = serde_json::to_vec(&HandshakeHello {
            protocol_major: 3,
            rex_api_revision: 24,
            client_instance_id: "cli-1".to_owned(),
            capabilities: REQUIRED_V3_CAPABILITIES.iter().map(|s| (*s).to_owned()).collect(),
        })
        .unwrap();
        let (st, _) = http_request_json(&addr, "POST", "/v1/handshake", Some(&ok_hello)).unwrap();
        assert_eq!(st, 200);

        // Handshake reject (v2 fail-closed -> 426)
        let bad_hello = serde_json::to_vec(&HandshakeHello {
            protocol_major: 2,
            rex_api_revision: 24,
            client_instance_id: "cli-1".to_owned(),
            capabilities: REQUIRED_V3_CAPABILITIES.iter().map(|s| (*s).to_owned()).collect(),
        })
        .unwrap();
        let (st, _) = http_request_json(&addr, "POST", "/v1/handshake", Some(&bad_hello)).unwrap();
        assert_eq!(st, 426);

        // Sessions on missing socket -> empty list without starting tmux
        let (st, body) = http_request_json(&addr, "GET", "/v1/sessions", None).unwrap();
        assert_eq!(st, 200);
        let sess: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(sess["startedTmux"], false);
        assert_eq!(sess["sessions"].as_array().unwrap().len(), 0);

        // Delivery enqueue + idempotent dedupe + DLQ poison-pill quarantine
        let d1 = serde_json::to_vec(&json!({
            "clientRequestId": "req-1",
            "payload": "hello-agent"
        }))
        .unwrap();
        let (st, body) = http_request_json(&addr, "POST", "/api/v1/deliveries", Some(&d1)).unwrap();
        assert_eq!(st, 200, "delivery enqueue failed: {body}");
        let r1: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(r1["deduplicated"], false);
        assert_eq!(r1["quarantinedDlq"], false);
        assert_eq!(r1["delivery"]["state"], "delivered");

        let (st, body) = http_request_json(&addr, "POST", "/api/v1/deliveries", Some(&d1)).unwrap();
        assert_eq!(st, 200, "delivery enqueue failed: {body}");
        let r1_dup: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(r1_dup["deduplicated"], true);

        let poison = serde_json::to_vec(&json!({
            "clientRequestId": "req-poison",
            "payload": "bad-msg",
            "attemptCount": 5
        }))
        .unwrap();
        let (st, body) = http_request_json(&addr, "POST", "/api/v1/deliveries", Some(&poison)).unwrap();
        assert_eq!(st, 200);
        let rp: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(rp["quarantinedDlq"], true);
        assert_eq!(rp["delivery"]["state"], "deadLetter");

        let (st, body) = http_request_json(&addr, "GET", "/api/v1/deliveries", None).unwrap();
        assert_eq!(st, 200);
        let list: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(list["totalCount"], 2);
        assert_eq!(list["dlqCount"], 1);

        // File Hub check + 16KiB x 8-chunk window contract
        let ok_file = serde_json::to_vec(&json!({ "path": "uploads/demo.txt", "fileSizeBytes": 128 })).unwrap();
        let (st, body) = http_request_json(&addr, "POST", "/v1/files/check", Some(&ok_file)).unwrap();
        assert_eq!(st, 200);
        let fc_ok: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(fc_ok["pathAllowed"], true);
        assert_eq!(fc_ok["previewEligible"], true);

        let bad_file = serde_json::to_vec(&json!({ "path": "../etc/passwd" })).unwrap();
        let (st, body) = http_request_json(&addr, "POST", "/v1/files/check", Some(&bad_file)).unwrap();
        assert_eq!(st, 200);
        let fc_bad: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(fc_bad["pathAllowed"], false);

        let (st, body) = http_request_json(&addr, "GET", "/v1/files/window", None).unwrap();
        assert_eq!(st, 200);
        let fw: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(fw["wireChunkBytes"], 16_384);
        assert_eq!(fw["uploadWindowChunks"], 8);
        assert_eq!(fw["sendHighWatermarkBytes"], 131_072);
        assert_eq!(fw["sendLowWatermarkBytes"], 65_536);

        // OPTIONS preflight returns 204 with loopback CORS headers
        let raw_opt = {
            use std::io::{Read, Write};
            let mut s = std::net::TcpStream::connect(&addr).unwrap();
            s.write_all(b"OPTIONS /v1/sessions HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n").unwrap();
            let mut buf = String::new();
            s.read_to_string(&mut buf).unwrap();
            buf
        };
        assert!(raw_opt.starts_with("HTTP/1.1 204"), "unexpected options resp: {raw_opt}");
        assert!(raw_opt.contains("Access-Control-Allow-Origin: *"));
        assert!(raw_opt.contains("X-Correlation-Id"));

        stop.store(true, Ordering::Release);
        handle.join().unwrap();
    }

    #[test]
    fn daemon_isolated_tmux_create_input_buffer_roundtrip() {
        let dir = TempDirGuard::new("tmux-http");
        let sock_path = dir.0.join("iso.sock");
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        let state = Arc::new(
            DaemonState::open(&DaemonConfig {
                bind: addr.clone(),
                state_dir: dir.0.clone(),
                tmux_socket: Some(sock_path.clone()),
                host_id: "host-tmux-test".to_owned(),
            })
            .unwrap(),
        );
        let stop = Arc::new(AtomicBool::new(false));
        let stop_bg = Arc::clone(&stop);
        let state_bg = Arc::clone(&state);
        let handle = std::thread::spawn(move || {
            serve_daemon_with_stop(listener, state_bg, stop_bg).unwrap();
        });

        struct TmuxSessionGuard(PathBuf);
        impl Drop for TmuxSessionGuard {
            fn drop(&mut self) {
                let status = std::process::Command::new("tmux")
                    .args(["-S", self.0.to_str().unwrap_or(""), "kill-session", "-t", "w5_demo"])
                    .status();
                if let Err(err) = status {
                    eprintln!("tmux session cleanup note: {err}");
                }
            }
        }
        let _tmux_guard = TmuxSessionGuard(sock_path);

        let create_body = serde_json::to_vec(&json!({ "name": "w5_demo", "cols": 80, "rows": 24 })).unwrap();
        let (st, body) = http_request_json(&addr, "POST", "/v1/sessions", Some(&create_body)).unwrap();
        assert_eq!(st, 200, "create failed: {body}");

        let input_body = serde_json::to_vec(&json!({ "data": "echo ZTERM_V3_W5_OK\n" })).unwrap();
        let (st, body) = http_request_json(&addr, "POST", "/v1/sessions/w5_demo/input", Some(&input_body)).unwrap();
        assert_eq!(st, 200, "input failed: {body}");

        let mut matched = false;
        let mut last_rev = 0u64;
        for _ in 0..20 {
            let (st, body) = http_request_json(&addr, "GET", "/v1/sessions/w5_demo/buffer", None).unwrap();
            assert_eq!(st, 200, "buffer failed: {body}");
            let snap: serde_json::Value = serde_json::from_str(&body).unwrap();
            let rev = snap["head"]["revision"].as_u64().unwrap_or(0);
            assert!(rev > last_rev);
            last_rev = rev;
            assert_eq!(snap["sync"]["frameChunkCount"], 1);
            if snap["content"].as_str().unwrap_or("").contains("ZTERM_V3_W5_OK") {
                matched = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        assert!(matched, "expected ZTERM_V3_W5_OK in buffer snapshot");

        stop.store(true, Ordering::Release);
        handle.join().unwrap();
    }

    #[test]
    fn relay_enforces_credential_domain_isolation_and_directory_persistence() {
        let dir = TempDirGuard::new("relay");
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        let state = Arc::new(
            RelayState::open(&RelayConfig {
                bind: addr.clone(),
                state_dir: dir.0.clone(),
                relay_id: "relay-test".to_owned(),
            })
            .unwrap(),
        );
        let stop = Arc::new(AtomicBool::new(false));
        let stop_bg = Arc::clone(&stop);
        let state_bg = Arc::clone(&state);
        let handle = std::thread::spawn(move || {
            serve_relay_with_stop(listener, &state_bg, &stop_bg).unwrap();
        });

        let valid = serde_json::to_vec(&json!({
            "deviceId": "dev-1",
            "daemonHostId": "host-1",
            "endpoint": "100.77.11.8:8443",
            "tokenDomain": "relay-signal-token",
            "targetSurface": "relay-signaling",
            "signalUrlFromRelay": true,
            "signalToken": "sig-tok-abc",
            "daemonAuthToken": "auth-tok-xyz"
        }))
        .unwrap();
        let (st, _) = http_request_json(&addr, "POST", "/v1/register", Some(&valid)).unwrap();
        assert_eq!(st, 200);

        // Reuse of signalToken as daemonAuthToken must fail closed (403)
        let same_tok = serde_json::to_vec(&json!({
            "deviceId": "dev-2",
            "daemonHostId": "host-2",
            "endpoint": "100.77.11.8:8443",
            "tokenDomain": "relay-signal-token",
            "targetSurface": "relay-signaling",
            "signalUrlFromRelay": true,
            "signalToken": "same-tok",
            "daemonAuthToken": "same-tok"
        }))
        .unwrap();
        let (st, _) = http_request_json(&addr, "POST", "/v1/register", Some(&same_tok)).unwrap();
        assert_eq!(st, 403);

        // Unverified relay signal URL must fail closed (403)
        let bad_origin = serde_json::to_vec(&json!({
            "deviceId": "dev-3",
            "daemonHostId": "host-3",
            "endpoint": "100.77.11.8:8443",
            "tokenDomain": "relay-signal-token",
            "targetSurface": "relay-signaling",
            "signalUrlFromRelay": false,
            "signalToken": "sig-tok-2"
        }))
        .unwrap();
        let (st, _) = http_request_json(&addr, "POST", "/v1/register", Some(&bad_origin)).unwrap();
        assert_eq!(st, 403);

        let (st, body) = http_request_json(&addr, "GET", "/v1/directory", None).unwrap();
        assert_eq!(st, 200);
        let dir_doc: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(dir_doc["count"], 1);

        stop.store(true, Ordering::Release);
        handle.join().unwrap();
    }

    #[test]
    fn daemon_wave8_full_feature_parity_roundtrip() {
        let dir = TempDirGuard::new("wave8-parity");
        let sock_path = dir.0.join("w8.sock");
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        let state = Arc::new(
            DaemonState::open(&DaemonConfig {
                bind: addr.clone(),
                state_dir: dir.0.clone(),
                tmux_socket: Some(sock_path.clone()),
                host_id: "host-w8".to_owned(),
            })
            .unwrap(),
        );
        let stop = Arc::new(AtomicBool::new(false));
        let stop_bg = Arc::clone(&stop);
        let state_bg = Arc::clone(&state);
        let handle = std::thread::spawn(move || {
            serve_daemon_with_stop(listener, state_bg, stop_bg).unwrap();
        });

        struct TmuxCleanup(PathBuf, Vec<&'static str>);
        impl Drop for TmuxCleanup {
            fn drop(&mut self) {
                for name in &self.1 {
                    let st = std::process::Command::new("tmux")
                        .args(["-S", self.0.to_str().unwrap_or(""), "kill-session", "-t", name])
                        .status();
                    if let Err(err) = st {
                        eprintln!("w8 cleanup note: {err}");
                    }
                }
            }
        }
        let _guard = TmuxCleanup(sock_path, vec!["w8_s1", "w8_renamed"]);

        // 1. Create session + SSE initial buffer-head & buffer-sync
        let body = serde_json::to_vec(&json!({ "name": "w8_s1", "cols": 80, "rows": 24 })).unwrap();
        let (st, resp) = http_request_json(&addr, "POST", "/v1/sessions", Some(&body)).unwrap();
        assert_eq!(st, 200, "create failed: {resp}");

        let sse_chunk = {
            use std::io::{Read, Write};
            let mut stream = std::net::TcpStream::connect(&addr).unwrap();
            stream.set_read_timeout(Some(std::time::Duration::from_secs(3))).unwrap();
            stream
                .write_all(b"GET /v1/sessions/w8_s1/stream HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
                .unwrap();
            let mut acc = String::new();
            let mut buf = [0u8; 4096];
            for _ in 0..8 {
                let n = stream.read(&mut buf).unwrap_or(0);
                if n == 0 {
                    break;
                }
                acc.push_str(&String::from_utf8_lossy(&buf[..n]));
                if acc.contains("event: buffer-sync") {
                    break;
                }
            }
            acc
        };
        assert!(sse_chunk.contains("text/event-stream"), "missing SSE header: {sse_chunk}");
        assert!(sse_chunk.contains("event: buffer-head"), "missing buffer-head: {sse_chunk}");
        assert!(sse_chunk.contains("event: buffer-sync"), "missing buffer-sync: {sse_chunk}");

        // 2. Keys allowlist + includeBuffer + raw mode + width-lease
        let ok_key = serde_json::to_vec(&json!({ "key": "Enter", "includeBuffer": true })).unwrap();
        let (st, kresp) = http_request_json(&addr, "POST", "/v1/sessions/w8_s1/keys", Some(&ok_key)).unwrap();
        assert_eq!(st, 200);
        assert!(serde_json::from_str::<Value>(&kresp).unwrap()["buffer"]["head"]["revision"].as_u64().unwrap() >= 1);
        let bad_key = serde_json::to_vec(&json!({ "key": "rm-rf" })).unwrap();
        assert_eq!(http_request_json(&addr, "POST", "/v1/sessions/w8_s1/keys", Some(&bad_key)).unwrap().0, 400);

        let raw_in = serde_json::to_vec(&json!({ "data": "echo W10_RAW", "raw": true, "includeBuffer": true })).unwrap();
        let (st, rresp) = http_request_json(&addr, "POST", "/v1/sessions/w8_s1/input", Some(&raw_in)).unwrap();
        assert_eq!(st, 200);
        let rjson: Value = serde_json::from_str(&rresp).unwrap();
        assert!(rjson["buffer"]["sync"]["frameChunkCount"].as_u64().unwrap() == 1);
        let enter_key = serde_json::to_vec(&json!({ "key": "Enter" })).unwrap();
        assert_eq!(http_request_json(&addr, "POST", "/v1/sessions/w8_s1/keys", Some(&enter_key)).unwrap().0, 200);

        let wl_fixed = serde_json::to_vec(&json!({ "holderId": "h1", "mode": "mirror-fixed", "cols": 48 })).unwrap();
        let (st, resp) = http_request_json(&addr, "POST", "/v1/sessions/w8_s1/width-lease", Some(&wl_fixed)).unwrap();
        assert_eq!(st, 200, "width-lease fixed: {resp}");
        assert_eq!(serde_json::from_str::<Value>(&resp).unwrap()["lease"]["backendResized"], false);

        let wl_adapt = serde_json::to_vec(&json!({ "holderId": "h2", "mode": "adaptive-phone", "cols": 56 })).unwrap();
        let (st, resp) = http_request_json(&addr, "POST", "/v1/sessions/w8_s1/width-lease", Some(&wl_adapt)).unwrap();
        assert_eq!(st, 200, "width-lease adaptive: {resp}");
        assert_eq!(serde_json::from_str::<Value>(&resp).unwrap()["lease"]["effectiveCols"], 56);

        let wl_rel = serde_json::to_vec(&json!({ "holderId": "h2", "mode": "adaptive-phone", "cols": 56, "release": true })).unwrap();
        let (st, resp) = http_request_json(&addr, "POST", "/v1/sessions/w8_s1/width-lease", Some(&wl_rel)).unwrap();
        assert_eq!(st, 200, "width-lease release: {resp}");
        assert_eq!(serde_json::from_str::<Value>(&resp).unwrap()["lease"]["baselineRestored"], true);

        // 3. Rename + detach (never kills session)
        let ren = serde_json::to_vec(&json!({ "newName": "w8_renamed" })).unwrap();
        assert_eq!(http_request_json(&addr, "POST", "/v1/sessions/w8_s1/rename", Some(&ren)).unwrap().0, 200);
        let (st, resp) = http_request_json(&addr, "POST", "/v1/sessions/w8_renamed/detach", Some(b"{}")).unwrap();
        assert_eq!(st, 200);
        assert_eq!(serde_json::from_str::<Value>(&resp).unwrap()["killedTmux"], false);

        // 4. Schedule fires in background directly into isolated tmux
        let sch = serde_json::to_vec(&json!({
            "sessionName": "w8_renamed",
            "kind": "once",
            "fireAtMs": 60,
            "text": "echo W8_SCHED_FIRED_77",
            "sendEnter": true
        }))
        .unwrap();
        let (st, resp) = http_request_json(&addr, "POST", "/v1/schedules", Some(&sch)).unwrap();
        assert_eq!(st, 200, "schedule create failed: {resp}");
        let sch_id = serde_json::from_str::<Value>(&resp).unwrap()["schedule"]["id"].as_str().unwrap().to_owned();
        let mut fired = false;
        for _ in 0..30 {
            let (_, buf_resp) = http_request_json(&addr, "GET", "/v1/sessions/w8_renamed/buffer", None).unwrap();
            if buf_resp.contains("W8_SCHED_FIRED_77") {
                fired = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(60));
        }
        assert!(fired, "expected background schedule to fire into isolated tmux");
        assert_eq!(http_request_json(&addr, "POST", &format!("/v1/schedules/{sch_id}/toggle"), Some(b"{}")).unwrap().0, 200);
        assert_eq!(http_request_json(&addr, "DELETE", &format!("/v1/schedules/{sch_id}"), None).unwrap().0, 200);

        // 5. File upload out-of-order chunked window + finish + download + list + paste-image + clipboard
        let part0 = b"hello-";
        let part1 = b"world!";
        let u_start = serde_json::to_vec(&json!({ "path": "uploads/w8.txt", "totalChunks": 2, "totalBytes": 12 })).unwrap();
        let (st, resp) = http_request_json(&addr, "POST", "/v1/files/upload/start", Some(&u_start)).unwrap();
        assert_eq!(st, 200, "upload start: {resp}");
        let upl_id = serde_json::from_str::<Value>(&resp).unwrap()["uploadId"].as_str().unwrap().to_owned();

        let c1 = serde_json::to_vec(&json!({ "uploadId": upl_id, "chunkIndex": 1, "contentBase64": crate::store::base64_encode(part1) })).unwrap();
        let (st, resp) = http_request_json(&addr, "POST", "/v1/files/upload/chunk", Some(&c1)).unwrap();
        assert_eq!(st, 200);
        assert_eq!(serde_json::from_str::<Value>(&resp).unwrap()["cumulativeAckEnd"], 0);

        let c0 = serde_json::to_vec(&json!({ "uploadId": upl_id, "chunkIndex": 0, "contentBase64": crate::store::base64_encode(part0) })).unwrap();
        let (st, resp) = http_request_json(&addr, "POST", "/v1/files/upload/chunk", Some(&c0)).unwrap();
        assert_eq!(st, 200);
        assert_eq!(serde_json::from_str::<Value>(&resp).unwrap()["complete"], true);

        let u_fin = serde_json::to_vec(&json!({ "uploadId": upl_id })).unwrap();
        let (st, resp) = http_request_json(&addr, "POST", "/v1/files/upload/finish", Some(&u_fin)).unwrap();
        assert_eq!(st, 200, "finish failed: {resp}");
        assert_eq!(serde_json::from_str::<Value>(&resp).unwrap()["statVerified"], true);

        let (st, resp) = http_request_json(&addr, "GET", "/v1/files/list?path=uploads", None).unwrap();
        assert_eq!(st, 200);
        assert!(resp.contains("w8.txt"));

        let (st, resp) = http_request_json(&addr, "GET", "/v1/files/download?path=uploads/w8.txt", None).unwrap();
        assert_eq!(st, 200);
        let dl_b64 = serde_json::from_str::<Value>(&resp).unwrap()["contentBase64"].as_str().unwrap().to_owned();
        assert_eq!(crate::store::base64_decode(&dl_b64).unwrap(), b"hello-world!");

        let clip = serde_json::to_vec(&json!({ "marker": "clip-w8", "text": "hello clip" })).unwrap();
        let (_, r1) = http_request_json(&addr, "POST", "/v1/clipboard", Some(&clip)).unwrap();
        let (_, r2) = http_request_json(&addr, "POST", "/v1/clipboard", Some(&clip)).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&r1).unwrap()["duplicate"], false);
        assert_eq!(serde_json::from_str::<Value>(&r2).unwrap()["duplicate"], true);

        let paste = serde_json::to_vec(&json!({ "sessionName": "w8_renamed", "filename": "shot.png", "contentBase64": crate::store::base64_encode(b"\x89PNG\r\n\x1a\n") })).unwrap();
        assert_eq!(http_request_json(&addr, "POST", "/v1/files/paste-image", Some(&paste)).unwrap().0, 200);

        // 6. Remote Window catalog, real PNG screenshot, stream FSM, touch lease fencing
        let (st, cat) = http_request_json(&addr, "GET", "/v1/remote-window/catalog", None).unwrap();
        assert_eq!(st, 200);
        assert!(cat.contains("win-synthetic-test"));
        let (st, shot) = http_request_json(&addr, "GET", "/v1/remote-window/screenshot?windowId=win-synthetic-test", None).unwrap();
        assert_eq!(st, 200);
        let png_b64 = serde_json::from_str::<Value>(&shot).unwrap()["pngBase64"].as_str().unwrap().to_owned();
        let png_bytes = crate::store::base64_decode(&png_b64).unwrap();
        assert_eq!(&png_bytes[..8], &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]);

        let rw_start = serde_json::to_vec(&json!({ "windowId": "win-synthetic-test" })).unwrap();
        let (st, resp) = http_request_json(&addr, "POST", "/v1/remote-window/stream/start", Some(&rw_start)).unwrap();
        assert_eq!(st, 200);
        let gen = serde_json::from_str::<Value>(&resp).unwrap()["generation"].as_u64().unwrap();

        let touch_ok = serde_json::to_vec(&json!({ "windowId": "win-synthetic-test", "generation": gen, "normX": 5000, "normY": 5000, "liveBoundsFresh": true })).unwrap();
        assert_eq!(http_request_json(&addr, "POST", "/v1/remote-window/input", Some(&touch_ok)).unwrap().0, 200);

        let touch_stale_bounds = serde_json::to_vec(&json!({ "windowId": "win-synthetic-test", "generation": gen, "normX": 5000, "normY": 5000, "liveBoundsFresh": false })).unwrap();
        assert_eq!(http_request_json(&addr, "POST", "/v1/remote-window/input", Some(&touch_stale_bounds)).unwrap().0, 409);

        let touch_stale_gen = serde_json::to_vec(&json!({ "windowId": "win-synthetic-test", "generation": gen.saturating_sub(1), "normX": 5000, "normY": 5000, "liveBoundsFresh": true })).unwrap();
        assert_eq!(http_request_json(&addr, "POST", "/v1/remote-window/input", Some(&touch_stale_gen)).unwrap().0, 409);

        assert_eq!(http_request_json(&addr, "POST", "/v1/remote-window/stream/stop", Some(&rw_start)).unwrap().0, 200);

        // 7. Debug events ring
        let (st, ev_resp) = http_request_json(&addr, "GET", "/v1/debug/events?limit=50", None).unwrap();
        assert_eq!(st, 200);
        assert!(serde_json::from_str::<Value>(&ev_resp).unwrap()["count"].as_u64().unwrap() >= 5);

        stop.store(true, Ordering::Release);
        handle.join().unwrap();
    }

    #[test]
    fn import_legacy_is_read_only_and_fail_closed() {
        let dir = TempDirGuard::new("import");
        let input = dir.0.join("legacy.json");
        let out = dir.0.join("v3-config.json");
        let content = r#"{
            "hosts": [{"id": "studio", "endpoint": "100.77.11.8:8080", "legacyFlag": true}],
            "relayAccounts": [{"id": "acc-1", "relayUrl": "https://relay.example", "daemonAuthToken": "stripped"}],
            "zterm.android.daemon.tmux": ["/tmp/zterm-a.sock"],
            "sessionTransportToken": "legacy-ignored"
        }"#;
        fs::write(&input, content).unwrap();

        let migrated = import_legacy_config(&input, &out).unwrap();
        assert_eq!(migrated.protocol_major, 3);
        assert_eq!(migrated.rex_api_revision, 24);
        assert_eq!(migrated.hosts.len(), 1);
        assert_eq!(migrated.relay_accounts.len(), 1);
        assert_eq!(migrated.tmux_sockets, vec!["/tmp/zterm-a.sock"]);
        assert_eq!(migrated.ignored_legacy_fields, vec!["sessionTransportToken"]);
        // Input untouched
        assert_eq!(fs::read_to_string(&input).unwrap(), content);
        // Reject same input/output path
        assert!(import_legacy_config(&input, &input).is_err());

        // Malformed input fails closed with zero output written
        let bad_in = dir.0.join("bad.json");
        let bad_out = dir.0.join("bad-out.json");
        fs::write(&bad_in, r#"{"hosts": "not-an-array"}"#).unwrap();
        assert!(import_legacy_config(&bad_in, &bad_out).is_err());
        assert!(!bad_out.exists());
    }
}
