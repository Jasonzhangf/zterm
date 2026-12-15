pub mod ontology;

use crate::skeleton;
use pipeline_runtime::catalog::{checked, Operation};

pub type Args = std::iter::Peekable<std::vec::IntoIter<String>>;
pub type Route = Operation<Args, Result<(), String>>;

pub const CLI_USAGE: &str = "Usage: zterm-v2-dagpipe <inspect|validate>";

macro_rules! op {
    ($name:literal, $aliases:expr, $object:literal, $via:expr, $usage:literal, $chip:expr) => {
        Operation::new(
            $name,
            $aliases,
            $object,
            $via,
            concat!("Usage: zterm-v2-dagpipe ", $usage),
            $chip,
        )
    };
}

pub const COMMANDS: &[Route] = checked(&[
    op!(
        "inspect",
        &["dagpipe-inspect"],
        "Graph",
        Some(("V2Daemon", "exposes", "forward")),
        "inspect",
        |mut args| skeleton::cmd_inspect(&mut args)
    ),
    op!(
        "validate",
        &["verify"],
        "V2Daemon",
        None,
        "validate",
        |mut args| skeleton::cmd_validate(&mut args)
    ),
]);

macro_rules! v2_op {
    ($id:literal, $object:literal, $via:expr) => {
        Operation::new($id, &[], $object, $via, $id, |()| ())
    };
}

pub const V2_DOMAIN_OPERATIONS: &[Operation<(), ()>] = checked(&[
    v2_op!("daemon.health", "V2Daemon", None),
    v2_op!("daemon.dagpipe_inspect", "Graph", Some(("V2Daemon", "exposes", "forward"))),
    v2_op!("accounts.login", "LoginSession", Some(("Account", "owns", "downward"))),
    v2_op!("accounts.verify_session", "Account", Some(("V2Daemon", "owns", "downward"))),
    v2_op!("accounts.list_machines", "Machine", Some(("Account", "owns", "downward"))),
    v2_op!("connections.connect_machine", "MachineLink", Some(("Account", "owns", "downward"))),
    v2_op!("connections.open_channel", "LogicalChannel", Some(("MachineLink", "owns", "downward"))),
    v2_op!("organization.create_workspace", "Workspace", Some(("V2Daemon", "owns", "downward"))),
    v2_op!("organization.create_group", "Group", Some(("Workspace", "owns", "downward"))),
    v2_op!("organization.add_member", "Member", Some(("Group", "owns", "downward"))),
    v2_op!("organization.attach_manager", "ManagerAttachment", Some(("Group", "owns", "downward"))),
    v2_op!("organization.assign_duties", "MemberDutyAssignment", Some(("Member", "owns", "downward"))),
    v2_op!("members.bind_session", "MemberBinding", Some(("Peer", "owns", "downward"))),
    v2_op!("members.anchor_session", "SessionAnchor", Some(("Peer", "owns", "downward"))),
    v2_op!("routing.resolve_member", "Member", Some(("Group", "owns", "downward"))),
    v2_op!("terminal.admit_stream", "TerminalTarget", Some(("MemberBinding", "targets", "forward"))),
    v2_op!("terminal.forward_input", "TerminalTarget", Some(("MemberBinding", "targets", "forward"))),
    v2_op!("delivery.submit_message", "Message", Some(("V2Daemon", "owns", "downward"))),
    v2_op!("delivery.record_attempt", "DeliveryAttempt", Some(("Message", "owns", "downward"))),
    v2_op!("delivery.transfer_file", "FileTransfer", Some(("V2Daemon", "owns", "downward"))),
    v2_op!("goals.manage_goal", "Goal", Some(("Workspace", "owns", "downward"))),
    v2_op!("tickets.mutate_ticket", "TicketOperation", Some(("Goal", "owns", "downward"))),
    v2_op!("board.query_manager_board", "BoardView", Some(("Workspace", "owns", "downward"))),
]);
