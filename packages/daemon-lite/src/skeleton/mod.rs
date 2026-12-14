pub mod protocol;
pub mod public_v1_http;
pub mod relay;
pub mod webrtc;
pub mod ws;

use crate::config::{self, Args, CLI_USAGE, COMMANDS};
use crate::operators::{delivery, media_bridge, pty, public_v1, remote_window_catalog, transfer};
use clap::Parser;
use pipeline_runtime::catalog::{BoundOperation, Catalog};
use pipeline_runtime::ontology::{gate, Chip, CompiledChain, Effect, FixedChips};
use serde_json::{json, Value};
use std::fs;
use std::ops::ControlFlow::{self, Break, Continue};
use std::sync::{Arc, OnceLock};

#[cfg(target_os = "macos")]
mod macos_power {
    use std::ffi::c_void;

    const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;
    const K_IOPM_ASSERTION_LEVEL_ON: u32 = 255;

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFStringCreateWithCString(
            alloc: *const c_void,
            c_str: *const i8,
            encoding: u32,
        ) -> *const c_void;
        fn CFRelease(cf: *const c_void);
    }

    #[link(name = "IOKit", kind = "framework")]
    extern "C" {
        fn IOPMAssertionCreateWithName(
            assertion_type: *const c_void,
            assertion_level: u32,
            assertion_name: *const c_void,
            assertion_id: *mut u32,
        ) -> i32;
        fn IOPMAssertionRelease(assertion_id: u32) -> i32;
    }

    pub struct IdleSystemSleepGuard {
        assertion_id: u32,
    }

    impl IdleSystemSleepGuard {
        pub fn acquire() -> Self {
            unsafe {
                let kind = CFStringCreateWithCString(
                    std::ptr::null(),
                    b"PreventUserIdleSystemSleep\0".as_ptr() as *const i8,
                    K_CF_STRING_ENCODING_UTF8,
                );
                let name = CFStringCreateWithCString(
                    std::ptr::null(),
                    b"ZTerm Daemon Prevent Idle System Sleep\0".as_ptr() as *const i8,
                    K_CF_STRING_ENCODING_UTF8,
                );
                let mut assertion_id: u32 = 0;
                if !kind.is_null() && !name.is_null() {
                    let rc = IOPMAssertionCreateWithName(
                        kind,
                        K_IOPM_ASSERTION_LEVEL_ON,
                        name,
                        &mut assertion_id,
                    );
                    if rc != 0 {
                        assertion_id = 0;
                    }
                }
                if !kind.is_null() {
                    CFRelease(kind);
                }
                if !name.is_null() {
                    CFRelease(name);
                }
                Self { assertion_id }
            }
        }
    }

    impl Drop for IdleSystemSleepGuard {
        fn drop(&mut self) {
            if self.assertion_id != 0 {
                unsafe {
                    let _ = IOPMAssertionRelease(self.assertion_id);
                }
                self.assertion_id = 0;
            }
        }
    }
}

