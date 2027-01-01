//! Cold-path JSON dispatch handlers for Domain 1 (`zterm-v3-l1-file-hub`):
//! `quick_transfer`, `transfer_sheet`, and `transfer_session`.

use serde::{Deserialize, Serialize};
use zterm_v3_l1_file_hub::{
    decide_external_drop_outcome, decide_file_entry_open_intent, decide_file_hub_sort_rule,
    decide_file_verification_fast_path, decide_local_panel_state,
    decide_remote_file_open_disposition, decide_remote_panel_state, download_chunk_admission,
    download_completion_policy_chunks, download_start_admission, filter_file_hub_audience_indices,
    preview_chunk_admission, resolve_collision_free_file_name, DownloadChunkAdmissionIn,
    DownloadStartAdmissionIn, ExternalDropChoice, ExternalDropIn, ExternalDropOutcome,
    FileDownloadChunkAdmissionAction, FileDownloadCompletionOutcome,
    FileDownloadStartAdmissionAction, FileEntryOpenIn, FileEntryOpenIntent,
    FileHubSortDirection, FileHubSortField, FileHubSortIn, FileLocalPanelStateIn,
    FileLocalPanelViewState, FilePreviewChunkAdmissionAction, FileRemotePanelStateIn,
    FileRemotePanelViewState, FileVerificationFastPathAction, FileVerificationFastPathIn,
    FileVerificationTarget, PreviewChunkAdmissionIn, RemoteEntrySummary,
    RemoteFileOpenDisposition, DEFAULT_QUICK_TRANSFER_POLICY, DEFAULT_TRANSFER_SESSION_POLICY,
    DEFAULT_TRANSFER_SHEET_POLICY,
};

use crate::cold_ops::{run_json, ERR_BAD_INPUT};

pub const COLD_OP_EXTERNAL_DROP_OUTCOME: u32 = 9;
pub const COLD_OP_REMOTE_FILE_OPEN_DISPOSITION: u32 = 10;
pub const COLD_OP_COLLISION_FREE_FILE_NAME: u32 = 11;
pub const COLD_OP_FILE_HUB_AUDIENCE_INDICES: u32 = 12;
pub const COLD_OP_FILE_HUB_SORT_RULE: u32 = 13;
pub const COLD_OP_FILE_ENTRY_OPEN_INTENT: u32 = 14;
pub const COLD_OP_FILE_VERIFICATION_FAST_PATH: u32 = 15;
pub const COLD_OP_REMOTE_PANEL_STATE: u32 = 16;
pub const COLD_OP_LOCAL_PANEL_STATE: u32 = 17;
pub const COLD_OP_DOWNLOAD_START_ADMISSION: u32 = 18;
pub const COLD_OP_PREVIEW_CHUNK_ADMISSION: u32 = 19;
pub const COLD_OP_DOWNLOAD_CHUNK_ADMISSION: u32 = 20;
pub const COLD_OP_DOWNLOAD_COMPLETION_POLICY: u32 = 21;

macro_rules! wire_enum_pair {
    ($wire:ident <-> $domain:ident { $($variant:ident),+ $(,)? }) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
        #[serde(rename_all = "kebab-case")]
        enum $wire { $($variant),+ }
        impl From<$wire> for $domain {
            fn from(v: $wire) -> Self { match v { $($wire::$variant => $domain::$variant),+ } }
        }
        impl From<$domain> for $wire {
            fn from(v: $domain) -> Self { match v { $($domain::$variant => $wire::$variant),+ } }
        }
    };
}

