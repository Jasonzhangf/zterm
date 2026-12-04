use base64::Engine as _;
use std::ffi::c_void;
use std::sync::Mutex;
use zterm_protocol::VirtualMicStatePayload;

#[cfg(target_os = "macos")]
extern "C" {
    fn zterm_vmic_is_available() -> bool;
    fn zterm_vmic_open(sample_rate: u32, channels: u32) -> *mut c_void;
    fn zterm_vmic_write_pcm16(handle: *mut c_void, samples: *const i16, count: usize);
    fn zterm_vmic_close(handle: *mut c_void);
}

#[cfg(not(target_os = "macos"))]
unsafe fn zterm_vmic_is_available() -> bool { false }
#[cfg(not(target_os = "macos"))]
unsafe fn zterm_vmic_open(_sample_rate: u32, _channels: u32) -> *mut c_void { std::ptr::null_mut() }
#[cfg(not(target_os = "macos"))]
unsafe fn zterm_vmic_write_pcm16(_handle: *mut c_void, _samples: *const i16, _count: usize) {}
#[cfg(not(target_os = "macos"))]
unsafe fn zterm_vmic_close(_handle: *mut c_void) {}

struct ActiveMic {
    owner_id: String,
    sample_rate: u32,
    handle: *mut c_void,
}

unsafe impl Send for ActiveMic {}

pub struct VirtualMicManager {
    inner: Mutex<Option<ActiveMic>>,
}

impl VirtualMicManager {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(None),
        }
    }

    pub fn is_available(&self) -> bool {
        unsafe { zterm_vmic_is_available() }
    }

    pub fn start(&self, owner_id: &str, sample_rate: u32) -> VirtualMicStatePayload {
        if !self.is_available() {
            return VirtualMicStatePayload {
                active: false,
                owner_self: false,
                backend: Some("none".to_string()),
                device_name: None,
                sample_rate: Some(sample_rate),
                error: Some("BlackHole virtual microphone driver not found".to_string()),
            };
        }
        let mut guard = self.inner.lock().unwrap();
        if let Some(active) = guard.as_ref() {
            if active.owner_id != owner_id {
                return VirtualMicStatePayload {
                    active: true,
                    owner_self: false,
                    backend: Some("blackhole".to_string()),
                    device_name: Some("BlackHole 2ch".to_string()),
                    sample_rate: Some(active.sample_rate),
                    error: Some("Virtual microphone is currently in use by another client".to_string()),
                };
            }
            return VirtualMicStatePayload {
                active: true,
                owner_self: true,
                backend: Some("blackhole".to_string()),
                device_name: Some("BlackHole 2ch".to_string()),
                sample_rate: Some(active.sample_rate),
                error: None,
            };
        }

        let sr = sample_rate.clamp(8000, 48000);
        let handle = unsafe { zterm_vmic_open(sr, 2) };
        if handle.is_null() {
            return VirtualMicStatePayload {
                active: false,
                owner_self: false,
                backend: Some("blackhole".to_string()),
                device_name: Some("BlackHole 2ch".to_string()),
                sample_rate: Some(sr),
                error: Some("Failed to open BlackHole AudioUnit".to_string()),
            };
        }
        *guard = Some(ActiveMic {
            owner_id: owner_id.to_string(),
            sample_rate: sr,
            handle,
        });
        VirtualMicStatePayload {
            active: true,
            owner_self: true,
            backend: Some("blackhole".to_string()),
            device_name: Some("BlackHole 2ch".to_string()),
            sample_rate: Some(sr),
            error: None,
        }
    }

    pub fn push_audio_base64(&self, owner_id: &str, data_base64: &str) {
        let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(data_base64) else {
            return;
        };
        if bytes.len() < 2 {
            return;
        }
        let guard = self.inner.lock().unwrap();
        let Some(active) = guard.as_ref() else {
            return;
        };
        if active.owner_id != owner_id {
            return;
        }
        let sample_count = bytes.len() / 2;
        let mut samples = Vec::with_capacity(sample_count);
        for chunk in bytes.chunks_exact(2) {
            samples.push(i16::from_le_bytes([chunk[0], chunk[1]]));
        }
        unsafe {
            zterm_vmic_write_pcm16(active.handle, samples.as_ptr(), samples.len());
        }
    }

    pub fn stop(&self, owner_id: &str) -> VirtualMicStatePayload {
        let mut guard = self.inner.lock().unwrap();
        if let Some(active) = guard.as_ref() {
            if active.owner_id == owner_id {
                if let Some(old) = guard.take() {
                    unsafe { zterm_vmic_close(old.handle) };
                }
            }
        }
        VirtualMicStatePayload {
            active: false,
            owner_self: false,
            backend: Some(if self.is_available() { "blackhole" } else { "none" }.to_string()),
            device_name: Some("BlackHole 2ch".to_string()),
            sample_rate: Some(16000),
            error: None,
        }
    }
}

impl Drop for VirtualMicManager {
    fn drop(&mut self) {
        let mut guard = self.inner.lock().unwrap();
        if let Some(old) = guard.take() {
            unsafe { zterm_vmic_close(old.handle) };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_and_opens_blackhole_virtual_mic() {
        let mgr = VirtualMicManager::new();
        if !mgr.is_available() {
            println!("BlackHole not installed, skipping live open");
            return;
        }
        let s1 = mgr.start("c1", 16000);
        assert!(s1.active && s1.owner_self, "err={:?}", s1.error);
        let s2 = mgr.start("c2", 16000);
        assert!(!s2.owner_self && s2.error.is_some());
        let silence = base64::engine::general_purpose::STANDARD.encode(vec![0u8; 640]);
        mgr.push_audio_base64("c1", &silence);
        let stopped = mgr.stop("c1");
        assert!(!stopped.active);
    }
}
