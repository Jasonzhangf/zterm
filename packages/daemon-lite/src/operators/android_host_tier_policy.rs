// @chip:circuit-pure
//! Pure Android host privilege tier resolution policy (no filesystem or process IO).
//!
//! Resolves `Unsupported | Standard | ShizukuAdb | Root` from observed runtime
//! facts via declarative static tables (`table_engine::decide`).

use pipeline_runtime::operators::{logic, lut};
use serde::{Deserialize, Serialize};

pub const MIN_ANDROID_HOST_API_LEVEL: u32 = 29;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum AndroidHostTier {
    Unsupported,
    Standard,
    ShizukuAdb,
    Root,
}

pub(crate) fn parse_ascii_lower_enum<T: Copy>(
    rows: &[(&str, T)],
    raw: &str,
    default: T,
) -> T {
    let trimmed = raw.trim().to_ascii_lowercase();
    lut::map_key_or(rows, &trimmed.as_str(), default).unwrap_or(default)
}

const ANDROID_HOST_TIER_PARSE_ROWS: &[(&str, AndroidHostTier)] = &[
    ("standard", AndroidHostTier::Standard),
    ("shizuku-adb", AndroidHostTier::ShizukuAdb),
    ("shizuku", AndroidHostTier::ShizukuAdb),
    ("adb", AndroidHostTier::ShizukuAdb),
    ("root", AndroidHostTier::Root),
];

