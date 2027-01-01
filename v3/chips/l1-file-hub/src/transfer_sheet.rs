// @chip:circuit-pure
//! Pure FileTransferSheet policies mirroring `file-transfer-sheet-policy.ts`.
//! Zero I/O, zero platform names, zero handwritten control flow outside `#[cfg(test)]`.

use pipeline_runtime::operators::{
    cmp,
    flag_lut::{FlagRow, ANY, IS, NOT},
    logic, lut, mux,
};
use crate::quick_transfer::eval_unique_flag_code;

pub const TRANSFER_SHEET_CHIP_ID: &str = "l1.file_hub.transfer_sheet";

pub const DEFAULT_VERIFICATION_RETRY_DELAY_MS: u64 = 350;

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileEntryOpenIntent {
    EnterDirectory = 0,
    PreviewText = 1,
    UnsupportedBrowserPreview = 2,
    ToggleSelect = 3,
}

// Facts: [is_directory, can_preview_text, browser_mode]
// @table:decisions id=zterm_v3_l1_file_hub.file_browser_entry_open hit=unique
pub const FILE_BROWSER_ENTRY_OPEN_ROWS: &[FlagRow<u16, 3>] = &[
    FlagRow { when: [IS, ANY, ANY], out: FileEntryOpenIntent::EnterDirectory as u16 },
    FlagRow { when: [NOT, IS, ANY], out: FileEntryOpenIntent::PreviewText as u16 },
    FlagRow { when: [NOT, NOT, IS], out: FileEntryOpenIntent::UnsupportedBrowserPreview as u16 },
    FlagRow { when: [NOT, NOT, NOT], out: FileEntryOpenIntent::ToggleSelect as u16 },
];

const ENTRY_OPEN_DECODE: &[(u16, FileEntryOpenIntent)] = &[
    (FileEntryOpenIntent::EnterDirectory as u16, FileEntryOpenIntent::EnterDirectory),
    (FileEntryOpenIntent::PreviewText as u16, FileEntryOpenIntent::PreviewText),
    (FileEntryOpenIntent::UnsupportedBrowserPreview as u16, FileEntryOpenIntent::UnsupportedBrowserPreview),
    (FileEntryOpenIntent::ToggleSelect as u16, FileEntryOpenIntent::ToggleSelect),
];

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileVerificationFastPathAction {
    NoopInactive = 0,
    AbortMissingDaemonScope = 1,
    DownloadWithExplicitSize = 2,
    NavigateTargetRemotePath = 3,
    ScheduleRemoteListRetry = 4,
    DownloadMatchedRemoteEntry = 5,
}

// Facts: [is_active_with_target, has_daemon_scope, has_explicit_byte_size, remote_path_aligned, has_matching_remote_file]
// @table:decisions id=zterm_v3_l1_file_hub.file_verification_fast_path hit=unique
pub const FILE_VERIFICATION_FAST_PATH_ROWS: &[FlagRow<u16, 5>] = &[
    FlagRow { when: [NOT, ANY, ANY, ANY, ANY], out: FileVerificationFastPathAction::NoopInactive as u16 },
    FlagRow { when: [IS, NOT, ANY, ANY, ANY], out: FileVerificationFastPathAction::AbortMissingDaemonScope as u16 },
    FlagRow { when: [IS, IS, IS, ANY, ANY], out: FileVerificationFastPathAction::DownloadWithExplicitSize as u16 },
    FlagRow { when: [IS, IS, NOT, NOT, ANY], out: FileVerificationFastPathAction::NavigateTargetRemotePath as u16 },
    FlagRow { when: [IS, IS, NOT, IS, NOT], out: FileVerificationFastPathAction::ScheduleRemoteListRetry as u16 },
    FlagRow { when: [IS, IS, NOT, IS, IS], out: FileVerificationFastPathAction::DownloadMatchedRemoteEntry as u16 },
];

