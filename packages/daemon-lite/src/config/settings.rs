use anyhow::{Context, Result};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::env;
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};

pub const DEFAULT_DAEMON_PORT: u16 = 3333;
pub const DEFAULT_MEDIA_RS_PORT: u16 = 3334;

#[derive(Debug, Clone)]
pub struct RelayConfig {
    pub relay_url: String,
    pub username: String,
    pub password: String,
    pub access_token: String,
    pub host_id: String,
    pub device_id: String,
    pub device_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StorageConfig {
    pub role: String,
    pub storage_kind: String,
    pub default_root_path: String,
    pub share_subdir: String,
    pub mount_hint: Option<String>,
    pub label: Option<String>,
}

#[derive(Debug, Clone)]
pub struct DaemonConfig {
    pub zterm_dir: PathBuf,
    pub config_path: PathBuf,
    pub host: String,
    pub port: u16,
    pub auth_token: String,
    pub daemon_host_id: String,
    pub device_id: String,
    pub relay: Option<RelayConfig>,
    pub storage: Option<StorageConfig>,
}

fn sanitize_device_token(raw: &str) -> String {
    raw.trim()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' })
        .collect::<String>()
        .trim_matches('-')
        .to_string()
}

pub(crate) fn resolve_default_device_id(
    is_android_host: bool,
    env_device_id: Option<&str>,
    env_device_name: Option<&str>,
    relay_host_id: Option<&str>,
    hostname: &str,
) -> String {
    if let Some(id) = env_device_id.map(str::trim).filter(|s| !s.is_empty()) {
        return id.to_string();
    }
    if is_android_host {
        if let Some(name) = env_device_name.map(str::trim).filter(|s| !s.is_empty()) {
            let safe = sanitize_device_token(name);
            if !safe.is_empty() {
                return safe;
            }
        }
        if let Some(hid) = relay_host_id.map(str::trim).filter(|s| !s.is_empty()) {
            let safe = sanitize_device_token(hid);
            if !safe.is_empty() {
                return if safe.starts_with("android-") {
                    safe
                } else {
                    format!("android-{safe}")
                };
            }
        }
        return "android-host".to_string();
    }
    hostname.to_string()
}

pub(crate) fn env_flag_enabled(key: &str) -> bool {
    matches!(
        env::var(key).ok().as_deref().map(str::trim),
        Some("1") | Some("true") | Some("TRUE") | Some("yes")
    )
}

pub(crate) fn is_android_host_mode() -> bool {
    cfg!(target_os = "android") || env_flag_enabled("ZTERM_ANDROID_HOST_ENABLED")
}

pub(crate) fn android_host_tier_and_full_fs() -> (crate::operators::android_host_tier_policy::AndroidHostTier, bool) {
    let tier = env_nonempty("ZTERM_ANDROID_HOST_TIER")
        .map(|s| crate::operators::android_host_tier_policy::AndroidHostTier::parse(&s))
        .unwrap_or(crate::operators::android_host_tier_policy::AndroidHostTier::Standard);
    let requested_full_fs = env_flag_enabled("ZTERM_ANDROID_FULL_FS_ENABLED");
    let effective_full_fs =
        crate::operators::android_shell_file_scope_policy::resolve_android_full_fs_enabled(
            tier,
            requested_full_fs,
        );
    (tier, effective_full_fs)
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
    if is_android_host_mode() {
        return resolve_default_device_id(
            true,
            env_nonempty("ZTERM_DEVICE_ID").as_deref(),
            env_nonempty("ZTERM_DEVICE_NAME").as_deref(),
            env_nonempty("ZTERM_TRAVERSAL_HOST_ID").as_deref(),
            "android-host",
        );
    }
    "openwrt-lite".to_string()
}

fn default_zterm_dir() -> PathBuf {
    if let Ok(explicit) = env::var("ZTERM_HOME") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    let home = env::var("HOME")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| PathBuf::from("/root"));
    home.join(".zterm")
}

fn read_json_object(path: &Path) -> Result<Map<String, Value>> {
    if !path.exists() {
        return Ok(Map::new());
    }
    let text = fs::read_to_string(path)
        .with_context(|| format!("failed to read config {}", path.display()))?;
    if text.trim().is_empty() {
        return Ok(Map::new());
    }
    let parsed: Value = serde_json::from_str(&text)
        .with_context(|| format!("invalid JSON in {}", path.display()))?;
    Ok(parsed.as_object().cloned().unwrap_or_default())
}

