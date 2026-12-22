/**
 * Authoritative `@table:chips` registry for every TypeScript chip circuit.
 *
 * One row per circuit (`bindTypedChips` id) or shared atomic chip. Rows are the
 * source of truth for `chip-netlist build --require-registry --enforce-reuse`:
 * - `L0`: domain-agnostic atomic chip, zero IO, typed cold table, fan-in >= 2.
 * - `L1`: composite circuit built only from `L0` chips.
 * - `L2`: scene-level circuit that injects its own cold table.
 *
 * Rust circuits register in their own crate `@table:chips` tables
 * (`daemon-lite`, `zterm-media-rs`, `android/native/dagpipe`).
 */
export type ChipRegistryTier = 'L0' | 'L1' | 'L2';

export interface ChipRegistryRow {
  readonly chipId: string;
  readonly tier: ChipRegistryTier;
  readonly coldPolicy: string;
  readonly inPort: string;
  readonly outPort: string;
  readonly effect: 'Pure' | 'Read' | 'Write' | 'External';
  readonly owner: string;
  readonly sealedRef: string;
}

// @table:chips module=chip_registry
export const CHIP_REGISTRY: readonly ChipRegistryRow[] = Object.freeze([
  { chipId: 'l0.table_decide', tier: 'L0', coldPolicy: 'DecisionRowTable', inPort: 'DecisionFacts', outPort: 'DecisionRow', effect: 'Pure', owner: 'packages/shared/src/operators/l0-primitives.ts', sealedRef: '' },
  { chipId: 'l0.fsm_guard_transition', tier: 'L0', coldPolicy: 'FsmTransitionTable', inPort: 'FsmGuardInput', outPort: 'FsmTableEvalResult', effect: 'Pure', owner: 'packages/shared/src/operators/l0-primitives.ts', sealedRef: '' },
  { chipId: 'l0.retry_backoff_fold', tier: 'L0', coldPolicy: 'RetryBackoffTable', inPort: 'RetryBackoffInput', outPort: 'RetryBackoffResult', effect: 'Pure', owner: 'packages/shared/src/operators/l0-primitives.ts', sealedRef: '' },
]);
