//! Pure browser/app launch policy tables.

use crate::browser_launch::BrowserKind;

// (has_ego, has_chrome, has_chromium, has_edge) -> winning BrowserKind
// @table:decisions id=browser_launch.browser_priority_rules object=DesktopStage module=browser_launch
pub(crate) const BROWSER_PRIORITY_RULES: &[(bool, Option<bool>, Option<bool>, Option<bool>, BrowserKind)] = &[
    (true, None, None, None, BrowserKind::EgoLite),
    (false, Some(true), None, None, BrowserKind::GoogleChrome),
    (false, Some(false), Some(true), None, BrowserKind::Chromium),
    (false, Some(false), Some(false), Some(true), BrowserKind::MicrosoftEdge),
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RemoteAppLaunchAction {
    LaunchBrowser,
    LaunchAppByBundle,
    LaunchAppByName,
    RejectInvalid,
}

// @table:decisions id=browser_launch.remote_app_launch_policy_rules object=DesktopStage module=browser_launch
const REMOTE_APP_LAUNCH_POLICY_RULES: &[(bool, bool, bool, bool, RemoteAppLaunchAction)] = &[
    // (valid_kind, is_browser, has_valid_bundle, has_valid_name, action)
    (true, true, false, false, RemoteAppLaunchAction::LaunchBrowser),
    (true, true, true, false, RemoteAppLaunchAction::LaunchBrowser),
    (true, true, false, true, RemoteAppLaunchAction::LaunchBrowser),
    (true, true, true, true, RemoteAppLaunchAction::LaunchBrowser),
    (true, false, true, false, RemoteAppLaunchAction::LaunchAppByBundle),
    (true, false, true, true, RemoteAppLaunchAction::LaunchAppByBundle),
    (true, false, false, true, RemoteAppLaunchAction::LaunchAppByName),
    (true, false, false, false, RemoteAppLaunchAction::RejectInvalid),
    (false, false, false, false, RemoteAppLaunchAction::RejectInvalid),
    (false, false, false, true, RemoteAppLaunchAction::RejectInvalid),
    (false, false, true, false, RemoteAppLaunchAction::RejectInvalid),
    (false, false, true, true, RemoteAppLaunchAction::RejectInvalid),
];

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
