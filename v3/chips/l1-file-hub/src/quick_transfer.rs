// @chip:circuit-pure
//! Pure File Hub quick-transfer policies mirroring `packages/shared/src/file-hub/quick-transfer-policy.ts`.
//! Zero I/O, zero platform names, zero handwritten control flow outside `#[cfg(test)]`.

use std::collections::BTreeSet;

use pipeline_runtime::operators::{
    cmp,
    flag_lut::{FlagRow, Tagged, IS, NOT},
    fold, logic, lut, mux,
};
use zterm_v3_l0::flag_decide::{decide_tagged_flags, FlagDecisionPolicy};

pub const QUICK_TRANSFER_CHIP_ID: &str = "l1.file_hub.quick_transfer";

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExternalDropChoice {
    OpenRemote = 0,
    PastePathRemote = 1,
    SendHub = 2,
    Cancel = 3,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExternalDropOutcome {
    UploadAndOpenRemote = 0,
    UploadAndPastePath = 1,
    OpenHubTargetPicker = 2,
    Cancel = 3,
}

// Facts: [has_active_remote_panel, open_remote, paste_path_remote, send_hub, cancel]
// @table:decisions id=zterm_v3_l1_file_hub.external_drop_outcome hit=unique
pub const EXTERNAL_DROP_OUTCOME_ROWS: &[FlagRow<u16, 5>] = &[
    FlagRow { when: [IS, IS, NOT, NOT, NOT], out: ExternalDropOutcome::UploadAndOpenRemote as u16 },
    FlagRow { when: [IS, NOT, IS, NOT, NOT], out: ExternalDropOutcome::UploadAndPastePath as u16 },
    FlagRow { when: [IS, NOT, NOT, IS, NOT], out: ExternalDropOutcome::OpenHubTargetPicker as u16 },
    FlagRow { when: [IS, NOT, NOT, NOT, IS], out: ExternalDropOutcome::Cancel as u16 },
    FlagRow { when: [NOT, IS, NOT, NOT, NOT], out: ExternalDropOutcome::OpenHubTargetPicker as u16 },
    FlagRow { when: [NOT, NOT, IS, NOT, NOT], out: ExternalDropOutcome::OpenHubTargetPicker as u16 },
    FlagRow { when: [NOT, NOT, NOT, IS, NOT], out: ExternalDropOutcome::OpenHubTargetPicker as u16 },
    FlagRow { when: [NOT, NOT, NOT, NOT, IS], out: ExternalDropOutcome::Cancel as u16 },
];

pub const EXTERNAL_DROP_OUTCOME_NAMES: &[(u16, &str)] = &[
    (ExternalDropOutcome::UploadAndOpenRemote as u16, "upload-and-open-remote"),
    (ExternalDropOutcome::UploadAndPastePath as u16, "upload-and-paste-path"),
    (ExternalDropOutcome::OpenHubTargetPicker as u16, "open-hub-target-picker"),
    (ExternalDropOutcome::Cancel as u16, "cancel"),
];

const EXTERNAL_DROP_OUTCOME_DECODE: &[(u16, ExternalDropOutcome)] = &[
    (ExternalDropOutcome::UploadAndOpenRemote as u16, ExternalDropOutcome::UploadAndOpenRemote),
    (ExternalDropOutcome::UploadAndPastePath as u16, ExternalDropOutcome::UploadAndPastePath),
    (ExternalDropOutcome::OpenHubTargetPicker as u16, ExternalDropOutcome::OpenHubTargetPicker),
    (ExternalDropOutcome::Cancel as u16, ExternalDropOutcome::Cancel),
];

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RemoteFileOpenDisposition {
    OpenDefaultApp = 0,
    RevealInManager = 1,
}

pub const REMOTE_FILE_EXECUTABLE_EXTENSIONS: &[&str] = &[
    "sh",
    "command",
    "bash",
    "zsh",
    "csh",
    "fish",
    "exe",
    "bat",
    "cmd",
    "com",
    "ps1",
    "vbs",
    "msi",
    "dmg",
    "pkg",
    "app",
    "apk",
    "hap",
    "deb",
    "rpm",
    "run",
    "appimage",
    "jar",
    "scr",
    "pif",
];

pub const COMPOUND_ARCHIVE_EXTENSIONS: &[&str] = &[
    ".tar.gz",
    ".tar.bz2",
    ".tar.xz",
    ".tar.zst",
    ".tar.lz",
    ".tar.lzma",
];

// Facts: [is_executable]
// @table:decisions id=zterm_v3_l1_file_hub.remote_file_open_disposition hit=unique
pub const REMOTE_FILE_OPEN_DISPOSITION_ROWS: &[FlagRow<u16, 1>] = &[
    FlagRow { when: [IS], out: RemoteFileOpenDisposition::RevealInManager as u16 },
    FlagRow { when: [NOT], out: RemoteFileOpenDisposition::OpenDefaultApp as u16 },
];

pub const REMOTE_FILE_DISPOSITION_NAMES: &[(u16, &str)] = &[
    (RemoteFileOpenDisposition::OpenDefaultApp as u16, "open-default-app"),
    (RemoteFileOpenDisposition::RevealInManager as u16, "reveal-in-manager"),
];

const REMOTE_FILE_DISPOSITION_DECODE: &[(u16, RemoteFileOpenDisposition)] = &[
    (RemoteFileOpenDisposition::OpenDefaultApp as u16, RemoteFileOpenDisposition::OpenDefaultApp),
    (RemoteFileOpenDisposition::RevealInManager as u16, RemoteFileOpenDisposition::RevealInManager),
];

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileHubSortField {
    Time = 0,
    Name = 1,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileHubSortDirection {
    Asc = 0,
    Desc = 1,
}

// Facts: [is_name_field, is_desc_direction]
// Outputs: 0=(time, +1), 1=(time, -1), 2=(name, +1), 3=(name, -1)
// @table:decisions id=zterm_v3_l1_file_hub.file_hub_sort_rules hit=unique
pub const FILE_HUB_SORT_RULE_ROWS: &[FlagRow<u16, 2>] = &[
    FlagRow { when: [NOT, NOT], out: 0 },
    FlagRow { when: [NOT, IS], out: 1 },
    FlagRow { when: [IS, NOT], out: 2 },
    FlagRow { when: [IS, IS], out: 3 },
];

const FILE_HUB_SORT_DECODE: &[(u16, (FileHubSortField, i8))] = &[
    (0, (FileHubSortField::Time, 1)),
    (1, (FileHubSortField::Time, -1)),
    (2, (FileHubSortField::Name, 1)),
    (3, (FileHubSortField::Name, -1)),
];

#[derive(Debug, Clone, Copy)]
pub struct QuickTransferPolicy<'a> {
    pub drop_rows: &'a [FlagRow<u16, 5>],
    pub disposition_rows: &'a [FlagRow<u16, 1>],
    pub sort_rows: &'a [FlagRow<u16, 2>],
    pub executable_extensions: &'a [&'a str],
    pub compound_archive_extensions: &'a [&'a str],
}

