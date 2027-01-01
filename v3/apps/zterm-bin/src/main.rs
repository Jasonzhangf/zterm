//! Unified native `zterm` v3 binary (`zterm`, `zterm daemon`, `zterm relay`).
//!
//! Directly links `zterm-v3-l2`, `zterm-v3-protocol`, `zterm-v3-config`, and
//! `zterm-v3-exec-source-backend` with zero WASM and zero Node runtime dependencies.

mod cli;
mod daemon;
mod files_api;
mod observability;
mod relay;
mod remote_window_api;
mod schedules;
mod sessions_api;
mod store;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let Err(err) = cli::run(&args) {
        eprintln!("{err}");
        std::process::exit(1);
    }
}
