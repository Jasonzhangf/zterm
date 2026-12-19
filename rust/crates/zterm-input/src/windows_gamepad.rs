//! Zero-dependency ViGEmBus (Nefarius Virtual Gamepad Emulation Bus) Xbox 360
//! kernel IOCTL client for Windows, plus cross-platform binary report layout tests.

pub const VIGEM_TARGET_TYPE_XBOX360_WIRED: u32 = 0;
pub const VIGEM_XUSB_VENDOR_ID: u16 = 0x045E;
pub const VIGEM_XUSB_PRODUCT_ID: u16 = 0x028E;
pub const VIGEM_COMMON_VERSION: u32 = 0x0001;

pub const IOCTL_VIGEM_PLUGIN_TARGET: u32 = 0x002A_A004;
pub const IOCTL_VIGEM_UNPLUG_TARGET: u32 = 0x002A_A008;
pub const IOCTL_VIGEM_CHECK_VERSION: u32 = 0x002A_A00C;
pub const IOCTL_VIGEM_WAIT_DEVICE_READY: u32 = 0x002A_A010;
pub const IOCTL_XUSB_SUBMIT_REPORT: u32 = 0x002A_A808;

#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VigemCheckVersion {
    pub size: u32,
    pub version: u32,
}

#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VigemPluginTarget {
    pub size: u32,
    pub serial_no: u32,
    pub target_type: u32,
    pub vendor_id: u16,
    pub product_id: u16,
}

#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VigemUnplugTarget {
    pub size: u32,
    pub serial_no: u32,
}

#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VigemWaitDeviceReady {
    pub size: u32,
    pub serial_no: u32,
}

#[repr(C)]
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct XusbReport {
    pub w_buttons: u16,
    pub b_left_trigger: u8,
    pub b_right_trigger: u8,
    pub s_thumb_lx: i16,
    pub s_thumb_ly: i16,
    pub s_thumb_rx: i16,
    pub s_thumb_ry: i16,
}

#[repr(C)]
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct XusbSubmitReport {
    pub size: u32,
    pub serial_no: u32,
    pub report: XusbReport,
}

#[cfg(not(target_os = "windows"))]
pub fn is_virtual_gamepad_available() -> bool {
    false
}

#[cfg(target_os = "windows")]
mod win_impl {
    use super::*;
    use std::ffi::c_void;

    const MAX_PADS: usize = 4;
    // Offset serial numbers so zterm virtual pads don't collide with serial 1..4
    // if another ViGEm client happens to be open on the host.
    const SERIAL_BASE: u32 = 101;

    const GENERIC_READ: u32 = 0x8000_0000;
    const GENERIC_WRITE: u32 = 0x4000_0000;
    const FILE_SHARE_READ: u32 = 0x0000_0001;
    const FILE_SHARE_WRITE: u32 = 0x0000_0002;
    const OPEN_EXISTING: u32 = 3;
    const FILE_ATTRIBUTE_NORMAL: u32 = 0x0000_0080;
    const INVALID_HANDLE_VALUE: isize = -1;
    const DIGCF_PRESENT: u32 = 0x0000_0002;
    const DIGCF_DEVICEINTERFACE: u32 = 0x0000_0010;
    const FALLBACK_VIGEM_PATH: &str = r"\\?\ROOT#SYSTEM#0002#{96e42b22-f5e9-42f8-b043-ed0f932f014f}";

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Guid {
        data1: u32,
        data2: u16,
        data3: u16,
        data4: [u8; 8],
    }

    const GUID_DEVINTERFACE_VIGEMBUS: Guid = Guid {
        data1: 0x96E4_2B22,
        data2: 0xF5E9,
        data3: 0x42F8,
        data4: [0xB0, 0x43, 0xED, 0x0F, 0x93, 0x2F, 0x01, 0x4F],
    };

