/// Pure helpers for classifying and naming Windows desktop capture targets.
pub fn resolve_windows_app_identity(exe_basename: Option<&str>, fallback_title: &str) -> (String, String) {
    let trimmed = exe_basename.unwrap_or("").trim();
    if trimmed.is_empty() {
        return (fallback_title.to_string(), String::new());
    }
    let lower = trimmed.to_ascii_lowercase();
    let app_bundle_id = format!("win32:{lower}");
    let owner_name = match lower.as_str() {
        "chrome.exe" => "Google Chrome".to_string(),
        "msedge.exe" => "Microsoft Edge".to_string(),
        "firefox.exe" => "Firefox".to_string(),
        "code.exe" => "VS Code".to_string(),
        "cursor.exe" => "Cursor".to_string(),
        "antigravity.exe" => "Antigravity".to_string(),
        "windowsterminal.exe" => "Windows Terminal".to_string(),
        "weixin.exe" | "wechat.exe" => "WeChat".to_string(),
        "qq.exe" => "QQ".to_string(),
        "feishu.exe" | "lark.exe" => "Feishu".to_string(),
        "explorer.exe" => "Explorer".to_string(),
        "powershell.exe" | "pwsh.exe" => "PowerShell".to_string(),
        "cmd.exe" => "Command Prompt".to_string(),
        "notepad.exe" => "Notepad".to_string(),
        "zterm.exe" => "ZTerm".to_string(),
        _ => {
            let stem = trimmed
                .strip_suffix(".exe")
                .or_else(|| trimmed.strip_suffix(".EXE"))
                .unwrap_or(trimmed);
            let mut chars = stem.chars();
            match chars.next() {
                Some(first) => format!("{}{}", first.to_ascii_uppercase(), chars.as_str()),
                None => fallback_title.to_string(),
            }
        }
    };
    (owner_name, app_bundle_id)
}

pub fn is_ignored_windows_window(title: &str, exe_basename: Option<&str>) -> bool {
    let trimmed_title = title.trim();
    if matches!(
        trimmed_title,
        "Program Manager" | "Windows Input Experience" | "Microsoft Text Input Application"
    ) {
        return true;
    }
    let lower_exe = exe_basename.unwrap_or("").trim().to_ascii_lowercase();
    matches!(
        lower_exe.as_str(),
        "textinputhost.exe"
            | "shellexperiencehost.exe"
            | "searchhost.exe"
            | "startmenuexperiencehost.exe"
            | "lockapp.exe"
    )
}

#[cfg(test)]
mod tests {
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
}
