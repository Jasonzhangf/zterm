use crate::config::ontology::{file_hub_chip, FileHubOp, FileHubState, FileHubTransitionFacts};
use crate::operators::public_v1::{
    atomic_write_file, now_iso, now_ms, EnvelopeRecord, MessageRecord, PublicV1Runtime,
    DEFAULT_APP_ID,
};
use crate::operators::transfer::{async_stream_reader, parse_byte_range};
use axum::body::Body;
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use base64::Engine as _;
use futures_util::future::join_all;
use pipeline_runtime::ontology::CompositeChip;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::io::SeekFrom;
use std::path::{Component, Path, PathBuf};
use std::pin::Pin;
use std::task::{Context, Poll};
use std::time::{Duration, UNIX_EPOCH};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};

pub const FILE_HUB_T2S_DIR_NAME: &str = "zterm-hub";
pub const FILE_HUB_SHARE_DIR_NAME: &str = "share";
pub const FILE_HUB_STORAGE_APP_ID: &str = "zterm-storage";
pub const FILE_HUB_STORAGE_CAPABILITY: &str = "file-hub-storage";
pub const FILE_HUB_CONFIG_SCHEMA_VERSION: u32 = 1;
pub const FILE_HUB_MANIFEST_NAME: &str = "hub-manifest.json";
pub const FILE_HUB_MANIFEST_SCHEMA: &str = "zterm-file-hub/v1";
pub const FILE_HUB_ITEM_TOPIC: &str = "file_hub.item_available";
pub const DEFAULT_FILE_HUB_TTL_MS: u64 = 7 * 24 * 60 * 60 * 1000;
const MAX_JSON_UPLOAD_BYTES: usize = 64 * 1024 * 1024;
const REMOTE_SINGLE_UPLOAD_THRESHOLD: u64 = 8 * 1024 * 1024;
const REMOTE_UPLOAD_CHUNK_BYTES: usize = 4 * 1024 * 1024;
const STREAM_COPY_BUF_BYTES: usize = 64 * 1024;
const NOTIFY_TIMEOUT_SECS: u64 = 5;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FileHubStorageDeviceOption {
    pub device_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub daemon_host_id: Option<String>,
    pub display_name: String,
    pub storage_kind: String,
    pub default_root_path: String,
    #[serde(default = "default_share_dir")]
    pub share_dir_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_mount_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connected: Option<bool>,
    #[serde(default = "default_storage_source")]
    pub source: String,
}

fn default_share_dir() -> String {
    FILE_HUB_SHARE_DIR_NAME.to_string()
}

fn default_storage_source() -> String {
    "account-configured".to_string()
}

