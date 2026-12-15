import { bindTypedChips, chip } from '../../../shared/src/fsm/chips.ts';

export interface NormalizedCliArgs {
  readonly subcommand: string;
  readonly rest: readonly string[];
}

export const CLI_ARGV_NORMALIZE_CHIP = bindTypedChips<
  null,
  readonly string[],
  NormalizedCliArgs
>('cli.argv.normalize', 'raw_argv', 'normalized_args', [
  chip('strip_empty_tokens', 'raw_argv', 'tokens', 'Pure', (_ctx: null, argv: readonly string[]) =>
    argv.map((arg) => String(arg)).filter((arg, idx) => idx > 0 || arg.trim().length > 0),
  ),
  chip('extract_subcommand', 'tokens', 'normalized_args', 'Pure', (_ctx: null, tokens: string[]): NormalizedCliArgs => {
    const first = (tokens[0] ?? 'help').trim() || 'help';
    return Object.freeze({
      subcommand: first,
      rest: Object.freeze(tokens.slice(1)),
    });
  }),
]);
