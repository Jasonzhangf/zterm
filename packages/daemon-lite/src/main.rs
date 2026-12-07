mod config;
mod delivery;
#[cfg(target_os = "macos")]
mod macos_service;
mod media_bridge;
mod net_probe;
mod protocol;
mod pty;
mod public_v1;
mod public_v1_http;
mod relay;
mod remote_window_catalog;
mod tmux;
mod transfer;
mod webrtc;
mod ws;

use anyhow::Result;
use clap::{Parser, Subcommand};
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;

#[derive(Parser)]
#[command(name = "zterm-daemon-lite", version, about = "Lightweight Rust zterm daemon (no Node.js, pure Rust DTLS-SCTP)")]
struct Cli {
    /// Directory containing daemon configuration and state
    #[arg(long, global = true)]
    state_dir: Option<PathBuf>,
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// Run the daemon in the foreground
    Run,
    /// Configure Relay credentials in ~/.zterm/config.json
    ConfigureRelay {
        #[arg(long)]
        relay_url: String,
        #[arg(long)]
        username: String,
        #[arg(long)]
        password_stdin: bool,
        #[arg(long)]
        host_id: String,
        #[arg(long)]
        device_id: Option<String>,
        #[arg(long)]
        device_name: Option<String>,
        /// Restart the installed service for the configured state directory
        #[cfg(target_os = "macos")]
        #[arg(long, overrides_with_all = ["restart_service", "no_restart"])]
        restart_service: bool,
        /// Save the configuration without restarting the service
        #[cfg(target_os = "macos")]
        #[arg(long, overrides_with_all = ["no_restart", "restart_service"])]
        no_restart: bool,
    },
    /// Show daemon status
    Status,
    #[cfg(target_os = "macos")]
    /// Request Screen Recording and install the signed daemon service
    InstallService,
    #[cfg(target_os = "macos")]
    /// Start the installed daemon service
    StartService,
    #[cfg(target_os = "macos")]
    /// Stop the installed daemon service
    StopService,
    #[cfg(target_os = "macos")]
    /// Restart the installed daemon service
    RestartService,
    #[cfg(target_os = "macos")]
    /// Remove the installed daemon service
    UninstallService,
}

#[tokio::main]
async fn main() -> Result<()> {
    let args: Vec<_> = std::env::args_os().collect();
    if args.iter().any(|arg| {
        arg.to_str().is_some_and(|value| {
            matches!(value.split('=').next(), Some("--password" | "--password-env"))
        })
    }) {
        anyhow::bail!("Relay passwords are accepted only with --password-stdin");
    }
    let cli = Cli::parse_from(args);
    let state_dir = std::path::absolute(cli.state_dir.unwrap_or_else(config::default_zterm_dir))?;
    match cli.command {
        Commands::ConfigureRelay {
            relay_url,
            username,
            password_stdin,
            host_id,
            device_id,
            device_name,
            #[cfg(target_os = "macos")]
            restart_service,
            ..
        } => {
            config::configure_relay_cmd(
                &state_dir,
                relay_url,
                username,
                password_stdin,
                host_id,
                device_id,
                device_name,
            )?;
            #[cfg(target_os = "macos")]
            if restart_service {
                macos_service::start(&config::load_config(&state_dir)?, true).await?;
            }
            Ok(())
        }
        #[cfg(target_os = "macos")]
        Commands::Status => macos_service::status(&state_dir).await,
        #[cfg(not(target_os = "macos"))]
        Commands::Status => {
            let cfg = config::load_config(&state_dir)?;
            let pid_path = cfg.zterm_dir.join("daemon-lite.pid");
            if let Ok(pid_str) = fs::read_to_string(&pid_path) {
                let pid = pid_str.trim();
                if !pid.is_empty() && std::path::Path::new(&format!("/proc/{pid}")).exists() {
                    println!("zterm daemon-lite running: pid={pid} hostId={}", cfg.daemon_host_id);
                    return Ok(());
                }
            }
            println!("zterm daemon-lite stopped");
            Ok(())
        }
        #[cfg(target_os = "macos")]
        Commands::InstallService => macos_service::install(&config::load_config(&state_dir)?).await,
        #[cfg(target_os = "macos")]
        Commands::StartService => macos_service::start(&config::load_config(&state_dir)?, false).await,
        #[cfg(target_os = "macos")]
        Commands::StopService => macos_service::stop(&state_dir).await,
        #[cfg(target_os = "macos")]
        Commands::RestartService => macos_service::start(&config::load_config(&state_dir)?, true).await,
        #[cfg(target_os = "macos")]
        Commands::UninstallService => macos_service::uninstall(&state_dir).await,
        Commands::Run => {
            let cfg = config::load_config(&state_dir)?;
            fs::create_dir_all(&cfg.zterm_dir)?;
            let pid_path = cfg.zterm_dir.join("daemon-lite.pid");
            fs::write(&pid_path, format!("{}\n", std::process::id()))?;

            let pty = Arc::new(pty::PtyManager::new()?);
            let public_v1 = public_v1::PublicV1Runtime::new(&cfg, cfg.port);
            let media = media_bridge::MediaBridge::new(&cfg.zterm_dir, cfg.media_port);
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
                ws::run_ws_server(ws_cfg, ws_pty, ws_v1, ws_media, ws_catalog, ws_transfer, ws_delivery).await;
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
    }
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
