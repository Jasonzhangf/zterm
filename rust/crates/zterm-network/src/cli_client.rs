// @chip:circuit-pure
//! Pure CLI client argv normalization circuit.
//!
//! Migrated from `packages/cli/src/operators/cli-command-chips.ts`.
//! Policy decisions live in client-shell tables and the shared table interpreter.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::operators::mux;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default)]
pub struct CliClientColdPolicy;

pub const DEFAULT_CLI_CLIENT_COLD_POLICY: CliClientColdPolicy = CliClientColdPolicy;

// ---------------------------------------------------------------------------
// 1. CLI argv normalize
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliArgvNormalizePolicy {
    pub fallback_subcommand: String,
    pub strip_leading_blank_tokens: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliArgvNormalizeRequest {
    #[serde(default)]
    pub policy: CliArgvNormalizePolicy,
    #[serde(default)]
    pub input: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct NormalizedCliArgs {
    pub subcommand: String,
    pub rest: Vec<String>,
}

#[derive(Debug, Clone)]
struct ArgvTokensFacts {
    policy: CliArgvNormalizePolicy,
    tokens: Vec<String>,
}

fn strip_empty_tokens(
    _: &CliClientColdPolicy,
    request: CliArgvNormalizeRequest,
) -> Result<ArgvTokensFacts, String> {
    let tokens = request
        .input
        .into_iter()
        .enumerate()
        .filter(|(index, arg)| {
            !request.policy.strip_leading_blank_tokens || *index > 0 || !arg.trim().is_empty()
        })
        .map(|(_, arg)| arg)
        .collect();
    Ok(ArgvTokensFacts {
        policy: request.policy,
        tokens,
    })
}

fn extract_subcommand(
    _: &CliClientColdPolicy,
    facts: ArgvTokensFacts,
) -> Result<NormalizedCliArgs, String> {
    let first = facts
        .tokens
        .first()
        .map(|token| token.trim())
        .filter(|token| !token.is_empty())
        .map(str::to_string);
    let subcommand = mux::mux_opt_lazy(first, |token| token, || {
        facts.policy.fallback_subcommand.clone()
    });
    let rest = facts.tokens.get(1..).unwrap_or(&[]).to_vec();
    Ok(NormalizedCliArgs { subcommand, rest })
}

#[compile_chips(typed)]
pub fn cli_argv_normalize_chips() -> impl CompositeChip<
    CliClientColdPolicy,
    CliArgvNormalizeRequest,
    NormalizedCliArgs,
> {
    StaticChain::bind_chips(
        "cli.argv.normalize",
        "raw_argv",
        "normalized_args",
        [
            Chip::new(
                "strip_empty_tokens",
                "raw_argv",
                "tokens",
                Effect::Pure,
                strip_empty_tokens,
            ),
            Chip::new(
                "extract_subcommand",
                "tokens",
                "normalized_args",
                Effect::Pure,
                extract_subcommand,
            ),
        ],
    )
}
