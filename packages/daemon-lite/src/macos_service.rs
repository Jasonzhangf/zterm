use crate::{config::{self, DaemonConfig}, media_bridge::bundled_media_executable};
use anyhow::{bail, ensure, Context, Result};
use serde::Deserialize;
use serde_json::json;
use std::fs;
use std::io::{ErrorKind, Write};
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::time::Duration;
use tokio::time::{sleep, timeout, Instant};

const LABEL: &str = "com.zterm.daemon";

struct LaunchAgent {
    executable: PathBuf,
    media: PathBuf,
    bundle: PathBuf,
    state_dir: PathBuf,
    plist: PathBuf,
    domain: String,
    target: String,
}

impl LaunchAgent {
    fn new(state_dir: &Path) -> Result<Self> {
        let executable = std::env::current_exe()?.canonicalize()?;
        let bundle = executable
            .parent()
            .filter(|dir| dir.ends_with("Contents/MacOS"))
            .and_then(|dir| dir.parent())
            .and_then(|dir| dir.parent())
            .filter(|dir| dir.extension().is_some_and(|ext| ext == "app"))
            .context("Use the executable inside the installed ZTerm Daemon application")?
            .to_path_buf();
        let home =
            dirs::home_dir().context("Could not resolve the current user's home directory")?;
        let uid = successful(
            Command::new("/usr/bin/id").arg("-u").output()?,
            "read user id",
        )?;
        let domain = format!("gui/{}", String::from_utf8(uid)?.trim());
        successful(
            Command::new("/bin/launchctl")
                .args(["print", &domain])
                .output()?,
            "open the user's graphical launch domain",
        )?;
        let state_dir = match state_dir.canonicalize() {
            Ok(path) => path,
            Err(error) if error.kind() == ErrorKind::NotFound => state_dir.to_path_buf(),
            Err(error) => return Err(error).context("resolve daemon state directory"),
        };
        let media = bundled_media_executable(&executable)
            .context("Bundled ZTerm media host is missing")?;
        Ok(Self {
            executable,
            media,
            bundle,
            state_dir,
            plist: home
                .join("Library/LaunchAgents")
                .join(format!("{LABEL}.plist")),
            target: format!("{domain}/{LABEL}"),
            domain,
        })
    }