fn default_config_schema_version() -> u32 {
    FILE_HUB_CONFIG_SCHEMA_VERSION
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AccountFileHubConfig {
    #[serde(default = "default_config_schema_version")]
    pub schema_version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_storage_device_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_storage_root: Option<String>,
    #[serde(default = "default_share_dir")]
    pub share_dir_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_mount_root: Option<String>,
    #[serde(default)]
    pub registered_storage_devices: Vec<FileHubStorageDeviceOption>,
    #[serde(default = "now_iso")]
    pub updated_at: String,
}

impl Default for AccountFileHubConfig {
    fn default() -> Self {
        Self {
            schema_version: FILE_HUB_CONFIG_SCHEMA_VERSION,
            default_storage_device_id: None,
            default_storage_root: None,
            share_dir_name: FILE_HUB_SHARE_DIR_NAME.to_string(),
            local_mount_root: None,
            registered_storage_devices: Vec::new(),
            updated_at: now_iso(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FileHubItem {
    pub item_id: String,
    pub file_name: String,
    pub bytes: u64,
    pub sha256: String,
    pub source_device: String,
    pub target_devices: Vec<String>,
    pub route: String,
    pub storage_kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub storage_device_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub storage_root: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hub_rel_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_app_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_app_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metadata: Option<Value>,
    pub created_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FileHubManifest {
    pub schema_version: String,
    pub updated_at: String,
    pub items: Vec<FileHubItem>,
}

impl Default for FileHubManifest {
    fn default() -> Self {
        Self {
            schema_version: FILE_HUB_MANIFEST_SCHEMA.to_string(),
            updated_at: now_iso(),
            items: Vec::new(),
        }
    }
}

#[derive(Debug, Clone)]
pub enum ResolvedFileHubBackend {
    Local {
        kind: &'static str,
        storage_device_id: String,
        storage_display_name: String,
        root_dir: PathBuf,
        share_dir_name: String,
    },
    RemotePeer {
        storage_device_id: String,
        storage_display_name: String,
        root_dir: String,
        share_dir_name: String,
        candidates: Vec<(String, String, Option<String>)>,
    },
}

impl ResolvedFileHubBackend {
    pub fn summary_json(&self) -> Value {
        match self {
            Self::Local {
                kind,
                storage_device_id,
                storage_display_name,
                root_dir,
                share_dir_name,
            } => json!({
                "kind": kind,
                "deviceId": storage_device_id,
                "displayName": storage_display_name,
                "rootDir": root_dir.display().to_string(),
                "shareDirName": share_dir_name,
                "shareDir": root_dir.join(share_dir_name).display().to_string(),
                "local": true,
            }),
            Self::RemotePeer {
                storage_device_id,
                storage_display_name,
                root_dir,
                share_dir_name,
                candidates,
            } => {
                let (route_kind, base_url) = candidates
                    .first()
                    .map(|(k, u, _)| (k.as_str(), u.as_str()))
                    .unwrap_or(("", ""));
                json!({
                    "kind": "remote-storage-peer",
                    "deviceId": storage_device_id,
                    "displayName": storage_display_name,
                    "rootDir": root_dir,
                    "shareDirName": share_dir_name,
                    "shareDir": format!("{}/{}", root_dir.trim_end_matches('/'), share_dir_name),
                    "routeKind": route_kind,
                    "baseUrl": base_url,
                    "candidateCount": candidates.len(),
                    "local": false,
                })
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileHubBackendChoice {
    ExplicitMountOverride,
    LocalStorageNode,
    LocalMount,
    RemoteStoragePeer,
    Unconfigured,
}

#[derive(Debug, Clone, Copy)]
struct FileHubBackendSelectionRule {
    has_explicit_mount_override: Option<bool>,
    is_local_storage_node: Option<bool>,
    has_accessible_local_mount: Option<bool>,
    local_only: Option<bool>,
    has_remote_storage_peer: Option<bool>,
    choice: FileHubBackendChoice,
}

// @table:decisions object=FileHubItem module=daemon_lite
const FILE_HUB_BACKEND_SELECTION_RULES: &[FileHubBackendSelectionRule] = &[
    FileHubBackendSelectionRule {
        has_explicit_mount_override: Some(true),
        is_local_storage_node: None,
        has_accessible_local_mount: None,
        local_only: None,
        has_remote_storage_peer: None,
        choice: FileHubBackendChoice::ExplicitMountOverride,
    },
    FileHubBackendSelectionRule {
        has_explicit_mount_override: None,
        is_local_storage_node: Some(true),
        has_accessible_local_mount: None,
        local_only: None,
        has_remote_storage_peer: None,
        choice: FileHubBackendChoice::LocalStorageNode,
    },
    FileHubBackendSelectionRule {
        has_explicit_mount_override: None,
        is_local_storage_node: None,
        has_accessible_local_mount: Some(true),
        local_only: None,
        has_remote_storage_peer: None,
        choice: FileHubBackendChoice::LocalMount,
    },
    FileHubBackendSelectionRule {
        has_explicit_mount_override: None,
        is_local_storage_node: None,
        has_accessible_local_mount: None,
        local_only: Some(false),
        has_remote_storage_peer: Some(true),
        choice: FileHubBackendChoice::RemoteStoragePeer,
    },
    FileHubBackendSelectionRule {
        has_explicit_mount_override: None,
        is_local_storage_node: None,
        has_accessible_local_mount: None,
        local_only: None,
        has_remote_storage_peer: None,
        choice: FileHubBackendChoice::Unconfigured,
    },
];

pub fn select_file_hub_backend_choice(
    has_explicit_mount_override: bool,
    is_local_storage_node: bool,
    has_accessible_local_mount: bool,
    local_only: bool,
    has_remote_storage_peer: bool,
) -> FileHubBackendChoice {
    table_engine::decide(
        FILE_HUB_BACKEND_SELECTION_RULES,
        table_engine::Mode::Ordered,
        |row| {
            row.has_explicit_mount_override
                .is_none_or(|v| v == has_explicit_mount_override)
                && row
                    .is_local_storage_node
                    .is_none_or(|v| v == is_local_storage_node)
                && row
                    .has_accessible_local_mount
                    .is_none_or(|v| v == has_accessible_local_mount)
                && row.local_only.is_none_or(|v| v == local_only)
                && row
                    .has_remote_storage_peer
                    .is_none_or(|v| v == has_remote_storage_peer)
        },
        |row| Ok(row.choice),
    )
    .map(|plan| plan[0])
    .unwrap_or(FileHubBackendChoice::Unconfigured)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileHubUploadMode {
    LocalPathCopy,
    InlineBase64,
    InvalidMissingPayload,
    RawStreamChunked,
    RawStreamSingle,
}

#[derive(Debug, Clone, Copy)]
struct FileHubUploadModeRule {
    is_json: bool,
    has_file_path: Option<bool>,
    has_base64: Option<bool>,
    is_chunked: Option<bool>,
    mode: FileHubUploadMode,
}

// @table:decisions object=FileHubItem module=daemon_lite
const FILE_HUB_UPLOAD_MODE_RULES: &[FileHubUploadModeRule] = &[
    FileHubUploadModeRule {
        is_json: true,
        has_file_path: Some(true),
        has_base64: None,
        is_chunked: None,
        mode: FileHubUploadMode::LocalPathCopy,
    },
    FileHubUploadModeRule {
        is_json: true,
        has_file_path: Some(false),
        has_base64: Some(true),
        is_chunked: None,
        mode: FileHubUploadMode::InlineBase64,
    },
    FileHubUploadModeRule {
        is_json: true,
        has_file_path: Some(false),
        has_base64: Some(false),
        is_chunked: None,
        mode: FileHubUploadMode::InvalidMissingPayload,
    },
    FileHubUploadModeRule {
        is_json: false,
        has_file_path: None,
        has_base64: None,
        is_chunked: Some(true),
        mode: FileHubUploadMode::RawStreamChunked,
    },
    FileHubUploadModeRule {
        is_json: false,
        has_file_path: None,
        has_base64: None,
        is_chunked: Some(false),
        mode: FileHubUploadMode::RawStreamSingle,
    },
];

pub fn select_file_hub_upload_mode(
    is_json: bool,
    has_file_path: bool,
    has_base64: bool,
    is_chunked: bool,
) -> FileHubUploadMode {
    table_engine::decide(
        FILE_HUB_UPLOAD_MODE_RULES,
        table_engine::Mode::Unique,
        |row| {
            row.is_json == is_json
                && row.has_file_path.is_none_or(|v| v == has_file_path)
                && row.has_base64.is_none_or(|v| v == has_base64)
                && row.is_chunked.is_none_or(|v| v == is_chunked)
        },
        |row| Ok(row.mode),
    )
    .map(|plan| plan[0])
    .unwrap_or(FileHubUploadMode::InvalidMissingPayload)
}

// --- Compile-Time Typed CompositeChip Publish Pipeline ---

pub struct FileHubPublishRequest {
    pub item_id: String,
    pub raw_file_name: String,
    pub bytes: u64,
    pub sha256: String,
    pub source_device: String,
    pub target_devices: Vec<String>,
    pub storage_device_id: String,
    pub storage_root: String,
    pub share_dir_name: String,
    pub has_storage_backend: bool,
    pub message: Option<String>,
    pub agent: Option<String>,
    pub source_app_id: Option<String>,
    pub target_app_id: Option<String>,
    pub content_type: Option<String>,
    pub metadata: Option<Value>,
    pub ttl_ms: Option<u64>,
    pub now_ms: u64,
    pub existing_manifest: FileHubManifest,
}

struct ValidatedFileHubPublish {
    req: FileHubPublishRequest,
    safe_file_name: String,
    safe_share_dir: String,
    facts: FileHubTransitionFacts,
}

struct AdmittedFileHubPublish {
    validated: ValidatedFileHubPublish,
}

pub struct FileHubPublishPlan {
    pub item: FileHubItem,
    pub manifest: FileHubManifest,
}

#[derive(Debug, Clone, Copy)]
struct FileHubPublishPolicy {
    default_share_dir: &'static str,
}

const DEFAULT_FILE_HUB_PUBLISH_POLICY: FileHubPublishPolicy = FileHubPublishPolicy {
    default_share_dir: FILE_HUB_SHARE_DIR_NAME,
};

fn chip_validate_publish_request(
    policy: &FileHubPublishPolicy,
    req: FileHubPublishRequest,
) -> Result<ValidatedFileHubPublish, String> {
    let trimmed_name = req.raw_file_name.trim();
    let has_file_name = !trimmed_name.is_empty() && trimmed_name != "." && trimmed_name != "..";
    let safe_file_name = if has_file_name {
        sanitize_file_name(trimmed_name, &req.item_id)
    } else {
        String::new()
    };
    let raw_share = if req.share_dir_name.trim().is_empty() {
        policy.default_share_dir
    } else {
        req.share_dir_name.as_str()
    };
    let safe_share_dir = normalize_share_segment(Some(raw_share));
    let facts = FileHubTransitionFacts {
        has_file_name: has_file_name && !safe_file_name.is_empty(),
        has_storage_backend: req.has_storage_backend,
    };
    Ok(ValidatedFileHubPublish {
        req,
        safe_file_name,
        safe_share_dir,
        facts,
    })
}

fn chip_admit_publish_transition_and_population(
    _policy: &FileHubPublishPolicy,
    validated: ValidatedFileHubPublish,
) -> Result<AdmittedFileHubPublish, String> {
    let onto = file_hub_chip().map_err(str::to_string)?;
    let exists = validated
        .req
        .existing_manifest
        .items
        .iter()
        .any(|i| i.item_id == validated.req.item_id);
    let current = if exists {
        FileHubState::Active
    } else {
        FileHubState::Missing
    };
    onto.transitions
        .transition(current, FileHubOp::Publish, &validated.facts)
        .map_err(str::to_string)?;
    let active_count = prune_expired_items(&validated.req.existing_manifest.items, validated.req.now_ms).len();
    let next_count = active_count + usize::from(!exists);
    onto.population
        .check_count(next_count)
        .map_err(str::to_string)?;
    Ok(AdmittedFileHubPublish { validated })
}

fn chip_plan_manifest_upsert(
    _policy: &FileHubPublishPolicy,
    admitted: AdmittedFileHubPublish,
) -> Result<FileHubPublishPlan, String> {
    let v = admitted.validated;
    let req = v.req;
    let mut active = prune_expired_items(&req.existing_manifest.items, req.now_ms);
    active.retain(|existing| existing.item_id != req.item_id);

    let hub_rel_path = build_share_rel_path(&v.safe_file_name, &active, &req.item_id, &v.safe_share_dir);
    let created_at = ms_to_rfc3339(req.now_ms);
    let expires_at = req
        .ttl_ms
        .filter(|&ttl| ttl > 0)
        .map(|ttl| ms_to_rfc3339(req.now_ms.saturating_add(ttl)));

    let target_devices = if req.target_devices.is_empty() {
        vec!["*".to_string()]
    } else {
        req.target_devices
    };

    let item = FileHubItem {
        item_id: req.item_id,
        file_name: v.safe_file_name,
        bytes: req.bytes,
        sha256: req.sha256,
        source_device: req.source_device,
        target_devices,
        route: "t2s-shared-hub".to_string(),
        storage_kind: "t2s-hub".to_string(),
        storage_device_id: Some(req.storage_device_id),
        storage_root: Some(req.storage_root),
        hub_rel_path: Some(hub_rel_path),
        remote_path: None,
        message: req.message.filter(|s| !s.trim().is_empty()),
        agent: req.agent.filter(|s| !s.trim().is_empty()),
        source_app_id: req.source_app_id.filter(|s| !s.trim().is_empty()),
        target_app_id: req.target_app_id.filter(|s| !s.trim().is_empty()),
        content_type: req.content_type.filter(|s| !s.trim().is_empty()),
        metadata: req.metadata,
        created_at: created_at.clone(),
        expires_at,
    };

    let mut items = Vec::with_capacity(active.len() + 1);
    items.push(item.clone());
    items.extend(active);

    Ok(FileHubPublishPlan {
        item,
        manifest: FileHubManifest {
            schema_version: FILE_HUB_MANIFEST_SCHEMA.to_string(),
            updated_at: created_at,
            items,
        },
    })
}

#[appsdk_chip_compiler::compile_chips(typed)]
fn file_hub_publish_pipeline(
) -> impl CompositeChip<FileHubPublishPolicy, FileHubPublishRequest, FileHubPublishPlan> {
    use pipeline_runtime::ontology::{Chip, Effect, StaticChain};
    StaticChain::bind_chips(
        "daemon.public_v1.file_hub_publish",
        "publish_request",
        "manifest_plan",
        [
            Chip::new(
                "validate_publish_request",
                "publish_request",
                "validated",
                Effect::Pure,
                chip_validate_publish_request,
            ),
            Chip::new(
                "admit_publish_transition_and_population",
                "validated",
                "admitted",
                Effect::Read,
                chip_admit_publish_transition_and_population,
            ),
            Chip::new(
                "plan_manifest_upsert",
                "admitted",
                "manifest_plan",
                Effect::Pure,
                chip_plan_manifest_upsert,
            ),
        ],
    )
}

pub(crate) fn file_hub_publish_inspection() -> pipeline_runtime::ontology::Inspection {
    file_hub_publish_pipeline().inspect()
}

// --- Path, Schema & Manifest Helpers ---

fn ms_to_rfc3339(ms: u64) -> String {
    let secs = (ms / 1000) as i64;
    let nanos = ((ms % 1000) * 1_000_000) as u32;
    chrono::DateTime::from_timestamp(secs, nanos)
        .unwrap_or_else(chrono::Utc::now)
        .to_rfc3339()
}

fn parse_rfc3339_ms(raw: &str) -> Option<u64> {
    chrono::DateTime::parse_from_rfc3339(raw)
        .ok()
        .map(|dt| dt.timestamp_millis().max(0) as u64)
}

fn expand_home_path(raw: &str) -> PathBuf {
    let trimmed = raw.trim();
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("/"));
    if trimmed == "~" {
        return home;
    }
    if let Some(rest) = trimmed.strip_prefix("~/").or_else(|| trimmed.strip_prefix("~\\")) {
        return home.join(rest);
    }
    PathBuf::from(trimmed)
}

fn normalize_storage_kind(raw: &str) -> String {
    match raw.trim() {
        "nas" => "nas".to_string(),
        "server" => "server".to_string(),
        "custom" => "custom".to_string(),
        _ => "nas".to_string(),
    }
}

pub fn normalize_share_segment(raw: Option<&str>) -> String {
    let cleaned = raw
        .unwrap_or("")
        .trim()
        .trim_matches(|c| c == '/' || c == '\\');
    if cleaned.is_empty()
        || cleaned == "."
        || cleaned == ".."
        || cleaned.contains('/')
        || cleaned.contains('\\')
    {
        FILE_HUB_SHARE_DIR_NAME.to_string()
    } else {
        cleaned.to_string()
    }
}

pub fn sanitize_file_name(raw: &str, fallback_suffix: &str) -> String {
    let trimmed = raw.trim();
    let raw_base = trimmed
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .trim();
    let cleaned: String = raw_base
        .chars()
        .map(|c| {
            if c == '/' || c == '\\' || c == '\0' || c.is_control() {
                '_'
            } else {
                c
            }
        })
        .collect();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        let short: String = fallback_suffix
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .rev()
            .take(6)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect();
        format!("file-{}", if short.is_empty() { "item" } else { &short })
    } else {
        cleaned
    }
}

pub fn resolve_safe_rel_path(root_dir: &Path, rel_path: &str) -> Result<PathBuf, String> {
    if rel_path.trim().is_empty() || rel_path.contains('\\') || rel_path.contains('\0') {
        return Err("INVALID_REL_PATH:invalid relative path".to_string());
    }
    let rel = Path::new(rel_path);
    if rel.is_absolute() {
        return Err("INVALID_REL_PATH:relative path must not be absolute".to_string());
    }
    let mut normalized = PathBuf::new();
    for comp in rel.components() {
        match comp {
            Component::Normal(seg) => normalized.push(seg),
            Component::CurDir => {}
            _ => return Err("INVALID_REL_PATH:path traversal forbidden".to_string()),
        }
    }
    if normalized.as_os_str().is_empty() {
        return Err("INVALID_REL_PATH:empty relative path".to_string());
    }
    let full = root_dir.join(&normalized);
    if !full.starts_with(root_dir) {
        return Err("INVALID_REL_PATH:resolved path escapes storage root".to_string());
    }
    Ok(full)
}

fn sanitize_upload_id(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_' || *c == '.')
        .take(120)
        .collect();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        uuid::Uuid::new_v4().to_string()
    } else {
        cleaned
    }
}

fn build_share_rel_path(
    safe_file_name: &str,
    existing_items: &[FileHubItem],
    item_id: &str,
    share_dir_name: &str,
) -> String {
    let share_segment = normalize_share_segment(Some(share_dir_name));
    let candidate = format!("{share_segment}/{safe_file_name}");
    if !existing_items
        .iter()
        .any(|i| i.hub_rel_path.as_deref() == Some(candidate.as_str()))
    {
        return candidate;
    }
    let suffix: String = item_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .rev()
        .take(6)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    let suffix = if suffix.is_empty() { "dup" } else { &suffix };
    if let Some(dot_idx) = safe_file_name.rfind('.') {
        if dot_idx > 0 {
            let stem = &safe_file_name[..dot_idx];
            let ext = &safe_file_name[dot_idx..];
            return format!("{share_segment}/{stem}-{suffix}{ext}");
        }
    }
    format!("{share_segment}/{safe_file_name}-{suffix}")
}

fn prune_expired_items(items: &[FileHubItem], now: u64) -> Vec<FileHubItem> {
    items
        .iter()
        .filter(|item| match item.expires_at.as_deref() {
            None => true,
            Some(raw) => parse_rfc3339_ms(raw).is_none_or(|exp| exp > now),
        })
        .cloned()
        .collect()
}

fn parse_targets_csv(raw: Option<&str>) -> Vec<String> {
    let Some(s) = raw else {
        return vec!["*".to_string()];
    };
    let mut out = Vec::new();
    for part in s.split(',') {
        let trimmed = part.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.eq_ignore_ascii_case("all") || trimmed == "*" {
            return vec!["*".to_string()];
        }
        if !out.iter().any(|existing| existing == trimmed) {
            out.push(trimmed.to_string());
        }
    }
    if out.is_empty() {
        vec!["*".to_string()]
    } else {
        out
    }
}

fn parse_bool_flag(raw: Option<&str>, default: bool) -> bool {
    match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("1") | Some("true") | Some("yes") | Some("on") => true,
        Some("0") | Some("false") | Some("no") | Some("off") => false,
        _ => default,
    }
}

fn parse_ttl_ms_param(raw: Option<&str>, ttl_ms_override: Option<u64>) -> Result<Option<u64>, String> {
    if let Some(ms) = ttl_ms_override {
        return Ok(if ms == 0 { None } else { Some(ms) });
    }
    let Some(s) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(Some(DEFAULT_FILE_HUB_TTL_MS));
    };
    let lower = s.to_ascii_lowercase();
    if lower == "0" || lower == "none" || lower == "never" {
        return Ok(None);
    }
    if let Ok(ms) = lower.parse::<u64>() {
        return Ok(Some(ms));
    }
    let (num_str, mult) = if let Some(n) = lower.strip_suffix('s') {
        (n, 1_000u64)
    } else if let Some(n) = lower.strip_suffix('m') {
        (n, 60_000u64)
    } else if let Some(n) = lower.strip_suffix('h') {
        (n, 3_600_000u64)
    } else if let Some(n) = lower.strip_suffix('d') {
        (n, 86_400_000u64)
    } else {
        return Err(format!("invalid ttl value '{s}' (examples: 48h, 7d, 30m, 0)"));
    };
    let val = num_str
        .parse::<u64>()
        .map_err(|_| format!("invalid ttl value '{s}'"))?;
    Ok(Some(val.saturating_mul(mult)))
}

fn normalize_config(mut cfg: AccountFileHubConfig) -> AccountFileHubConfig {
    cfg.schema_version = FILE_HUB_CONFIG_SCHEMA_VERSION;
    cfg.default_storage_device_id = cfg
        .default_storage_device_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    cfg.default_storage_root = cfg
        .default_storage_root
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    cfg.local_mount_root = cfg
        .local_mount_root
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    cfg.share_dir_name = normalize_share_segment(Some(&cfg.share_dir_name));

    let mut deduped: Vec<FileHubStorageDeviceOption> = Vec::new();
    let mut index_by_id: HashMap<String, usize> = HashMap::new();
    for mut dev in cfg.registered_storage_devices {
        dev.device_id = dev.device_id.trim().to_string();
        dev.default_root_path = dev.default_root_path.trim().to_string();
        if dev.device_id.is_empty() || dev.default_root_path.is_empty() {
            continue;
        }
        dev.display_name = if dev.display_name.trim().is_empty() {
            dev.device_id.clone()
        } else {
            dev.display_name.trim().to_string()
        };
        dev.storage_kind = normalize_storage_kind(&dev.storage_kind);
        dev.share_dir_name = normalize_share_segment(Some(&dev.share_dir_name));
        dev.daemon_host_id = dev
            .daemon_host_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        dev.local_mount_path = dev
            .local_mount_path
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        dev.source = if dev.source == "daemon-registered" {
            "daemon-registered".to_string()
        } else {
            "account-configured".to_string()
        };
        if let Some(&idx) = index_by_id.get(&dev.device_id) {
            deduped[idx] = dev;
        } else {
            index_by_id.insert(dev.device_id.clone(), deduped.len());
            deduped.push(dev);
        }
    }
    cfg.registered_storage_devices = deduped;
    if cfg.updated_at.trim().is_empty() {
        cfg.updated_at = now_iso();
    }
    cfg
}

fn config_has_data(cfg: &AccountFileHubConfig) -> bool {
    cfg.default_storage_device_id.is_some()
        || cfg.default_storage_root.is_some()
        || !cfg.registered_storage_devices.is_empty()
}

fn local_config_path(rt: &PublicV1Runtime) -> PathBuf {
    rt.zterm_dir.join("file-hub-config.json")
}

fn partial_dir(rt: &PublicV1Runtime) -> PathBuf {
    rt.zterm_dir.join("file-hub-partial")
}

fn read_local_config(rt: &PublicV1Runtime) -> AccountFileHubConfig {
    let path = local_config_path(rt);
    std::fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<AccountFileHubConfig>(&raw).ok())
        .map(normalize_config)
        .unwrap_or_default()
}

fn write_local_config(
    rt: &PublicV1Runtime,
    cfg: &AccountFileHubConfig,
) -> Result<AccountFileHubConfig, String> {
    let normalized = normalize_config(cfg.clone());
    let payload = serde_json::to_string_pretty(&normalized).map_err(|e| e.to_string())? + "\n";
    atomic_write_file(&local_config_path(rt), &payload, true).map_err(|e| e.to_string())?;
    Ok(normalized)
}

fn extract_storage_device_from_directory_entry(dev: &Value) -> Option<FileHubStorageDeviceOption> {
    let device_id = dev.get("deviceId").and_then(|v| v.as_str())?.trim().to_string();
    if device_id.is_empty() {
        return None;
    }
    let daemon = dev.get("daemon");
    let apps = daemon
        .and_then(|d| d.get("apps"))
        .and_then(|a| a.as_array())?;
    let storage_app = apps.iter().find(|app| {
        let app_id = app.get("appId").and_then(|v| v.as_str()).unwrap_or("");
        let has_cap = app
            .get("capabilities")
            .and_then(|c| c.as_array())
            .is_some_and(|arr| {
                arr.iter()
                    .any(|v| v.as_str() == Some(FILE_HUB_STORAGE_CAPABILITY))
            });
        app_id == FILE_HUB_STORAGE_APP_ID || has_cap
    })?;
    let meta = storage_app.get("metadata").and_then(|v| v.as_object());
    let default_root = meta
        .and_then(|m| {
            m.get("defaultStorageRoot")
                .or_else(|| m.get("defaultRootPath"))
                .or_else(|| m.get("rootPath"))
        })
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())?
        .to_string();
    let label = meta
        .and_then(|m| m.get("label"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let device_name = dev
        .get("deviceName")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let display_name = label.or(device_name).unwrap_or(&device_id).to_string();
    let daemon_host_id = daemon
        .and_then(|d| d.get("hostId").or_else(|| d.get("daemonHostId")))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let storage_kind = meta
        .and_then(|m| m.get("storageKind"))
        .and_then(|v| v.as_str())
        .map(normalize_storage_kind)
        .unwrap_or_else(|| "nas".to_string());
    let share_dir_name = normalize_share_segment(
        meta.and_then(|m| m.get("shareSubdir").or_else(|| m.get("shareDirName")))
            .and_then(|v| v.as_str()),
    );
    let local_mount_path = meta
        .and_then(|m| m.get("mountHint").or_else(|| m.get("localMountPath")))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let connected = daemon
        .and_then(|d| d.get("presence"))
        .and_then(|p| p.get("connected"))
        .and_then(|v| v.as_bool());

    Some(FileHubStorageDeviceOption {
        device_id,
        daemon_host_id,
        display_name,
        storage_kind,
        default_root_path: default_root,
        share_dir_name,
        local_mount_path,
        connected,
        source: "daemon-registered".to_string(),
    })
}

fn local_storage_option(rt: &PublicV1Runtime) -> Option<FileHubStorageDeviceOption> {
    let storage = rt.local_storage.as_ref()?;
    Some(FileHubStorageDeviceOption {
        device_id: rt.device_id.clone(),
        daemon_host_id: Some(rt.daemon_host_id.clone()),
        display_name: storage
            .label
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| rt.device_id.clone()),
        storage_kind: normalize_storage_kind(&storage.storage_kind),
        default_root_path: storage.default_root_path.trim().to_string(),
        share_dir_name: normalize_share_segment(Some(&storage.share_subdir)),
        local_mount_path: storage.mount_hint.clone(),
        connected: Some(true),
        source: "daemon-registered".to_string(),
    })
}

fn merge_storage_devices(
    directory_devices: &[Value],
    cfg: &AccountFileHubConfig,
    local_opt: Option<FileHubStorageDeviceOption>,
) -> Vec<FileHubStorageDeviceOption> {
    let mut order: Vec<String> = Vec::new();
    let mut map: HashMap<String, FileHubStorageDeviceOption> = HashMap::new();
    let mut dir_presence: HashMap<String, (Option<String>, Option<bool>)> = HashMap::new();

    for dev in directory_devices {
        if let Some(id) = dev.get("deviceId").and_then(|v| v.as_str()).map(str::trim) {
            let host_id = dev
                .get("daemon")
                .and_then(|d| d.get("hostId").or_else(|| d.get("daemonHostId")))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let connected = dev
                .get("daemon")
                .and_then(|d| d.get("presence"))
                .and_then(|p| p.get("connected"))
                .and_then(|v| v.as_bool());
            dir_presence.insert(id.to_string(), (host_id, connected));
        }
        if let Some(extracted) = extract_storage_device_from_directory_entry(dev) {
            if !map.contains_key(&extracted.device_id) {
                order.push(extracted.device_id.clone());
            }
            map.insert(extracted.device_id.clone(), extracted);
        }
    }

    if let Some(local) = local_opt {
        if !map.contains_key(&local.device_id) {
            order.push(local.device_id.clone());
        }
        map.insert(local.device_id.clone(), local);
    }

    for configured in &cfg.registered_storage_devices {
        let existing = map.get(&configured.device_id).cloned();
        let dir_info = dir_presence.get(&configured.device_id);
        let merged = FileHubStorageDeviceOption {
            device_id: configured.device_id.clone(),
            daemon_host_id: configured
                .daemon_host_id
                .clone()
                .or_else(|| dir_info.and_then(|d| d.0.clone()))
                .or_else(|| existing.as_ref().and_then(|e| e.daemon_host_id.clone())),
            display_name: configured.display_name.clone(),
            storage_kind: configured.storage_kind.clone(),
            default_root_path: configured.default_root_path.clone(),
            share_dir_name: normalize_share_segment(Some(&configured.share_dir_name)),
            local_mount_path: configured
                .local_mount_path
                .clone()
                .or_else(|| existing.as_ref().and_then(|e| e.local_mount_path.clone())),
            connected: dir_info
                .and_then(|d| d.1)
                .or(configured.connected)
                .or_else(|| existing.as_ref().and_then(|e| e.connected)),
            source: if existing.is_some() {
                "daemon-registered".to_string()
            } else {
                configured.source.clone()
            },
        };
        if !map.contains_key(&merged.device_id) {
            order.push(merged.device_id.clone());
        }
        map.insert(merged.device_id.clone(), merged);
    }

    order.into_iter().filter_map(|id| map.remove(&id)).collect()
}

pub async fn load_merged_config(
    rt: &PublicV1Runtime,
) -> (AccountFileHubConfig, Vec<FileHubStorageDeviceOption>, Vec<Value>) {
    let mut cfg = read_local_config(rt);
    let logged_in = rt.inner.lock().unwrap().auth.logged_in;
    let mut dir_devices: Vec<Value> = Vec::new();

    if logged_in {
        if let Ok(remote_resp) = rt
            .relay_request_json(reqwest::Method::GET, "/api/file-hub/config", None)
            .await
        {
            let remote_val = remote_resp.get("config").unwrap_or(&remote_resp);
            if let Ok(remote_cfg) = serde_json::from_value::<AccountFileHubConfig>(remote_val.clone()) {
                let remote_cfg = normalize_config(remote_cfg);
                if config_has_data(&remote_cfg) {
                    let local_ts = parse_rfc3339_ms(&cfg.updated_at).unwrap_or(0);
                    let remote_ts = parse_rfc3339_ms(&remote_cfg.updated_at).unwrap_or(0);
                    if !config_has_data(&cfg) || remote_ts > local_ts {
                        if let Ok(saved) = write_local_config(rt, &remote_cfg) {
                            cfg = saved;
                        } else {
                            cfg = remote_cfg;
                        }
                    }
                }
            }
        }
        if let Ok(dir_resp) = rt.fetch_directory_from_relay(None).await {
            if let Some(arr) = dir_resp
                .get("directory")
                .and_then(|d| d.get("devices"))
                .or_else(|| dir_resp.get("devices"))
                .and_then(|d| d.as_array())
            {
                dir_devices = arr.clone();
            }
        }
    }

    let storage_devices = merge_storage_devices(&dir_devices, &cfg, local_storage_option(rt));
    (cfg, storage_devices, dir_devices)
}

pub async fn save_config(
    rt: &PublicV1Runtime,
    raw: Value,
) -> Result<(AccountFileHubConfig, bool), (StatusCode, Value)> {
    let mut parsed: AccountFileHubConfig = serde_json::from_value(raw).map_err(|e| {
        (
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "code": "invalid_file_hub_config", "message": e.to_string() }),
        )
    })?;
    parsed.schema_version = FILE_HUB_CONFIG_SCHEMA_VERSION;
    parsed.updated_at = now_iso();
    let mut saved = write_local_config(rt, &parsed).map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({ "ok": false, "code": "config_write_failed", "message": e }),
        )
    })?;

    let mut synced_to_relay = false;
    let logged_in = rt.inner.lock().unwrap().auth.logged_in;
    if logged_in {
        let payload = serde_json::to_value(&saved).unwrap_or_else(|_| json!({}));
        if let Ok(remote_resp) = rt
            .relay_request_json(reqwest::Method::PUT, "/api/file-hub/config", Some(payload))
            .await
        {
            synced_to_relay = true;
            if let Some(remote_cfg_val) = remote_resp.get("config") {
                if let Ok(remote_cfg) =
                    serde_json::from_value::<AccountFileHubConfig>(remote_cfg_val.clone())
                {
                    if let Ok(rewritten) = write_local_config(rt, &remote_cfg) {
                        saved = rewritten;
                    }
                }
            }
        }
    }

    Ok((saved, synced_to_relay))
}

