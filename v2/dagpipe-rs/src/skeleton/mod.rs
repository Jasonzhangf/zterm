use crate::{config, operators};
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::catalog::{BoundOperation, Catalog};
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use std::sync::OnceLock;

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

fn resolve_v2_cli(_: &(), args: Vec<String>) -> Result<ResolvedV2Cli, String> {
    let catalog = cli_catalog().map_err(str::to_owned)?;
    let mut iter = args.into_iter().peekable();
    let Some(cmd) = iter.next() else {
        return Err(config::CLI_USAGE.to_owned());
    };
    if cmd == "--help" || cmd == "-h" {
        return Ok(ResolvedV2Cli::Help);
    }
    let Some(operation) = catalog.resolve(&cmd) else {
        return Err(format!(
            "UNKNOWN_V2_DAGPIPE_COMMAND: {cmd}\n{}",
            config::CLI_USAGE
        ));
    };
    Ok(ResolvedV2Cli::Bound(operation, iter))
}

fn invoke_v2_cli(_: &(), resolved: ResolvedV2Cli) -> Result<(), String> {
    match resolved {
        ResolvedV2Cli::Help => {
            println!("{}", config::CLI_USAGE);
            Ok(())
        }
        ResolvedV2Cli::Bound(op, iter) => op.invoke(iter),
    }
}

#[compile_chips(typed)]
pub fn cli_dispatch_pipeline() -> impl CompositeChip<(), Vec<String>, ()> {
    StaticChain::bind_chips(
        "v2.dagpipe.cli_dispatch",
        "argv",
        "result",
        [
            Chip::new("resolve_command", "argv", "bound", Effect::Pure, resolve_v2_cli),
            Chip::new("invoke_command", "bound", "result", Effect::External, invoke_v2_cli),
        ],
    )
}

pub fn run_cli(args: Vec<String>) -> Result<(), String> {
    cli_dispatch_pipeline().run(&(), args)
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
