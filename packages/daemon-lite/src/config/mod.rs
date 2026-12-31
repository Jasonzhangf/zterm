pub mod ontology;
pub mod settings;

pub use settings::*;

use crate::skeleton;
use pipeline_runtime::catalog::{checked, Operation};

pub type Args = std::iter::Peekable<std::vec::IntoIter<String>>;
pub type Route = Operation<Args, Result<(), String>>;

pub const CLI_USAGE: &str = "Usage: zterm-daemon-lite <run|configure-relay|status|dagpipe-inspect> [options]";

macro_rules! op {
    ($name:literal, $aliases:expr, $object:literal, $via:expr, $usage:literal, $chip:expr) => {
        Operation::new(
            $name,
            $aliases,
            $object,
            $via,
            concat!("Usage: zterm-daemon-lite ", $usage),
            $chip,
        )
    };
}

pub const COMMANDS: &[Route] = checked(&[
    op!(
        "run",
        &[],
        "HostNode",
        None,
        "run",
        |mut args| skeleton::cmd_run(&mut args)
    ),
    op!(
        "configure-relay",
        &[],
        "RelayAccount",
        Some(("HostNode", "owns", "downward")),
        "configure-relay --relay-url <url> --username <user> [--password-stdin] --host-id <id> [--device-name <name>] [--device-role storage --storage-root <path>]",
        |mut args| skeleton::cmd_configure_relay(&mut args)
    ),
    op!(
        "status",
        &[],
        "HostNode",
        None,
        "status",
        |mut args| skeleton::cmd_status(&mut args)
    ),
    op!(
        "dagpipe-inspect",
        &["inspect"],
        "GovernanceRuntime",
        Some(("HostNode", "exposes", "forward")),
        "dagpipe-inspect",
        |mut args| skeleton::cmd_dagpipe_inspect(&mut args)
    ),
]);