const FAST_PATH_DECODE: &[(u16, FileVerificationFastPathAction)] = &[
    (FileVerificationFastPathAction::NoopInactive as u16, FileVerificationFastPathAction::NoopInactive),
    (FileVerificationFastPathAction::AbortMissingDaemonScope as u16, FileVerificationFastPathAction::AbortMissingDaemonScope),
    (FileVerificationFastPathAction::DownloadWithExplicitSize as u16, FileVerificationFastPathAction::DownloadWithExplicitSize),
    (FileVerificationFastPathAction::NavigateTargetRemotePath as u16, FileVerificationFastPathAction::NavigateTargetRemotePath),
    (FileVerificationFastPathAction::ScheduleRemoteListRetry as u16, FileVerificationFastPathAction::ScheduleRemoteListRetry),
    (FileVerificationFastPathAction::DownloadMatchedRemoteEntry as u16, FileVerificationFastPathAction::DownloadMatchedRemoteEntry),
];

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileRemotePanelViewState {
    Loading = 0,
    Error = 1,
    Empty = 2,
    Entries = 3,
}

// Facts: [remote_loading, has_remote_error, has_visible_entries]
// @table:decisions id=zterm_v3_l1_file_hub.file_remote_panel_state hit=unique
pub const FILE_REMOTE_PANEL_STATE_ROWS: &[FlagRow<u16, 3>] = &[
    FlagRow { when: [IS, ANY, ANY], out: FileRemotePanelViewState::Loading as u16 },
    FlagRow { when: [NOT, IS, ANY], out: FileRemotePanelViewState::Error as u16 },
    FlagRow { when: [NOT, NOT, NOT], out: FileRemotePanelViewState::Empty as u16 },
    FlagRow { when: [NOT, NOT, IS], out: FileRemotePanelViewState::Entries as u16 },
];

const REMOTE_PANEL_DECODE: &[(u16, FileRemotePanelViewState)] = &[
    (FileRemotePanelViewState::Loading as u16, FileRemotePanelViewState::Loading),
    (FileRemotePanelViewState::Error as u16, FileRemotePanelViewState::Error),
    (FileRemotePanelViewState::Empty as u16, FileRemotePanelViewState::Empty),
    (FileRemotePanelViewState::Entries as u16, FileRemotePanelViewState::Entries),
];

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileLocalPanelViewState {
    Loading = 0,
    PermissionDenied = 1,
    ListError = 2,
    Empty = 3,
    Entries = 4,
}

// Facts: [local_loading, permission_explicitly_denied, has_local_list_error, has_visible_entries]
// @table:decisions id=zterm_v3_l1_file_hub.file_local_panel_state hit=unique
pub const FILE_LOCAL_PANEL_STATE_ROWS: &[FlagRow<u16, 4>] = &[
    FlagRow { when: [IS, ANY, ANY, ANY], out: FileLocalPanelViewState::Loading as u16 },
    FlagRow { when: [NOT, IS, ANY, ANY], out: FileLocalPanelViewState::PermissionDenied as u16 },
    FlagRow { when: [NOT, NOT, IS, ANY], out: FileLocalPanelViewState::ListError as u16 },
    FlagRow { when: [NOT, NOT, NOT, NOT], out: FileLocalPanelViewState::Empty as u16 },
    FlagRow { when: [NOT, NOT, NOT, IS], out: FileLocalPanelViewState::Entries as u16 },
];

const LOCAL_PANEL_DECODE: &[(u16, FileLocalPanelViewState)] = &[
    (FileLocalPanelViewState::Loading as u16, FileLocalPanelViewState::Loading),
    (FileLocalPanelViewState::PermissionDenied as u16, FileLocalPanelViewState::PermissionDenied),
    (FileLocalPanelViewState::ListError as u16, FileLocalPanelViewState::ListError),
    (FileLocalPanelViewState::Empty as u16, FileLocalPanelViewState::Empty),
    (FileLocalPanelViewState::Entries as u16, FileLocalPanelViewState::Entries),
];