pub enum CliInvocation {
    Input(Vec<String>),
    Version,
    Help(&'static str),
    Bound(BoundOperation<'static, Args, Result<(), String>>, Args),
}

type CliOutcome = Result<ControlFlow<(), CliInvocation>, String>;

pub fn catalog() -> Result<&'static Catalog<'static, Args, Result<(), String>>, &'static str> {
    static ROUTES: OnceLock<Result<Catalog<'static, Args, Result<(), String>>, &'static str>> =
        OnceLock::new();
    ROUTES
        .get_or_init(|| Catalog::bind(COMMANDS, config::ontology::model()?))
        .as_ref()
        .map_err(|e| *e)
}

fn is_help(value: &str) -> bool {
    matches!(value, "help" | "--help" | "-h")
}

fn is_version(value: &str) -> bool {
    matches!(value, "--version" | "-V")
}

fn resolve_cli(_: &(), state: CliInvocation) -> CliOutcome {
    let CliInvocation::Input(argv) = state else {
        return Err("CLI_INPUT_REQUIRED".into());
    };
    let mut args = argv.into_iter().peekable();
    let key = args.next().unwrap_or_default();
    if is_version(&key) {
        return Ok(Continue(CliInvocation::Version));
    }
    let row = catalog().map_err(str::to_string)?.resolve(&key);
    let help = key.is_empty()
        || is_help(&key)
        || (args.len() == 1
            && args.peek().is_some_and(|s| is_help(s))
            && !row.is_some_and(|r| r.delegates_help()));
    gate::select(
        help,
        row,
        |row| {
            Ok(Continue(CliInvocation::Help(
                row.map_or(CLI_USAGE, |r| r.usage()),
            )))
        },
        |row| {
            Ok(Continue(CliInvocation::Bound(
                row.ok_or_else(|| format!("unknown command '{key}'\n{CLI_USAGE}"))?,
                args,
            )))
        },
    )
}

fn invoke_cli(_: &(), state: CliInvocation) -> CliOutcome {
    match state {
        CliInvocation::Version => {
            println!("zterm-daemon-lite {}", env!("CARGO_PKG_VERSION"));
            Ok(Break(()))
        }
        CliInvocation::Help(usage) => {
            println!("{usage}");
            Ok(Break(()))
        }
        CliInvocation::Bound(row, args) => {
            row.invoke(args)?;
            Ok(Break(()))
        }
        CliInvocation::Input(_) => Err("CLI_BINDING_REQUIRED".into()),
    }
}

pub fn dispatch_pipeline() -> Result<CompiledChain<(), CliInvocation, (), 2>, String> {
    static PLAN: FixedChips<2> = FixedChips::new();
    PLAN.bind_chips::<(), CliInvocation, ()>(
        "daemon.cli.dispatch",
        "argv",
        "result",
        [
            Chip::new("resolve", "argv", "bound", Effect::Pure, resolve_cli),
            Chip::new("invoke", "bound", "result", Effect::External, invoke_cli),
        ],
    )
    .map_err(|e| e.to_string())
}

pub fn dispatch(argv: Vec<String>) -> Result<(), String> {
    config::ontology::authorize_channel("cli", "daemon.control", true)
        .map_err(str::to_string)?;
    let pipeline = dispatch_pipeline()?;
    pipeline.run(&(), CliInvocation::Input(argv))
}

pub fn dagpipe_inspect_json() -> Result<Value, String> {
    let _ = catalog().map_err(str::to_string)?;
    let dispatch_insp = dispatch_pipeline()?.inspect();
    let paste_insp = transfer::paste_image_inspection()?;
    let upload_insp = transfer::commit_upload_inspection()?;
    let enqueue_insp = delivery::enqueue_inspection()?;
    let receipt_insp = delivery::receipt_inspection()?;
    let lease_insp = public_v1::app_lease_inspection()?;

    let inspections = [
        dispatch_insp,
        paste_insp,
        upload_insp,
        enqueue_insp,
        receipt_insp,
        lease_insp,
    ];

    let mut execution = serde_json::Map::new();
    let mut graphs = Vec::with_capacity(inspections.len());
    for item in inspections {
        execution.insert(
            item.graph.id.clone(),
            serde_json::to_value(&item.execution).map_err(|e| e.to_string())?,
        );
        graphs.push(serde_json::to_value(&item.graph).map_err(|e| e.to_string())?);
    }

    let objects: Vec<Value> = config::ontology::OBJECTS
        .iter()
        .map(|o| {
            json!({
                "object": o.object,
                "id_field": o.id_field,
                "authority_store": o.authority_store,
                "derived_views": o.derived_views,
                "owner": o.owner,
                "stateful": o.stateful,
            })
        })
        .collect();

    let relations: Vec<Value> = config::ontology::RELATIONS
        .iter()
        .map(|r| {
            json!({
                "from": r.from,
                "relation": r.relation,
                "to": r.to,
                "cardinality": r.cardinality,
                "direction": r.direction,
            })
        })
        .collect();

    let permissions: Vec<Value> = config::ontology::PERMISSIONS
        .iter()
        .map(|p| {
            json!({
                "actor": p.actor,
                "channel": p.channel,
                "target": p.target,
                "effect": p.effect,
            })
        })
        .collect();

    let protocols: Vec<Value> = config::ontology::WS_PROTOCOL_ROUTES
        .iter()
        .map(|r| {
            json!({
                "wire": r.wire,
                "canonical": r.canonical,
                "domain": format!("{:?}", r.domain),
            })
        })
        .collect();

    Ok(json!({
        "commands": COMMANDS,
        "objects": objects,
        "relations": relations,
        "permissions": permissions,
        "protocols": protocols,
        "execution": Value::Object(execution),
        "graphs": graphs,
    }))
}

#[derive(Parser)]
struct ConfigureRelayArgs {
    #[arg(long)]
    relay_url: String,
    #[arg(long)]
    username: String,
    #[arg(long)]
    password_stdin: bool,
    #[arg(long)]
    host_id: String,
    #[arg(long)]
    device_name: Option<String>,
}

pub fn cmd_configure_relay(args: &mut Args) -> Result<(), String> {
    let mut raw = vec!["configure-relay".to_string()];
    raw.extend(args.by_ref());
    let parsed = ConfigureRelayArgs::try_parse_from(raw).map_err(|e| e.to_string())?;
    config::configure_relay_cmd(
        parsed.relay_url,
        parsed.username,
        parsed.password_stdin,
        parsed.host_id,
        parsed.device_name,
    )
    .map_err(|e| e.to_string())
}

pub fn cmd_status(args: &mut Args) -> Result<(), String> {
    if args.next().is_some() {
        return Err("Usage: zterm-daemon-lite status".into());
    }
    let cfg = config::load_config().map_err(|e| e.to_string())?;
    let pid_path = cfg.zterm_dir.join("daemon-lite.pid");
    if let Ok(pid_str) = fs::read_to_string(&pid_path) {
        let pid = pid_str.trim();
        if !pid.is_empty() && process_alive(pid) {
            println!(
                "zterm daemon-lite running: pid={pid} hostId={}",
                cfg.daemon_host_id
            );
            return Ok(());
        }
    }
    println!("zterm daemon-lite stopped");
    Ok(())
}

fn process_alive(pid: &str) -> bool {
    #[cfg(target_os = "linux")]
    {
        return std::path::Path::new(&format!("/proc/{pid}")).exists();
    }
    #[cfg(not(target_os = "linux"))]
    {
        std::process::Command::new("kill")
            .args(["-0", pid])
            .output()
            .is_ok_and(|o| o.status.success())
    }
}

pub fn cmd_dagpipe_inspect(args: &mut Args) -> Result<(), String> {
    if args.next().is_some() {
        return Err("Usage: zterm-daemon-lite dagpipe-inspect".into());
    }
    let out = dagpipe_inspect_json()?;
    println!(
        "{}",
        serde_json::to_string_pretty(&out).map_err(|e| e.to_string())?
    );
    Ok(())
}

pub fn cmd_run(args: &mut Args) -> Result<(), String> {
    if args.next().is_some() {
        return Err("Usage: zterm-daemon-lite run".into());
    }
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .map_err(|e| e.to_string())?;
    rt.block_on(run_daemon_async()).map_err(|e| e.to_string())
}

async fn run_daemon_async() -> anyhow::Result<()> {
    #[cfg(target_os = "macos")]
    let _idle_system_sleep_guard = macos_power::IdleSystemSleepGuard::acquire();

    let cfg = config::load_config()?;
    fs::create_dir_all(&cfg.zterm_dir)?;
    let pid_path = cfg.zterm_dir.join("daemon-lite.pid");
    fs::write(&pid_path, format!("{}\n", std::process::id()))?;

    let pty = Arc::new(pty::PtyManager::new()?);
    let public_v1 = public_v1::PublicV1Runtime::new(&cfg, cfg.port);
    let media = media_bridge::MediaBridge::new(&cfg.zterm_dir);
    let catalog = remote_window_catalog::RemoteWindowCatalog::new(media.port());
    let transfer = transfer::TransferManager::new(&cfg.zterm_dir);
    let delivery = delivery::DeliveryManager::new(&cfg.zterm_dir);
    println!(
        "zterm-daemon v{} started (hostId={}, backend={}, media={}, sessions={}, runtimeFile={})",
        env!("CARGO_PKG_VERSION"),
        cfg.daemon_host_id,
        pty.backend_kind(),
        media.is_available(),
        pty.list_sessions().len(),
        public_v1.runtime_file_path.display()
    );

    let ws_cfg = cfg.clone();
    let ws_pty = Arc::clone(&pty);
    let ws_v1 = Arc::clone(&public_v1);
    let ws_media = Arc::clone(&media);
    let ws_catalog = Arc::clone(&catalog);
    let ws_transfer = Arc::clone(&transfer);
    let ws_delivery = Arc::clone(&delivery);
    tokio::spawn(async move {
        ws::run_ws_server(
            ws_cfg,
            ws_pty,
            ws_v1,
            ws_media,
            ws_catalog,
            ws_transfer,
            ws_delivery,
        )
        .await;
    });

    let relay_media = Arc::clone(&media);
    tokio::select! {
        _ = relay::run_relay_loop(cfg, pty, public_v1, relay_media, catalog, transfer, delivery) => {}
        _ = wait_for_shutdown_signal() => {
            println!("zterm-daemon shutting down cleanly...");
        }
    }
    media.shutdown();
    Ok(())
}

async fn wait_for_shutdown_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        let mut sigterm = signal(SignalKind::terminate()).ok();
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = async {
                if let Some(ref mut s) = sigterm {
                    s.recv().await;
                } else {
                    std::future::pending::<()>().await;
                }
            } => {}
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ontology_catalog_and_compiled_chip_graphs_bind_and_inspect_cleanly() {
        let inspected = dagpipe_inspect_json().expect("dagpipe inspect");
        assert_eq!(inspected["commands"].as_array().unwrap().len(), 4);
        assert_eq!(inspected["objects"].as_array().unwrap().len(), 9);
        assert_eq!(inspected["relations"].as_array().unwrap().len(), 8);
        assert_eq!(inspected["permissions"].as_array().unwrap().len(), 3);
        assert_eq!(inspected["protocols"].as_array().unwrap().len(), 14);
        assert_eq!(inspected["graphs"].as_array().unwrap().len(), 6);
        assert!(inspected["execution"]["daemon.cli.dispatch"].is_array());
        assert!(inspected["execution"]["daemon.transfer.paste_image"].is_array());
        assert!(inspected["execution"]["daemon.transfer.commit_upload"].is_array());
        assert!(inspected["execution"]["daemon.delivery.enqueue"].is_array());
        assert!(inspected["execution"]["daemon.delivery.receipt"].is_array());
        assert!(inspected["execution"]["daemon.public_v1.app_lease"].is_array());

        let deliv = config::ontology::delivery_chip().expect("delivery chip");
        assert_eq!(
            deliv
                .ownership
                .keys(&json!({ "daemonHostId": "h1", "attachmentId": "att-1" })),
            Ok(("h1", "att-1"))
        );
        let xfer = config::ontology::transfer_chip().expect("transfer chip");
        assert_eq!(
            xfer.ownership
                .keys(&json!({ "daemonHostId": "h1", "requestId": "req-1" })),
            Ok(("h1", "req-1"))
        );
    }
}
