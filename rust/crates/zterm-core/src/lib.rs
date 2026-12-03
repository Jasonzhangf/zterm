pub mod workspace;
pub mod workspace_profile;

#[cfg(target_arch = "wasm32")]
mod workspace_profile_wasm;

#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn resolve_workspace_focus(
    candidate_count: u32,
    requested_index: i32,
    restore: bool,
) -> i32 {
    use workspace::{resolve_focus, FocusIntent};

    let requested = usize::try_from(requested_index).ok();
    let intent = if restore {
        FocusIntent::Restore
    } else {
        FocusIntent::Activate
    };
    resolve_focus(candidate_count as usize, requested, intent).map_or(-1, |index| index as i32)
}
