// @policy-table
/**
 * Generic Declarative Config & Settings Form Schema Table Engine.
 * Wave A5: bounds clamping and section visibility filtering delegate to zero-import `v3` WASM op `60`.
 */

import { makeV3Chip } from '../chips/v3-chip-wasm.js';

export interface ConfigFormOptionItem {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
}

interface ContextStringGetter<TCtx> {
  (ctx: TCtx): string;
}

interface ContextNumberGetter<TCtx> {
  (ctx: TCtx): number;
}

interface ContextBooleanGetter<TCtx> {
  (ctx: TCtx): boolean;
}

interface ContextStringChange<TCtx> {
  (nextValue: string, ctx: TCtx): void;
}

interface ContextNumberChange<TCtx> {
  (clampedValue: number, ctx: TCtx): void;
}

interface ContextBooleanToggle<TCtx> {
  (nextChecked: boolean, ctx: TCtx): void;
}

interface ContextBooleanFormatter<TCtx> {
  (checked: boolean, ctx: TCtx): string;
}

export type ConfigFormFieldRow<TCtx = unknown> =
  | {
      readonly kind: 'select';
      readonly id: string;
      readonly fieldHeading?: string;
      readonly ariaLabel?: string;
      readonly testId?: string;
      readonly options: readonly ConfigFormOptionItem[];
      readonly getValue?: ContextStringGetter<TCtx>;
      readonly getDefaultValue?: ContextStringGetter<TCtx>;
      readonly onChange: ContextStringChange<TCtx>;
    }
  | {
      readonly kind: 'segment';
      readonly id: string;
      readonly options: readonly ConfigFormOptionItem[];
      readonly getValue: ContextStringGetter<TCtx>;
      readonly onChange: ContextStringChange<TCtx>;
    }
  | {
      readonly kind: 'skin-cards';
      readonly id: string;
      readonly options: readonly ConfigFormOptionItem[];
      readonly getValue: ContextStringGetter<TCtx>;
      readonly onChange: ContextStringChange<TCtx>;
    }
  | {
      readonly kind: 'number';
      readonly id: string;
      readonly inputId: string;
      readonly label: string;
      readonly min: number;
      readonly max?: number;
      readonly getValue: ContextNumberGetter<TCtx>;
      readonly onChange: ContextNumberChange<TCtx>;
    }
  | {
      readonly kind: 'toggle';
      readonly id: string;
      readonly fieldHeading?: string;
      readonly showToggleGlyph?: boolean;
      readonly getChecked: ContextBooleanGetter<TCtx>;
      readonly formatLabel: ContextBooleanFormatter<TCtx>;
      readonly onToggle: ContextBooleanToggle<TCtx>;
    };

export interface ConfigFormSectionRow<TCategory extends string = string, TCtx = unknown> {
  readonly id: string;
  readonly category: TCategory;
  readonly title?: string;
  readonly descriptionLines?: readonly string[];
  readonly descriptionTestId?: string;
  readonly visibleGuard?: ContextBooleanGetter<TCtx>;
  readonly fields: readonly ConfigFormFieldRow<TCtx>[];
}

const evalConfigFormChip = makeV3Chip<
  Record<string, unknown>,
  Record<string, unknown>
>('config_form_eval');

export function clampConfigFormNumber(
  rawInput: string,
  fallback: number,
  min: number,
  max?: number,
): number {
  const out = evalConfigFormChip({
    op: 'clamp-number',
    rawInput,
    fallback,
    min,
    max: max ?? null,
  }) as { value: number };
  return out.value;
}

export function evaluateVisibleFormSections<TCategory extends string, TCtx>(
  table: readonly ConfigFormSectionRow<TCategory, TCtx>[],
  activeCategory: TCategory | 'all',
  groupCategory: TCategory,
  ctx: TCtx,
): ConfigFormSectionRow<TCategory, TCtx>[] {
  function toSectionGate(row: ConfigFormSectionRow<TCategory, TCtx>) {
    const hasGuard = typeof row.visibleGuard === 'function';
    return {
      category: row.category,
      hasGuard,
      guardPassed: !hasGuard || Boolean(row.visibleGuard!(ctx)),
    };
  }
  const out = evalConfigFormChip({
    op: 'visible-section-indices',
    activeCategory,
    groupCategory,
    sections: Array.from(table, toSectionGate),
  }) as { indices: number[] };
  function pickSection(index: number): ConfigFormSectionRow<TCategory, TCtx> {
    return table[index]!;
  }
  return Array.from(out.indices, pickSection);
}
