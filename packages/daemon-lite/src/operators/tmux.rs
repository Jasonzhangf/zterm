use crate::operators::pty::{BufferSnapshot, CompactIndexedLine, CursorState, SessionCatalogEntry};
use anyhow::{anyhow, Context, Result};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Command;
use std::sync::Mutex;
use std::time::{Duration, Instant};

#[derive(Debug, Clone)]
struct WidthLeaseHolder {
    cols: u16,
    heartbeat_at: Instant,
}

pub struct TmuxBackend {
    tmux_bin: String,
    tmux_tmpdir: Option<PathBuf>,
    revisions: Mutex<HashMap<String, (u64, [u8; 32])>>,
    mirrors: Mutex<HashMap<String, (String, BufferSnapshot)>>,
    width_leases: Mutex<HashMap<String, HashMap<String, WidthLeaseHolder>>>,
}

impl TmuxBackend {
    pub fn detect() -> Option<Self> {
        #[cfg(windows)]
        {
            return None;
        }
        #[cfg(not(windows))]
        {
            if let Ok(mode) = std::env::var("ZTERM_TERMINAL_BACKEND") {
                if mode.trim().eq_ignore_ascii_case("pty") {
                    return None;
                }
            }
            let candidates = [
                std::env::var("ZTERM_TMUX_BIN").ok(),
                Some("/opt/homebrew/bin/tmux".to_string()),
                Some("/usr/local/bin/tmux".to_string()),
                Some("/usr/bin/tmux".to_string()),
                Some("tmux".to_string()),
            ];
            let tmux_bin = candidates.into_iter().flatten().find(|bin| {
                !bin.trim().is_empty()
                    && Command::new(bin)
                        .arg("-V")
                        .output()
                        .map(|o| o.status.success())
                        .unwrap_or(false)
            })?;

            let tmux_tmpdir = std::env::var("TMUX_TMPDIR")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .map(PathBuf::from)
                .filter(|p| {
                    Command::new(&tmux_bin)
                        .env("TMUX_TMPDIR", p)
                        .args(["list-sessions", "-F", "#{session_name}"])
                        .output()
                        .map(|o| o.status.success())
                        .unwrap_or(false)
                })
                .or_else(|| {
                    dirs::home_dir().and_then(|h| {
                        let p = h.join(".tmux").join("run");
                        if p.is_dir() { Some(p) } else { None }
                    })
                })
                .or_else(|| {
                    std::env::var("TMUX_TMPDIR")
                        .ok()
                        .filter(|s| !s.trim().is_empty())
                        .map(PathBuf::from)
                });

            Some(Self {
                tmux_bin,
                tmux_tmpdir,
                revisions: Mutex::new(HashMap::new()),
                mirrors: Mutex::new(HashMap::new()),
                width_leases: Mutex::new(HashMap::new()),
            })
        }
    }

    fn cmd(&self) -> Command {
        let mut c = Command::new(&self.tmux_bin);
        if let Some(ref dir) = self.tmux_tmpdir {
            c.env("TMUX_TMPDIR", dir);
        }
        c
    }

    fn make_stable_id(server_pid: &str, session_id: &str, created_at: u64) -> String {
        let encoded = serde_json::json!({
            "backend": "tmux",
            "serverPid": server_pid,
            "sessionId": session_id,
            "createdAt": created_at,
        })
        .to_string();
        let escaped: String = url::form_urlencoded::byte_serialize(encoded.as_bytes()).collect();
        format!("tmux:v1:{escaped}")
    }

    pub fn list_sessions(&self) -> Vec<SessionCatalogEntry> {
        let output = match self
            .cmd()
            .args([
                "list-sessions",
                "-F",
                "#{session_name}|ZTERM|#{session_id}|ZTERM|#{session_created}|ZTERM|#{pane_current_path}|ZTERM|#{pid}",
            ])
            .output()
        {
            Ok(o) if o.status.success() => o,
            _ => return vec![],
        };
        let stdout = String::from_utf8_lossy(&output.stdout);
        let mut entries = Vec::new();
        for line in stdout.lines() {
            let parts: Vec<&str> = line.split("|ZTERM|").collect();
            if parts.len() < 5 {
                continue;
            }
            let name = parts[0].trim();
            if name.is_empty() || name == "zterm-daemon-keepalive" {
                continue;
            }
            let session_id = parts[1].trim();
            let created_at = parts[2].trim().parse::<u64>().unwrap_or(0);
            let cwd = parts[3].trim();
            let server_pid = parts[4].trim();
            entries.push(SessionCatalogEntry {
                name: name.to_string(),
                backend: "tmux".to_string(),
                stable_id: Self::make_stable_id(server_pid, session_id, created_at),
                cwd: if cwd.is_empty() {
                    "/".to_string()
                } else {
                    cwd.to_string()
                },
                ttl_ms: None,
                expires_at_ms: None,
            });
        }
        entries.sort_by(|a, b| a.name.cmp(&b.name));
        entries
    }