wire_enum_pair!(WireDropChoice <-> ExternalDropChoice { OpenRemote, PastePathRemote, SendHub, Cancel });
wire_enum_pair!(WireDropOutcome <-> ExternalDropOutcome { UploadAndOpenRemote, UploadAndPastePath, OpenHubTargetPicker, Cancel });
wire_enum_pair!(WireOpenDisposition <-> RemoteFileOpenDisposition { OpenDefaultApp, RevealInManager });
wire_enum_pair!(WireSortField <-> FileHubSortField { Time, Name });
wire_enum_pair!(WireSortDir <-> FileHubSortDirection { Asc, Desc });
wire_enum_pair!(WireEntryIntent <-> FileEntryOpenIntent { EnterDirectory, PreviewText, UnsupportedBrowserPreview, ToggleSelect });
wire_enum_pair!(WireFastPathAction <-> FileVerificationFastPathAction {
    NoopInactive, AbortMissingDaemonScope, DownloadWithExplicitSize,
    NavigateTargetRemotePath, ScheduleRemoteListRetry, DownloadMatchedRemoteEntry,
});
wire_enum_pair!(WireRemoteViewState <-> FileRemotePanelViewState { Loading, Error, Empty, Entries });
wire_enum_pair!(WireLocalViewState <-> FileLocalPanelViewState { Loading, PermissionDenied, ListError, Empty, Entries });
wire_enum_pair!(WireStartAction <-> FileDownloadStartAdmissionAction {
    RejectDisposed, RejectGenerationChanged, RejectScopeChanged, StartBinaryFastPath, StartChunkedWsDownload,
});
wire_enum_pair!(WirePreviewAction <-> FilePreviewChunkAdmissionAction {
    FailInvalidBounds, FailConflictingCount, FailDecodeError, FailExceedsLimit, AcceptPreviewChunk,
});
wire_enum_pair!(WireChunkAction <-> FileDownloadChunkAdmissionAction {
    RejectInactive, RejectInvalidBounds, RejectConflictingCount,
    DedupIdentical, RejectConflictingDuplicate, RejectDecodeError, AcceptDownloadChunk,
});
wire_enum_pair!(WireCompletionOutcome <-> FileDownloadCompletionOutcome {
    FailMissingChunks, FailSourceSizeChanged, FailPayloadSizeMismatch, IntegrityOk,
});

// --- quick_transfer ---

#[derive(Deserialize)]
struct ExternalDropReq {
    has_active_remote_panel: bool,
    choice: WireDropChoice,
}

#[derive(Serialize)]
struct ExternalDropResp {
    outcome: WireDropOutcome,
}

#[derive(Deserialize)]
struct RemoteOpenReq {
    file_name: String,
}

#[derive(Serialize)]
struct RemoteOpenResp {
    disposition: WireOpenDisposition,
    is_executable: bool,
}

#[derive(Deserialize)]
struct CollisionFreeReq {
    existing_names: Vec<String>,
    file_name: String,
}

#[derive(Serialize)]
struct CollisionFreeResp {
    file_name: String,
}

#[derive(Deserialize)]
struct AudienceFilterReq {
    item_targets: Vec<Vec<String>>,
    current_device_keys: Vec<String>,
    show_all: bool,
}

#[derive(Serialize)]
struct AudienceFilterResp {
    indices: Vec<usize>,
}

#[derive(Deserialize)]
struct SortRuleReq {
    field: WireSortField,
    direction: WireSortDir,
}

#[derive(Serialize)]
struct SortRuleResp {
    primary: WireSortField,
    sign: i8,
}

// --- transfer_sheet ---

#[derive(Deserialize)]
struct EntryOpenReq {
    is_directory: bool,
    can_preview_text: bool,
    browser_mode: bool,
}

#[derive(Serialize)]
struct EntryOpenResp {
    intent: WireEntryIntent,
}

#[derive(Deserialize)]
struct WireVerificationTarget {
    remote_path: String,
    file_name: String,
    #[serde(default)]
    size: Option<u64>,
}

#[derive(Deserialize)]
struct WireRemoteEntry {
    name: String,
    is_file: bool,
    size: u64,
}

#[derive(Deserialize)]
struct FastPathReq {
    open: bool,
    #[serde(default)]
    fast_path_target: Option<WireVerificationTarget>,
    daemon_file_scope_id: String,
    current_remote_path: String,
    #[serde(default)]
    remote_entries: Vec<WireRemoteEntry>,
}

#[derive(Serialize)]
struct WireDownloadSpec {
    file_name: String,
    size: u64,
    remote_dir: String,
}

#[derive(Serialize)]
struct FastPathResp {
    action: WireFastPathAction,
    download_spec: Option<WireDownloadSpec>,
    retry_delay_ms: u64,
}

