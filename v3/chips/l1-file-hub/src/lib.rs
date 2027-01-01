// @chip:circuit-pure
//! Pure L1 domain chips for File Hub path containment, 16 KiB x 8-chunk sliding window
//! flow control, transfer completion verification FSM, and Clipboard Hub idempotent relay.

pub mod clipboard_hub;
pub mod path_preview;
pub mod transfer_fsm;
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
pub use transfer_fsm::{
    project_transfer_ops, step_transfer_lifecycle, TransferAction, TransferEvent,
    TransferLifecyclePolicy, TransferOp, TransferState, TransferStepIn, TransferStepOut,
    DEFAULT_TRANSFER_LIFECYCLE_POLICY, TRANSFER_ENABLED_OPS, TRANSFER_FSM_CHIP_ID,
    TRANSFER_TRANSITIONS,
};
pub use transfer_window::{
    step_transfer_window, TransferWindowIn, TransferWindowOut, TransferWindowPolicy,
    DEFAULT_TRANSFER_WINDOW_POLICY, NATIVE_WRITE_BATCH_CHUNKS, SEND_HIGH_WATERMARK_BYTES,
    SEND_LOW_WATERMARK_BYTES, TRANSFER_WINDOW_CHIP_ID, UPLOAD_WINDOW_CHUNKS, WIRE_CHUNK_BYTES,
};
