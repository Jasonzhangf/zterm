mod config;
mod operators;
mod skeleton;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let Some(flag) = args.first().map(String::as_str) {
        if flag == "--unlock-host-session" || flag == "--unlock-winlogon-worker" {
            let zterm_dir = args
                .get(1)
                .filter(|s| !s.trim().is_empty())
                .map(std::path::PathBuf::from)
                .unwrap_or_else(|| {
                    dirs::home_dir()
                        .unwrap_or_else(|| std::path::PathBuf::from("."))
                        .join(".zterm")
                });
            let res = if flag == "--unlock-host-session" {
                operators::windows_unlock::run_unlock_host_session_as_system(&zterm_dir)
            } else {
                operators::windows_unlock::run_unlock_winlogon_worker(&zterm_dir)
            };
            if let Err(err) = res {
                eprintln!("{err}");
                std::process::exit(1);
            }
            return;
        }
    }
    if let Err(err) = skeleton::dispatch(args) {
        eprintln!("{err}");
        std::process::exit(1);
    }
}