    #[repr(C)]
    struct SpDeviceInterfaceData {
        cb_size: u32,
        interface_class_guid: Guid,
        flags: u32,
        reserved: usize,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateFileW(
            lp_file_name: *const u16,
            dw_desired_access: u32,
            dw_share_mode: u32,
            lp_security_attributes: *const c_void,
            dw_creation_disposition: u32,
            dw_flags_and_attributes: u32,
            h_template_file: isize,
        ) -> isize;
        fn DeviceIoControl(
            h_device: isize,
            dw_io_control_code: u32,
            lp_in_buffer: *const c_void,
            n_in_buffer_size: u32,
            lp_out_buffer: *mut c_void,
            n_out_buffer_size: u32,
            lp_bytes_returned: *mut u32,
            lp_overlapped: *mut c_void,
        ) -> i32;
        fn CloseHandle(h_object: isize) -> i32;
        fn GetLastError() -> u32;
    }

    #[link(name = "setupapi")]
    extern "system" {
        fn SetupDiGetClassDevsW(
            class_guid: *const Guid,
            enumerator: *const u16,
            hwnd_parent: isize,
            flags: u32,
        ) -> isize;
        fn SetupDiEnumDeviceInterfaces(
            device_info_set: isize,
            device_info_data: *const c_void,
            interface_class_guid: *const Guid,
            member_index: u32,
            device_interface_data: *mut SpDeviceInterfaceData,
        ) -> i32;
        fn SetupDiGetDeviceInterfaceDetailW(
            device_info_set: isize,
            device_interface_data: *const SpDeviceInterfaceData,
            device_interface_detail_data: *mut u8,
            device_interface_detail_data_size: u32,
            required_size: *mut u32,
            device_info_data: *mut c_void,
        ) -> i32;
        fn SetupDiDestroyDeviceInfoList(device_info_set: isize) -> i32;
    }

