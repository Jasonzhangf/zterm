// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
use super::{
    invoke_cli, resolve_cli, CliDispatchOutcome, DaemonCliColdPolicy,
};
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use zterm_chip_wrapper::zterm_chips_stages;

zterm_chips_stages!(
    pub dispatch_pipeline, CompositeChip<DaemonCliColdPolicy, Vec<String>, CliDispatchOutcome>,
    chain "daemon.cli.dispatch", "argv", "outcome",
    [
        ("resolve", "argv", "bound", Effect::Pure, resolve_cli),
        ("invoke", "bound", "outcome", Effect::External, invoke_cli),
    ],
);
