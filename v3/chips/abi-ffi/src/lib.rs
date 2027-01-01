//! Minimal Phase 2 C-ABI boundary skeleton for future iOS / HarmonyOS bindings.
//!
//! Exposes only:
//! - ABI version handshake (`zterm_v3_ffi_abi_version`, `zterm_v3_ffi_version_info`,
//!   `zterm_v3_ffi_handshake_major`) wired directly to `zterm-v3-protocol` constants.
//! - Stable `#[repr(i32)]` error code contract (`ZtermFfiStatus`).
//! - Opaque handle type contract (`ZtermFfiHandle`) with fail-closed Phase 2 release hook.
//!
//! No speculative Phase 2 business logic lives here.

use zterm_v3_protocol::{PROTOCOL_MAJOR_VERSION, REX_API_REVISION};

/// Stable C-ABI surface revision for `zterm-v3-abi-ffi`.
pub const FFI_ABI_VERSION: u32 = 1;

/// C-ABI status codes returned by every `zterm_v3_ffi_*` entrypoint.
#[repr(i32)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ZtermFfiStatus {
    Ok = 0,
    InvalidArgument = -1,
    NullPointer = -2,
    VersionMismatch = -3,
    NotImplementedPhase2 = -4,
}

/// Wire and ABI version tuple returned during host handshake.
#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ZtermFfiVersionInfo {
    pub abi_version: u32,
    pub protocol_major: u16,
    pub _reserved: u16,
    pub rex_api_revision: u32,
}

/// Opaque runtime handle contract reserved for Phase 2 iOS / HarmonyOS hosts.
#[repr(C)]
pub struct ZtermFfiHandle {
    _private: [u8; 0],
}

/// Returns the immutable C-ABI version (`FFI_ABI_VERSION`).
#[no_mangle]
pub extern "C" fn zterm_v3_ffi_abi_version() -> u32 {
    FFI_ABI_VERSION
}

/// Writes the authoritative ABI, wire protocol major, and Rex revision into `out`.
///
/// # Safety
/// `out` must be either null (returns `NullPointer`) or point to valid, aligned,
/// writable storage for one `ZtermFfiVersionInfo`.
#[no_mangle]
pub unsafe extern "C" fn zterm_v3_ffi_version_info(out: *mut ZtermFfiVersionInfo) -> i32 {
    if out.is_null() {
        return ZtermFfiStatus::NullPointer as i32;
    }
    let info = ZtermFfiVersionInfo {
        abi_version: FFI_ABI_VERSION,
        protocol_major: PROTOCOL_MAJOR_VERSION,
        _reserved: 0,
        rex_api_revision: REX_API_REVISION,
    };
    unsafe {
        out.write(info);
    }
    ZtermFfiStatus::Ok as i32
}

/// Fail-closed check matching peer protocol major version and Rex API revision.
#[no_mangle]
pub extern "C" fn zterm_v3_ffi_handshake_major(peer_major: u16, peer_rex_revision: u32) -> i32 {
    if peer_major != PROTOCOL_MAJOR_VERSION || peer_rex_revision != REX_API_REVISION {
        return ZtermFfiStatus::VersionMismatch as i32;
    }
    ZtermFfiStatus::Ok as i32
}

/// Opaque handle release contract reserved for Phase 2 runtime ownership.
///
/// # Safety
/// `handle` must be null (returns `NullPointer`) or a valid handle pointer once
/// Phase 2 constructors are introduced.
#[no_mangle]
pub unsafe extern "C" fn zterm_v3_ffi_handle_release(handle: *mut ZtermFfiHandle) -> i32 {
    if handle.is_null() {
        return ZtermFfiStatus::NullPointer as i32;
    }
    ZtermFfiStatus::NotImplementedPhase2 as i32
}

#[cfg(test)]
mod tests {
    use super::*;
    use core::mem::MaybeUninit;

    #[test]
    fn ffi_reports_authoritative_versions_and_handles_null() {
        assert_eq!(zterm_v3_ffi_abi_version(), FFI_ABI_VERSION);
        assert_eq!(
            unsafe { zterm_v3_ffi_version_info(core::ptr::null_mut()) },
            ZtermFfiStatus::NullPointer as i32
        );

        let mut slot = MaybeUninit::<ZtermFfiVersionInfo>::uninit();
        let rc = unsafe { zterm_v3_ffi_version_info(slot.as_mut_ptr()) };
        assert_eq!(rc, ZtermFfiStatus::Ok as i32);
        let info = unsafe { slot.assume_init() };
        assert_eq!(info.abi_version, 1);
        assert_eq!(info.protocol_major, PROTOCOL_MAJOR_VERSION);
        assert_eq!(info.rex_api_revision, REX_API_REVISION);
    }

    #[test]
    fn ffi_handshake_is_fail_closed() {
        assert_eq!(
            zterm_v3_ffi_handshake_major(PROTOCOL_MAJOR_VERSION, REX_API_REVISION),
            ZtermFfiStatus::Ok as i32
        );
        assert_eq!(
            zterm_v3_ffi_handshake_major(PROTOCOL_MAJOR_VERSION - 1, REX_API_REVISION),
            ZtermFfiStatus::VersionMismatch as i32
        );
        assert_eq!(
            zterm_v3_ffi_handshake_major(PROTOCOL_MAJOR_VERSION, REX_API_REVISION + 1),
            ZtermFfiStatus::VersionMismatch as i32
        );
    }

    #[test]
    fn ffi_handle_release_skeleton_fails_closed() {
        assert_eq!(
            unsafe { zterm_v3_ffi_handle_release(core::ptr::null_mut()) },
            ZtermFfiStatus::NullPointer as i32
        );
        let mut fake = 0u8;
        let ptr = (&mut fake as *mut u8).cast::<ZtermFfiHandle>();
        assert_eq!(
            unsafe { zterm_v3_ffi_handle_release(ptr) },
            ZtermFfiStatus::NotImplementedPhase2 as i32
        );
    }
}