fn match_storage_device<'a>(
    query: &str,
    devices: &'a [FileHubStorageDeviceOption],
) -> Option<&'a FileHubStorageDeviceOption> {
    let q = query.trim().to_ascii_lowercase();
    devices.iter().find(|d| {
        d.device_id.eq_ignore_ascii_case(&q)
            || d.daemon_host_id
                .as_deref()
                .is_some_and(|h| h.eq_ignore_ascii_case(&q))
            || d.display_name.to_ascii_lowercase().contains(&q)
    })
}

fn default_mount_hub_dir() -> Option<PathBuf> {
    let home = dirs::home_dir()?;
    Some(home.join("Mounts").join("t2s-nvme11").join(FILE_HUB_T2S_DIR_NAME))
}

fn is_mount_accessible(path: &Path) -> bool {
    if let Some(parent) = path.parent() {
        parent.is_dir()
    } else {
        path.is_dir()
    }
}

fn matches_local_device(rt: &PublicV1Runtime, query: &str) -> bool {
    let q = query.trim();
    q.eq_ignore_ascii_case(&rt.device_id) || q.eq_ignore_ascii_case(&rt.daemon_host_id)
}

pub async fn resolve_backend(
    rt: &PublicV1Runtime,
    requested_device_id: Option<&str>,
    local_only: bool,
) -> Result<ResolvedFileHubBackend, (StatusCode, Value)> {
    let (cfg, storage_devices, _) = load_merged_config(rt).await;
    let requested = requested_device_id
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let requested_dev = requested.and_then(|q| match_storage_device(q, &storage_devices));
    let default_dev = cfg
        .default_storage_device_id
        .as_deref()
        .and_then(|q| match_storage_device(q, &storage_devices));
    let candidate = requested_dev
        .or(default_dev)
        .or_else(|| storage_devices.first());

    let explicit_override = std::env::var("ZTERM_HUB_MOUNT_DIR")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let is_local_storage_node = rt.local_storage.as_ref().is_some_and(|_| match requested {
        Some(q) => matches_local_device(rt, q),
        None => {
            local_only
                || cfg
                    .default_storage_device_id
                    .as_deref()
                    .is_some_and(|d| matches_local_device(rt, d))
                || cfg.default_storage_device_id.is_none()
        }
    });

    let mut mount_candidates: Vec<PathBuf> = Vec::new();
    if let Some(m) = candidate.and_then(|d| d.local_mount_path.as_deref()) {
        mount_candidates.push(expand_home_path(m));
    }
    if let Some(m) = cfg.local_mount_root.as_deref() {
        mount_candidates.push(expand_home_path(m));
    }
    if let Some(def) = default_mount_hub_dir() {
        mount_candidates.push(def);
    }
    let accessible_mount = if explicit_override.is_none() {
        mount_candidates
            .into_iter()
            .find(|p| is_mount_accessible(p))
    } else {
        None
    };

    let share_dir_name = normalize_share_segment(
        candidate
            .map(|d| d.share_dir_name.as_str())
            .or(Some(cfg.share_dir_name.as_str())),
    );

    let mut remote_candidates: Vec<(String, String, Option<String>)> = Vec::new();
    let should_try_remote = !local_only
        && explicit_override.is_none()
        && !is_local_storage_node
        && accessible_mount.is_none();
    if should_try_remote {
        let target_id = requested
            .or_else(|| candidate.map(|c| c.device_id.as_str()))
            .or(cfg.default_storage_device_id.as_deref());
        let target_host_id = candidate.and_then(|c| c.daemon_host_id.as_deref());
        if let Some(tid) = target_id {
            if !matches_local_device(rt, tid) {
                remote_candidates = rt
                    .resolve_peer_endpoints_with_auth(tid, target_host_id)
                    .await;
            }
        }
    }

    let choice = select_file_hub_backend_choice(
        explicit_override.is_some(),
        is_local_storage_node,
        accessible_mount.is_some(),
        local_only,
        !remote_candidates.is_empty(),
    );

    match choice {
        FileHubBackendChoice::ExplicitMountOverride => {
            let root_dir = PathBuf::from(explicit_override.unwrap());
            Ok(ResolvedFileHubBackend::Local {
                kind: "explicit-mount-override",
                storage_device_id: candidate
                    .map(|d| d.device_id.clone())
                    .or(cfg.default_storage_device_id)
                    .unwrap_or_else(|| "local-mount".to_string()),
                storage_display_name: candidate
                    .map(|d| d.display_name.clone())
                    .unwrap_or_else(|| "Local Override Storage".to_string()),
                root_dir,
                share_dir_name,
            })
        }
        FileHubBackendChoice::LocalStorageNode => {
            let storage = rt.local_storage.as_ref().unwrap();
            let root_dir = expand_home_path(&storage.default_root_path);
            let local_share = normalize_share_segment(Some(&storage.share_subdir));
            Ok(ResolvedFileHubBackend::Local {
                kind: "local-storage-node",
                storage_device_id: rt.device_id.clone(),
                storage_display_name: storage
                    .label
                    .clone()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| rt.device_id.clone()),
                root_dir,
                share_dir_name: local_share,
            })
        }
        FileHubBackendChoice::LocalMount => {
            let root_dir = accessible_mount.unwrap();
            Ok(ResolvedFileHubBackend::Local {
                kind: "local-mount",
                storage_device_id: candidate
                    .map(|d| d.device_id.clone())
                    .or(cfg.default_storage_device_id)
                    .unwrap_or_else(|| "local-mount".to_string()),
                storage_display_name: candidate
                    .map(|d| d.display_name.clone())
                    .unwrap_or_else(|| "Local Mounted Storage".to_string()),
                root_dir,
                share_dir_name,
            })
        }
        FileHubBackendChoice::RemoteStoragePeer => {
            let dev_id = candidate
                .map(|d| d.device_id.clone())
                .or(requested.map(str::to_string))
                .or(cfg.default_storage_device_id)
                .unwrap_or_default();
            let display_name = candidate
                .map(|d| d.display_name.clone())
                .unwrap_or_else(|| dev_id.clone());
            let root_dir = candidate
                .map(|d| d.default_root_path.clone())
                .or(cfg.default_storage_root)
                .unwrap_or_default();
            Ok(ResolvedFileHubBackend::RemotePeer {
                storage_device_id: dev_id,
                storage_display_name: display_name,
                root_dir,
                share_dir_name,
                candidates: remote_candidates,
            })
        }
        FileHubBackendChoice::Unconfigured => Err((
            StatusCode::SERVICE_UNAVAILABLE,
            json!({
                "ok": false,
                "code": "file_hub_storage_unavailable",
                "message": "no accessible File Hub storage backend configured or reachable",
            }),
        )),
    }
}

fn read_manifest_local(root_dir: &Path) -> FileHubManifest {
    let path = root_dir.join(FILE_HUB_MANIFEST_NAME);
    std::fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<FileHubManifest>(&raw).ok())
        .filter(|m| m.schema_version == FILE_HUB_MANIFEST_SCHEMA)
        .unwrap_or_default()
}

fn write_manifest_local(root_dir: &Path, manifest: &FileHubManifest) -> Result<(), String> {
    let path = root_dir.join(FILE_HUB_MANIFEST_NAME);
    let payload = serde_json::to_string_pretty(manifest).map_err(|e| e.to_string())? + "\n";
    atomic_write_file(&path, &payload, false).map_err(|e| e.to_string())
}

