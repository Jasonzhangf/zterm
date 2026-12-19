//! Media receives an admitted IPC connection, not the relay account's role or
//! token expiry. Its authority ends with the connection and the stream epoch.
//! Request metadata may narrow that authority (overview), never enlarge it.
use crate::encoder_pool::ActiveStreamOwner;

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
pub(crate) enum Resource {
    Catalog,
    Display,
    Window(i32, u32),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kind {
    Catalog,
    Display,
    Window,
}

#[derive(Clone, Copy)]
pub(crate) struct Session {
    pub conn: u64,
    pub owner: u64,
    pub overview: bool,
    pub pending: bool,
}

// Each action has a separate grant. A successful catalog read or capture
// cannot imply composition, placement or input. Candidate streams can only
// publish after a separate commit check. A session cannot assert its own role.
type Grant = (Action, Kind, bool, bool); // action, resource, overview, pending
                                         // @table:decisions object=WorkspaceAction module=workspace_access
const GRANTS: &[Grant] = &[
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

impl Session {
    pub(crate) fn active(conn: u64, stream: &ActiveStreamOwner) -> Self {
        Self {
            conn,
            owner: stream.owner_conn_id,
            overview: stream.overview,
            pending: stream
                .workspace_attempt
                .as_ref()
                .is_some_and(|attempt| attempt.pending()),
        }
    }

    pub(crate) fn check(self, action: Action, resource: Resource) -> Result<(), &'static str> {
        self.check_with(GRANTS, action, resource)
    }

    fn check_with(
        self,
        rules: &[Grant],
        action: Action,
        resource: Resource,
    ) -> Result<(), &'static str> {
        let kind = match resource {
            Resource::Catalog => Kind::Catalog,
            Resource::Display => Kind::Display,
            Resource::Window(pid, wid) if pid > 0 && wid > 0 => Kind::Window,
            Resource::Window(..) => return Err("workspace_window_invalid"),
        };
        appsdk_table_engine::authorize(
            rules,
            |row| *row == (action, kind, self.overview, self.pending),
            |_| self.conn != 0 && self.conn == self.owner,
            "workspace_action_denied",
            |_| Ok(()),
        )
        .map(|_| ())
    }
}

pub(crate) fn authorize_commit(conn: u64, stream: &ActiveStreamOwner) -> Result<(), &'static str> {
    let session = Session::active(conn, stream);
    if stream.requested_windows.is_empty() {
        return session.check(Commit, Resource::Display);
    }
    for (pid, wid, _) in &stream.requested_windows {
        session.check(Commit, Resource::Window(*pid, *wid))?;
    }
    // The same transaction focuses the primary immediately after commit.
    Session {
        pending: false,
        ..session
    }
    .check(
        Focus,
        Resource::Window(stream.focused_pid, stream.focused_window_id),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn action_scope_never_inherits_from_read_capture_or_pending_streams() {
        let window = Resource::Window(1, 2);
        let session = Session {
            conn: 7,
            owner: 7,
            overview: false,
            pending: false,
        };
        let viewer = Session {
            overview: true,
            ..session
        };
        let pending = Session {
            pending: true,
            ..session
        };
        assert!(viewer.check(ReadCatalog, Resource::Catalog).is_ok());
        assert!(viewer.check(Preview, window).is_ok());
        assert!(viewer.check(CaptureWindow, window).is_ok());
        assert!(pending.check(Commit, window).is_ok());
        for action in [Focus, Input, Place, Compose] {
            assert!(session.check(action, window).is_ok());
            assert!(viewer.check(action, window).is_err());
            assert!(pending.check(action, window).is_err());
            assert!(Session { conn: 8, ..session }
                .check(action, window)
                .is_err());
        }
        assert!(session.check(CaptureWindow, Resource::Display).is_err());
        assert!(session.check(CaptureDisplay, window).is_err());
        assert!(session.check(Focus, Resource::Display).is_ok());
        assert!(viewer.check(Focus, Resource::Display).is_err());
        assert!(session.check(Place, Resource::Window(1, 0)).is_err());
        let single = (CaptureWindow, Kind::Window, false, false);
        assert!(session.check_with(&[single], CaptureWindow, window).is_ok());
        assert!(session.check_with(&[single], Compose, window).is_err());
        assert_eq!(
            session.check_with(&[single, single], CaptureWindow, window),
            Err("TABLE_RULE_AMBIGUOUS")
        );
    }
}