#[derive(Deserialize)]
struct RemotePanelReq {
    remote_loading: bool,
    #[serde(default)]
    remote_error: Option<String>,
    visible_entry_count: usize,
}

#[derive(Serialize)]
struct RemotePanelResp {
    view_state: WireRemoteViewState,
    error_text: String,
}

#[derive(Deserialize)]
struct LocalPanelReq {
    local_loading: bool,
    #[serde(default)]
    local_permission_granted: Option<bool>,
    #[serde(default)]
    local_permission_error: Option<String>,
    #[serde(default)]
    local_list_error: Option<String>,
    visible_entry_count: usize,
}

#[derive(Serialize)]
struct LocalPanelResp {
    view_state: WireLocalViewState,
    status_message: String,
}

// --- transfer_session ---

#[derive(Deserialize)]
struct StartAdmissionReq {
    disposed: bool,
    #[serde(default)]
    probe_generation: Option<u64>,
    open_download_generation: u64,
    intent_scope_id: String,
    session_scope_id: String,
    has_resolved_destination: bool,
    binary_download_enabled: bool,
    has_fetch_binary_file: bool,
}

#[derive(Serialize)]
struct StartAdmissionResp {
    action: WireStartAction,
}

#[derive(Deserialize)]
struct PreviewChunkReq {
    chunk_index: i64,
    total_chunks: i64,
    data_base64: String,
    #[serde(default)]
    expected_chunks: Option<i64>,
    #[serde(default)]
    previous_chunk_bytes: usize,
    #[serde(default)]
    current_received_bytes: usize,
    #[serde(default)]
    max_preview_bytes: Option<usize>,
}

#[derive(Serialize)]
struct PreviewChunkResp {
    action: WirePreviewAction,
    chunk_byte_length: usize,
    next_received_bytes: usize,
    error_message: Option<String>,
}

#[derive(Deserialize)]
struct DownloadChunkReq {
    has_active_assembly: bool,
    chunk_index: i64,
    total_chunks: i64,
    data_base64: String,
    #[serde(default)]
    expected_chunks: Option<i64>,
    #[serde(default)]
    existing_chunk_data: Option<String>,
}

#[derive(Serialize)]
struct DownloadChunkResp {
    action: WireChunkAction,
    chunk_byte_length: usize,
}

#[derive(Deserialize)]
struct CompletionReq {
    #[serde(default)]
    expected_chunks: Option<i64>,
    #[serde(default)]
    ordered_chunks: Vec<Option<String>>,
    tracked_total_bytes: u64,
    tracked_received_bytes: u64,
    reported_total_bytes: u64,
}

#[derive(Serialize)]
struct CompletionResp {
    outcome: WireCompletionOutcome,
    error_message: Option<String>,
}

