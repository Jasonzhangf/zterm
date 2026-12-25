//! Pure workspace authorization grant tables and checks (no IO).

include!("generated/workspace_access_policy_tables.rs");
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Action {
    ReadCatalog,
    Preview,
    CaptureWindow,
    CaptureDisplay,
    Compose,
    Place,
    Commit,
    Focus,
    Input,
}
use Action::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Kind {
    Catalog,
    Display,
    Window,
}

// Each action has a separate grant. A successful catalog read or capture
// cannot imply composition, placement or input. Candidate streams can only
// publish after a separate commit check. A session cannot assert its own role.
pub(crate) type Grant = (Action, Kind, bool, bool); // action, resource, overview, pending

pub(crate) fn authorize_grant(
    rules: &[Grant],
    action: Action,
    kind: Kind,
    overview: bool,
    pending: bool,
    owner_ok: bool,
) -> Result<(), &'static str> {
    appsdk_table_engine::authorize(
        rules,
        |row| *row == (action, kind, overview, pending),
        |_| owner_ok,
        "workspace_action_denied",
        |_| Ok(()),
    )
    .map(|_| ())
}
