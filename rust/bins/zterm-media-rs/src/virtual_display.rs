use zterm_capture_vt::VirtualDisplay;

fn placement_state_path() -> Option<std::path::PathBuf> {
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))?;
    Some(
        std::path::PathBuf::from(home)
            .join(".zterm")
            .join("virtual-display-placement.json"),
    )
}

fn persist_placement_state(
    pid: i32,
    window_id: u32,
    orig_bounds: (f64, f64, f64, f64),
    was_minimized: bool,
) {
    let Some(path) = placement_state_path() else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let payload = serde_json::json!({
        "pid": pid,
        "windowId": window_id,
        "origBounds": [orig_bounds.0, orig_bounds.1, orig_bounds.2, orig_bounds.3],
        "wasMinimized": was_minimized,
    });
    let _ = std::fs::write(path, payload.to_string());
}

fn clear_persisted_placement_state() {
    if let Some(path) = placement_state_path() {
        let _ = std::fs::remove_file(path);
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct VirtualDisplayRestoreFacts {
    has_orig_bounds: bool,
    was_minimized: bool,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
struct VirtualDisplayRestoreAction {
    restore_orig_bounds: bool,
    minimize_after_restore: bool,
}

fn pinned_apps_path() -> Option<std::path::PathBuf> {
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))?;
    Some(
        std::path::PathBuf::from(home)
            .join(".zterm")
            .join("virtual-display-pinned-apps.json"),
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct PinnedVirtualApp {
    pid: i32,
    window_id: u32,
}

fn load_pinned_apps_at(path: &std::path::Path) -> Vec<PinnedVirtualApp> {
    let Ok(raw) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<PinnedVirtualApp>>(&raw).unwrap_or_default()
}

fn save_pinned_apps_at(path: &std::path::Path, entries: &[PinnedVirtualApp]) {
    if entries.is_empty() {
        let _ = std::fs::remove_file(path);
        return;
    }
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string_pretty(entries) {
        let _ = std::fs::write(path, json);
    }
}

fn pin_app_to_virtual_display_at(path: &std::path::Path, pid: i32, window_id: u32) {
    if pid <= 0 || window_id == 0 {
        return;
    }
    let mut entries = load_pinned_apps_at(path);
    entries.retain(|entry| entry.window_id != window_id);
    entries.push(PinnedVirtualApp { pid, window_id });
    save_pinned_apps_at(path, &entries);
}

fn unpin_app_from_virtual_display_at(path: &std::path::Path, window_id: u32) {
    if window_id == 0 {
        return;
    }
    let mut entries = load_pinned_apps_at(path);
    let prev_len = entries.len();
    entries.retain(|entry| entry.window_id != window_id);
    if entries.len() != prev_len {
        save_pinned_apps_at(path, &entries);
    }
}

fn pin_app_to_virtual_display(pid: i32, window_id: u32) {
    if let Some(path) = pinned_apps_path() {
        pin_app_to_virtual_display_at(&path, pid, window_id);
    }
}

fn unpin_app_from_virtual_display(window_id: u32) {
    if let Some(path) = pinned_apps_path() {
        unpin_app_from_virtual_display_at(&path, window_id);
    }
}

pub(crate) fn restore_pinned_apps_to_virtual_display(
    bounds: (f64, f64, f64, f64),
) -> Vec<VirtualDisplayAppPlacementGuard> {
    let Some(path) = pinned_apps_path() else {
        return Vec::new();
    };
    let entries = load_pinned_apps_at(&path);
    if entries.is_empty() {
        return Vec::new();
    }
    let mut guards = Vec::new();
    let mut live_entries = Vec::new();
    for entry in entries {
        if let Ok(guard) = place_app_on_virtual_display(entry.pid, entry.window_id, bounds) {
            live_entries.push(entry);
            guards.push(guard);
        }
    }
    if live_entries.len() != load_pinned_apps_at(&path).len() {
        save_pinned_apps_at(&path, &live_entries);
    }
    guards
}

// @table:decisions object=VirtualDisplayRestore module=virtual_display
const VIRTUAL_DISPLAY_RESTORE_RULES: &[(VirtualDisplayRestoreFacts, VirtualDisplayRestoreAction)] = &[
    (
        VirtualDisplayRestoreFacts {
            has_orig_bounds: true,
            was_minimized: false,
        },
        VirtualDisplayRestoreAction {
            restore_orig_bounds: false,
            minimize_after_restore: true,
        },
    ),
    (
        VirtualDisplayRestoreFacts {
            has_orig_bounds: true,
            was_minimized: true,
        },
        VirtualDisplayRestoreAction {
            restore_orig_bounds: false,
            minimize_after_restore: true,
        },
    ),
    (
        VirtualDisplayRestoreFacts {
            has_orig_bounds: false,
            was_minimized: false,
        },
        VirtualDisplayRestoreAction {
            restore_orig_bounds: false,
            minimize_after_restore: true,
        },
    ),
    (
        VirtualDisplayRestoreFacts {
            has_orig_bounds: false,
            was_minimized: true,
        },
        VirtualDisplayRestoreAction {
            restore_orig_bounds: false,
            minimize_after_restore: true,
        },
    ),
];

fn resolve_virtual_display_restore(
    has_orig_bounds: bool,
    was_minimized: bool,
) -> VirtualDisplayRestoreAction {
    let facts = VirtualDisplayRestoreFacts {
        has_orig_bounds,
        was_minimized,
    };
    appsdk_table_engine::find_rule(VIRTUAL_DISPLAY_RESTORE_RULES, |row| row.0 == facts)
        .ok()
        .flatten()
        .map(|row| row.1)
        .unwrap_or(VirtualDisplayRestoreAction {
            restore_orig_bounds: false,
            minimize_after_restore: true,
        })
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn restore_window_bounds(
    pid: i32,
    window_id: u32,
    orig_bounds: (f64, f64, f64, f64),
    was_minimized: bool,
) {
    let has_orig_bounds = orig_bounds.2 >= 64.0 && orig_bounds.3 >= 64.0;
    let action = resolve_virtual_display_restore(has_orig_bounds, was_minimized);
    if action.restore_orig_bounds {
        let _ = zterm_input::set_window_bounds_for_window(
            pid,
            window_id,
            orig_bounds.0,
            orig_bounds.1,
            orig_bounds.2,
            orig_bounds.3,
        );
        // Let WindowServer / DWM settle the original display frame before
        // minimizing so un-minimizing later reopens on the original screen.
        std::thread::sleep(std::time::Duration::from_millis(60));
    }
    if action.minimize_after_restore {
        let _ = zterm_input::set_window_minimized(pid, window_id, true);
    }
}

pub(crate) fn recover_orphaned_virtual_display_state(virtual_display_active: bool) {
    if virtual_display_active {
        return;
    }
    if let Some(path) = placement_state_path() {
        if let Ok(raw) = std::fs::read_to_string(&path) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) {
                let pid = v["pid"].as_i64().unwrap_or(0) as i32;
                let window_id = v["windowId"].as_u64().unwrap_or(0) as u32;
                let b = v["origBounds"].as_array();
                #[cfg_attr(not(any(target_os = "macos", target_os = "windows")), allow(unused_variables))]
                let was_min = v["wasMinimized"].as_bool().unwrap_or(false);
                if pid > 0 && window_id > 0 {
                    if let Some(arr) = b.filter(|a| a.len() == 4) {
                        #[cfg_attr(not(any(target_os = "macos", target_os = "windows")), allow(unused_variables))]
                        if let (Some(x), Some(y), Some(w), Some(h)) = (
                            arr[0].as_f64(),
                            arr[1].as_f64(),
                            arr[2].as_f64(),
                            arr[3].as_f64(),
                        ) {
                            #[cfg(any(target_os = "macos", target_os = "windows"))]
                            restore_window_bounds(pid, window_id, (x, y, w, h), was_min);
                        }
                    }
                }
            }
        }
        let _ = std::fs::remove_file(path);
    }

    let _ = zterm_capture_vt::virtual_display::detach_idle_virtual_displays_if_physical_exists();
    #[cfg(target_os = "windows")]
    let _ = zterm_capture_vt::virtual_display::ensure_primary_4k_virtual_display();

    #[cfg(target_os = "windows")]
    {
        let displays = zterm_capture_vt::list_attached_display_bounds();
        let Some(primary) = zterm_capture_vt::capture_display_bounds(1) else {
            return;
        };
        if let Ok(wins) = zterm_input::list_visible_app_windows(120.0) {
            for (pid, wid) in wins {
                let Some((wx, wy, ww, wh)) = zterm_input::get_window_bounds(wid) else {
                    continue;
                };
                let cx = wx + ww * 0.5;
                let cy = wy + wh * 0.5;
                let on_attached = displays.iter().any(|d| {
                    cx >= d.x && cx < d.x + d.width && cy >= d.y && cy < d.y + d.height
                });
                if !on_attached {
                    let target_w = ww.min((primary.2 - 160.0).max(320.0)).max(320.0);
                    let target_h = wh.min((primary.3 - 160.0).max(240.0)).max(240.0);
                    let target_x = primary.0 + 80.0;
                    let target_y = primary.1 + 80.0;
                    let _ = zterm_input::set_window_bounds_for_window(
                        pid, wid, target_x, target_y, target_w, target_h,
                    );
                }
            }
        }
    }
}

pub(crate) fn is_available() -> bool {
    zterm_capture_vt::virtual_display::is_available()
}

struct VirtualDisplayInner {
    display: VirtualDisplay,
    display_id: u32,
    bounds: (f64, f64, f64, f64),
    pixel_size: (u32, u32),
}

struct X11DisplayScopeGuard;

#[cfg(target_os = "linux")]
impl Drop for X11DisplayScopeGuard {
    fn drop(&mut self) {
        zterm_input::set_active_x11_display(None);
    }
}

pub(crate) struct VirtualDisplayLease {
    // Field order matters: minimize/restore tracked app windows BEFORE dropping VirtualDisplay!
    app_placements: std::sync::Mutex<Vec<VirtualDisplayAppPlacementGuard>>,
    inner: std::sync::Mutex<VirtualDisplayInner>,
    _x11_guard: X11DisplayScopeGuard,
}

impl VirtualDisplayLease {
    pub(crate) fn display_id(&self) -> u32 {
        self.inner.lock().map(|g| g.display_id).unwrap_or(0)
    }

    pub(crate) fn bounds(&self) -> (f64, f64, f64, f64) {
        self.inner.lock().map(|g| g.bounds).unwrap_or((0.0, 0.0, 1280.0, 800.0))
    }

    pub(crate) fn pixel_size(&self) -> (u32, u32) {
        self.inner.lock().map(|g| g.pixel_size).unwrap_or((1280, 800))
    }

    pub(crate) fn first_app_target(&self) -> Option<(i32, u32)> {
        self.app_placements
            .lock()
            .ok()
            .and_then(|g| g.first().map(|p| (p.pid(), p.window_id())))
    }

    pub(crate) fn add_app_placement(&self, guard: VirtualDisplayAppPlacementGuard) {
        let Ok(mut list) = self.app_placements.lock() else {
            std::mem::forget(guard);
            return;
        };
        if list
            .iter()
            .any(|g| g.pid() == guard.pid() && g.window_id() == guard.window_id())
        {
            std::mem::forget(guard);
            return;
        }
        list.push(guard);
    }

    pub(crate) fn extend_app_placements(&self, guards: Vec<VirtualDisplayAppPlacementGuard>) {
        for guard in guards {
            self.add_app_placement(guard);
        }
    }

    pub(crate) fn swap_resolution(
        &self,
        width: u32,
        height: u32,
    ) -> Result<Option<(u32, (f64, f64, f64, f64), Option<VirtualDisplay>)>, &'static str> {
        let cur = self.pixel_size();
        if cur.0.abs_diff(width) <= 2 && cur.1.abs_diff(height) <= 2 {
            return Ok(None);
        }
        #[cfg(target_os = "windows")]
        {
            let mut inner = self
                .inner
                .lock()
                .map_err(|_| "虚拟屏状态锁定失败。")?;
            let Some((new_id, b)) = inner.display.resize_in_place(width, height, 60) else {
                return Err("无法原地修改 Windows 虚拟屏分辨率。");
            };
            let new_bounds = (b.x, b.y, b.width, b.height);
            let actual_size = (b.width.round().max(320.0) as u32, b.height.round().max(240.0) as u32);
            inner.display_id = new_id;
            inner.bounds = new_bounds;
            inner.pixel_size = actual_size;
            drop(inner);

            let tracked: Vec<(i32, u32)> = self
                .app_placements
                .lock()
                .map(|list| list.iter().map(|g| (g.pid(), g.window_id())).collect())
                .unwrap_or_default();
            for (pid, wid) in tracked {
                let _ = zterm_input::set_window_bounds_for_window(
                    pid,
                    wid,
                    new_bounds.0,
                    new_bounds.1,
                    new_bounds.2,
                    new_bounds.3,
                );
            }
            return Ok(Some((new_id, new_bounds, None)));
        }
        #[cfg(not(target_os = "windows"))]
        {
            let next = create(width, height)?;
            let next_inner = next
                .inner
                .into_inner()
                .map_err(|_| "虚拟屏内部状态锁定失败。")?;
            let new_id = next_inner.display_id;
            let new_bounds = next_inner.bounds;

            let tracked: Vec<(i32, u32)> = self
                .app_placements
                .lock()
                .map(|list| list.iter().map(|g| (g.pid(), g.window_id())).collect())
                .unwrap_or_default();
            for (pid, wid) in tracked {
                #[cfg(target_os = "macos")]
                {
                    let _ = zterm_input::set_window_bounds_for_window(
                        pid,
                        wid,
                        new_bounds.0,
                        new_bounds.1,
                        new_bounds.2,
                        new_bounds.3,
                    );
                }
                #[cfg(not(target_os = "macos"))]
                let _ = (pid, wid);
            }

            let mut inner = self
                .inner
                .lock()
                .map_err(|_| "虚拟屏状态锁定失败。")?;
            let old_display = std::mem::replace(&mut inner.display, next_inner.display);
            inner.display_id = next_inner.display_id;
            inner.bounds = next_inner.bounds;
            inner.pixel_size = next_inner.pixel_size;
            Ok(Some((new_id, new_bounds, Some(old_display))))
        }
    }
}



pub(crate) struct VirtualDisplayAppPlacementGuard {
    pid: i32,
    window_id: u32,
    orig_bounds: (f64, f64, f64, f64),
    was_minimized: bool,
}

impl VirtualDisplayAppPlacementGuard {
    pub(crate) fn pid(&self) -> i32 {
        self.pid
    }

    pub(crate) fn window_id(&self) -> u32 {
        self.window_id
    }
}

impl Drop for VirtualDisplayAppPlacementGuard {
    fn drop(&mut self) {
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        restore_window_bounds(self.pid, self.window_id, self.orig_bounds, self.was_minimized);
        clear_persisted_placement_state();
    }
}

pub(crate) fn place_app_on_virtual_display(
    pid: i32,
    window_id: u32,
    bounds: (f64, f64, f64, f64),
) -> Result<VirtualDisplayAppPlacementGuard, &'static str> {
    if pid <= 0 || window_id == 0 || bounds.2 < 320.0 || bounds.3 < 240.0 {
        return Err("虚拟适配屏目标窗口或显示边界无效。");
    }
    let was_minimized = {
        #[cfg(target_os = "windows")]
        {
            zterm_input::is_window_minimized(window_id)
        }
        #[cfg(target_os = "macos")]
        {
            zterm_input::get_window_bounds(window_id).is_none()
        }
        #[cfg(not(any(target_os = "windows", target_os = "macos")))]
        {
            false
        }
    };
    if was_minimized {
        let _ = zterm_input::set_window_minimized(pid, window_id, false);
        for _ in 0..15 {
            std::thread::sleep(std::time::Duration::from_millis(20));
            if zterm_input::get_window_bounds(window_id).is_some() {
                break;
            }
        }
    }
    let orig_bounds = zterm_input::get_window_bounds(window_id)
        .ok_or("无法读取被适配应用的当前窗口位置。")?;
    let moved = {
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        {
            zterm_input::set_window_bounds_for_window(
                pid, window_id, bounds.0, bounds.1, bounds.2, bounds.3,
            )
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            let _ = orig_bounds;
            false
        }
    };
    if !moved {
        return Err("无法将应用窗口调整并移动到虚拟适配屏。");
    }
    persist_placement_state(pid, window_id, orig_bounds, was_minimized);
    pin_app_to_virtual_display(pid, window_id);
    if crate::ontology::decide_host_os_focus(
        crate::ontology::HostOsFocusTrigger::VirtualDisplayPlacement,
    ) == crate::ontology::HostOsFocusDecision::FocusInteractedWindow
    {
        let _ = zterm_input::focus_specific_window(pid, window_id);
    }
    Ok(VirtualDisplayAppPlacementGuard {
        pid,
        window_id,
        orig_bounds,
        was_minimized,
    })
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct MoveAppToDisplayFacts {
    is_virtual_display: bool,
    requested_fullscreen: bool,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) struct MoveAppToDisplayAction {
    pub(crate) fill_display: bool,
    pub(crate) track_virtual_restore: bool,
}

// @table:decisions object=VirtualDisplay module=virtual_display
const MOVE_APP_TO_DISPLAY_RULES: &[(MoveAppToDisplayFacts, MoveAppToDisplayAction)] = &[
    (
        MoveAppToDisplayFacts {
            is_virtual_display: true,
            requested_fullscreen: true,
        },
        MoveAppToDisplayAction {
            fill_display: true,
            track_virtual_restore: true,
        },
    ),
    (
        MoveAppToDisplayFacts {
            is_virtual_display: true,
            requested_fullscreen: false,
        },
        MoveAppToDisplayAction {
            fill_display: false,
            track_virtual_restore: true,
        },
    ),
    (
        MoveAppToDisplayFacts {
            is_virtual_display: false,
            requested_fullscreen: true,
        },
        MoveAppToDisplayAction {
            fill_display: true,
            track_virtual_restore: false,
        },
    ),
    (
        MoveAppToDisplayFacts {
            is_virtual_display: false,
            requested_fullscreen: false,
        },
        MoveAppToDisplayAction {
            fill_display: false,
            track_virtual_restore: false,
        },
    ),
];

pub(crate) fn resolve_move_app_to_display(
    is_virtual_display: bool,
    requested_fullscreen: bool,
) -> MoveAppToDisplayAction {
    let facts = MoveAppToDisplayFacts {
        is_virtual_display,
        requested_fullscreen,
    };
    appsdk_table_engine::find_rule(MOVE_APP_TO_DISPLAY_RULES, |row| row.0 == facts)
        .ok()
        .flatten()
        .map(|row| row.1)
        .unwrap_or(MoveAppToDisplayAction {
            fill_display: requested_fullscreen,
            track_virtual_restore: is_virtual_display,
        })
}

pub(crate) fn compute_move_target_rect(
    display_bounds: (f64, f64, f64, f64),
    orig_bounds: (f64, f64, f64, f64),
    fill_display: bool,
) -> (f64, f64, f64, f64) {
    if fill_display {
        return display_bounds;
    }
    let width = orig_bounds.2.min(display_bounds.2).max(320.0);
    let height = orig_bounds.3.min(display_bounds.3).max(240.0);
    let x = display_bounds.0 + ((display_bounds.2 - width) * 0.5).max(0.0);
    let y = display_bounds.1 + ((display_bounds.3 - height) * 0.5).max(0.0);
    (x, y, width, height)
}

pub(crate) fn move_app_to_display_bounds(
    pid: i32,
    window_id: u32,
    display_bounds: (f64, f64, f64, f64),
    is_virtual_display: bool,
    requested_fullscreen: bool,
) -> Result<Option<VirtualDisplayAppPlacementGuard>, &'static str> {
    if pid <= 0 || window_id == 0 || display_bounds.2 < 320.0 || display_bounds.3 < 240.0 {
        return Err("目标应用窗口或屏幕边界无效。");
    }
    let was_minimized = {
        #[cfg(target_os = "windows")]
        {
            zterm_input::is_window_minimized(window_id)
        }
        #[cfg(target_os = "macos")]
        {
            zterm_input::get_window_bounds(window_id).is_none()
        }
        #[cfg(not(any(target_os = "windows", target_os = "macos")))]
        {
            false
        }
    };
    if was_minimized {
        let _ = zterm_input::set_window_minimized(pid, window_id, false);
        for _ in 0..15 {
            std::thread::sleep(std::time::Duration::from_millis(20));
            if zterm_input::get_window_bounds(window_id).is_some() {
                break;
            }
        }
    }
    let orig_bounds = zterm_input::get_window_bounds(window_id).unwrap_or((
        display_bounds.0,
        display_bounds.1,
        (display_bounds.2 * 0.75).max(320.0),
        (display_bounds.3 * 0.75).max(240.0),
    ));
    let action = resolve_move_app_to_display(is_virtual_display, requested_fullscreen);
    let (tx, ty, tw, th) =
        compute_move_target_rect(display_bounds, orig_bounds, action.fill_display);
    let moved = {
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        {
            zterm_input::set_window_bounds_for_window(pid, window_id, tx, ty, tw, th)
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            let _ = (tx, ty, tw, th);
            false
        }
    };
    if !moved {
        return Err("无法将应用窗口移动到当前屏幕。");
    }
    if crate::ontology::decide_host_os_focus(
        crate::ontology::HostOsFocusTrigger::VirtualDisplayPlacement,
    ) == crate::ontology::HostOsFocusDecision::FocusInteractedWindow
    {
        let _ = zterm_input::focus_specific_window(pid, window_id);
    }
    if action.track_virtual_restore {
        persist_placement_state(pid, window_id, orig_bounds, was_minimized);
        pin_app_to_virtual_display(pid, window_id);
        return Ok(Some(VirtualDisplayAppPlacementGuard {
            pid,
            window_id,
            orig_bounds,
            was_minimized,
        }));
    }
    unpin_app_from_virtual_display(window_id);
    Ok(None)
}

