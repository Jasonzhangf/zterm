use crate::operators::ansi::{
    encode_truecolor, DEFAULT_TERMINAL_COLOR, FLAG_BOLD, FLAG_ITALIC, FLAG_REVERSE, FLAG_UNDERLINE,
};
use crate::operators::tmux::TmuxBackend;
use anyhow::{Context, Result};
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::sync::{Arc, Mutex};
use tokio::sync::broadcast;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CursorState {
    pub row_index: u16,
    pub col: u16,
    pub visible: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct CompactIndexedLine {
    pub i: usize,
    pub t: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub w: Vec<u8>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub s: Vec<(u16, u16, u32, u32, u16)>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BufferSnapshot {
    pub revision: u64,
    pub start_index: usize,
    pub end_index: usize,
    pub available_start_index: usize,
    pub available_end_index: usize,
    pub cols: u16,
    pub rows: u16,
    pub cursor_keys_app: bool,
    pub cursor: CursorState,
    pub lines: Vec<CompactIndexedLine>,
}

pub const DEFAULT_SESSION_TTL_MS: u64 = 30 * 60 * 1000;

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionLease {
    pub ttl_ms: Option<u64>,
    pub expires_at_ms: u64,
}

pub fn resolve_ttl_ms(requested_ttl_ms: Option<u64>) -> Option<u64> {
    match requested_ttl_ms {
        Some(0) => None,
        Some(ms) => Some(ms),
        None => Some(DEFAULT_SESSION_TTL_MS),
    }
}

pub fn collect_expired_sessions(leases: &HashMap<String, SessionLease>, now: u64) -> Vec<String> {
    leases
        .iter()
        .filter_map(|(name, lease)| {
            if lease.ttl_ms.is_some() && now >= lease.expires_at_ms {
                Some(name.clone())
            } else {
                None
            }
        })
        .collect()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionCatalogEntry {
    pub name: String,
    pub backend: String,
    pub stable_id: String,
    pub cwd: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ttl_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires_at_ms: Option<u64>,
}

#[derive(Debug, Clone)]
pub struct SessionUpdateEvent {
    pub session_name: String,
    pub revision: u64,
}

struct PtySessionState {
    name: String,
    stable_id: String,
    cols: u16,
    rows: u16,
    revision: u64,
    parser: vt100::Parser,
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    cached_snapshot: Option<(u64, Arc<BufferSnapshot>)>,
}

pub struct PtyManager {
    sessions: Arc<Mutex<HashMap<String, PtySessionState>>>,
    leases: Arc<Mutex<HashMap<String, SessionLease>>>,
    tmux: Option<Arc<TmuxBackend>>,
    watched_tmux_sessions: Arc<Mutex<HashSet<String>>>,
    updates_tx: broadcast::Sender<SessionUpdateEvent>,
}

#[cfg(not(windows))]
fn resolve_posix_shell(
    env_override: Option<&str>,
    candidates: &[&str],
    exists: impl Fn(&str) -> bool,
) -> String {
    if let Some(shell) = env_override.map(str::trim).filter(|s| !s.is_empty()) {
        if exists(shell) {
            return shell.to_string();
        }
    }
    for candidate in candidates {
        if exists(candidate) {
            return (*candidate).to_string();
        }
    }
    "/bin/sh".to_string()
}

fn default_shell() -> String {
    #[cfg(windows)]
    {
        return "powershell.exe".to_string();
    }
    #[cfg(not(windows))]
    {
        let android_override = std::env::var("ZTERM_ANDROID_SHELL").ok();
        let candidates = ["/bin/zsh", "/bin/bash", "/bin/ash", "/bin/sh", "/system/bin/sh"];
        resolve_posix_shell(android_override.as_deref(), &candidates, |path| {
            std::path::Path::new(path).exists()
        })
    }
}

fn make_stable_id(name: &str) -> String {
    let encoded = serde_json::json!({ "sessionName": name, "lite": true }).to_string();
    let escaped: String = url::form_urlencoded::byte_serialize(encoded.as_bytes()).collect();
    format!("tmux:v1:{escaped}")
}

fn color_to_code(color: vt100::Color) -> u32 {
    match color {
        vt100::Color::Default => DEFAULT_TERMINAL_COLOR,
        vt100::Color::Idx(idx) => idx as u32,
        vt100::Color::Rgb(r, g, b) => encode_truecolor(r, g, b),
    }
}

fn screen_to_snapshot(state: &PtySessionState, max_lines: Option<usize>) -> BufferSnapshot {
    let screen = state.parser.screen();
    let (rows, cols) = screen.size();
    let total_rows = rows as usize;
    let take_rows = max_lines.map(|m| m.min(total_rows)).unwrap_or(total_rows);
    let start_index = total_rows.saturating_sub(take_rows);
    let mut lines = Vec::with_capacity(take_rows);

    for row in start_index..total_rows {
        let mut text = String::new();
        let mut widths: Vec<u8> = Vec::new();
        let mut has_wide = false;
        let mut spans: Vec<(u16, u16, u32, u32, u16)> = Vec::new();
        let mut last_kept_codepoints = 0usize;
        let mut last_kept_bytes = 0usize;

        for col in 0..cols {
            if let Some(cell) = screen.cell(row as u16, col) {
                if cell.is_wide_continuation() {
                    continue;
                }
                let ch = cell.contents();
                let fg = color_to_code(cell.fgcolor());
                let bg = color_to_code(cell.bgcolor());
                let mut flags = 0u16;
                if cell.bold() { flags |= FLAG_BOLD; }
                if cell.italic() { flags |= FLAG_ITALIC; }
                if cell.underline() { flags |= FLAG_UNDERLINE; }
                if cell.inverse() { flags |= FLAG_REVERSE; }
                let width: u8 = if cell.is_wide() { 2 } else { 1 };
                if width == 2 {
                    has_wide = true;
                }

                if ch.is_empty() {
                    text.push(' ');
                } else {
                    text.push_str(&ch);
                }
                widths.push(width);

                let styled_bg_or_line = bg != DEFAULT_TERMINAL_COLOR
                    || (flags & (FLAG_REVERSE | FLAG_UNDERLINE)) != 0;
                if (!ch.is_empty() && ch != " ") || styled_bg_or_line {
                    last_kept_codepoints = widths.len();
                    last_kept_bytes = text.len();
                }

                if fg != DEFAULT_TERMINAL_COLOR || bg != DEFAULT_TERMINAL_COLOR || flags != 0 {
                    let end_col = col.saturating_add(width as u16);
                    if let Some(last) = spans.last_mut() {
                        if last.1 == col && last.2 == fg && last.3 == bg && last.4 == flags {
                            last.1 = end_col;
                            continue;
                        }
                    }
                    spans.push((col, end_col, fg, bg, flags));
                }
            } else {
                text.push(' ');
                widths.push(1);
            }
        }
        text.truncate(last_kept_bytes);
        if has_wide {
            widths.truncate(last_kept_codepoints);
        } else {
            widths.clear();
        }
        lines.push(CompactIndexedLine {
            i: row,
            t: text,
            w: widths,
            s: spans,
        });
    }

    let (cur_row, cur_col) = screen.cursor_position();
    BufferSnapshot {
        revision: state.revision,
        start_index,
        end_index: total_rows,
        available_start_index: 0,
        available_end_index: total_rows,
        cols,
        rows,
        cursor_keys_app: screen.application_cursor(),
        cursor: CursorState {
            row_index: cur_row,
            col: cur_col,
            visible: !screen.hide_cursor(),
        },
        lines,
    }
}

impl PtyManager {
    pub fn new() -> Result<Self> {
        Self::with_tmux(TmuxBackend::detect().map(Arc::new))
    }

    #[cfg(test)]
    pub(crate) fn new_native_for_test() -> Result<Self> {
        Self::with_tmux(None)
    }

    fn with_tmux(tmux: Option<Arc<TmuxBackend>>) -> Result<Self> {
        let (updates_tx, _) = broadcast::channel(256);
        let watched_tmux_sessions = Arc::new(Mutex::new(HashSet::new()));
        let sessions = Arc::new(Mutex::new(HashMap::new()));
        let leases = Arc::new(Mutex::new(HashMap::new()));
        let mgr = Self {
            sessions: Arc::clone(&sessions),
            leases: Arc::clone(&leases),
            tmux: tmux.clone(),
            watched_tmux_sessions: Arc::clone(&watched_tmux_sessions),
            updates_tx: updates_tx.clone(),
        };
        if let Some(ref tmux_ref) = tmux {
            let watched = Arc::clone(&watched_tmux_sessions);
            let tmux_poll = Arc::clone(tmux_ref);
            std::thread::spawn(move || {
                loop {
                    std::thread::sleep(std::time::Duration::from_millis(50));
                    let names: Vec<String> = {
                        let g = watched.lock().unwrap();
                        if g.is_empty() {
                            continue;
                        }
                        g.iter().cloned().collect()
                    };
                    for name in names {
                        if let Some(revision) = tmux_poll.poll_changed_session(&name) {
                            let _ = updates_tx.send(SessionUpdateEvent {
                                session_name: name,
                                revision,
                            });
                        }
                    }
                }
            });
        } else {
            mgr.create_session_with_options("main", 80, 24, None, Some(0))?;
        }

        let reaper_sessions = Arc::clone(&sessions);
        let reaper_leases = Arc::clone(&leases);
        let reaper_tmux = tmux;
        let reaper_watched = Arc::clone(&watched_tmux_sessions);
        std::thread::spawn(move || {
            loop {
                std::thread::sleep(std::time::Duration::from_secs(10));
                let expired = {
                    let g = reaper_leases.lock().unwrap();
                    collect_expired_sessions(&g, now_ms())
                };
                for name in expired {
                    reaper_leases.lock().unwrap().remove(&name);
                    if let Some(ref tmux_ref) = reaper_tmux {
                        let _ = tmux_ref.kill_session(&name);
                        reaper_watched.lock().unwrap().remove(&name);
                    } else {
                        reaper_sessions.lock().unwrap().remove(&name);
                    }
                    eprintln!("reaped expired session: {name}");
                }
            }
        });
        Ok(mgr)
    }

    pub fn backend_kind(&self) -> &'static str {
        if self.tmux.is_some() {
            "tmux"
        } else {
            "pty"
        }
    }

    pub fn watch_session(&self, name: &str) {
        self.touch_session(name);
        if self.tmux.is_some() {
            self.watched_tmux_sessions
                .lock()
                .unwrap()
                .insert(name.to_string());
        }
    }

    pub fn touch_session(&self, name: &str) {
        let mut leases = self.leases.lock().unwrap();
        if let Some(lease) = leases.get_mut(name) {
            if let Some(ms) = lease.ttl_ms {
                lease.expires_at_ms = now_ms().saturating_add(ms);
            }
        }
    }

    pub fn update_session_ttl(&self, name: &str, requested_ttl_ms: Option<u64>) -> Result<()> {
        let exists = self.list_sessions().iter().any(|s| s.name == name);
        if !exists {
            anyhow::bail!("session not found: {name}");
        }
        let mut leases = self.leases.lock().unwrap();
        let next_ttl = match requested_ttl_ms {
            Some(0) => None,
            Some(ms) => Some(ms),
            None => leases
                .get(name)
                .and_then(|l| l.ttl_ms)
                .or(Some(DEFAULT_SESSION_TTL_MS)),
        };
        let expires_at_ms = next_ttl
            .map(|ms| now_ms().saturating_add(ms))
            .unwrap_or(0);
        leases.insert(
            name.to_string(),
            SessionLease {
                ttl_ms: next_ttl,
                expires_at_ms,
            },
        );
        Ok(())
    }

    pub fn acquire_adaptive_width(&self, session: &str, holder_id: &str, cols: u16, rows: u16) {
        if let Some(ref tmux) = self.tmux {
            tmux.acquire_adaptive_width_lease(session, holder_id, cols);
        } else {
            let _ = self.resize(session, cols, rows);
        }
    }

    pub fn release_adaptive_width(&self, session: &str, holder_id: &str) {
        if let Some(ref tmux) = self.tmux {
            tmux.release_adaptive_width_lease(session, holder_id);
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<SessionUpdateEvent> {
        self.updates_tx.subscribe()
    }

    pub fn create_session(&self, name: &str, cols: u16, rows: u16) -> Result<()> {
        self.create_session_with_options(name, cols, rows, None, None)
    }

    pub fn create_session_with_cwd(
        &self,
        name: &str,
        cols: u16,
        rows: u16,
        cwd: Option<&str>,
    ) -> Result<()> {
        self.create_session_with_options(name, cols, rows, cwd, None)
    }

    pub fn create_session_with_options(
        &self,
        name: &str,
        cols: u16,
        rows: u16,
        cwd: Option<&str>,
        requested_ttl_ms: Option<u64>,
    ) -> Result<()> {
        let effective_ttl = resolve_ttl_ms(requested_ttl_ms);
        let record_lease = || {
            let mut leases = self.leases.lock().unwrap();
            let should_insert = !leases.contains_key(name) || requested_ttl_ms.is_some();
            if should_insert {
                leases.insert(
                    name.to_string(),
                    SessionLease {
                        ttl_ms: effective_ttl,
                        expires_at_ms: effective_ttl
                            .map(|ms| now_ms().saturating_add(ms))
                            .unwrap_or(0),
                    },
                );
            }
        };
        if let Some(ref tmux) = self.tmux {
            tmux.create_session(name, cols, rows, cwd)?;
            record_lease();
            return Ok(());
        }
        let mut guard = self.sessions.lock().unwrap();
        if guard.contains_key(name) {
            return Ok(());
        }
        let pty_system = native_pty_system();
        let pair = pty_system.openpty(PtySize {
            rows: rows.max(4),
            cols: cols.max(20),
            pixel_width: 0,
            pixel_height: 0,
        })?;
        let shell = default_shell();
        let mut cmd = CommandBuilder::new(&shell);
        cmd.env("TERM", "xterm-256color");
        cmd.env("LANG", "C.UTF-8");
        let _child = pair
            .slave
            .spawn_command(cmd)
            .with_context(|| format!("failed to spawn shell {shell}"))?;
        drop(pair.slave);

        let mut reader = pair.master.try_clone_reader()?;
        let writer = pair.master.take_writer()?;
        let stable_id = make_stable_id(name);
        let state = PtySessionState {
            name: name.to_string(),
            stable_id,
            cols: cols.max(20),
            rows: rows.max(4),
            revision: 1,
            parser: vt100::Parser::new(rows.max(4), cols.max(20), 1000),
            master: pair.master,
            writer,
            cached_snapshot: None,
        };
        guard.insert(name.to_string(), state);
        drop(guard);
        record_lease();

        let sessions = Arc::clone(&self.sessions);
        let updates_tx = self.updates_tx.clone();
        let session_name = name.to_string();
        std::thread::spawn(move || {
            let mut buf = [0u8; 8192];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let rev = {
                            let mut map = sessions.lock().unwrap();
                            if let Some(s) = map.get_mut(&session_name) {
                                s.parser.process(&buf[..n]);
                                s.revision = s.revision.saturating_add(1);
                                Some(s.revision)
                            } else {
                                None
                            }
                        };
                        if let Some(revision) = rev {
                            let _ = updates_tx.send(SessionUpdateEvent {
                                session_name: session_name.clone(),
                                revision,
                            });
                        } else {
                            break;
                        }
                    }
                }
            }
        });
        Ok(())
    }

    pub fn list_sessions(&self) -> Vec<SessionCatalogEntry> {
        let leases = self.leases.lock().unwrap();
        let attach_lease = |mut entry: SessionCatalogEntry| -> SessionCatalogEntry {
            if let Some(lease) = leases.get(&entry.name) {
                entry.ttl_ms = lease.ttl_ms;
                entry.expires_at_ms = lease.ttl_ms.map(|_| lease.expires_at_ms);
            }
            entry
        };
        if let Some(ref tmux) = self.tmux {
            return tmux.list_sessions().into_iter().map(attach_lease).collect();
        }
        let guard = self.sessions.lock().unwrap();
        let mut list: Vec<_> = guard
            .values()
            .map(|s| {
                attach_lease(SessionCatalogEntry {
                    name: s.name.clone(),
                    backend: "tmux".to_string(),
                    stable_id: s.stable_id.clone(),
                    cwd: dirs::home_dir()
                        .map(|p| p.display().to_string())
                        .unwrap_or_else(|| "/".to_string()),
                    ttl_ms: None,
                    expires_at_ms: None,
                })
            })
            .collect();
        list.sort_by(|a, b| a.name.cmp(&b.name));
        list
    }

    pub fn find_by_stable_id(&self, stable_id: &str) -> Option<String> {
        if let Some(ref tmux) = self.tmux {
            return tmux.find_by_stable_id(stable_id);
        }
        let guard = self.sessions.lock().unwrap();
        guard
            .values()
            .find(|s| s.stable_id == stable_id)
            .map(|s| s.name.clone())
    }

    pub fn snapshot(&self, name: &str, max_lines: Option<usize>) -> Option<(String, Arc<BufferSnapshot>)> {
        if let Some(ref tmux) = self.tmux {
            return tmux.snapshot(name, max_lines).map(|(sid, snap)| (sid, Arc::new(snap)));
        }
        let mut guard = self.sessions.lock().unwrap();
        let s = guard.get_mut(name)?;
        if max_lines.is_none() {
            if let Some((rev, ref cached)) = s.cached_snapshot {
                if rev == s.revision {
                    return Some((s.stable_id.clone(), Arc::clone(cached)));
                }
            }
            let snap = Arc::new(screen_to_snapshot(s, None));
            s.cached_snapshot = Some((s.revision, Arc::clone(&snap)));
            return Some((s.stable_id.clone(), snap));
        }
        Some((s.stable_id.clone(), Arc::new(screen_to_snapshot(s, max_lines))))
    }

    pub fn write_input(&self, name: &str, data: &[u8]) -> Result<()> {
        self.touch_session(name);
        if let Some(ref tmux) = self.tmux {
            return tmux.write_input(name, data);
        }
        let mut guard = self.sessions.lock().unwrap();
        let s = guard
            .get_mut(name)
            .with_context(|| format!("session not found: {name}"))?;
        s.writer.write_all(data)?;
        s.writer.flush()?;
        Ok(())
    }

    pub fn rename_session(&self, name: &str, next_name: &str) -> Result<()> {
        let rename_lease = || {
            let mut leases = self.leases.lock().unwrap();
            if let Some(lease) = leases.remove(name) {
                leases.insert(next_name.to_string(), lease);
            }
        };
        if let Some(ref tmux) = self.tmux {
            tmux.rename_session(name, next_name)?;
            rename_lease();
            return Ok(());
        }
        let mut guard = self.sessions.lock().unwrap();
        if let Some(mut state) = guard.remove(name) {
            state.name = next_name.to_string();
            state.stable_id = make_stable_id(next_name);
            guard.insert(next_name.to_string(), state);
            drop(guard);
            rename_lease();
            Ok(())
        } else {
            anyhow::bail!("session not found: {name}")
        }
    }

    pub fn resize(&self, name: &str, cols: u16, rows: u16) -> Result<()> {
        if self.tmux.is_some() {
            return Ok(());
        }
        let mut guard = self.sessions.lock().unwrap();
        let s = guard
            .get_mut(name)
            .with_context(|| format!("session not found: {name}"))?;
        let c = cols.max(20);
        let r = rows.max(4);
        if s.cols != c || s.rows != r {
            s.master.resize(PtySize {
                rows: r,
                cols: c,
                pixel_width: 0,
                pixel_height: 0,
            })?;
            s.parser.set_size(r, c);
            s.cols = c;
            s.rows = r;
            s.revision = s.revision.saturating_add(1);
        }
        Ok(())
    }

    pub fn kill_session(&self, name: &str) -> Result<()> {
        self.leases.lock().unwrap().remove(name);
        if let Some(ref tmux) = self.tmux {
            tmux.kill_session(name)?;
            self.watched_tmux_sessions.lock().unwrap().remove(name);
            return Ok(());
        }
        self.sessions.lock().unwrap().remove(name);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_default_30m_custom_and_persistent_ttls() {
        assert_eq!(resolve_ttl_ms(None), Some(DEFAULT_SESSION_TTL_MS));
        assert_eq!(resolve_ttl_ms(Some(0)), None);
        assert_eq!(resolve_ttl_ms(Some(7_200_000)), Some(7_200_000));
    }

    #[test]
    fn collects_only_expired_sessions_with_finite_ttl() {
        let mut leases = HashMap::new();
        leases.insert(
            "persistent".to_string(),
            SessionLease {
                ttl_ms: None,
                expires_at_ms: 0,
            },
        );
        leases.insert(
            "fresh".to_string(),
            SessionLease {
                ttl_ms: Some(1_800_000),
                expires_at_ms: 2_000,
            },
        );
        leases.insert(
            "expired".to_string(),
            SessionLease {
                ttl_ms: Some(1_800_000),
                expires_at_ms: 1_000,
            },
        );
        let expired = collect_expired_sessions(&leases, 1_500);
        assert_eq!(expired, vec!["expired".to_string()]);
    }

    #[test]
    fn snapshot_cache_reuses_arc_when_revision_is_unchanged() {
        let pty = PtyManager::new().expect("pty");
        if pty.tmux.is_some() {
            return;
        }
        let pair = native_pty_system()
            .openpty(PtySize { rows: 24, cols: 80, pixel_width: 0, pixel_height: 0 })
            .expect("openpty");
        let writer = pair.master.take_writer().expect("writer");
        let state = PtySessionState {
            name: "cache-test".to_string(),
            stable_id: make_stable_id("cache-test"),
            cols: 80,
            rows: 24,
            revision: 7,
            parser: vt100::Parser::new(24, 80, 100),
            master: pair.master,
            writer,
            cached_snapshot: None,
        };
        pty.sessions.lock().unwrap().insert("cache-test".to_string(), state);
        let (_, snap1) = pty.snapshot("cache-test", None).expect("snap1");
        let (_, snap2) = pty.snapshot("cache-test", None).expect("snap2");
        assert!(Arc::ptr_eq(&snap1, &snap2), "same revision must reuse Arc<BufferSnapshot>");
        pty.sessions.lock().unwrap().get_mut("cache-test").unwrap().revision = 8;
        let (_, snap3) = pty.snapshot("cache-test", None).expect("snap3");
        assert!(!Arc::ptr_eq(&snap1, &snap3), "bumped revision must refresh snapshot");
    }

    #[cfg(not(windows))]
    #[test]
    fn posix_shell_resolution_supports_android_override_and_system_bin_sh() {
        let candidates = ["/bin/zsh", "/bin/bash", "/bin/ash", "/bin/sh", "/system/bin/sh"];
        assert_eq!(
            resolve_posix_shell(
                Some("/data/data/com.termux/files/usr/bin/bash"),
                &candidates,
                |p| p == "/data/data/com.termux/files/usr/bin/bash" || p == "/system/bin/sh",
            ),
            "/data/data/com.termux/files/usr/bin/bash"
        );
        assert_eq!(
            resolve_posix_shell(None, &candidates, |p| p == "/system/bin/sh"),
            "/system/bin/sh"
        );
        assert_eq!(
            resolve_posix_shell(Some("/missing/shell"), &candidates, |p| p == "/system/bin/sh"),
            "/system/bin/sh"
        );
    }
}