pub const DEFAULT_QUICK_TRANSFER_POLICY: QuickTransferPolicy<'static> = QuickTransferPolicy {
    drop_rows: EXTERNAL_DROP_OUTCOME_ROWS,
    disposition_rows: REMOTE_FILE_OPEN_DISPOSITION_ROWS,
    sort_rows: FILE_HUB_SORT_RULE_ROWS,
    executable_extensions: REMOTE_FILE_EXECUTABLE_EXTENSIONS,
    compound_archive_extensions: COMPOUND_ARCHIVE_EXTENSIONS,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ExternalDropIn {
    pub has_active_remote_panel: bool,
    pub choice: ExternalDropChoice,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ExternalDropOut {
    pub outcome: ExternalDropOutcome,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RemoteFileOpenOut {
    pub disposition: RemoteFileOpenDisposition,
    pub is_executable: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FileHubSortIn {
    pub field: FileHubSortField,
    pub direction: FileHubSortDirection,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FileHubSortOut {
    pub primary: FileHubSortField,
    pub sign: i8,
}

const _: () = assert!(core::mem::size_of::<ExternalDropIn>() <= 128);
const _: () = assert!(core::mem::size_of::<ExternalDropOut>() <= 128);
const _: () = assert!(core::mem::size_of::<RemoteFileOpenOut>() <= 128);
const _: () = assert!(core::mem::size_of::<FileHubSortIn>() <= 128);
const _: () = assert!(core::mem::size_of::<FileHubSortOut>() <= 128);

fn is_path_sep(ch: char) -> bool {
    logic::or(ch == '/', ch == '\\')
}

fn extract_base_name(file_name: &str) -> &str {
    file_name
        .trim()
        .trim_end_matches(is_path_sep)
        .rsplit(is_path_sep)
        .next()
        .unwrap_or("")
}

fn extract_lower_extension(file_name: &str) -> String {
    let base = extract_base_name(file_name);
    let last_dot = base.rfind('.');
    mux::mux_opt_lazy(
        last_dot,
        |idx| {
            let valid = logic::and(cmp::gt(idx as u64, 0), cmp::lt(idx as u64, base.len().saturating_sub(1) as u64));
            mux::mux2_owned(
                valid,
                base.get(idx.saturating_add(1)..).unwrap_or("").to_ascii_lowercase(),
                String::new(),
            )
        },
        String::new,
    )
}

fn split_stem_and_extension<'a>(base_name: &'a str, compound_exts: &[&str]) -> (&'a str, &'a str) {
    let lower = base_name.to_ascii_lowercase();
    let matched_compound = compound_exts
        .iter()
        .copied()
        .find(|suffix| {
            let suffix_lower = suffix.to_ascii_lowercase();
            logic::and(
                lower.ends_with(suffix_lower.as_str()),
                cmp::gt(base_name.len() as u64, suffix.len() as u64),
            )
        });
    let last_dot = base_name.rfind('.');
    mux::mux_opt_lazy(
        matched_compound,
        |suffix| {
            let split_at = base_name.len().saturating_sub(suffix.len());
            (
                base_name.get(..split_at).unwrap_or(base_name),
                base_name.get(split_at..).unwrap_or(""),
            )
        },
        || {
            mux::mux_opt_lazy(
                last_dot,
                |idx| {
                    let valid = logic::and(
                        cmp::gt(idx as u64, 0),
                        cmp::lt(idx as u64, base_name.len().saturating_sub(1) as u64),
                    );
                    mux::mux2(
                        valid,
                        (
                            base_name.get(..idx).unwrap_or(base_name),
                            base_name.get(idx..).unwrap_or(""),
                        ),
                        (base_name, ""),
                    )
                },
                || (base_name, ""),
            )
        },
    )
}

pub(crate) fn eval_unique_flag_code<const N: usize>(
    rows: &[FlagRow<u16, N>],
    facts: [bool; N],
    err_code: &'static str,
) -> Result<u16, &'static str> {
    let pol = FlagDecisionPolicy {
        rows,
        required_mask: 0,
        enforce_mask: false,
        deny_on_empty_mask: false,
    };
    decide_tagged_flags(
        &pol,
        Tagged {
            value: facts,
            payload: (),
        },
    )
    .map(|tagged| tagged.value)
    .map_err(|_| err_code)
}

pub fn decide_external_drop_outcome(
    policy: &QuickTransferPolicy<'_>,
    input: ExternalDropIn,
) -> Result<ExternalDropOut, &'static str> {
    let facts = [
        input.has_active_remote_panel,
        cmp::eq(input.choice, ExternalDropChoice::OpenRemote),
        cmp::eq(input.choice, ExternalDropChoice::PastePathRemote),
        cmp::eq(input.choice, ExternalDropChoice::SendHub),
        cmp::eq(input.choice, ExternalDropChoice::Cancel),
    ];
    let code = eval_unique_flag_code(policy.drop_rows, facts, "QUICK_TRANSFER_RULE_ERROR")?;
    let outcome = lut::lookup_value(EXTERNAL_DROP_OUTCOME_DECODE, &code)?
        .ok_or("UNKNOWN_EXTERNAL_DROP_OUTCOME")?;
    Ok(ExternalDropOut { outcome })
}

pub fn decide_remote_file_open_disposition(
    policy: &QuickTransferPolicy<'_>,
    file_name: &str,
) -> Result<RemoteFileOpenOut, &'static str> {
    let ext = extract_lower_extension(file_name);
    let is_executable = policy
        .executable_extensions
        .iter()
        .any(|candidate| candidate.eq_ignore_ascii_case(ext.as_str()));
    let code = eval_unique_flag_code(policy.disposition_rows, [is_executable], "QUICK_TRANSFER_RULE_ERROR")?;
    let disposition = lut::lookup_value(REMOTE_FILE_DISPOSITION_DECODE, &code)?
        .ok_or("UNKNOWN_FILE_DISPOSITION")?;
    Ok(RemoteFileOpenOut {
        disposition,
        is_executable,
    })
}

