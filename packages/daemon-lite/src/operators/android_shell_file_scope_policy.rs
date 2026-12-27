// @chip:circuit-pure
//! Pure Android shell backend and File Hub path gating policy (no IO).
//!
//! Gates shell backends and File Hub paths strictly by privilege tier and
//! explicit `fullFsToggle` via declarative static tables.

use crate::operators::android_host_tier_policy::{parse_ascii_lower_enum, AndroidHostTier};
use pipeline_runtime::operators::logic;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ShellFileScopeDecision {
    Allow,
    DenyScope,
    DenyTier,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum AndroidShellBackend {
    Sh,
    Termux,
    ShellUid2000,
    Su,
    Busybox,
    Tmux,
    Unknown,
}

const ANDROID_SHELL_BACKEND_PARSE_ROWS: &[(&str, AndroidShellBackend)] = &[
    ("sh", AndroidShellBackend::Sh),
    ("/system/bin/sh", AndroidShellBackend::Sh),
    ("termux", AndroidShellBackend::Termux),
    ("shell", AndroidShellBackend::ShellUid2000),
    ("adb", AndroidShellBackend::ShellUid2000),
    ("su", AndroidShellBackend::Su),
    ("busybox", AndroidShellBackend::Busybox),
    ("tmux", AndroidShellBackend::Tmux),
];

impl AndroidShellBackend {
    pub fn parse(raw: &str) -> Self {
        parse_ascii_lower_enum(
            ANDROID_SHELL_BACKEND_PARSE_ROWS,
            raw,
            AndroidShellBackend::Unknown,
        )
    }
}

#[derive(Debug, Clone, Copy)]
pub struct ShellBackendAccessRule {
    pub host_tier: Option<AndroidHostTier>,
    pub backend: Option<AndroidShellBackend>,
    pub decision: ShellFileScopeDecision,
}

// @table:decisions id=daemon_lite.android_shell_backend_rules object=AndroidShellFileScopePolicy module=daemon_lite
pub const ANDROID_SHELL_BACKEND_RULES: &[ShellBackendAccessRule] = &[
    ShellBackendAccessRule {
        host_tier: Some(AndroidHostTier::Unsupported),
        backend: None,
        decision: ShellFileScopeDecision::DenyTier,
    },
    ShellBackendAccessRule {
        host_tier: None,
        backend: Some(AndroidShellBackend::Unknown),
        decision: ShellFileScopeDecision::DenyScope,
    },
    ShellBackendAccessRule {
        host_tier: Some(AndroidHostTier::Standard),
        backend: Some(AndroidShellBackend::Sh),
        decision: ShellFileScopeDecision::Allow,
    },
    ShellBackendAccessRule {
        host_tier: Some(AndroidHostTier::Standard),
        backend: Some(AndroidShellBackend::Termux),
        decision: ShellFileScopeDecision::Allow,
    },
    ShellBackendAccessRule {
        host_tier: Some(AndroidHostTier::Standard),
        backend: None,
        decision: ShellFileScopeDecision::DenyTier,
    },
    ShellBackendAccessRule {
        host_tier: Some(AndroidHostTier::ShizukuAdb),
        backend: Some(AndroidShellBackend::Sh),
        decision: ShellFileScopeDecision::Allow,
    },
    ShellBackendAccessRule {
        host_tier: Some(AndroidHostTier::ShizukuAdb),
        backend: Some(AndroidShellBackend::Termux),
        decision: ShellFileScopeDecision::Allow,
    },
    ShellBackendAccessRule {
        host_tier: Some(AndroidHostTier::ShizukuAdb),
        backend: Some(AndroidShellBackend::ShellUid2000),
        decision: ShellFileScopeDecision::Allow,
    },
    ShellBackendAccessRule {
        host_tier: Some(AndroidHostTier::ShizukuAdb),
        backend: None,
        decision: ShellFileScopeDecision::DenyTier,
    },
    ShellBackendAccessRule {
        host_tier: Some(AndroidHostTier::Root),
        backend: None,
        decision: ShellFileScopeDecision::Allow,
    },
];

pub const ANDROID_SHARED_STORAGE_PREFIXES: &[&str] =
    &["/storage/emulated/0", "/sdcard", "/mnt/sdcard"];

#[derive(Debug, Clone, Copy)]
pub struct FilePathScopeRule {
    pub host_tier: Option<AndroidHostTier>,
    pub full_fs_toggle: Option<bool>,
    pub path_is_traversal: Option<bool>,
    pub path_is_absolute: Option<bool>,
    pub path_in_shared_storage: Option<bool>,
    pub path_in_app_sandbox: Option<bool>,
    pub decision: ShellFileScopeDecision,
}

// @table:decisions id=daemon_lite.android_file_path_scope_rules object=AndroidShellFileScopePolicy module=daemon_lite
pub const ANDROID_FILE_PATH_SCOPE_RULES: &[FilePathScopeRule] = &[
    FilePathScopeRule {
        host_tier: None,
        full_fs_toggle: None,
        path_is_traversal: Some(true),
        path_is_absolute: None,
        path_in_shared_storage: None,
        path_in_app_sandbox: None,
        decision: ShellFileScopeDecision::DenyScope,
    },
    FilePathScopeRule {
        host_tier: None,
        full_fs_toggle: None,
        path_is_traversal: None,
        path_is_absolute: Some(false),
        path_in_shared_storage: None,
        path_in_app_sandbox: None,
        decision: ShellFileScopeDecision::DenyScope,
    },
    FilePathScopeRule {
        host_tier: Some(AndroidHostTier::Unsupported),
        full_fs_toggle: None,
        path_is_traversal: None,
        path_is_absolute: None,
        path_in_shared_storage: None,
        path_in_app_sandbox: None,
        decision: ShellFileScopeDecision::DenyTier,
    },
    FilePathScopeRule {
        host_tier: None,
        full_fs_toggle: None,
        path_is_traversal: Some(false),
        path_is_absolute: Some(true),
        path_in_shared_storage: Some(true),
        path_in_app_sandbox: None,
        decision: ShellFileScopeDecision::Allow,
    },
    FilePathScopeRule {
        host_tier: None,
        full_fs_toggle: None,
        path_is_traversal: Some(false),
        path_is_absolute: Some(true),
        path_in_shared_storage: None,
        path_in_app_sandbox: Some(true),
        decision: ShellFileScopeDecision::Allow,
    },
    FilePathScopeRule {
        host_tier: Some(AndroidHostTier::Root),
        full_fs_toggle: Some(true),
        path_is_traversal: Some(false),
        path_is_absolute: Some(true),
        path_in_shared_storage: None,
        path_in_app_sandbox: None,
        decision: ShellFileScopeDecision::Allow,
    },
    FilePathScopeRule {
        host_tier: Some(AndroidHostTier::Root),
        full_fs_toggle: Some(false),
        path_is_traversal: None,
        path_is_absolute: None,
        path_in_shared_storage: None,
        path_in_app_sandbox: None,
        decision: ShellFileScopeDecision::DenyScope,
    },
    FilePathScopeRule {
        host_tier: Some(AndroidHostTier::ShizukuAdb),
        full_fs_toggle: None,
        path_is_traversal: None,
        path_is_absolute: None,
        path_in_shared_storage: None,
        path_in_app_sandbox: None,
        decision: ShellFileScopeDecision::DenyScope,
    },
    FilePathScopeRule {
        host_tier: Some(AndroidHostTier::Standard),
        full_fs_toggle: None,
        path_is_traversal: None,
        path_is_absolute: None,
        path_in_shared_storage: None,
        path_in_app_sandbox: None,
        decision: ShellFileScopeDecision::DenyScope,
    },
];

#[derive(Debug, Clone, Copy)]
pub struct AndroidShellFileScopePolicyTable {
    pub shell_rules: &'static [ShellBackendAccessRule],
    pub file_rules: &'static [FilePathScopeRule],
    pub shared_storage_prefixes: &'static [&'static str],
}

