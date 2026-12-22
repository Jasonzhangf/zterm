// @chip:circuit-pure
//! Pure file-browser policy chips (`file_browser.*`).
//!
//! Migrated from `packages/shared/src/files/file-browser-core.ts`.
//! Zero IO: provider reads, Electron/daemon filesystem access and locale-based
//! entry collation stay in the platform shells; path normalization/joining,
//! parent resolution, extension extraction and preview classification evaluate
//! through `pipeline_runtime::operators` chips exported via `network_wasm`.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{cmp, logic, lut};
use pipeline_runtime::operators::mux;
use serde::{Deserialize, Serialize};

// ---------------------------------------------------------------------------
// Cold decision tables
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FileBrowserTokenRule {
    pub token: &'static str,
}

// @table:decisions object=FileBrowserToken module=zterm_network
pub const FILE_BROWSER_TEXT_EXTENSIONS: &[FileBrowserTokenRule] = &[
    FileBrowserTokenRule { token: ".bash" },
    FileBrowserTokenRule { token: ".c" },
    FileBrowserTokenRule { token: ".conf" },
    FileBrowserTokenRule { token: ".cpp" },
    FileBrowserTokenRule { token: ".css" },
    FileBrowserTokenRule { token: ".csv" },
    FileBrowserTokenRule { token: ".env" },
    FileBrowserTokenRule { token: ".go" },
    FileBrowserTokenRule { token: ".h" },
    FileBrowserTokenRule { token: ".hpp" },
    FileBrowserTokenRule { token: ".html" },
    FileBrowserTokenRule { token: ".ini" },
    FileBrowserTokenRule { token: ".java" },
    FileBrowserTokenRule { token: ".js" },
    FileBrowserTokenRule { token: ".json" },
    FileBrowserTokenRule { token: ".jsx" },
    FileBrowserTokenRule { token: ".log" },
    FileBrowserTokenRule { token: ".md" },
    FileBrowserTokenRule { token: ".mjs" },
    FileBrowserTokenRule { token: ".rs" },
    FileBrowserTokenRule { token: ".sh" },
    FileBrowserTokenRule { token: ".sql" },
    FileBrowserTokenRule { token: ".swift" },
    FileBrowserTokenRule { token: ".toml" },
    FileBrowserTokenRule { token: ".ts" },
    FileBrowserTokenRule { token: ".tsx" },
    FileBrowserTokenRule { token: ".txt" },
    FileBrowserTokenRule { token: ".xml" },
    FileBrowserTokenRule { token: ".yaml" },
    FileBrowserTokenRule { token: ".yml" },
    FileBrowserTokenRule { token: ".zsh" },
];

// @table:decisions object=FileBrowserToken module=zterm_network
pub const FILE_BROWSER_TEXT_FILENAMES: &[FileBrowserTokenRule] = &[
    FileBrowserTokenRule { token: "dockerfile" },
    FileBrowserTokenRule { token: "makefile" },
    FileBrowserTokenRule { token: "readme" },
];