impl AndroidHostTier {
    pub fn as_str(self) -> &'static str {
        let rows = [
            (AndroidHostTier::Unsupported, "unsupported"),
            (AndroidHostTier::Standard, "standard"),
            (AndroidHostTier::ShizukuAdb, "shizuku-adb"),
            (AndroidHostTier::Root, "root"),
        ];
        lut::map_key_or(&rows, &self, "unsupported").unwrap_or("unsupported")
    }

    pub fn parse(raw: &str) -> AndroidHostTier {
        parse_ascii_lower_enum(
            ANDROID_HOST_TIER_PARSE_ROWS,
            raw,
            AndroidHostTier::Standard,
        )
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum TierDegradeReason {
    None,
    ApiLevelBelowMinimum,
    RootUnavailable,
    ShizukuOrAdbUnavailable,
    AccessibilityUnavailable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AndroidHostTierFacts {
    pub api_level: u32,
    pub accessibility_ready: bool,
    pub shizuku_ready: bool,
    pub adb_worker_ready: bool,
    pub root_ready: bool,
    pub module_installed: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AndroidHostTierDecision {
    pub tier: AndroidHostTier,
    pub unlock_supported: bool,
    pub privacy_screen_off_supported: bool,
    pub lockscreen_capture_supported: bool,
    pub root_module_installed: bool,
    pub degrade_reason: TierDegradeReason,
    pub capabilities: &'static [&'static str],
}

#[derive(Debug, Clone, Copy)]
pub struct AndroidHostTierRule {
    pub api_supported: Option<bool>,
    pub root_ready: Option<bool>,
    pub shizuku_ready: Option<bool>,
    pub adb_worker_ready: Option<bool>,
    pub accessibility_ready: Option<bool>,
    pub tier: AndroidHostTier,
    pub unlock_supported: bool,
    pub privacy_screen_off_supported: bool,
    pub lockscreen_capture_supported: bool,
    pub degrade_reason: TierDegradeReason,
    pub capabilities: &'static [&'static str],
}

const UNSUPPORTED_CAPS: &[&str] = &[];
const STANDARD_BASIC_CAPS: &[&str] = &[
    "remote-window-stream",
    "android-host",
    "remote-shell",
    "file-hub",
    "clipboard-hub",
];
const STANDARD_A11Y_CAPS: &[&str] = &[
    "remote-window-stream",
    "android-host",
    "remote-shell",
    "file-hub",
    "clipboard-hub",
    "remote-cu",
    "accessibility-input",
];
const SHIZUKU_ADB_CAPS: &[&str] = &[
    "remote-window-stream",
    "android-host",
    "remote-shell",
    "file-hub",
    "clipboard-hub",
    "remote-cu",
    "privacy-screen-off",
    "shizuku-adb-input",
];
const ROOT_CAPS: &[&str] = &[
    "remote-window-stream",
    "android-host",
    "remote-shell",
    "file-hub",
    "clipboard-hub",
    "remote-cu",
    "remote-unlock",
    "privacy-screen-off",
    "lockscreen-capture",
    "root-uinput",
];

// @table:decisions id=daemon_lite.android_host_tier_rules object=AndroidHostTierPolicy module=daemon_lite
pub const ANDROID_HOST_TIER_RULES: &[AndroidHostTierRule] = &[
    AndroidHostTierRule {
        api_supported: Some(false),
        root_ready: None,
        shizuku_ready: None,
        adb_worker_ready: None,
        accessibility_ready: None,
        tier: AndroidHostTier::Unsupported,
        unlock_supported: false,
        privacy_screen_off_supported: false,
        lockscreen_capture_supported: false,
        degrade_reason: TierDegradeReason::ApiLevelBelowMinimum,
        capabilities: UNSUPPORTED_CAPS,
    },
    AndroidHostTierRule {
        api_supported: Some(true),
        root_ready: Some(true),
        shizuku_ready: None,
        adb_worker_ready: None,
        accessibility_ready: None,
        tier: AndroidHostTier::Root,
        unlock_supported: true,
        privacy_screen_off_supported: true,
        lockscreen_capture_supported: true,
        degrade_reason: TierDegradeReason::None,
        capabilities: ROOT_CAPS,
    },
    AndroidHostTierRule {
        api_supported: Some(true),
        root_ready: Some(false),
        shizuku_ready: Some(true),
        adb_worker_ready: None,
        accessibility_ready: None,
        tier: AndroidHostTier::ShizukuAdb,
        unlock_supported: false,
        privacy_screen_off_supported: true,
        lockscreen_capture_supported: false,
        degrade_reason: TierDegradeReason::RootUnavailable,
        capabilities: SHIZUKU_ADB_CAPS,
    },
    AndroidHostTierRule {
        api_supported: Some(true),
        root_ready: Some(false),
        shizuku_ready: Some(false),
        adb_worker_ready: Some(true),
        accessibility_ready: None,
        tier: AndroidHostTier::ShizukuAdb,
        unlock_supported: false,
        privacy_screen_off_supported: true,
        lockscreen_capture_supported: false,
        degrade_reason: TierDegradeReason::RootUnavailable,
        capabilities: SHIZUKU_ADB_CAPS,
    },
    AndroidHostTierRule {
        api_supported: Some(true),
        root_ready: Some(false),
        shizuku_ready: Some(false),
        adb_worker_ready: Some(false),
        accessibility_ready: Some(true),
        tier: AndroidHostTier::Standard,
        unlock_supported: false,
        privacy_screen_off_supported: false,
        lockscreen_capture_supported: false,
        degrade_reason: TierDegradeReason::ShizukuOrAdbUnavailable,
        capabilities: STANDARD_A11Y_CAPS,
    },
    AndroidHostTierRule {
        api_supported: Some(true),
        root_ready: Some(false),
        shizuku_ready: Some(false),
        adb_worker_ready: Some(false),
        accessibility_ready: Some(false),
        tier: AndroidHostTier::Standard,
        unlock_supported: false,
        privacy_screen_off_supported: false,
        lockscreen_capture_supported: false,
        degrade_reason: TierDegradeReason::AccessibilityUnavailable,
        capabilities: STANDARD_BASIC_CAPS,
    },
];

#[derive(Debug, Clone, Copy)]
pub struct AndroidHostTierPolicyTable {
    pub min_api_level: u32,
    pub rules: &'static [AndroidHostTierRule],
}

pub const DEFAULT_ANDROID_HOST_TIER_POLICY: AndroidHostTierPolicyTable =
    AndroidHostTierPolicyTable {
        min_api_level: MIN_ANDROID_HOST_API_LEVEL,
        rules: ANDROID_HOST_TIER_RULES,
    };

pub fn resolve_android_host_tier_with_table(
    table: &AndroidHostTierPolicyTable,
    facts: AndroidHostTierFacts,
) -> AndroidHostTierDecision {
    let api_supported = facts.api_level >= table.min_api_level;
    let fallback = AndroidHostTierDecision {
        tier: AndroidHostTier::Unsupported,
        unlock_supported: false,
        privacy_screen_off_supported: false,
        lockscreen_capture_supported: false,
        root_module_installed: false,
        degrade_reason: TierDegradeReason::ApiLevelBelowMinimum,
        capabilities: UNSUPPORTED_CAPS,
    };
    table_engine::decide(
        table.rules,
        table_engine::Mode::Ordered,
        |r| {
            r.api_supported.is_none_or(|v| v == api_supported)
                && r.root_ready.is_none_or(|v| v == facts.root_ready)
                && r.shizuku_ready.is_none_or(|v| v == facts.shizuku_ready)
                && r.adb_worker_ready.is_none_or(|v| v == facts.adb_worker_ready)
                && r.accessibility_ready
                    .is_none_or(|v| v == facts.accessibility_ready)
        },
        |r| {
            Ok(AndroidHostTierDecision {
                tier: r.tier,
                unlock_supported: r.unlock_supported,
                privacy_screen_off_supported: r.privacy_screen_off_supported,
                lockscreen_capture_supported: r.lockscreen_capture_supported,
                root_module_installed: logic::and(
                    r.tier == AndroidHostTier::Root,
                    facts.module_installed,
                ),
                degrade_reason: r.degrade_reason,
                capabilities: r.capabilities,
            })
        },
    )
    .ok()
    .and_then(|plan| plan.into_iter().next())
    .unwrap_or(fallback)
}

pub fn resolve_android_host_tier(facts: AndroidHostTierFacts) -> AndroidHostTierDecision {
    resolve_android_host_tier_with_table(&DEFAULT_ANDROID_HOST_TIER_POLICY, facts)
}

#[derive(Debug, Clone, Copy)]
pub struct ShellBackendAdvertiseRule {
    pub backend: &'static str,
    pub tier_supported: AndroidHostTier,
    pub requires_termux: bool,
    pub requires_tmux: bool,
}

// @table:decisions id=daemon_lite.android_shell_advertise_rules object=AndroidHostTierPolicy module=daemon_lite
pub const ANDROID_SHELL_ADVERTISE_RULES: &[ShellBackendAdvertiseRule] = &[
    ShellBackendAdvertiseRule {
        backend: "sh",
        tier_supported: AndroidHostTier::Standard,
        requires_termux: false,
        requires_tmux: false,
    },
    ShellBackendAdvertiseRule {
        backend: "termux",
        tier_supported: AndroidHostTier::Standard,
        requires_termux: true,
        requires_tmux: false,
    },
    ShellBackendAdvertiseRule {
        backend: "sh",
        tier_supported: AndroidHostTier::ShizukuAdb,
        requires_termux: false,
        requires_tmux: false,
    },
    ShellBackendAdvertiseRule {
        backend: "termux",
        tier_supported: AndroidHostTier::ShizukuAdb,
        requires_termux: true,
        requires_tmux: false,
    },
    ShellBackendAdvertiseRule {
        backend: "shell",
        tier_supported: AndroidHostTier::ShizukuAdb,
        requires_termux: false,
        requires_tmux: false,
    },
    ShellBackendAdvertiseRule {
        backend: "sh",
        tier_supported: AndroidHostTier::Root,
        requires_termux: false,
        requires_tmux: false,
    },
    ShellBackendAdvertiseRule {
        backend: "termux",
        tier_supported: AndroidHostTier::Root,
        requires_termux: true,
        requires_tmux: false,
    },
    ShellBackendAdvertiseRule {
        backend: "su",
        tier_supported: AndroidHostTier::Root,
        requires_termux: false,
        requires_tmux: false,
    },
    ShellBackendAdvertiseRule {
        backend: "tmux",
        tier_supported: AndroidHostTier::Root,
        requires_termux: false,
        requires_tmux: true,
    },
];

pub fn shell_backends_for_tier(
    tier: AndroidHostTier,
    termux_available: bool,
    tmux_available: bool,
) -> Vec<&'static str> {
    ANDROID_SHELL_ADVERTISE_RULES
        .iter()
        .filter(|r| {
            logic::all(&[
                r.tier_supported == tier,
                logic::or(!r.requires_termux, termux_available),
                logic::or(!r.requires_tmux, tmux_available),
            ])
        })
        .map(|r| r.backend)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_all_tiers_and_degrade_reasons_from_default_table() {
        let below = resolve_android_host_tier(AndroidHostTierFacts {
            api_level: 28,
            accessibility_ready: true,
            shizuku_ready: true,
            adb_worker_ready: true,
            root_ready: true,
            module_installed: true,
        });
        assert_eq!(below.tier, AndroidHostTier::Unsupported);
        assert_eq!(below.degrade_reason, TierDegradeReason::ApiLevelBelowMinimum);
        assert!(!below.unlock_supported);
        assert!(!below.root_module_installed);

        let root = resolve_android_host_tier(AndroidHostTierFacts {
            api_level: 34,
            accessibility_ready: false,
            shizuku_ready: false,
            adb_worker_ready: false,
            root_ready: true,
            module_installed: true,
        });
        assert_eq!(root.tier, AndroidHostTier::Root);
        assert!(root.unlock_supported);
        assert!(root.privacy_screen_off_supported);
        assert!(root.lockscreen_capture_supported);
        assert!(root.root_module_installed);
        assert_eq!(root.degrade_reason, TierDegradeReason::None);

        let shizuku = resolve_android_host_tier(AndroidHostTierFacts {
            api_level: 34,
            accessibility_ready: true,
            shizuku_ready: true,
            adb_worker_ready: false,
            root_ready: false,
            module_installed: false,
        });
        assert_eq!(shizuku.tier, AndroidHostTier::ShizukuAdb);
        assert!(shizuku.privacy_screen_off_supported);
        assert!(!shizuku.unlock_supported);
        assert_eq!(shizuku.degrade_reason, TierDegradeReason::RootUnavailable);

        let adb = resolve_android_host_tier(AndroidHostTierFacts {
            api_level: 29,
            accessibility_ready: false,
            shizuku_ready: false,
            adb_worker_ready: true,
            root_ready: false,
            module_installed: false,
        });
        assert_eq!(adb.tier, AndroidHostTier::ShizukuAdb);

        let std_a11y = resolve_android_host_tier(AndroidHostTierFacts {
            api_level: 33,
            accessibility_ready: true,
            shizuku_ready: false,
            adb_worker_ready: false,
            root_ready: false,
            module_installed: false,
        });
        assert_eq!(std_a11y.tier, AndroidHostTier::Standard);
        assert_eq!(
            std_a11y.degrade_reason,
            TierDegradeReason::ShizukuOrAdbUnavailable
        );
        assert!(std_a11y.capabilities.contains(&"accessibility-input"));

        let std_basic = resolve_android_host_tier(AndroidHostTierFacts {
            api_level: 33,
            accessibility_ready: false,
            shizuku_ready: false,
            adb_worker_ready: false,
            root_ready: false,
            module_installed: false,
        });
        assert_eq!(std_basic.tier, AndroidHostTier::Standard);
        assert_eq!(
            std_basic.degrade_reason,
            TierDegradeReason::AccessibilityUnavailable
        );
        assert!(!std_basic.capabilities.contains(&"remote-cu"));
    }

    #[test]
    fn table_swap_changes_resolved_tier_and_api_floor() {
        const SWAPPED_RULES: &[AndroidHostTierRule] = &[AndroidHostTierRule {
            api_supported: Some(true),
            root_ready: Some(true),
            shizuku_ready: None,
            adb_worker_ready: None,
            accessibility_ready: None,
            tier: AndroidHostTier::ShizukuAdb,
            unlock_supported: false,
            privacy_screen_off_supported: true,
            lockscreen_capture_supported: false,
            degrade_reason: TierDegradeReason::RootUnavailable,
            capabilities: SHIZUKU_ADB_CAPS,
        }];
        let swapped = AndroidHostTierPolicyTable {
            min_api_level: 31,
            rules: SWAPPED_RULES,
        };
        let facts = AndroidHostTierFacts {
            api_level: 34,
            accessibility_ready: true,
            shizuku_ready: false,
            adb_worker_ready: false,
            root_ready: true,
            module_installed: true,
        };
        assert_eq!(resolve_android_host_tier(facts).tier, AndroidHostTier::Root);
        assert_eq!(
            resolve_android_host_tier_with_table(&swapped, facts).tier,
            AndroidHostTier::ShizukuAdb
        );
        let api30 = AndroidHostTierFacts {
            api_level: 30,
            ..facts
        };
        assert_eq!(
            resolve_android_host_tier(api30).tier,
            AndroidHostTier::Root
        );
        assert_eq!(
            resolve_android_host_tier_with_table(&swapped, api30).tier,
            AndroidHostTier::Unsupported
        );
    }

    #[test]
    fn shell_backends_follow_tier_and_availability() {
        assert_eq!(shell_backends_for_tier(AndroidHostTier::Standard, false, true), vec!["sh"]);
        assert_eq!(
            shell_backends_for_tier(AndroidHostTier::Standard, true, false),
            vec!["sh", "termux"]
        );
        assert_eq!(
            shell_backends_for_tier(AndroidHostTier::ShizukuAdb, false, false),
            vec!["sh", "shell"]
        );
        assert_eq!(
            shell_backends_for_tier(AndroidHostTier::Root, true, true),
            vec!["sh", "termux", "su", "tmux"]
        );
        assert!(shell_backends_for_tier(AndroidHostTier::Unsupported, true, true).is_empty());
    }
}