async fn merge_manifest_with_share_entries(
    root_dir: &Path,
    share_dir_name: &str,
    storage_device_id: &str,
    storage_root: &str,
    manifest: &FileHubManifest,
    include_expired: bool,
) -> Vec<FileHubItem> {
    let now = now_ms();
    let mut items = if include_expired {
        manifest.items.clone()
    } else {
        prune_expired_items(&manifest.items, now)
    };
    let mut by_rel_path: HashSet<String> = items
        .iter()
        .filter_map(|i| i.hub_rel_path.clone())
        .collect();

    let share_segment = normalize_share_segment(Some(share_dir_name));
    let share_dir = root_dir.join(&share_segment);
    if let Ok(mut rd) = tokio::fs::read_dir(&share_dir).await {
        while let Ok(Some(entry)) = rd.next_entry().await {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.is_empty()
                || name.starts_with('.')
                || name == FILE_HUB_MANIFEST_NAME
            {
                continue;
            }
            let Ok(meta) = entry.metadata().await else {
                continue;
            };
            if !meta.is_file() {
                continue;
            }
            let rel_path = format!("{share_segment}/{name}");
            if by_rel_path.contains(&rel_path) {
                continue;
            }
            by_rel_path.insert(rel_path.clone());
            let mtime_ms = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(now);
            items.push(FileHubItem {
                item_id: format!("share:{name}"),
                file_name: name,
                bytes: meta.len(),
                sha256: String::new(),
                source_device: storage_device_id.to_string(),
                target_devices: vec!["*".to_string()],
                route: "t2s-shared-hub".to_string(),
                storage_kind: "t2s-hub".to_string(),
                storage_device_id: Some(storage_device_id.to_string()),
                storage_root: Some(storage_root.to_string()),
                hub_rel_path: Some(rel_path),
                remote_path: None,
                message: None,
                agent: None,
                source_app_id: None,
                target_app_id: None,
                content_type: None,
                metadata: None,
                created_at: ms_to_rfc3339(mtime_ms),
                expires_at: None,
            });
        }
    }

    items.sort_by(|a, b| {
        let tb = parse_rfc3339_ms(&b.created_at).unwrap_or(0);
        let ta = parse_rfc3339_ms(&a.created_at).unwrap_or(0);
        tb.cmp(&ta)
    });
    items
}

fn find_item<'a>(items: &'a [FileHubItem], query: &str) -> Option<&'a FileHubItem> {
    items
        .iter()
        .find(|i| i.item_id == query)
        .or_else(|| items.iter().find(|i| i.item_id.starts_with(query)))
        .or_else(|| items.iter().find(|i| i.file_name == query))
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

