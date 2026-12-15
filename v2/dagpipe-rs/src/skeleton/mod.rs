use crate::{config, operators};
use pipeline_runtime::catalog::Catalog;

pub fn run_cli(args: Vec<String>) -> Result<(), String> {
    let ontology = config::ontology::model().map_err(str::to_owned)?;
    let catalog = Catalog::bind(config::COMMANDS, ontology).map_err(str::to_owned)?;
    let mut iter = args.into_iter().peekable();
    let Some(cmd) = iter.next() else {
        return Err(config::CLI_USAGE.to_owned());
    };
    if cmd == "--help" || cmd == "-h" {
        println!("{}", config::CLI_USAGE);
        return Ok(());
    }
    let Some(operation) = catalog.resolve(&cmd) else {
        return Err(format!("UNKNOWN_V2_DAGPIPE_COMMAND: {cmd}\n{}", config::CLI_USAGE));
    };
    operation.invoke(iter)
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
