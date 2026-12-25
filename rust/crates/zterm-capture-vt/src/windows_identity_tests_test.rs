
    use super::*;

    #[test]
    fn maps_known_windows_executables_and_falls_back_cleanly() {
        assert_eq!(
            resolve_windows_app_identity(Some("Chrome.EXE"), "ChatGPT - Google Chrome"),
            ("Google Chrome".to_string(), "win32:chrome.exe".to_string())
        );
        assert_eq!(
            resolve_windows_app_identity(Some("WindowsTerminal.exe"), "pwsh"),
            (
                "Windows Terminal".to_string(),
                "win32:windowsterminal.exe".to_string()
            )
        );
        assert_eq!(
            resolve_windows_app_identity(Some("obsidian.exe"), "Notes"),
            ("Obsidian".to_string(), "win32:obsidian.exe".to_string())
        );
        assert_eq!(
            resolve_windows_app_identity(None, "Untitled Window"),
            ("Untitled Window".to_string(), String::new())
        );
    }

    #[test]
    fn ignores_system_shell_and_input_host_windows() {
        assert!(is_ignored_windows_window("Program Manager", Some("explorer.exe")));
        assert!(is_ignored_windows_window("Windows Input Experience", Some("TextInputHost.exe")));
        assert!(is_ignored_windows_window("Search", Some("SearchHost.exe")));
        assert!(!is_ignored_windows_window("File Explorer", Some("explorer.exe")));
        assert!(!is_ignored_windows_window("Codex", Some("chrome.exe")));
    }