    fn discover_vigembus_path() -> Vec<u16> {
        unsafe {
            let dev_info = SetupDiGetClassDevsW(
                &GUID_DEVINTERFACE_VIGEMBUS,
                std::ptr::null(),
                0,
                DIGCF_PRESENT | DIGCF_DEVICEINTERFACE,
            );
            if dev_info != INVALID_HANDLE_VALUE {
                let mut if_data = SpDeviceInterfaceData {
                    cb_size: std::mem::size_of::<SpDeviceInterfaceData>() as u32,
                    interface_class_guid: GUID_DEVINTERFACE_VIGEMBUS,
                    flags: 0,
                    reserved: 0,
                };
                if SetupDiEnumDeviceInterfaces(
                    dev_info,
                    std::ptr::null(),
                    &GUID_DEVINTERFACE_VIGEMBUS,
                    0,
                    &mut if_data,
                ) != 0
                {
                    let mut required: u32 = 0;
                    let _ = SetupDiGetDeviceInterfaceDetailW(
                        dev_info,
                        &if_data,
                        std::ptr::null_mut(),
                        0,
                        &mut required,
                        std::ptr::null_mut(),
                    );
                    if required > 4 {
                        let mut buf = vec![0u8; required as usize];
                        // sizeof(SP_DEVICE_INTERFACE_DETAIL_DATA_W) header on x64 is 8 bytes (cbSize u32 = 8),
                        // on x86 is 6 bytes (cbSize u32 = 6).
                        let cb_size: u32 = if std::mem::size_of::<usize>() == 8 { 8 } else { 6 };
                        buf[..4].copy_from_slice(&cb_size.to_le_bytes());
                        if SetupDiGetDeviceInterfaceDetailW(
                            dev_info,
                            &if_data,
                            buf.as_mut_ptr(),
                            required,
                            &mut required,
                            std::ptr::null_mut(),
                        ) != 0
                        {
                            let wide_bytes = &buf[4..];
                            let mut wides: Vec<u16> = wide_bytes
                                .chunks_exact(2)
                                .map(|c| u16::from_le_bytes([c[0], c[1]]))
                                .take_while(|&u| u != 0)
                                .collect();
                            wides.push(0);
                            let _ = SetupDiDestroyDeviceInfoList(dev_info);
                            if wides.len() > 1 {
                                return wides;
                            }
                        }
                    }
                }
                let _ = SetupDiDestroyDeviceInfoList(dev_info);
            }
        }
        FALLBACK_VIGEM_PATH.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn ioctl_in<T>(handle: isize, code: u32, payload: &T) -> Result<(), u32> {
        let mut returned: u32 = 0;
        let ok = unsafe {
            DeviceIoControl(
                handle,
                code,
                (payload as *const T).cast::<c_void>(),
                std::mem::size_of::<T>() as u32,
                std::ptr::null_mut(),
                0,
                &mut returned,
                std::ptr::null_mut(),
            )
        };
        if ok != 0 {
            Ok(())
        } else {
            Err(unsafe { GetLastError() })
        }
    }

    fn open_bus_handle() -> Option<isize> {
        let path = discover_vigembus_path();
        let h = unsafe {
            CreateFileW(
                path.as_ptr(),
                GENERIC_READ | GENERIC_WRITE,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                std::ptr::null(),
                OPEN_EXISTING,
                FILE_ATTRIBUTE_NORMAL,
                0,
            )
        };
        if h == INVALID_HANDLE_VALUE {
            return None;
        }
        let check = VigemCheckVersion {
            size: std::mem::size_of::<VigemCheckVersion>() as u32,
            version: VIGEM_COMMON_VERSION,
        };
        if ioctl_in(h, IOCTL_VIGEM_CHECK_VERSION, &check).is_err() {
            unsafe {
                let _ = CloseHandle(h);
            }
            return None;
        }
        Some(h)
    }

    pub fn is_virtual_gamepad_available() -> bool {
        if let Some(h) = open_bus_handle() {
            unsafe {
                let _ = CloseHandle(h);
            }
            return true;
        }
        false
    }

    pub struct VigemGamepadManager {
        bus_handle: Option<isize>,
        plugged: [bool; MAX_PADS],
        logged_open_failure: bool,
        logged_first_report: [bool; MAX_PADS],
    }

    impl VigemGamepadManager {
        pub fn new() -> Self {
            Self {
                bus_handle: None,
                plugged: [false; MAX_PADS],
                logged_open_failure: false,
                logged_first_report: [false; MAX_PADS],
            }
        }

        fn ensure_bus(&mut self) -> Option<isize> {
            if let Some(h) = self.bus_handle {
                return Some(h);
            }
            match open_bus_handle() {
                Some(h) => {
                    self.logged_open_failure = false;
                    self.bus_handle = Some(h);
                    Some(h)
                }
                None => {
                    if !self.logged_open_failure {
                        self.logged_open_failure = true;
                        tracing::warn!("ViGEmBus unavailable: dropping gamepad input (is ViGEmBus driver installed/running?)");
                    }
                    None
                }
            }
        }

        fn plugin_slot(&mut self, slot: usize) -> Option<isize> {
            let h = self.ensure_bus()?;
            if self.plugged[slot] {
                return Some(h);
            }
            let serial_no = SERIAL_BASE + slot as u32;
            let plug = VigemPluginTarget {
                size: std::mem::size_of::<VigemPluginTarget>() as u32,
                serial_no,
                target_type: VIGEM_TARGET_TYPE_XBOX360_WIRED,
                vendor_id: VIGEM_XUSB_VENDOR_ID,
                product_id: VIGEM_XUSB_PRODUCT_ID,
            };
            if let Err(err) = ioctl_in(h, IOCTL_VIGEM_PLUGIN_TARGET, &plug) {
                tracing::warn!(slot, serial_no, err, "ViGEmBus plugin Xbox 360 target failed");
                return None;
            }
            let wait = VigemWaitDeviceReady {
                size: std::mem::size_of::<VigemWaitDeviceReady>() as u32,
                serial_no,
            };
            if let Err(err) = ioctl_in(h, IOCTL_VIGEM_WAIT_DEVICE_READY, &wait) {
                tracing::warn!(slot, serial_no, err, "ViGEmBus wait device ready failed");
                let unplug = VigemUnplugTarget {
                    size: std::mem::size_of::<VigemUnplugTarget>() as u32,
                    serial_no,
                };
                let _ = ioctl_in(h, IOCTL_VIGEM_UNPLUG_TARGET, &unplug);
                return None;
            }
            self.plugged[slot] = true;
            tracing::info!(slot, serial_no, "ViGEmBus virtual Xbox 360 controller plugged in");
            Some(h)
        }

        fn unplug_slot(&mut self, slot: usize) {
            if !self.plugged[slot] {
                return;
            }
            let Some(h) = self.bus_handle else {
                self.plugged[slot] = false;
                return;
            };
            let serial_no = SERIAL_BASE + slot as u32;
            let zero = XusbSubmitReport {
                size: std::mem::size_of::<XusbSubmitReport>() as u32,
                serial_no,
                report: XusbReport::default(),
            };
            let _ = ioctl_in(h, IOCTL_XUSB_SUBMIT_REPORT, &zero);
            let unplug = VigemUnplugTarget {
                size: std::mem::size_of::<VigemUnplugTarget>() as u32,
                serial_no,
            };
            let _ = ioctl_in(h, IOCTL_VIGEM_UNPLUG_TARGET, &unplug);
            self.plugged[slot] = false;
            tracing::info!(slot, serial_no, "ViGEmBus virtual Xbox 360 controller unplugged");
        }

        pub fn submit_report(&mut self, pad_index: u8, connected: bool, report: XusbReport) {
            let slot = (pad_index as usize).min(MAX_PADS - 1);
            if !connected {
                self.unplug_slot(slot);
                return;
            }
            let Some(h) = self.plugin_slot(slot) else {
                return;
            };
            let serial_no = SERIAL_BASE + slot as u32;
            let submit = XusbSubmitReport {
                size: std::mem::size_of::<XusbSubmitReport>() as u32,
                serial_no,
                report,
            };
            if let Err(err) = ioctl_in(h, IOCTL_XUSB_SUBMIT_REPORT, &submit) {
                tracing::warn!(slot, serial_no, err, "ViGEmBus submit report failed; resetting slot");
                self.plugged[slot] = false;
                self.logged_first_report[slot] = false;
            } else if !self.logged_first_report[slot] {
                self.logged_first_report[slot] = true;
                tracing::info!(slot, serial_no, "ViGEmBus first gamepad report applied");
            }
        }

        pub fn release_all(&mut self) {
            for slot in 0..MAX_PADS {
                if self.plugged[slot] {
                    self.unplug_slot(slot);
                }
            }
        }
    }

    impl Drop for VigemGamepadManager {
        fn drop(&mut self) {
            self.release_all();
            if let Some(h) = self.bus_handle.take() {
                unsafe {
                    let _ = CloseHandle(h);
                }
            }
        }
    }
}

#[cfg(target_os = "windows")]
pub use win_impl::{is_virtual_gamepad_available, VigemGamepadManager};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vigem_ioctl_structs_match_kernel_abi_sizes() {
        assert_eq!(std::mem::size_of::<VigemCheckVersion>(), 8);
        assert_eq!(std::mem::size_of::<VigemPluginTarget>(), 16);
        assert_eq!(std::mem::size_of::<VigemUnplugTarget>(), 8);
        assert_eq!(std::mem::size_of::<VigemWaitDeviceReady>(), 8);
        assert_eq!(std::mem::size_of::<XusbReport>(), 12);
        assert_eq!(std::mem::size_of::<XusbSubmitReport>(), 20);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_vigembus_live_plugin_submit_unplug_roundtrip() {
        if !is_virtual_gamepad_available() {
            return;
        }
        let mut mgr = VigemGamepadManager::new();
        mgr.submit_report(
            3,
            true,
            XusbReport {
                w_buttons: 0x1000,
                b_left_trigger: 0,
                b_right_trigger: 255,
                s_thumb_lx: 12000,
                s_thumb_ly: 0,
                s_thumb_rx: 0,
                s_thumb_ry: 0,
            },
        );
        mgr.release_all();
    }
}