fn get_obj<'a>(map: &'a Map<String, Value>, key: &str) -> Option<&'a Map<String, Value>> {
    map.get(key).and_then(|v| v.as_object())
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

pub fn load_config() -> Result<DaemonConfig> {
    let zterm_dir = default_zterm_dir();
    let config_path = zterm_dir.join("config.json");
    let root = read_json_object(&config_path)?;
    let zterm = get_obj(&root, "zterm");
    let android = zterm.and_then(|m| get_obj(m, "android"));
    let mobile = get_obj(&root, "mobile");

    let daemon_map = android
        .and_then(|m| get_obj(m, "daemon"))
        .or_else(|| mobile.and_then(|m| get_obj(m, "daemon")));
    let relay_map = android
        .and_then(|m| get_obj(m, "relay"))
        .or_else(|| mobile.and_then(|m| get_obj(m, "relay")));
    let storage_map = android
        .and_then(|m| get_obj(m, "storage"))
        .or_else(|| mobile.and_then(|m| get_obj(m, "storage")));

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

    let auth_token = env_nonempty("ZTERM_AUTH_TOKEN")
        .unwrap_or_else(|| get_str(daemon_map, "authToken"));

    let relay_url = env_nonempty("ZTERM_TRAVERSAL_RELAY_URL")
        .unwrap_or_else(|| get_str(relay_map, "relayUrl"));
    let username = env_nonempty("ZTERM_TRAVERSAL_USERNAME")
        .unwrap_or_else(|| get_str(relay_map, "username"));
    let password = env_nonempty("ZTERM_TRAVERSAL_PASSWORD")
        .unwrap_or_else(|| get_str(relay_map, "password"));
    let access_token = env_nonempty("ZTERM_TRAVERSAL_ACCESS_TOKEN")
        .unwrap_or_else(|| get_str(relay_map, "accessToken"));
    let relay_host_id = env_nonempty("ZTERM_TRAVERSAL_HOST_ID")
        .unwrap_or_else(|| get_str(relay_map, "hostId"));

    let android_host = is_android_host_mode();
    let hostname = hostname_string();
    let env_device_id = env_nonempty("ZTERM_TRAVERSAL_DEVICE_ID")
        .or_else(|| env_nonempty("ZTERM_DEVICE_ID"));
    let env_device_name = env_nonempty("ZTERM_DEVICE_NAME");
    let relay_device_id = {
        let s = get_str(relay_map, "deviceId");
        if s.is_empty() { None } else { Some(s) }
    };
    let host_id_hint = if relay_host_id.is_empty() {
        None
    } else {
        Some(relay_host_id.as_str())
    };
    let device_id = env_device_id
        .clone()
        .or(relay_device_id)
        .unwrap_or_else(|| {
            resolve_default_device_id(
                android_host,
                None,
                env_device_name.as_deref(),
                host_id_hint,
                &hostname,
            )
        });
    let device_name = {
        let s = get_str(relay_map, "deviceName");
        if !s.is_empty() {
            s
        } else if let Some(name) = env_device_name {
            name
        } else if android_host {
            device_id.clone()
        } else {
            hostname.clone()
        }
    };

    let has_relay_auth = (!username.is_empty() && !password.is_empty()) || !access_token.is_empty();
    let relay = if !relay_url.is_empty() && has_relay_auth && !relay_host_id.is_empty() {
        Some(RelayConfig {
            relay_url,
            username,
            password,
            access_token,
            host_id: relay_host_id.clone(),
            device_id: device_id.clone(),
            device_name,
        })
    } else {
        None
    };

    let daemon_host_id = if let Some(ref r) = relay {
        r.host_id.clone()
    } else {
        ensure_daemon_id(&zterm_dir, &hostname)?
    };

    let storage = load_storage_config(storage_map);

    Ok(DaemonConfig {
        zterm_dir,
        config_path,
        host,
        port,
        auth_token,
        daemon_host_id,
        device_id,
        relay,
        storage,
    })
}

