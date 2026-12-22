//! Pure virtual-stage placement tables.

use pipeline_runtime::operators::flag_lut::{FlagRow, ANY, IS, NOT};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum StreamPlacement {
    Observe,
    CaptureHere,
    PlaceSelected,
}

// (explicit_target, needs_placement) -> placement mode
// @table:decisions object=StreamPlacement module=virtual_stage
pub(crate) const WINDOW_RULES: &[FlagRow<StreamPlacement, 2>] = &[
    FlagRow { when: [NOT, NOT], out: StreamPlacement::Observe },
    FlagRow { when: [NOT, IS], out: StreamPlacement::Observe },
    FlagRow { when: [IS, NOT], out: StreamPlacement::CaptureHere },
    FlagRow { when: [IS, IS], out: StreamPlacement::PlaceSelected },
];

// (has_requested, any_visible) -> surface lost
// @table:decisions object=RequestedSurface module=virtual_stage
pub(crate) const SURFACE_RULES: &[FlagRow<bool, 2>] = &[
    FlagRow { when: [NOT, NOT], out: false },
    FlagRow { when: [IS, IS], out: false },
    FlagRow { when: [IS, NOT], out: true },
];

// (registered, taken) -> claim live cell
// @table:decisions object=LiveCell module=virtual_stage
pub(crate) const CELL_RULES: &[FlagRow<bool, 2>] = &[
    FlagRow { when: [NOT, NOT], out: true },
    FlagRow { when: [NOT, IS], out: false },
    FlagRow { when: [IS, NOT], out: false },
    FlagRow { when: [IS, IS], out: false },
];

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum WorkspacePlacementBeginAction {
    StartNew,
    JoinSameConn,
    Reject,
}

// (has_pending, has_conn, same_conn_owner) -> begin action
// @table:decisions object=DesktopStage module=virtual_stage
pub(crate) const WORKSPACE_PLACEMENT_BEGIN_RULES: &[FlagRow<WorkspacePlacementBeginAction, 3>] = &[
    FlagRow { when: [NOT, ANY, ANY], out: WorkspacePlacementBeginAction::StartNew },
    FlagRow { when: [IS, IS, IS], out: WorkspacePlacementBeginAction::JoinSameConn },
    FlagRow { when: [IS, IS, NOT], out: WorkspacePlacementBeginAction::Reject },
    FlagRow { when: [IS, NOT, ANY], out: WorkspacePlacementBeginAction::Reject },
];