    pub fn find_by_stable_id(&self, stable_id: &str) -> Option<String> {
        self.list_sessions()
            .into_iter()
            .find(|s| s.stable_id == stable_id)
            .map(|s| s.name)
    }

    pub fn create_session(
        &self,
        name: &str,
        cols: u16,
        rows: u16,
        cwd: Option<&str>,
    ) -> Result<()> {
        if self.list_sessions().iter().any(|s| s.name == name) {
            return Ok(());
        }
        let mut cmd = self.cmd();
        cmd.args([
            "new-session",
            "-d",
            "-s",
            name,
            "-x",
            &cols.max(20).to_string(),
            "-y",
            &rows.max(4).to_string(),
        ]);
        if let Some(dir) = cwd.filter(|s| !s.trim().is_empty()) {
            cmd.args(["-c", dir]);
        }
        let out = cmd.output().context("failed to run tmux new-session")?;
        if !out.status.success() {
            let stderr = String::from_utf8_lossy(&out.stderr);
            if !stderr.contains("duplicate session") {
                return Err(anyhow!("tmux new-session failed: {}", stderr.trim()));
            }
        }
        Ok(())
    }

    pub fn rename_session(&self, name: &str, next_name: &str) -> Result<()> {
        let out = self
            .cmd()
            .args(["rename-session", "-t", &format!("={name}"), next_name])
            .output()
            .context("failed to run tmux rename-session")?;
        if !out.status.success() {
            return Err(anyhow!(
                "tmux rename-session failed: {}",
                String::from_utf8_lossy(&out.stderr).trim()
            ));
        }
        self.mirrors.lock().unwrap().remove(name);
        self.revisions.lock().unwrap().remove(name);
        Ok(())
    }

    pub fn kill_session(&self, name: &str) -> Result<()> {
        let out = self
            .cmd()
            .env("LC_ALL", "C")
            .args(["kill-session", "-t", &format!("={name}")])
            .output()
            .context("failed to run tmux kill-session")?;
        if !out.status.success() {
            let stderr = String::from_utf8_lossy(&out.stderr);
            let message = stderr.trim();
            let session_absent = message.starts_with("can't find session:")
                || message.starts_with("no server running")
                || (message.starts_with("error connecting to ")
                    && message.ends_with(" (No such file or directory)"));
            if !session_absent {
                return Err(anyhow!("tmux kill-session failed: {message}"));
            }
        }
        self.mirrors.lock().unwrap().remove(name);
        self.revisions.lock().unwrap().remove(name);
        Ok(())
    }

    pub fn write_input(&self, name: &str, data: &[u8]) -> Result<()> {
        if data.is_empty() {
            return Ok(());
        }
        for chunk in data.chunks(128) {
            let mut cmd = self.cmd();
            cmd.args(["send-keys", "-t", name, "-H"]);
            for byte in chunk {
                cmd.arg(format!("{byte:02x}"));
            }
            let out = cmd.output().context("failed to run tmux send-keys")?;
            if !out.status.success() {
                return Err(anyhow!(
                    "tmux send-keys failed: {}",
                    String::from_utf8_lossy(&out.stderr).trim()
                ));
            }
        }
        Ok(())
    }

    /// Adaptive-phone width lease owner: tracks holders, computes narrowest active cols,
    /// and executes `resize-window -x <cols>` only inside this owner.
    pub fn acquire_adaptive_width_lease(&self, session: &str, holder_id: &str, cols: u16) {
        let now = Instant::now();
        let min_cols = {
            let mut guard = self.width_leases.lock().unwrap();
            let map = guard.entry(session.to_string()).or_default();
            map.retain(|_, v| now.duration_since(v.heartbeat_at) < Duration::from_secs(60));
            map.insert(
                holder_id.to_string(),
                WidthLeaseHolder {
                    cols: cols.max(20),
                    heartbeat_at: now,
                },
            );
            map.values().map(|v| v.cols).min()
        };
        if let Some(target_cols) = min_cols {
            let _ = self
                .cmd()
                .args(["resize-window", "-t", session, "-x", &target_cols.to_string()])
                .output();
        }
    }

    pub fn release_adaptive_width_lease(&self, session: &str, holder_id: &str) {
        let now = Instant::now();
        let next_min = {
            let mut guard = self.width_leases.lock().unwrap();
            let Some(map) = guard.get_mut(session) else {
                return;
            };
            map.remove(holder_id);
            map.retain(|_, v| now.duration_since(v.heartbeat_at) < Duration::from_secs(60));
            let min = map.values().map(|v| v.cols).min();
            if map.is_empty() {
                guard.remove(session);
            }
            min
        };
        if let Some(target_cols) = next_min {
            let _ = self
                .cmd()
                .args(["resize-window", "-t", session, "-x", &target_cols.to_string()])
                .output();
        } else {
            let _ = self
                .cmd()
                .args(["set-window-option", "-t", session, "-u", "window-size"])
                .output();
        }
    }