fn load_storage_config(storage_map: Option<&Map<String, Value>>) -> Option<StorageConfig> {
    let role = env_nonempty("ZTERM_DEVICE_ROLE")
        .or_else(|| {
            let s = get_str(storage_map, "role");
            if s.is_empty() { None } else { Some(s) }
        });
    let raw_root_path = env_nonempty("ZTERM_STORAGE_ROOT")
        .or_else(|| {
            let s = get_str(storage_map, "defaultRootPath");
            if s.is_empty() { None } else { Some(s) }
        })
        .or_else(|| {
            let s = get_str(storage_map, "defaultStorageRoot");
            if s.is_empty() { None } else { Some(s) }
        })?;
    let default_root_path = if is_android_host_mode() {
        let (tier, full_fs) = android_host_tier_and_full_fs();
        let shared = env_nonempty("ZTERM_ANDROID_FILE_ROOT")
            .unwrap_or_else(|| "/storage/emulated/0".to_string());
        let sandbox = default_zterm_dir().display().to_string();
        crate::operators::android_shell_file_scope_policy::resolve_android_hub_root(
            tier,
            full_fs,
            &raw_root_path,
            &shared,
            &sandbox,
        )
        .to_string()
    } else {
        raw_root_path
    };
    if role.as_deref() != Some("storage") && storage_map.is_none() && env_nonempty("ZTERM_STORAGE_ROOT").is_none() {
        return None;
    }
    let storage_kind = env_nonempty("ZTERM_STORAGE_KIND")
        .or_else(|| {
            let s = get_str(storage_map, "storageKind");
            if s.is_empty() { None } else { Some(s) }
        })
        .unwrap_or_else(|| "nas".to_string());
    let share_subdir = env_nonempty("ZTERM_STORAGE_SHARE_DIR")
        .or_else(|| {
            let s = get_str(storage_map, "shareSubdir");
            if s.is_empty() { None } else { Some(s) }
        })
        .unwrap_or_else(|| "share".to_string());
    let mount_hint = env_nonempty("ZTERM_STORAGE_MOUNT_HINT").or_else(|| {
        let s = get_str(storage_map, "mountHint");
        if s.is_empty() { None } else { Some(s) }
    });
    let label = env_nonempty("ZTERM_STORAGE_LABEL").or_else(|| {
        let s = get_str(storage_map, "label");
        if s.is_empty() { None } else { Some(s) }
    });
    Some(StorageConfig {
        role: role.unwrap_or_else(|| "storage".to_string()),
        storage_kind,
        default_root_path,
        share_subdir,
        mount_hint,
        label,
    })
}

#[derive(Debug, Clone, Default)]
pub struct StorageCliOptions {
    pub device_role: Option<String>,
    pub storage_kind: Option<String>,
    pub storage_root: Option<String>,
    pub storage_share_dir: Option<String>,
    pub storage_mount_hint: Option<String>,
    pub storage_label: Option<String>,
}

