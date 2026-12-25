
    use super::*;

    #[test]
    fn identifies_live_browser_catalog_rows_only() {
        assert!(is_browser_catalog_row(&json!({
            "pid": 120,
            "windowId": "5001",
            "appBundleId": "com.citrolabs.ego.lite",
            "ownerName": "Ego Lite"
        })));
        assert!(is_browser_catalog_row(&json!({
            "pid": 121,
            "windowId": "5002",
            "appBundleId": "win32:chrome.exe",
            "ownerName": "Google Chrome"
        })));
        assert!(!is_browser_catalog_row(&json!({
            "pid": 0,
            "windowId": "browser:auto",
            "appBundleId": "com.google.Chrome",
            "ownerName": "Google Chrome"
        })));
        assert!(!is_browser_catalog_row(&json!({
            "pid": 400,
            "windowId": "900",
            "appBundleId": "com.googlecode.iterm2",
            "ownerName": "iTerm2"
        })));
    }

    #[test]
    fn injects_auto_launch_browser_only_when_no_live_browser_exists() {
        let spec = &BROWSER_SPECS[0];
        let without_browser = json!({
            "windows": [
                { "pid": 0, "windowId": "display:1", "appBundleId": "com.zterm.desktop" },
                { "pid": 100, "windowId": "200", "appBundleId": "com.apple.TextEdit", "ownerName": "TextEdit" }
            ]
        });
        let added = with_auto_launch_browser_target_with(without_browser, Some(spec));
        let windows = added["windows"].as_array().unwrap();
        assert_eq!(windows.len(), 3);
        assert_eq!(windows[2]["pid"], 0);
        assert_eq!(windows[2]["windowId"], AUTO_LAUNCH_BROWSER_WINDOW_ID);
        assert_eq!(windows[2]["appBundleId"], spec.app_bundle_id);

        let with_live_browser = json!({
            "windows": [
                { "pid": 450, "windowId": "880", "appBundleId": "com.google.Chrome", "ownerName": "Google Chrome" }
            ]
        });
        let untouched = with_auto_launch_browser_target_with(with_live_browser, Some(spec));
        assert_eq!(untouched["windows"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn validates_and_routes_remote_app_launch_actions() {
        assert_eq!(
            decide_remote_app_launch_action("browser", None, None),
            RemoteAppLaunchAction::LaunchBrowser
        );
        assert_eq!(
            decide_remote_app_launch_action("app", Some("com.apple.Safari"), None),
            RemoteAppLaunchAction::LaunchAppByBundle
        );
        assert_eq!(
            decide_remote_app_launch_action("app", None, Some("Antigravity")),
            RemoteAppLaunchAction::LaunchAppByName
        );
        assert_eq!(
            decide_remote_app_launch_action("app", None, None),
            RemoteAppLaunchAction::RejectInvalid
        );
        assert_eq!(
            decide_remote_app_launch_action("app", None, Some("../bad")),
            RemoteAppLaunchAction::RejectInvalid
        );
        assert_eq!(
            decide_remote_app_launch_action("app", None, Some("-a")),
            RemoteAppLaunchAction::RejectInvalid
        );
        assert!(!is_safe_launch_identifier("foo\nbar"));
        assert!(!is_safe_launch_identifier(""));
        assert!(is_safe_launch_identifier("Google Chrome"));
    }

    #[test]
    fn finds_live_browser_in_catalog_with_bundle_preference() {
        let catalog = json!({
            "windows": [
                { "pid": 100, "windowId": "200", "appBundleId": "com.google.Chrome", "ownerName": "Google Chrome" },
                { "pid": 101, "windowId": "201", "appBundleId": "com.citrolabs.ego.lite", "ownerName": "Ego Lite" }
            ]
        });
        assert_eq!(parse_live_browser_window_in_catalog(&catalog, Some("com.citrolabs.ego.lite")), Some((101, 201)));
        assert_eq!(parse_live_browser_window_in_catalog(&catalog, None), Some((100, 200)));
    }

    #[test]
    fn builds_root_safe_linux_chrome_args() {
        assert!(is_uid_zero_in_proc_status("Name:\tzterm\nUid:\t0\t0\t0\t0\n"));
        assert!(!is_uid_zero_in_proc_status("Name:\tzterm\nUid:\t1000\t1000\t1000\t1000\n"));
        let root_args = build_linux_browser_args(true, Some("/root"));
        assert!(root_args.contains(&"--no-sandbox".to_string()));
        assert!(root_args.contains(&"--test-type".to_string()));
        assert!(root_args.contains(&"--disable-dev-shm-usage".to_string()));
        assert!(root_args.contains(&"--user-data-dir=/root/.zterm/browser-profile".to_string()));
        assert_eq!(root_args.last().map(String::as_str), Some("about:blank"));

        let user_args = build_linux_browser_args(false, Some("/home/ubuntu"));
        assert!(!user_args.contains(&"--no-sandbox".to_string()));
        assert!(!user_args.contains(&"--test-type".to_string()));
        assert_eq!(
            user_args,
            vec![
                "--new-window",
                "--start-maximized",
                "--window-position=0,0",
                "--window-size=1920,1080",
                &format!("--user-agent={}", crate::linux_browser_policy::LINUX_BROWSER_UA_PROFILES[0].1),
                "about:blank",
            ]
        );
    }

    #[test]
    fn auto_launch_row_workspace_transactions_matches_host_platform() {
        let row = synthesize_auto_launch_row(&BROWSER_SPECS[0]);
        assert_eq!(
            row["workspaceTransactions"],
            json!(cfg!(any(target_os = "macos", target_os = "windows")))
        );
        assert_eq!(row["frame"]["width"], json!(1280.0));
        assert_eq!(row["frame"]["height"], json!(800.0));
        assert!(row["frame"].get("w").is_none());
    }

    #[test]
    fn builds_mobile_scaled_linux_virtual_display_chrome_args() {
        let args = build_linux_virtual_display_browser_args(true, Some("/root"), 878, 1950);
        assert!(args.contains(&"--new-window".to_string()));
        assert!(args.contains(&"--no-first-run".to_string()));
        assert!(args.contains(&"--window-position=0,0".to_string()));
        assert!(args.contains(&"--window-size=576,1280".to_string()));
        assert!(args.contains(&"--force-device-scale-factor=1".to_string()));
        assert!(args.iter().any(|a| a.starts_with("--user-agent=") && a.contains("Mobile")));
        assert!(args.contains(&"--no-sandbox".to_string()));
        assert!(args.contains(&"--test-type".to_string()));
        assert!(args.contains(&"--disable-dev-shm-usage".to_string()));
        assert!(args.contains(&"--user-data-dir=/root/.zterm/browser-profile-vdisp".to_string()));
        assert_eq!(args.last().map(String::as_str), Some("about:blank"));

        let landscape_args = build_linux_virtual_display_browser_args(false, Some("/home/u"), 1440, 900);
        assert!(landscape_args.contains(&"--window-size=640,400".to_string()));
        assert!(landscape_args.contains(&"--force-device-scale-factor=2".to_string()));
        assert!(landscape_args.iter().any(|a| a.starts_with("--user-agent=") && a.contains("Android 14")));
    }