pub const DEFAULT_ANDROID_SHELL_FILE_SCOPE_POLICY: AndroidShellFileScopePolicyTable =
    AndroidShellFileScopePolicyTable {
        shell_rules: ANDROID_SHELL_BACKEND_RULES,
        file_rules: ANDROID_FILE_PATH_SCOPE_RULES,
        shared_storage_prefixes: ANDROID_SHARED_STORAGE_PREFIXES,
    };

pub fn decide_shell_backend_with_table(
    table: &AndroidShellFileScopePolicyTable,
    host_tier: AndroidHostTier,
    requested_backend: &str,
) -> ShellFileScopeDecision {
    let backend = AndroidShellBackend::parse(requested_backend);
    table_engine::decide(
        table.shell_rules,
        table_engine::Mode::Ordered,
        |r| {
            r.host_tier.is_none_or(|t| t == host_tier)
                && r.backend.is_none_or(|b| b == backend)
        },
        |r| Ok(r.decision),
    )
    .ok()
    .and_then(|plan| plan.into_iter().next())
    .unwrap_or(ShellFileScopeDecision::DenyScope)
}

pub fn decide_shell_backend(
    host_tier: AndroidHostTier,
    requested_backend: &str,
) -> ShellFileScopeDecision {
    decide_shell_backend_with_table(
        &DEFAULT_ANDROID_SHELL_FILE_SCOPE_POLICY,
        host_tier,
        requested_backend,
    )
}

