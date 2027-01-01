// @chip:circuit-pure
use pipeline_runtime::operators::{
    arith, cmp,
    flag_lut::{FlagRow, FlagRowPolicy, ANY, IS, NOT},
    fsm::{EnabledOp, EnabledOpRow, TransitionRow},
    mux,
};
use zterm_v3_l0::{decide_flag_priority, project_enabled_ops, step_fsm, FsmPolicyTable};

pub const SCROLL_FSM_CHIP_ID: &str = "l1.terminal_buffer.scroll_fsm";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScrollMode {
    Follow,
    Reading,
    PausedHidden,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScrollEvent {
    UserScrollUp,
    UserJumpBottom,
    TailAppended,
    ViewportResized,
    TabDeactivated,
    TabActivated,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScrollAction {
    SnapToTail,
    HoldReadingAnchor,
    RecomputeWindow,
    PauseBodyDemand,
    ResumeTailDemand,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScrollOp {
    AutoFollow,
    JumpToBottom,
    ScrollHistory,
    RequestVisibleGap,
}

// @table:transitions id=zterm_v3_l1_terminal_buffer.scroll_transitions
pub const SCROLL_TRANSITIONS: &[TransitionRow<ScrollMode, ScrollEvent, ScrollAction>] = &[
    TransitionRow { from: ScrollMode::Follow, on: ScrollEvent::UserScrollUp, to: ScrollMode::Reading, action: ScrollAction::HoldReadingAnchor },
    TransitionRow { from: ScrollMode::Follow, on: ScrollEvent::UserJumpBottom, to: ScrollMode::Follow, action: ScrollAction::SnapToTail },
    TransitionRow { from: ScrollMode::Follow, on: ScrollEvent::TailAppended, to: ScrollMode::Follow, action: ScrollAction::SnapToTail },
    TransitionRow { from: ScrollMode::Follow, on: ScrollEvent::ViewportResized, to: ScrollMode::Follow, action: ScrollAction::RecomputeWindow },
    TransitionRow { from: ScrollMode::Follow, on: ScrollEvent::TabDeactivated, to: ScrollMode::PausedHidden, action: ScrollAction::PauseBodyDemand },
    TransitionRow { from: ScrollMode::Reading, on: ScrollEvent::UserScrollUp, to: ScrollMode::Reading, action: ScrollAction::HoldReadingAnchor },
    TransitionRow { from: ScrollMode::Reading, on: ScrollEvent::UserJumpBottom, to: ScrollMode::Follow, action: ScrollAction::SnapToTail },
    TransitionRow { from: ScrollMode::Reading, on: ScrollEvent::TailAppended, to: ScrollMode::Reading, action: ScrollAction::HoldReadingAnchor },
    TransitionRow { from: ScrollMode::Reading, on: ScrollEvent::ViewportResized, to: ScrollMode::Reading, action: ScrollAction::RecomputeWindow },
    TransitionRow { from: ScrollMode::Reading, on: ScrollEvent::TabDeactivated, to: ScrollMode::PausedHidden, action: ScrollAction::PauseBodyDemand },
    TransitionRow { from: ScrollMode::PausedHidden, on: ScrollEvent::TabActivated, to: ScrollMode::Follow, action: ScrollAction::ResumeTailDemand },
    TransitionRow { from: ScrollMode::PausedHidden, on: ScrollEvent::TailAppended, to: ScrollMode::PausedHidden, action: ScrollAction::PauseBodyDemand },
    TransitionRow { from: ScrollMode::PausedHidden, on: ScrollEvent::UserJumpBottom, to: ScrollMode::Follow, action: ScrollAction::SnapToTail },
];

// Companion enabled-operations projection for `DEFAULT_SCROLL_FSM_POLICY`.
pub const SCROLL_ENABLED_OPS: &[EnabledOpRow<ScrollMode, ScrollOp>] = &[
    EnabledOpRow { op: ScrollOp::AutoFollow, allowed_states: &[ScrollMode::Follow], disabled_reason: "NOT_FOLLOWING" },
    EnabledOpRow { op: ScrollOp::JumpToBottom, allowed_states: &[ScrollMode::Reading, ScrollMode::PausedHidden], disabled_reason: "ALREADY_AT_TAIL" },
    EnabledOpRow { op: ScrollOp::ScrollHistory, allowed_states: &[ScrollMode::Follow, ScrollMode::Reading], disabled_reason: "TAB_HIDDEN" },
    EnabledOpRow { op: ScrollOp::RequestVisibleGap, allowed_states: &[ScrollMode::Follow, ScrollMode::Reading], disabled_reason: "BODY_DEMAND_PAUSED" },
];

// @table:decisions id=zterm_v3_l1_terminal_buffer.follow_flags hit=ordered
pub const FOLLOW_FLAG_ROWS: &[FlagRow<bool, 3>] = &[
    // [is_follow_state, at_tail, body_visible]
    FlagRow { when: [IS, ANY, IS], out: true },
    FlagRow { when: [NOT, IS, IS], out: true },
    FlagRow { when: [ANY, ANY, NOT], out: false },
    FlagRow { when: [NOT, NOT, IS], out: false },
];

pub const DEFAULT_FOLLOW_FLAG_POLICY: FlagRowPolicy<'static, bool, 3> =
    FlagRowPolicy { rules: FOLLOW_FLAG_ROWS };

pub const DEFAULT_SCROLL_FSM_POLICY: FsmPolicyTable<
    'static,
    ScrollMode,
    ScrollEvent,
    ScrollAction,
    ScrollOp,
> = FsmPolicyTable {
    transitions: SCROLL_TRANSITIONS,
    ops: SCROLL_ENABLED_OPS,
    halt_state: ScrollMode::PausedHidden,
    block_from_halt: false,
};

#[derive(Debug, Clone, Copy)]
pub struct ScrollFsmPolicy<'a> {
    pub fsm: FsmPolicyTable<'a, ScrollMode, ScrollEvent, ScrollAction, ScrollOp>,
    pub snap_rules: FlagRowPolicy<'a, bool, 3>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RendererScrollIn {
    pub current_mode: ScrollMode,
    pub event: ScrollEvent,
    pub total_lines: u32,
    pub visible_rows: u32,
    pub current_bottom_index: u32,
    pub reading_anchor_index: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RendererScrollOut {
    pub next_mode: ScrollMode,
    pub action: ScrollAction,
    pub render_bottom_index: u32,
    pub visible_start: u32,
    pub visible_end: u32,
    pub follow_snapped: bool,
    pub body_demand_active: bool,
}

const _: () = assert!(core::mem::size_of::<RendererScrollIn>() <= 128);
const _: () = assert!(core::mem::size_of::<RendererScrollOut>() <= 128);

pub fn step_renderer_scroll(
    policy: &ScrollFsmPolicy<'_>,
    input: RendererScrollIn,
) -> Result<RendererScrollOut, &'static str> {
    let tx = step_fsm(&policy.fsm, input.current_mode, input.event)?;
    let max_bottom = input.total_lines;
    let body_demand_active = cmp::ne(tx.to, ScrollMode::PausedHidden);
    let held_bottom = arith::clamp_u32(
        mux::mux2(
            cmp::eq(tx.action, ScrollAction::HoldReadingAnchor),
            input.reading_anchor_index,
            input.current_bottom_index,
        ),
        0,
        max_bottom,
    );
    let at_tail = cmp::ge(held_bottom, max_bottom);
    let follow_snapped = decide_flag_priority(
        &policy.snap_rules,
        [cmp::eq(tx.to, ScrollMode::Follow), at_tail, body_demand_active],
    )?;
    let render_bottom_index = mux::mux2(follow_snapped, max_bottom, held_bottom);
    let visible_end = render_bottom_index;
    let visible_start = visible_end.saturating_sub(input.visible_rows);

    Ok(RendererScrollOut {
        next_mode: tx.to,
        action: tx.action,
        render_bottom_index,
        visible_start,
        visible_end,
        follow_snapped,
        body_demand_active,
    })
}

pub fn renderer_scroll_enabled_ops(
    policy: &ScrollFsmPolicy<'_>,
    mode: ScrollMode,
) -> Vec<EnabledOp<ScrollOp>> {
    project_enabled_ops(&policy.fsm, &mode)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn default_policy() -> ScrollFsmPolicy<'static> {
        ScrollFsmPolicy {
            fsm: DEFAULT_SCROLL_FSM_POLICY,
            snap_rules: DEFAULT_FOLLOW_FLAG_POLICY,
        }
    }

    #[test]
    fn follow_snaps_to_tail_and_reading_holds_anchor() {
        let pol = default_policy();
        let to_reading = step_renderer_scroll(
            &pol,
            RendererScrollIn {
                current_mode: ScrollMode::Follow,
                event: ScrollEvent::UserScrollUp,
                total_lines: 500,
                visible_rows: 40,
                current_bottom_index: 500,
                reading_anchor_index: 300,
            },
        )
        .unwrap();
        assert_eq!(to_reading.next_mode, ScrollMode::Reading);
        assert!(!to_reading.follow_snapped);
        assert_eq!(to_reading.render_bottom_index, 300);
        assert_eq!((to_reading.visible_start, to_reading.visible_end), (260, 300));

        let appended_while_reading = step_renderer_scroll(
            &pol,
            RendererScrollIn {
                current_mode: ScrollMode::Reading,
                event: ScrollEvent::TailAppended,
                total_lines: 520,
                visible_rows: 40,
                current_bottom_index: 300,
                reading_anchor_index: 300,
            },
        )
        .unwrap();
        assert_eq!(appended_while_reading.next_mode, ScrollMode::Reading);
        assert_eq!(appended_while_reading.render_bottom_index, 300);

        let jumped = step_renderer_scroll(
            &pol,
            RendererScrollIn {
                current_mode: ScrollMode::Reading,
                event: ScrollEvent::UserJumpBottom,
                total_lines: 520,
                visible_rows: 40,
                current_bottom_index: 300,
                reading_anchor_index: 300,
            },
        )
        .unwrap();
        assert_eq!(jumped.next_mode, ScrollMode::Follow);
        assert_eq!(jumped.render_bottom_index, 520);
        assert!(jumped.follow_snapped);
    }

    #[test]
    fn inactive_tab_pauses_body_demand_and_table_swap_changes_ops() {
        let pol = default_policy();
        let hidden = step_renderer_scroll(
            &pol,
            RendererScrollIn {
                current_mode: ScrollMode::Follow,
                event: ScrollEvent::TabDeactivated,
                total_lines: 200,
                visible_rows: 30,
                current_bottom_index: 200,
                reading_anchor_index: 200,
            },
        )
        .unwrap();
        assert_eq!(hidden.next_mode, ScrollMode::PausedHidden);
        assert!(!hidden.body_demand_active);

        let hidden_ops = renderer_scroll_enabled_ops(&pol, ScrollMode::PausedHidden);
        assert!(!hidden_ops[3].enabled);

        const ALT_SNAP: &[FlagRow<bool, 3>] = &[
            FlagRow { when: [ANY, ANY, ANY], out: false },
        ];
        let alt = ScrollFsmPolicy {
            fsm: DEFAULT_SCROLL_FSM_POLICY,
            snap_rules: FlagRowPolicy { rules: ALT_SNAP },
        };
        let no_snap = step_renderer_scroll(
            &alt,
            RendererScrollIn {
                current_mode: ScrollMode::Reading,
                event: ScrollEvent::UserJumpBottom,
                total_lines: 520,
                visible_rows: 40,
                current_bottom_index: 300,
                reading_anchor_index: 300,
            },
        )
        .unwrap();
        assert!(!no_snap.follow_snapped);
        assert_eq!(no_snap.render_bottom_index, 300);
    }
}
