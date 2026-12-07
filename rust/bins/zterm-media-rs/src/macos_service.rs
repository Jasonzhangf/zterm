use anyhow::{bail, Context, Result};
use std::ffi::OsString;
use std::time::Duration;
use tokio::process::Command;
use tokio::signal::unix::{signal, SignalKind};

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
}

pub fn screen_recording_is_granted() -> bool {
    unsafe { CGPreflightScreenCaptureAccess() }
}

// LaunchAgent retains the signed media executable as the responsible process
// while the Rust daemon manages its runtime below it.
pub async fn host_daemon(mut args: impl Iterator<Item = OsString>) -> Result<i32> {
    let Some(runner) = args.next() else {
        bail!("usage: zterm-daemon --host-daemon <runner> [args]");
    };
    let mut terminate = signal(SignalKind::terminate())?;
    let mut interrupt = signal(SignalKind::interrupt())?;
    let mut child = Command::new(runner)
        .args(args)
        .kill_on_drop(true)
        .spawn()
        .context("start daemon runner")?;
    let pid = child.id().context("daemon runner exited before startup")? as libc::pid_t;
    tokio::select! {
        status = child.wait() => return Ok(status?.code().unwrap_or(1)),
        _ = terminate.recv() => {},
        _ = interrupt.recv() => {},
    }

    // The child remains ours until reaped. Its TERM handler shuts down the daemon.
    let sent = unsafe { libc::kill(pid, libc::SIGTERM) };
    if sent != 0 {
        let error = std::io::Error::last_os_error();
        if error.raw_os_error() != Some(libc::ESRCH) {
            return Err(error).context("stop daemon runner");
        }
    }
    match tokio::time::timeout(Duration::from_secs(18), child.wait()).await {
        Ok(status) => {
            status.context("wait for daemon runner after shutdown")?;
        }
        Err(_) => child
            .kill()
            .await
            .context("terminate unresponsive daemon runner")?,
    }
    Ok(0)
}
