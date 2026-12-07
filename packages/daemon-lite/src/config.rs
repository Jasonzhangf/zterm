use anyhow::{Context, Result};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::env;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

pub const DEFAULT_DAEMON_PORT: u16 = 3333;
pub const DEFAULT_MEDIA_RS_PORT: u16 = 3334;

#[derive(Debug, Clone)]
pub struct RelayConfig {
    pub relay_url: String,
    pub username: String,
    pub password: String,
    pub host_id: String,
    pub device_id: String,
    pub device_name: String,
}

#[derive(Debug, Clone)]
pub struct DaemonConfig {
    pub zterm_dir: PathBuf,
    pub config_path: PathBuf,
    pub host: String,
    pub port: u16,
    pub media_port: u16,
    pub auth_token: String,
    pub daemon_host_id: String,
    pub device_id: String,
    pub relay: Option<RelayConfig>,
}

pub(crate) fn current_platform_name() -> &'static str {
    match env::consts::OS {
        "macos" => "darwin",
        "windows" => "win32",
        other => other,
    }
}

pub fn hostname_string() -> String {
    if let Ok(name) = env::var("HOSTNAME") {
        let trimmed = name.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    if let Ok(content) = fs::read_to_string("/proc/sys/kernel/hostname") {
        let trimmed = content.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    "openwrt-lite".to_string()
}

pub fn default_zterm_dir() -> PathBuf {
    let home = env::var("HOME")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| PathBuf::from("/root"));
    home.join(".zterm")
}

fn read_json_object(path: &Path, updating: bool) -> Result<Map<String, Value>> {
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Map::new()),
        Err(error) => {
            return Err(error).with_context(|| format!("failed to read config {}", path.display()));
        }
    };
    if !updating && text.trim().is_empty() {
        return Ok(Map::new());
    }
    let parsed: Value = serde_json::from_str(&text)
        .with_context(|| format!("invalid JSON in {}", path.display()))?;
    match parsed {
        Value::Object(root) => Ok(root),
        _ if !updating => Ok(Map::new()),
        _ => anyhow::bail!("config root must be a JSON object: {}", path.display()),
    }
}

fn get_obj<'a>(map: &'a Map<String, Value>, key: &str) -> Option<&'a Map<String, Value>> {
    map.get(key).and_then(|v| v.as_object())
}

fn relay_config_path(root: &Map<String, Value>) -> &'static [&'static str] {
    if get_obj(root, "zterm")
        .and_then(|zterm| get_obj(zterm, "android"))
        .and_then(|android| get_obj(android, "relay"))
        .is_some()
    {
        &["zterm", "android", "relay"]
    } else {
        &["mobile", "relay"]
    }
}

fn get_str(map: Option<&Map<String, Value>>, key: &str) -> String {
    map.and_then(|m| m.get(key))
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .unwrap_or_default()
}

fn get_u16(map: Option<&Map<String, Value>>, key: &str) -> Option<u16> {
    map.and_then(|m| m.get(key)).and_then(|v| {
        v.as_u64()
            .and_then(|n| u16::try_from(n).ok())
            .or_else(|| v.as_str().and_then(|s| s.trim().parse::<u16>().ok()))
    })
}

