import { evalNetworkWasm } from '../../../shared/src/remote-window/zterm-network-wasm.js';

export interface NormalizedCliArgs {
  readonly subcommand: string;
  readonly rest: readonly string[];
}

export interface CliArgvNormalizePolicy {
  readonly fallbackSubcommand: string;
  readonly stripLeadingBlankTokens: boolean;
}

export const CLI_ARGV_NORMALIZE_POLICY: CliArgvNormalizePolicy = Object.freeze({
  fallbackSubcommand: 'help',
  stripLeadingBlankTokens: true,
});

export const CLI_ARGV_NORMALIZE_CHIP: {
  run(policy: CliArgvNormalizePolicy, argv: readonly string[]): NormalizedCliArgs;
} = {
  run(policy, argv) {
    return evalNetworkWasm<
      { policy: CliArgvNormalizePolicy; input: readonly string[] },
      NormalizedCliArgs
    >('cli_argv_normalize', { policy, input: argv });
  },
};