fn posix_path_within_prefix(path: &str, prefix: &str) -> bool {
    let trimmed = prefix.trim();
    let without_trailing = trimmed.trim_end_matches('/');
    let is_root = logic::and(!trimmed.is_empty(), without_trailing.is_empty());
    let has_exact_match = path == without_trailing;
    let has_child_match = logic::and(
        path.starts_with(without_trailing),
        path.as_bytes().get(without_trailing.len()) == Some(&b'/'),
    );
    logic::any(&[
        logic::and(is_root, path.starts_with('/')),
        logic::and(
            !without_trailing.is_empty(),
            logic::any(&[has_exact_match, has_child_match]),
        ),
    ])
}

pub fn decide_file_path_scope_with_table(
    table: &AndroidShellFileScopePolicyTable,
    host_tier: AndroidHostTier,
    full_fs_toggle: bool,
    requested_path: &str,
    app_sandbox_root: &str,
) -> ShellFileScopeDecision {
    let trimmed = requested_path.trim();
    let has_null = trimmed.contains('\0');
    let has_backslash = trimmed.contains('\\');
    let has_parent = trimmed.split('/').any(|seg| seg == "..");
    let path_is_traversal = logic::any(&[trimmed.is_empty(), has_null, has_backslash, has_parent]);
    let path_is_absolute = trimmed.starts_with('/');
    let path_in_shared_storage = logic::and(
        !path_is_traversal,
        table
            .shared_storage_prefixes
            .iter()
            .any(|prefix| posix_path_within_prefix(trimmed, prefix)),
    );
    let sandbox_trimmed = app_sandbox_root.trim();
    let path_in_app_sandbox = logic::all(&[
        !path_is_traversal,
        !sandbox_trimmed.is_empty(),
        posix_path_within_prefix(trimmed, sandbox_trimmed),
    ]);

    table_engine::decide(
        table.file_rules,
        table_engine::Mode::Ordered,
        |r| {
            r.host_tier.is_none_or(|t| t == host_tier)
                && r.full_fs_toggle.is_none_or(|v| v == full_fs_toggle)
                && r.path_is_traversal.is_none_or(|v| v == path_is_traversal)
                && r.path_is_absolute.is_none_or(|v| v == path_is_absolute)
                && r.path_in_shared_storage
                    .is_none_or(|v| v == path_in_shared_storage)
                && r.path_in_app_sandbox
                    .is_none_or(|v| v == path_in_app_sandbox)
        },
        |r| Ok(r.decision),
    )
    .ok()
    .and_then(|plan| plan.into_iter().next())
    .unwrap_or(ShellFileScopeDecision::DenyScope)
}

pub fn decide_file_path_scope(
    host_tier: AndroidHostTier,
    full_fs_toggle: bool,
    requested_path: &str,
    app_sandbox_root: &str,
) -> ShellFileScopeDecision {
    decide_file_path_scope_with_table(
        &DEFAULT_ANDROID_SHELL_FILE_SCOPE_POLICY,
        host_tier,
        full_fs_toggle,
        requested_path,
        app_sandbox_root,
    )
}

pub fn resolve_android_full_fs_enabled(tier: AndroidHostTier, requested_full_fs: bool) -> bool {
    logic::and(tier == AndroidHostTier::Root, requested_full_fs)
}

pub fn resolve_android_hub_root<'a>(
    tier: AndroidHostTier,
    full_fs_toggle: bool,
    candidate_root: &'a str,
    shared_storage_root: &'a str,
    app_sandbox_root: &str,
) -> &'a str {
    let effective_full_fs = resolve_android_full_fs_enabled(tier, full_fs_toggle);
    let decision = decide_file_path_scope(tier, effective_full_fs, candidate_root, app_sandbox_root);
    [shared_storage_root, candidate_root][usize::from(decision == ShellFileScopeDecision::Allow)]
}

