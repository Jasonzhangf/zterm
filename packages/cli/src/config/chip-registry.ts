/**
 * Package-local `@table:chips` registry for Wave 2 `packages/cli` circuits.
 *
 * Existing CLI chip circuits remain registered in
 * `packages/shared/src/config/chip-registry.ts` (outside this package's
 * exclusive write scope). New circuits added inside `packages/cli/` register
 * here so `chip-netlist build --require-registry --enforce-reuse` resolves
 * every circuit without duplicating shared registry rows.
 */
export type CliChipRegistryTier = 'L0' | 'L1' | 'L2';

export interface CliChipRegistryRow {
  readonly chipId: string;
  readonly tier: CliChipRegistryTier;
  readonly coldPolicy: string;
  readonly inPort: string;
  readonly outPort: string;
  readonly effect: 'Pure' | 'Read' | 'Write' | 'External';
  readonly owner: string;
  readonly sealedRef: string;
}

// @table:chips module=cli_chip_registry
export const CLI_CHIP_REGISTRY: readonly CliChipRegistryRow[] = Object.freeze([
  { chipId: 'cli_auth.bootstrap.chips', tier: 'L2', coldPolicy: 'readonly CliAuthBootstrapRow[]', inPort: 'cli_auth_bootstrap_facts', outPort: 'cli_auth_bootstrap_plan', effect: 'Pure', owner: 'packages/cli/src/operators/cli-auth-bootstrap-chips.ts', sealedRef: '' },
  { chipId: 'cli_exec.session_select.chips', tier: 'L2', coldPolicy: 'readonly CliExecSessionSelectRow[]', inPort: 'cli_exec_session_select_facts', outPort: 'cli_exec_session_select_plan', effect: 'Pure', owner: 'packages/cli/src/operators/cli-exec-session-chips.ts', sealedRef: '' },
]);
