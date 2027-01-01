// @chip:circuit-pure
use pipeline_runtime::operators::{
    cmp,
    flag_lut::{FlagRow, ANY, IS, NOT},
    logic,
};
use zterm_v3_l0::{
    flag_decide::{decide_flag_bus, FlagDecisionPolicy, FlagEvalIn},
    path_scope::{normalize_scoped_path, ScopePrefixTable},
};

pub const PATH_PREVIEW_CHIP_ID: &str = "l1.file_hub.path_preview";

pub const DEFAULT_ALLOWED_FILE_PREFIXES: &[&str] = &["uploads", "shared", "deliveries"];

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PreviewVerdict {
    Denied = 0,
    DownloadOnly = 1,
    InlineAllowed = 2,
    InlineReadOnly = 3,
}

// Facts: [path_allowed, is_regular_file, size_within_limit, mime_previewable, is_symlink, hidden_entry, traversal_clean, executable_bit]
// @table:decisions id=zterm_v3_l1_file_hub.preview_eligibility hit=unique
pub const PREVIEW_ELIGIBILITY_ROWS: &[FlagRow<u16, 8>] = &[
    FlagRow { when: [NOT, ANY, ANY, ANY, ANY, ANY, ANY, ANY], out: PreviewVerdict::Denied as u16 },
    FlagRow { when: [IS, ANY, ANY, ANY, ANY, ANY, NOT, ANY], out: PreviewVerdict::Denied as u16 },
    FlagRow { when: [IS, ANY, ANY, ANY, IS, ANY, IS, ANY], out: PreviewVerdict::Denied as u16 },
    FlagRow { when: [IS, NOT, ANY, ANY, NOT, ANY, IS, ANY], out: PreviewVerdict::Denied as u16 },
    FlagRow { when: [IS, IS, IS, IS, NOT, NOT, IS, NOT], out: PreviewVerdict::InlineAllowed as u16 },
    FlagRow { when: [IS, IS, IS, IS, NOT, IS, IS, NOT], out: PreviewVerdict::InlineReadOnly as u16 },
    FlagRow { when: [IS, IS, IS, IS, NOT, ANY, IS, IS], out: PreviewVerdict::InlineReadOnly as u16 },
    FlagRow { when: [IS, IS, NOT, ANY, NOT, ANY, IS, ANY], out: PreviewVerdict::DownloadOnly as u16 },
    FlagRow { when: [IS, IS, IS, NOT, NOT, ANY, IS, ANY], out: PreviewVerdict::DownloadOnly as u16 },
];

#[derive(Debug, Clone, Copy)]
pub struct FilePathPolicy<'a> {
    pub scope: ScopePrefixTable<'a>,
    pub preview_flags: FlagDecisionPolicy<'a, u16, 8>,
    pub max_preview_bytes: u64,
}

pub const DEFAULT_FILE_PATH_POLICY: FilePathPolicy<'static> = FilePathPolicy {
    scope: ScopePrefixTable {
        allowed_prefixes: DEFAULT_ALLOWED_FILE_PREFIXES,
        default_duration_unit_ms: 1_000,
        cidr_network: [127, 0, 0, 0],
        cidr_prefix_len: 8,
        empty_prefix_allows_all: false,
        reject_parent_traversal: true,
    },
    preview_flags: FlagDecisionPolicy {
        rows: PREVIEW_ELIGIBILITY_ROWS,
        required_mask: 0,
        enforce_mask: false,
        deny_on_empty_mask: false,
    },
    max_preview_bytes: 2 * 1024 * 1024,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FilePathCheckIn<'a> {
    pub raw_path: &'a str,
    pub file_size_bytes: u64,
    pub is_regular_file: bool,
    pub mime_previewable: bool,
    pub is_symlink: bool,
    pub hidden_entry: bool,
    pub executable_bit: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FilePathCheckOut {
    pub file_size_bytes: u64,
    pub preview_verdict: u16,
    pub path_allowed: bool,
    pub size_within_limit: bool,
    pub preview_eligible: bool,
}

const _: () = assert!(core::mem::size_of::<FilePathCheckIn<'_>>() <= 128);
const _: () = assert!(core::mem::size_of::<FilePathCheckOut>() <= 128);

pub fn resolve_contained_path(
    policy: &FilePathPolicy<'_>,
    raw_path: &str,
) -> Result<String, &'static str> {
    normalize_scoped_path(&policy.scope, raw_path)
}