    /// Read-path mirror access: returns the in-memory cached mirror snapshot in O(1)
    /// without spawning tmux subprocesses on the request path (read/write decoupling).
    /// Only falls back to a one-shot capture on cold cache miss or explicit `max_lines`
    /// detached snapshot preview (which does not overwrite the live mirror).
    pub fn snapshot(&self, name: &str, max_lines: Option<usize>) -> Option<(String, BufferSnapshot)> {
        if let Some(limit) = max_lines {
            return self.capture_from_tmux(name, limit, false);
        }
        if let Some(cached) = self.mirrors.lock().unwrap().get(name).cloned() {
            return Some(cached);
        }
        let captured = self.capture_from_tmux(name, 200, true)?;
        self.mirrors
            .lock()
            .unwrap()
            .insert(name.to_string(), captured.clone());
        Some(captured)
    }

    fn capture_from_tmux(
        &self,
        name: &str,
        max_lines: usize,
        update_revision: bool,
    ) -> Option<(String, BufferSnapshot)> {
        let meta_out = self
            .cmd()
            .args([
                "display-message",
                "-p",
                "-t",
                name,
                "#{pid}|ZTERM|#{session_id}|ZTERM|#{session_created}|ZTERM|#{pane_width}|ZTERM|#{pane_height}|ZTERM|#{cursor_x}|ZTERM|#{cursor_y}|ZTERM|#{cursor_flag}|ZTERM|#{history_size}",
            ])
            .output()
            .ok()?;
        if !meta_out.status.success() {
            return None;
        }
        let meta_str = String::from_utf8_lossy(&meta_out.stdout);
        let parts: Vec<&str> = meta_str.trim().split("|ZTERM|").collect();
        if parts.len() < 9 || parts[1].trim().is_empty() {
            return None;
        }
        let server_pid = parts[0].trim();
        let session_id = parts[1].trim();
        let created_at = parts[2].trim().parse::<u64>().unwrap_or(0);
        let stable_id = Self::make_stable_id(server_pid, session_id, created_at);
        let cols = parts[3].parse::<u16>().unwrap_or(80).max(20);
        let rows = parts[4].parse::<u16>().unwrap_or(24).max(4);
        let cur_col = parts[5].parse::<u16>().unwrap_or(0);
        let cur_row = parts[6].parse::<u16>().unwrap_or(0);
        let cursor_visible = parts[7].trim() != "0";
        let history_size = parts[8].parse::<usize>().unwrap_or(0);

        let scrollback_want = max_lines.min(1000);
        let start_arg = format!("-{scrollback_want}");
        let cap_out = self
            .cmd()
            .args(["capture-pane", "-p", "-J", "-t", name, "-S", &start_arg])
            .output()
            .ok()?;
        if !cap_out.status.success() {
            return None;
        }

        let revision = if update_revision {
            let mut hasher = Sha256::new();
            hasher.update(&cap_out.stdout);
            hasher.update(meta_str.as_bytes());
            let digest: [u8; 32] = hasher.finalize().into();

            let mut rev_map = self.revisions.lock().unwrap();
            let rec = rev_map.entry(name.to_string()).or_insert((1, digest));
            if rec.1 != digest {
                rec.0 = rec.0.saturating_add(1);
                rec.1 = digest;
            }
            rec.0
        } else {
            self.revisions
                .lock()
                .unwrap()
                .get(name)
                .map(|(r, _)| *r)
                .unwrap_or(1)
        };

        let raw_text = String::from_utf8_lossy(&cap_out.stdout);
        let all_lines: Vec<&str> = raw_text.lines().collect();
        let total_captured = all_lines.len().max(rows as usize);
        let total_available = history_size + rows as usize;
        let base_index = total_available.saturating_sub(total_captured);

        let mut lines = Vec::with_capacity(all_lines.len());
        for (idx, line) in all_lines.iter().enumerate() {
            lines.push(CompactIndexedLine {
                i: base_index + idx,
                t: line.trim_end().to_string(),
                s: vec![],
            });
        }
        let end_index = base_index + lines.len();

        let snap = BufferSnapshot {
            revision,
            start_index: base_index,
            end_index,
            available_start_index: base_index,
            available_end_index: end_index,
            cols,
            rows,
            cursor_keys_app: false,
            cursor: CursorState {
                row_index: cur_row,
                col: cur_col,
                visible: cursor_visible,
            },
            lines,
        };
        Some((stable_id, snap))
    }

    pub fn poll_changed_session(&self, name: &str) -> Option<u64> {
        let prev = self.revisions.lock().unwrap().get(name).map(|(r, _)| *r);
        let Some((stable_id, snap)) = self.capture_from_tmux(name, 200, true) else {
            self.mirrors.lock().unwrap().remove(name);
            return None;
        };
        let rev = snap.revision;
        self.mirrors
            .lock()
            .unwrap()
            .insert(name.to_string(), (stable_id, snap));
        if prev != Some(rev) {
            Some(rev)
        } else {
            None
        }
    }
}