pub fn configure_relay_cmd(
    relay_url: String,
    username: String,
    password_stdin: bool,
    host_id: String,
    device_name: Option<String>,
    storage_opts: StorageCliOptions,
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

    let zterm_dir = default_zterm_dir();
    fs::create_dir_all(&zterm_dir)?;
    let config_path = zterm_dir.join("config.json");
    let mut root = read_json_object(&config_path)?;

    let zterm_val = root
        .entry("zterm")
        .or_insert_with(|| Value::Object(Map::new()));
    if !zterm_val.is_object() {
        *zterm_val = Value::Object(Map::new());
    }
    let zterm_obj = zterm_val.as_object_mut().unwrap();

    let android_val = zterm_obj
        .entry("android")
        .or_insert_with(|| Value::Object(Map::new()));
    if !android_val.is_object() {
        *android_val = Value::Object(Map::new());
    }
    let android_obj = android_val.as_object_mut().unwrap();

    let relay_val = android_obj
        .entry("relay")
        .or_insert_with(|| Value::Object(Map::new()));
    if !relay_val.is_object() {
        *relay_val = Value::Object(Map::new());
    }
    let relay_obj = relay_val.as_object_mut().unwrap();

    let resolved_name = device_name.unwrap_or_else(|| host_id.clone());
    relay_obj.insert("relayUrl".to_string(), Value::String(relay_url.trim().to_string()));
    relay_obj.insert("username".to_string(), Value::String(username.trim().to_string()));
    relay_obj.insert("password".to_string(), Value::String(password));
    relay_obj.insert("hostId".to_string(), Value::String(host_id.trim().to_string()));
    relay_obj.insert("deviceId".to_string(), Value::String(host_id.trim().to_string()));
    relay_obj.insert("deviceName".to_string(), Value::String(resolved_name.clone()));

    if storage_opts.device_role.as_deref() == Some("storage") || storage_opts.storage_root.is_some() {
        let storage_root = storage_opts
            .storage_root
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .context("--storage-root is required when registering a storage device")?;
        let storage_val = android_obj
            .entry("storage")
            .or_insert_with(|| Value::Object(Map::new()));
        if !storage_val.is_object() {
            *storage_val = Value::Object(Map::new());
        }
        let storage_obj = storage_val.as_object_mut().unwrap();
        storage_obj.insert("role".to_string(), Value::String("storage".to_string()));
        storage_obj.insert(
            "storageKind".to_string(),
            Value::String(
                storage_opts
                    .storage_kind
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("nas")
                    .to_string(),
            ),
        );
        storage_obj.insert("defaultRootPath".to_string(), Value::String(storage_root.to_string()));
        storage_obj.insert(
            "shareSubdir".to_string(),
            Value::String(
                storage_opts
                    .storage_share_dir
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("share")
                    .to_string(),
            ),
        );
        if let Some(hint) = storage_opts.storage_mount_hint.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            storage_obj.insert("mountHint".to_string(), Value::String(hint.to_string()));
        }
        if let Some(label) = storage_opts.storage_label.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            storage_obj.insert("label".to_string(), Value::String(label.to_string()));
        }
    }

    let tmp_path = zterm_dir.join(format!("config.json.tmp-{}", uuid::Uuid::new_v4()));
    let serialized = serde_json::to_string_pretty(&Value::Object(root))?;
    fs::write(&tmp_path, format!("{serialized}\n"))?;
    fs::rename(&tmp_path, &config_path)?;

    println!(
        "zterm relay configured: path={} relayUrl={} username={} hostId={} deviceName={} passwordSet=true",
        config_path.display(),
        relay_url.trim(),
        username.trim(),
        host_id.trim(),
        resolved_name
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn android_default_device_id_never_falls_back_to_openwrt_lite() {
        assert_eq!(
            resolve_default_device_id(true, Some("dev-1"), Some("Pixel 9"), Some("h1"), "openwrt-lite"),
            "dev-1"
        );
        assert_eq!(
            resolve_default_device_id(true, None, Some("Pixel 9 Pro"), Some("h1"), "openwrt-lite"),
            "Pixel-9-Pro"
        );
        assert_eq!(
            resolve_default_device_id(true, None, None, Some("phone01"), "openwrt-lite"),
            "android-phone01"
        );
        assert_eq!(
            resolve_default_device_id(true, None, None, Some("android-phone01"), "openwrt-lite"),
            "android-phone01"
        );
        assert_eq!(
            resolve_default_device_id(true, None, None, None, "openwrt-lite"),
            "android-host"
        );
        assert_eq!(
            resolve_default_device_id(false, None, None, None, "openwrt-lite"),
            "openwrt-lite"
        );
    }

    #[test]
    fn relay_config_accepts_access_token_only_auth() {
        let tmp = std::env::temp_dir().join(format!("zterm-settings-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let cfg_path = tmp.join("config.json");
        fs::write(
            &cfg_path,
            serde_json::json!({
                "zterm": {
                    "android": {
                        "relay": {
                            "relayUrl": "https://relay.example.com/relay/",
                            "accessToken": "tok-access-only",
                            "hostId": "android-host-test-1",
                            "deviceName": "OnePlus-Test"
                        }
                    }
                }
            })
            .to_string(),
        )
        .unwrap();
        let root = read_json_object(&cfg_path).unwrap();
        let relay_map = get_obj(&root, "zterm")
            .and_then(|m| get_obj(m, "android"))
            .and_then(|m| get_obj(m, "relay"));
        let relay_url = get_str(relay_map, "relayUrl");
        let username = get_str(relay_map, "username");
        let password = get_str(relay_map, "password");
        let access_token = get_str(relay_map, "accessToken");
        let host_id = get_str(relay_map, "hostId");
        assert!(!relay_url.is_empty());
        assert!(username.is_empty() && password.is_empty());
        assert_eq!(access_token, "tok-access-only");
        assert_eq!(host_id, "android-host-test-1");
        assert!(((!username.is_empty() && !password.is_empty()) || !access_token.is_empty()));
        let _ = fs::remove_dir_all(&tmp);
    }
}