async fn compute_file_sha256(path: &Path) -> Result<String, String> {
    let mut file = tokio::fs::File::open(path)
        .await
        .map_err(|e| format!("open file for sha256 failed: {e}"))?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; STREAM_COPY_BUF_BYTES];
    loop {
        let n = file
            .read(&mut buf)
            .await
            .map_err(|e| format!("read file for sha256 failed: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

fn apply_peer_auth(
    req: reqwest::RequestBuilder,
    token: Option<&str>,
) -> reqwest::RequestBuilder {
    match token.filter(|s| !s.trim().is_empty()) {
        Some(tok) => req.bearer_auth(tok),
        None => req,
    }
}

fn item_event_payload(item: &FileHubItem) -> Value {
    let encoded_id: String =
        url::form_urlencoded::byte_serialize(item.item_id.as_bytes()).collect();
    json!({
        "item": item,
        "downloadPath": format!("/v1/file-hub/items/{encoded_id}/content"),
        "pullPath": format!("/v1/file-hub/items/{encoded_id}/pull"),
        "updatedAt": now_iso(),
    })
}

async fn notify_item_published(rt: &PublicV1Runtime, item: &FileHubItem) {
    let payload = item_event_payload(item);
    let local_sse_target = item
        .target_app_id
        .clone()
        .filter(|s| !s.trim().is_empty() && s.trim() != "*");
    rt.emit_sse(local_sse_target, "file_hub_item", payload.clone());

    let wants_all = item.target_devices.iter().any(|d| d == "*");
    let target_app = item
        .target_app_id
        .clone()
        .filter(|s| !s.trim().is_empty() && s.trim() != "*")
        .unwrap_or_else(|| DEFAULT_APP_ID.to_string());
    let source_app = item
        .source_app_id
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| DEFAULT_APP_ID.to_string());

    let mut targets: Vec<(String, String)> = Vec::new();
    if wants_all {
        if let Ok(dir) = rt.fetch_directory_from_relay(None).await {
            if let Some(devices) = dir
                .get("directory")
                .and_then(|d| d.get("devices"))
                .or_else(|| dir.get("devices"))
                .and_then(|d| d.as_array())
            {
                for dev in devices {
                    let dev_id = dev.get("deviceId").and_then(|v| v.as_str()).unwrap_or("");
                    let connected = dev
                        .get("daemon")
                        .and_then(|d| d.get("presence"))
                        .and_then(|p| p.get("connected"))
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false);
                    if !dev_id.is_empty() && connected && !matches_local_device(rt, dev_id) {
                        targets.push((dev_id.to_string(), "fail_fast".to_string()));
                    }
                }
            }
        }
    } else {
        for dev_id in &item.target_devices {
            if !dev_id.trim().is_empty() && !matches_local_device(rt, dev_id) {
                targets.push((dev_id.clone(), "durable_queue".to_string()));
            }
        }
    }

    if targets.is_empty() {
        return;
    }

    let futures = targets.into_iter().map(|(target_dev, delivery_mode)| {
        let rt_ref = rt;
        let payload_clone = payload.clone();
        let target_app_clone = target_app.clone();
        let source_app_clone = source_app.clone();
        let item_id_clone = item.item_id.clone();
        async move {
            let now = now_ms();
            let msg_id = uuid::Uuid::new_v4().to_string();
            let rec = MessageRecord {
                message_id: msg_id,
                direction: "outbound".to_string(),
                status: "pending".to_string(),
                stage: "sending".to_string(),
                route_kind: None,
                queued: false,
                acked: false,
                consumed: false,
                target_device_id: Some(target_dev),
                target_daemon_host_id: None,
                sender_device_id: Some(rt_ref.device_id.clone()),
                sender_daemon_host_id: Some(rt_ref.daemon_host_id.clone()),
                envelope: EnvelopeRecord {
                    source_app_id: source_app_clone,
                    target_app_id: target_app_clone,
                    topic: Some(FILE_HUB_ITEM_TOPIC.to_string()),
                    content_type: "application/json".to_string(),
                    body: payload_clone,
                    correlation_id: Some(item_id_clone),
                    delivery_mode,
                    ttl_ms: Some(60_000),
                },
                created_at_ms: now,
                expires_at_ms: Some(now + 60_000),
                updated_at: now_iso(),
            };
            let _ = tokio::time::timeout(
                Duration::from_secs(NOTIFY_TIMEOUT_SECS),
                rt_ref.deliver_to_peer(&rec, None),
            )
            .await;
        }
    });
    join_all(futures).await;
}

// --- HTTP Request Query/Body DTOs ---

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileHubListQuery {
    pub token: Option<String>,
    pub device: Option<String>,
    pub target_app_id: Option<String>,
    pub source_app_id: Option<String>,
    pub include_expired: Option<String>,
    pub local_only: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileHubItemQuery {
    pub token: Option<String>,
    pub device: Option<String>,
    pub local_only: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileHubUploadQuery {
    pub token: Option<String>,
    pub device: Option<String>,
    pub file_name: Option<String>,
    pub upload_id: Option<String>,
    pub offset: Option<u64>,
    pub total_bytes: Option<u64>,
    pub is_final: Option<String>,
    pub target_devices: Option<String>,
    pub to: Option<String>,
    pub source_app_id: Option<String>,
    pub target_app_id: Option<String>,
    pub content_type: Option<String>,
    pub message: Option<String>,
    pub agent: Option<String>,
    pub ttl: Option<String>,
    pub ttl_ms: Option<u64>,
    pub notify: Option<String>,
    pub local_only: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JsonUploadBody {
    file_path: Option<String>,
    content_base64: Option<String>,
    file_name: Option<String>,
    device: Option<String>,
    target_devices: Option<Vec<String>>,
    source_app_id: Option<String>,
    target_app_id: Option<String>,
    content_type: Option<String>,
    message: Option<String>,
    agent: Option<String>,
    metadata: Option<Value>,
    ttl: Option<String>,
    ttl_ms: Option<u64>,
    notify: Option<bool>,
    local_only: Option<bool>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileHubPullBody {
    pub out_dir: Option<String>,
    pub out_path: Option<String>,
    pub verify_sha256: Option<bool>,
    pub device: Option<String>,
}

fn json_error(status: StatusCode, code: &str, message: impl Into<String>) -> Response {
    (
        status,
        Json(json!({ "ok": false, "code": code, "message": message.into() })),
    )
        .into_response()
}

struct MpscByteStream {
    rx: tokio::sync::mpsc::Receiver<Result<bytes::Bytes, std::io::Error>>,
}

impl futures_util::Stream for MpscByteStream {
    type Item = Result<bytes::Bytes, std::io::Error>;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        self.rx.poll_recv(cx)
    }
}

fn append_query_param(url: &mut url::Url, key: &str, val: Option<&str>) {
    if let Some(v) = val.filter(|s| !s.trim().is_empty()) {
        url.query_pairs_mut().append_pair(key, v);
    }
}

// --- Public HTTP Handlers (called from public_v1_http.rs) ---

pub async fn handle_config_get(rt: &PublicV1Runtime, device: Option<&str>) -> Response {
    let (cfg, storage_devices, _) = load_merged_config(rt).await;
    let active_backend = resolve_backend(rt, device, false)
        .await
        .ok()
        .map(|b| b.summary_json());
    Json(json!({
        "ok": true,
        "config": cfg,
        "storageDevices": storage_devices,
        "activeBackend": active_backend,
    }))
    .into_response()
}

pub async fn handle_config_put(rt: &PublicV1Runtime, body: Value) -> Response {
    match save_config(rt, body).await {
        Ok((cfg, synced_to_relay)) => Json(json!({
            "ok": true,
            "syncedToRelay": synced_to_relay,
            "config": cfg,
        }))
        .into_response(),
        Err((status, payload)) => (status, Json(payload)).into_response(),
    }
}

pub async fn handle_items_list(rt: &PublicV1Runtime, q: FileHubListQuery) -> Response {
    let local_only = parse_bool_flag(q.local_only.as_deref(), false);
    let include_expired = parse_bool_flag(q.include_expired.as_deref(), false);
    let backend = match resolve_backend(rt, q.device.as_deref(), local_only).await {
        Ok(b) => b,
        Err((status, payload)) => return (status, Json(payload)).into_response(),
    };

    match backend {
        ResolvedFileHubBackend::Local {
            kind,
            storage_device_id,
            storage_display_name,
            root_dir,
            share_dir_name,
        } => {
            let manifest = read_manifest_local(&root_dir);
            let mut items = merge_manifest_with_share_entries(
                &root_dir,
                &share_dir_name,
                &storage_device_id,
                &root_dir.display().to_string(),
                &manifest,
                include_expired,
            )
            .await;

            if let Some(target_app) = q.target_app_id.as_deref().filter(|s| !s.trim().is_empty()) {
                items.retain(|i| {
                    i.target_app_id
                        .as_deref()
                        .is_none_or(|t| t == "*" || t == target_app)
                });
            }
            if let Some(source_app) = q.source_app_id.as_deref().filter(|s| !s.trim().is_empty()) {
                items.retain(|i| i.source_app_id.as_deref() == Some(source_app));
            }

            Json(json!({
                "ok": true,
                "backend": kind,
                "storage": {
                    "deviceId": storage_device_id,
                    "displayName": storage_display_name,
                    "rootDir": root_dir.display().to_string(),
                    "shareDirName": share_dir_name,
                },
                "manifest": {
                    "schemaVersion": FILE_HUB_MANIFEST_SCHEMA,
                    "updatedAt": manifest.updated_at,
                    "items": items,
                },
                "items": items,
            }))
            .into_response()
        }
        ResolvedFileHubBackend::RemotePeer { candidates, .. } => {
            let mut last_err = String::from("no reachable peer candidate");
            for (_, base_url, auth_token) in &candidates {
                let Ok(mut url) = url::Url::parse(&format!(
                    "{}/v1/file-hub/items",
                    base_url.trim_end_matches('/')
                )) else {
                    last_err = format!("invalid peer base URL: {base_url}");
                    continue;
                };
                url.query_pairs_mut().append_pair("localOnly", "1");
                append_query_param(&mut url, "targetAppId", q.target_app_id.as_deref());
                append_query_param(&mut url, "sourceAppId", q.source_app_id.as_deref());
                append_query_param(&mut url, "includeExpired", q.include_expired.as_deref());
                let req = apply_peer_auth(rt.http_client.get(url), auth_token.as_deref());
                match req.send().await {
                    Ok(resp) => {
                        let status = StatusCode::from_u16(resp.status().as_u16())
                            .unwrap_or(StatusCode::BAD_GATEWAY);
                        let parsed = resp.json::<Value>().await.unwrap_or_else(|_| json!({}));
                        return (status, Json(parsed)).into_response();
                    }
                    Err(e) => {
                        last_err = e.to_string();
                    }
                }
            }
            json_error(StatusCode::BAD_GATEWAY, "peer_unreachable", last_err)
        }
    }
}

pub async fn handle_item_get(
    rt: &PublicV1Runtime,
    item_id: &str,
    q: FileHubItemQuery,
) -> Response {
    let local_only = parse_bool_flag(q.local_only.as_deref(), false);
    let backend = match resolve_backend(rt, q.device.as_deref(), local_only).await {
        Ok(b) => b,
        Err((status, payload)) => return (status, Json(payload)).into_response(),
    };

    match backend {
        ResolvedFileHubBackend::Local {
            storage_device_id,
            root_dir,
            share_dir_name,
            ..
        } => {
            let manifest = read_manifest_local(&root_dir);
            let items = merge_manifest_with_share_entries(
                &root_dir,
                &share_dir_name,
                &storage_device_id,
                &root_dir.display().to_string(),
                &manifest,
                false,
            )
            .await;
            let Some(item) = find_item(&items, item_id) else {
                return json_error(StatusCode::NOT_FOUND, "not_found", "file hub item not found");
            };
            Json(json!({ "ok": true, "item": item })).into_response()
        }
        ResolvedFileHubBackend::RemotePeer { candidates, .. } => {
            let encoded: String = url::form_urlencoded::byte_serialize(item_id.as_bytes()).collect();
            let mut last_err = String::from("no reachable peer candidate");
            for (_, base_url, auth_token) in &candidates {
                let url = format!(
                    "{}/v1/file-hub/items/{encoded}?localOnly=1",
                    base_url.trim_end_matches('/')
                );
                let req = apply_peer_auth(rt.http_client.get(url), auth_token.as_deref());
                match req.send().await {
                    Ok(resp) => {
                        let status = StatusCode::from_u16(resp.status().as_u16())
                            .unwrap_or(StatusCode::BAD_GATEWAY);
                        let parsed = resp.json::<Value>().await.unwrap_or_else(|_| json!({}));
                        return (status, Json(parsed)).into_response();
                    }
                    Err(e) => {
                        last_err = e.to_string();
                    }
                }
            }
            json_error(StatusCode::BAD_GATEWAY, "peer_unreachable", last_err)
        }
    }
}

#[allow(clippy::too_many_arguments)]
struct UploadMeta {
    file_name: String,
    device: Option<String>,
    target_devices: Vec<String>,
    source_app_id: Option<String>,
    target_app_id: Option<String>,
    content_type: Option<String>,
    message: Option<String>,
    agent: Option<String>,
    metadata: Option<Value>,
    ttl_ms: Option<u64>,
    notify: bool,
    local_only: bool,
}

async fn finalize_local_upload(
    rt: &PublicV1Runtime,
    part_path: &Path,
    bytes: u64,
    sha256: String,
    meta: UploadMeta,
    storage_device_id: String,
    storage_display_name: String,
    root_dir: PathBuf,
    share_dir_name: String,
    backend_kind: &'static str,
) -> Response {
    let now = now_ms();
    let item_id = format!("hub-{:x}-{}", now, &uuid::Uuid::new_v4().simple().to_string()[..8]);

    let _guard = rt.file_hub_manifest_lock.lock().await;
    let existing = read_manifest_local(&root_dir);
    let plan = {
        file_hub_publish_pipeline().run(
            &DEFAULT_FILE_HUB_PUBLISH_POLICY,
            FileHubPublishRequest {
                item_id: item_id.clone(),
                raw_file_name: meta.file_name,
                bytes,
                sha256,
                source_device: rt.device_id.clone(),
                target_devices: meta.target_devices,
                storage_device_id: storage_device_id.clone(),
                storage_root: root_dir.display().to_string(),
                share_dir_name: share_dir_name.clone(),
                has_storage_backend: true,
                message: meta.message,
                agent: meta.agent,
                source_app_id: meta.source_app_id,
                target_app_id: meta.target_app_id,
                content_type: meta.content_type,
                metadata: meta.metadata,
                ttl_ms: meta.ttl_ms,
                now_ms: now,
                existing_manifest: existing,
            },
        )
    };
    let plan = match plan {
        Ok(p) => p,
        Err(err) => {
            let _ = tokio::fs::remove_file(part_path).await;
            return json_error(StatusCode::BAD_REQUEST, "file_hub_publish_rejected", err);
        }
    };

    let rel_path = plan.item.hub_rel_path.clone().unwrap_or_default();
    let final_path = match resolve_safe_rel_path(&root_dir, &rel_path) {
        Ok(p) => p,
        Err(err) => {
            let _ = tokio::fs::remove_file(part_path).await;
            return json_error(StatusCode::BAD_REQUEST, "invalid_path", err);
        }
    };
    if let Some(parent) = final_path.parent() {
        if let Err(err) = tokio::fs::create_dir_all(parent).await {
            let _ = tokio::fs::remove_file(part_path).await;
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "mkdir_failed",
                format!("failed to create share dir: {err}"),
            );
        }
    }

    if let Err(rename_err) = tokio::fs::rename(part_path, &final_path).await {
        if let Err(copy_err) = tokio::fs::copy(part_path, &final_path).await {
            let _ = tokio::fs::remove_file(part_path).await;
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "finalize_failed",
                format!("move upload failed: {rename_err}; copy failed: {copy_err}"),
            );
        }
        let _ = tokio::fs::remove_file(part_path).await;
    }

    if let Err(err) = write_manifest_local(&root_dir, &plan.manifest) {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "manifest_write_failed",
            err,
        );
    }
    drop(_guard);

    if meta.notify && !meta.local_only {
        notify_item_published(rt, &plan.item).await;
    }

    let encoded_id: String =
        url::form_urlencoded::byte_serialize(plan.item.item_id.as_bytes()).collect();
    Json(json!({
        "ok": true,
        "complete": true,
        "backend": backend_kind,
        "storage": {
            "deviceId": storage_device_id,
            "displayName": storage_display_name,
            "rootDir": root_dir.display().to_string(),
            "shareDirName": share_dir_name,
        },
        "item": plan.item,
        "downloadPath": format!("/v1/file-hub/items/{encoded_id}/content"),
        "pullPath": format!("/v1/file-hub/items/{encoded_id}/pull"),
    }))
    .into_response()
}

async fn proxy_upload_to_remote(
    rt: &PublicV1Runtime,
    part_path: &Path,
    bytes: u64,
    meta: &UploadMeta,
    candidates: &[(String, String, Option<String>)],
) -> Response {
    let mut last_err = String::from("no reachable peer candidate");
    let mut response_opt: Option<reqwest::Response> = None;

    for (_, base_url, auth_token) in candidates {
        let build_url = |upload_id: Option<&str>, offset: Option<u64>, is_final: Option<bool>| {
            let Ok(mut url) = url::Url::parse(&format!(
                "{}/v1/file-hub/items",
                base_url.trim_end_matches('/')
            )) else {
                return Err("invalid peer base URL".to_string());
            };
            url.query_pairs_mut().append_pair("localOnly", "1");
            url.query_pairs_mut().append_pair("fileName", &meta.file_name);
            url.query_pairs_mut()
                .append_pair("targetDevices", &meta.target_devices.join(","));
            append_query_param(&mut url, "sourceAppId", meta.source_app_id.as_deref());
            append_query_param(&mut url, "targetAppId", meta.target_app_id.as_deref());
            append_query_param(&mut url, "contentType", meta.content_type.as_deref());
            append_query_param(&mut url, "message", meta.message.as_deref());
            append_query_param(&mut url, "agent", meta.agent.as_deref());
            if let Some(ttl) = meta.ttl_ms {
                url.query_pairs_mut().append_pair("ttlMs", &ttl.to_string());
            } else {
                url.query_pairs_mut().append_pair("ttl", "0");
            }
            url.query_pairs_mut().append_pair("notify", "0");
            if let Some(uid) = upload_id {
                url.query_pairs_mut().append_pair("uploadId", uid);
            }
            if let Some(off) = offset {
                url.query_pairs_mut().append_pair("offset", &off.to_string());
                url.query_pairs_mut()
                    .append_pair("totalBytes", &bytes.to_string());
            }
            if let Some(fin) = is_final {
                url.query_pairs_mut()
                    .append_pair("isFinal", if fin { "1" } else { "0" });
            }
            Ok(url)
        };

        let result = if bytes <= REMOTE_SINGLE_UPLOAD_THRESHOLD {
            let data = match tokio::fs::read(part_path).await {
                Ok(d) => d,
                Err(e) => {
                    let _ = tokio::fs::remove_file(part_path).await;
                    return json_error(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "read_staging_failed",
                        e.to_string(),
                    );
                }
            };
            let url = match build_url(None, None, None) {
                Ok(u) => u,
                Err(e) => {
                    last_err = e;
                    continue;
                }
            };
            let req = apply_peer_auth(
                rt.http_client
                    .post(url)
                    .header(header::CONTENT_TYPE, "application/octet-stream")
                    .body(data),
                auth_token.as_deref(),
            );
            req.send().await
        } else {
            let upload_id = format!("fh-proxy-{}", uuid::Uuid::new_v4());
            let mut file = match tokio::fs::File::open(part_path).await {
                Ok(f) => f,
                Err(e) => {
                    let _ = tokio::fs::remove_file(part_path).await;
                    return json_error(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "read_staging_failed",
                        e.to_string(),
                    );
                }
            };
            let mut offset: u64 = 0;
            let mut buf = bytes::BytesMut::with_capacity(REMOTE_UPLOAD_CHUNK_BYTES);
            let chunk_res = loop {
                if buf.capacity() < REMOTE_UPLOAD_CHUNK_BYTES {
                    buf.reserve(REMOTE_UPLOAD_CHUNK_BYTES);
                }
                let n = match (&mut file)
                    .take(REMOTE_UPLOAD_CHUNK_BYTES as u64)
                    .read_buf(&mut buf)
                    .await
                {
                    Ok(n) => n,
                    Err(e) => {
                        let _ = tokio::fs::remove_file(part_path).await;
                        return json_error(
                            StatusCode::INTERNAL_SERVER_ERROR,
                            "read_staging_failed",
                            e.to_string(),
                        );
                    }
                };
                let is_final = n == 0 || offset + (n as u64) >= bytes;
                let url = match build_url(Some(&upload_id), Some(offset), Some(is_final)) {
                    Ok(u) => u,
                    Err(e) => break Err(e),
                };
                let chunk = buf.split().freeze();
                let req = apply_peer_auth(
                    rt.http_client
                        .post(url)
                        .header(header::CONTENT_TYPE, "application/octet-stream")
                        .body(chunk),
                    auth_token.as_deref(),
                );
                match req.send().await {
                    Ok(resp) => {
                        if !resp.status().is_success() || is_final {
                            break Ok(Ok(resp));
                        }
                        offset += n as u64;
                    }
                    Err(e) => break Ok(Err(e)),
                }
            };
            match chunk_res {
                Ok(r) => r,
                Err(url_err) => {
                    last_err = url_err;
                    continue;
                }
            }
        };

        match result {
            Ok(resp) => {
                response_opt = Some(resp);
                break;
            }
            Err(e) => {
                last_err = e.to_string();
            }
        }
    }

    let _ = tokio::fs::remove_file(part_path).await;

    let Some(resp) = response_opt else {
        return json_error(StatusCode::BAD_GATEWAY, "peer_unreachable", last_err);
    };
    let status =
        StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let parsed = resp.json::<Value>().await.unwrap_or_else(|_| json!({}));
    if status.is_success() && meta.notify && !meta.local_only {
        if let Some(item_val) = parsed.get("item") {
            if let Ok(item) = serde_json::from_value::<FileHubItem>(item_val.clone()) {
                notify_item_published(rt, &item).await;
            }
        }
    }
    (status, Json(parsed)).into_response()
}

pub async fn handle_items_upload(
    rt: &PublicV1Runtime,
    headers: HeaderMap,
    q: FileHubUploadQuery,
    body: Body,
) -> Response {
    let content_type_hdr = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    let is_json = content_type_hdr.contains("application/json");
    let is_chunked = q.offset.is_some();

    let staging_dir = partial_dir(rt);
    if let Err(err) = tokio::fs::create_dir_all(&staging_dir).await {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "staging_dir_failed",
            err.to_string(),
        );
    }

    if is_json {
        let raw_bytes = match axum::body::to_bytes(body, MAX_JSON_UPLOAD_BYTES).await {
            Ok(b) => b,
            Err(e) => {
                return json_error(
                    StatusCode::BAD_REQUEST,
                    "invalid_json_body",
                    format!("failed to read JSON body: {e}"),
                )
            }
        };
        let payload: JsonUploadBody = match serde_json::from_slice(&raw_bytes) {
            Ok(p) => p,
            Err(e) => {
                return json_error(StatusCode::BAD_REQUEST, "invalid_json_body", e.to_string())
            }
        };

        let has_file_path = payload
            .file_path
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty());
        let has_base64 = payload
            .content_base64
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty());
        let mode = select_file_hub_upload_mode(true, has_file_path, has_base64, false);

        let ttl_ms = match parse_ttl_ms_param(
            payload.ttl.as_deref().or(q.ttl.as_deref()),
            payload.ttl_ms.or(q.ttl_ms),
        ) {
            Ok(t) => t,
            Err(e) => return json_error(StatusCode::BAD_REQUEST, "invalid_ttl", e),
        };

        let local_only = payload
            .local_only
            .unwrap_or_else(|| parse_bool_flag(q.local_only.as_deref(), false));
        let notify = payload
            .notify
            .unwrap_or_else(|| parse_bool_flag(q.notify.as_deref(), true));
        let device = payload.device.or(q.device);
        let backend = match resolve_backend(rt, device.as_deref(), local_only).await {
            Ok(b) => b,
            Err((status, err_payload)) => return (status, Json(err_payload)).into_response(),
        };

        let part_path = staging_dir.join(format!("json-{}.part", uuid::Uuid::new_v4()));
        let (file_name, bytes, sha256) = match mode {
            FileHubUploadMode::LocalPathCopy => {
                let src_path = expand_home_path(payload.file_path.as_deref().unwrap());
                let meta_fs = match tokio::fs::metadata(&src_path).await {
                    Ok(m) if m.is_file() => m,
                    Ok(_) => {
                        return json_error(
                            StatusCode::BAD_REQUEST,
                            "not_a_file",
                            "filePath must refer to a regular file",
                        )
                    }
                    Err(_) => {
                        return json_error(
                            StatusCode::NOT_FOUND,
                            "file_not_found",
                            format!("file not found: {}", src_path.display()),
                        )
                    }
                };
                let derived_name = payload
                    .file_name
                    .or(q.file_name)
                    .or_else(|| {
                        src_path
                            .file_name()
                            .map(|s| s.to_string_lossy().to_string())
                    })
                    .unwrap_or_else(|| "upload.bin".to_string());

                let mut src = match tokio::fs::File::open(&src_path).await {
                    Ok(f) => f,
                    Err(e) => {
                        return json_error(
                            StatusCode::INTERNAL_SERVER_ERROR,
                            "open_source_failed",
                            e.to_string(),
                        )
                    }
                };
                let mut dst = match tokio::fs::File::create(&part_path).await {
                    Ok(f) => f,
                    Err(e) => {
                        return json_error(
                            StatusCode::INTERNAL_SERVER_ERROR,
                            "staging_open_failed",
                            e.to_string(),
                        )
                    }
                };
                let mut hasher = Sha256::new();
                let mut buf = vec![0u8; STREAM_COPY_BUF_BYTES];
                let mut total = 0u64;
                loop {
                    let n = match src.read(&mut buf).await {
                        Ok(n) => n,
                        Err(e) => {
                            let _ = tokio::fs::remove_file(&part_path).await;
                            return json_error(
                                StatusCode::INTERNAL_SERVER_ERROR,
                                "read_source_failed",
                                e.to_string(),
                            );
                        }
                    };
                    if n == 0 {
                        break;
                    }
                    hasher.update(&buf[..n]);
                    if let Err(e) = dst.write_all(&buf[..n]).await {
                        let _ = tokio::fs::remove_file(&part_path).await;
                        return json_error(
                            StatusCode::INTERNAL_SERVER_ERROR,
                            "staging_write_failed",
                            e.to_string(),
                        );
                    }
                    total += n as u64;
                }
                let _ = dst.flush().await;
                (
                    derived_name,
                    if total > 0 { total } else { meta_fs.len() },
                    format!("{:x}", hasher.finalize()),
                )
            }
            FileHubUploadMode::InlineBase64 => {
                let raw_b64 = payload.content_base64.as_deref().unwrap().trim();
                let decoded = match base64::engine::general_purpose::STANDARD.decode(raw_b64) {
                    Ok(b) => b,
                    Err(e) => {
                        return json_error(
                            StatusCode::BAD_REQUEST,
                            "invalid_base64",
                            format!("invalid contentBase64: {e}"),
                        )
                    }
                };
                let sha = sha256_hex(&decoded);
                let len = decoded.len() as u64;
                if let Err(e) = tokio::fs::write(&part_path, &decoded).await {
                    return json_error(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "staging_write_failed",
                        e.to_string(),
                    );
                }
                let name = payload
                    .file_name
                    .or(q.file_name)
                    .unwrap_or_else(|| "upload.bin".to_string());
                (name, len, sha)
            }
            _ => {
                return json_error(
                    StatusCode::BAD_REQUEST,
                    "missing_payload",
                    "JSON upload requires filePath or contentBase64",
                )
            }
        };

        let target_devices = payload
            .target_devices
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| {
                parse_targets_csv(q.target_devices.as_deref().or(q.to.as_deref()))
            });
        let upload_meta = UploadMeta {
            file_name,
            device,
            target_devices,
            source_app_id: payload.source_app_id.or(q.source_app_id),
            target_app_id: payload.target_app_id.or(q.target_app_id),
            content_type: payload.content_type.or(q.content_type),
            message: payload.message.or(q.message),
            agent: payload.agent.or(q.agent),
            metadata: payload.metadata,
            ttl_ms,
            notify,
            local_only,
        };

        return match backend {
            ResolvedFileHubBackend::Local {
                kind,
                storage_device_id,
                storage_display_name,
                root_dir,
                share_dir_name,
            } => {
                finalize_local_upload(
                    rt,
                    &part_path,
                    bytes,
                    sha256,
                    upload_meta,
                    storage_device_id,
                    storage_display_name,
                    root_dir,
                    share_dir_name,
                    kind,
                )
                .await
            }
            ResolvedFileHubBackend::RemotePeer { candidates, .. } => {
                proxy_upload_to_remote(rt, &part_path, bytes, &upload_meta, &candidates)
                    .await
            }
        };
    }

    // Raw binary streaming upload (single-shot or chunked)
    let _mode = select_file_hub_upload_mode(false, false, false, is_chunked);
    let ttl_ms = match parse_ttl_ms_param(q.ttl.as_deref(), q.ttl_ms) {
        Ok(t) => t,
        Err(e) => return json_error(StatusCode::BAD_REQUEST, "invalid_ttl", e),
    };
    let local_only = parse_bool_flag(q.local_only.as_deref(), false);
    let notify = parse_bool_flag(q.notify.as_deref(), true);
    let upload_id = q
        .upload_id
        .clone()
        .or_else(|| {
            headers
                .get("x-upload-id")
                .and_then(|v| v.to_str().ok())
                .map(str::to_string)
        })
        .unwrap_or_else(|| format!("fh-{}", uuid::Uuid::new_v4()));
    let safe_id = sanitize_upload_id(&upload_id);
    let part_path = staging_dir.join(format!("{safe_id}.part"));

    let current_len = tokio::fs::metadata(&part_path)
        .await
        .map(|m| m.len())
        .unwrap_or(0);
    let offset = q.offset.unwrap_or(0);
    if is_chunked && offset > current_len {
        return (
            StatusCode::CONFLICT,
            Json(json!({
                "ok": false,
                "code": "offset_ahead",
                "message": "upload offset ahead of persisted bytes",
                "uploadId": upload_id,
                "receivedBytes": current_len,
            })),
        )
            .into_response();
    }

    let mut file = match tokio::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(!is_chunked)
        .open(&part_path)
        .await
    {
        Ok(f) => f,
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "staging_open_failed",
                e.to_string(),
            )
        }
    };
    if is_chunked {
        if let Err(e) = file.seek(SeekFrom::Start(offset)).await {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "staging_seek_failed",
                e.to_string(),
            );
        }
    }

    let mut hasher = (!is_chunked).then(Sha256::new);
    let mut written: u64 = 0;
    let mut stream = body.into_data_stream();
    while let Some(chunk_res) = stream.next().await {
        match chunk_res {
            Ok(bytes) => {
                if !bytes.is_empty() {
                    if let Some(ref mut h) = hasher {
                        h.update(&bytes);
                    }
                    if let Err(e) = file.write_all(&bytes).await {
                        return json_error(
                            StatusCode::INTERNAL_SERVER_ERROR,
                            "staging_write_failed",
                            e.to_string(),
                        );
                    }
                    written += bytes.len() as u64;
                }
            }
            Err(e) => {
                let _ = file.flush().await;
                return (
                    StatusCode::BAD_REQUEST,
                    Json(json!({
                        "ok": false,
                        "code": "stream_interrupted",
                        "message": e.to_string(),
                        "uploadId": upload_id,
                        "receivedBytes": current_len.max(offset + written),
                    })),
                )
                    .into_response();
            }
        }
    }
    if let Err(e) = file.flush().await {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "staging_flush_failed",
            e.to_string(),
        );
    }

    let new_len = if is_chunked {
        current_len.max(offset + written)
    } else {
        written
    };
    let explicit_final = q
        .is_final
        .as_deref()
        .map(|v| v == "1" || v.eq_ignore_ascii_case("true"));
    let is_complete = match explicit_final {
        Some(flag) => flag,
        None => match q.total_bytes {
            Some(total) if is_chunked => new_len >= total,
            _ => true,
        },
    };
    if !is_complete {
        return Json(json!({
            "ok": true,
            "uploadId": upload_id,
            "receivedBytes": new_len,
            "complete": false,
        }))
        .into_response();
    }
    if let Some(total) = q.total_bytes {
        if new_len > total {
            let _ = file.set_len(total).await;
        }
    }
    drop(file);

    let final_bytes = tokio::fs::metadata(&part_path)
        .await
        .map(|m| m.len())
        .unwrap_or(new_len);
    let sha256 = match hasher {
        Some(h) => format!("{:x}", h.finalize()),
        None => match compute_file_sha256(&part_path).await {
            Ok(s) => s,
            Err(e) => {
                let _ = tokio::fs::remove_file(&part_path).await;
                return json_error(StatusCode::INTERNAL_SERVER_ERROR, "sha256_failed", e);
            }
        },
    };

    let header_file_name = headers
        .get("x-file-name")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let file_name = q
        .file_name
        .or(header_file_name)
        .unwrap_or_else(|| "upload.bin".to_string());
    let content_type = q.content_type.or_else(|| {
        headers
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .filter(|s| !s.trim().is_empty())
            .map(str::to_string)
    });
    let upload_meta = UploadMeta {
        file_name,
        device: q.device.clone(),
        target_devices: parse_targets_csv(q.target_devices.as_deref().or(q.to.as_deref())),
        source_app_id: q.source_app_id,
        target_app_id: q.target_app_id,
        content_type,
        message: q.message,
        agent: q.agent,
        metadata: None,
        ttl_ms,
        notify,
        local_only,
    };

    let backend = match resolve_backend(rt, upload_meta.device.as_deref(), local_only).await {
        Ok(b) => b,
        Err((status, err_payload)) => {
            let _ = tokio::fs::remove_file(&part_path).await;
            return (status, Json(err_payload)).into_response();
        }
    };

    match backend {
        ResolvedFileHubBackend::Local {
            kind,
            storage_device_id,
            storage_display_name,
            root_dir,
            share_dir_name,
        } => {
            finalize_local_upload(
                rt,
                &part_path,
                final_bytes,
                sha256,
                upload_meta,
                storage_device_id,
                storage_display_name,
                root_dir,
                share_dir_name,
                kind,
            )
            .await
        }
        ResolvedFileHubBackend::RemotePeer { candidates, .. } => {
            proxy_upload_to_remote(rt, &part_path, final_bytes, &upload_meta, &candidates)
                .await
        }
    }
}