#[derive(Debug, Clone, Copy)]
pub struct TransferSheetPolicy<'a> {
    pub entry_open_rows: &'a [FlagRow<u16, 3>],
    pub fast_path_rows: &'a [FlagRow<u16, 5>],
    pub remote_panel_rows: &'a [FlagRow<u16, 3>],
    pub local_panel_rows: &'a [FlagRow<u16, 4>],
    pub retry_delay_ms: u64,
}

pub const DEFAULT_TRANSFER_SHEET_POLICY: TransferSheetPolicy<'static> = TransferSheetPolicy {
    entry_open_rows: FILE_BROWSER_ENTRY_OPEN_ROWS,
    fast_path_rows: FILE_VERIFICATION_FAST_PATH_ROWS,
    remote_panel_rows: FILE_REMOTE_PANEL_STATE_ROWS,
    local_panel_rows: FILE_LOCAL_PANEL_STATE_ROWS,
    retry_delay_ms: DEFAULT_VERIFICATION_RETRY_DELAY_MS,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FileEntryOpenIn {
    pub is_directory: bool,
    pub can_preview_text: bool,
    pub browser_mode: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FileEntryOpenOut {
    pub intent: FileEntryOpenIntent,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RemoteEntrySummary<'a> {
    pub name: &'a str,
    pub is_file: bool,
    pub size: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FileVerificationTarget<'a> {
    pub remote_path: &'a str,
    pub file_name: &'a str,
    pub size: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FileVerificationFastPathIn<'a> {
    pub open: bool,
    pub fast_path_target: Option<FileVerificationTarget<'a>>,
    pub daemon_file_scope_id: &'a str,
    pub current_remote_path: &'a str,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileVerificationDownloadSpec {
    pub file_name: String,
    pub size: u64,
    pub remote_dir: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileVerificationFastPathOut {
    pub action: FileVerificationFastPathAction,
    pub download_spec: Option<FileVerificationDownloadSpec>,
    pub retry_delay_ms: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FileRemotePanelStateIn<'a> {
    pub remote_loading: bool,
    pub remote_error: Option<&'a str>,
    pub visible_entry_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileRemotePanelStateOut {
    pub view_state: FileRemotePanelViewState,
    pub error_text: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FileLocalPanelStateIn<'a> {
    pub local_loading: bool,
    pub local_permission_granted: Option<bool>,
    pub local_permission_error: Option<&'a str>,
    pub local_list_error: Option<&'a str>,
    pub visible_entry_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileLocalPanelStateOut {
    pub view_state: FileLocalPanelViewState,
    pub status_message: String,
}

const _: () = assert!(core::mem::size_of::<FileEntryOpenIn>() <= 128);
const _: () = assert!(core::mem::size_of::<FileEntryOpenOut>() <= 128);
const _: () = assert!(core::mem::size_of::<FileVerificationFastPathIn<'_>>() <= 128);
const _: () = assert!(core::mem::size_of::<FileVerificationFastPathOut>() <= 128);
const _: () = assert!(core::mem::size_of::<FileRemotePanelStateIn<'_>>() <= 128);
const _: () = assert!(core::mem::size_of::<FileRemotePanelStateOut>() <= 128);
const _: () = assert!(core::mem::size_of::<FileLocalPanelStateIn<'_>>() <= 128);
const _: () = assert!(core::mem::size_of::<FileLocalPanelStateOut>() <= 128);

pub fn decide_file_entry_open_intent(
    policy: &TransferSheetPolicy<'_>,
    input: FileEntryOpenIn,
) -> Result<FileEntryOpenOut, &'static str> {
    let code = eval_unique_flag_code(
        policy.entry_open_rows,
        [input.is_directory, input.can_preview_text, input.browser_mode],
        "TRANSFER_SHEET_RULE_ERROR",
    )?;
    let intent = lut::lookup_value(ENTRY_OPEN_DECODE, &code)?
        .ok_or("UNKNOWN_ENTRY_OPEN_INTENT")?;
    Ok(FileEntryOpenOut { intent })
}

pub fn decide_file_verification_fast_path(
    policy: &TransferSheetPolicy<'_>,
    input: FileVerificationFastPathIn<'_>,
    remote_entries: &[RemoteEntrySummary<'_>],
) -> Result<FileVerificationFastPathOut, &'static str> {
    let target = input.fast_path_target;
    let matched_entry = mux::mux_opt_lazy(
        target,
        |t| {
            remote_entries
                .iter()
                .copied()
                .find(|entry| entry.name == t.file_name)
                .filter(|entry| entry.is_file)
        },
        || None,
    );
    let is_active_with_target = logic::and(input.open, target.is_some());
    let has_daemon_scope = logic::not(input.daemon_file_scope_id.is_empty());
    let has_explicit_byte_size = target.and_then(|t| t.size).is_some();
    let remote_path_aligned = mux::mux_opt_lazy(
        target,
        |t| t.remote_path == input.current_remote_path,
        || false,
    );
    let has_matching_remote_file = matched_entry.is_some();

    let code = eval_unique_flag_code(
        policy.fast_path_rows,
        [
            is_active_with_target,
            has_daemon_scope,
            has_explicit_byte_size,
            remote_path_aligned,
            has_matching_remote_file,
        ],
        "TRANSFER_SHEET_RULE_ERROR",
    )?;
    let action = lut::lookup_value(FAST_PATH_DECODE, &code)?
        .ok_or("UNKNOWN_FAST_PATH_ACTION")?;

    let explicit_spec = mux::mux_opt_lazy(
        target,
        |t| {
            mux::mux_opt_lazy(
                t.size,
                |size| {
                    mux::gate_opt(
                        cmp::eq(action, FileVerificationFastPathAction::DownloadWithExplicitSize),
                        FileVerificationDownloadSpec {
                            file_name: t.file_name.to_owned(),
                            size,
                            remote_dir: t.remote_path.to_owned(),
                        },
                    )
                },
                || None,
            )
        },
        || None,
    );
    let matched_spec = mux::mux_opt_lazy(
        matched_entry,
        |entry| {
            mux::gate_opt(
                cmp::eq(action, FileVerificationFastPathAction::DownloadMatchedRemoteEntry),
                FileVerificationDownloadSpec {
                    file_name: entry.name.to_owned(),
                    size: entry.size,
                    remote_dir: input.current_remote_path.to_owned(),
                },
            )
        },
        || None,
    );
    let download_spec = explicit_spec.or(matched_spec);

    Ok(FileVerificationFastPathOut {
        action,
        download_spec,
        retry_delay_ms: policy.retry_delay_ms,
    })
}

pub fn decide_remote_panel_state(
    policy: &TransferSheetPolicy<'_>,
    input: FileRemotePanelStateIn<'_>,
) -> Result<FileRemotePanelStateOut, &'static str> {
    let err_str = input.remote_error.unwrap_or("");
    let has_remote_error = logic::not(err_str.is_empty());
    let has_visible_entries = cmp::gt(input.visible_entry_count as u64, 0);
    let code = eval_unique_flag_code(
        policy.remote_panel_rows,
        [input.remote_loading, has_remote_error, has_visible_entries],
        "TRANSFER_SHEET_RULE_ERROR",
    )?;
    let view_state = lut::lookup_value(REMOTE_PANEL_DECODE, &code)?
        .ok_or("UNKNOWN_REMOTE_PANEL_STATE")?;
    let error_text = mux::mux2_owned(
        has_remote_error,
        format!("远程目录读取失败：{err_str}"),
        String::new(),
    );
    Ok(FileRemotePanelStateOut {
        view_state,
        error_text,
    })
}

pub fn decide_local_panel_state(
    policy: &TransferSheetPolicy<'_>,
    input: FileLocalPanelStateIn<'_>,
) -> Result<FileLocalPanelStateOut, &'static str> {
    let permission_denied = cmp::eq(input.local_permission_granted, Some(false));
    let list_err = input.local_list_error.unwrap_or("");
    let perm_err = input.local_permission_error.unwrap_or("");
    let has_list_error = logic::not(list_err.is_empty());
    let has_visible_entries = cmp::gt(input.visible_entry_count as u64, 0);
    let code = eval_unique_flag_code(
        policy.local_panel_rows,
        [input.local_loading, permission_denied, has_list_error, has_visible_entries],
        "TRANSFER_SHEET_RULE_ERROR",
    )?;
    let view_state = lut::lookup_value(LOCAL_PANEL_DECODE, &code)?
        .ok_or("UNKNOWN_LOCAL_PANEL_STATE")?;
    let perm_msg = mux::mux2(
        perm_err.is_empty(),
        "本地文件同步需要先授权存储权限。",
        perm_err,
    );
    let status_message = mux::mux2_owned(
        cmp::eq(view_state, FileLocalPanelViewState::Loading),
        "加载中…".to_owned(),
        mux::mux2_owned(
            cmp::eq(view_state, FileLocalPanelViewState::PermissionDenied),
            perm_msg.to_owned(),
            mux::mux2_owned(
                cmp::eq(view_state, FileLocalPanelViewState::ListError),
                list_err.to_owned(),
                mux::mux2_owned(
                    cmp::eq(view_state, FileLocalPanelViewState::Empty),
                    "空目录".to_owned(),
                    String::new(),
                ),
            ),
        ),
    );
    Ok(FileLocalPanelStateOut {
        view_state,
        status_message,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn entry_open_intent_covers_all_four_outcomes() {
        let p = &DEFAULT_TRANSFER_SHEET_POLICY;
        assert_eq!(
            decide_file_entry_open_intent(
                p,
                FileEntryOpenIn { is_directory: true, can_preview_text: false, browser_mode: false },
            )
            .unwrap()
            .intent,
            FileEntryOpenIntent::EnterDirectory
        );
        assert_eq!(
            decide_file_entry_open_intent(
                p,
                FileEntryOpenIn { is_directory: false, can_preview_text: true, browser_mode: true },
            )
            .unwrap()
            .intent,
            FileEntryOpenIntent::PreviewText
        );
        assert_eq!(
            decide_file_entry_open_intent(
                p,
                FileEntryOpenIn { is_directory: false, can_preview_text: false, browser_mode: true },
            )
            .unwrap()
            .intent,
            FileEntryOpenIntent::UnsupportedBrowserPreview
        );
        assert_eq!(
            decide_file_entry_open_intent(
                p,
                FileEntryOpenIn { is_directory: false, can_preview_text: false, browser_mode: false },
            )
            .unwrap()
            .intent,
            FileEntryOpenIntent::ToggleSelect
        );
    }

    #[test]
    fn verification_fast_path_covers_all_branches_and_download_spec() {
        let p = &DEFAULT_TRANSFER_SHEET_POLICY;
        let entries = [
            RemoteEntrySummary { name: "report.pdf", is_file: true, size: 4096 },
            RemoteEntrySummary { name: "folder", is_file: false, size: 0 },
        ];
        let matched = decide_file_verification_fast_path(
            p,
            FileVerificationFastPathIn {
                open: true,
                fast_path_target: Some(FileVerificationTarget {
                    remote_path: "/workspace",
                    file_name: "report.pdf",
                    size: None,
                }),
                daemon_file_scope_id: "scope-1",
                current_remote_path: "/workspace",
            },
            &entries,
        )
        .unwrap();
        assert_eq!(matched.action, FileVerificationFastPathAction::DownloadMatchedRemoteEntry);
        assert_eq!(
            matched.download_spec,
            Some(FileVerificationDownloadSpec {
                file_name: "report.pdf".to_owned(),
                size: 4096,
                remote_dir: "/workspace".to_owned(),
            })
        );
        assert_eq!(matched.retry_delay_ms, 350);

        let explicit = decide_file_verification_fast_path(
            p,
            FileVerificationFastPathIn {
                open: true,
                fast_path_target: Some(FileVerificationTarget {
                    remote_path: "/other",
                    file_name: "a.bin",
                    size: Some(128),
                }),
                daemon_file_scope_id: "scope-1",
                current_remote_path: "/workspace",
            },
            &[],
        )
        .unwrap();
        assert_eq!(explicit.action, FileVerificationFastPathAction::DownloadWithExplicitSize);
        assert_eq!(
            explicit.download_spec.unwrap().remote_dir,
            "/other"
        );

        let dir_only = decide_file_verification_fast_path(
            p,
            FileVerificationFastPathIn {
                open: true,
                fast_path_target: Some(FileVerificationTarget {
                    remote_path: "/workspace",
                    file_name: "folder",
                    size: None,
                }),
                daemon_file_scope_id: "scope-1",
                current_remote_path: "/workspace",
            },
            &entries,
        )
        .unwrap();
        assert_eq!(dir_only.action, FileVerificationFastPathAction::ScheduleRemoteListRetry);
        assert_eq!(dir_only.download_spec, None);

        let missing_scope = decide_file_verification_fast_path(
            p,
            FileVerificationFastPathIn {
                open: true,
                fast_path_target: Some(FileVerificationTarget {
                    remote_path: "/workspace",
                    file_name: "report.pdf",
                    size: None,
                }),
                daemon_file_scope_id: "",
                current_remote_path: "/workspace",
            },
            &entries,
        )
        .unwrap();
        assert_eq!(missing_scope.action, FileVerificationFastPathAction::AbortMissingDaemonScope);

        let inactive = decide_file_verification_fast_path(
            p,
            FileVerificationFastPathIn {
                open: false,
                fast_path_target: None,
                daemon_file_scope_id: "scope-1",
                current_remote_path: "/workspace",
            },
            &entries,
        )
        .unwrap();
        assert_eq!(inactive.action, FileVerificationFastPathAction::NoopInactive);
    }

    #[test]
    fn remote_and_local_panel_projections_and_table_swap() {
        let p = &DEFAULT_TRANSFER_SHEET_POLICY;
        let rem_err = decide_remote_panel_state(
            p,
            FileRemotePanelStateIn {
                remote_loading: false,
                remote_error: Some("permission denied"),
                visible_entry_count: 0,
            },
        )
        .unwrap();
        assert_eq!(rem_err.view_state, FileRemotePanelViewState::Error);
        assert_eq!(rem_err.error_text, "远程目录读取失败：permission denied");

        let loc_perm = decide_local_panel_state(
            p,
            FileLocalPanelStateIn {
                local_loading: false,
                local_permission_granted: Some(false),
                local_permission_error: None,
                local_list_error: None,
                visible_entry_count: 0,
            },
        )
        .unwrap();
        assert_eq!(loc_perm.view_state, FileLocalPanelViewState::PermissionDenied);
        assert_eq!(loc_perm.status_message, "本地文件同步需要先授权存储权限。");

        let loc_empty = decide_local_panel_state(
            p,
            FileLocalPanelStateIn {
                local_loading: false,
                local_permission_granted: Some(true),
                local_permission_error: None,
                local_list_error: None,
                visible_entry_count: 0,
            },
        )
        .unwrap();
        assert_eq!(loc_empty.view_state, FileLocalPanelViewState::Empty);
        assert_eq!(loc_empty.status_message, "空目录");

        const ALT_OPEN: &[FlagRow<u16, 3>] = &[
            FlagRow { when: [IS, ANY, ANY], out: FileEntryOpenIntent::ToggleSelect as u16 },
        ];
        let alt = TransferSheetPolicy {
            entry_open_rows: ALT_OPEN,
            retry_delay_ms: 900,
            ..DEFAULT_TRANSFER_SHEET_POLICY
        };
        assert_eq!(
            decide_file_entry_open_intent(
                &alt,
                FileEntryOpenIn { is_directory: true, can_preview_text: false, browser_mode: false },
            )
            .unwrap()
            .intent,
            FileEntryOpenIntent::ToggleSelect
        );
        assert_eq!(
            decide_file_verification_fast_path(
                &alt,
                FileVerificationFastPathIn {
                    open: false,
                    fast_path_target: None,
                    daemon_file_scope_id: "",
                    current_remote_path: "/",
                },
                &[],
            )
            .unwrap()
            .retry_delay_ms,
            900
        );
    }
}
