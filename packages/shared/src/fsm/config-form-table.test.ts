import { describe, expect, it } from 'vitest';
import {
  clampConfigFormNumber,
  evaluateVisibleFormSections,
  type ConfigFormSectionRow,
} from './config-form-table';

describe('config-form-table', () => {
  const table: readonly ConfigFormSectionRow<'terminal' | 'input', { advanced: boolean; lines: number }>[] = [
    {
      id: 'cache',
      category: 'terminal',
      title: '终端缓存',
      fields: [
        {
          kind: 'number',
          id: 'cache-lines',
          inputId: 'cache-input',
          label: '缓存行数',
          min: 200,
          max: 3000,
          getValue: (c) => c.lines,
          onChange: () => {},
        },
      ],
    },
    {
      id: 'adv-input',
      category: 'input',
      visibleGuard: (c) => c.advanced,
      fields: [],
    },
  ];

  it('filters sections declaratively by active category and visibleGuard', () => {
    expect(evaluateVisibleFormSections(table, 'all', 'terminal', { advanced: false, lines: 1000 }).map((s) => s.id)).toEqual(['cache']);
    expect(evaluateVisibleFormSections(table, 'terminal', 'input', { advanced: true, lines: 1000 })).toEqual([]);
    expect(evaluateVisibleFormSections(table, 'all', 'input', { advanced: false, lines: 1000 })).toEqual([]);
    expect(evaluateVisibleFormSections(table, 'input', 'input', { advanced: true, lines: 1000 }).map((s) => s.id)).toEqual(['adv-input']);
  });

  it('clamps numeric inputs deterministically', () => {
    expect(clampConfigFormNumber('50', 1000, 200, 3000)).toBe(200);
    expect(clampConfigFormNumber('9999', 1000, 200, 3000)).toBe(3000);
    expect(clampConfigFormNumber('abc', 1200, 200, 3000)).toBe(1200);
  });
});
