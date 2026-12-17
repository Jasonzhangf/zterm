import { describe, expect, it } from 'vitest';
import {
  asyncChip,
  bindAsyncTypedChips,
  bindTypedChips,
  chip,
  type AsyncCompositeChip,
  type CompositeChip,
} from './chips';
import {
  decideRow,
  getTableEngineWasmInstantiationCount,
} from './table-engine';
import { SHARED_ONTOLOGY_OBJECTS, SHARED_ONTOLOGY_RELATIONS } from '../config/ontology';

describe('@zterm/shared CompositeChip compiler, table-engine WASM lifecycle & Ontology', () => {
  it('sorts chips by port dependencies, composes 2-4 step circuits, and rejects adjacent port type mismatches at compile time', async () => {
    const inner: CompositeChip<{ readonly prefix: string }, string, string> = bindTypedChips(
      'shared.normalize',
      'raw',
      'clean',
      [
        chip('prefix', 'trimmed', 'clean', 'Pure', (ctx: { readonly prefix: string }, val: string) => `${ctx.prefix}:${val}`),
        chip('trim', 'raw', 'trimmed', 'Pure', (_ctx: { readonly prefix: string }, val: string) => val.trim()),
      ],
    );

    const outer: AsyncCompositeChip<
      { readonly prefix: string },
      string,
      { label: string; len: number }
    > = bindAsyncTypedChips(
      'shared.pipeline',
      'input',
      'projected',
      [
        asyncChip('normalize', 'input', 'labeled', 'Pure', (ctx: { readonly prefix: string }, raw: string) => inner.run(ctx, raw)),
        asyncChip('project', 'labeled', 'projected', 'Pure', async (_ctx: { readonly prefix: string }, label: string) => ({
          label,
          len: label.length,
        })),
      ],
    );

    const threeStep: CompositeChip<{ readonly bonus: number }, string, boolean> = bindTypedChips(
      'shared.three_step',
      's0',
      's3',
      [
        chip('to_trimmed', 's0', 's1', 'Pure', (_ctx: { readonly bonus: number }, raw: string) => raw.trim()),
        chip('to_len', 's1', 's2', 'Pure', (ctx: { readonly bonus: number }, clean: string) => clean.length + ctx.bonus),
        chip('to_flag', 's2', 's3', 'Pure', (_ctx: { readonly bonus: number }, count: number) => count >= 5),
      ],
    );

    if (false) {
      const badFirst = chip('first', 'in', 'mid', 'Pure', (_ctx: { readonly bonus: number }, s: string) => s.length);
      const badSecond = chip('second', 'mid', 'out', 'Pure', (_ctx: { readonly bonus: number }, rx: RegExp) => rx.source);
      // @ts-expect-error adjacent chip port type mismatch rejected at compile time
      bindTypedChips('shared.bad_types', 'in', 'out', [badFirst, badSecond]);
    }

    const out = await outer.run({ prefix: 'zt' }, '  atlas  ');
    expect(out).toEqual({ label: 'zt:atlas', len: 8 });
    expect(outer.inspect().graph.nodes).toEqual(['normalize', 'project']);
    expect(threeStep.run({ bonus: 2 }, ' abc ')).toBe(true);
    expect(SHARED_ONTOLOGY_OBJECTS.length).toBeGreaterThanOrEqual(17);
    expect(SHARED_ONTOLOGY_RELATIONS.length).toBeGreaterThanOrEqual(16);
  });

  it('preserves WASM binding across ordinary JS guard errors and resets only on WebAssembly.RuntimeError', () => {
    const rows = Object.freeze([{ id: 'a' }, { id: 'b' }]);
    expect(decideRow(rows, (r) => r.id === 'a')).toEqual({ id: 'a' });
    const baselineInstantiations = getTableEngineWasmInstantiationCount();
    expect(baselineInstantiations).toBeGreaterThanOrEqual(1);

    expect(() =>
      decideRow(rows, () => {
        throw new Error('ORDINARY_JS_GUARD_ERROR');
      }),
    ).toThrow('ORDINARY_JS_GUARD_ERROR');

    expect(decideRow(rows, (r) => r.id === 'b')).toEqual({ id: 'b' });
    expect(getTableEngineWasmInstantiationCount()).toBe(baselineInstantiations);

    expect(() =>
      decideRow(rows, () => {
        throw new WebAssembly.RuntimeError('SIMULATED_WASM_TRAP');
      }),
    ).toThrow(WebAssembly.RuntimeError);

    expect(decideRow(rows, (r) => r.id === 'a')).toEqual({ id: 'a' });
    expect(getTableEngineWasmInstantiationCount()).toBe(baselineInstantiations + 1);
  });
});

import { TRAVERSAL_INITIAL_CONTROL_GATE_CHIPS, TRAVERSAL_INITIAL_CONTROL_GATE_TABLE } from '../connection/traversal/traversal-socket-chips';
import { describe as describeWave25Shared, expect as expectWave25Shared, it as itWave25Shared } from 'vitest';

describeWave25Shared('Wave 25C Traversal Initial Control Gate 4-slot chip Cold-Table swap', () => {
  itWave25Shared('swaps Cold Table for TRAVERSAL_INITIAL_CONTROL_GATE_CHIPS without changing chip code', () => {
    const hot = { transactionState: 'active' as const, closedByClient: false, currentAttemptId: 3, requestedAttemptId: 3, settled: false, advanced: false, opened: false, requireOpened: true };
    expectWave25Shared(TRAVERSAL_INITIAL_CONTROL_GATE_CHIPS.run(TRAVERSAL_INITIAL_CONTROL_GATE_TABLE, hot)).toBe(false);
    expectWave25Shared(TRAVERSAL_INITIAL_CONTROL_GATE_CHIPS.run([{ eligibleActiveAttempt: true, satisfiesOpenRequirement: false, allowed: true }], hot)).toBe(true);
  });
});
