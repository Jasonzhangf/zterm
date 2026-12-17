use crate::{config, operators};
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::catalog::{BoundOperation, Catalog};
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use std::sync::OnceLock;

#[derive(Debug, Clone, Copy)]
pub struct V2CliColdPolicy {
    pub usage: &'static str,
    pub help_flags: &'static [&'static str],
}

pub const DEFAULT_V2_CLI_COLD_POLICY: V2CliColdPolicy = V2CliColdPolicy {
    usage: config::CLI_USAGE,
    help_flags: &["--help", "-h", "help"],
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum V2CliDispatchOutcome {
    PrintedHelp,
    InvokedCommand,
}

enum ResolvedV2Cli {
    Help,
    Bound(BoundOperation<'static, config::Args, Result<(), String>>, config::Args),
}

fn cli_catalog() -> Result<&'static Catalog<'static, config::Args, Result<(), String>>, &'static str>
{
    static CAT: OnceLock<Result<Catalog<'static, config::Args, Result<(), String>>, &'static str>> =
        OnceLock::new();
    CAT.get_or_init(|| Catalog::bind(config::COMMANDS, config::ontology::model()?))
        .as_ref()
        .map_err(|e| *e)
}

fn resolve_v2_cli(cold: &V2CliColdPolicy, args: Vec<String>) -> Result<ResolvedV2Cli, String> {
    let catalog = cli_catalog().map_err(str::to_owned)?;
    let mut iter = args.into_iter().peekable();
    let Some(cmd) = iter.next() else {
        return Err(cold.usage.to_owned());
    };
    if cold.help_flags.contains(&cmd.as_str()) {
        return Ok(ResolvedV2Cli::Help);
    }
    let Some(operation) = catalog.resolve(&cmd) else {
        return Err(format!("UNKNOWN_V2_DAGPIPE_COMMAND: {cmd}\n{}", cold.usage));
    };
    Ok(ResolvedV2Cli::Bound(operation, iter))
}

fn invoke_v2_cli(
    cold: &V2CliColdPolicy,
    resolved: ResolvedV2Cli,
) -> Result<V2CliDispatchOutcome, String> {
    match resolved {
        ResolvedV2Cli::Help => {
            println!("{}", cold.usage);
            Ok(V2CliDispatchOutcome::PrintedHelp)
        }
        ResolvedV2Cli::Bound(op, iter) => {
            op.invoke(iter)?;
            Ok(V2CliDispatchOutcome::InvokedCommand)
        }
    }
}

#[compile_chips(typed)]
pub fn cli_dispatch_pipeline(
) -> impl CompositeChip<V2CliColdPolicy, Vec<String>, V2CliDispatchOutcome> {
    StaticChain::bind_chips(
        "v2.dagpipe.cli_dispatch",
        "argv",
        "outcome",
        [
            Chip::new(
                "resolve_command",
                "argv",
                "bound",
                Effect::Pure,
                resolve_v2_cli,
            ),
            Chip::new(
                "invoke_command",
                "bound",
                "outcome",
                Effect::External,
                invoke_v2_cli,
            ),
        ],
    )
}

pub fn run_cli(args: Vec<String>) -> Result<(), String> {
    cli_dispatch_pipeline()
        .run(&DEFAULT_V2_CLI_COLD_POLICY, args)
        .map(|_| ())
}

pub fn cmd_inspect(args: &mut config::Args) -> Result<(), String> {
    if args.next().is_some() {
        return Err("USAGE: zterm-v2-dagpipe inspect".to_owned());
    }
    let payload = operators::inspect_v2_dagpipe_json()?;
    println!("{payload}");
    Ok(())
}

pub fn cmd_validate(args: &mut config::Args) -> Result<(), String> {
    if args.next().is_some() {
        return Err("USAGE: zterm-v2-dagpipe validate".to_owned());
    }
    let summary = operators::validate_all_v2_contracts()?;
    println!("{summary}");
    Ok(())
}