/// Dispatches Domain 1 (`l1-file-hub`) cold opcodes (`9..=21`). Returns `None` if unrecognized.
pub(crate) fn dispatch_file_hub_op(op_code: u32, req_bytes: &[u8]) -> Option<Result<Vec<u8>, i32>> {
    match op_code {
        COLD_OP_EXTERNAL_DROP_OUTCOME => Some(run_json(req_bytes, |req: ExternalDropReq| {
            let out = decide_external_drop_outcome(
                &DEFAULT_QUICK_TRANSFER_POLICY,
                ExternalDropIn {
                    has_active_remote_panel: req.has_active_remote_panel,
                    choice: req.choice.into(),
                },
            )
            .map_err(|_| ERR_BAD_INPUT)?;
            Ok(ExternalDropResp {
                outcome: out.outcome.into(),
            })
        })),
        COLD_OP_REMOTE_FILE_OPEN_DISPOSITION => Some(run_json(req_bytes, |req: RemoteOpenReq| {
            let out = decide_remote_file_open_disposition(
                &DEFAULT_QUICK_TRANSFER_POLICY,
                &req.file_name,
            )
            .map_err(|_| ERR_BAD_INPUT)?;
            Ok(RemoteOpenResp {
                disposition: out.disposition.into(),
                is_executable: out.is_executable,
            })
        })),
        COLD_OP_COLLISION_FREE_FILE_NAME => Some(run_json(req_bytes, |req: CollisionFreeReq| {
            let existing: Vec<&str> = req.existing_names.iter().map(String::as_str).collect();
            let file_name = resolve_collision_free_file_name(
                &DEFAULT_QUICK_TRANSFER_POLICY,
                &existing,
                &req.file_name,
            );
            Ok(CollisionFreeResp { file_name })
        })),
        COLD_OP_FILE_HUB_AUDIENCE_INDICES => Some(run_json(req_bytes, |req: AudienceFilterReq| {
            let targets_owned: Vec<Vec<&str>> = req
                .item_targets
                .iter()
                .map(|group| group.iter().map(String::as_str).collect())
                .collect();
            let target_slices: Vec<&[&str]> = targets_owned.iter().map(Vec::as_slice).collect();
            let device_keys: Vec<&str> = req.current_device_keys.iter().map(String::as_str).collect();
            let indices = filter_file_hub_audience_indices(&target_slices, &device_keys, req.show_all);
            Ok(AudienceFilterResp { indices })
        })),
        COLD_OP_FILE_HUB_SORT_RULE => Some(run_json(req_bytes, |req: SortRuleReq| {
            let out = decide_file_hub_sort_rule(
                &DEFAULT_QUICK_TRANSFER_POLICY,
                FileHubSortIn {
                    field: req.field.into(),
                    direction: req.direction.into(),
                },
            )
            .map_err(|_| ERR_BAD_INPUT)?;
            Ok(SortRuleResp {
                primary: out.primary.into(),
                sign: out.sign,
            })
        })),
        COLD_OP_FILE_ENTRY_OPEN_INTENT => Some(run_json(req_bytes, |req: EntryOpenReq| {
            let out = decide_file_entry_open_intent(
                &DEFAULT_TRANSFER_SHEET_POLICY,
                FileEntryOpenIn {
                    is_directory: req.is_directory,
                    can_preview_text: req.can_preview_text,
                    browser_mode: req.browser_mode,
                },
            )
            .map_err(|_| ERR_BAD_INPUT)?;
            Ok(EntryOpenResp {
                intent: out.intent.into(),
            })
        })),
        COLD_OP_FILE_VERIFICATION_FAST_PATH => Some(run_json(req_bytes, |req: FastPathReq| {
            let target = req.fast_path_target.as_ref().map(|t| FileVerificationTarget {
                remote_path: &t.remote_path,
                file_name: &t.file_name,
                size: t.size,
            });
            let entries: Vec<RemoteEntrySummary<'_>> = req
                .remote_entries
                .iter()
                .map(|e| RemoteEntrySummary {
                    name: &e.name,
                    is_file: e.is_file,
                    size: e.size,
                })
                .collect();
            let out = decide_file_verification_fast_path(
                &DEFAULT_TRANSFER_SHEET_POLICY,
                FileVerificationFastPathIn {
                    open: req.open,
                    fast_path_target: target,
                    daemon_file_scope_id: &req.daemon_file_scope_id,
                    current_remote_path: &req.current_remote_path,
                },
                &entries,
            )
            .map_err(|_| ERR_BAD_INPUT)?;
            Ok(FastPathResp {
                action: out.action.into(),
                download_spec: out.download_spec.map(|s| WireDownloadSpec {
                    file_name: s.file_name,
                    size: s.size,
                    remote_dir: s.remote_dir,
                }),
                retry_delay_ms: out.retry_delay_ms,
            })
        })),
        COLD_OP_REMOTE_PANEL_STATE => Some(run_json(req_bytes, |req: RemotePanelReq| {
            let out = decide_remote_panel_state(
                &DEFAULT_TRANSFER_SHEET_POLICY,
                FileRemotePanelStateIn {
                    remote_loading: req.remote_loading,
                    remote_error: req.remote_error.as_deref(),
                    visible_entry_count: req.visible_entry_count,
                },
            )
            .map_err(|_| ERR_BAD_INPUT)?;
            Ok(RemotePanelResp {
                view_state: out.view_state.into(),
                error_text: out.error_text,
            })
        })),
        COLD_OP_LOCAL_PANEL_STATE => Some(run_json(req_bytes, |req: LocalPanelReq| {
            let out = decide_local_panel_state(
                &DEFAULT_TRANSFER_SHEET_POLICY,
                FileLocalPanelStateIn {
                    local_loading: req.local_loading,
                    local_permission_granted: req.local_permission_granted,
                    local_permission_error: req.local_permission_error.as_deref(),
                    local_list_error: req.local_list_error.as_deref(),
                    visible_entry_count: req.visible_entry_count,
                },
            )
            .map_err(|_| ERR_BAD_INPUT)?;
            Ok(LocalPanelResp {
                view_state: out.view_state.into(),
                status_message: out.status_message,
            })
        })),
        COLD_OP_DOWNLOAD_START_ADMISSION => Some(run_json(req_bytes, |req: StartAdmissionReq| {
            let out = download_start_admission(
                &DEFAULT_TRANSFER_SESSION_POLICY,
                DownloadStartAdmissionIn {
                    disposed: req.disposed,
                    probe_generation: req.probe_generation,
                    open_download_generation: req.open_download_generation,
                    intent_scope_id: &req.intent_scope_id,
                    session_scope_id: &req.session_scope_id,
                    has_resolved_destination: req.has_resolved_destination,
                    binary_download_enabled: req.binary_download_enabled,
                    has_fetch_binary_file: req.has_fetch_binary_file,
                },
            )
            .map_err(|_| ERR_BAD_INPUT)?;
            Ok(StartAdmissionResp {
                action: out.action.into(),
            })
        })),
        COLD_OP_PREVIEW_CHUNK_ADMISSION => Some(run_json(req_bytes, |req: PreviewChunkReq| {
            let out = preview_chunk_admission(
                &DEFAULT_TRANSFER_SESSION_POLICY,
                PreviewChunkAdmissionIn {
                    chunk_index: req.chunk_index,
                    total_chunks: req.total_chunks,
                    data_base64: &req.data_base64,
                    expected_chunks: req.expected_chunks,
                    previous_chunk_bytes: req.previous_chunk_bytes,
                    current_received_bytes: req.current_received_bytes,
                    max_preview_bytes: req.max_preview_bytes,
                },
            )
            .map_err(|_| ERR_BAD_INPUT)?;
            Ok(PreviewChunkResp {
                action: out.action.into(),
                chunk_byte_length: out.chunk_byte_length,
                next_received_bytes: out.next_received_bytes,
                error_message: out.error_message,
            })
        })),
        COLD_OP_DOWNLOAD_CHUNK_ADMISSION => Some(run_json(req_bytes, |req: DownloadChunkReq| {
            let out = download_chunk_admission(
                &DEFAULT_TRANSFER_SESSION_POLICY,
                DownloadChunkAdmissionIn {
                    has_active_assembly: req.has_active_assembly,
                    chunk_index: req.chunk_index,
                    total_chunks: req.total_chunks,
                    data_base64: &req.data_base64,
                    expected_chunks: req.expected_chunks,
                    existing_chunk_data: req.existing_chunk_data.as_deref(),
                },
            )
            .map_err(|_| ERR_BAD_INPUT)?;
            Ok(DownloadChunkResp {
                action: out.action.into(),
                chunk_byte_length: out.chunk_byte_length,
            })
        })),
        COLD_OP_DOWNLOAD_COMPLETION_POLICY => Some(run_json(req_bytes, |req: CompletionReq| {
            let chunks: Vec<Option<&str>> = req
                .ordered_chunks
                .iter()
                .map(Option::as_deref)
                .collect();
            let out = download_completion_policy_chunks(
                &DEFAULT_TRANSFER_SESSION_POLICY,
                req.expected_chunks,
                &chunks,
                req.tracked_total_bytes,
                req.tracked_received_bytes,
                req.reported_total_bytes,
            )
            .map_err(|_| ERR_BAD_INPUT)?;
            Ok(CompletionResp {
                outcome: out.outcome.into(),
                error_message: out.error_message,
            })
        })),
        _ => None,
    }
}