pub async fn handle_item_content(
    rt: &PublicV1Runtime,
    headers: HeaderMap,
    item_id: &str,
    q: FileHubItemQuery,
    head_only: bool,
) -> Response {
    let local_only = parse_bool_flag(q.local_only.as_deref(), false);
    let backend = match resolve_backend(rt, q.device.as_deref(), local_only).await {
        Ok(b) => b,
        Err((status, payload)) => return (status, Json(payload)).into_response(),
    };

    match backend {
        ResolvedFileHubBackend::Local {
            storage_device_id,
            root_dir,
            share_dir_name,
            ..
        } => {
            let manifest = read_manifest_local(&root_dir);
            let items = merge_manifest_with_share_entries(
                &root_dir,
                &share_dir_name,
                &storage_device_id,
                &root_dir.display().to_string(),
                &manifest,
                false,
            )
            .await;
            let Some(item) = find_item(&items, item_id) else {
                return json_error(StatusCode::NOT_FOUND, "not_found", "file hub item not found");
            };
            let Some(rel_path) = item.hub_rel_path.as_deref() else {
                return json_error(
                    StatusCode::NOT_FOUND,
                    "missing_content",
                    "item has no hub content path",
                );
            };
            let full_path = match resolve_safe_rel_path(&root_dir, rel_path) {
                Ok(p) => p,
                Err(e) => return json_error(StatusCode::BAD_REQUEST, "invalid_path", e),
            };
            let meta = match tokio::fs::metadata(&full_path).await {
                Ok(m) if m.is_file() => m,
                _ => return json_error(StatusCode::NOT_FOUND, "file_not_found", "stored file missing"),
            };
            let total_len = meta.len();
            let range = headers
                .get(header::RANGE)
                .and_then(|v| v.to_str().ok())
                .and_then(|s| parse_byte_range(s, total_len));
            let (status, start, len, content_range) = if let Some((s, e)) = range {
                (
                    StatusCode::PARTIAL_CONTENT,
                    s,
                    e - s + 1,
                    Some(format!("bytes {s}-{e}/{total_len}")),
                )
            } else {
                (StatusCode::OK, 0, total_len, None)
            };

            let content_type = item
                .content_type
                .as_deref()
                .unwrap_or("application/octet-stream");
            let safe_disp_name = sanitize_file_name(&item.file_name, "file");
            let mut builder = Response::builder()
                .status(status)
                .header(header::CONTENT_TYPE, content_type)
                .header(header::ACCEPT_RANGES, "bytes")
                .header(header::CONTENT_LENGTH, len.to_string())
                .header(
                    header::CONTENT_DISPOSITION,
                    format!("attachment; filename=\"{safe_disp_name}\""),
                )
                .header("x-file-hub-item-id", item.item_id.as_str());
            if !item.sha256.is_empty() {
                builder = builder.header("x-file-hub-sha256", item.sha256.as_str());
            }
            if let Some(cr) = content_range {
                builder = builder.header(header::CONTENT_RANGE, cr);
            }
            if head_only {
                return builder
                    .body(Body::empty())
                    .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
            }
            let mut file = match tokio::fs::File::open(&full_path).await {
                Ok(f) => f,
                Err(_) => return json_error(StatusCode::NOT_FOUND, "open_failed", "open failed"),
            };
            if start > 0 {
                if let Err(e) = file.seek(SeekFrom::Start(start)).await {
                    return json_error(StatusCode::INTERNAL_SERVER_ERROR, "seek_failed", e.to_string());
                }
            }
            let stream = async_stream_reader(file.take(len));
            builder
                .body(Body::from_stream(stream))
                .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
        }
        ResolvedFileHubBackend::RemotePeer { candidates, .. } => {
            let encoded: String = url::form_urlencoded::byte_serialize(item_id.as_bytes()).collect();
            let range_hdr = headers
                .get(header::RANGE)
                .and_then(|v| v.to_str().ok())
                .map(str::to_string);
            let mut last_err = String::from("no reachable peer candidate");
            let mut resp_opt: Option<reqwest::Response> = None;
            for (_, base_url, auth_token) in &candidates {
                let url = format!(
                    "{}/v1/file-hub/items/{encoded}/content?localOnly=1",
                    base_url.trim_end_matches('/')
                );
                let mut req = if head_only {
                    rt.http_client.head(url)
                } else {
                    rt.http_client.get(url)
                };
                if let Some(ref range) = range_hdr {
                    req = req.header(header::RANGE, range.as_str());
                }
                req = apply_peer_auth(req, auth_token.as_deref());
                match req.send().await {
                    Ok(r) => {
                        resp_opt = Some(r);
                        break;
                    }
                    Err(e) => {
                        last_err = e.to_string();
                    }
                }
            }
            let Some(mut resp) = resp_opt else {
                return json_error(StatusCode::BAD_GATEWAY, "peer_unreachable", last_err);
            };
            let status = StatusCode::from_u16(resp.status().as_u16())
                .unwrap_or(StatusCode::BAD_GATEWAY);
            let mut builder = Response::builder().status(status);
            for hdr in [
                header::CONTENT_TYPE,
                header::CONTENT_LENGTH,
                header::CONTENT_RANGE,
                header::ACCEPT_RANGES,
                header::CONTENT_DISPOSITION,
            ] {
                if let Some(val) = resp.headers().get(&hdr) {
                    builder = builder.header(hdr, val.clone());
                }
            }
            for custom in ["x-file-hub-item-id", "x-file-hub-sha256"] {
                if let Some(val) = resp.headers().get(custom) {
                    builder = builder.header(custom, val.clone());
                }
            }
            if head_only {
                return builder
                    .body(Body::empty())
                    .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
            }
            let (tx, rx) = tokio::sync::mpsc::channel::<Result<bytes::Bytes, std::io::Error>>(16);
            tokio::spawn(async move {
                loop {
                    match resp.chunk().await {
                        Ok(Some(chunk)) => {
                            if tx.send(Ok(chunk)).await.is_err() {
                                break;
                            }
                        }
                        Ok(None) => break,
                        Err(e) => {
                            let _ = tx.send(Err(std::io::Error::other(e.to_string()))).await;
                            break;
                        }
                    }
                }
            });
            builder
                .body(Body::from_stream(MpscByteStream { rx }))
                .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
        }
    }
}

