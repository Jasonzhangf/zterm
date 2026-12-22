use super::{
    invoke_cli, resolve_cli, CliDispatchOutcome, DaemonCliColdPolicy,
};
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};

#[compile_chips(typed)]
pub fn dispatch_pipeline(
) -> impl CompositeChip<DaemonCliColdPolicy, Vec<String>, CliDispatchOutcome> {
    StaticChain::bind_chips(
        "daemon.cli.dispatch",
        "argv",
        "outcome",
        [
            Chip::new("resolve", "argv", "bound", Effect::Pure, resolve_cli),
            Chip::new("invoke", "bound", "outcome", Effect::External, invoke_cli),
        ],
    )
}
