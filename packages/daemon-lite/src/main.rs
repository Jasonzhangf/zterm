mod config;
mod delivery;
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
use std::sync::Arc;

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

#[derive(Parser)]
#[command(name = "zterm-daemon-lite", version, about = "Lightweight Rust zterm daemon (no Node.js, pure Rust DTLS-SCTP)")]
struct Cli {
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
        device_name: Option<String>,
    },
    /// Show daemon status
    Status,
}

#[tokio::main]
async fn main() -> Result<()> {
    let cli = Cli::parse();
    match cli.command {
        Commands::ConfigureRelay {
            relay_url,
            username,
            password_stdin,
            host_id,
            device_name,
        } => config::configure_relay_cmd(relay_url, username, password_stdin, host_id, device_name),
        Commands::Status => {
            let cfg = config::load_config()?;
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
        Commands::Run => {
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