pub fn resolve_collision_free_file_name(
    policy: &QuickTransferPolicy<'_>,
    existing_names: &[&str],
    file_name: &str,
) -> String {
    let raw_base = extract_base_name(file_name);
    let base_name = mux::mux2(raw_base.is_empty(), "file", raw_base);
    let existing_lower: BTreeSet<String> = existing_names
        .iter()
        .map(|name| name.trim().to_ascii_lowercase())
        .collect();
    let has_collision = existing_lower.contains(&base_name.to_ascii_lowercase());
    let (stem, ext) = split_stem_and_extension(base_name, policy.compound_archive_extensions);
    let max_candidate = existing_lower.len().saturating_add(2);
    let candidate = (2..=max_candidate)
        .map(|n| format!("{stem} ({n}){ext}"))
        .find(|name| logic::not(existing_lower.contains(&name.to_ascii_lowercase())))
        .unwrap_or_else(|| format!("{stem} (2){ext}"));
    mux::mux2_owned(has_collision, candidate, base_name.to_owned())
}

pub fn filter_file_hub_audience_indices(
    item_targets: &[&[&str]],
    current_device_keys: &[&str],
    show_all: bool,
) -> Vec<usize> {
    let normalized_keys: BTreeSet<String> = current_device_keys
        .iter()
        .map(|key| key.trim().to_ascii_lowercase())
        .filter(|key| logic::not(key.is_empty()))
        .collect();
    let indexed: Vec<(usize, &[&str])> = item_targets.iter().copied().enumerate().collect();
    let kept = fold::filter_rank_indices(
        &indexed,
        |(_, targets)| {
            let normalized: Vec<String> = targets
                .iter()
                .map(|target| target.trim().to_ascii_lowercase())
                .filter(|target| logic::not(target.is_empty()))
                .collect();
            let matches_all_or_empty = logic::or(
                normalized.is_empty(),
                normalized
                    .iter()
                    .any(|target| logic::or(target == "all", target == "*")),
            );
            let matches_device = normalized
                .iter()
                .any(|target| normalized_keys.contains(target));
            logic::or3(show_all, matches_all_or_empty, matches_device)
        },
        |(idx, _)| *idx,
    );
    kept.into_iter().map(|pos| indexed[pos].0).collect()
}

