pub mod protocol;
pub(crate) mod mux_protocol_policy;
pub mod public_v1_http;
pub mod public_v1_infra_http;
pub mod relay;
pub mod webrtc;
pub mod ws;

use crate::config::{self, Args, CLI_USAGE, COMMANDS};
use crate::operators::{delivery, file_hub, media_bridge, pty, public_v1, remote_window_catalog, transfer};
use clap::Parser;
use pipeline_runtime::catalog::{BoundOperation, Catalog};
use pipeline_runtime::ontology::{gate, CompositeChip};
use serde_json::{json, Value};
use std::fs;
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

pub enum ResolvedCliInvocation {
    Version,
    Help(&'static str),
    Bound(BoundOperation<'static, Args, Result<(), String>>, Args),
}

pub fn catalog() -> Result<&'static Catalog<'static, Args, Result<(), String>>, &'static str> {
    static ROUTES: OnceLock<Result<Catalog<'static, Args, Result<(), String>>, &'static str>> =
        OnceLock::new();
    ROUTES
        .get_or_init(|| Catalog::bind(COMMANDS, config::ontology::model()?))
        .as_ref()
        .map_err(|e| *e)
}

#[derive(Debug, Clone, Copy)]
pub struct DaemonCliColdPolicy {
    pub usage: &'static str,
    pub version: &'static str,
    pub help_flags: &'static [&'static str],
    pub version_flags: &'static [&'static str],
}

