import { describe, expect, it } from 'vitest';
import { isFsmOpEnabled, lookupRow } from './table-engine';

describe('table engine live helpers', () => {
  it('selects unique and ordered rows through the shared WASM engine', () => {
    expect(lookupRow([0, 1], (n) => n === 1)).toBe(1);
    expect(lookupRow([0, 1], () => false)).toBeUndefined();
    expect(lookupRow([1, 2], (n) => n >= 1, 'ordered')).toBe(1);
  });

  it('rejects ambiguous predicates', () => {
    expect(() => lookupRow([1, 2], () => true)).toThrow('TABLE_RULE_AMBIGUOUS');
  });

  it('checks enabled operations from caller-provided rows', () => {
    expect(isFsmOpEnabled([{ op: 'start', enabled: true }], 'start')).toBe(true);
    expect(isFsmOpEnabled([{ op: 'start', enabled: false }], 'start')).toBe(false);
    expect(isFsmOpEnabled(undefined, 'start')).toBe(false);
  });
});
