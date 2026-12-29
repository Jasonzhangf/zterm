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
    pub has_user_interaction: bool,
    pub video_paused: bool,
}

#[derive(Debug, Clone, Copy)]
struct VirtualDisplaySubscriberRankRule {
    when: fn(&VirtualDisplaySubscriberRankFacts) -> bool,
    priority_tier: u8,
}

// Latest user-operated device authority:
// Tier 0: active (unpaused) subscriber with real user interaction (tie-break: newest last_user_interaction_ms)
// Tier 1: active (unpaused) subscriber with no interaction yet (tie-break: newest last_active_ms)
// Tier 2: paused subscriber with real user interaction (tie-break: newest last_user_interaction_ms)
// Tier 3: paused subscriber with no interaction yet (tie-break: newest last_active_ms)
fn pick_first_ordered<R, V: Copy>(
    rules: &[R],
    matches: impl Fn(&R) -> bool,
    value: impl Fn(&R) -> V,
    label: &'static str,
) -> V {
    appsdk_table_engine::decide(rules, appsdk_table_engine::Mode::Ordered, matches, |row| {
        Ok(value(row))
    })
    .expect(label)[0]
}

pub(crate) fn rank_virtual_display_subscriber(facts: VirtualDisplaySubscriberRankFacts) -> u8 {
    pick_first_ordered(
        VIRTUAL_DISPLAY_RESIZE_POLICY_RULES,
        |row| (row.when)(&facts),
        |row| row.priority_tier,
        "complete virtual display resize policy rules",
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) struct VirtualDisplayInteractionFacts {
    pub is_click: bool,
    pub is_pointer_down: bool,
    pub is_pointer_drag: bool,
    pub is_scroll: bool,
    pub is_key_down: bool,
    pub is_text_or_paste: bool,
    pub is_gamepad_button: bool,
    pub is_manual_connect: bool,
}

#[derive(Debug, Clone, Copy)]
struct VirtualDisplayInteractionRule {
    when: fn(&VirtualDisplayInteractionFacts) -> bool,
    should_claim: bool,
}

pub(crate) fn should_claim_virtual_display_user_operation(
    facts: VirtualDisplayInteractionFacts,
) -> bool {
    pick_first_ordered(
        VIRTUAL_DISPLAY_INTERACTION_EVENT_RULES,
        |row| (row.when)(&facts),
        |row| row.should_claim,
        "complete virtual display interaction rules",
    )
}

pub(crate) fn should_claim_virtual_display_for_stream_start(
    manual_connect: bool,
    has_virtual_size: bool,
) -> bool {
    has_virtual_size
        && should_claim_virtual_display_user_operation(VirtualDisplayInteractionFacts {
            is_manual_connect: manual_connect,
            ..Default::default()
        })
}