fn env_nonempty(key: &str) -> Option<String> {
    env::var(key)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn ensure_daemon_id(zterm_dir: &Path, host: &str) -> Result<String> {
    let id_path = zterm_dir.join("daemon-id");
    if let Ok(existing) = fs::read_to_string(&id_path) {
        let trimmed = existing.trim();
        if !trimmed.is_empty() {
            return Ok(trimmed.to_string());
        }
    }
    fs::create_dir_all(zterm_dir)?;
    let mut hasher = Sha256::new();
    hasher.update(host.as_bytes());
    hasher.update(uuid::Uuid::new_v4().as_bytes());
    let digest = format!("{:x}", hasher.finalize());
    let safe_host: String = host
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' { c } else { '-' })
        .collect();
    let generated = format!("daemon-{}-{}", safe_host, &digest[..16]);
    fs::write(&id_path, format!("{generated}\n"))?;
    Ok(generated)
}

pub fn load_config(zterm_dir: &Path) -> Result<DaemonConfig> {
    project_config(zterm_dir, true)
}

#[cfg(target_os = "macos")]
pub fn read_config(zterm_dir: &Path) -> Result<DaemonConfig> {
    project_config(zterm_dir, false)
}

fn project_config(zterm_dir: &Path, persist_daemon_id: bool) -> Result<DaemonConfig> {
    let config_path = zterm_dir.join("config.json");
    let root = read_json_object(&config_path, false)?;
    let zterm = get_obj(&root, "zterm");
    let android = zterm.and_then(|m| get_obj(m, "android"));
    let mobile = get_obj(&root, "mobile");

    let daemon_map = android
        .and_then(|m| get_obj(m, "daemon"))
        .or_else(|| mobile.and_then(|m| get_obj(m, "daemon")));
    let relay_map = relay_config_path(&root)
        .iter()
        .try_fold(&root, |object, key| get_obj(object, key));

    let host = env_nonempty("ZTERM_HOST")
        .or_else(|| env_nonempty("HOST"))
        .or_else(|| {
            let s = get_str(daemon_map, "host");
            if s.is_empty() { None } else { Some(s) }
        })
        .unwrap_or_else(|| "0.0.0.0".to_string());

    let port = env_nonempty("ZTERM_PORT")
        .or_else(|| env_nonempty("PORT"))
        .and_then(|s| s.parse::<u16>().ok())
        .or_else(|| get_u16(daemon_map, "port"))
        .unwrap_or(DEFAULT_DAEMON_PORT);
    let media_port = env_nonempty("ZTERM_MEDIA_RS_PORT")
        .and_then(|value| value.parse::<u16>().ok())
        .or_else(|| get_u16(daemon_map, "mediaPort"))
        .unwrap_or(DEFAULT_MEDIA_RS_PORT);

    let auth_token = env_nonempty("ZTERM_AUTH_TOKEN")
        .unwrap_or_else(|| get_str(daemon_map, "authToken"));

    let relay_url = env_nonempty("ZTERM_TRAVERSAL_RELAY_URL")
        .unwrap_or_else(|| get_str(relay_map, "relayUrl"));
    let username = env_nonempty("ZTERM_TRAVERSAL_USERNAME")
        .unwrap_or_else(|| get_str(relay_map, "username"));
    let password = env_nonempty("ZTERM_TRAVERSAL_PASSWORD")
        .unwrap_or_else(|| get_str(relay_map, "password"));
    let relay_host_id = env_nonempty("ZTERM_TRAVERSAL_HOST_ID")
        .unwrap_or_else(|| get_str(relay_map, "hostId"));

    let hostname = hostname_string();
    let device_id = env_nonempty("ZTERM_TRAVERSAL_DEVICE_ID")
        .or_else(|| {
            let s = get_str(relay_map, "deviceId");
            if s.is_empty() { None } else { Some(s) }
        })
        .unwrap_or_else(|| hostname.clone());
    let device_name = {
        let s = get_str(relay_map, "deviceName");
        if s.is_empty() { hostname.clone() } else { s }
    };

    let relay = if !relay_url.is_empty()
        && !username.is_empty()
        && !password.is_empty()
        && !relay_host_id.is_empty()
    {
        Some(RelayConfig {
            relay_url,
            username,
            password,
            host_id: relay_host_id.clone(),
            device_id: device_id.clone(),
            device_name,
        })
    } else {
        None
    };

    let daemon_host_id = if let Some(ref r) = relay {
        r.host_id.clone()
    } else if persist_daemon_id {
        ensure_daemon_id(zterm_dir, &hostname)?
    } else {
        match fs::read_to_string(zterm_dir.join("daemon-id")) {
            Ok(id) => id.trim().to_owned(),
            Err(error) if error.kind() == io::ErrorKind::NotFound => String::new(),
            Err(error) => return Err(error).context("read daemon identity"),
        }
    };

    Ok(DaemonConfig {
        zterm_dir: zterm_dir.to_path_buf(),
        config_path,
        host,
        port,
        media_port,
        auth_token,
        daemon_host_id,
        device_id,
        relay,
    })
}

struct OwnedConfigPath(PathBuf);

impl Drop for OwnedConfigPath {
    fn drop(&mut self) {
        if !self.0.as_os_str().is_empty() {
            let _ = fs::remove_file(&self.0);
        }
    }
}

fn create_private_config_file(path: PathBuf) -> io::Result<(OwnedConfigPath, File)> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let file = options.open(&path)?;
    Ok((OwnedConfigPath(path), file))
}