pub async fn handle_item_pull(
    rt: &PublicV1Runtime,
    item_id: &str,
    body: FileHubPullBody,
) -> Response {
    let verify_sha = body.verify_sha256.unwrap_or(true);
    let backend = match resolve_backend(rt, body.device.as_deref(), false).await {
        Ok(b) => b,
        Err((status, payload)) => return (status, Json(payload)).into_response(),
    };

    let (item, dest_path, bytes, actual_sha) = match backend {
        ResolvedFileHubBackend::Local {
            storage_device_id,
            root_dir,
            share_dir_name,
            ..
        } => {
            let manifest = read_manifest_local(&root_dir);
            let items = merge_manifest_with_share_entries(
                &root_dir,
                &share_dir_name,
                &storage_device_id,
                &root_dir.display().to_string(),
                &manifest,
                false,
            )
            .await;
            let Some(item) = find_item(&items, item_id).cloned() else {
                return json_error(StatusCode::NOT_FOUND, "not_found", "file hub item not found");
            };
            let Some(rel_path) = item.hub_rel_path.as_deref() else {
                return json_error(StatusCode::NOT_FOUND, "missing_content", "item has no hub content path");
            };
            let src_path = match resolve_safe_rel_path(&root_dir, rel_path) {
                Ok(p) => p,
                Err(e) => return json_error(StatusCode::BAD_REQUEST, "invalid_path", e),
            };
            let dest_path = resolve_pull_destination(&body, &item.file_name);
            if let Some(parent) = dest_path.parent() {
                if let Err(e) = tokio::fs::create_dir_all(parent).await {
                    return json_error(StatusCode::INTERNAL_SERVER_ERROR, "mkdir_failed", e.to_string());
                }
            }
            let tmp_path = dest_path.with_extension(format!("part.{}", uuid::Uuid::new_v4()));
            let mut src = match tokio::fs::File::open(&src_path).await {
                Ok(f) => f,
                Err(_) => return json_error(StatusCode::NOT_FOUND, "file_not_found", "stored file missing"),
            };
            let mut dst = match tokio::fs::File::create(&tmp_path).await {
                Ok(f) => f,
                Err(e) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, "open_dest_failed", e.to_string()),
            };
            let mut hasher = Sha256::new();
            let mut buf = vec![0u8; STREAM_COPY_BUF_BYTES];
            let mut total = 0u64;
            loop {
                let n = match src.read(&mut buf).await {
                    Ok(n) => n,
                    Err(e) => {
                        let _ = tokio::fs::remove_file(&tmp_path).await;
                        return json_error(StatusCode::INTERNAL_SERVER_ERROR, "read_failed", e.to_string());
                    }
                };
                if n == 0 {
                    break;
                }
                hasher.update(&buf[..n]);
                if let Err(e) = dst.write_all(&buf[..n]).await {
                    let _ = tokio::fs::remove_file(&tmp_path).await;
                    return json_error(StatusCode::INTERNAL_SERVER_ERROR, "write_failed", e.to_string());
                }
                total += n as u64;
            }
            let _ = dst.flush().await;
            drop(dst);
            let sha = format!("{:x}", hasher.finalize());
            if verify_sha && !item.sha256.is_empty() && sha != item.sha256 {
                let _ = tokio::fs::remove_file(&tmp_path).await;
                return json_error(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "sha256_mismatch",
                    format!("sha256 mismatch: expected={}, actual={sha}", item.sha256),
                );
            }
            if let Err(e) = tokio::fs::rename(&tmp_path, &dest_path).await {
                let _ = tokio::fs::remove_file(&tmp_path).await;
                return json_error(StatusCode::INTERNAL_SERVER_ERROR, "rename_failed", e.to_string());
            }
            (item, dest_path, total, sha)
        }
        ResolvedFileHubBackend::RemotePeer { candidates, .. } => {
            let encoded: String = url::form_urlencoded::byte_serialize(item_id.as_bytes()).collect();
            let mut last_err = String::from("no reachable peer candidate");
            let mut selected_peer: Option<(&str, Option<&str>, reqwest::Response)> = None;
            for (_, base_url, auth_token) in &candidates {
                let meta_url = format!(
                    "{}/v1/file-hub/items/{encoded}?localOnly=1",
                    base_url.trim_end_matches('/')
                );
                match apply_peer_auth(rt.http_client.get(meta_url), auth_token.as_deref())
                    .send()
                    .await
                {
                    Ok(r) => {
                        selected_peer = Some((base_url.as_str(), auth_token.as_deref(), r));
                        break;
                    }
                    Err(e) => {
                        last_err = e.to_string();
                    }
                }
            }
            let Some((base_url, auth_token, meta_resp)) = selected_peer else {
                return json_error(StatusCode::BAD_GATEWAY, "peer_unreachable", last_err);
            };
            if !meta_resp.status().is_success() {
                let status = StatusCode::from_u16(meta_resp.status().as_u16())
                    .unwrap_or(StatusCode::BAD_GATEWAY);
                let parsed = meta_resp.json::<Value>().await.unwrap_or_else(|_| json!({}));
                return (status, Json(parsed)).into_response();
            }
            let meta_json: Value = meta_resp.json().await.unwrap_or_else(|_| json!({}));
            let Ok(item) = serde_json::from_value::<FileHubItem>(
                meta_json.get("item").cloned().unwrap_or(Value::Null),
            ) else {
                return json_error(StatusCode::BAD_GATEWAY, "invalid_peer_response", "missing item metadata");
            };
            let dest_path = resolve_pull_destination(&body, &item.file_name);
            if let Some(parent) = dest_path.parent() {
                if let Err(e) = tokio::fs::create_dir_all(parent).await {
                    return json_error(StatusCode::INTERNAL_SERVER_ERROR, "mkdir_failed", e.to_string());
                }
            }
            let tmp_path = dest_path.with_extension(format!("part.{}", uuid::Uuid::new_v4()));
            let content_url = format!(
                "{}/v1/file-hub/items/{encoded}/content?localOnly=1",
                base_url.trim_end_matches('/')
            );
            let mut content_resp =
                match apply_peer_auth(rt.http_client.get(content_url), auth_token)
                    .send()
                    .await
                {
                    Ok(r) => r,
                    Err(e) => return json_error(StatusCode::BAD_GATEWAY, "peer_unreachable", e.to_string()),
                };
            if !content_resp.status().is_success() {
                let status = StatusCode::from_u16(content_resp.status().as_u16())
                    .unwrap_or(StatusCode::BAD_GATEWAY);
                return json_error(status, "peer_download_failed", "remote content download failed");
            }
            let mut dst = match tokio::fs::File::create(&tmp_path).await {
                Ok(f) => f,
                Err(e) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, "open_dest_failed", e.to_string()),
            };
            let mut hasher = Sha256::new();
            let mut total = 0u64;
            loop {
                match content_resp.chunk().await {
                    Ok(Some(chunk)) => {
                        hasher.update(&chunk);
                        if let Err(e) = dst.write_all(&chunk).await {
                            let _ = tokio::fs::remove_file(&tmp_path).await;
                            return json_error(StatusCode::INTERNAL_SERVER_ERROR, "write_failed", e.to_string());
                        }
                        total += chunk.len() as u64;
                    }
                    Ok(None) => break,
                    Err(e) => {
                        let _ = tokio::fs::remove_file(&tmp_path).await;
                        return json_error(StatusCode::BAD_GATEWAY, "download_stream_failed", e.to_string());
                    }
                }
            }
            let _ = dst.flush().await;
            drop(dst);
            let sha = format!("{:x}", hasher.finalize());
            if verify_sha && !item.sha256.is_empty() && sha != item.sha256 {
                let _ = tokio::fs::remove_file(&tmp_path).await;
                return json_error(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "sha256_mismatch",
                    format!("sha256 mismatch: expected={}, actual={sha}", item.sha256),
                );
            }
            if let Err(e) = tokio::fs::rename(&tmp_path, &dest_path).await {
                let _ = tokio::fs::remove_file(&tmp_path).await;
                return json_error(StatusCode::INTERNAL_SERVER_ERROR, "rename_failed", e.to_string());
            }
            (item, dest_path, total, sha)
        }
    };

    let verified = !item.sha256.is_empty() && actual_sha == item.sha256;
    Json(json!({
        "ok": true,
        "localPath": dest_path.display().to_string(),
        "bytes": bytes,
        "sha256": actual_sha,
        "verified": verified,
        "item": item,
    }))
    .into_response()
}

fn resolve_pull_destination(body: &FileHubPullBody, file_name: &str) -> PathBuf {
    if let Some(out_path) = body.out_path.as_deref().filter(|s| !s.trim().is_empty()) {
        return expand_home_path(out_path);
    }
    let dir = body
        .out_dir
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(expand_home_path)
        .unwrap_or_else(|| {
            dirs::home_dir()
                .unwrap_or_else(|| PathBuf::from("."))
                .join("Downloads")
                .join("zterm")
        });
    dir.join(sanitize_file_name(file_name, "file"))
}

