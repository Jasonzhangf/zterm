//! Pure OS I/O source backend executor shell for `tmux`, `Herdr`, and `Rex`.
//!
//! Boundary invariants:
//! - `../wterm` remains an independent external pure-Rust terminal core repository.
//!   Never copy or vendor `../wterm` source into `zterm` v3.
//! - Zero duplicated discrete policy logic: width lease decisions, daemon mirror purity
//!   audits, and buffer sync planning delegate directly to `zterm-v3-l1-terminal-buffer`
//!   and `zterm-v3-l2`.
//! - Isolated `tmux` operations pass `-S <socket>` when configured and strictly forbid
//!   destroying the global server or wiping all sessions.
//! - `Herdr` is the sole history/live merge exception (recent tail merged at backend read
//!   boundary, never inside a 33ms mirror loop).
//! - `Rex` enforces exact `REX_API_REVISION` (24) match fail-closed.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde::{Deserialize, Serialize};
use thiserror::Error;
use zterm_v3_l1_terminal_buffer::{
    eval_width_lease, evaluate_daemon_mirror_purity, DaemonMirrorAuditOut, WidthLeaseIn,
    WidthLeaseOut, WidthLeasePolicy, DAEMON_STATELESS_POLICY, DEFAULT_TERMINAL_LAYOUT_POLICY,
    DEFAULT_WIDTH_LEASE_POLICY, DEFAULT_WIDTH_RESIZE_POLICY,
};
pub use zterm_v3_l1_terminal_buffer::DaemonMirrorFactsIn;
use zterm_v3_l2::{
    run_terminal_buffer_circuit, TerminalBufferCircuitOut, TerminalBufferCircuitPolicy,
    TerminalBufferRequest,
};
use zterm_v3_protocol::{TerminalBackend, WidthMode, REX_API_REVISION};

/// Declarative allowlist of terminal control keys accepted on `/v1/sessions/<name>/keys`.
pub const ALLOWED_TMUX_KEYS: &[(&str, &str)] = &[
    ("C-c", "C-c"),
    ("C-d", "C-d"),
    ("C-z", "C-z"),
    ("C-v", "C-v"),
    ("Escape", "Escape"),
    ("Tab", "Tab"),
    ("Up", "Up"),
    ("Down", "Down"),
    ("Left", "Left"),
    ("Right", "Right"),
    ("Enter", "Enter"),
];

pub fn lookup_allowed_tmux_key(key: &str) -> Option<&'static str> {
    ALLOWED_TMUX_KEYS
        .iter()
        .find(|(name, _)| *name == key)
        .map(|(_, tmux_key)| *tmux_key)
}

/// External terminal core repository reference (never copied or vendored).
pub const EXTERNAL_WTERM_BOUNDARY: &str = "../wterm";

