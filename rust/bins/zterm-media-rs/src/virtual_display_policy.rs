//! Pure virtual display restore/move/resize policy tables.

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


// @table:decisions object=VirtualDisplayRestore module=virtual_display
pub(crate) const VIRTUAL_DISPLAY_RESTORE_RULES: &[(VirtualDisplayRestoreFacts, VirtualDisplayRestoreAction)] = &[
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

// @table:decisions id=virtual_display.move_app_to_display_rules object=VirtualDisplay module=virtual_display
pub(crate) const MOVE_APP_TO_DISPLAY_RULES: &[(MoveAppToDisplayFacts, MoveAppToDisplayAction)] = &[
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
// @table:decisions id=virtual_display.virtual_display_resize_policy_rules object=VirtualDisplay module=virtual_display
pub(crate) const VIRTUAL_DISPLAY_RESIZE_POLICY_RULES: &[VirtualDisplaySubscriberRankRule] = &[
    VirtualDisplaySubscriberRankRule {
        when: |f| !f.video_paused,
        priority_tier: 0,
    },
    VirtualDisplaySubscriberRankRule {
        when: |_| true,
        priority_tier: 0,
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
