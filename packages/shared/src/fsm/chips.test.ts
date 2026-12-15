import { describe, expect, it } from 'vitest';
import { asyncChip, bindAsyncTypedChips, bindTypedChips, chip } from './chips';
import { SHARED_ONTOLOGY_OBJECTS, SHARED_ONTOLOGY_RELATIONS } from '../config/ontology';

describe('@zterm/shared CompositeChip compiler & Ontology', () => {
  it('sorts chips by port dependencies, composes sub-circuits, and exposes inspection graph', async () => {
    const inner = bindTypedChips<{ prefix: string }, string, string>(
      'shared.normalize',
      'raw',
      'clean',
      [
        chip('prefix', 'trimmed', 'clean', 'Pure', (ctx, val: string) => `${ctx.prefix}:${val}`),
        chip('trim', 'raw', 'trimmed', 'Pure', (_ctx, val: string) => val.trim()),
      ],
    );

    const outer = bindAsyncTypedChips<{ prefix: string }, string, { label: string; len: number }>(
      'shared.pipeline',
      'input',
      'projected',
      [
        asyncChip('project', 'labeled', 'projected', 'Pure', async (_ctx, label: string) => ({
          label,
          len: label.length,
        })),
        asyncChip('normalize', 'input', 'labeled', 'Pure', (ctx, raw: string) => inner.run(ctx, raw)),
      ],
    );

    const out = await outer.run({ prefix: 'zt' }, '  atlas  ');
    expect(out).toEqual({ label: 'zt:atlas', len: 8 });
    expect(outer.inspect().graph.nodes).toEqual(['normalize', 'project']);
    expect(SHARED_ONTOLOGY_OBJECTS.length).toBeGreaterThanOrEqual(17);
    expect(SHARED_ONTOLOGY_RELATIONS.length).toBeGreaterThanOrEqual(16);
  });
});
