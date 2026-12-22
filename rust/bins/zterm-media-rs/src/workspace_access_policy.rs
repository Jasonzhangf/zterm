//! Pure workspace authorization grant tables and checks (no IO).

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
                                         // @table:decisions object=WorkspaceAction module=workspace_access
pub(crate) const GRANTS: &[Grant] = &[
    (ReadCatalog, Kind::Catalog, false, false),
    (ReadCatalog, Kind::Catalog, true, false),
    (Preview, Kind::Window, true, false),
    (Preview, Kind::Display, true, false),
    (CaptureWindow, Kind::Window, false, false),
    (CaptureWindow, Kind::Window, true, false),
    (CaptureDisplay, Kind::Display, false, false),
    (CaptureDisplay, Kind::Display, true, false),
    (Compose, Kind::Window, false, false),
    (Place, Kind::Window, false, false),
    (Commit, Kind::Window, false, true),
    (Commit, Kind::Display, false, true),
    (Focus, Kind::Window, false, false),
    (Focus, Kind::Display, false, false),
    (Input, Kind::Window, false, false),
    (Input, Kind::Display, false, false),
];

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
