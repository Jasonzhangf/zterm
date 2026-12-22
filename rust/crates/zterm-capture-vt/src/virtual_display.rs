#[cfg(target_os = "macos")]
use std::ffi::c_void;

#[cfg(target_os = "macos")]
extern "C" {
    fn zterm_vdisp_create(
        width_px: u32,
        height_px: u32,
        ppi: f64,
        hi_dpi: i32,
        refresh_hz: u32,
    ) -> *mut c_void;
    fn zterm_vdisp_display_id(handle: *mut c_void) -> u32;
    fn zterm_vdisp_bounds(
        handle: *mut c_void,
        out_x: *mut f64,
        out_y: *mut f64,
        out_w: *mut f64,
        out_h: *mut f64,
    ) -> i32;
    fn zterm_vdisp_destroy(handle: *mut c_void);
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct VirtualDisplayBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[cfg(target_os = "macos")]
pub struct VirtualDisplay {
    handle: *mut c_void,
    display_id: u32,
    width_px: u32,
    height_px: u32,
    ppi: f64,
    hi_dpi: bool,
}

#[cfg(target_os = "macos")]
unsafe impl Send for VirtualDisplay {}
#[cfg(target_os = "macos")]
unsafe impl Sync for VirtualDisplay {}

#[cfg(target_os = "macos")]
impl VirtualDisplay {
    pub fn create(
        width_px: u32,
        height_px: u32,
        ppi: f64,
        hi_dpi: bool,
        refresh_hz: u32,
    ) -> Option<Self> {
        let handle = unsafe {
            zterm_vdisp_create(
                width_px,
                height_px,
                ppi,
                if hi_dpi { 1 } else { 0 },
                refresh_hz,
            )
        };
        if handle.is_null() {
            return None;
        }
        let display_id = unsafe { zterm_vdisp_display_id(handle) };
        if display_id == 0 {
            unsafe { zterm_vdisp_destroy(handle) };
            return None;
        }
        Some(Self {
            handle,
            display_id,
            width_px,
            height_px,
            ppi,
            hi_dpi,
        })
    }

    pub fn display_id(&self) -> u32 {
        self.display_id
    }

    pub fn width_px(&self) -> u32 {
        self.width_px
    }

    pub fn height_px(&self) -> u32 {
        self.height_px
    }

    pub fn ppi(&self) -> f64 {
        self.ppi
    }

    pub fn hi_dpi(&self) -> bool {
        self.hi_dpi
    }

    pub fn bounds(&self) -> Option<VirtualDisplayBounds> {
        let mut x = 0.0;
        let mut y = 0.0;
        let mut width = 0.0;
        let mut height = 0.0;
        let ok = unsafe { zterm_vdisp_bounds(self.handle, &mut x, &mut y, &mut width, &mut height) };
        if ok != 0 {
            Some(VirtualDisplayBounds { x, y, width, height })
        } else {
            None
        }
    }
}

#[cfg(target_os = "macos")]
impl Drop for VirtualDisplay {
    fn drop(&mut self) {
        if !self.handle.is_null() {
            unsafe { zterm_vdisp_destroy(self.handle) };
            self.handle = std::ptr::null_mut();
        }
    }
}

pub fn is_available() -> bool {
    #[cfg(target_os = "macos")]
    {
        true
    }
    #[cfg(target_os = "windows")]
    {
        windows_vdd::is_available()
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        std::path::Path::new("/usr/bin/Xvfb").exists()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowsDisplayTopologyAction {
    KeepCurrentPrimary4k,
    SwitchPhysicalTo4k,
    PromoteVddPrimary4k,
    KeepAsIs,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WindowsDisplayTopologyRule {
    pub primary_is_4k: bool,
    pub primary_is_vdd: Option<bool>,
    pub primary_supports_4k: Option<bool>,
    pub vdd_available: Option<bool>,
    pub action: WindowsDisplayTopologyAction,
}

// (primary_is_4k, primary_is_vdd, primary_supports_4k, vdd_available) -> display topology action
// @table:decisions object=VirtualDisplay module=virtual_display
pub(crate) const WINDOWS_DISPLAY_TOPOLOGY_RULES: &[WindowsDisplayTopologyRule] = &[
    WindowsDisplayTopologyRule {
        primary_is_4k: true,
        primary_is_vdd: None,
        primary_supports_4k: None,
        vdd_available: None,
        action: WindowsDisplayTopologyAction::KeepCurrentPrimary4k,
    },
    WindowsDisplayTopologyRule {
        primary_is_4k: false,
        primary_is_vdd: Some(false),
        primary_supports_4k: Some(true),
        vdd_available: None,
        action: WindowsDisplayTopologyAction::SwitchPhysicalTo4k,
    },
    WindowsDisplayTopologyRule {
        primary_is_4k: false,
        primary_is_vdd: Some(false),
        primary_supports_4k: Some(false),
        vdd_available: Some(true),
        action: WindowsDisplayTopologyAction::PromoteVddPrimary4k,
    },
    WindowsDisplayTopologyRule {
        primary_is_4k: false,
        primary_is_vdd: Some(true),
        primary_supports_4k: None,
        vdd_available: Some(true),
        action: WindowsDisplayTopologyAction::PromoteVddPrimary4k,
    },
    WindowsDisplayTopologyRule {
        primary_is_4k: false,
        primary_is_vdd: Some(false),
        primary_supports_4k: Some(false),
        vdd_available: Some(false),
        action: WindowsDisplayTopologyAction::KeepAsIs,
    },
    WindowsDisplayTopologyRule {
        primary_is_4k: false,
        primary_is_vdd: Some(true),
        primary_supports_4k: None,
        vdd_available: Some(false),
        action: WindowsDisplayTopologyAction::KeepAsIs,
    },
];

pub fn decide_windows_display_topology(
    primary_is_4k: bool,
    primary_is_vdd: bool,
    primary_supports_4k: bool,
    vdd_available: bool,
) -> WindowsDisplayTopologyAction {
    use pipeline_runtime::ontology::CompositeChip;
    crate::capture_policy_chips::virtual_display_topology_chips()
        .run(
            &crate::capture_policy_chips::DEFAULT_VIRTUAL_DISPLAY_TOPOLOGY_COLD_POLICY,
            crate::capture_policy_chips::VirtualDisplayTopologyHotInput {
                primary_is_4k,
                primary_is_vdd,
                primary_supports_4k,
                vdd_available,
            },
        )
        .unwrap_or(WindowsDisplayTopologyAction::KeepAsIs)
}

pub fn detach_idle_virtual_displays_if_physical_exists() -> bool {
    #[cfg(target_os = "windows")]
    {
        windows_vdd::detach_all_if_physical_exists()
    }
    #[cfg(not(target_os = "windows"))]
    {
        false
    }
}

pub fn ensure_primary_4k_virtual_display() -> bool {
    #[cfg(target_os = "windows")]
    {
        windows_vdd::ensure_primary_4k()
    }
    #[cfg(not(target_os = "windows"))]
    {
        false
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowsSingleVddPlan {
    ReuseDirectly,
    ResizeOrAttachInPlace,
    RegisterModeAndResizeInPlace,
    CreateSingleVdd,
}

#[derive(Debug, Clone, Copy)]
pub struct WindowsSingleVddPlanRule {
    pub vdd_exists: bool,
    pub vdd_attached: Option<bool>,
    pub size_matches: Option<bool>,
    pub mode_supported: Option<bool>,
    pub plan: WindowsSingleVddPlan,
}

// Single virtual display invariant: reuse existing display when present,
// resize in place when resolution changes, and only ever maintain count=1.
// @table:decisions object=VirtualDisplay module=virtual_display
pub(crate) const WINDOWS_SINGLE_VDD_PLAN_TABLE: &[WindowsSingleVddPlanRule] = &[
    WindowsSingleVddPlanRule {
        vdd_exists: true,
        vdd_attached: Some(true),
        size_matches: Some(true),
        mode_supported: None,
        plan: WindowsSingleVddPlan::ReuseDirectly,
    },
    WindowsSingleVddPlanRule {
        vdd_exists: true,
        vdd_attached: Some(true),
        size_matches: Some(false),
        mode_supported: Some(true),
        plan: WindowsSingleVddPlan::ResizeOrAttachInPlace,
    },
    WindowsSingleVddPlanRule {
        vdd_exists: true,
        vdd_attached: Some(false),
        size_matches: None,
        mode_supported: Some(true),
        plan: WindowsSingleVddPlan::ResizeOrAttachInPlace,
    },
    WindowsSingleVddPlanRule {
        vdd_exists: true,
        vdd_attached: None,
        size_matches: None,
        mode_supported: Some(false),
        plan: WindowsSingleVddPlan::RegisterModeAndResizeInPlace,
    },
    WindowsSingleVddPlanRule {
        vdd_exists: false,
        vdd_attached: None,
        size_matches: None,
        mode_supported: None,
        plan: WindowsSingleVddPlan::CreateSingleVdd,
    },
];

pub fn decide_windows_single_vdd_plan(
    vdd_exists: bool,
    vdd_attached: bool,
    size_matches: bool,
    mode_supported: bool,
) -> WindowsSingleVddPlan {
    WINDOWS_SINGLE_VDD_PLAN_TABLE
        .iter()
        .find(|row| {
            row.vdd_exists == vdd_exists
                && row.vdd_attached.is_none_or(|v| v == vdd_attached)
                && row.size_matches.is_none_or(|v| v == size_matches)
                && row.mode_supported.is_none_or(|v| v == mode_supported)
        })
        .map(|row| row.plan)
        .unwrap_or(WindowsSingleVddPlan::CreateSingleVdd)
}

#[cfg(target_os = "windows")]
pub mod windows_vdd {
    use super::{
        decide_windows_display_topology, decide_windows_single_vdd_plan, VirtualDisplayBounds,
        WindowsDisplayTopologyAction, WindowsSingleVddPlan,
    };
    use std::path::{Path, PathBuf};
    use std::time::{Duration, Instant};

    const PIPE_PATH: &str = r"\\.\pipe\MTTVirtualDisplayPipe";
    const DISPLAY_DEVICE_ATTACHED_TO_DESKTOP: u32 = 0x0000_0001;
    const DISPLAY_DEVICE_PRIMARY_DEVICE: u32 = 0x0000_0004;
    const DM_POSITION: u32 = 0x0000_0020;
    const DM_BITSPERPEL: u32 = 0x0004_0000;
    const DM_PELSWIDTH: u32 = 0x0008_0000;
    const DM_PELSHEIGHT: u32 = 0x0010_0000;
    const DM_DISPLAYFREQUENCY: u32 = 0x0040_0000;
    const ENUM_CURRENT_SETTINGS: i32 = -1;
    const CDS_UPDATEREGISTRY: u32 = 0x0000_0001;
    const CDS_SET_PRIMARY: u32 = 0x0000_0010;
    const CDS_NORESET: u32 = 0x1000_0000;
    const DISP_CHANGE_SUCCESSFUL: i32 = 0;
    const DISP_CHANGE_RESTART: i32 = 1;
    const GENERIC_READ: u32 = 0x8000_0000;
    const GENERIC_WRITE: u32 = 0x4000_0000;
    const OPEN_EXISTING: u32 = 3;
    const INVALID_HANDLE_VALUE: isize = -1;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct DisplayDeviceW {
        cb: u32,
        device_name: [u16; 32],
        device_string: [u16; 128],
        state_flags: u32,
        device_id: [u16; 128],
        device_key: [u16; 128],
    }

    impl Default for DisplayDeviceW {
        fn default() -> Self {
            Self {
                cb: std::mem::size_of::<Self>() as u32,
                device_name: [0; 32],
                device_string: [0; 128],
                state_flags: 0,
                device_id: [0; 128],
                device_key: [0; 128],
            }
        }
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct DevModeW {
        dm_device_name: [u16; 32],
        dm_spec_version: u16,
        dm_driver_version: u16,
        dm_size: u16,
        dm_driver_extra: u16,
        dm_fields: u32,
        dm_position_x: i32,
        dm_position_y: i32,
        dm_display_orientation: u32,
        dm_display_fixed_output: u32,
        dm_color: i16,
        dm_duplex: i16,
        dm_y_resolution: i16,
        dm_tt_option: i16,
        dm_collate: i16,
        dm_form_name: [u16; 32],
        dm_log_pixels: u16,
        dm_bits_per_pel: u32,
        dm_pels_width: u32,
        dm_pels_height: u32,
        dm_display_flags: u32,
        dm_display_frequency: u32,
        dm_icm_method: u32,
        dm_icm_intent: u32,
        dm_media_type: u32,
        dm_dither_type: u32,
        dm_reserved1: u32,
        dm_reserved2: u32,
        dm_panning_width: u32,
        dm_panning_height: u32,
    }

    impl Default for DevModeW {
        fn default() -> Self {
            Self {
                dm_device_name: [0; 32],
                dm_spec_version: 0,
                dm_driver_version: 0,
                dm_size: std::mem::size_of::<Self>() as u16,
                dm_driver_extra: 0,
                dm_fields: 0,
                dm_position_x: 0,
                dm_position_y: 0,
                dm_display_orientation: 0,
                dm_display_fixed_output: 0,
                dm_color: 0,
                dm_duplex: 0,
                dm_y_resolution: 0,
                dm_tt_option: 0,
                dm_collate: 0,
                dm_form_name: [0; 32],
                dm_log_pixels: 0,
                dm_bits_per_pel: 0,
                dm_pels_width: 0,
                dm_pels_height: 0,
                dm_display_flags: 0,
                dm_display_frequency: 0,
                dm_icm_method: 0,
                dm_icm_intent: 0,
                dm_media_type: 0,
                dm_dither_type: 0,
                dm_reserved1: 0,
                dm_reserved2: 0,
                dm_panning_width: 0,
                dm_panning_height: 0,
            }
        }
    }

    #[link(name = "user32")]
    extern "system" {
        fn EnumDisplayDevicesW(
            lp_device: *const u16,
            i_dev_num: u32,
            lp_display_device: *mut DisplayDeviceW,
            dw_flags: u32,
        ) -> i32;
        fn EnumDisplaySettingsW(
            lpsz_device_name: *const u16,
            i_mode_num: i32,
            lp_dev_mode: *mut DevModeW,
        ) -> i32;
        fn ChangeDisplaySettingsExW(
            lpsz_device_name: *const u16,
            lp_dev_mode: *mut DevModeW,
            hwnd: isize,
            dw_flags: u32,
            lparam: isize,
        ) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn WaitNamedPipeW(lp_named_pipe_name: *const u16, n_time_out: u32) -> i32;
        fn CreateFileW(
            lp_file_name: *const u16,
            dw_desired_access: u32,
            dw_share_mode: u32,
            lp_security_attributes: isize,
            dw_creation_disposition: u32,
            dw_flags_and_attributes: u32,
            h_template_file: isize,
        ) -> isize;
        fn WriteFile(
            h_file: isize,
            lp_buffer: *const u8,
            n_number_of_bytes_to_write: u32,
            lp_number_of_bytes_written: *mut u32,
            lp_overlapped: isize,
        ) -> i32;
        fn FlushFileBuffers(h_file: isize) -> i32;
        fn CloseHandle(h_object: isize) -> i32;
    }

    fn wide_nul(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn utf16_z_to_string(buf: &[u16]) -> String {
        let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        String::from_utf16_lossy(&buf[..len])
    }

    pub fn vdd_settings_path() -> PathBuf {
        if let Ok(dir) = std::env::var("ZTERM_VDD_DIR") {
            let trimmed = dir.trim();
            if !trimmed.is_empty() {
                return Path::new(trimmed).join("vdd_settings.xml");
            }
        }
        PathBuf::from(r"C:\VirtualDisplayDriver\vdd_settings.xml")
    }

    fn is_vdd_adapter_string(s: &str) -> bool {
        let lower = s.to_ascii_lowercase();
        lower.contains("virtual display driver") || lower.contains("mttvdd")
    }

    pub fn is_available() -> bool {
        if !vdd_settings_path().exists() {
            return false;
        }
        let wide = wide_nul(PIPE_PATH);
        if unsafe { WaitNamedPipeW(wide.as_ptr(), 150) != 0 } {
            return true;
        }
        enumerate_adapters().into_iter().any(|(_, desc, _, _)| is_vdd_adapter_string(&desc))
    }

    fn enumerate_adapters() -> Vec<(String, String, u32, VirtualDisplayBounds)> {
        let mut out = Vec::new();
        for idx in 0..32u32 {
            let mut dd = DisplayDeviceW::default();
            if unsafe { EnumDisplayDevicesW(std::ptr::null(), idx, &mut dd, 0) == 0 } {
                break;
            }
            let dev_name = utf16_z_to_string(&dd.device_name);
            let dev_desc = utf16_z_to_string(&dd.device_string);
            let dev_wide = wide_nul(&dev_name);
            let mut dm = DevModeW::default();
            let has_mode = (dd.state_flags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP) != 0
                && unsafe { EnumDisplaySettingsW(dev_wide.as_ptr(), ENUM_CURRENT_SETTINGS, &mut dm) != 0 };
            let bounds = if has_mode {
                VirtualDisplayBounds {
                    x: f64::from(dm.dm_position_x),
                    y: f64::from(dm.dm_position_y),
                    width: f64::from(dm.dm_pels_width),
                    height: f64::from(dm.dm_pels_height),
                }
            } else {
                VirtualDisplayBounds {
                    x: 0.0,
                    y: 0.0,
                    width: 0.0,
                    height: 0.0,
                }
            };
            out.push((dev_name, dev_desc, dd.state_flags, bounds));
        }
        out
    }

    pub fn update_vdd_settings_xml(
        xml: &str,
        monitor_count: u32,
        target_mode: Option<(u32, u32, u32)>,
    ) -> String {
        super::update_vdd_settings_xml_doc(xml, monitor_count, target_mode)
    }

    fn write_pipe_command(cmd: &str) -> Result<(), &'static str> {
        let wide_pipe = wide_nul(PIPE_PATH);
        let payload: Vec<u8> = cmd.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
        let deadline = Instant::now() + Duration::from_secs(3);
        let handle = loop {
            let _ = unsafe { WaitNamedPipeW(wide_pipe.as_ptr(), 500) };
            let h = unsafe {
                CreateFileW(
                    wide_pipe.as_ptr(),
                    GENERIC_READ | GENERIC_WRITE,
                    0,
                    0,
                    OPEN_EXISTING,
                    0,
                    0,
                )
            };
            if h != INVALID_HANDLE_VALUE {
                break h;
            }
            if Instant::now() >= deadline {
                return Err("无法连接 Windows 虚拟显示器控制管道。");
            }
            std::thread::sleep(Duration::from_millis(80));
        };
        let mut written: u32 = 0;
        let ok = unsafe {
            WriteFile(
                handle,
                payload.as_ptr(),
                payload.len() as u32,
                &mut written,
                0,
            )
        };
        unsafe {
            let _ = FlushFileBuffers(handle);
            let _ = CloseHandle(handle);
        }
        if ok == 0 || written as usize != payload.len() {
            return Err("向 Windows 虚拟显示器驱动发送控制指令失败。");
        }
        Ok(())
    }

    fn adapter_supports_mode(device_name: &str, width: u32, height: u32) -> bool {
        let dev_wide = wide_nul(device_name);
        for mode_num in 0..512i32 {
            let mut dm = DevModeW::default();
            if unsafe { EnumDisplaySettingsW(dev_wide.as_ptr(), mode_num, &mut dm) == 0 } {
                break;
            }
            if dm.dm_pels_width == width && dm.dm_pels_height == height {
                return true;
            }
        }
        false
    }

    fn stage_monitor_mode(
        device_name: &str,
        pos_x: i32,
        pos_y: i32,
        width: u32,
        height: u32,
        refresh_hz: u32,
        set_primary: bool,
    ) -> bool {
        let dev_wide = wide_nul(device_name);
        let mut dm = DevModeW::default();
        dm.dm_position_x = pos_x;
        dm.dm_position_y = pos_y;
        dm.dm_bits_per_pel = 32;
        dm.dm_pels_width = width;
        dm.dm_pels_height = height;
        dm.dm_display_frequency = refresh_hz;
        dm.dm_fields =
            DM_POSITION | DM_BITSPERPEL | DM_PELSWIDTH | DM_PELSHEIGHT | DM_DISPLAYFREQUENCY;
        let flags = CDS_UPDATEREGISTRY
            | CDS_NORESET
            | if set_primary { CDS_SET_PRIMARY } else { 0 };
        let stage = unsafe { ChangeDisplaySettingsExW(dev_wide.as_ptr(), &mut dm, 0, flags, 0) };
        if stage == DISP_CHANGE_SUCCESSFUL || stage == DISP_CHANGE_RESTART {
            return true;
        }
        // Some MttVDD custom modes omit exact refresh-rate matching; retry without DM_DISPLAYFREQUENCY.
        dm.dm_display_frequency = 0;
        dm.dm_fields = DM_POSITION | DM_BITSPERPEL | DM_PELSWIDTH | DM_PELSHEIGHT;
        let retry = unsafe { ChangeDisplaySettingsExW(dev_wide.as_ptr(), &mut dm, 0, flags, 0) };
        if retry != DISP_CHANGE_SUCCESSFUL && retry != DISP_CHANGE_RESTART {
            tracing::warn!(
                stage,
                retry,
                width,
                height,
                refresh_hz,
                set_primary,
                device_name,
                "stage_monitor_mode failed (with and without refresh rate)"
            );
            return false;
        }
        true
    }

    fn stage_detach_monitor(device_name: &str) -> bool {
        let dev_wide = wide_nul(device_name);
        let mut dm = DevModeW::default();
        dm.dm_position_x = 0;
        dm.dm_position_y = 0;
        dm.dm_pels_width = 0;
        dm.dm_pels_height = 0;
        dm.dm_fields = DM_POSITION | DM_PELSWIDTH | DM_PELSHEIGHT;
        let stage = unsafe {
            ChangeDisplaySettingsExW(
                dev_wide.as_ptr(),
                &mut dm,
                0,
                CDS_UPDATEREGISTRY | CDS_NORESET,
                0,
            )
        };
        if stage != DISP_CHANGE_SUCCESSFUL && stage != DISP_CHANGE_RESTART {
            tracing::warn!(stage, device_name, "stage_detach_monitor failed");
            return false;
        }
        true
    }

    fn commit_display_changes() -> bool {
        let commit = unsafe {
            ChangeDisplaySettingsExW(std::ptr::null(), std::ptr::null_mut(), 0, 0, 0)
        };
        commit == DISP_CHANGE_SUCCESSFUL || commit == DISP_CHANGE_RESTART
    }

    fn attach_monitor_mode(
        device_name: &str,
        pos_x: i32,
        pos_y: i32,
        width: u32,
        height: u32,
        refresh_hz: u32,
    ) -> bool {
        stage_monitor_mode(device_name, pos_x, pos_y, width, height, refresh_hz, false)
            && commit_display_changes()
    }

    fn detach_monitor(device_name: &str) -> bool {
        stage_detach_monitor(device_name) && commit_display_changes()
    }

    pub fn detach_all_if_physical_exists() -> bool {
        let adapters = enumerate_adapters();
        let has_primary = adapters.iter().any(|(_, desc, flags, _)| {
            (*flags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP) != 0
                && (!is_vdd_adapter_string(desc) || (*flags & DISPLAY_DEVICE_PRIMARY_DEVICE) != 0)
        });
        if !has_primary {
            return false;
        }
        let mut detached_any = false;
        for (name, desc, flags, _) in adapters {
            if is_vdd_adapter_string(&desc)
                && (flags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP) != 0
                && (flags & DISPLAY_DEVICE_PRIMARY_DEVICE) == 0
            {
                if detach_monitor(&name) {
                    detached_any = true;
                }
            }
        }
        detached_any
    }

    pub fn ensure_primary_4k() -> bool {
        let adapters = enumerate_adapters();
        let attached: Vec<&(String, String, u32, VirtualDisplayBounds)> = adapters
            .iter()
            .filter(|(_, _, flags, _)| (*flags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP) != 0)
            .collect();
        let primary = attached
            .iter()
            .copied()
            .find(|(_, _, flags, _)| (*flags & DISPLAY_DEVICE_PRIMARY_DEVICE) != 0)
            .or_else(|| attached.first().copied());

        let primary_is_4k = primary
            .map(|(_, _, _, b)| b.width >= 3840.0 && b.height >= 2160.0)
            .unwrap_or(false);
        let primary_is_vdd = primary
            .map(|(_, desc, _, _)| is_vdd_adapter_string(desc))
            .unwrap_or(false);
        let primary_supports_4k = primary
            .map(|(name, _, _, _)| adapter_supports_mode(name, 3840, 2160))
            .unwrap_or(false);
        let vdd_available = is_available();

        match decide_windows_display_topology(
            primary_is_4k,
            primary_is_vdd,
            primary_supports_4k,
            vdd_available,
        ) {
            WindowsDisplayTopologyAction::KeepCurrentPrimary4k => return true,
            WindowsDisplayTopologyAction::KeepAsIs => return false,
            WindowsDisplayTopologyAction::SwitchPhysicalTo4k => {
                let Some((name, _, _, _)) = primary else {
                    return false;
                };
                return attach_monitor_mode(name, 0, 0, 3840, 2160, 60);
            }
            WindowsDisplayTopologyAction::PromoteVddPrimary4k => {}
        }

        let xml_path = vdd_settings_path();
        let Ok(xml) = std::fs::read_to_string(&xml_path) else {
            return false;
        };
        let mut vdd_adapters: Vec<String> = adapters
            .iter()
            .filter(|(_, desc, _, _)| is_vdd_adapter_string(desc))
            .map(|(name, _, _, _)| name.clone())
            .collect();
        let first_supports_4k = vdd_adapters
            .first()
            .map(|n| adapter_supports_mode(n, 3840, 2160))
            .unwrap_or(false);
        if vdd_adapters.is_empty() || !first_supports_4k {
            let next_xml = update_vdd_settings_xml(&xml, 1, Some((3840, 2160, 60)));
            let cmd = if vdd_adapters.is_empty() {
                "SETDISPLAYCOUNT 1"
            } else {
                "RELOAD_DRIVER"
            };
            if std::fs::write(&xml_path, next_xml).is_ok() {
                let _ = write_pipe_command(cmd);
                for _ in 0..35 {
                    let latest = enumerate_adapters();
                    let found: Vec<String> = latest
                        .iter()
                        .filter(|(_, desc, _, _)| is_vdd_adapter_string(desc))
                        .map(|(name, _, _, _)| name.clone())
                        .collect();
                    if !found.is_empty() && adapter_supports_mode(&found[0], 3840, 2160) {
                        vdd_adapters = found;
                        break;
                    }
                    if !found.is_empty() {
                        vdd_adapters = found;
                    }
                    std::thread::sleep(Duration::from_millis(100));
                }
            }
        }
        let Some(primary_vdd) = vdd_adapters.first().cloned() else {
            return false;
        };
        if !adapter_supports_mode(&primary_vdd, 3840, 2160) {
            tracing::warn!(device_name = %primary_vdd, "MttVDD adapter does not report 3840x2160 mode");
            return false;
        }

        let latest_adapters = enumerate_adapters();
        let detach_candidates: Vec<String> = latest_adapters
            .iter()
            .filter(|(name, desc, flags, bounds)| {
                *name != primary_vdd
                    && (*flags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP) != 0
                    && (is_vdd_adapter_string(desc)
                        || (bounds.width < 3840.0 || bounds.height < 2160.0))
            })
            .map(|(name, _, _, _)| name.clone())
            .collect();

        let mut promoted = false;
        if stage_monitor_mode(&primary_vdd, 0, 0, 3840, 2160, 60, true) {
            for name in &detach_candidates {
                let _ = stage_detach_monitor(name);
            }
            promoted = commit_display_changes();
        }
        if !promoted {
            promoted = stage_monitor_mode(&primary_vdd, 0, 0, 3840, 2160, 60, true)
                && commit_display_changes();
        }
        if !promoted {
            return false;
        }
        for _ in 0..30 {
            if let Some((_, _, flags, bounds)) = enumerate_adapters()
                .into_iter()
                .find(|(n, _, _, _)| n == &primary_vdd)
            {
                if (flags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP) != 0
                    && (flags & DISPLAY_DEVICE_PRIMARY_DEVICE) != 0
                    && bounds.width >= 3840.0
                    && bounds.height >= 2160.0
                {
                    tracing::info!(
                        device_name = %primary_vdd,
                        width = bounds.width,
                        height = bounds.height,
                        "promoted MttVDD to primary 4K display"
                    );
                    return true;
                }
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        false
    }

    pub struct VirtualDisplay {
        display_id: u32,
        bounds: VirtualDisplayBounds,
        detach_on_drop: bool,
        device_name: String,
    }

    impl VirtualDisplay {
        fn lookup_vdd_display(
            dev_name: &str,
            bounds: VirtualDisplayBounds,
        ) -> Option<(u32, VirtualDisplayBounds)> {
            crate::windows::find_display_by_device_name(dev_name).or_else(|| {
                crate::windows::find_display_by_rect(
                    bounds.x.round() as i32,
                    bounds.y.round() as i32,
                    bounds.width.round() as i32,
                    bounds.height.round() as i32,
                )
            })
        }

        fn pick_single_vdd(
            adapters: &[(String, String, u32, VirtualDisplayBounds)],
        ) -> Option<(String, u32, VirtualDisplayBounds)> {
            adapters
                .iter()
                .find(|(_, desc, flags, _)| {
                    is_vdd_adapter_string(desc)
                        && (*flags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP) != 0
                })
                .or_else(|| adapters.iter().find(|(_, desc, _, _)| is_vdd_adapter_string(desc)))
                .map(|(name, _, flags, bounds)| (name.clone(), *flags, *bounds))
        }

        fn apply_single_vdd_mode(
            dev_name: &str,
            dev_flags: u32,
            width_px: u32,
            height_px: u32,
            hz: u32,
            had_other_display: bool,
        ) -> Option<(u32, VirtualDisplayBounds)> {
            let is_primary_vdd = (dev_flags & DISPLAY_DEVICE_PRIMARY_DEVICE) != 0;
            let (pos_x, pos_y, set_primary) = if is_primary_vdd || !had_other_display {
                (0, 0, is_primary_vdd)
            } else {
                let adapters_now = enumerate_adapters();
                let right_edge = adapters_now
                    .iter()
                    .filter(|(n, _, flags, _)| {
                        n != dev_name && (*flags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP) != 0
                    })
                    .map(|(_, _, _, b)| (b.x + b.width).round() as i32)
                    .max()
                    .unwrap_or(1920);
                (right_edge, 0, false)
            };

            let mut mode_ok = false;
            for _ in 0..8 {
                let staged = stage_monitor_mode(dev_name, pos_x, pos_y, width_px, height_px, hz, set_primary)
                    && commit_display_changes();
                if staged {
                    mode_ok = true;
                    break;
                }
                std::thread::sleep(Duration::from_millis(120));
            }
            if !mode_ok {
                tracing::warn!(width_px, height_px, hz, dev_name, set_primary, "in-place mode switch failed on single MttVDD");
                return None;
            }
            for _ in 0..30 {
                let adapters = enumerate_adapters();
                if let Some((_, _, flags, ab)) =
                    adapters.into_iter().find(|(n, _, _, _)| n == dev_name)
                {
                    if (flags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP) != 0 {
                        if let Some(found) = Self::lookup_vdd_display(dev_name, ab) {
                            return Some(found);
                        }
                    }
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            tracing::warn!(width_px, height_px, dev_name, "single MttVDD attached but MonitorInfo lookup timed out");
            None
        }

        pub fn create_monitor(width_px: u32, height_px: u32, refresh_hz: u32) -> Option<Self> {
            let hz = refresh_hz.max(30);
            let xml_path = vdd_settings_path();
            let adapters_before = enumerate_adapters();
            let had_other_display = adapters_before.iter().any(|(_, desc, flags, _)| {
                (*flags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP) != 0
                    && (!is_vdd_adapter_string(desc)
                        || (*flags & DISPLAY_DEVICE_PRIMARY_DEVICE) != 0)
            });
            let mut single_vdd = Self::pick_single_vdd(&adapters_before);
            let vdd_exists = single_vdd.is_some();
            let vdd_attached = single_vdd
                .as_ref()
                .map(|(_, flags, _)| (*flags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP) != 0)
                .unwrap_or(false);
            let size_matches = single_vdd
                .as_ref()
                .map(|(_, _, b)| {
                    (b.width - f64::from(width_px)).abs() <= 2.0
                        && (b.height - f64::from(height_px)).abs() <= 2.0
                })
                .unwrap_or(false);
            let mode_supported = single_vdd
                .as_ref()
                .map(|(name, _, _)| adapter_supports_mode(name, width_px, height_px))
                .unwrap_or(false);

            let plan = decide_windows_single_vdd_plan(
                vdd_exists,
                vdd_attached,
                size_matches,
                mode_supported,
            );
            tracing::info!(
                ?plan,
                vdd_exists,
                vdd_attached,
                size_matches,
                mode_supported,
                width_px,
                height_px,
                "windows single virtual display plan"
            );

            // Fast path: already exists and matches requested resolution — connect directly!
            if plan == WindowsSingleVddPlan::ReuseDirectly {
                if let Some((ref dev_name, _, bounds)) = single_vdd {
                    if let Some((id, b)) = Self::lookup_vdd_display(dev_name, bounds) {
                        return Some(Self {
                            display_id: id,
                            bounds: b,
                            detach_on_drop: false,
                            device_name: dev_name.clone(),
                        });
                    }
                    tracing::warn!(%dev_name, ?bounds, "reuse lookup failed; continuing to in-place attach");
                }
            }

            // Ensure single virtual display (<count>1</count>) and register custom mode when needed.
            if matches!(
                plan,
                WindowsSingleVddPlan::RegisterModeAndResizeInPlace
                    | WindowsSingleVddPlan::CreateSingleVdd
            ) {
                match std::fs::read_to_string(&xml_path) {
                    Ok(xml) => {
                        let next_xml =
                            update_vdd_settings_xml(&xml, 1, Some((width_px, height_px, hz)));
                        if let Err(err) = std::fs::write(&xml_path, next_xml) {
                            tracing::warn!(%err, path = %xml_path.display(), "failed writing single MttVDD settings xml");
                        } else {
                            let cmd = if vdd_exists {
                                "RELOAD_DRIVER"
                            } else {
                                "SETDISPLAYCOUNT 1"
                            };
                            if let Err(err) = write_pipe_command(cmd) {
                                tracing::warn!(%err, cmd, "MttVDD pipe command failed");
                            } else {
                                for _ in 0..35 {
                                    let adapters = enumerate_adapters();
                                    if let Some(found) = Self::pick_single_vdd(&adapters) {
                                        let ready = adapter_supports_mode(&found.0, width_px, height_px);
                                        single_vdd = Some(found);
                                        if ready {
                                            break;
                                        }
                                    }
                                    std::thread::sleep(Duration::from_millis(100));
                                }
                            }
                        }
                    }
                    Err(err) => {
                        tracing::warn!(%err, path = %xml_path.display(), "failed reading MttVDD settings xml");
                    }
                }
            }

            let Some((dev_name, dev_flags, dev_bounds)) = single_vdd else {
                tracing::warn!(width_px, height_px, "no Windows MttVDD adapter found");
                return None;
            };
            if let Some((id, b)) =
                Self::apply_single_vdd_mode(&dev_name, dev_flags, width_px, height_px, hz, had_other_display)
            {
                return Some(Self {
                    display_id: id,
                    bounds: b,
                    detach_on_drop: false,
                    device_name: dev_name,
                });
            }
            // If the single virtual display is already attached, reuse it directly instead of failing connection!
            if (dev_flags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP) != 0 {
                if let Some((id, b)) = Self::lookup_vdd_display(&dev_name, dev_bounds) {
                    tracing::warn!(
                        dev_name,
                        actual_w = b.width,
                        actual_h = b.height,
                        requested_w = width_px,
                        requested_h = height_px,
                        "mode change failed; reusing existing attached single MttVDD directly"
                    );
                    return Some(Self {
                        display_id: id,
                        bounds: b,
                        detach_on_drop: false,
                        device_name: dev_name,
                    });
                }
            }
            None
        }

        pub fn resize_in_place(
            &mut self,
            width_px: u32,
            height_px: u32,
            refresh_hz: u32,
        ) -> Option<(u32, VirtualDisplayBounds)> {
            let hz = refresh_hz.max(30);
            if (self.bounds.width - f64::from(width_px)).abs() <= 2.0
                && (self.bounds.height - f64::from(height_px)).abs() <= 2.0
            {
                return Some((self.display_id, self.bounds));
            }
            let adapters = enumerate_adapters();
            let had_other_display = adapters.iter().any(|(name, desc, flags, _)| {
                name != &self.device_name
                    && (*flags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP) != 0
                    && (!is_vdd_adapter_string(desc)
                        || (*flags & DISPLAY_DEVICE_PRIMARY_DEVICE) != 0)
            });
            let current = adapters
                .iter()
                .find(|(name, _, _, _)| name == &self.device_name)
                .map(|(n, _, f, b)| (n.clone(), *f, *b))
                .or_else(|| Self::pick_single_vdd(&adapters))?;
            if !adapter_supports_mode(&current.0, width_px, height_px) {
                let xml_path = vdd_settings_path();
                if let Ok(xml) = std::fs::read_to_string(&xml_path) {
                    let next_xml = update_vdd_settings_xml(&xml, 1, Some((width_px, height_px, hz)));
                    if std::fs::write(&xml_path, next_xml).is_ok() {
                        if let Err(err) = write_pipe_command("RELOAD_DRIVER") {
                            tracing::warn!(%err, "MttVDD RELOAD_DRIVER failed during in-place resize");
                        } else {
                            for _ in 0..35 {
                                if adapter_supports_mode(&current.0, width_px, height_px) {
                                    break;
                                }
                                std::thread::sleep(Duration::from_millis(100));
                            }
                        }
                    }
                }
            }
            let (id, b) = Self::apply_single_vdd_mode(
                &current.0,
                current.1,
                width_px,
                height_px,
                hz,
                had_other_display,
            )?;
            self.device_name = current.0;
            self.display_id = id;
            self.bounds = b;
            Some((id, b))
        }

        pub fn display_id(&self) -> u32 {
            self.display_id
        }

        pub fn bounds(&self) -> Option<VirtualDisplayBounds> {
            Some(self.bounds)
        }
    }

    impl Drop for VirtualDisplay {
        fn drop(&mut self) {
            if !self.detach_on_drop || self.device_name.is_empty() {
                return;
            }
            let _ = detach_monitor(&self.device_name);
        }
    }
}

#[cfg(target_os = "windows")]
pub use windows_vdd::VirtualDisplay;

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod linux_vdd {
    use super::VirtualDisplayBounds;
    use std::collections::HashMap;
    use std::path::Path;
    use std::process::{Child, Command, Stdio};
    use std::sync::{Mutex, OnceLock};

    static LINUX_VIRTUAL_DISPLAYS: OnceLock<Mutex<HashMap<u32, (u32, u32)>>> = OnceLock::new();

    fn registry() -> &'static Mutex<HashMap<u32, (u32, u32)>> {
        LINUX_VIRTUAL_DISPLAYS.get_or_init(|| Mutex::new(HashMap::new()))
    }

    pub fn lookup_linux_virtual_display(display_id: u32) -> Option<(String, (f64, f64, f64, f64))> {
        let guard = registry().lock().ok()?;
        let &(w, h) = guard.get(&display_id)?;
        Some((format!(":{display_id}"), (0.0, 0.0, f64::from(w), f64::from(h))))
    }

    pub struct VirtualDisplay {
        child: Option<Child>,
        display_num: u32,
        width_px: u32,
        height_px: u32,
        ppi: f64,
        hi_dpi: bool,
    }

    impl VirtualDisplay {
        pub fn create(
            width_px: u32,
            height_px: u32,
            ppi: f64,
            hi_dpi: bool,
            _refresh_hz: u32,
        ) -> Option<Self> {
            if !Path::new("/usr/bin/Xvfb").exists() || width_px < 320 || height_px < 240 {
                return None;
            }
            let display_num = {
                let guard = registry().lock().ok()?;
                (100..=119).find(|n| {
                    !guard.contains_key(n)
                        && !Path::new(&format!("/tmp/.X11-unix/X{n}")).exists()
                })?
            };
            let disp_arg = format!(":{display_num}");
            let screen_arg = format!("{width_px}x{height_px}x24");
            let mut child = Command::new("/usr/bin/Xvfb")
                .args([
                    disp_arg.as_str(),
                    "-screen",
                    "0",
                    screen_arg.as_str(),
                    "-ac",
                    "-nolisten",
                    "tcp",
                ])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .ok()?;
            let sock = format!("/tmp/.X11-unix/X{display_num}");
            let mut ready = false;
            for _ in 0..40 {
                if Path::new(&sock).exists() {
                    ready = true;
                    break;
                }
                if let Ok(Some(_)) = child.try_wait() {
                    return None;
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            if !ready {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
            if let Ok(mut guard) = registry().lock() {
                guard.insert(display_num, (width_px, height_px));
            }
            Some(Self {
                child: Some(child),
                display_num,
                width_px,
                height_px,
                ppi,
                hi_dpi,
            })
        }

        pub fn display_id(&self) -> u32 {
            self.display_num
        }

        pub fn width_px(&self) -> u32 {
            self.width_px
        }

        pub fn height_px(&self) -> u32 {
            self.height_px
        }

        pub fn ppi(&self) -> f64 {
            self.ppi
        }

        pub fn hi_dpi(&self) -> bool {
            self.hi_dpi
        }

        pub fn bounds(&self) -> Option<VirtualDisplayBounds> {
            Some(VirtualDisplayBounds {
                x: 0.0,
                y: 0.0,
                width: f64::from(self.width_px),
                height: f64::from(self.height_px),
            })
        }
    }

    impl Drop for VirtualDisplay {
        fn drop(&mut self) {
            if let Some(mut child) = self.child.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
            if let Ok(mut guard) = registry().lock() {
                guard.remove(&self.display_num);
            }
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub use linux_vdd::{lookup_linux_virtual_display, VirtualDisplay};

#[cfg(target_os = "windows")]
impl VirtualDisplay {
    pub fn create(
        width_px: u32,
        height_px: u32,
        _ppi: f64,
        _hi_dpi: bool,
        refresh_hz: u32,
    ) -> Option<Self> {
        windows_vdd::VirtualDisplay::create_monitor(width_px, height_px, refresh_hz)
    }
}

pub fn update_vdd_settings_xml_doc(
    xml: &str,
    monitor_count: u32,
    target_mode: Option<(u32, u32, u32)>,
) -> String {
    let mut updated = if let (Some(m_start), Some(m_end)) = (xml.find("<monitors>"), xml.find("</monitors>")) {
        let section = &xml[m_start..m_end];
        if let (Some(c_start), Some(c_end)) = (section.find("<count>"), section.find("</count>")) {
            let mut out = String::with_capacity(xml.len() + 64);
            out.push_str(&xml[..m_start + c_start + "<count>".len()]);
            out.push_str(&monitor_count.to_string());
            out.push_str(&xml[m_start + c_end..]);
            out
        } else {
            xml.to_string()
        }
    } else {
        xml.to_string()
    };

    if let Some((w, h, hz)) = target_mode {
        let needle_wh = format!("<width>{w}</width>");
        let needle_h = format!("<height>{h}</height>");
        let needle_hz = format!("<refresh_rate>{hz}</refresh_rate>");
        let already_present = updated
            .split("<resolution>")
            .skip(1)
            .any(|seg| {
                let end = seg.find("</resolution>").unwrap_or(seg.len());
                let item = &seg[..end];
                item.contains(&needle_wh) && item.contains(&needle_h) && item.contains(&needle_hz)
            });
        if !already_present {
            let entry = format!(
                "        <resolution><width>{w}</width><height>{h}</height><refresh_rate>{hz}</refresh_rate></resolution>\n"
            );
            if let Some(pos) = updated.find("</resolutions>") {
                updated.insert_str(pos, &entry);
            } else if let Some(pos) = updated.find("</vdd_settings>") {
                updated.insert_str(
                    pos,
                    &format!("    <resolutions>\n{entry}    </resolutions>\n"),
                );
            }
        }
    }
    updated
}

#[cfg(test)]
mod vdd_xml_tests {
    use super::{
        decide_windows_display_topology, update_vdd_settings_xml_doc,
        WindowsDisplayTopologyAction,
    };

    #[test]
    fn windows_single_vdd_plan_table_reuses_and_resizes_in_place() {
        use super::{decide_windows_single_vdd_plan, WindowsSingleVddPlan};
        assert_eq!(
            decide_windows_single_vdd_plan(true, true, true, true),
            WindowsSingleVddPlan::ReuseDirectly
        );
        assert_eq!(
            decide_windows_single_vdd_plan(true, true, true, false),
            WindowsSingleVddPlan::ReuseDirectly
        );
        assert_eq!(
            decide_windows_single_vdd_plan(true, true, false, true),
            WindowsSingleVddPlan::ResizeOrAttachInPlace
        );
        assert_eq!(
            decide_windows_single_vdd_plan(true, false, true, true),
            WindowsSingleVddPlan::ResizeOrAttachInPlace
        );
        assert_eq!(
            decide_windows_single_vdd_plan(true, true, false, false),
            WindowsSingleVddPlan::RegisterModeAndResizeInPlace
        );
        assert_eq!(
            decide_windows_single_vdd_plan(false, false, false, false),
            WindowsSingleVddPlan::CreateSingleVdd
        );
    }

    #[test]
    fn updates_monitor_count_and_appends_custom_portrait_resolution_idempotently() {
        let base = r#"<vdd_settings>
    <monitors><count>0</count></monitors>
    <resolutions>
        <resolution><width>3840</width><height>2160</height><refresh_rate>60</refresh_rate></resolution>
    </resolutions>
</vdd_settings>"#;
        let step1 = update_vdd_settings_xml_doc(base, 2, Some((900, 1950, 60)));
        assert!(step1.contains("<count>2</count>"));
        assert!(step1.contains("<width>3840</width><height>2160</height>"));
        assert!(step1.contains("<width>900</width><height>1950</height><refresh_rate>60</refresh_rate>"));

        let step2 = update_vdd_settings_xml_doc(&step1, 2, Some((900, 1950, 60)));
        assert_eq!(step1, step2);

        let step3 = update_vdd_settings_xml_doc(&step2, 2, None);
        assert!(step3.contains("<count>2</count>"));
        assert!(step3.contains("<width>900</width><height>1950</height>"));
    }

    #[test]
    fn windows_display_topology_table_selects_expected_4k_promotion_action() {
        assert_eq!(
            decide_windows_display_topology(true, false, true, true),
            WindowsDisplayTopologyAction::KeepCurrentPrimary4k
        );
        assert_eq!(
            decide_windows_display_topology(false, false, true, true),
            WindowsDisplayTopologyAction::SwitchPhysicalTo4k
        );
        assert_eq!(
            decide_windows_display_topology(false, false, false, true),
            WindowsDisplayTopologyAction::PromoteVddPrimary4k
        );
        assert_eq!(
            decide_windows_display_topology(false, true, false, true),
            WindowsDisplayTopologyAction::PromoteVddPrimary4k
        );
        assert_eq!(
            decide_windows_display_topology(false, false, false, false),
            WindowsDisplayTopologyAction::KeepAsIs
        );
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    #[ignore = "requires exclusive interactive macOS WindowServer display slot"]
    fn creates_and_destroys_macos_virtual_display() {
        let vdisp = VirtualDisplay::create(1920, 1080, 220.0, true, 60)
            .expect("CGVirtualDisplay should be created on macOS");
        assert!(vdisp.display_id() > 0, "virtual display should have non-zero CGDirectDisplayID");
        let mut bounds = None;
        for _ in 0..25 {
            if let Some(b) = vdisp.bounds() {
                if b.width >= 320.0 && b.height >= 240.0 {
                    bounds = Some(b);
                    break;
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(30));
        }
        let b = bounds.expect("WindowServer should report valid bounds for virtual display");
        assert!(b.width >= 640.0 && b.height >= 360.0, "unexpected bounds: {b:?}");
        drop(vdisp);
    }
}
