//! Media receives an admitted IPC connection, not the relay account's role or
//! token expiry. Its authority ends with the connection and the stream epoch.
//! Request metadata may narrow that authority (overview), never enlarge it.
use crate::encoder_pool::ActiveStreamOwner;

pub(crate) use crate::workspace_access_policy::Action;
use crate::workspace_access_policy::Action::*;
use crate::workspace_access_policy::{authorize_grant, Grant, Kind, GRANTS};


#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Resource {
    Catalog,
    Display,
    Window(i32, u32),
}

#[derive(Clone, Copy)]
pub(crate) struct Session {
    pub conn: u64,
    pub owner: u64,
    pub overview: bool,
    pub pending: bool,
}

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
        authorize_grant(
            rules,
            action,
            kind,
            self.overview,
            self.pending,
            self.conn != 0 && self.conn == self.owner,
        )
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
#[path = "workspace_access_tests_test.rs"]
mod tests;