#[derive(Default)]
pub(crate) struct SharedVirtualDisplayManager {
    active: std::sync::Mutex<Option<std::sync::Weak<VirtualDisplayLease>>>,
    create_gate: tokio::sync::Mutex<()>,
}

impl SharedVirtualDisplayManager {
    pub(crate) fn current(&self) -> Option<std::sync::Arc<VirtualDisplayLease>> {
        self.active.lock().ok()?.as_ref()?.upgrade()
    }

    pub(crate) fn try_reuse_or_register_with<F>(
        &self,
        factory: F,
    ) -> Result<(std::sync::Arc<VirtualDisplayLease>, bool), &'static str>
    where
        F: FnOnce() -> Result<VirtualDisplayLease, &'static str>,
    {
        if let Some(existing) = self.current() {
            return Ok((existing, true));
        }
        let lease = std::sync::Arc::new(factory()?);
        if let Ok(mut guard) = self.active.lock() {
            if let Some(existing) = guard.as_ref().and_then(std::sync::Weak::upgrade) {
                return Ok((existing, true));
            }
            *guard = Some(std::sync::Arc::downgrade(&lease));
        }
        Ok((lease, false))
    }

    pub(crate) async fn acquire_or_create(
        &self,
        width: u32,
        height: u32,
    ) -> Result<(std::sync::Arc<VirtualDisplayLease>, bool), &'static str> {
        if let Some(existing) = self.current() {
            return Ok((existing, true));
        }
        let _gate = self.create_gate.lock().await;
        if let Some(existing) = self.current() {
            return Ok((existing, true));
        }
        let created = tokio::task::spawn_blocking(move || create(width, height))
            .await
            .map_err(|_| "扩展屏创建任务中断。")??;
        let lease = std::sync::Arc::new(created);
        if let Ok(mut guard) = self.active.lock() {
            *guard = Some(std::sync::Arc::downgrade(&lease));
        }
        Ok((lease, false))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct VirtualDisplaySubscriberRankFacts {
    pub is_focused: bool,
    pub video_paused: bool,
    pub is_lan_direct: bool,
}

#[derive(Debug, Clone, Copy)]
struct VirtualDisplaySubscriberRankRule {
    when: fn(&VirtualDisplaySubscriberRankFacts) -> bool,
    priority_tier: u8,
}

// (is_focused, !video_paused, is_lan_direct) -> virtual display resolution priority tier (lower wins)
// @table:decisions object=VirtualDisplay module=virtual_display
const VIRTUAL_DISPLAY_RESIZE_POLICY_RULES: &[VirtualDisplaySubscriberRankRule] = &[
    VirtualDisplaySubscriberRankRule {
        when: |f| f.is_focused && !f.video_paused && f.is_lan_direct,
        priority_tier: 0,
    },
    VirtualDisplaySubscriberRankRule {
        when: |f| f.is_focused && !f.video_paused && !f.is_lan_direct,
        priority_tier: 1,
    },
    VirtualDisplaySubscriberRankRule {
        when: |f| !f.is_focused && !f.video_paused && f.is_lan_direct,
        priority_tier: 2,
    },
    VirtualDisplaySubscriberRankRule {
        when: |f| !f.is_focused && !f.video_paused && !f.is_lan_direct,
        priority_tier: 3,
    },
    VirtualDisplaySubscriberRankRule {
        when: |_| true,
        priority_tier: 4,
    },
];

pub(crate) fn rank_virtual_display_subscriber(facts: VirtualDisplaySubscriberRankFacts) -> u8 {
    appsdk_table_engine::decide(
        VIRTUAL_DISPLAY_RESIZE_POLICY_RULES,
        appsdk_table_engine::Mode::Ordered,
        |row| (row.when)(&facts),
        |row| Ok(row.priority_tier),
    )
    .expect("complete virtual display resize policy rules")[0]
}

pub(crate) fn select_virtual_display_target_size(
    candidates: &[(u32, u32, VirtualDisplaySubscriberRankFacts, u64)],
) -> Option<(u32, u32)> {
    candidates
        .iter()
        .filter(|(w, h, _, _)| valid_virtual_display_size(*w, *h))
        .min_by(|a, b| {
            let rank_a = rank_virtual_display_subscriber(a.2);
            let rank_b = rank_virtual_display_subscriber(b.2);
            rank_a.cmp(&rank_b).then_with(|| b.3.cmp(&a.3))
        })
        .map(|(w, h, _, _)| (*w, *h))
}

pub(crate) async fn reconcile_virtual_display_size(state: &std::sync::Arc<crate::encoder_pool::AppState>) {
    let Some(lease) = state.virtual_display_manager.current() else {
        return;
    };
    let _resize_guard = state.virtual_display_resize_gate.lock().await;
    let candidates: Vec<(u32, u32, VirtualDisplaySubscriberRankFacts, u64)> = {
        let guard = state.active_streams.lock().await;
        guard
            .values()
            .filter(|s| s._virtual_display.is_some())
            .filter_map(|s| {
                let (w, h) = s.requested_virtual_size?;
                Some((
                    w,
                    h,
                    VirtualDisplaySubscriberRankFacts {
                        is_focused: s.is_focused,
                        video_paused: s.video_paused,
                        is_lan_direct: s.network_tier == crate::encoder_pool::SubscriberNetworkTier::LanDirect,
                    },
                    s.last_active_ms,
                ))
            })
            .collect()
    };
    let Some((target_w, target_h)) = select_virtual_display_target_size(&candidates) else {
        return;
    };
    let cur = lease.pixel_size();
    if cur.0.abs_diff(target_w) <= 2 && cur.1.abs_diff(target_h) <= 2 {
        return;
    }
    let lease_for_swap = std::sync::Arc::clone(&lease);
    let swapped = tokio::task::spawn_blocking(move || lease_for_swap.swap_resolution(target_w, target_h))
        .await
        .ok()
        .and_then(Result::ok)
        .flatten();
    let Some((new_id, new_bounds, old_display)) = swapped else {
        return;
    };
    {
        let mut guard = state.active_streams.lock().await;
        for active in guard.values_mut() {
            if active._virtual_display.is_some() {
                active.display_bounds = Some(new_bounds);
                active.canvas_width = target_w;
                active.canvas_height = target_h;
            }
        }
    }
    let encoders_to_switch: Vec<_> = {
        let encoders = state.shared_encoders.lock().await;
        encoders
            .iter()
            .filter(|(k, _)| k.target_pid == crate::encoder_pool::VIRTUAL_DISPLAY_ENCODER_PID)
            .map(|(_, c)| std::sync::Arc::clone(c))
            .collect()
    };
    for cap in encoders_to_switch {
        cap.switch_display(new_id, target_w, target_h);
    }
    if let Ok(mut cache) = state.targets_cache.lock() {
        *cache = None;
    }
    tracing::info!(
        new_display_id = new_id,
        width = target_w,
        height = target_h,
        "hot-switched shared virtual display resolution to match active subscriber focus"
    );
    tokio::spawn(async move {
        if let Some(old_display) = old_display {
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
            let _ = tokio::task::spawn_blocking(move || drop(old_display)).await;
        }
    });
}

pub(crate) fn valid_virtual_display_size(width: u32, height: u32) -> bool {
    use zterm_core::workspace_display::{display_size, SizePlan};
    display_size(f64::from(width), f64::from(height)) == Ok(SizePlan::Allow)
}

pub(crate) fn parse_virtual_display_id(window_id: &str) -> Option<(u32, u32)> {
    let dims = window_id.strip_prefix("display:virtual:")?;
    let (width, height) = dims.split_once('x')?;
    if height.contains('x') {
        return None;
    }
    let size = (width.parse().ok()?, height.parse().ok()?);
    valid_virtual_display_size(size.0, size.1).then_some(size)
}

pub(crate) fn default_target() -> serde_json::Value {
    serde_json::json!({
        "kind": "display",
        "pid": 0,
        "appBundleId": "com.zterm.virtual-display",
        "windowId": "display:virtual:600x800",
        "title": "触控扩展屏",
        "frame": { "x": 0.0, "y": 0.0, "width": 600.0, "height": 800.0 },
        "displayBoundsTopLeftPx": { "x": 0.0, "y": 0.0, "width": 600.0, "height": 800.0 }
    })
}

pub(crate) fn create(width: u32, height: u32) -> Result<VirtualDisplayLease, &'static str> {
    if !valid_virtual_display_size(width, height) {
        return Err("虚拟显示分辨率无效；宽高必须为 320..4096 的偶数且像素数不超过 8388608。");
    }
    #[cfg(target_os = "windows")]
    {
        let display = VirtualDisplay::create(width, height, 110.0, false, 60)
            .ok_or("主机无法连接或创建虚拟扩展屏。")?;
        let id = display.display_id();
        let bounds = zterm_capture_vt::capture_display_bounds(id)
            .or_else(|| display.bounds().map(|b| (b.x, b.y, b.width, b.height)))
            .ok_or("主机已连接虚拟屏，但无法读取其真实显示边界。")?;
        if id == 0 || bounds.2 < 320.0 || bounds.3 < 240.0 {
            return Err("虚拟扩展屏返回了无效 displayId 或边界。");
        }
        let actual_size = (
            bounds.2.round().max(320.0) as u32,
            bounds.3.round().max(240.0) as u32,
        );
        Ok(VirtualDisplayLease {
            app_placements: std::sync::Mutex::new(Vec::new()),
            inner: std::sync::Mutex::new(VirtualDisplayInner {
                display,
                display_id: id,
                bounds,
                pixel_size: actual_size,
            }),
            _x11_guard: X11DisplayScopeGuard,
        })
    }
    #[cfg(target_os = "macos")]
    {
        let display = VirtualDisplay::create(width, height, 110.0, false, 60)
            .ok_or("主机无法创建虚拟扩展屏。")?;
        let id = display.display_id();
        let bounds = zterm_capture_vt::capture_display_bounds(id)
            .ok_or("主机已创建虚拟屏，但无法读取其真实显示边界。")?;
        if id == 0 || (bounds.2 - f64::from(width)).abs() > 2.0 || (bounds.3 - f64::from(height)).abs() > 2.0 {
            return Err("虚拟扩展屏返回了无效 displayId 或边界。");
        }
        Ok(VirtualDisplayLease {
            app_placements: std::sync::Mutex::new(Vec::new()),
            inner: std::sync::Mutex::new(VirtualDisplayInner {
                display,
                display_id: id,
                bounds,
                pixel_size: (width, height),
            }),
            _x11_guard: X11DisplayScopeGuard,
        })
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let display = VirtualDisplay::create(width, height, 220.0, true, 60)
            .ok_or("主机无法创建 Linux 虚拟扩展屏 (Xvfb)。")?;
        let id = display.display_id();
        let bounds = (0.0, 0.0, f64::from(width), f64::from(height));
        #[cfg(target_os = "linux")]
        zterm_input::set_active_x11_display(Some(format!(":{id}")));
        Ok(VirtualDisplayLease {
            app_placements: std::sync::Mutex::new(Vec::new()),
            inner: std::sync::Mutex::new(VirtualDisplayInner {
                display,
                display_id: id,
                bounds,
                pixel_size: (width, height),
            }),
            _x11_guard: X11DisplayScopeGuard,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn virtual_display_admission_rows() {
        let cases = [
            (320, 320, true),
            (1280, 800, true),
            (4096, 2048, true),
            (318, 800, false),
            (4098, 800, false),
            (1281, 800, false),
            (4096, 2050, false),
            (0, 800, false),
        ];
        for (width, height, expected) in cases {
            assert_eq!(
                valid_virtual_display_size(width, height),
                expected,
                "{width}x{height}"
            );
        }
    }

    #[test]
    fn virtual_display_ids_are_strict_and_never_alias_physical_ids() {
        let cases = [
            ("display:virtual:1280x800", Some((1280, 800))),
            ("display:virtual:320x320", Some((320, 320))),
            ("display:virtual:321x800", None),
            ("display:virtual:4096x4098", None),
            ("display:virtual:1280", None),
            ("display:3", None),
            ("", None),
        ];
        for (id, expected) in cases {
            assert_eq!(parse_virtual_display_id(id), expected, "{id}");
        }
    }

    #[test]
    fn catalog_virtual_target_is_only_the_on_demand_template() {
        let target = default_target();
        assert_eq!(target["pid"], 0);
        assert_eq!(target["appBundleId"], "com.zterm.virtual-display");
        assert_eq!(target["windowId"], "display:virtual:600x800");
        assert_eq!(target["title"], "触控扩展屏");
        assert_eq!(target["frame"]["width"], 600.0);
        assert_eq!(target["frame"]["height"], 800.0);
        assert_eq!(target["displayBoundsTopLeftPx"]["width"], 600.0);
    }

    #[test]
    fn virtual_display_resize_policy_ranks_active_lan_then_active_wan_then_recency() {
        let lan_focused = (
            1920,
            1200,
            VirtualDisplaySubscriberRankFacts {
                is_focused: true,
                video_paused: false,
                is_lan_direct: true,
            },
            100,
        );
        let phone_focused = (
            1280,
            800,
            VirtualDisplaySubscriberRankFacts {
                is_focused: true,
                video_paused: false,
                is_lan_direct: false,
            },
            200,
        );
        let lan_unfocused = (
            1920,
            1200,
            VirtualDisplaySubscriberRankFacts {
                is_focused: false,
                video_paused: false,
                is_lan_direct: true,
            },
            300,
        );
        // Active LAN beats active WAN even if WAN interacted more recently.
        assert_eq!(
            select_virtual_display_target_size(&[phone_focused, lan_focused]),
            Some((1920, 1200))
        );
        // Active WAN beats unfocused background LAN!
        assert_eq!(
            select_virtual_display_target_size(&[lan_unfocused, phone_focused]),
            Some((1280, 800))
        );
        // Between two equally ranked focused clients, more recently active wins.
        let newer_phone = (1170, 2532, phone_focused.2, 500);
        assert_eq!(
            select_virtual_display_target_size(&[phone_focused, newer_phone]),
            Some((1170, 2532))
        );
    }

    #[test]
    fn virtual_display_restore_only_minimizes_without_scattering_to_main_screen() {
        for has_orig_bounds in [false, true] {
            for was_minimized in [false, true] {
                let action = resolve_virtual_display_restore(has_orig_bounds, was_minimized);
                assert!(!action.restore_orig_bounds);
                assert!(action.minimize_after_restore);
            }
        }
    }

    #[test]
    fn virtual_display_pinned_apps_ledger_pins_dedups_and_unpins_explicitly() {
        let dir = std::env::temp_dir().join(format!(
            "zterm-pinned-apps-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let path = dir.join("virtual-display-pinned-apps.json");

        pin_app_to_virtual_display_at(&path, 101, 2001);
        pin_app_to_virtual_display_at(&path, 102, 2002);
        pin_app_to_virtual_display_at(&path, 103, 2001);
        assert_eq!(
            load_pinned_apps_at(&path),
            vec![
                PinnedVirtualApp { pid: 102, window_id: 2002 },
                PinnedVirtualApp { pid: 103, window_id: 2001 },
            ]
        );

        unpin_app_from_virtual_display_at(&path, 2002);
        assert_eq!(
            load_pinned_apps_at(&path),
            vec![PinnedVirtualApp { pid: 103, window_id: 2001 }]
        );

        unpin_app_from_virtual_display_at(&path, 2001);
        assert!(!path.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn move_app_to_display_rules_and_rect_math() {
        let v_full = resolve_move_app_to_display(true, true);
        assert!(v_full.fill_display && v_full.track_virtual_restore);
        let v_keep = resolve_move_app_to_display(true, false);
        assert!(!v_keep.fill_display && v_keep.track_virtual_restore);
        let p_full = resolve_move_app_to_display(false, true);
        assert!(p_full.fill_display && !p_full.track_virtual_restore);
        let p_keep = resolve_move_app_to_display(false, false);
        assert!(!p_keep.fill_display && !p_keep.track_virtual_restore);

        assert_eq!(
            compute_move_target_rect((1920.0, 0.0, 1280.0, 800.0), (0.0, 0.0, 900.0, 700.0), true),
            (1920.0, 0.0, 1280.0, 800.0)
        );
        assert_eq!(
            compute_move_target_rect((1920.0, 0.0, 1280.0, 800.0), (0.0, 0.0, 900.0, 700.0), false),
            (2110.0, 50.0, 900.0, 700.0)
        );
        assert_eq!(
            compute_move_target_rect((0.0, 0.0, 1280.0, 800.0), (0.0, 0.0, 2000.0, 1200.0), false),
            (0.0, 0.0, 1280.0, 800.0)
        );
    }
}