fn acquire_config_lock(zterm_dir: &Path) -> Result<OwnedConfigPath> {
    let path = zterm_dir.join("config.json.lock");
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        match create_private_config_file(path.clone()) {
            Ok((lock, mut file)) => {
                writeln!(
                    file,
                    "pid={}\ncreatedAt={}",
                    std::process::id(),
                    chrono::Utc::now().to_rfc3339()
                )?;
                file.sync_all()?;
                return Ok(lock);
            }
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                if Instant::now() >= deadline {
                    anyhow::bail!("config_busy: config lock is held: {}", path.display());
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(error) => {
                return Err(error).with_context(|| format!("acquire config lock {}", path.display()));
            }
        }
    }
}

pub fn configure_relay_cmd(
    zterm_dir: &Path,
    relay_url: String,
    username: String,
    password_stdin: bool,
    host_id: String,
    device_id: Option<String>,
    device_name: Option<String>,
) -> Result<()> {
    if !password_stdin {
        anyhow::bail!("configure-relay requires --password-stdin");
    }
    let mut password = String::new();
    io::stdin().read_to_string(&mut password)?;
    let password = password.trim_end_matches(&['\r', '\n'][..]).to_string();
    if password.is_empty() {
        anyhow::bail!("empty password on stdin");
    }
    let (relay_url, username, host_id) = (relay_url.trim(), username.trim(), host_id.trim());
    if relay_url.is_empty() || username.is_empty() || host_id.is_empty() {
        anyhow::bail!("configure-relay requires --relay-url, --username, and --host-id");
    }
    let mut directory = fs::DirBuilder::new();
    directory.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        directory.mode(0o700);
    }
    directory.create(zterm_dir)?;
    let config_path = zterm_dir.join("config.json");
    let _lock = acquire_config_lock(zterm_dir)?;
    let mut root = read_json_object(&config_path, true)?;
    let relay_path = relay_config_path(&root);
    let relay = relay_path.iter().try_fold(&mut root, |object, &key| {
        object
            .entry(key)
            .or_insert_with(|| Value::Object(Map::new()))
            .as_object_mut()
            .with_context(|| format!("{} must be a JSON object", relay_path.join(".")))
    })?;
    let device_id = device_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .unwrap_or(host_id);
    let resolved_name = device_name
        .filter(|name| !name.trim().is_empty())
        .unwrap_or_else(|| {
            let current = get_str(Some(relay), "deviceName");
            if current.is_empty() { host_id.to_owned() } else { current }
        });
    for (key, value) in [
        ("relayUrl", relay_url),
        ("username", username),
        ("password", password.as_str()),
        ("hostId", host_id),
        ("deviceId", device_id),
        ("deviceName", resolved_name.as_str()),
        ("platform", current_platform_name()),
    ] {
        relay.insert(key.to_owned(), Value::String(value.to_owned()));
    }

    let (mut staged, mut file) = create_private_config_file(
        zterm_dir.join(format!("config.json.tmp-{}", uuid::Uuid::new_v4())),
    )?;
    serde_json::to_writer_pretty(&mut file, &root)?;
    writeln!(file)?;
    file.sync_all()?;
    drop(file);
    fs::rename(&staged.0, &config_path)?;
    staged.0.clear();

    println!(
        "zterm relay configured: path={} relayUrl={} username={} hostId={} deviceName={} passwordSet=true",
        config_path.display(),
        relay_url,
        username,
        host_id,
        resolved_name
    );
    Ok(())
}