// @table:decisions object=FileBrowserToken module=zterm_network
pub const FILE_BROWSER_BINARY_EXTENSIONS: &[FileBrowserTokenRule] = &[
    FileBrowserTokenRule { token: ".7z" },
    FileBrowserTokenRule { token: ".app" },
    FileBrowserTokenRule { token: ".bin" },
    FileBrowserTokenRule { token: ".bmp" },
    FileBrowserTokenRule { token: ".class" },
    FileBrowserTokenRule { token: ".dmg" },
    FileBrowserTokenRule { token: ".exe" },
    FileBrowserTokenRule { token: ".gif" },
    FileBrowserTokenRule { token: ".gz" },
    FileBrowserTokenRule { token: ".heic" },
    FileBrowserTokenRule { token: ".ico" },
    FileBrowserTokenRule { token: ".jar" },
    FileBrowserTokenRule { token: ".jpeg" },
    FileBrowserTokenRule { token: ".jpg" },
    FileBrowserTokenRule { token: ".mov" },
    FileBrowserTokenRule { token: ".mp3" },
    FileBrowserTokenRule { token: ".mp4" },
    FileBrowserTokenRule { token: ".pdf" },
    FileBrowserTokenRule { token: ".png" },
    FileBrowserTokenRule { token: ".tar" },
    FileBrowserTokenRule { token: ".tiff" },
    FileBrowserTokenRule { token: ".webp" },
    FileBrowserTokenRule { token: ".zip" },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FileBrowserPreviewRule {
    pub id: &'static str,
    pub entry_directory: Option<bool>,
    pub known_binary: Option<bool>,
    pub known_text: Option<bool>,
    pub over_threshold: Option<bool>,
    pub confirmed_text: Option<bool>,
    pub kind: &'static str,
    pub reason: &'static str,
}

// @table:decisions object=FileBrowserPreview module=zterm_network
pub const FILE_BROWSER_PREVIEW_RULES: &[FileBrowserPreviewRule] = &[
    FileBrowserPreviewRule {
        id: "directory",
        entry_directory: Some(true),
        known_binary: None,
        known_text: None,
        over_threshold: None,
        confirmed_text: None,
        kind: "directory",
        reason: "Directories are opened through directory listing",
    },
    FileBrowserPreviewRule {
        id: "known-binary",
        entry_directory: Some(false),
        known_binary: Some(true),
        known_text: Some(false),
        over_threshold: None,
        confirmed_text: None,
        kind: "binary-disabled",
        reason: "Binary preview is not implemented",
    },
    FileBrowserPreviewRule {
        id: "unknown-type",
        entry_directory: Some(false),
        known_binary: None,
        known_text: Some(false),
        over_threshold: None,
        confirmed_text: None,
        kind: "binary-disabled",
        reason: "File type is not a text preview candidate",
    },
    FileBrowserPreviewRule {
        id: "confirm-large-text",
        entry_directory: Some(false),
        known_binary: None,
        known_text: Some(true),
        over_threshold: Some(true),
        confirmed_text: Some(false),
        kind: "confirm-large-text",
        reason: "Large text preview requires explicit confirmation",
    },
    FileBrowserPreviewRule {
        id: "text",
        entry_directory: Some(false),
        known_binary: None,
        known_text: None,
        over_threshold: None,
        confirmed_text: None,
        kind: "text",
        reason: "Text preview candidate",
    },
];

#[derive(Debug, Clone, Copy)]
pub struct FileBrowserColdPolicy {
    pub text_extensions: &'static [FileBrowserTokenRule],
    pub text_filenames: &'static [FileBrowserTokenRule],
    pub binary_extensions: &'static [FileBrowserTokenRule],
    pub preview_rules: &'static [FileBrowserPreviewRule],
}

pub const DEFAULT_FILE_BROWSER_COLD_POLICY: FileBrowserColdPolicy = FileBrowserColdPolicy {
    text_extensions: FILE_BROWSER_TEXT_EXTENSIONS,
    text_filenames: FILE_BROWSER_TEXT_FILENAMES,
    binary_extensions: FILE_BROWSER_BINARY_EXTENSIONS,
    preview_rules: FILE_BROWSER_PREVIEW_RULES,
};

// ---------------------------------------------------------------------------
// Requests and outcomes
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileBrowserNormalizePathRequest {
    pub input: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileBrowserPathOutcome {
    pub path: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileBrowserJoinPathRequest {
    pub parent_path: String,
    pub child_name: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileBrowserParentPathRequest {
    pub path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileBrowserParentPathOutcome {
    pub path: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileBrowserExtensionRequest {
    pub file_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileBrowserExtensionOutcome {
    pub extension: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileBrowserEntryInput {
    pub name: String,
    #[serde(rename = "type")]
    pub entry_type: String,
    #[serde(default)]
    pub size_bytes: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileBrowserPreviewRequest {
    pub entry: FileBrowserEntryInput,
    #[serde(default)]
    pub confirmed_large_text: Option<bool>,
    #[serde(default)]
    pub large_text_threshold_bytes: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileBrowserPreviewOutcome {
    pub kind: String,
    pub reason: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size_bytes: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub threshold_bytes: Option<f64>,
}

// ---------------------------------------------------------------------------
// Path normalization helpers (zero handwritten branches)
// ---------------------------------------------------------------------------

fn normalize_path_value(input: &str) -> String {
    let replaced = input.trim().replace('\\', "/");
    let absolute = replaced.starts_with('/');
    let parts = replaced.split('/').fold(Vec::<&str>::new(), |mut parts, raw| {
        let parent = raw == "..";
        let dot_or_empty = raw.is_empty() || raw == ".";
        let can_pop = parent && parts.last().is_some_and(|last| *last != "..");
        mux::mux2_lazy(can_pop, (), |_| Some( {
            parts.pop();
        }), |_| None);
        let keep_parent = parent && logic::not(can_pop) && logic::not(absolute);
        let push_raw = logic::not(dot_or_empty) && logic::not(parent);
        mux::mux2_lazy((keep_parent || push_raw), (), |_| Some( parts.push(raw)), |_| None);
        parts
    });
    let joined = parts.join("/");
    mux::mux2_lazy(absolute, (), |_| {
            mux::mux2_lazy(joined
                .is_empty(), (), |_| "/".to_string(), |_| format!("/{joined}"))
        }, |_| mux::mux2_lazy(joined.is_empty(), (), |_| ".".to_string(), |_| joined.clone()))
}

fn extension_value(file_name: &str) -> (String, Option<usize>) {
    let lower = file_name.trim().to_lowercase();
    let dot_index = lower.rfind('.');
    (lower, dot_index)
}

fn extension_of(file_name: &str) -> String {
    let (lower_name, dot_index) = extension_value(file_name);
    dot_index
        .filter(|index| *index > 0)
        .map(|index| lower_name[index..].to_string())
        .unwrap_or_default()
}

fn token_in(rows: &[FileBrowserTokenRule], token: &str) -> bool {
    lut::lookup_unique(rows, |r| cmp::eq(r.token, token)).is_ok()
}

// ---------------------------------------------------------------------------
// Chip 1: normalize_path
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
struct NormalizePathFacts {
    absolute: bool,
    parts: Vec<String>,
}

fn chip_classify_normalize_path(
    _cold: &FileBrowserColdPolicy,
    input: FileBrowserNormalizePathRequest,
) -> Result<NormalizePathFacts, String> {
    let replaced = input.input.trim().replace('\\', "/");
    let absolute = replaced.starts_with('/');
    let parts = replaced.split('/').fold(Vec::<String>::new(), |mut parts, raw| {
        let parent = raw == "..";
        let dot_or_empty = raw.is_empty() || raw == ".";
        let can_pop = parent && parts.last().is_some_and(|last| last != "..");
        mux::mux2_lazy(can_pop, (), |_| Some( {
            parts.pop();
        }), |_| None);
        let keep_parent = parent && logic::not(can_pop) && logic::not(absolute);
        let push_raw = logic::not(dot_or_empty) && logic::not(parent);
        mux::mux2_lazy((keep_parent || push_raw), (), |_| Some( parts.push(raw.to_string())), |_| None);
        parts
    });
    Ok(NormalizePathFacts { absolute, parts })
}

fn chip_decide_normalize_path(
    _cold: &FileBrowserColdPolicy,
    facts: NormalizePathFacts,
) -> Result<FileBrowserPathOutcome, String> {
    let joined = facts.parts.join("/");
    let path = mux::mux2_lazy(facts
        .absolute, (), |_| {
            mux::mux2_lazy(joined
                .is_empty(), (), |_| "/".to_string(), |_| format!("/{joined}"))
        }, |_| mux::mux2_lazy(joined.is_empty(), (), |_| ".".to_string(), |_| joined.clone()));
    Ok(FileBrowserPathOutcome { path })
}

#[compile_chips(typed)]
pub fn file_browser_normalize_path_chips(
) -> impl CompositeChip<FileBrowserColdPolicy, FileBrowserNormalizePathRequest, FileBrowserPathOutcome>
{
    StaticChain::bind_chips(
        "file_browser.normalize_path",
        "file_browser_normalize_path_request",
        "file_browser_normalize_path_outcome",
        [
            Chip::new(
                "classify_normalize_path",
                "file_browser_normalize_path_request",
                "normalize_path_facts",
                Effect::Pure,
                chip_classify_normalize_path,
            ),
            Chip::new(
                "decide_normalize_path",
                "normalize_path_facts",
                "file_browser_normalize_path_outcome",
                Effect::Pure,
                chip_decide_normalize_path,
            ),
        ],
    )
}

// ---------------------------------------------------------------------------
// Chip 2: join_path
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
struct JoinPathFacts {
    invalid_error: Option<String>,
    parent: String,
    child: String,
}

fn chip_classify_join_path(
    _cold: &FileBrowserColdPolicy,
    input: FileBrowserJoinPathRequest,
) -> Result<JoinPathFacts, String> {
    let child = input.child_name.trim().to_string();
    let invalid = logic::or3(child.is_empty(), child.contains('/'), child.contains('\\'));
    let invalid_error = mux::mux2_lazy(invalid, (), |_| Some( format!("Invalid file browser child name: {}", input.child_name)), |_| None);
    let parent = normalize_path_value(&input.parent_path);
    Ok(JoinPathFacts {
        invalid_error,
        parent,
        child,
    })
}

fn chip_decide_join_path(
    _cold: &FileBrowserColdPolicy,
    facts: JoinPathFacts,
) -> Result<FileBrowserPathOutcome, String> {
    let error_result = facts.invalid_error.map(Err);
    let outcome: Result<String, String> = mux::mux_opt_lazy(error_result, |value| value, || {
        let direct = logic::or(facts.parent.is_empty(), facts.parent == ".");
        let joined = mux::mux_opt_lazy(mux::mux2_lazy(direct, (), |_| Some( normalize_path_value(&facts.child)), |_| None), |value| value, || {
                mux::mux2_lazy((facts.parent == "/"), (), |_| format!("/{}", facts.child), |_| normalize_path_value(&format!("{}/{}", facts.parent, facts.child)))
            });
        Ok(joined)
    });
    outcome.map(|path| FileBrowserPathOutcome { path })
}

#[compile_chips(typed)]
pub fn file_browser_join_path_chips(
) -> impl CompositeChip<FileBrowserColdPolicy, FileBrowserJoinPathRequest, FileBrowserPathOutcome> {
    StaticChain::bind_chips(
        "file_browser.join_path",
        "file_browser_join_path_request",
        "file_browser_join_path_outcome",
        [
            Chip::new(
                "classify_join_path",
                "file_browser_join_path_request",
                "join_path_facts",
                Effect::Pure,
                chip_classify_join_path,
            ),
            Chip::new(
                "decide_join_path",
                "join_path_facts",
                "file_browser_join_path_outcome",
                Effect::Pure,
                chip_decide_join_path,
            ),
        ],
    )
}

// ---------------------------------------------------------------------------
// Chip 3: parent_path
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
struct ParentPathFacts {
    terminal: bool,
    absolute: bool,
    part_count: usize,
    parent: String,
}

fn chip_classify_parent_path(
    _cold: &FileBrowserColdPolicy,
    input: FileBrowserParentPathRequest,
) -> Result<ParentPathFacts, String> {
    let normalized = normalize_path_value(&input.path);
    let terminal = logic::or3(normalized.is_empty(), normalized == "/", normalized == ".");
    let parts: Vec<&str> = normalized.split('/').filter(|part| !part.is_empty()).collect();
    let parent = parts[..parts.len().saturating_sub(1)].join("/");
    Ok(ParentPathFacts {
        terminal,
        absolute: normalized.starts_with('/'),
        part_count: parts.len(),
        parent,
    })
}

fn chip_decide_parent_path(
    _cold: &FileBrowserColdPolicy,
    facts: ParentPathFacts,
) -> Result<FileBrowserParentPathOutcome, String> {
    let bare = facts.part_count <= 1;
    let path = mux::mux_opt_lazy(mux::mux2_lazy(facts.terminal, (), |_| Some( None), |_| None), |value| value, || {
        mux::mux_opt_lazy(mux::mux2_lazy(bare, (), |_| Some( mux::mux2_lazy(facts.absolute, (), |_| Some( "/".to_string()), |_| None)), |_| None), |value| value, || {
                Some(
                    mux::mux2_lazy(facts
                        .absolute, (), |_| format!("/{}", facts.parent), |_| facts.parent.clone()),
                )
            })
    });
    Ok(FileBrowserParentPathOutcome { path })
}

#[compile_chips(typed)]
pub fn file_browser_parent_path_chips(
) -> impl CompositeChip<FileBrowserColdPolicy, FileBrowserParentPathRequest, FileBrowserParentPathOutcome>
{
    StaticChain::bind_chips(
        "file_browser.parent_path",
        "file_browser_parent_path_request",
        "file_browser_parent_path_outcome",
        [
            Chip::new(
                "classify_parent_path",
                "file_browser_parent_path_request",
                "parent_path_facts",
                Effect::Pure,
                chip_classify_parent_path,
            ),
            Chip::new(
                "decide_parent_path",
                "parent_path_facts",
                "file_browser_parent_path_outcome",
                Effect::Pure,
                chip_decide_parent_path,
            ),
        ],
    )
}

// ---------------------------------------------------------------------------
// Chip 4: extension
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
struct ExtensionFacts {
    lower_name: String,
    dot_index: Option<usize>,
}

fn chip_classify_extension(
    _cold: &FileBrowserColdPolicy,
    input: FileBrowserExtensionRequest,
) -> Result<ExtensionFacts, String> {
    let (lower_name, dot_index) = extension_value(&input.file_name);
    Ok(ExtensionFacts {
        lower_name,
        dot_index,
    })
}

fn chip_decide_extension(
    _cold: &FileBrowserColdPolicy,
    facts: ExtensionFacts,
) -> Result<FileBrowserExtensionOutcome, String> {
    let extension = facts
        .dot_index
        .filter(|index| *index > 0)
        .map(|index| facts.lower_name[index..].to_string())
        .unwrap_or_default();
    Ok(FileBrowserExtensionOutcome { extension })
}

#[compile_chips(typed)]
pub fn file_browser_extension_chips(
) -> impl CompositeChip<FileBrowserColdPolicy, FileBrowserExtensionRequest, FileBrowserExtensionOutcome> {
    StaticChain::bind_chips(
        "file_browser.extension",
        "file_browser_extension_request",
        "file_browser_extension_outcome",
        [
            Chip::new(
                "classify_extension",
                "file_browser_extension_request",
                "extension_facts",
                Effect::Pure,
                chip_classify_extension,
            ),
            Chip::new(
                "decide_extension",
                "extension_facts",
                "file_browser_extension_outcome",
                Effect::Pure,
                chip_decide_extension,
            ),
        ],
    )
}

// ---------------------------------------------------------------------------
// Chip 5: preview_decision
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
struct PreviewFacts {
    entry_directory: bool,
    known_binary: bool,
    known_text: bool,
    over_threshold: bool,
    confirmed_text: bool,
    size_bytes: f64,
    threshold_bytes: f64,
}

fn preview_rule_matches(rule: &FileBrowserPreviewRule, facts: &PreviewFacts) -> bool {
    logic::and4(
        lut::cell_eq(rule.entry_directory, facts.entry_directory),
        lut::cell_eq(rule.known_binary, facts.known_binary),
        lut::cell_eq(rule.known_text, facts.known_text),
        logic::and(
            lut::cell_eq(rule.over_threshold, facts.over_threshold),
            lut::cell_eq(rule.confirmed_text, facts.confirmed_text),
        ),
    )
}

fn chip_classify_preview(
    cold: &FileBrowserColdPolicy,
    request: FileBrowserPreviewRequest,
) -> Result<PreviewFacts, String> {
    let threshold_bytes = request
        .large_text_threshold_bytes
        .unwrap_or(512.0 * 1024.0);
    let extension = extension_of(&request.entry.name);
    let lower_name = request.entry.name.trim().to_lowercase();
    let known_text = logic::or(
        token_in(cold.text_extensions, &extension),
        token_in(cold.text_filenames, &lower_name),
    );
    let known_binary = token_in(cold.binary_extensions, &extension);
    Ok(PreviewFacts {
        entry_directory: request.entry.entry_type == "directory",
        known_binary,
        known_text,
        over_threshold: request.entry.size_bytes > threshold_bytes,
        confirmed_text: request.confirmed_large_text.unwrap_or(false),
        size_bytes: request.entry.size_bytes,
        threshold_bytes,
    })
}

fn chip_decide_preview(
    cold: &FileBrowserColdPolicy,
    facts: PreviewFacts,
) -> Result<FileBrowserPreviewOutcome, String> {
    let rule = lut::pla_ordered(
        cold.preview_rules,
        |r| preview_rule_matches(r, &facts),
        |r| Ok(*r),
    )?;
    let confirm = logic::and(
        cmp::eq(rule.kind, "confirm-large-text"),
        logic::not(rule.kind.is_empty()),
    );
    Ok(FileBrowserPreviewOutcome {
        kind: rule.kind.to_string(),
        reason: rule.reason.to_string(),
        size_bytes: confirm.then_some(facts.size_bytes),
        threshold_bytes: confirm.then_some(facts.threshold_bytes),
    })
}

#[compile_chips(typed)]
pub fn file_browser_preview_chips(
) -> impl CompositeChip<FileBrowserColdPolicy, FileBrowserPreviewRequest, FileBrowserPreviewOutcome> {
    StaticChain::bind_chips(
        "file_browser.preview_decision",
        "file_browser_preview_request",
        "file_browser_preview_outcome",
        [
            Chip::new(
                "classify_preview_facts",
                "file_browser_preview_request",
                "preview_facts",
                Effect::Pure,
                chip_classify_preview,
            ),
            Chip::new(
                "decide_preview",
                "preview_facts",
                "file_browser_preview_outcome",
                Effect::Pure,
                chip_decide_preview,
            ),
        ],
    )
}

// ---------------------------------------------------------------------------
// Public convenience wrappers
// ---------------------------------------------------------------------------

pub fn normalize_file_browser_path(input: &str) -> Result<FileBrowserPathOutcome, String> {
    file_browser_normalize_path_chips().run(
        &DEFAULT_FILE_BROWSER_COLD_POLICY,
        FileBrowserNormalizePathRequest {
            input: input.to_string(),
        },
    )
}

pub fn join_file_browser_path(
    parent_path: &str,
    child_name: &str,
) -> Result<FileBrowserPathOutcome, String> {
    file_browser_join_path_chips().run(
        &DEFAULT_FILE_BROWSER_COLD_POLICY,
        FileBrowserJoinPathRequest {
            parent_path: parent_path.to_string(),
            child_name: child_name.to_string(),
        },
    )
}

pub fn resolve_file_browser_parent_path(
    path: &str,
) -> Result<FileBrowserParentPathOutcome, String> {
    file_browser_parent_path_chips().run(
        &DEFAULT_FILE_BROWSER_COLD_POLICY,
        FileBrowserParentPathRequest {
            path: path.to_string(),
        },
    )
}

pub fn get_file_browser_extension(file_name: &str) -> Result<FileBrowserExtensionOutcome, String> {
    file_browser_extension_chips().run(
        &DEFAULT_FILE_BROWSER_COLD_POLICY,
        FileBrowserExtensionRequest {
            file_name: file_name.to_string(),
        },
    )
}

pub fn decide_file_browser_preview(
    request: FileBrowserPreviewRequest,
) -> Result<FileBrowserPreviewOutcome, String> {
    file_browser_preview_chips().run(&DEFAULT_FILE_BROWSER_COLD_POLICY, request)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_paths_and_joins_children() {
        assert_eq!(
            normalize_file_browser_path(" /Users/jason/../jason/project//./src ")
                .unwrap()
                .path,
            "/Users/jason/project/src"
        );
        assert_eq!(
            normalize_file_browser_path("relative/./folder/../file.txt")
                .unwrap()
                .path,
            "relative/file.txt"
        );
        assert_eq!(
            join_file_browser_path("/Users/jason/project", "README.md")
                .unwrap()
                .path,
            "/Users/jason/project/README.md"
        );
        assert!(join_file_browser_path("/Users/jason/project", "../secret").is_err());
        assert!(join_file_browser_path("/Users/jason/project", "nested/file.txt").is_err());
    }

    #[test]
    fn resolves_parent_paths_and_extensions() {
        assert_eq!(
            resolve_file_browser_parent_path("/Users/jason/project")
                .unwrap()
                .path
                .as_deref(),
            Some("/Users/jason")
        );
        assert_eq!(
            resolve_file_browser_parent_path("/").unwrap().path,
            None
        );
        assert_eq!(
            get_file_browser_extension("README.MD").unwrap().extension,
            ".md"
        );
        assert_eq!(get_file_browser_extension(".bashrc").unwrap().extension, "");
    }

    #[test]
    fn classifies_preview_decisions_in_priority_order() {
        let preview = |name: &str, kind: &str, size_bytes: f64, confirmed: Option<bool>| {
            decide_file_browser_preview(FileBrowserPreviewRequest {
                entry: FileBrowserEntryInput {
                    name: name.to_string(),
                    entry_type: kind.to_string(),
                    size_bytes,
                },
                confirmed_large_text: confirmed,
                large_text_threshold_bytes: None,
            })
            .unwrap()
        };
        assert_eq!(preview("src", "directory", 0.0, None).kind, "directory");
        assert_eq!(preview("image.png", "file", 1024.0, None).kind, "binary-disabled");
        assert_eq!(preview("unknown.blob", "file", 1024.0, None).kind, "binary-disabled");
        assert_eq!(preview("README.md", "file", 1024.0, None).kind, "text");
        let large = preview("large.log", "file", 900.0 * 1024.0, None);
        assert_eq!(large.kind, "confirm-large-text");
        assert_eq!(large.size_bytes, Some(900.0 * 1024.0));
        assert_eq!(
            preview("large.log", "file", 900.0 * 1024.0, Some(true)).kind,
            "text"
        );
    }
}