pub fn decide_file_hub_sort_rule(
    policy: &QuickTransferPolicy<'_>,
    input: FileHubSortIn,
) -> Result<FileHubSortOut, &'static str> {
    let facts = [
        cmp::eq(input.field, FileHubSortField::Name),
        cmp::eq(input.direction, FileHubSortDirection::Desc),
    ];
    let code = eval_unique_flag_code(policy.sort_rows, facts, "QUICK_TRANSFER_RULE_ERROR")?;
    let (primary, sign) = lut::lookup_value(FILE_HUB_SORT_DECODE, &code)?
        .ok_or("UNKNOWN_FILE_HUB_SORT_RULE")?;
    Ok(FileHubSortOut { primary, sign })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn external_drop_outcome_matches_all_eight_rows() {
        assert_eq!(EXTERNAL_DROP_OUTCOME_ROWS.len(), 8);
        assert_eq!(
            decide_external_drop_outcome(
                &DEFAULT_QUICK_TRANSFER_POLICY,
                ExternalDropIn {
                    has_active_remote_panel: true,
                    choice: ExternalDropChoice::OpenRemote,
                },
            )
            .unwrap()
            .outcome,
            ExternalDropOutcome::UploadAndOpenRemote
        );
        assert_eq!(
            decide_external_drop_outcome(
                &DEFAULT_QUICK_TRANSFER_POLICY,
                ExternalDropIn {
                    has_active_remote_panel: true,
                    choice: ExternalDropChoice::PastePathRemote,
                },
            )
            .unwrap()
            .outcome,
            ExternalDropOutcome::UploadAndPastePath
        );
        assert_eq!(
            decide_external_drop_outcome(
                &DEFAULT_QUICK_TRANSFER_POLICY,
                ExternalDropIn {
                    has_active_remote_panel: true,
                    choice: ExternalDropChoice::SendHub,
                },
            )
            .unwrap()
            .outcome,
            ExternalDropOutcome::OpenHubTargetPicker
        );
        assert_eq!(
            decide_external_drop_outcome(
                &DEFAULT_QUICK_TRANSFER_POLICY,
                ExternalDropIn {
                    has_active_remote_panel: true,
                    choice: ExternalDropChoice::Cancel,
                },
            )
            .unwrap()
            .outcome,
            ExternalDropOutcome::Cancel
        );
        assert_eq!(
            decide_external_drop_outcome(
                &DEFAULT_QUICK_TRANSFER_POLICY,
                ExternalDropIn {
                    has_active_remote_panel: false,
                    choice: ExternalDropChoice::OpenRemote,
                },
            )
            .unwrap()
            .outcome,
            ExternalDropOutcome::OpenHubTargetPicker
        );
        assert_eq!(
            decide_external_drop_outcome(
                &DEFAULT_QUICK_TRANSFER_POLICY,
                ExternalDropIn {
                    has_active_remote_panel: false,
                    choice: ExternalDropChoice::PastePathRemote,
                },
            )
            .unwrap()
            .outcome,
            ExternalDropOutcome::OpenHubTargetPicker
        );
        assert_eq!(
            decide_external_drop_outcome(
                &DEFAULT_QUICK_TRANSFER_POLICY,
                ExternalDropIn {
                    has_active_remote_panel: false,
                    choice: ExternalDropChoice::SendHub,
                },
            )
            .unwrap()
            .outcome,
            ExternalDropOutcome::OpenHubTargetPicker
        );
        assert_eq!(
            decide_external_drop_outcome(
                &DEFAULT_QUICK_TRANSFER_POLICY,
                ExternalDropIn {
                    has_active_remote_panel: false,
                    choice: ExternalDropChoice::Cancel,
                },
            )
            .unwrap()
            .outcome,
            ExternalDropOutcome::Cancel
        );
    }

    #[test]
    fn remote_file_open_disposition_matches_all_executable_extensions() {
        assert_eq!(REMOTE_FILE_OPEN_DISPOSITION_ROWS.len(), 2);
        assert_eq!(REMOTE_FILE_EXECUTABLE_EXTENSIONS.len(), 25);
        for ext in REMOTE_FILE_EXECUTABLE_EXTENSIONS {
            let lower = format!("payload.{ext}");
            let upper = format!("PAYLOAD.{}", ext.to_ascii_uppercase());
            assert_eq!(
                decide_remote_file_open_disposition(&DEFAULT_QUICK_TRANSFER_POLICY, &lower)
                    .unwrap()
                    .disposition,
                RemoteFileOpenDisposition::RevealInManager,
                "failed for {lower}"
            );
            assert_eq!(
                decide_remote_file_open_disposition(&DEFAULT_QUICK_TRANSFER_POLICY, &upper)
                    .unwrap()
                    .disposition,
                RemoteFileOpenDisposition::RevealInManager,
                "failed for {upper}"
            );
        }
        assert_eq!(
            decide_remote_file_open_disposition(&DEFAULT_QUICK_TRANSFER_POLICY, "/Apps/Tool.app/")
                .unwrap()
                .disposition,
            RemoteFileOpenDisposition::RevealInManager
        );
        for normal in [
            "report.pdf",
            "photo.PNG",
            "README",
            ".bashrc",
            "notes.txt",
            "archive.tar.gz",
            "trailing.",
        ] {
            assert_eq!(
                decide_remote_file_open_disposition(&DEFAULT_QUICK_TRANSFER_POLICY, normal)
                    .unwrap()
                    .disposition,
                RemoteFileOpenDisposition::OpenDefaultApp,
                "failed for {normal}"
            );
        }
    }

    #[test]
    fn resolves_collision_free_names_including_dot_and_compound_archives() {
        let p = &DEFAULT_QUICK_TRANSFER_POLICY;
        assert_eq!(resolve_collision_free_file_name(p, &[], "report.pdf"), "report.pdf");
        assert_eq!(resolve_collision_free_file_name(p, &["report.pdf"], "report.pdf"), "report (2).pdf");
        assert_eq!(
            resolve_collision_free_file_name(p, &["REPORT.PDF", "report (2).pdf"], "report.pdf"),
            "report (3).pdf"
        );
        assert_eq!(resolve_collision_free_file_name(p, &["readme"], "README"), "README (2)");
        assert_eq!(resolve_collision_free_file_name(p, &[".env"], ".env"), ".env (2)");
        assert_eq!(resolve_collision_free_file_name(p, &[".env.local"], ".env.local"), ".env (2).local");
        assert_eq!(
            resolve_collision_free_file_name(p, &["backup.tar.gz", "backup (2).tar.gz"], "backup.tar.gz"),
            "backup (3).tar.gz"
        );
        assert_eq!(resolve_collision_free_file_name(p, &["notes."], "notes."), "notes. (2)");
        assert_eq!(resolve_collision_free_file_name(p, &["a.txt"], "/tmp/sub/a.txt"), "a (2).txt");
        assert_eq!(resolve_collision_free_file_name(p, &[], "  "), "file");
    }

    #[test]
    fn filters_file_hub_audience_indices_accurately() {
        let t0: &[&str] = &[];
        let t1: &[&str] = &["all"];
        let t2: &[&str] = &["*"];
        let t3: &[&str] = &["Host-Alpha", "tablet"];
        let t4: &[&str] = &["other-device"];
        let t5: &[&str] = &["  phone-1  "];
        let items = [t0, t1, t2, t3, t4, t5];

        assert_eq!(
            filter_file_hub_audience_indices(&items, &["host-alpha", "PHONE-1"], false),
            vec![0, 1, 2, 3, 5]
        );
        assert_eq!(
            filter_file_hub_audience_indices(&items, &["host-alpha"], true),
            vec![0, 1, 2, 3, 4, 5]
        );
        assert_eq!(
            filter_file_hub_audience_indices(&items, &[], false),
            vec![0, 1, 2]
        );
    }

    #[test]
    fn sort_rule_table_and_table_swap_mutation() {
        assert_eq!(FILE_HUB_SORT_RULE_ROWS.len(), 4);
        assert_eq!(
            decide_file_hub_sort_rule(
                &DEFAULT_QUICK_TRANSFER_POLICY,
                FileHubSortIn {
                    field: FileHubSortField::Time,
                    direction: FileHubSortDirection::Desc,
                },
            )
            .unwrap(),
            FileHubSortOut {
                primary: FileHubSortField::Time,
                sign: -1,
            }
        );
        assert_eq!(
            decide_file_hub_sort_rule(
                &DEFAULT_QUICK_TRANSFER_POLICY,
                FileHubSortIn {
                    field: FileHubSortField::Name,
                    direction: FileHubSortDirection::Asc,
                },
            )
            .unwrap(),
            FileHubSortOut {
                primary: FileHubSortField::Name,
                sign: 1,
            }
        );

        const ALT_DISPOSITION: &[FlagRow<u16, 1>] = &[
            FlagRow { when: [IS], out: RemoteFileOpenDisposition::OpenDefaultApp as u16 },
            FlagRow { when: [NOT], out: RemoteFileOpenDisposition::RevealInManager as u16 },
        ];
        const ALT_DROP: &[FlagRow<u16, 5>] = &[
            FlagRow { when: [IS, IS, NOT, NOT, NOT], out: ExternalDropOutcome::Cancel as u16 },
        ];
        const ALT_SORT: &[FlagRow<u16, 2>] = &[
            FlagRow { when: [NOT, IS], out: 2 },
        ];
        let alt = QuickTransferPolicy {
            drop_rows: ALT_DROP,
            disposition_rows: ALT_DISPOSITION,
            sort_rows: ALT_SORT,
            executable_extensions: &["customexec"],
            compound_archive_extensions: &[".pkg.tar"],
        };
        assert_eq!(
            decide_external_drop_outcome(
                &alt,
                ExternalDropIn {
                    has_active_remote_panel: true,
                    choice: ExternalDropChoice::OpenRemote,
                },
            )
            .unwrap()
            .outcome,
            ExternalDropOutcome::Cancel
        );
        assert_eq!(
            decide_remote_file_open_disposition(&alt, "demo.customexec")
                .unwrap()
                .disposition,
            RemoteFileOpenDisposition::OpenDefaultApp
        );
        assert_eq!(
            decide_file_hub_sort_rule(
                &alt,
                FileHubSortIn {
                    field: FileHubSortField::Time,
                    direction: FileHubSortDirection::Desc,
                },
            )
            .unwrap(),
            FileHubSortOut {
                primary: FileHubSortField::Name,
                sign: 1,
            }
        );
        assert_eq!(
            resolve_collision_free_file_name(&alt, &["arch.pkg.tar"], "arch.pkg.tar"),
            "arch (2).pkg.tar"
        );
    }
}
