// @chip:circuit-pure
//! Pure remembered stream target and canonical app identity policy (`window.*`).
//!
//! Migrated from `packages/shared/src/remote-window/last-stream-target.ts`.
//! Zero IO: storage/JSON persistence and default-target picker callbacks stay in
//! the TypeScript shell; canonical app naming, identity comparison, candidate
//! ranking, remembered/saved target matching and recovery selection evaluate
//! through `pipeline_runtime` cold tables and chips exported via `network_wasm`.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::operators::{identity, logic};
use pipeline_runtime::operators::mux;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

// ---------------------------------------------------------------------------
// Cold policy tables
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CanonicalAppAliasRule {
    pub canonical_key: &'static str,
    pub canonical_name: &'static str,
    pub aliases: &'static [&'static str],
    pub bundle_ids: &'static [&'static str],
}

// @table:decisions object=CanonicalAppAliasRule module=zterm_network
pub const CANONICAL_APP_ALIAS_RULES: &[CanonicalAppAliasRule] = &[
    CanonicalAppAliasRule {
        canonical_key: "antigravity",
        canonical_name: "Antigravity",
        aliases: &["antigravity", "anti gravity", "anti-gravity", "anti_gravity"],
        bundle_ids: &["com.google.antigravity", "com.antigravity.app"],
    },
    CanonicalAppAliasRule {
        canonical_key: "gemini-desktop",
        canonical_name: "Gemini Desktop",
        aliases: &["gemini", "gemini desktop", "gemini-desktop", "google gemini"],
        bundle_ids: &["com.google.gemini", "com.gemini.desktop"],
    },
    CanonicalAppAliasRule {
        canonical_key: "google-chrome",
        canonical_name: "Google Chrome",
        aliases: &["google chrome", "chrome", "google-chrome", "chromium", "google-chrome-stable"],
        bundle_ids: &["com.google.chrome", "org.chromium.chromium", "google-chrome", "chromium"],
    },
    CanonicalAppAliasRule {
        canonical_key: "iterm2",
        canonical_name: "iTerm",
        aliases: &["iterm", "iterm2", "iterm 2"],
        bundle_ids: &["com.googlecode.iterm2"],
    },
    CanonicalAppAliasRule {
        canonical_key: "wechat",
        canonical_name: "WeChat",
        aliases: &["wechat", "weixin", "微信"],
        bundle_ids: &["com.tencent.xinwechat"],
    },
    CanonicalAppAliasRule {
        canonical_key: "visual-studio-code",
        canonical_name: "Visual Studio Code",
        aliases: &["visual studio code", "vscode", "vs code", "code"],
        bundle_ids: &["com.microsoft.vscode", "code"],
    },
    CanonicalAppAliasRule {
        canonical_key: "zterm",
        canonical_name: "ZTerm",
        aliases: &["zterm", "zterm mac", "zterm-mac"],
        bundle_ids: &["com.zterm.mac", "com.jsonstudio.zterm"],
    },
    CanonicalAppAliasRule {
        canonical_key: "cursor",
        canonical_name: "Cursor",
        aliases: &["cursor"],
        bundle_ids: &["com.todesktop.230313mzl4w4u92", "cursor"],
    },
    CanonicalAppAliasRule {
        canonical_key: "finder",
        canonical_name: "Finder",
        aliases: &["finder", "访达"],
        bundle_ids: &["com.apple.finder"],
    },
    CanonicalAppAliasRule {
        canonical_key: "deepseek-harness",
        canonical_name: "DeepSeek Harness",
        aliases: &["deepseek harness", "deepseek-harness"],
        bundle_ids: &[],
    },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StreamTargetRecoveryRule {
    pub fact: &'static str,
    pub op: &'static str,
}

// @table:decisions object=StreamTargetRecoveryPolicy module=zterm_network
pub const STREAM_TARGET_RECOVERY_RULES: &[StreamTargetRecoveryRule] = &[
    StreamTargetRecoveryRule { fact: "explicitlyStopped", op: "suppress_auto_select" },
    StreamTargetRecoveryRule { fact: "hasExactListedActiveTarget", op: "keep_active_target" },
    StreamTargetRecoveryRule { fact: "hasUniqueRememberedMatch", op: "select_remembered_target" },
    StreamTargetRecoveryRule { fact: "hasAmbiguousRememberedCandidates", op: "await_user_selection" },
    StreamTargetRecoveryRule { fact: "allowDefaultTarget", op: "select_default_target" },
    StreamTargetRecoveryRule { fact: "noMatch", op: "await_user_selection" },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TargetMatchRule {
    pub id: &'static str,
}

// @table:decisions object=RememberedTargetMatchRules module=zterm_network
pub const REMEMBERED_TARGET_MATCH_RULES: &[TargetMatchRule] = &[
    TargetMatchRule { id: "exact-on-screen-id" },
    TargetMatchRule { id: "desktop-display" },
    TargetMatchRule { id: "owner-and-title-on-screen" },
    TargetMatchRule { id: "owner-only-on-screen" },
    TargetMatchRule { id: "exact-off-screen-id" },
    TargetMatchRule { id: "owner-and-title" },
    TargetMatchRule { id: "owner-only" },
];

// @table:decisions object=SavedSessionTargetMatchRules module=zterm_network
pub const SAVED_SESSION_TARGET_MATCH_RULES: &[TargetMatchRule] = &[
    TargetMatchRule { id: "exact-on-screen-id" },
    TargetMatchRule { id: "bundle-and-title-on-screen" },
    TargetMatchRule { id: "bundle-only-on-screen" },
    TargetMatchRule { id: "exact-off-screen-id" },
    TargetMatchRule { id: "bundle-and-title" },
    TargetMatchRule { id: "bundle-only" },
];

#[derive(Debug, Clone, Copy)]
pub struct LastStreamTargetColdPolicy {
    pub aliases: &'static [CanonicalAppAliasRule],
    pub recovery_rules: &'static [StreamTargetRecoveryRule],
    pub remembered_rules: &'static [TargetMatchRule],
    pub saved_rules: &'static [TargetMatchRule],
}

pub const DEFAULT_LAST_STREAM_TARGET_COLD_POLICY: LastStreamTargetColdPolicy =
    LastStreamTargetColdPolicy {
        aliases: CANONICAL_APP_ALIAS_RULES,
        recovery_rules: STREAM_TARGET_RECOVERY_RULES,
        remembered_rules: REMEMBERED_TARGET_MATCH_RULES,
        saved_rules: SAVED_SESSION_TARGET_MATCH_RULES,
    };

// ---------------------------------------------------------------------------
// Wire structs
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CanonicalAppQuery {
    #[serde(default)]
    pub target_ref: Option<String>,
    #[serde(default)]
    pub app_bundle_id: Option<String>,
    #[serde(default)]
    pub app_name: Option<String>,
    #[serde(default)]
    pub owner_name: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PolicyVideoTarget {
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub app_bundle_id: Option<String>,
    #[serde(default)]
    pub owner_name: Option<String>,
    #[serde(default)]
    pub pid: Option<i64>,
    #[serde(default)]
    pub window_id: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub is_on_screen: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PolicyInputTarget {
    #[serde(default)]
    pub kind: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PolicyTarget {
    #[serde(default)]
    pub stream_target_id: String,
    #[serde(default)]
    pub video_target: Option<PolicyVideoTarget>,
    #[serde(default)]
    pub input_target: Option<PolicyInputTarget>,
    #[serde(default)]
    pub composite_windows: Option<Vec<serde_json::Value>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppNameRequest {
    #[serde(default)]
    pub raw_name_or_owner: Option<String>,
    #[serde(default)]
    pub bundle_id: Option<String>,
    #[serde(default)]
    pub normalize: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppNameOutcome {
    pub value: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppIdentityMatchesRequest {
    #[serde(default)]
    pub saved: CanonicalAppQuery,
    #[serde(default)]
    pub current: CanonicalAppQuery,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppIdentityMatchesOutcome {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolveCanonicalAppTargetRequest {
    #[serde(default)]
    pub saved: CanonicalAppQuery,
    #[serde(default)]
    pub targets: Vec<PolicyTarget>,
    #[serde(default)]
    pub reserved: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolveCanonicalAppTargetOutcome {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_index: Option<usize>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TargetMatchQuery {
    #[serde(default)]
    pub stream_target_id: String,
    #[serde(default)]
    pub app_bundle_id: Option<String>,
    #[serde(default)]
    pub owner_name: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub is_desktop: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetMatchRequest {
    /// "remembered" or "saved"
    pub kind: String,
    #[serde(default)]
    pub targets: Vec<PolicyTarget>,
    #[serde(default)]
    pub query: Option<TargetMatchQuery>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetMatchOutcome {
    /// "matched" | "ambiguous" | "none"
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_index: Option<usize>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub candidate_indices: Vec<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rule_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SelectionDecisionRequest {
    #[serde(default)]
    pub targets: Vec<PolicyTarget>,
    #[serde(default)]
    pub active_target_id: Option<String>,
    #[serde(default)]
    pub remembered: Option<TargetMatchQuery>,
    #[serde(default)]
    pub explicitly_stopped: Option<bool>,
    #[serde(default)]
    pub allow_default_fallback: Option<bool>,
    #[serde(default)]
    pub has_default_picker: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SelectionDecisionOutcome {
    pub op: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_index: Option<usize>,
}

// ---------------------------------------------------------------------------
// Branchless pure helpers
// ---------------------------------------------------------------------------

fn normalize_key(raw: Option<&str>) -> String {
    raw.unwrap_or("").trim().to_lowercase()
}

fn normalize_bundle(raw: Option<&str>) -> String {
    let bundle = raw.unwrap_or("").trim().to_lowercase();
    mux::mux2_lazy(
        logic::or(!bundle.is_empty(), false),
        (),
        |_| mux::mux2_owned(bundle == "unknown-app", String::new(), bundle),
        |_| String::new(),
    )
}

fn clean_app_name_candidate(value: Option<&str>) -> String {
    let trimmed = value.unwrap_or("").trim();
    let core = mux::mux2_lazy(trimmed
        .contains(" · "), (), |_| trimmed.split(" · ").next().unwrap_or("").trim(), |_| trimmed);
    let lower = core.to_lowercase();
    let suffix_len = lower
        .ends_with(".app")
        .then_some(4usize)
        .or(lower.ends_with(".exe").then_some(4usize))
        .unwrap_or(0usize);
    core[..core.len().saturating_sub(suffix_len)].trim().to_string()
}

fn collapse_app_token(value: &str) -> String {
    value
        .trim()
        .to_lowercase()
        .split(|c: char| c.is_whitespace() || c == '_' || c == '-')
        .filter(|segment| !segment.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

fn remove_spaces(value: &str) -> String {
    value.chars().filter(|c| !c.is_whitespace()).collect()
}

fn lookup_canonical_app_rule(
    cold: &LastStreamTargetColdPolicy,
    app_name_or_owner: Option<&str>,
    bundle_id: Option<&str>,
) -> Option<&'static CanonicalAppAliasRule> {
    let cleaned_bundle = normalize_bundle(bundle_id);
    let by_bundle = mux::mux2_lazy((!cleaned_bundle.is_empty()), (), |_| Some( {
            cold.aliases
                .iter()
                .find(|rule| rule.bundle_ids.contains(&cleaned_bundle.as_str()))
        }), |_| None)
        .flatten();
    let cleaned_name = clean_app_name_candidate(app_name_or_owner);
    let collapsed = collapse_app_token(&cleaned_name);
    let compact = remove_spaces(&collapsed);
    let by_name = mux::mux2_lazy((!cleaned_name.is_empty()), (), |_| Some( {
            cold.aliases.iter().find(|rule| {
                rule.aliases.iter().any(|alias| {
                    let alias_collapsed = collapse_app_token(alias);
                    logic::or(
                        identity::key_eq(&alias_collapsed, &collapsed),
                        identity::key_eq(&remove_spaces(&alias_collapsed), &compact),
                    )
                })
            })
        }), |_| None)
        .flatten();
    by_bundle.or(by_name)
}

fn has_digit_colon_prefix(value: &str, prefix: &str) -> bool {
    value
        .strip_prefix(prefix)
        .map(|rest| {
            let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
            logic::and(!digits.is_empty(), rest[digits.len()..].starts_with(':'))
        })
        .unwrap_or(false)
}

fn is_meta_window_name(cleaned: &str) -> bool {
    let lower = cleaned.to_lowercase();
    logic::or(
        logic::or(
            logic::or(
                lower.starts_with("display:"),
                lower.starts_with("composite:"),
            ),
            lower.starts_with("browser:auto"),
        ),
        has_digit_colon_prefix(&lower, "app-window:"),
    )
}

fn extract_canonical_app_name(
    cold: &LastStreamTargetColdPolicy,
    raw_name_or_owner: Option<&str>,
    bundle_id: Option<&str>,
) -> String {
    let cleaned = clean_app_name_candidate(raw_name_or_owner);
    let by_bundle = lookup_canonical_app_rule(cold, None, bundle_id);
    let fallback = by_bundle
        .map(|rule| rule.canonical_name.to_string())
        .unwrap_or_default();
    mux::mux2_lazy(logic::and(!cleaned.is_empty(), !is_meta_window_name(&cleaned)), (), |_| cleaned.clone(), |_| fallback)
}

fn normalize_canonical_app_name(
    cold: &LastStreamTargetColdPolicy,
    raw_name_or_owner: Option<&str>,
    bundle_id: Option<&str>,
) -> String {
    let rule = lookup_canonical_app_rule(cold, raw_name_or_owner, bundle_id);
    let cleaned = extract_canonical_app_name(cold, raw_name_or_owner, bundle_id);
    mux::mux_opt_lazy(rule.map(|r| r.canonical_key.to_string()), |value| value, || {
        mux::mux2_lazy((!cleaned.is_empty()), (), |_| Some( collapse_app_token(&cleaned).replace(' ', "-")), |_| None)
            .unwrap_or_default()
    })
}

fn extract_tail_owner_from_title(title: Option<&str>) -> String {
    let raw = title.unwrap_or("").trim();
    mux::mux_opt_lazy(raw.rfind(" — ")
        .map(|idx| raw[idx + " — ".len()..].trim().to_string()), |value| Some(value), || {
            raw.rfind(" - ")
                .map(|idx| raw[idx + " - ".len()..].trim().to_string())
        })
        .unwrap_or_default()
}

fn is_non_app_window_ref(target_ref: Option<&str>) -> bool {
    target_ref
        .map(|value| {
            logic::or(
                logic::or(value.starts_with("app-window:0:"), value.starts_with("display:")),
                value.starts_with("desktop:"),
            )
        })
        .unwrap_or(false)
}

fn title_owner_prefix(title: Option<&str>) -> String {
    title
        .filter(|value| value.contains(" · "))
        .and_then(|value| value.split(" · ").next())
        .unwrap_or("")
        .trim()
        .to_string()
}

fn explicit_app_raw(query: &CanonicalAppQuery) -> String {
    mux::mux_opt_lazy(query
        .app_name
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty()), |value| Some(value), || {
            query
                .owner_name
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
        })
        .map(str::to_string)
        .unwrap_or(title_owner_prefix(query.title.as_deref()))
}

fn app_identity_matches(
    cold: &LastStreamTargetColdPolicy,
    saved: &CanonicalAppQuery,
    current: &CanonicalAppQuery,
) -> Option<bool> {
    let non_app = logic::or(
        is_non_app_window_ref(saved.target_ref.as_deref()),
        is_non_app_window_ref(current.target_ref.as_deref()),
    );
    let saved_bundle = normalize_bundle(saved.app_bundle_id.as_deref());
    let current_bundle = normalize_bundle(current.app_bundle_id.as_deref());
    let saved_explicit = explicit_app_raw(saved);
    let current_explicit = explicit_app_raw(current);
    let saved_key = normalize_canonical_app_name(cold, Some(&saved_explicit), Some(&saved_bundle));
    let current_key =
        normalize_canonical_app_name(cold, Some(&current_explicit), Some(&current_bundle));

    let both_keys = logic::and(!saved_key.is_empty(), !current_key.is_empty());
    let both_bundles = logic::and(!saved_bundle.is_empty(), !current_bundle.is_empty());
    let tail_owner = extract_tail_owner_from_title(saved.title.as_deref());
    let tail_matches = logic::and(
        logic::and(!tail_owner.is_empty(), !current_key.is_empty()),
        identity::key_eq(&normalize_canonical_app_name(cold, Some(&tail_owner), None), &current_key),
    );
    let title_text = saved.title.as_deref().unwrap_or("").trim();
    let title_only_matches = logic::and(
        logic::and(saved_explicit.is_empty(), !title_text.is_empty()),
        logic::and(
            !current_key.is_empty(),
            identity::key_eq(&normalize_canonical_app_name(cold, Some(title_text), None), &current_key),
        ),
    );

    mux::mux2_lazy((!non_app), (), |_| Some( {
            both_keys
                .then_some(identity::key_eq(&saved_key, &current_key))
                .or(both_bundles.then_some(identity::key_eq(&saved_bundle, &current_bundle)))
                .or(logic::or(tail_matches, title_only_matches).then_some(true))
        }), |_| None)
        .flatten()
}

fn video_target(target: &PolicyTarget) -> Option<&PolicyVideoTarget> {
    target.video_target.as_ref()
}

fn target_identity_query(target: &PolicyTarget) -> CanonicalAppQuery {
    let vt = video_target(target);
    CanonicalAppQuery {
        target_ref: Some(target.stream_target_id.clone()),
        app_bundle_id: vt.and_then(|v| v.app_bundle_id.clone()),
        app_name: None,
        owner_name: vt.and_then(|v| v.owner_name.clone()),
        title: vt.and_then(|v| v.title.clone()),
    }
}

fn is_desktop_display_target(target: &PolicyTarget) -> bool {
    let vt = video_target(target);
    let kind_desktop = vt.and_then(|v| v.kind.as_deref()).map(|k| k == "desktop").unwrap_or(false);
    let input_desktop = target
        .input_target
        .as_ref()
        .and_then(|input| input.kind.as_deref())
        .map(|k| k == "desktop-display")
        .unwrap_or(false);
    let display_window = vt
        .and_then(|v| v.window_id.as_deref())
        .map(|id| id.starts_with("display:"))
        .unwrap_or(false);
    let bundle_desktop = vt
        .and_then(|v| v.app_bundle_id.as_deref())
        .map(|id| id == "com.zterm.desktop")
        .unwrap_or(false);
    logic::or(logic::or(kind_desktop, input_desktop), logic::or(display_window, bundle_desktop))
}

fn target_is_eligible(target: &PolicyTarget, reserved: &HashSet<String>) -> bool {
    let vt = video_target(target);
    let kind_ok = vt
        .and_then(|v| v.kind.as_deref())
        .map(|kind| kind == "app-window")
        .unwrap_or(false);
    let pid_ok = vt.and_then(|v| v.pid).unwrap_or(0) > 0;
    let not_composite = target
        .composite_windows
        .as_ref()
        .map(|windows| windows.is_empty())
        .unwrap_or(true);
    let not_reserved = !reserved.contains(&target.stream_target_id);
    logic::and(logic::and(kind_ok, pid_ok), logic::and(not_composite, not_reserved))
}

fn target_rank(target: &PolicyTarget, title_hint: &str) -> i32 {
    let vt = video_target(target);
    let screen_score = vt
        .and_then(|v| v.is_on_screen)
        .map(|on_screen| on_screen.then_some(4).unwrap_or(0))
        .unwrap_or(2);
    let target_title = normalize_key(vt.and_then(|v| v.title.as_deref()).as_deref());
    let exact = logic::and(!title_hint.is_empty(), identity::key_eq(&target_title, &title_hint));
    let partial = logic::and(
        logic::and(!title_hint.is_empty(), !target_title.is_empty()),
        logic::or(target_title.contains(title_hint), title_hint.contains(&target_title)),
    );
    screen_score + exact.then_some(2).unwrap_or(0) + logic::and(!exact, partial).then_some(1).unwrap_or(0)
}

fn resolve_canonical_app_target(
    cold: &LastStreamTargetColdPolicy,
    request: &ResolveCanonicalAppTargetRequest,
) -> Option<usize> {
    let reserved: HashSet<String> = request.reserved.iter().cloned().collect();
    let eligible: Vec<usize> = request
        .targets
        .iter()
        .enumerate()
        .filter(|(_, target)| target_is_eligible(target, &reserved))
        .map(|(index, _)| index)
        .collect();
    let candidates: Vec<usize> = eligible
        .iter()
        .copied()
        .filter(|index| {
            app_identity_matches(
                cold,
                &request.saved,
                &target_identity_query(&request.targets[*index]),
            ) == Some(true)
        })
        .collect();
    let has_on_screen_candidate = candidates.iter().any(|index| {
        video_target(&request.targets[*index])
            .and_then(|v| v.is_on_screen)
            == Some(true)
    });

    let target_ref = request.saved.target_ref.as_deref().unwrap_or("").trim();
    let exact = mux::mux2_lazy((!target_ref.is_empty()), (), |_| Some( {
            eligible.iter().copied().find(|index| {
                let target = &request.targets[*index];
                logic::and(
                    target.stream_target_id == target_ref,
                    app_identity_matches(cold, &request.saved, &target_identity_query(target))
                        != Some(false),
                )
            })
        }), |_| None)
        .flatten();
    let exact_allowed = exact.filter(|index| {
        let is_offscreen = video_target(&request.targets[*index])
            .and_then(|v| v.is_on_screen)
            == Some(false);
        !logic::and(is_offscreen, has_on_screen_candidate)
    });
    let title_hint = normalize_key(request.saved.title.as_deref());
    let best = candidates.iter().copied().fold(
        None::<(usize, i32)>,
        |state, index| {
            let score = target_rank(&request.targets[index], &title_hint);
            state
                .map(|(best_index, best_score)| {
                    (score > best_score)
                        .then_some((index, score))
                        .unwrap_or((best_index, best_score))
                })
                .or(Some((index, score)))
        },
    );
    exact_allowed.or(best.map(|(index, _)| index))
}

fn video_title(target: &PolicyTarget) -> String {
    normalize_key(video_target(target).and_then(|v| v.title.as_deref()))
}

fn is_on_screen_not_false(target: &PolicyTarget) -> bool {
    video_target(target)
        .and_then(|v| v.is_on_screen)
        .map(|on_screen| on_screen != false)
        .unwrap_or(true)
}

fn is_on_screen_true(target: &PolicyTarget) -> bool {
    video_target(target)
        .and_then(|v| v.is_on_screen)
        == Some(true)
}

fn owned_and_titled_match(
    cold: &LastStreamTargetColdPolicy,
    target: &PolicyTarget,
    saved_query: &CanonicalAppQuery,
    query_title_key: &str,
) -> bool {
    logic::and(
        logic::and(!query_title_key.is_empty(), identity::key_eq(&video_title(target), query_title_key)),
        app_identity_matches(cold, saved_query, &target_identity_query(target)) == Some(true),
    )
}

fn remembered_rule_matches(
    cold: &LastStreamTargetColdPolicy,
    rule_id: &str,
    target: &PolicyTarget,
    query: &TargetMatchQuery,
) -> bool {
    let id = rule_id;
    let exact = target.stream_target_id == query.stream_target_id;
    let onscreen = is_on_screen_not_false(target);
    let query_title_key = normalize_key(query.title.as_deref());
    let is_desktop = query.is_desktop.unwrap_or(false);
    let same_owner_with_title = owned_and_titled_match(
        cold,
        target,
        &CanonicalAppQuery {
            target_ref: None,
            app_bundle_id: query.app_bundle_id.clone(),
            app_name: None,
            owner_name: query.owner_name.clone(),
            title: None,
        },
        &query_title_key,
    );
    let same_owner_full = owned_and_titled_match(
        cold,
        target,
        &CanonicalAppQuery {
            target_ref: None,
            app_bundle_id: query.app_bundle_id.clone(),
            app_name: None,
            owner_name: query.owner_name.clone(),
            title: query.title.clone(),
        },
        &query_title_key,
    );
    let same_owner_identity = app_identity_matches(
        cold,
        &CanonicalAppQuery {
            target_ref: None,
            app_bundle_id: query.app_bundle_id.clone(),
            app_name: None,
            owner_name: query.owner_name.clone(),
            title: query.title.clone(),
        },
        &target_identity_query(target),
    ) == Some(true);

    logic::or(
        logic::or(
            logic::and(id == "exact-on-screen-id", logic::and(exact, onscreen)),
            logic::and(id == "desktop-display", logic::and(is_desktop, is_desktop_display_target(target))),
        ),
        logic::or(
            logic::or(
                logic::and(
                    id == "owner-and-title-on-screen",
                    logic::and(onscreen, same_owner_with_title),
                ),
                logic::and(
                    id == "owner-only-on-screen",
                    logic::and(logic::and(!is_desktop, onscreen), same_owner_identity),
                ),
            ),
            logic::or(
                logic::or(
                    logic::and(id == "exact-off-screen-id", exact),
                    logic::and(id == "owner-and-title", same_owner_full),
                ),
                logic::and(id == "owner-only", logic::and(!is_desktop, same_owner_identity)),
            ),
        ),
    )
}

fn saved_rule_matches(
    cold: &LastStreamTargetColdPolicy,
    rule_id: &str,
    target: &PolicyTarget,
    query: &TargetMatchQuery,
) -> bool {
    let id = rule_id;
    let exact = target.stream_target_id == query.stream_target_id;
    let onscreen = is_on_screen_not_false(target);
    let query_title_key = normalize_key(query.title.as_deref());
    let saved_with_title = CanonicalAppQuery {
        target_ref: None,
        app_bundle_id: query.app_bundle_id.clone(),
        app_name: None,
        owner_name: None,
        title: query.title.clone(),
    };
    let saved_bundle_only = CanonicalAppQuery {
        target_ref: None,
        app_bundle_id: query.app_bundle_id.clone(),
        app_name: None,
        owner_name: None,
        title: None,
    };
    let bundle_title = owned_and_titled_match(cold, target, &saved_with_title, &query_title_key);
    let bundle_only_identity = app_identity_matches(
        cold,
        &saved_bundle_only,
        &target_identity_query(target),
    ) == Some(true);

    logic::or(
        logic::or(
            logic::and(id == "exact-on-screen-id", logic::and(exact, onscreen)),
            logic::and(id == "bundle-and-title-on-screen", logic::and(onscreen, bundle_title)),
        ),
        logic::or(
            logic::or(
                logic::and(id == "bundle-only-on-screen", logic::and(onscreen, bundle_only_identity)),
                logic::and(id == "exact-off-screen-id", exact),
            ),
            logic::or(
                logic::and(id == "bundle-and-title", bundle_title),
                logic::and(id == "bundle-only", bundle_only_identity),
            ),
        ),
    )
}

fn evaluate_unique_target_match(
    cold: &LastStreamTargetColdPolicy,
    request: &TargetMatchRequest,
) -> TargetMatchOutcome {
    let query = request.query.as_ref();
    let active = logic::and(query.is_some(), !request.targets.is_empty());
    let rules = (request.kind == "saved")
        .then_some(cold.saved_rules)
        .unwrap_or(cold.remembered_rules);
    let tiers: Vec<(&str, Vec<usize>)> = mux::mux_opt_lazy((!active)
        .then_some(Vec::new()), |value| value, || {
            rules
                .iter()
                .map(|rule| {
                    let matches = request
                        .targets
                        .iter()
                        .enumerate()
                        .filter(|(_, target)| {
                            query
                                .map(|q| {
                                    mux::mux2_lazy((request.kind == "saved"), (), |_| saved_rule_matches(cold, rule.id, target, q), |_| remembered_rule_matches(cold, rule.id, target, q))
                                })
                                .unwrap_or(false)
                        })
                        .map(|(index, _)| index)
                        .collect::<Vec<_>>();
                    (rule.id, matches)
                })
                .collect()
        });
    let tier = tiers.into_iter().find(|(_, matches)| !matches.is_empty());
    tier.map(|(rule_id, matches)| {
        let unique = matches.len() == 1;
        TargetMatchOutcome {
            status: unique.then_some("matched").unwrap_or("ambiguous").to_string(),
            target_index: mux::mux2_lazy(unique, (), |_| Some( matches[0]), |_| None),
            candidate_indices: (!unique).then_some(matches).unwrap_or_default(),
            rule_id: Some(rule_id.to_string()),
        }
    })
    .unwrap_or(TargetMatchOutcome {
        status: "none".to_string(),
        target_index: None,
        candidate_indices: Vec::new(),
        rule_id: None,
    })
}

fn listed_active_index(
    cold: &LastStreamTargetColdPolicy,
    request: &SelectionDecisionRequest,
) -> Option<usize> {
    let raw = request
        .active_target_id
        .as_deref()
        .filter(|id| !id.is_empty())
        .and_then(|id| request.targets.iter().position(|t| t.stream_target_id == id));
    raw.filter(|raw_index| {
        let raw_target = &request.targets[*raw_index];
        let raw_offscreen = video_target(raw_target)
            .and_then(|v| v.is_on_screen)
            == Some(false);
        let has_live_sibling = raw_offscreen
            && request.targets.iter().enumerate().any(|(_index, candidate)| {
                logic::and(
                    candidate.stream_target_id != raw_target.stream_target_id,
                    logic::and(
                        is_on_screen_true(candidate),
                        app_identity_matches(
                            cold,
                            &target_identity_query(raw_target),
                            &target_identity_query(candidate),
                        ) == Some(true),
                    ),
                )
            });
        !has_live_sibling
    })
}

fn selection_decision(
    cold: &LastStreamTargetColdPolicy,
    request: &SelectionDecisionRequest,
) -> SelectionDecisionOutcome {
    let listed_active = listed_active_index(cold, request);
    let remembered_outcome = evaluate_unique_target_match(
        cold,
        &TargetMatchRequest {
            kind: "remembered".to_string(),
            targets: request.targets.clone(),
            query: request.remembered.clone(),
        },
    );
    let facts = [
        ("explicitlyStopped", request.explicitly_stopped.unwrap_or(false)),
        ("hasExactListedActiveTarget", listed_active.is_some()),
        ("hasUniqueRememberedMatch", remembered_outcome.status == "matched"),
        ("hasAmbiguousRememberedCandidates", remembered_outcome.status == "ambiguous"),
        (
            "allowDefaultTarget",
            logic::and(
                request.allow_default_fallback.unwrap_or(false),
                request.has_default_picker,
            ),
        ),
        ("noMatch", true),
    ];
    let op = cold
        .recovery_rules
        .iter()
        .find(|rule| {
            facts
                .iter()
                .find(|(fact, _)| *fact == rule.fact)
                .map(|(_, value)| *value)
                .unwrap_or(false)
        })
        .map(|rule| rule.op.to_string())
        .unwrap_or("await_user_selection".to_string());
    let target_index = mux::mux2_lazy(logic::or(
        op == "keep_active_target",
        logic::and(op == "select_remembered_target", remembered_outcome.status == "matched"),
    ), (), |_| Some( {
        logic::or(op == "keep_active_target", false)
            .then_some(listed_active)
            .flatten()
            .or(remembered_outcome.target_index)
    }), |_| None)
    .flatten();
    SelectionDecisionOutcome { op, target_index }
}

// ---------------------------------------------------------------------------
// Chips
// ---------------------------------------------------------------------------

fn chip_prepare_app_name(
    _cold: &LastStreamTargetColdPolicy,
    request: AppNameRequest,
) -> Result<AppNameRequest, String> {
    Ok(request)
}

fn chip_decide_app_name(
    cold: &LastStreamTargetColdPolicy,
    request: AppNameRequest,
) -> Result<AppNameOutcome, String> {
    let value = mux::mux_opt_lazy(mux::mux2_lazy(request
        .normalize, (), |_| Some( {
            normalize_canonical_app_name(
                cold,
                request.raw_name_or_owner.as_deref(),
                request.bundle_id.as_deref(),
            )
        }), |_| None), |value| value, || {
            extract_canonical_app_name(
                cold,
                request.raw_name_or_owner.as_deref(),
                request.bundle_id.as_deref(),
            )
        });
    Ok(AppNameOutcome { value })
}

#[compile_chips(typed)]
pub fn app_name_chips() -> impl CompositeChip<
    LastStreamTargetColdPolicy,
    AppNameRequest,
    AppNameOutcome,
> {
    StaticChain::bind_chips(
        "window.app_name",
        "app_name_request",
        "app_name_outcome",
        [
            Chip::new(
                "prepare_app_name",
                "app_name_request",
                "app_name_facts",
                Effect::Pure,
                chip_prepare_app_name,
            ),
            Chip::new(
                "decide_app_name",
                "app_name_facts",
                "app_name_outcome",
                Effect::Pure,
                chip_decide_app_name,
            ),
        ],
    )
}

fn chip_prepare_app_identity_matches(
    _cold: &LastStreamTargetColdPolicy,
    request: AppIdentityMatchesRequest,
) -> Result<AppIdentityMatchesRequest, String> {
    Ok(request)
}

fn chip_decide_app_identity_matches(
    cold: &LastStreamTargetColdPolicy,
    request: AppIdentityMatchesRequest,
) -> Result<AppIdentityMatchesOutcome, String> {
    Ok(AppIdentityMatchesOutcome {
        result: app_identity_matches(cold, &request.saved, &request.current),
    })
}

#[compile_chips(typed)]
pub fn app_identity_matches_chips() -> impl CompositeChip<
    LastStreamTargetColdPolicy,
    AppIdentityMatchesRequest,
    AppIdentityMatchesOutcome,
> {
    StaticChain::bind_chips(
        "window.app_identity_matches",
        "app_identity_matches_request",
        "app_identity_matches_outcome",
        [
            Chip::new(
                "prepare_app_identity_matches",
                "app_identity_matches_request",
                "app_identity_matches_facts",
                Effect::Pure,
                chip_prepare_app_identity_matches,
            ),
            Chip::new(
                "decide_app_identity_matches",
                "app_identity_matches_facts",
                "app_identity_matches_outcome",
                Effect::Pure,
                chip_decide_app_identity_matches,
            ),
        ],
    )
}

fn chip_prepare_resolve_target(
    _cold: &LastStreamTargetColdPolicy,
    request: ResolveCanonicalAppTargetRequest,
) -> Result<ResolveCanonicalAppTargetRequest, String> {
    Ok(request)
}

fn chip_decide_resolve_target(
    cold: &LastStreamTargetColdPolicy,
    request: ResolveCanonicalAppTargetRequest,
) -> Result<ResolveCanonicalAppTargetOutcome, String> {
    Ok(ResolveCanonicalAppTargetOutcome {
        target_index: resolve_canonical_app_target(cold, &request),
    })
}

#[compile_chips(typed)]
pub fn resolve_canonical_app_target_chips() -> impl CompositeChip<
    LastStreamTargetColdPolicy,
    ResolveCanonicalAppTargetRequest,
    ResolveCanonicalAppTargetOutcome,
> {
    StaticChain::bind_chips(
        "window.app_target_resolve",
        "app_target_resolve_request",
        "app_target_resolve_outcome",
        [
            Chip::new(
                "prepare_app_target_resolve",
                "app_target_resolve_request",
                "app_target_resolve_facts",
                Effect::Pure,
                chip_prepare_resolve_target,
            ),
            Chip::new(
                "decide_app_target_resolve",
                "app_target_resolve_facts",
                "app_target_resolve_outcome",
                Effect::Pure,
                chip_decide_resolve_target,
            ),
        ],
    )
}

fn chip_prepare_target_match(
    _cold: &LastStreamTargetColdPolicy,
    request: TargetMatchRequest,
) -> Result<TargetMatchRequest, String> {
    Ok(request)
}

fn chip_decide_target_match(
    cold: &LastStreamTargetColdPolicy,
    request: TargetMatchRequest,
) -> Result<TargetMatchOutcome, String> {
    Ok(evaluate_unique_target_match(cold, &request))
}

#[compile_chips(typed)]
pub fn target_match_chips() -> impl CompositeChip<
    LastStreamTargetColdPolicy,
    TargetMatchRequest,
    TargetMatchOutcome,
> {
    StaticChain::bind_chips(
        "window.target_match",
        "target_match_request",
        "target_match_outcome",
        [
            Chip::new(
                "prepare_target_match",
                "target_match_request",
                "target_match_facts",
                Effect::Pure,
                chip_prepare_target_match,
            ),
            Chip::new(
                "decide_target_match",
                "target_match_facts",
                "target_match_outcome",
                Effect::Pure,
                chip_decide_target_match,
            ),
        ],
    )
}

fn chip_prepare_selection_decision(
    _cold: &LastStreamTargetColdPolicy,
    request: SelectionDecisionRequest,
) -> Result<SelectionDecisionRequest, String> {
    Ok(request)
}

fn chip_decide_selection_decision(
    cold: &LastStreamTargetColdPolicy,
    request: SelectionDecisionRequest,
) -> Result<SelectionDecisionOutcome, String> {
    Ok(selection_decision(cold, &request))
}

#[compile_chips(typed)]
pub fn selection_decision_chips() -> impl CompositeChip<
    LastStreamTargetColdPolicy,
    SelectionDecisionRequest,
    SelectionDecisionOutcome,
> {
    StaticChain::bind_chips(
        "window.selection_decision",
        "selection_decision_request",
        "selection_decision_outcome",
        [
            Chip::new(
                "prepare_selection_decision",
                "selection_decision_request",
                "selection_decision_facts",
                Effect::Pure,
                chip_prepare_selection_decision,
            ),
            Chip::new(
                "decide_selection_decision",
                "selection_decision_facts",
                "selection_decision_outcome",
                Effect::Pure,
                chip_decide_selection_decision,
            ),
        ],
    )
}