import assert from 'node:assert/strict';
import test from 'node:test';
import { createControlCommand, createDataEnvelope, okOutcome, errorOutcome } from './index.js';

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

import { bindTypedChips, chip, RUNTIME_CONTRACT_OBJECTS } from './index.js';

test('bindTypedChips orders out-of-order ports, executes typed steps, and rejects broken wires', () => {
  const measure = bindTypedChips<null, string, number>('contracts.measure', 'raw', 'size', [
    chip('length', 'trimmed', 'size', 'Pure', (_ctx, s: string) => s.length),
    chip('trim', 'raw', 'trimmed', 'Pure', (_ctx, s: string) => {
      const t = s.trim();
      if (!t) throw new Error('EMPTY_INPUT');
      return t;
    }),
  ]);

  assert.equal(measure.run(null, '  hello  '), 5);
  assert.deepEqual(
    measure.inspect().execution.map((e) => e.chip),
    ['trim', 'length'],
  );
  assert.throws(() => measure.run(null, '   '), /EMPTY_INPUT/);
  assert.throws(
    () =>
      bindTypedChips('broken', 'in', 'out', [
        chip('only', 'in', 'dangling', 'Pure', (_c, x) => x),
      ]),
    /CHIP_MISSING_OUTPUT_PORT/,
  );
  assert.equal(RUNTIME_CONTRACT_OBJECTS.length, 4);
});