pub fn evaluate_file_path(
    policy: &FilePathPolicy<'_>,
    input: FilePathCheckIn<'_>,
) -> FilePathCheckOut {
    let scoped = resolve_contained_path(policy, input.raw_path);
    let path_allowed = scoped.is_ok();
    let traversal_clean = scoped
        .as_ref()
        .err()
        .map(|err| *err != "SCOPE_PARENT_TRAVERSAL")
        .unwrap_or(true);
    let size_within_limit = cmp::le(input.file_size_bytes, policy.max_preview_bytes);
    let facts = [
        path_allowed,
        input.is_regular_file,
        size_within_limit,
        input.mime_previewable,
        input.is_symlink,
        input.hidden_entry,
        traversal_clean,
        input.executable_bit,
    ];
    let verdict = decide_flag_bus(
        &policy.preview_flags,
        FlagEvalIn {
            facts,
            context_id: input.file_size_bytes,
            mask_override: 0,
        },
    )
    .map(|out| out.verdict)
    .unwrap_or(PreviewVerdict::Denied as u16);
    let preview_eligible = logic::or(
        verdict == PreviewVerdict::InlineAllowed as u16,
        verdict == PreviewVerdict::InlineReadOnly as u16,
    );
    FilePathCheckOut {
        file_size_bytes: input.file_size_bytes,
        preview_verdict: verdict,
        path_allowed,
        size_within_limit,
        preview_eligible,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enforces_prefix_containment_and_blocks_traversal() {
        assert_eq!(
            resolve_contained_path(&DEFAULT_FILE_PATH_POLICY, ".\\uploads\\report.txt"),
            Ok("uploads/report.txt".to_owned())
        );
        assert_eq!(
            resolve_contained_path(&DEFAULT_FILE_PATH_POLICY, "uploads/../secret.txt"),
            Err("SCOPE_PARENT_TRAVERSAL")
        );
        assert_eq!(
            resolve_contained_path(&DEFAULT_FILE_PATH_POLICY, "private/notes.txt"),
            Err("SCOPE_PREFIX_DENIED")
        );

        let allowed = evaluate_file_path(
            &DEFAULT_FILE_PATH_POLICY,
            FilePathCheckIn {
                raw_path: "shared/readme.md",
                file_size_bytes: 1_024,
                is_regular_file: true,
                mime_previewable: true,
                is_symlink: false,
                hidden_entry: false,
                executable_bit: false,
            },
        );
        assert!(allowed.path_allowed && allowed.preview_eligible);
        assert_eq!(allowed.preview_verdict, PreviewVerdict::InlineAllowed as u16);

        let oversize = evaluate_file_path(
            &DEFAULT_FILE_PATH_POLICY,
            FilePathCheckIn {
                raw_path: "shared/archive.bin",
                file_size_bytes: 10 * 1024 * 1024,
                is_regular_file: true,
                mime_previewable: true,
                is_symlink: false,
                hidden_entry: false,
                executable_bit: false,
            },
        );
        assert_eq!(oversize.preview_verdict, PreviewVerdict::DownloadOnly as u16);
        assert!(!oversize.preview_eligible);
    }

    #[test]
    fn table_swap_mutates_prefix_scope_and_preview_limit() {
        let alt_policy = FilePathPolicy {
            scope: ScopePrefixTable {
                allowed_prefixes: &["private"],
                ..DEFAULT_FILE_PATH_POLICY.scope
            },
            max_preview_bytes: 512,
            ..DEFAULT_FILE_PATH_POLICY
        };
        let req = FilePathCheckIn {
            raw_path: "private/log.txt",
            file_size_bytes: 1_024,
            is_regular_file: true,
            mime_previewable: true,
            is_symlink: false,
            hidden_entry: false,
            executable_bit: false,
        };
        let default_out = evaluate_file_path(&DEFAULT_FILE_PATH_POLICY, req);
        let alt_out = evaluate_file_path(&alt_policy, req);
        assert!(!default_out.path_allowed);
        assert!(alt_out.path_allowed && !alt_out.size_within_limit);
        assert_eq!(alt_out.preview_verdict, PreviewVerdict::DownloadOnly as u16);
    }
}
