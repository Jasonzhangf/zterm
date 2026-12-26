//! Pure virtual-stage placement tables.

include!("generated/virtual_stage_policy_tables.rs");
use pipeline_runtime::operators::flag_lut::{FlagRow, ANY, IS, NOT};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum StreamPlacement {
    Observe,
    CaptureHere,
    PlaceSelected,
}

// (explicit_target, needs_placement) -> placement mode

// (has_requested, any_visible) -> surface lost

// (registered, taken) -> claim live cell

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum WorkspacePlacementBeginAction {
    StartNew,
    JoinSameConn,
    Reject,
}

// (has_pending, has_conn, same_conn_owner) -> begin action