pub fn check_android_file_read_allowed(
    tier: AndroidHostTier,
    full_fs_toggle: bool,
    requested_path: &str,
    app_sandbox_root: &str,
) -> Result<(), &'static str> {
    let effective_full_fs = resolve_android_full_fs_enabled(tier, full_fs_toggle);
    let decision = decide_file_path_scope(tier, effective_full_fs, requested_path, app_sandbox_root);
    let codes = [
        (ShellFileScopeDecision::Allow, Ok(())),
        (
            ShellFileScopeDecision::DenyScope,
            Err("ANDROID_FILE_SCOPE_DENIED"),
        ),
        (
            ShellFileScopeDecision::DenyTier,
            Err("ANDROID_TIER_DENIED"),
        ),
    ];
    codes
        .into_iter()
        .find_map(|(k, v)| (k == decision).then_some(v))
        .unwrap_or(Err("ANDROID_FILE_SCOPE_DENIED"))
}

#[cfg(test)]
mod tests {
    use super::*;

    const SANDBOX: &str = "/data/user/0/com.zterm.android/files";

    #[test]
    fn shell_backend_gating_respects_tier_matrix() {
        assert_eq!(
            decide_shell_backend(AndroidHostTier::Standard, "sh"),
            ShellFileScopeDecision::Allow
        );
        assert_eq!(
            decide_shell_backend(AndroidHostTier::Standard, "termux"),
            ShellFileScopeDecision::Allow
        );
        assert_eq!(
            decide_shell_backend(AndroidHostTier::Standard, "shell"),
            ShellFileScopeDecision::DenyTier
        );
        assert_eq!(
            decide_shell_backend(AndroidHostTier::Standard, "su"),
            ShellFileScopeDecision::DenyTier
        );
        assert_eq!(
            decide_shell_backend(AndroidHostTier::ShizukuAdb, "shell"),
            ShellFileScopeDecision::Allow
        );
        assert_eq!(
            decide_shell_backend(AndroidHostTier::ShizukuAdb, "su"),
            ShellFileScopeDecision::DenyTier
        );
        assert_eq!(
            decide_shell_backend(AndroidHostTier::Root, "su"),
            ShellFileScopeDecision::Allow
        );
        assert_eq!(
            decide_shell_backend(AndroidHostTier::Root, "tmux"),
            ShellFileScopeDecision::Allow
        );
        assert_eq!(
            decide_shell_backend(AndroidHostTier::Root, "powershell"),
            ShellFileScopeDecision::DenyScope
        );
        assert_eq!(
            decide_shell_backend(AndroidHostTier::Unsupported, "sh"),
            ShellFileScopeDecision::DenyTier
        );
    }

    #[test]
    fn file_path_scope_gates_traversal_shared_storage_and_root_full_fs() {
        assert_eq!(
            decide_file_path_scope(
                AndroidHostTier::Standard,
                false,
                "/storage/emulated/0/Download/a.txt",
                SANDBOX
            ),
            ShellFileScopeDecision::Allow
        );
        assert_eq!(
            decide_file_path_scope(
                AndroidHostTier::Standard,
                true,
                "/data/adb/modules",
                SANDBOX
            ),
            ShellFileScopeDecision::DenyScope
        );
        assert_eq!(
            decide_file_path_scope(
                AndroidHostTier::Standard,
                false,
                "/data/user/0/com.zterm.android/files/zterm-daemon/config.json",
                SANDBOX
            ),
            ShellFileScopeDecision::Allow
        );
        assert_eq!(
            decide_file_path_scope(
                AndroidHostTier::Root,
                false,
                "/system/etc/hosts",
                SANDBOX
            ),
            ShellFileScopeDecision::DenyScope
        );
        assert_eq!(
            decide_file_path_scope(
                AndroidHostTier::Root,
                true,
                "/system/etc/hosts",
                SANDBOX
            ),
            ShellFileScopeDecision::Allow
        );
        assert_eq!(
            decide_file_path_scope(
                AndroidHostTier::Root,
                true,
                "/storage/emulated/0/../../etc/passwd",
                SANDBOX
            ),
            ShellFileScopeDecision::DenyScope
        );
        assert_eq!(
            decide_file_path_scope(AndroidHostTier::Root, true, "relative/path", SANDBOX),
            ShellFileScopeDecision::DenyScope
        );
        assert_eq!(
            decide_file_path_scope(
                AndroidHostTier::Standard,
                false,
                "/sdcard2/other.txt",
                SANDBOX
            ),
            ShellFileScopeDecision::DenyScope
        );
        assert_eq!(
            decide_file_path_scope(
                AndroidHostTier::Standard,
                false,
                "/storage/emulated/0",
                SANDBOX
            ),
            ShellFileScopeDecision::Allow
        );
        assert_eq!(
            decide_file_path_scope(
                AndroidHostTier::Standard,
                false,
                "/storage/emulated/0/a.txt",
                SANDBOX
            ),
            ShellFileScopeDecision::Allow
        );
        assert_eq!(
            decide_file_path_scope(
                AndroidHostTier::Standard,
                false,
                "/sdcard/",
                SANDBOX
            ),
            ShellFileScopeDecision::Allow
        );
        assert_eq!(
            decide_file_path_scope(
                AndroidHostTier::Root,
                true,
                "/data/adb",
                SANDBOX
            ),
            ShellFileScopeDecision::Allow
        );
    }

