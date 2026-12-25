// @chip:circuit-pure
//! File Hub path, naming, and share-path policy chips.
//!
//! This module is the single pure owner for File Hub storage-kind normalization,
//! file-name sanitization, relative-path confinement, upload-id sanitization,
//! and share-path collision avoidance. Handwritten `if` / `match` branches are
//! replaced by shell-free boolean composition and the shared
//! `pipeline_runtime::operators` base operator library.

use pipeline_runtime::operators::{logic, lut};
use std::path::{Component, Path, PathBuf};

/// Normalize a configured storage kind to one of the closed File Hub kinds.
pub fn normalize_storage_kind(raw: &str) -> String {
    let rows = [("nas", "nas"), ("server", "server"), ("custom", "custom")];
    lut::map_key_or(&rows, &raw.trim(), "nas")
        .unwrap_or("nas")
        .to_string()
}

/// Normalize a user-supplied share directory segment.
pub fn normalize_share_segment(raw: Option<&str>, default_share_dir: &str) -> String {
    let cleaned = raw
        .unwrap_or("")
        .trim()
        .trim_matches(|c| c == '/' || c == '\\');
    let invalid = logic::any(&[
        cleaned.is_empty(),
        cleaned == ".",
        cleaned == "..",
        cleaned.contains('/'),
        cleaned.contains('\\'),
    ]);
    (!invalid).then_some(cleaned.to_string()).unwrap_or(default_share_dir.to_string())
}

/// Sanitize a single file name, preserving an extension-friendly basename.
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
            let bad = logic::any(&[c == '/', c == '\\', c == '\0', c.is_control()]);
            bad.then_some('_').unwrap_or(c)
        })
        .collect();
    let invalid = logic::any(&[cleaned.is_empty(), cleaned == ".", cleaned == ".."]);
    let short = short_alnum_suffix(fallback_suffix, 6);
    let fallback = format!(
        "file-{}",
        (!short.is_empty()).then_some(short.as_str()).unwrap_or("item")
    );
    (!invalid).then_some(cleaned).unwrap_or(fallback)
}

/// Resolve a manifest-relative path under `root_dir`, rejecting traversal and escapes.
pub fn resolve_safe_rel_path(root_dir: &Path, rel_path: &str) -> Result<PathBuf, String> {
    let invalid_basic = logic::any(&[
        rel_path.trim().is_empty(),
        rel_path.contains('\\'),
        rel_path.contains('\0'),
    ]);
    (!invalid_basic)
        .then_some(())
        .ok_or_else(|| "INVALID_REL_PATH:invalid relative path".to_string())?;
    let rel = Path::new(rel_path);
    (!rel.is_absolute())
        .then_some(())
        .ok_or_else(|| "INVALID_REL_PATH:relative path must not be absolute".to_string())?;
    let normalized = rel.components().try_fold(PathBuf::new(), |mut acc, comp| {
        let normal = matches!(comp, Component::Normal(_));
        let current = matches!(comp, Component::CurDir);
        logic::or(normal, current)
            .then_some(())
            .ok_or_else(|| "INVALID_REL_PATH:path traversal forbidden".to_string())
            .map(|_| {
                normal.then_some(comp.as_os_str()).map(|value| acc.push(value));
                acc
            })
    })?;
    (!normalized.as_os_str().is_empty())
        .then_some(())
        .ok_or_else(|| "INVALID_REL_PATH:empty relative path".to_string())?;
    let full = root_dir.join(&normalized);
    full.starts_with(root_dir)
        .then_some(full)
        .ok_or_else(|| "INVALID_REL_PATH:resolved path escapes storage root".to_string())
}

/// Return a sanitized upload id, or `None` when the caller must mint a fresh id.
pub fn sanitize_upload_id_pure(raw: &str) -> Option<String> {
    let cleaned: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_' || *c == '.')
        .take(120)
        .collect();
    let invalid = logic::any(&[cleaned.is_empty(), cleaned == ".", cleaned == ".."]);
    (!invalid).then_some(cleaned)
}

/// Validate a publish request file name and return `(safe_file_name, has_file_name)`.
pub fn publish_file_name_plan(raw_file_name: &str, fallback_suffix: &str) -> (String, bool) {
    let trimmed = raw_file_name.trim();
    let has_raw = logic::all(&[!trimmed.is_empty(), trimmed != ".", trimmed != ".."]);
    let safe = has_raw
        .then_some(sanitize_file_name(trimmed, fallback_suffix))
        .unwrap_or_default();
    let has_file_name = logic::and(has_raw, !safe.is_empty());
    (safe, has_file_name)
}