    fn definition(&self) -> Result<Vec<u8>> {
        let value = json!({
            "Label": LABEL,
            "ProgramArguments": [
                self.media.as_os_str().to_str().context("Invalid media host path")?, "--host-daemon",
                self.executable.as_os_str().to_str().context("Invalid executable path")?,
                "--state-dir", self.state_dir.as_os_str().to_str().context("Invalid state directory")?, "run"],
            "RunAtLoad": true,
            "KeepAlive": { "SuccessfulExit": false },
            "ThrottleInterval": 30,
            "StandardOutPath": self.state_dir.join("launchd-stdout.log"),
            "StandardErrorPath": self.state_dir.join("launchd-stderr.log"),
        });
        let mut converter = Command::new("/usr/bin/plutil")
            .args(["-convert", "xml1", "-o", "-", "--", "-"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;
        let input = converter
            .stdin
            .take()
            .context("Could not open property list input");
        let write = input.and_then(|mut input| {
            input
                .write_all(&serde_json::to_vec(&value)?)
                .context("write LaunchAgent property list")
        });
        let output = converter.wait_with_output()?;
        write?;
        successful(output, "convert LaunchAgent property list")
    }

    fn exists(&self, definition: &[u8]) -> Result<bool> {
        match fs::read(&self.plist) {
            Ok(installed) => {
                ensure!(
                    installed == definition,
                    "An existing LaunchAgent at {} belongs to another installation",
                    self.plist.display()
                );
                Ok(true)
            }
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
            Err(error) => Err(error).context("read installed LaunchAgent"),
        }
    }

    fn installed_job(&self) -> Result<bool> {
        let result = Command::new("/bin/launchctl")
            .args(["print", &self.target])
            .output()?;
        if !result.status.success() {
            return Ok(false);
        }
        let actual = String::from_utf8_lossy(&result.stdout);
        let path = actual
            .lines()
            .find_map(|line| line.trim().strip_prefix("path = "));
        ensure!(
            path.is_some_and(|path| Path::new(path) == self.plist),
            "LaunchAgent {LABEL} is loaded from another installation"
        );
        Ok(true)
    }

    async fn bootout(&self) -> Result<()> {
        if !self.installed_job()? {
            return Ok(());
        }
        successful(
            Command::new("/bin/launchctl")
                .args(["bootout", &self.target])
                .output()?,
            "stop the ZTerm LaunchAgent",
        )?;
        let deadline = Instant::now() + Duration::from_secs(15);
        while self.installed_job()? {
            ensure!(
                Instant::now() < deadline,
                "ZTerm LaunchAgent did not unload"
            );
            sleep(Duration::from_millis(250)).await;
        }
        Ok(())
    }

    async fn bootstrap(&self, cfg: &DaemonConfig) -> Result<()> {
        successful(
            Command::new("/bin/launchctl")
                .args(["bootstrap", &self.domain])
                .arg(&self.plist)
                .output()?,
            "bootstrap the ZTerm LaunchAgent",
        )?;
        let deadline = Instant::now() + Duration::from_secs(15);
        loop {
            ensure!(
                self.installed_job()?,
                "ZTerm LaunchAgent unloaded before becoming ready"
            );
            if let Some(pid) = running_pid(cfg).await? {
                println!("ZTerm Daemon service running: pid={pid}");
                return Ok(());
            }
            ensure!(
                Instant::now() < deadline,
                "ZTerm LaunchAgent did not become ready"
            );
            sleep(Duration::from_millis(250)).await;
        }
    }

    async fn authorize_screen_recording(&self) -> Result<()> {
        successful(
            Command::new("/usr/bin/codesign")
                .args(["--verify", "--deep", "--strict", "-R=certificate leaf[subject.CN] exists"])
                .arg(&self.bundle)
                .output()?,
            "verify installed daemon signature",
        )?;
        let proof = PermissionProof(
            self.state_dir
                .join(format!("screen-recording-{}", uuid::Uuid::new_v4())),
        );
        fs::DirBuilder::new().mode(0o700).create(&proof.0)?;
        let result = proof.0.join("result");
        println!("Requesting Screen Recording through the installed ZTerm Daemon application.");
        let mut request = tokio::process::Command::new("/usr/bin/open");
        request
            .args(["-n", "-W", "-a"])
            .arg(&self.bundle)
            .args(["--args", "--request-screen-recording"])
            .arg(&result)
            .kill_on_drop(true);
        let launch = timeout(Duration::from_secs(140), request.output())
            .await
            .context("Timed out waiting for LaunchServices Screen Recording request")??;
        match fs::read_to_string(result) {
            Ok(decision) if decision.trim() == "granted" => Ok(()),
            Ok(decision) if decision.trim() == "denied" => {
                bail!("macOS did not grant Screen Recording to ZTerm Daemon")
            }
            _ if !launch.status.success() => bail!(
                "LaunchServices Screen Recording request: {} {}",
                launch.status,
                String::from_utf8_lossy(&launch.stderr).trim()
            ),
            Ok(_) => bail!("The signed application returned an incomplete Screen Recording decision"),
            Err(error) => Err(error)
                .context("The signed application did not return a Screen Recording decision"),
        }
    }
}

struct PermissionProof(PathBuf);

impl Drop for PermissionProof {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn successful(result: Output, action: &str) -> Result<Vec<u8>> {
    if !result.status.success() {
        let reason = String::from_utf8_lossy(&result.stderr);
        bail!("{action}: {} {}", result.status, reason.trim());
    }
    Ok(result.stdout)
}

pub async fn install(cfg: &DaemonConfig) -> Result<()> {
    let agent = LaunchAgent::new(&cfg.zterm_dir)?;
    let definition = agent.definition()?;
    let present = agent.exists(&definition)?;
    if agent.installed_job()? {
        ensure!(present, "Loaded LaunchAgent has no matching installation");
        ensure!(
            running_pid(cfg).await?.is_some(),
            "Installed LaunchAgent is not ready"
        );
        println!("ZTerm Daemon service is already installed and running.");
        return Ok(());
    }

    fs::create_dir_all(&agent.state_dir)?;
    agent.authorize_screen_recording().await?;
    if !present {
        fs::create_dir_all(
            agent
                .plist
                .parent()
                .context("Missing LaunchAgents directory")?,
        )?;
        let mut file = fs::File::create_new(&agent.plist)?;
        if let Err(error) = file.write_all(&definition) {
            fs::remove_file(&agent.plist).context("remove incomplete LaunchAgent property list")?;
            return Err(error).context("write LaunchAgent property list");
        }
    }

    if let Err(error) = agent.bootstrap(cfg).await {
        agent
            .bootout()
            .await
            .with_context(|| format!("{error:#}; could not unload the failed installation"))?;
        if !present {
            fs::remove_file(&agent.plist)
                .with_context(|| format!("{error:#}; could not remove the failed installation"))?;
        }
        return Err(error);
    }
    Ok(())
}

pub async fn start(cfg: &DaemonConfig, restart: bool) -> Result<()> {
    let agent = LaunchAgent::new(&cfg.zterm_dir)?;
    ensure!(
        agent.exists(&agent.definition()?)?,
        "ZTerm Daemon service is not installed. Run zterm-daemon install-service"
    );
    if restart {
        agent.bootout().await?;
    } else if agent.installed_job()? {
        ensure!(running_pid(cfg).await?.is_some(), "Installed LaunchAgent is not ready");
        println!("ZTerm Daemon service is already installed and running.");
        return Ok(());
    }
    if let Err(error) = agent.bootstrap(cfg).await {
        agent.bootout().await
            .with_context(|| format!("{error:#}; could not unload the failed start"))?;
        return Err(error);
    }
    Ok(())
}

pub async fn stop(state_dir: &Path) -> Result<()> {
    let agent = LaunchAgent::new(state_dir)?;
    if agent.exists(&agent.definition()?)? {
        agent.bootout().await?;
    } else {
        ensure!(!agent.installed_job()?, "Loaded LaunchAgent has no matching installation");
    }
    println!("ZTerm Daemon service stopped.");
    Ok(())
}

pub async fn uninstall(state_dir: &Path) -> Result<()> {
    let agent = LaunchAgent::new(state_dir)?;
    if agent.exists(&agent.definition()?)? {
        agent.bootout().await?;
        fs::remove_file(&agent.plist).context("remove installed LaunchAgent")?;
    } else {
        ensure!(
            !agent.installed_job()?,
            "Loaded LaunchAgent has no matching installation"
        );
    }
    println!("ZTerm Daemon service uninstalled.");
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DaemonHealth {
    ok: bool,
    pid: u32,
    daemon_host_id: String,
}

async fn running_pid(cfg: &DaemonConfig) -> Result<Option<u32>> {
    let body = match fs::read_to_string(cfg.zterm_dir.join("daemon-lite.pid")) {
        Ok(body) => body,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error).context("read daemon PID"),
    };
    let pid: u32 = body.trim().parse().context("Invalid daemon PID")?;
    let host = match cfg.host.trim_matches(['[', ']']) {
        "0.0.0.0" => "127.0.0.1".to_owned(),
        "::" => "[::1]".to_owned(),
        host if host.contains(':') => format!("[{host}]"),
        host => host.to_owned(),
    };
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(2))
        .build()?;
    let response = match client.get(format!("http://{host}:{}/health", cfg.port)).send().await {
        Ok(response) => response,
        Err(error) if error.is_connect() => return Ok(None),
        Err(error) => return Err(error).context("query daemon health"),
    };
    let health: DaemonHealth = response.error_for_status()?.json().await?;
    ensure!(health.ok && health.pid == pid && health.daemon_host_id == cfg.daemon_host_id,
        "The configured endpoint does not match the recorded daemon");
    Ok(Some(pid))
}

pub async fn status(state_dir: &Path) -> Result<()> {
    let cfg = config::read_config(state_dir)?;
    if let Some(pid) = running_pid(&cfg).await? {
        println!("zterm daemon-lite running: pid={pid} hostId={}", cfg.daemon_host_id);
    } else {
        println!("zterm daemon-lite stopped");
    }
    Ok(())
}
