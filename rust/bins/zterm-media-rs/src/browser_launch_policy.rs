//! Pure browser/app launch policy tables.

include!("generated/browser_launch_policy_tables.rs");
use crate::browser_launch::BrowserKind;

// (has_ego, has_chrome, has_chromium, has_edge) -> winning BrowserKind

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RemoteAppLaunchAction {
    LaunchBrowser,
    LaunchAppByBundle,
    LaunchAppByName,
    RejectInvalid,
}


pub fn decide_remote_app_launch_action(
    kind: &str,
    app_bundle_id: Option<&str>,
    app_name: Option<&str>,
) -> RemoteAppLaunchAction {
    let valid_kind = kind == "browser" || kind == "app";
    let is_browser = kind == "browser";
    let has_valid_bundle = app_bundle_id.is_some_and(crate::browser_launch::is_safe_launch_identifier);
    let has_valid_name = app_name.is_some_and(crate::browser_launch::is_safe_launch_identifier);
    appsdk_table_engine::find_rule(REMOTE_APP_LAUNCH_POLICY_RULES, |r| {
        r.0 == valid_kind
            && r.1 == is_browser
            && r.2 == has_valid_bundle
            && r.3 == has_valid_name
    })
    .ok()
    .flatten()
    .map(|r| r.4)
    .unwrap_or(RemoteAppLaunchAction::RejectInvalid)
}
