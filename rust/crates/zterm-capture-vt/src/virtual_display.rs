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

#[cfg(not(target_os = "macos"))]
pub struct VirtualDisplay;

#[cfg(not(target_os = "macos"))]
impl VirtualDisplay {
    pub fn create(
        _width_px: u32,
        _height_px: u32,
        _ppi: f64,
        _hi_dpi: bool,
        _refresh_hz: u32,
    ) -> Option<Self> {
        None
    }

    pub fn display_id(&self) -> u32 {
        0
    }

    pub fn bounds(&self) -> Option<VirtualDisplayBounds> {
        None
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
