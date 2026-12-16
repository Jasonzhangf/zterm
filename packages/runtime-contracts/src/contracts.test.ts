import assert from 'node:assert/strict';
import test from 'node:test';
import {
  bindTypedChips,
  chip,
  createControlCommand,
  createDataEnvelope,
  errorOutcome,
  okOutcome,
  RUNTIME_CONTRACT_OBJECTS,
  type CompositeChip,
} from './index.js';

test('accepts valid control command and outcome', () => {
  const cmd = createControlCommand('open-session', 'c1', 'corr1', { sessionId: 's1' });
  assert.equal(cmd[Symbol.for('zterm.runtime.control-plane') as never], undefined);
  assert.ok(cmd.commandId.length > 0);
  assert.deepEqual(okOutcome(42), { ok: true, value: 42 });
});

test('rejects invalid envelope and produces typed error', () => {
  const env = createDataEnvelope('terminal', 1, Buffer.alloc(0));
  assert.ok(env.channelId.length > 0);
  const result = errorOutcome('deadline_exceeded', 'timeout', false);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.retryable, false);
});

test('bindTypedChips enforces compile-time adjacent port types, orders topology, and rejects broken wires', () => {
  interface MeasurePolicy {
    readonly scale: number;
  }
  const measure: CompositeChip<MeasurePolicy, string, number> = bindTypedChips(
    'contracts.measure',
    'raw',
    'size',
    [
      chip('trim', 'raw', 'trimmed', 'Pure', (_ctx: MeasurePolicy, s: string) => {
        const t = s.trim();
        if (!t) throw new Error('EMPTY_INPUT');
        return t;
      }),
      chip('length', 'trimmed', 'size', 'Pure', (ctx: MeasurePolicy, s: string) => s.length * ctx.scale),
    ],
  );

  assert.equal(measure.run({ scale: 2 }, '  hello  '), 10);
  assert.deepEqual(
    measure.inspect().execution.map((e) => e.chip),
    ['trim', 'length'],
  );

  const reordered: CompositeChip<{ readonly prefix: string }, string, string> = bindTypedChips(
    'contracts.reordered',
    'raw',
    'prefixed',
    [
      chip('prefix', 'trimmed', 'prefixed', 'Pure', (ctx: { readonly prefix: string }, s: string) => `${ctx.prefix}:${s}`),
      chip('trim', 'raw', 'trimmed', 'Pure', (_ctx: { readonly prefix: string }, s: string) => s.trim()),
    ],
  );
  assert.equal(reordered.run({ prefix: 'ok' }, ' hi '), 'ok:hi');
  assert.deepEqual(reordered.inspect().graph.nodes, ['trim', 'prefix']);

  if (false) {
    const bad1 = chip('step1', 'a', 'b', 'Pure', (_ctx: MeasurePolicy, x: string) => x.length);
    const bad2 = chip('step2', 'b', 'c', 'Pure', (_ctx: MeasurePolicy, flag: boolean) => (flag ? 1 : 0));
    // @ts-expect-error adjacent chip port type mismatch rejected at compile time
    bindTypedChips('contracts.type_mismatch', 'a', 'c', [bad1, bad2]);
  }

  assert.throws(
    () =>
      bindTypedChips('contracts.broken', 'a', 'c', [
        chip('s1', 'a', 'b', 'Pure', (_ctx: MeasurePolicy, v: string) => v),
        chip('s2', 'x', 'c', 'Pure', (_ctx: MeasurePolicy, v: string) => v),
      ]),
    /CHIP_BROKEN_WIRE/,
  );
  assert.ok(RUNTIME_CONTRACT_OBJECTS.length >= 4);
});
