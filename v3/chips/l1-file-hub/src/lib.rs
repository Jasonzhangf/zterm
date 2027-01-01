// @chip:circuit-pure
//! Pure L1 domain chips for File Hub path containment, 16 KiB x 8-chunk sliding window
//! flow control, transfer completion verification FSM, and Clipboard Hub idempotent relay.

pub mod clipboard_hub;
pub mod path_preview;
pub mod quick_transfer;
pub mod superhub_drop;
pub mod transfer_fsm;
pub mod transfer_session;
pub mod transfer_sheet;
pub mod transfer_window;

pub use clipboard_hub::{
    canonicalize_clipboard_alias, classify_clipboard_marker, evaluate_clipboard_relay,
    project_clipboard_snapshot, ClipboardHubPolicy, ClipboardRelayIn, ClipboardRelayOut,
    CLIPBOARD_HUB_CHIP_ID, CLIPBOARD_KEY_ALIASES, CLIPBOARD_PREFIX_ROUTES,
    DEFAULT_CLIPBOARD_HUB_POLICY,
};
pub use path_preview::{
    evaluate_file_path, resolve_contained_path, FilePathCheckIn, FilePathCheckOut,
    FilePathPolicy, PreviewVerdict, DEFAULT_FILE_PATH_POLICY, PATH_PREVIEW_CHIP_ID,
    PREVIEW_ELIGIBILITY_ROWS,
};
pub use quick_transfer::{
    decide_external_drop_outcome, decide_file_hub_sort_rule, decide_remote_file_open_disposition,
    filter_file_hub_audience_indices, resolve_collision_free_file_name, ExternalDropChoice,
    ExternalDropIn, ExternalDropOut, ExternalDropOutcome, FileHubSortDirection, FileHubSortField,
    FileHubSortIn, FileHubSortOut, QuickTransferPolicy, RemoteFileOpenDisposition,
    RemoteFileOpenOut, COMPOUND_ARCHIVE_EXTENSIONS, DEFAULT_QUICK_TRANSFER_POLICY,
    EXTERNAL_DROP_OUTCOME_NAMES, EXTERNAL_DROP_OUTCOME_ROWS, FILE_HUB_SORT_RULE_ROWS,
    QUICK_TRANSFER_CHIP_ID, REMOTE_FILE_DISPOSITION_NAMES, REMOTE_FILE_EXECUTABLE_EXTENSIONS,
    REMOTE_FILE_OPEN_DISPOSITION_ROWS,
};
pub use superhub_drop::{
    decide_super_hub_drop_route, is_image_drop_file, parse_drop_payload_items, DropPayloadItem,
    DropPayloadItemKind, RawDropItemIn, SuperHubDropPolicy, SuperHubDropRouteChoice,
    SuperHubDropRouteIn, SuperHubDropRouteOut, SuperHubDropRouteOutcome,
    DEFAULT_SUPERHUB_DROP_POLICY, DROP_MEDIA_DEFAULT_MIMES, IMAGE_DROP_FILE_EXTENSIONS,
    SUPERHUB_DROP_CHIP_ID, SUPERHUB_DROP_OUTCOME_NAMES, SUPERHUB_DROP_ROUTE_ROWS,
};
pub use transfer_fsm::{
    project_transfer_ops, step_transfer_lifecycle, TransferAction, TransferEvent,
    TransferLifecyclePolicy, TransferOp, TransferState, TransferStepIn, TransferStepOut,
    DEFAULT_TRANSFER_LIFECYCLE_POLICY, TRANSFER_ENABLED_OPS, TRANSFER_FSM_CHIP_ID,
    TRANSFER_TRANSITIONS,
};
pub use transfer_session::{
    download_chunk_admission, download_completion_policy, download_completion_policy_chunks,
    download_start_admission, preview_chunk_admission, DownloadChunkAdmissionIn,
    DownloadChunkAdmissionOut, DownloadCompletionPolicyIn, DownloadCompletionPolicyOut,
    DownloadStartAdmissionIn, DownloadStartAdmissionOut, FileDownloadChunkAdmissionAction,
    FileDownloadCompletionOutcome, FileDownloadStartAdmissionAction,
    FilePreviewChunkAdmissionAction, PreviewChunkAdmissionIn, PreviewChunkAdmissionOut,
    TransferSessionPolicy, DEFAULT_TRANSFER_SESSION_POLICY, FILE_DOWNLOAD_CHUNK_ADMISSION_ROWS,
    FILE_DOWNLOAD_COMPLETION_POLICY_ROWS, FILE_DOWNLOAD_START_ADMISSION_ROWS,
    FILE_PREVIEW_CHUNK_ADMISSION_ROWS, TEXT_PREVIEW_MAX_BYTES, TRANSFER_SESSION_CHIP_ID,
};
pub use transfer_sheet::{
    decide_file_entry_open_intent, decide_file_verification_fast_path, decide_local_panel_state,
    decide_remote_panel_state, FileEntryOpenIn, FileEntryOpenIntent, FileEntryOpenOut,
    FileLocalPanelStateIn, FileLocalPanelStateOut, FileLocalPanelViewState,
    FileRemotePanelStateIn, FileRemotePanelStateOut, FileRemotePanelViewState,
    FileVerificationDownloadSpec, FileVerificationFastPathAction, FileVerificationFastPathIn,
    FileVerificationFastPathOut, FileVerificationTarget, RemoteEntrySummary, TransferSheetPolicy,
    DEFAULT_TRANSFER_SHEET_POLICY, DEFAULT_VERIFICATION_RETRY_DELAY_MS,
    FILE_BROWSER_ENTRY_OPEN_ROWS, FILE_LOCAL_PANEL_STATE_ROWS, FILE_REMOTE_PANEL_STATE_ROWS,
    FILE_VERIFICATION_FAST_PATH_ROWS, TRANSFER_SHEET_CHIP_ID,
};
pub use transfer_window::{
    step_transfer_window, TransferWindowIn, TransferWindowOut, TransferWindowPolicy,
    DEFAULT_TRANSFER_WINDOW_POLICY, NATIVE_WRITE_BATCH_CHUNKS, SEND_HIGH_WATERMARK_BYTES,
    SEND_LOW_WATERMARK_BYTES, TRANSFER_WINDOW_CHIP_ID, UPLOAD_WINDOW_CHUNKS, WIRE_CHUNK_BYTES,
};
