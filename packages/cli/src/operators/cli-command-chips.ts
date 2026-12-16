import { bindTypedChips, chip, type CompositeChip } from '../../../shared/src/fsm/chips.js';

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

export const CLI_ARGV_NORMALIZE_CHIP: CompositeChip<
  CliArgvNormalizePolicy,
  readonly string[],
  NormalizedCliArgs
> = bindTypedChips('cli.argv.normalize', 'raw_argv', 'normalized_args', [
  chip(
    'strip_empty_tokens',
    'raw_argv',
    'tokens',
    'Pure',
    (policy: CliArgvNormalizePolicy, argv: readonly string[]) =>
      argv
        .map((arg) => String(arg))
        .filter((arg, idx) => !policy.stripLeadingBlankTokens || idx > 0 || arg.trim().length > 0),
  ),
  chip(
    'extract_subcommand',
    'tokens',
    'normalized_args',
    'Pure',
    (policy: CliArgvNormalizePolicy, tokens: string[]): NormalizedCliArgs => {
      const first = (tokens[0] ?? policy.fallbackSubcommand).trim() || policy.fallbackSubcommand;
      return Object.freeze({
        subcommand: first,
        rest: Object.freeze(tokens.slice(1)),
      });
    },
  ),
]);