#[derive(Debug, Error)]
pub enum SourceBackendError {
    #[error("rex API revision mismatch: expected {expected}, got {actual}")]
    RexRevisionMismatch { expected: u32, actual: u32 },
    #[error("invalid tmux socket path: {0}")]
    InvalidSocketPath(String),
    #[error("invalid session target: {0}")]
    InvalidSessionTarget(String),
    #[error("forbidden tmux operation: {0}")]
    ForbiddenTmuxOperation(String),
    #[error("policy rejected: {0}")]
    PolicyRejected(&'static str),
    #[error("backend io error: {0}")]
    Io(String),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceSessionSummary {
    pub backend: TerminalBackend,
    pub session_name: String,
    pub width: u16,
    pub height: u16,
    pub windows: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceBackendContract {
    pub external_terminal_core: &'static str,
    pub rex_api_revision: u32,
    pub herdr_merge_outside_33ms_loop: bool,
    pub isolated_tmux_socket_supported: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionBufferHead {
    pub revision: u64,
    pub total_lines: u32,
    pub cols: u16,
    pub rows: u16,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionBufferSync {
    pub revision: u64,
    pub frame_chunk_index: u32,
    pub frame_chunk_count: u32,
    pub frame_start_index: u32,
    pub frame_end_index: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionBufferSnapshot {
    pub session_name: String,
    pub head: SessionBufferHead,
    pub sync: SessionBufferSync,
    pub lines: Vec<String>,
    pub content: String,
}

pub fn contract_summary() -> SourceBackendContract {
    SourceBackendContract {
        external_terminal_core: EXTERNAL_WTERM_BOUNDARY,
        rex_api_revision: REX_API_REVISION,
        herdr_merge_outside_33ms_loop: true,
        isolated_tmux_socket_supported: true,
    }
}

/// Pure OS I/O shell for `tmux` with isolated `-S <socket>` support.
#[derive(Debug, Clone)]
pub struct TmuxExecutor {
    socket_path: Option<PathBuf>,
}

impl TmuxExecutor {
    pub fn new(socket_path: Option<PathBuf>) -> Result<Self, SourceBackendError> {
        if let Some(ref sock) = socket_path {
            let text = sock.to_string_lossy();
            if text.trim().is_empty() || text.contains('\0') {
                return Err(SourceBackendError::InvalidSocketPath(text.into_owned()));
            }
        }
        Ok(Self { socket_path })
    }

    pub fn socket_path(&self) -> Option<&Path> {
        self.socket_path.as_deref()
    }

    pub fn build_base_args(&self) -> Vec<String> {
        let mut args = Vec::new();
        if let Some(ref sock) = self.socket_path {
            args.push("-S".to_owned());
            args.push(sock.to_string_lossy().into_owned());
        }
        args
    }

    /// Guardrail rejecting destructive global tmux commands.
    pub fn validate_command_args(args: &[&str]) -> Result<(), SourceBackendError> {
        if args.iter().any(|arg| *arg == "kill-server") {
            return Err(SourceBackendError::ForbiddenTmuxOperation(
                "global server termination is forbidden".to_owned(),
            ));
        }
        if args.contains(&"kill-session") && args.contains(&"-a") {
            return Err(SourceBackendError::ForbiddenTmuxOperation(
                "bulk session termination (-a) is forbidden".to_owned(),
            ));
        }
        Ok(())
    }

    fn validate_session_name(session_name: &str) -> Result<(), SourceBackendError> {
        if session_name.is_empty()
            || session_name.chars().any(|ch| ch.is_whitespace() || ch.is_control())
            || session_name.contains('/')
            || session_name.contains(':')
        {
            return Err(SourceBackendError::InvalidSessionTarget(session_name.to_owned()));
        }
        Ok(())
    }

    fn ensure_isolated_socket(&self) -> Result<&Path, SourceBackendError> {
        self.socket_path.as_deref().ok_or_else(|| {
            SourceBackendError::ForbiddenTmuxOperation(
                "mutating tmux operations require an explicit isolated --tmux-socket".to_owned(),
            )
        })
    }

    /// Create or ensure a named session strictly on the isolated `--tmux-socket`.
    pub fn create_or_ensure_session(
        &self,
        session_name: &str,
        cols: u16,
        rows: u16,
    ) -> Result<SourceSessionSummary, SourceBackendError> {
        self.ensure_isolated_socket()?;
        Self::validate_session_name(session_name)?;
        let safe_cols = cols.clamp(20, 400);
        let safe_rows = rows.clamp(5, 200);
        let exists = self
            .run_tmux_status(&["has-session", "-t", session_name])?;
        if !exists {
            let cols_s = safe_cols.to_string();
            let rows_s = safe_rows.to_string();
            self.run_tmux(&[
                "new-session",
                "-d",
                "-s",
                session_name,
                "-x",
                &cols_s,
                "-y",
                &rows_s,
            ])?;
        }
        let sessions = self.list_sessions()?;
        sessions
            .into_iter()
            .find(|s| s.session_name == session_name)
            .ok_or_else(|| {
                SourceBackendError::Io(format!("session {session_name} missing after ensure"))
            })
    }

    /// Capture canonical rows plus atomic `buffer-sync` and `buffer-head` metadata.
    pub fn capture_buffer_snapshot(
        &self,
        session_name: &str,
        lines: u32,
        revision: u64,
    ) -> Result<SessionBufferSnapshot, SourceBackendError> {
        self.ensure_isolated_socket()?;
        Self::validate_session_name(session_name)?;
        let purity = Self::audit_mirror_purity(DaemonMirrorFactsIn {
            has_active_tab: false,
            has_viewport: false,
            has_client_session_id: false,
            has_width_mode: false,
        })?;
        if !purity.mirror_pure {
            return Err(SourceBackendError::PolicyRejected("DAEMON_MIRROR_NOT_PURE"));
        }
        let content = self.capture_detached_preview(session_name, lines)?;
        let rows_vec: Vec<String> = content.lines().map(str::to_owned).collect();
        let total_lines = u32::try_from(rows_vec.len()).unwrap_or(u32::MAX);
        let geom = self
            .list_sessions()?
            .into_iter()
            .find(|s| s.session_name == session_name)
            .map(|s| (s.width, s.height))
            .unwrap_or((80, 24));
        Ok(SessionBufferSnapshot {
            session_name: session_name.to_owned(),
            head: SessionBufferHead {
                revision,
                total_lines,
                cols: geom.0,
                rows: geom.1,
            },
            sync: SessionBufferSync {
                revision,
                frame_chunk_index: 0,
                frame_chunk_count: 1,
                frame_start_index: 0,
                frame_end_index: total_lines,
            },
            lines: rows_vec,
            content,
        })
    }

    /// Send literal keystrokes to a named session strictly on the isolated `--tmux-socket`.
    pub fn send_input(&self, session_name: &str, data: &str) -> Result<usize, SourceBackendError> {
        self.ensure_isolated_socket()?;
        Self::validate_session_name(session_name)?;
        if data.is_empty() || data.contains('\0') {
            return Err(SourceBackendError::InvalidSessionTarget(
                "input data must be non-empty and contain no NUL bytes".to_owned(),
            ));
        }
        let purity = Self::audit_mirror_purity(DaemonMirrorFactsIn {
            has_active_tab: false,
            has_viewport: false,
            has_client_session_id: false,
            has_width_mode: false,
        })?;
        if !purity.mirror_pure {
            return Err(SourceBackendError::PolicyRejected("DAEMON_MIRROR_NOT_PURE"));
        }
        let normalized = data.replace("\r\n", "\n").replace('\r', "\n");
        let trailing_enter = normalized.ends_with('\n');
        let segments: Vec<&str> = normalized.split('\n').collect();
        let last_idx = segments.len().saturating_sub(1);
        for (idx, seg) in segments.iter().enumerate() {
            if !seg.is_empty() {
                self.run_tmux(&["send-keys", "-t", session_name, "-l", "--", seg])?;
            }
            if idx < last_idx || (idx == last_idx && trailing_enter) {
                if !(idx == last_idx && seg.is_empty() && trailing_enter) {
                    self.run_tmux(&["send-keys", "-t", session_name, "Enter"])?;
                }
            }
        }
        Ok(data.len())
    }

    /// Rename a session strictly on the isolated `--tmux-socket`.
    pub fn rename_session(
        &self,
        session_name: &str,
        new_name: &str,
    ) -> Result<SourceSessionSummary, SourceBackendError> {
        self.ensure_isolated_socket()?;
        Self::validate_session_name(session_name)?;
        Self::validate_session_name(new_name)?;
        self.run_tmux(&["rename-session", "-t", session_name, new_name])?;
        self.list_sessions()?
            .into_iter()
            .find(|s| s.session_name == new_name)
            .ok_or_else(|| SourceBackendError::Io(format!("session {new_name} missing after rename")))
    }

    /// Send a single allowlisted control key to a session on the isolated `--tmux-socket`.
    pub fn send_key(&self, session_name: &str, key: &str) -> Result<&'static str, SourceBackendError> {
        self.ensure_isolated_socket()?;
        Self::validate_session_name(session_name)?;
        let tmux_key = lookup_allowed_tmux_key(key).ok_or_else(|| {
            SourceBackendError::InvalidSessionTarget(format!("disallowed control key: {key}"))
        })?;
        self.run_tmux(&["send-keys", "-t", session_name, tmux_key])?;
        Ok(tmux_key)
    }

    /// Sole backend width resize hook invoked ONLY by `AdaptiveWidthLeaseOwner`.
    pub fn resize_window_cols(
        &self,
        session_name: &str,
        cols: u16,
    ) -> Result<(), SourceBackendError> {
        self.ensure_isolated_socket()?;
        Self::validate_session_name(session_name)?;
        let cols_s = cols.clamp(40, 240).to_string();
        self.run_tmux(&["resize-window", "-t", session_name, "-x", &cols_s])
    }

    /// Restore baseline tmux window-size option when the final adaptive-phone holder exits.
    pub fn restore_window_size_auto(&self, session_name: &str) -> Result<(), SourceBackendError> {
        self.ensure_isolated_socket()?;
        Self::validate_session_name(session_name)?;
        self.run_tmux(&["set-window-option", "-t", session_name, "-u", "window-size"])
    }

    /// List sessions on the configured socket without starting a tmux server.
    /// Parse one `tmux list-sessions -F "#{session_name}|#{window_width}|#{window_height}|#{session_windows}"` row.
    /// Uses printable `|` (safe even when `LANG` is unset under `launchd` where tmux 3.6a sanitizes `\t` -> `_`)
    /// and splits from the right so session names containing `|` stay intact.
    pub fn parse_session_list_line(line: &str) -> Option<SourceSessionSummary> {
        let mut iter = line.rsplitn(4, '|');
        let windows_s = iter.next()?;
        let height_s = iter.next()?;
        let width_s = iter.next()?;
        let session_name = iter.next()?;
        if session_name.is_empty() {
            return None;
        }
        Some(SourceSessionSummary {
            backend: TerminalBackend::Tmux,
            session_name: session_name.to_owned(),
            width: width_s.parse::<u16>().unwrap_or(0),
            height: height_s.parse::<u16>().unwrap_or(0),
            windows: windows_s.parse::<u32>().unwrap_or(0),
        })
    }

    pub fn list_sessions(&self) -> Result<Vec<SourceSessionSummary>, SourceBackendError> {
        if let Some(ref sock) = self.socket_path {
            if !sock.exists() {
                return Ok(Vec::new());
            }
        }
        let mut cmd = Command::new("tmux");
        for arg in self.build_base_args() {
            cmd.arg(arg);
        }
        cmd.args([
            "list-sessions",
            "-F",
            "#{session_name}|#{window_width}|#{window_height}|#{session_windows}",
        ]);
        let output = match cmd.output() {
            Ok(out) => out,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(err) => return Err(SourceBackendError::Io(err.to_string())),
        };
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            if stderr.contains("no server running")
                || stderr.contains("No such file or directory")
                || stderr.contains("error connecting to")
            {
                return Ok(Vec::new());
            }
            return Err(SourceBackendError::Io(stderr.trim().to_owned()));
        }
        let stdout = String::from_utf8_lossy(&output.stdout);
        let sessions = stdout
            .lines()
            .filter_map(Self::parse_session_list_line)
            .collect();
        Ok(sessions)
    }

    /// Narrow read exception (a): detached single-shot preview capture.
    /// Does not attach, resize, start timers, take leases, or mutate live mirror state.
    pub fn capture_detached_preview(
        &self,
        session_name: &str,
        lines: u32,
    ) -> Result<String, SourceBackendError> {
        Self::validate_session_name(session_name)?;
        if let Some(ref sock) = self.socket_path {
            if !sock.exists() {
                return Err(SourceBackendError::Io("tmux socket does not exist".to_owned()));
            }
        }
        let start = format!("-{}", lines.max(1));
        let mut args = self.build_base_args();
        args.extend([
            "capture-pane".to_owned(),
            "-p".to_owned(),
            "-t".to_owned(),
            session_name.to_owned(),
            "-S".to_owned(),
            start,
        ]);
        let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
        Self::validate_command_args(&arg_refs)?;
        let output = Command::new("tmux")
            .args(&args)
            .output()
            .map_err(|err| SourceBackendError::Io(err.to_string()))?;
        if !output.status.success() {
            return Err(SourceBackendError::Io(
                String::from_utf8_lossy(&output.stderr).trim().to_owned(),
            ));
        }
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    }

    /// Delegate width lease policy strictly to `zterm-v3-l1-terminal-buffer`.
    pub fn evaluate_width_decision(
        policy: &WidthLeasePolicy<'_>,
        input: WidthLeaseIn,
    ) -> Result<WidthLeaseOut, SourceBackendError> {
        eval_width_lease(policy, input).map_err(SourceBackendError::PolicyRejected)
    }

    /// Delegate daemon zero-client-state purity audit strictly to `zterm-v3-l1-terminal-buffer`.
    pub fn audit_mirror_purity(
        facts: DaemonMirrorFactsIn,
    ) -> Result<DaemonMirrorAuditOut, SourceBackendError> {
        evaluate_daemon_mirror_purity(&DAEMON_STATELESS_POLICY, facts)
            .map_err(SourceBackendError::PolicyRejected)
    }

    /// Delegate full terminal buffer composite policy strictly to `zterm-v3-l2`.
    pub fn evaluate_terminal_circuit(
        policy: &TerminalBufferCircuitPolicy,
        req: &TerminalBufferRequest<'_>,
    ) -> Result<TerminalBufferCircuitOut, SourceBackendError> {
        run_terminal_buffer_circuit(policy, req).map_err(SourceBackendError::Io)
    }

    /// Apply tmux width change ONLY when the L1 width lease owner authorizes it.
    pub fn apply_width_lease_action(
        &self,
        session_name: &str,
        policy: &WidthLeasePolicy<'_>,
        input: WidthLeaseIn,
    ) -> Result<WidthLeaseOut, SourceBackendError> {
        Self::validate_session_name(session_name)?;
        let decision = Self::evaluate_width_decision(policy, input)?;
        if decision.should_resize_backend {
            let cols = decision.target_backend_cols.to_string();
            self.run_tmux(&["resize-window", "-t", session_name, "-x", &cols])?;
        } else if decision.should_restore_baseline {
            self.run_tmux(&["set-window-option", "-t", session_name, "-u", "window-size"])?;
        }
        Ok(decision)
    }

    fn run_tmux_status(&self, extra: &[&str]) -> Result<bool, SourceBackendError> {
        Self::validate_command_args(extra)?;
        let mut cmd = Command::new("tmux");
        for arg in self.build_base_args() {
            cmd.arg(arg);
        }
        cmd.args(extra);
        let output = cmd
            .output()
            .map_err(|err| SourceBackendError::Io(err.to_string()))?;
        Ok(output.status.success())
    }

    fn run_tmux(&self, extra: &[&str]) -> Result<(), SourceBackendError> {
        Self::validate_command_args(extra)?;
        let mut cmd = Command::new("tmux");
        for arg in self.build_base_args() {
            cmd.arg(arg);
        }
        cmd.args(extra);
        let output = cmd
            .output()
            .map_err(|err| SourceBackendError::Io(err.to_string()))?;
        if !output.status.success() {
            return Err(SourceBackendError::Io(
                String::from_utf8_lossy(&output.stderr).trim().to_owned(),
            ));
        }
        Ok(())
    }
}

/// Herdr adapter contract: sole history/live merge exception (runs outside the 33ms loop).
#[derive(Debug, Default, Clone, Copy)]
pub struct HerdrExecutor;

impl HerdrExecutor {
    pub fn build_recent_read_args(
        pane_id: &str,
        lines: u32,
    ) -> Result<Vec<String>, SourceBackendError> {
        if pane_id.trim().is_empty() {
            return Err(SourceBackendError::InvalidSessionTarget(pane_id.to_owned()));
        }
        Ok(vec![
            "pane".to_owned(),
            "read".to_owned(),
            "--source".to_owned(),
            "recent".to_owned(),
            "--lines".to_owned(),
            lines.max(1).to_string(),
            pane_id.to_owned(),
        ])
    }

    /// Merge recent history tail and live snapshot rows deterministically, removing exact suffix/prefix overlap.
    pub fn merge_history_and_live(
        recent_tail: &[String],
        live_rows: &[String],
        max_rows: usize,
    ) -> Vec<String> {
        let max_overlap = recent_tail.len().min(live_rows.len());
        let overlap = (1..=max_overlap)
            .rev()
            .find(|len| recent_tail[recent_tail.len() - len..] == live_rows[..*len])
            .unwrap_or(0);
        let mut merged = Vec::with_capacity(recent_tail.len() + live_rows.len() - overlap);
        merged.extend(recent_tail.iter().cloned());
        merged.extend(live_rows[overlap..].iter().cloned());
        if max_rows > 0 && merged.len() > max_rows {
            let drop_count = merged.len() - max_rows;
            merged.drain(0..drop_count);
        }
        merged
    }
}

/// Rex adapter contract enforcing exact API revision 24 fail-closed.
#[derive(Debug, Default, Clone, Copy)]
pub struct RexExecutor;

impl RexExecutor {
    pub fn verify_api_revision(remote_revision: u32) -> Result<u32, SourceBackendError> {
        if remote_revision != REX_API_REVISION {
            return Err(SourceBackendError::RexRevisionMismatch {
                expected: REX_API_REVISION,
                actual: remote_revision,
            });
        }
        Ok(REX_API_REVISION)
    }
}

#[derive(Debug, Clone, Copy)]
struct WidthLeaseHolder {
    cols: u16,
    heartbeat_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WidthLeaseResult {
    pub session_name: String,
    pub mode: WidthMode,
    pub active_holders: usize,
    pub effective_cols: u16,
    pub baseline_cols: u16,
    pub backend_resized: bool,
    pub baseline_restored: bool,
}

/// Sole daemon owner for `adaptive-phone` width lease aggregation.
/// `mirror-fixed` never mutates holder state or resizes tmux.
#[derive(Debug, Default)]
pub struct AdaptiveWidthLeaseOwner {
    sessions: BTreeMap<String, (u16, BTreeMap<String, WidthLeaseHolder>)>,
    generation: u64,
}

impl AdaptiveWidthLeaseOwner {
    pub fn default_policy() -> WidthLeasePolicy<'static> {
        WidthLeasePolicy {
            lease: DEFAULT_WIDTH_LEASE_POLICY,
            layout: DEFAULT_TERMINAL_LAYOUT_POLICY,
            resize_rules: DEFAULT_WIDTH_RESIZE_POLICY,
            min_cols: 40,
            max_cols: 240,
        }
    }

    pub fn update(
        &mut self,
        tmux: &TmuxExecutor,
        session_name: &str,
        holder_id: &str,
        mode: WidthMode,
        requested_cols: u16,
        now_ms: u64,
        release: bool,
    ) -> Result<WidthLeaseResult, SourceBackendError> {
        if holder_id.trim().is_empty() {
            return Err(SourceBackendError::InvalidSessionTarget("holderId must be non-empty".to_owned()));
        }
        let baseline = self
            .sessions
            .get(session_name)
            .map(|(b, _)| *b)
            .unwrap_or_else(|| {
                tmux.list_sessions()
                    .ok()
                    .and_then(|list| {
                        list.into_iter()
                            .find(|s| s.session_name == session_name)
                            .map(|s| s.width)
                    })
                    .unwrap_or(80)
            });

        if mode == WidthMode::MirrorFixed {
            let entry = self.sessions.get(session_name);
            let active_holders = entry.map(|(_, m)| m.len()).unwrap_or(0);
            return Ok(WidthLeaseResult {
                session_name: session_name.to_owned(),
                mode,
                active_holders,
                effective_cols: baseline,
                baseline_cols: baseline,
                backend_resized: false,
                baseline_restored: false,
            });
        }

        let policy = Self::default_policy();
        let entry = self
            .sessions
            .entry(session_name.to_owned())
            .or_insert_with(|| (baseline, BTreeMap::new()));
        if release {
            entry.1.remove(holder_id);
        } else {
            entry.1.insert(
                holder_id.to_owned(),
                WidthLeaseHolder {
                    cols: requested_cols.clamp(policy.min_cols, policy.max_cols),
                    heartbeat_ms: now_ms,
                },
            );
        }
        // Evict stale holders exceeding TTL.
        entry
            .1
            .retain(|_, h| now_ms.saturating_sub(h.heartbeat_ms) <= policy.lease.ttl_ms);

        let remaining = u16::try_from(entry.1.len()).unwrap_or(u16::MAX);
        let narrowest = entry
            .1
            .values()
            .map(|h| h.cols)
            .min()
            .unwrap_or(entry.0);
        self.generation = self.generation.saturating_add(1);

        let decision = eval_width_lease(
            &policy,
            WidthLeaseIn {
                mode: WidthMode::AdaptivePhone,
                now_mono_ms: now_ms,
                granted_at_ms: now_ms,
                last_beat_ms: now_ms,
                active_generation: self.generation,
                caller_generation: self.generation,
                viewport: pipeline_runtime::operators::geometry::RectI32 {
                    x: 0,
                    y: 0,
                    w: i32::from(narrowest).max(1) as u32,
                    h: 24,
                },
                source_w: u32::from(narrowest).max(1),
                source_h: 24,
                requested_cols: narrowest,
                peer_narrowest_cols: narrowest,
                baseline_cols: entry.0,
                remaining_holders: remaining,
                miss_streak: 0,
                lease_active: remaining > 0,
                holder_releasing: release,
            },
        )
        .map_err(SourceBackendError::PolicyRejected)?;

        let mut backend_resized = false;
        let mut baseline_restored = false;
        if decision.should_resize_backend {
            tmux.resize_window_cols(session_name, decision.target_backend_cols)?;
            backend_resized = true;
        } else if decision.should_restore_baseline {
            tmux.restore_window_size_auto(session_name)?;
            baseline_restored = true;
        }

        let effective_cols = if backend_resized {
            decision.target_backend_cols
        } else {
            entry.0
        };
        let active_holders = entry.1.len();
        if active_holders == 0 {
            self.sessions.remove(session_name);
        }

        Ok(WidthLeaseResult {
            session_name: session_name.to_owned(),
            mode,
            active_holders,
            effective_cols,
            baseline_cols: baseline,
            backend_resized,
            baseline_restored,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pipeline_runtime::operators::{geometry::RectI32, range::RangeU32};
    use zterm_v3_l1_terminal_buffer::{
        ScrollEvent, ScrollMode, WidthResizeAction, DEFAULT_TERMINAL_LAYOUT_POLICY,
        DEFAULT_WIDTH_LEASE_POLICY, DEFAULT_WIDTH_RESIZE_POLICY,
    };
    use zterm_v3_protocol::WidthMode;

    fn sample_width_input(mode: WidthMode) -> WidthLeaseIn {
        WidthLeaseIn {
            mode,
            now_mono_ms: 1_000,
            granted_at_ms: 1_000,
            last_beat_ms: 1_000,
            active_generation: 2,
            caller_generation: 2,
            viewport: RectI32 { x: 0, y: 0, w: 390, h: 844 },
            source_w: 390,
            source_h: 844,
            requested_cols: 48,
            peer_narrowest_cols: 48,
            baseline_cols: 120,
            remaining_holders: 1,
            miss_streak: 0,
            lease_active: true,
            holder_releasing: false,
        }
    }

    #[test]
    fn parse_pipe_delimited_session_rows() {
        let simple = TmuxExecutor::parse_session_list_line("v3-sep-chk|80|24|1").unwrap();
        assert_eq!(simple.session_name, "v3-sep-chk");
        assert_eq!(simple.width, 80);
        assert_eq!(simple.height, 24);
        assert_eq!(simple.windows, 1);

        let with_pipe = TmuxExecutor::parse_session_list_line("team|alpha|120|40|3").unwrap();
        assert_eq!(with_pipe.session_name, "team|alpha");
        assert_eq!(with_pipe.width, 120);
        assert_eq!(with_pipe.height, 40);
        assert_eq!(with_pipe.windows, 3);

        assert!(TmuxExecutor::parse_session_list_line("bad-row-no-delim").is_none());
        assert!(TmuxExecutor::parse_session_list_line("|80|24|1").is_none());
    }

    #[test]
    fn tmux_isolated_socket_and_destructive_guards() {
        let missing = PathBuf::from("/tmp/zterm-v3-nonexistent-socket-for-unit-test.sock");
        let exec = TmuxExecutor::new(Some(missing.clone())).unwrap();
        assert_eq!(exec.build_base_args(), vec!["-S", missing.to_str().unwrap()]);
        assert!(exec.list_sessions().unwrap().is_empty());

        assert!(TmuxExecutor::validate_command_args(&["kill-server"]).is_err());
        assert!(TmuxExecutor::validate_command_args(&["kill-session", "-a"]).is_err());
        assert!(TmuxExecutor::validate_command_args(&["kill-session", "-t", "demo"]).is_ok());
        assert!(TmuxExecutor::new(Some(PathBuf::from("   "))).is_err());
    }

    #[test]
    fn width_lease_and_mirror_purity_delegate_to_l1() {
        let policy = WidthLeasePolicy {
            lease: DEFAULT_WIDTH_LEASE_POLICY,
            layout: DEFAULT_TERMINAL_LAYOUT_POLICY,
            resize_rules: DEFAULT_WIDTH_RESIZE_POLICY,
            min_cols: 40,
            max_cols: 240,
        };
        let fixed = TmuxExecutor::evaluate_width_decision(&policy, sample_width_input(WidthMode::MirrorFixed)).unwrap();
        assert_eq!(fixed.action, WidthResizeAction::CropPanOnly);
        assert!(!fixed.should_resize_backend);
        assert_eq!(fixed.target_backend_cols, 120);

        let adaptive = TmuxExecutor::evaluate_width_decision(&policy, sample_width_input(WidthMode::AdaptivePhone)).unwrap();
        assert_eq!(adaptive.action, WidthResizeAction::ResizeToNarrowest);
        assert!(adaptive.should_resize_backend);
        assert_eq!(adaptive.target_backend_cols, 48);

        let pure = TmuxExecutor::audit_mirror_purity(DaemonMirrorFactsIn {
            has_active_tab: false,
            has_viewport: false,
            has_client_session_id: false,
            has_width_mode: false,
        })
        .unwrap();
        assert!(pure.mirror_pure);

        let leaked = TmuxExecutor::audit_mirror_purity(DaemonMirrorFactsIn {
            has_active_tab: true,
            has_viewport: false,
            has_client_session_id: false,
            has_width_mode: false,
        })
        .unwrap();
        assert!(!leaked.mirror_pure);
    }

    #[test]
    fn terminal_circuit_delegates_to_l2() {
        let policy = TerminalBufferCircuitPolicy::default();
        let segs = [RangeU32::new(0, 4)];
        let req = TerminalBufferRequest {
            staged_segments: &segs,
            applied_revision: 1,
            incoming_revision: 2,
            queued_bytes: 0,
            now_mono_ms: 1_000,
            active_generation: 1,
            caller_generation: 1,
            viewport: RectI32 { x: 0, y: 0, w: 390, h: 844 },
            window_start: 0,
            window_end: 4,
            staged_chunk_count: 1,
            expected_chunk_count: 1,
            total_lines: 100,
            visible_rows: 24,
            scroll_mode: ScrollMode::Follow,
            scroll_event: ScrollEvent::UserScrollUp,
            width_mode: WidthMode::MirrorFixed,
            requested_cols: 48,
            baseline_cols: 120,
            is_buffer_head: true,
            has_client_state_leak: false,
        };
        let out = TmuxExecutor::evaluate_terminal_circuit(&policy, &req).unwrap();
        assert!(!out.asm.should_repaint_body);
        assert!(out.purity.mirror_pure);
        assert!(!out.width.should_resize_backend);
    }

    #[test]
    fn herdr_merge_and_rex_revision_guard() {
        let args = HerdrExecutor::build_recent_read_args("pane-7", 50).unwrap();
        assert_eq!(args, vec!["pane", "read", "--source", "recent", "--lines", "50", "pane-7"]);

        let merged = HerdrExecutor::merge_history_and_live(
            &["a".into(), "b".into(), "c".into()],
            &["b".into(), "c".into(), "d".into()],
            3,
        );
        assert_eq!(merged, vec!["b", "c", "d"]);

        assert_eq!(RexExecutor::verify_api_revision(REX_API_REVISION).unwrap(), 24);
        assert!(matches!(
            RexExecutor::verify_api_revision(23),
            Err(SourceBackendError::RexRevisionMismatch { expected: 24, actual: 23 })
        ));
        assert!(matches!(
            RexExecutor::verify_api_revision(25),
            Err(SourceBackendError::RexRevisionMismatch { expected: 24, actual: 25 })
        ));

        let info = contract_summary();
        assert_eq!(info.external_terminal_core, "../wterm");
        assert!(info.herdr_merge_outside_33ms_loop);
    }

    #[test]
    fn mutating_ops_require_isolated_socket_and_roundtrip_tmux() {
        let global = TmuxExecutor::new(None).unwrap();
        assert!(matches!(
            global.create_or_ensure_session("s1", 80, 24),
            Err(SourceBackendError::ForbiddenTmuxOperation(_))
        ));
        assert!(matches!(
            global.send_input("s1", "ls\n"),
            Err(SourceBackendError::ForbiddenTmuxOperation(_))
        ));
        assert!(matches!(
            global.capture_buffer_snapshot("s1", 50, 1),
            Err(SourceBackendError::ForbiddenTmuxOperation(_))
        ));

        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let sock_path = std::env::temp_dir().join(format!(
            "zterm-v3-src-test-{}-{nanos}.sock",
            std::process::id()
        ));
        let exec = TmuxExecutor::new(Some(sock_path.clone())).unwrap();
        struct SockCleanup(TmuxExecutor, PathBuf);
        impl Drop for SockCleanup {
            fn drop(&mut self) {
                if let Err(err) = self.0.run_tmux(&["kill-session", "-t", "iso_unit"]) {
                    eprintln!("cleanup kill-session note: {err}");
                }
                if self.1.exists() {
                    if let Err(err) = std::fs::remove_file(&self.1) {
                        eprintln!("cleanup socket note: {err}");
                    }
                }
            }
        }
        let _guard = SockCleanup(exec.clone(), sock_path);
        let created = exec.create_or_ensure_session("iso_unit", 80, 24).unwrap();
        assert_eq!(created.session_name, "iso_unit");
        exec.send_input("iso_unit", "echo ZTERM_V3_SRC_OK\n").unwrap();
        let mut found = false;
        for _ in 0..20 {
            let snap = exec.capture_buffer_snapshot("iso_unit", 60, 7).unwrap();
            assert_eq!(snap.head.revision, 7);
            assert_eq!(snap.sync.frame_chunk_count, 1);
            if snap.content.contains("ZTERM_V3_SRC_OK") {
                found = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        assert!(found, "expected ZTERM_V3_SRC_OK in isolated tmux buffer");
    }
}