pub async fn handle_item_delete(
    rt: &PublicV1Runtime,
    item_id: &str,
    q: FileHubItemQuery,
) -> Response {
    let local_only = parse_bool_flag(q.local_only.as_deref(), false);
    let backend = match resolve_backend(rt, q.device.as_deref(), local_only).await {
        Ok(b) => b,
        Err((status, payload)) => return (status, Json(payload)).into_response(),
    };

    match backend {
        ResolvedFileHubBackend::Local {
            storage_device_id,
            root_dir,
            share_dir_name,
            ..
        } => {
            let _guard = rt.file_hub_manifest_lock.lock().await;
            let mut manifest = read_manifest_local(&root_dir);
            let target_in_manifest = find_item(&manifest.items, item_id).cloned();

            let target = match target_in_manifest {
                Some(t) => t,
                None => {
                    let merged = merge_manifest_with_share_entries(
                        &root_dir,
                        &share_dir_name,
                        &storage_device_id,
                        &root_dir.display().to_string(),
                        &manifest,
                        true,
                    )
                    .await;
                    let Some(found) = find_item(&merged, item_id).cloned() else {
                        return json_error(StatusCode::NOT_FOUND, "not_found", "file hub item not found");
                    };
                    found
                }
            };

            let facts = FileHubTransitionFacts {
                has_file_name: true,
                has_storage_backend: true,
            };
            if let Err(err) = file_hub_chip().and_then(|c| {
                c.transitions
                    .transition(FileHubState::Active, FileHubOp::Delete, &facts)
            }) {
                return json_error(StatusCode::INTERNAL_SERVER_ERROR, "transition_rejected", err);
            }

            if let Some(rel) = target.hub_rel_path.as_deref() {
                if rel.starts_with("items/") {
                    let legacy_dir = root_dir.join("items").join(sanitize_file_name(&target.item_id, "item"));
                    if legacy_dir.starts_with(&root_dir) {
                        let _ = tokio::fs::remove_dir_all(&legacy_dir).await;
                    }
                } else if let Ok(path) = resolve_safe_rel_path(&root_dir, rel) {
                    let _ = tokio::fs::remove_file(&path).await;
                }
            }

            manifest.items.retain(|i| i.item_id != target.item_id);
            manifest.updated_at = now_iso();
            if let Err(err) = write_manifest_local(&root_dir, &manifest) {
                return json_error(StatusCode::INTERNAL_SERVER_ERROR, "manifest_write_failed", err);
            }
            drop(_guard);

            rt.emit_sse(
                target.target_app_id.clone().filter(|s| !s.trim().is_empty() && s.trim() != "*"),
                "file_hub_item_removed",
                json!({
                    "removedId": target.item_id,
                    "fileName": target.file_name,
                    "updatedAt": now_iso(),
                }),
            );

            Json(json!({
                "ok": true,
                "removedId": target.item_id,
                "fileName": target.file_name,
            }))
            .into_response()
        }
        ResolvedFileHubBackend::RemotePeer { candidates, .. } => {
            let encoded: String = url::form_urlencoded::byte_serialize(item_id.as_bytes()).collect();
            let mut last_err = String::from("no reachable peer candidate");
            for (_, base_url, auth_token) in &candidates {
                let url = format!(
                    "{}/v1/file-hub/items/{encoded}?localOnly=1",
                    base_url.trim_end_matches('/')
                );
                let req = apply_peer_auth(rt.http_client.delete(url), auth_token.as_deref());
                match req.send().await {
                    Ok(resp) => {
                        let status = StatusCode::from_u16(resp.status().as_u16())
                            .unwrap_or(StatusCode::BAD_GATEWAY);
                        let parsed = resp.json::<Value>().await.unwrap_or_else(|_| json!({}));
                        return (status, Json(parsed)).into_response();
                    }
                    Err(e) => {
                        last_err = e.to_string();
                    }
                }
            }
            json_error(StatusCode::BAD_GATEWAY, "peer_unreachable", last_err)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{DaemonConfig, StorageConfig};
    use crate::skeleton::public_v1_http::v1_router;
    use axum::{routing::get, Router};
    use std::sync::Arc;
    use tokio::net::TcpListener;

    fn test_cfg(dir: &Path, id: &str, token: &str, storage: Option<StorageConfig>) -> DaemonConfig {
        DaemonConfig {
            zterm_dir: dir.to_path_buf(),
            config_path: dir.join("config.json"),
            host: "127.0.0.1".to_string(),
            port: 0,
            auth_token: token.to_string(),
            daemon_host_id: id.to_string(),
            device_id: id.to_string(),
            relay: None,
            storage,
        }
    }

    #[test]
    fn decision_tables_and_path_guards() {
        assert_eq!(
            select_file_hub_backend_choice(true, false, false, false, false),
            FileHubBackendChoice::ExplicitMountOverride
        );
        assert_eq!(
            select_file_hub_backend_choice(false, true, false, false, false),
            FileHubBackendChoice::LocalStorageNode
        );
        assert_eq!(
            select_file_hub_backend_choice(false, false, true, false, true),
            FileHubBackendChoice::LocalMount
        );
        assert_eq!(
            select_file_hub_backend_choice(false, false, false, false, true),
            FileHubBackendChoice::RemoteStoragePeer
        );
        assert_eq!(
            select_file_hub_backend_choice(false, false, false, true, true),
            FileHubBackendChoice::Unconfigured
        );

        assert_eq!(
            select_file_hub_upload_mode(true, true, false, false),
            FileHubUploadMode::LocalPathCopy
        );
        assert_eq!(
            select_file_hub_upload_mode(true, false, true, false),
            FileHubUploadMode::InlineBase64
        );
        assert_eq!(
            select_file_hub_upload_mode(true, false, false, false),
            FileHubUploadMode::InvalidMissingPayload
        );
        assert_eq!(
            select_file_hub_upload_mode(false, false, false, true),
            FileHubUploadMode::RawStreamChunked
        );
        assert_eq!(
            select_file_hub_upload_mode(false, false, false, false),
            FileHubUploadMode::RawStreamSingle
        );

        assert!(resolve_safe_rel_path(Path::new("/hub"), "../escape").is_err());
        assert!(resolve_safe_rel_path(Path::new("/hub"), "/etc/passwd").is_err());
        assert!(resolve_safe_rel_path(Path::new("/hub"), "share\\bad").is_err());
        assert_eq!(
            resolve_safe_rel_path(Path::new("/hub"), "share/ok.txt").unwrap(),
            PathBuf::from("/hub/share/ok.txt")
        );
        assert_eq!(normalize_share_segment(Some("../bad")), "share");
        assert_eq!(normalize_share_segment(Some("shared")), "shared");
    }

    #[test]
    fn ontology_chip_enforces_transitions_and_ownership() {
        let chip = file_hub_chip().expect("file_hub_chip");
        assert_eq!(
            chip.ownership
                .keys(&json!({ "daemonHostId": "h1", "itemId": "hub-1" })),
            Ok(("h1", "hub-1"))
        );
        assert!(chip
            .transitions
            .transition(
                FileHubState::Missing,
                FileHubOp::Publish,
                &FileHubTransitionFacts {
                    has_file_name: false,
                    has_storage_backend: true,
                },
            )
            .is_err());
        assert!(chip
            .transitions
            .transition(
                FileHubState::Missing,
                FileHubOp::Publish,
                &FileHubTransitionFacts {
                    has_file_name: true,
                    has_storage_backend: false,
                },
            )
            .is_err());
        assert_eq!(
            chip.transitions.transition(
                FileHubState::Missing,
                FileHubOp::Publish,
                &FileHubTransitionFacts {
                    has_file_name: true,
                    has_storage_backend: true,
                },
            ),
            Ok(FileHubState::Active)
        );
        assert_eq!(
            chip.transitions.transition(
                FileHubState::Active,
                FileHubOp::Delete,
                &FileHubTransitionFacts {
                    has_file_name: true,
                    has_storage_backend: true,
                },
            ),
            Ok(FileHubState::Deleted)
        );
    }

    #[tokio::test]
    async fn local_file_hub_v1_http_and_sse_e2e() {
        let base_dir = std::env::temp_dir().join(format!("zterm-fh-e2e-{}", uuid::Uuid::new_v4()));
        let daemon_dir = base_dir.join("daemon");
        let storage_root = base_dir.join("hub-root");
        let src_dir = base_dir.join("src");
        let pull_dir = base_dir.join("pulled");
        std::fs::create_dir_all(&daemon_dir).unwrap();
        std::fs::create_dir_all(storage_root.join("share")).unwrap();
        std::fs::create_dir_all(&src_dir).unwrap();

        let src_file = src_dir.join("from-disk.txt");
        std::fs::write(&src_file, b"hello-from-disk").unwrap();
        std::fs::write(storage_root.join("share").join("preexisting.txt"), b"raw").unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let storage = StorageConfig {
            role: "storage".to_string(),
            storage_kind: "nas".to_string(),
            default_root_path: storage_root.display().to_string(),
            share_subdir: "share".to_string(),
            mount_hint: None,
            label: Some("Test NAS".to_string()),
        };
        let rt = PublicV1Runtime::new(&test_cfg(&daemon_dir, "dev-local", "tok-local", Some(storage)), port);
        let sse_rx_fut = {
            let mut rx = rt.sse_tx.subscribe();
            tokio::spawn(async move {
                let mut seen = Vec::new();
                while seen.len() < 2 {
                    match tokio::time::timeout(Duration::from_secs(3), rx.recv()).await {
                        Ok(Ok(ev)) => {
                            if ev.event_name == "file_hub_item" || ev.event_name == "file_hub_item_removed" {
                                seen.push((ev.event_name, ev.target_app_id));
                            }
                        }
                        _ => break,
                    }
                }
                seen
            })
        };

        let app = v1_router(Arc::clone(&rt));
        let srv = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let client = reqwest::Client::new();
        let base = format!("http://127.0.0.1:{port}");

        // 1. Unauthorized rejected
        assert_eq!(
            client.get(format!("{base}/v1/file-hub/items")).send().await.unwrap().status(),
            reqwest::StatusCode::UNAUTHORIZED
        );

        // 2. Health includes file-hub.v1
        let health: Value = client
            .get(format!("{base}/v1/health"))
            .bearer_auth("tok-local")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert!(health["capabilities"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v == "file-hub.v1"));

        // 3. Config PUT + GET
        let put_cfg: Value = client
            .put(format!("{base}/v1/file-hub/config"))
            .bearer_auth("tok-local")
            .json(&json!({
                "schemaVersion": 1,
                "defaultStorageDeviceId": "dev-local",
                "defaultStorageRoot": storage_root.display().to_string(),
                "shareDirName": "share",
                "registeredStorageDevices": [{
                    "deviceId": "dev-local",
                    "displayName": "Test NAS",
                    "storageKind": "nas",
                    "defaultRootPath": storage_root.display().to_string(),
                    "shareDirName": "share"
                }]
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(put_cfg["ok"], true);

        // 4. Raw streaming upload + collision-safe duplicate
        let up1: Value = client
            .post(format!(
                "{base}/v1/file-hub/items?fileName=report.txt&sourceAppId=humanagent&targetAppId=humanagent&message=first"
            ))
            .bearer_auth("tok-local")
            .body(b"0123456789abcdef".to_vec())
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(up1["ok"], true);
        let id1 = up1["item"]["itemId"].as_str().unwrap().to_string();
        assert_eq!(up1["item"]["hubRelPath"], "share/report.txt");

        let up_dup: Value = client
            .post(format!("{base}/v1/file-hub/items?fileName=report.txt&notify=0"))
            .bearer_auth("tok-local")
            .body(b"second".to_vec())
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_ne!(up_dup["item"]["hubRelPath"], "share/report.txt");

        // 5. Chunked upload + conflict guard
        let conflict = client
            .post(format!("{base}/v1/file-hub/items?uploadId=chk1&offset=10&fileName=chunked.bin&notify=0"))
            .bearer_auth("tok-local")
            .body(b"bad".to_vec())
            .send()
            .await
            .unwrap();
        assert_eq!(conflict.status(), reqwest::StatusCode::CONFLICT);

        let c1: Value = client
            .post(format!("{base}/v1/file-hub/items?uploadId=chk1&offset=0&totalBytes=10&isFinal=0&fileName=chunked.bin&notify=0"))
            .bearer_auth("tok-local")
            .body(b"hello".to_vec())
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(c1["complete"], false);
        let c2: Value = client
            .post(format!("{base}/v1/file-hub/items?uploadId=chk1&offset=5&totalBytes=10&isFinal=1&fileName=chunked.bin&notify=0"))
            .bearer_auth("tok-local")
            .body(b"world".to_vec())
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(c2["complete"], true);
        assert_eq!(c2["item"]["bytes"], 10);

        // 6. JSON filePath + JSON base64 uploads
        let up_fp: Value = client
            .post(format!("{base}/v1/file-hub/items"))
            .bearer_auth("tok-local")
            .json(&json!({ "filePath": src_file.display().to_string(), "notify": false }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(up_fp["ok"], true);
        assert_eq!(up_fp["item"]["bytes"], 15);

        let b64 = base64::engine::general_purpose::STANDARD.encode(b"b64-data");
        let up_b64: Value = client
            .post(format!("{base}/v1/file-hub/items"))
            .bearer_auth("tok-local")
            .json(&json!({ "fileName": "inline.bin", "contentBase64": b64, "notify": false }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(up_b64["ok"], true);
        assert_eq!(up_b64["item"]["bytes"], 8);

        // 7. List merges untracked file in share/
        let list: Value = client
            .get(format!("{base}/v1/file-hub/items"))
            .bearer_auth("tok-local")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert!(list["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|i| i["itemId"] == "share:preexisting.txt"));

        // 8. Content Range 206 + HEAD
        let head_resp = client
            .head(format!("{base}/v1/file-hub/items/{id1}/content"))
            .bearer_auth("tok-local")
            .send()
            .await
            .unwrap();
        assert_eq!(head_resp.status(), reqwest::StatusCode::OK);
        assert_eq!(head_resp.headers().get("content-length").unwrap(), "16");

        let range_resp = client
            .get(format!("{base}/v1/file-hub/items/{id1}/content"))
            .bearer_auth("tok-local")
            .header("Range", "bytes=0-3")
            .send()
            .await
            .unwrap();
        assert_eq!(range_resp.status(), reqwest::StatusCode::PARTIAL_CONTENT);
        assert_eq!(range_resp.bytes().await.unwrap().as_ref(), b"0123");

        // 9. Pull with SHA-256 verification
        let pull: Value = client
            .post(format!("{base}/v1/file-hub/items/{id1}/pull"))
            .bearer_auth("tok-local")
            .json(&json!({ "outDir": pull_dir.display().to_string(), "verifySha256": true }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(pull["ok"], true);
        assert_eq!(pull["verified"], true);
        assert_eq!(std::fs::read(pull_dir.join("report.txt")).unwrap(), b"0123456789abcdef");

        // 10. Delete removes file + manifest entry + emits SSE
        let del: Value = client
            .delete(format!("{base}/v1/file-hub/items/{id1}"))
            .bearer_auth("tok-local")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(del["ok"], true);
        assert!(!storage_root.join("share").join("report.txt").exists());

        let events = sse_rx_fut.await.unwrap();
        assert!(events.iter().any(|(name, tgt)| name == "file_hub_item" && tgt.as_deref() == Some("humanagent")));
        assert!(events.iter().any(|(name, tgt)| name == "file_hub_item_removed" && tgt.as_deref() == Some("humanagent")));

        srv.abort();
        let _ = std::fs::remove_dir_all(&base_dir);
    }

    #[tokio::test]
    async fn dual_daemon_remote_storage_proxy_and_notification_e2e() {
        let base_dir = std::env::temp_dir().join(format!("zterm-fh-dual-{}", uuid::Uuid::new_v4()));
        let dir_a = base_dir.join("a");
        let dir_b = base_dir.join("b");
        let storage_b = base_dir.join("nas-b");
        std::fs::create_dir_all(&dir_a).unwrap();
        std::fs::create_dir_all(&dir_b).unwrap();
        std::fs::create_dir_all(storage_b.join("share")).unwrap();

        let listener_a = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port_a = listener_a.local_addr().unwrap().port();
        let listener_b = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port_b = listener_b.local_addr().unwrap().port();
        let relay_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let relay_port = relay_listener.local_addr().unwrap().port();

        let storage_b_cfg = StorageConfig {
            role: "storage".to_string(),
            storage_kind: "nas".to_string(),
            default_root_path: storage_b.display().to_string(),
            share_subdir: "share".to_string(),
            mount_hint: None,
            label: Some("Node B NAS".to_string()),
        };

        let rt_a = PublicV1Runtime::new(&test_cfg(&dir_a, "dev-a", "tok-a", None), port_a);
        let rt_b = PublicV1Runtime::new(&test_cfg(&dir_b, "dev-b", "tok-b", Some(storage_b_cfg)), port_b);

        // Mock Relay serving /api/directory and /api/file-hub/config
        let dir_payload = json!({
            "ok": true,
            "directory": {
                "devices": [{
                    "deviceId": "dev-b",
                    "deviceName": "Node B",
                    "daemon": {
                        "hostId": "dev-b",
                        "presence": { "connected": true },
                        "endpoints": [
                            {
                                "id": "lan:b-dead",
                                "kind": "lan",
                                "host": "127.0.0.1",
                                "port": 1,
                                "authToken": "tok-b"
                            },
                            {
                                "id": "ts:b-live",
                                "kind": "tailscale",
                                "host": "127.0.0.1",
                                "port": port_b,
                                "authToken": "tok-b"
                            }
                        ],
                        "apps": [{
                            "appId": "zterm-storage",
                            "instanceId": "storage-node",
                            "capabilities": ["file-hub-storage"],
                            "metadata": {
                                "storageKind": "nas",
                                "defaultStorageRoot": storage_b.display().to_string(),
                                "shareSubdir": "share",
                                "label": "Node B NAS"
                            }
                        }]
                    }
                }]
            }
        });
        let dir_clone = dir_payload.clone();
        let relay_app = Router::new()
            .route(
                "/api/directory",
                get(move || {
                    let d = dir_clone.clone();
                    async move { Json(d) }
                }),
            )
            .route(
                "/api/file-hub/config",
                get(|| async { Json(json!({ "ok": true, "config": AccountFileHubConfig::default() })) }),
            );
        let srv_relay = tokio::spawn(async move { axum::serve(relay_listener, relay_app).await.unwrap() });
        let rt_a_srv = Arc::clone(&rt_a);
        let srv_a = tokio::spawn(async move { axum::serve(listener_a, v1_router(rt_a_srv)).await.unwrap() });
        // Register humanagent on B and subscribe SSE before upload
        rt_a.update_relay_auth(
            format!("http://127.0.0.1:{relay_port}"),
            "relay-tok".to_string(),
            None,
            None,
            None,
            true,
        );
        let mut b_sse = rt_b.sse_tx.subscribe();
        let rt_b_srv = Arc::clone(&rt_b);
        let srv_b = tokio::spawn(async move { axum::serve(listener_b, v1_router(rt_b_srv)).await.unwrap() });

        let client = reqwest::Client::new();
        let _ = client
            .post(format!("http://127.0.0.1:{port_b}/v1/apps/register"))
            .bearer_auth("tok-b")
            .json(&json!({
                "appId": "humanagent",
                "instanceId": "ha-b",
                "version": "0.1.0",
                "protocolVersion": 1,
                "capabilities": ["file-hub.v1"],
                "leaseTtlMs": 60000
            }))
            .send()
            .await
            .unwrap();

        // A uploads file proxied to B's storage and targets humanagent on dev-b
        let up: Value = client
            .post(format!(
                "http://127.0.0.1:{port_a}/v1/file-hub/items?fileName=cross.txt&sourceAppId=humanagent&targetAppId=humanagent&targetDevices=dev-b"
            ))
            .bearer_auth("tok-a")
            .body(b"cross-machine-payload".to_vec())
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(up["ok"], true);
        let item_id = up["item"]["itemId"].as_str().unwrap().to_string();
        assert!(storage_b.join("share").join("cross.txt").exists());

        // B receives file_hub_item SSE event
        let mut got_notify = false;
        for _ in 0..10 {
            if let Ok(Ok(ev)) = tokio::time::timeout(Duration::from_secs(2), b_sse.recv()).await {
                if ev.event_name == "file_hub_item" && ev.target_app_id.as_deref() == Some("humanagent") {
                    got_notify = true;
                    break;
                }
            }
        }
        assert!(got_notify, "target app on B must receive file_hub_item notification");

        // A lists & downloads from B via proxy
        let content = client
            .get(format!("http://127.0.0.1:{port_a}/v1/file-hub/items/{item_id}/content"))
            .bearer_auth("tok-a")
            .send()
            .await
            .unwrap()
            .bytes()
            .await
            .unwrap();
        assert_eq!(content.as_ref(), b"cross-machine-payload");

        let _ = client
            .delete(format!("http://127.0.0.1:{port_a}/v1/file-hub/items/{item_id}"))
            .bearer_auth("tok-a")
            .send()
            .await
            .unwrap();
        assert!(!storage_b.join("share").join("cross.txt").exists());

        srv_a.abort();
        srv_b.abort();
        srv_relay.abort();
        let _ = std::fs::remove_dir_all(&base_dir);
    }

    #[tokio::test]
    async fn mpsc_byte_stream_preserves_bytes_pointer_identity() {
        let original = bytes::Bytes::from_static(b"zero-copy-file-hub-chunk");
        let expected_ptr = original.as_ptr();
        let (tx, rx) = tokio::sync::mpsc::channel::<Result<bytes::Bytes, std::io::Error>>(2);
        tx.send(Ok(original)).await.expect("send chunk");
        drop(tx);

        let mut stream = MpscByteStream { rx };
        let received = stream
            .next()
            .await
            .expect("stream item")
            .expect("stream ok");
        assert_eq!(received.as_ptr(), expected_ptr);
        assert_eq!(received.as_ref(), b"zero-copy-file-hub-chunk");
        assert!(stream.next().await.is_none());
    }
}
