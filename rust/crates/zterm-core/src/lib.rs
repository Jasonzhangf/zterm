pub mod workspace;
pub mod workspace_display;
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
#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn step_workspace_new_tab(step: u32, action: u32) -> u32 {
    use workspace::{step_new_tab, NewTabAction as Action, NewTabStep as Step};
    let current = match step {
        0 => Step::Type,
        1 => Step::Host,
        2 => Step::Opened,
        3 => Step::Cancelled,
        4 => Step::StreamHost,
        _ => return Step::Cancelled as u32,
    };
    let action = match action {
        0 => Action::ChooseTerminal,
        1 => Action::HostCommitted,
        2 => Action::Back,
        3 => Action::Cancel,
        4 => Action::ChooseStream,
        _ => return current as u32,
    };
    step_new_tab(current, action) as u32
}