/// Resolve the publish share directory against the policy default.
pub fn publish_share_dir(raw_share_dir: &str, default_share_dir: &str) -> String {
    let chosen = logic::not(raw_share_dir.trim().is_empty())
        .then_some(raw_share_dir)
        .unwrap_or(default_share_dir);
    normalize_share_segment(Some(chosen), default_share_dir)
}

/// Build a share-relative path, appending a deterministic suffix on collision.
pub fn build_share_rel_path<'a>(
    safe_file_name: &str,
    mut existing_hub_rel_paths: impl Iterator<Item = Option<&'a str>>,
    item_id: &str,
    share_dir_name: &str,
    default_share_dir: &str,
) -> String {
    let share_segment = normalize_share_segment(Some(share_dir_name), default_share_dir);
    let candidate = format!("{share_segment}/{safe_file_name}");
    let collides = existing_hub_rel_paths.any(|path| path == Some(candidate.as_str()));
    let suffix = short_alnum_suffix(item_id, 6);
    let suffix = (!suffix.is_empty()).then_some(suffix).unwrap_or("dup".to_string());
    let split = safe_file_name.rfind('.').filter(|&idx| idx > 0);
    let deduped = split
        .map(|idx| {
            format!(
                "{share_segment}/{}-{suffix}{}",
                &safe_file_name[..idx],
                &safe_file_name[idx..]
            )
        })
        .unwrap_or(format!("{share_segment}/{safe_file_name}-{suffix}"));
    (!collides).then_some(candidate).unwrap_or(deduped)
}

fn short_alnum_suffix(raw: &str, max_len: usize) -> String {
    raw.chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .rev()
        .take(max_len)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_hub_policy_keeps_existing_path_and_name_contracts() {
        assert_eq!(normalize_storage_kind(" nas "), "nas");
        assert_eq!(normalize_storage_kind("unknown"), "nas");
        assert_eq!(normalize_share_segment(Some("../bad"), "share"), "share");
        assert_eq!(normalize_share_segment(Some("shared"), "share"), "shared");
        assert_eq!(sanitize_file_name("../a/b:c.txt", "item"), "b:c.txt");
        assert_eq!(sanitize_file_name("..", "itemABC123"), "file-ABC123");
        assert_eq!(
            resolve_safe_rel_path(Path::new("/hub"), "share/ok.txt").unwrap(),
            PathBuf::from("/hub/share/ok.txt")
        );
        assert!(resolve_safe_rel_path(Path::new("/hub"), "../escape").is_err());
        assert!(resolve_safe_rel_path(Path::new("/hub"), "/etc/passwd").is_err());
        assert!(resolve_safe_rel_path(Path::new("/hub"), "share\\bad").is_err());
        assert_eq!(
            sanitize_upload_id_pure("..").as_deref(),
            None
        );
        assert_eq!(
            sanitize_upload_id_pure("upload-1").as_deref(),
            Some("upload-1")
        );
        assert_eq!(publish_file_name_plan("..", "itemXYZ"), (String::new(), false));
        assert_eq!(publish_share_dir("  ", "share"), "share");
        assert_eq!(
            build_share_rel_path(
                "a.txt",
                [Some("share/a.txt")].into_iter(),
                "itemABC123",
                "share",
                "share",
            ),
            "share/a-ABC123.txt"
        );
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

// @table:decisions id=daemon_lite.file_hub_backend_selection_rules object=FileHubItem module=daemon_lite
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
    lut::ordered_rule_decide(
        FILE_HUB_BACKEND_SELECTION_RULES,
        |row| {
            lut::cell_eq(row.has_explicit_mount_override, has_explicit_mount_override)
                && lut::cell_eq(row.is_local_storage_node, is_local_storage_node)
                && lut::cell_eq(row.has_accessible_local_mount, has_accessible_local_mount)
                && lut::cell_eq(row.local_only, local_only)
                && lut::cell_eq(row.has_remote_storage_peer, has_remote_storage_peer)
        },
        |row| Ok(row.choice),
        FileHubBackendChoice::Unconfigured,
    )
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

// @table:decisions id=daemon_lite.file_hub_upload_mode_rules object=FileHubItem module=daemon_lite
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
    lut::ordered_rule_decide(
        FILE_HUB_UPLOAD_MODE_RULES,
        |row| {
            row.is_json == is_json
                && lut::cell_eq(row.has_file_path, has_file_path)
                && lut::cell_eq(row.has_base64, has_base64)
                && lut::cell_eq(row.is_chunked, is_chunked)
        },
        |row| Ok(row.mode),
        FileHubUploadMode::InvalidMissingPayload,
    )
    .unwrap_or(FileHubUploadMode::InvalidMissingPayload)
}
