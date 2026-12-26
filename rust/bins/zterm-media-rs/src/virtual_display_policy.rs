//! Pure virtual display restore/move/resize policy tables.

include!("generated/virtual_display_policy_tables.rs");
use pipeline_runtime::operators::lut;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) struct VirtualDisplayRestoreFacts {
    pub(crate) has_orig_bounds: bool,
    pub(crate) was_minimized: bool,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) struct VirtualDisplayRestoreAction {
    pub(crate) restore_orig_bounds: bool,
    pub(crate) minimize_after_restore: bool,
}



pub(crate) fn resolve_virtual_display_restore(
    has_orig_bounds: bool,
    was_minimized: bool,
) -> VirtualDisplayRestoreAction {
    let facts = VirtualDisplayRestoreFacts {
        has_orig_bounds,
        was_minimized,
    };
    lut::lookup_value(VIRTUAL_DISPLAY_RESTORE_RULES, &facts)
        .ok()
        .flatten()
        .unwrap_or(VirtualDisplayRestoreAction {
            restore_orig_bounds: false,
            minimize_after_restore: true,
        })
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) struct MoveAppToDisplayFacts {
    pub(crate) is_virtual_display: bool,
    pub(crate) requested_fullscreen: bool,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) struct MoveAppToDisplayAction {
    pub(crate) fill_display: bool,
    pub(crate) track_virtual_restore: bool,
}


pub(crate) fn resolve_move_app_to_display(
    is_virtual_display: bool,
    requested_fullscreen: bool,
) -> MoveAppToDisplayAction {
    let facts = MoveAppToDisplayFacts {
        is_virtual_display,
        requested_fullscreen,
    };
    lut::lookup_value(MOVE_APP_TO_DISPLAY_RULES, &facts)
        .ok()
        .flatten()
        .unwrap_or(MoveAppToDisplayAction {
            fill_display: requested_fullscreen,
            track_virtual_restore: is_virtual_display,
        })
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

// Last-writer-wins virtual display resolution policy: whoever requested a size change most recently takes effect.

pub(crate) fn rank_virtual_display_subscriber(facts: VirtualDisplaySubscriberRankFacts) -> u8 {
    appsdk_table_engine::decide(
        VIRTUAL_DISPLAY_RESIZE_POLICY_RULES,
        appsdk_table_engine::Mode::Ordered,
        |row| (row.when)(&facts),
        |row| Ok(row.priority_tier),
    )
    .expect("complete virtual display resize policy rules")[0]
}