    #[test]
    fn table_swap_changes_shell_and_file_scope_decisions() {
        const SWAPPED_SHELL: &[ShellBackendAccessRule] = &[ShellBackendAccessRule {
            host_tier: Some(AndroidHostTier::Standard),
            backend: Some(AndroidShellBackend::Termux),
            decision: ShellFileScopeDecision::DenyTier,
        }];
        const SWAPPED_FILE: &[FilePathScopeRule] = &[FilePathScopeRule {
            host_tier: Some(AndroidHostTier::Root),
            full_fs_toggle: Some(true),
            path_is_traversal: Some(false),
            path_is_absolute: Some(true),
            path_in_shared_storage: None,
            path_in_app_sandbox: None,
            decision: ShellFileScopeDecision::DenyScope,
        }];
        let swapped = AndroidShellFileScopePolicyTable {
            shell_rules: SWAPPED_SHELL,
            file_rules: SWAPPED_FILE,
            shared_storage_prefixes: &["/custom/share"],
        };
        assert_eq!(
            decide_shell_backend(AndroidHostTier::Standard, "termux"),
            ShellFileScopeDecision::Allow
        );
        assert_eq!(
            decide_shell_backend_with_table(&swapped, AndroidHostTier::Standard, "termux"),
            ShellFileScopeDecision::DenyTier
        );
        assert_eq!(
            decide_file_path_scope(AndroidHostTier::Root, true, "/system/etc/hosts", SANDBOX),
            ShellFileScopeDecision::Allow
        );
        assert_eq!(
            decide_file_path_scope_with_table(
                &swapped,
                AndroidHostTier::Root,
                true,
                "/system/etc/hosts",
                SANDBOX
            ),
            ShellFileScopeDecision::DenyScope
        );
    }

    #[test]
    fn full_fs_env_gate_only_honors_root_tier_and_fails_closed_otherwise() {
        let shared = "/storage/emulated/0/zterm-hub";
        assert!(!resolve_android_full_fs_enabled(AndroidHostTier::Standard, true));
        assert!(!resolve_android_full_fs_enabled(AndroidHostTier::ShizukuAdb, true));
        assert!(!resolve_android_full_fs_enabled(AndroidHostTier::Root, false));
        assert!(resolve_android_full_fs_enabled(AndroidHostTier::Root, true));

        // Tier 0/1 must fail closed to shared storage root even when full_fs_toggle=true
        assert_eq!(
            resolve_android_hub_root(AndroidHostTier::Standard, true, "/data/adb", shared, SANDBOX),
            shared
        );
        assert_eq!(
            resolve_android_hub_root(AndroidHostTier::ShizukuAdb, true, "/system/etc", shared, SANDBOX),
            shared
        );
        // Root with toggle off also fails closed
        assert_eq!(
            resolve_android_hub_root(AndroidHostTier::Root, false, "/data/adb", shared, SANDBOX),
            shared
        );
        // Root with toggle on allows full path
        assert_eq!(
            resolve_android_hub_root(AndroidHostTier::Root, true, "/data/adb", shared, SANDBOX),
            "/data/adb"
        );
        assert_eq!(
            check_android_file_read_allowed(AndroidHostTier::Standard, true, "/system/etc/hosts", SANDBOX),
            Err("ANDROID_FILE_SCOPE_DENIED")
        );
        assert_eq!(
            check_android_file_read_allowed(AndroidHostTier::Root, true, "/system/etc/hosts", SANDBOX),
            Ok(())
        );
    }
}