pub const DEFAULT_DAEMON_CLI_COLD_POLICY: DaemonCliColdPolicy = DaemonCliColdPolicy {
    usage: CLI_USAGE,
    version: env!("CARGO_PKG_VERSION"),
    help_flags: &["help", "--help", "-h"],
    version_flags: &["--version", "-V"],
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CliDispatchOutcome {
    PrintedVersion,
    PrintedHelp,
    InvokedCommand,
}

fn resolve_cli(
    cold: &DaemonCliColdPolicy,
    argv: Vec<String>,
) -> Result<ResolvedCliInvocation, String> {
    let mut args = argv.into_iter().peekable();
    let key = args.next().unwrap_or_default();
    if cold.version_flags.contains(&key.as_str()) {
        return Ok(ResolvedCliInvocation::Version);
    }
    let row = catalog().map_err(str::to_string)?.resolve(&key);
    let is_help_flag = |s: &str| cold.help_flags.contains(&s);
    let help = key.is_empty()
        || is_help_flag(&key)
        || (args.len() == 1
            && args.peek().is_some_and(|s| is_help_flag(s))
            && !row.is_some_and(|r| r.delegates_help()));
    gate::select(
        help,
        row,
        |row| Ok(ResolvedCliInvocation::Help(row.map_or(cold.usage, |r| r.usage()))),
        |row| {
            Ok(ResolvedCliInvocation::Bound(
                row.ok_or_else(|| format!("unknown command '{key}'\n{}", cold.usage))?,
                args,
            ))
        },
    )
}

fn invoke_cli(
    cold: &DaemonCliColdPolicy,
    resolved: ResolvedCliInvocation,
) -> Result<CliDispatchOutcome, String> {
    match resolved {
        ResolvedCliInvocation::Version => {
            println!("zterm-daemon-lite {}", cold.version);
            Ok(CliDispatchOutcome::PrintedVersion)
        }
        ResolvedCliInvocation::Help(usage) => {
            println!("{usage}");
            Ok(CliDispatchOutcome::PrintedHelp)
        }
        ResolvedCliInvocation::Bound(row, args) => {
            row.invoke(args)?;
            Ok(CliDispatchOutcome::InvokedCommand)
        }
    }
}

mod cli_dispatch_chips;
pub use cli_dispatch_chips::dispatch_pipeline;

pub fn dispatch(argv: Vec<String>) -> Result<(), String> {
    config::ontology::authorize_channel("cli", "daemon.control", true)
        .map_err(str::to_string)?;
    dispatch_pipeline()
        .run(&DEFAULT_DAEMON_CLI_COLD_POLICY, argv)
        .map(|_| ())
}

pub fn dagpipe_inspect_json() -> Result<Value, String> {
    let _ = catalog().map_err(str::to_string)?;
    let dispatch_insp = dispatch_pipeline().inspect();
    let paste_insp = transfer::paste_image_inspection();
    let upload_insp = transfer::commit_upload_inspection();
    let enqueue_insp = delivery::enqueue_inspection();
    let receipt_insp = delivery::receipt_inspection();
    let lease_insp = public_v1::app_lease_inspection();
    let file_hub_insp = file_hub::file_hub_publish_inspection();
    let unlock_insp = crate::operators::windows_unlock::evaluate_unlock_request_inspection();
    let proto_route_insp = protocol::route_frame_inspection();
    let proto_width_insp = protocol::adaptive_width_inspection();
    let ws_auth_insp = ws::ws_auth_inspection();
    let ws_dispatch_insp = ws::ws_dispatch_inbound_inspection();
    let xfer_ws_insp = transfer::ws_dispatch_inspection();
    let xfer_dl_insp = transfer::download_admission_inspection();
    let v1_deliver_insp = public_v1_http::peer_deliver_inspection();

    let inspections = [
        dispatch_insp,
        paste_insp,
        upload_insp,
        enqueue_insp,
        receipt_insp,
        lease_insp,
        file_hub_insp,
        unlock_insp,
        proto_route_insp,
        proto_width_insp,
        ws_auth_insp,
        ws_dispatch_insp,
        xfer_ws_insp,
        xfer_dl_insp,
        v1_deliver_insp,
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
    #[arg(long)]
    device_role: Option<String>,
    #[arg(long)]
    storage_kind: Option<String>,
    #[arg(long)]
    storage_root: Option<String>,
    #[arg(long)]
    storage_share_dir: Option<String>,
    #[arg(long)]
    storage_mount_hint: Option<String>,
    #[arg(long)]
    storage_label: Option<String>,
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
        config::StorageCliOptions {
            device_role: parsed.device_role,
            storage_kind: parsed.storage_kind,
            storage_root: parsed.storage_root,
            storage_share_dir: parsed.storage_share_dir,
            storage_mount_hint: parsed.storage_mount_hint,
            storage_label: parsed.storage_label,
        },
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
    public_v1.attach_pty(Arc::clone(&pty));
    let media = media_bridge::MediaBridge::new(&cfg.zterm_dir);
    let unlock = crate::operators::windows_unlock::WindowsUnlockManager::new(&cfg.zterm_dir, media.port());
    let catalog = remote_window_catalog::RemoteWindowCatalog::with_unlock_and_media(
        media.port(),
        unlock,
        Arc::clone(&media),
    );
    let transfer = transfer::TransferManager::new(&cfg.zterm_dir);
    transfer.attach_public_v1(Arc::clone(&public_v1));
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
        assert_eq!(inspected["objects"].as_array().unwrap().len(), 21);
        assert_eq!(inspected["relations"].as_array().unwrap().len(), 16);
        assert_eq!(inspected["permissions"].as_array().unwrap().len(), 20);
        assert_eq!(inspected["protocols"].as_array().unwrap().len(), 17);
        assert_eq!(inspected["graphs"].as_array().unwrap().len(), 15);
        assert!(inspected["execution"]["daemon.cli.dispatch"].is_array());
        assert!(inspected["execution"]["daemon.transfer.paste_image"].is_array());
        assert!(inspected["execution"]["daemon.transfer.commit_upload"].is_array());
        assert!(inspected["execution"]["daemon.delivery.enqueue"].is_array());
        assert!(inspected["execution"]["daemon.delivery.receipt"].is_array());
        assert!(inspected["execution"]["daemon.public_v1.app_lease"].is_array());
        assert!(inspected["execution"]["daemon.public_v1.file_hub_publish"].is_array());
        assert!(inspected["execution"]["daemon.unlock.evaluate_request"].is_array());
        assert!(inspected["execution"]["daemon.protocol.route_frame"].is_array());
        assert!(inspected["execution"]["daemon.protocol.adaptive_width_plan"].is_array());
        assert!(inspected["execution"]["daemon.ws.auth_and_route"].is_array());
        assert!(inspected["execution"]["daemon.ws.dispatch_inbound"].is_array());
        assert!(inspected["execution"]["daemon.transfer.ws_dispatch"].is_array());
        assert!(inspected["execution"]["daemon.transfer.download_admission"].is_array());
        assert!(inspected["execution"]["daemon.public_v1.peer_deliver"].is_array());

        let fh = config::ontology::file_hub_chip().expect("file hub chip");
        assert_eq!(
            fh.ownership
                .keys(&json!({ "daemonHostId": "h1", "itemId": "hub-1" })),
            Ok(("h1", "hub-1"))
        );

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

    #[test]
    fn ws_protocol_routes_have_explicit_token_guarded_permissions() {
        for route in config::ontology::WS_PROTOCOL_ROUTES {
            assert_eq!(
                config::ontology::authorize_channel("ws_mux", route.wire, true),
                Ok(()),
                "expected authorized ws_mux route {}",
                route.wire
            );
            assert_eq!(
                config::ontology::authorize_channel("ws_mux", route.wire, false),
                Err("DAEMON_AUTH_TOKEN_INVALID"),
                "expected unauthorized ws_mux route {} to fail closed",
                route.wire
            );
        }
    }
}
