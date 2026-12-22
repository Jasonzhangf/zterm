// @policy-table
/**
 * Generic Declarative Config & Settings Form Schema Table Engine.
 *
 * Models every settings / preference UI surface as a pure data table of
 * `ConfigFormSectionRow` & `ConfigFormFieldRow` specifications (`select`,
 * `segment`, `skin-cards`, `number`, `toggle`), eliminating repetitive
 * hand-written JSX form boilerplate while keeping all labels, accessibility
 * attributes, bounds clamping, and visibility guards declarative.
 */

export interface ConfigFormOptionItem {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
}

export type ConfigFormFieldRow<TCtx = unknown> =
  | {
      readonly kind: 'select';
      readonly id: string;
      readonly fieldHeading?: string;
      readonly ariaLabel?: string;
      readonly testId?: string;
      readonly options: readonly ConfigFormOptionItem[];
      readonly getValue?: (ctx: TCtx) => string;
      readonly getDefaultValue?: (ctx: TCtx) => string;
      readonly onChange: (nextValue: string, ctx: TCtx) => void;
    }
  | {
      readonly kind: 'segment';
      readonly id: string;
      readonly options: readonly ConfigFormOptionItem[];
      readonly getValue: (ctx: TCtx) => string;
      readonly onChange: (nextValue: string, ctx: TCtx) => void;
    }
  | {
      readonly kind: 'skin-cards';
      readonly id: string;
      readonly options: readonly ConfigFormOptionItem[];
      readonly getValue: (ctx: TCtx) => string;
      readonly onChange: (nextValue: string, ctx: TCtx) => void;
    }
  | {
      readonly kind: 'number';
      readonly id: string;
      readonly inputId: string;
      readonly label: string;
      readonly min: number;
      readonly max?: number;
      readonly getValue: (ctx: TCtx) => number;
      readonly onChange: (clampedValue: number, ctx: TCtx) => void;
    }
  | {
      readonly kind: 'toggle';
      readonly id: string;
      readonly fieldHeading?: string;
      readonly showToggleGlyph?: boolean;
      readonly getChecked: (ctx: TCtx) => boolean;
      readonly formatLabel: (checked: boolean, ctx: TCtx) => string;
      readonly onToggle: (nextChecked: boolean, ctx: TCtx) => void;
    };

export interface ConfigFormSectionRow<TCategory extends string = string, TCtx = unknown> {
  readonly id: string;
  readonly category: TCategory;
  readonly title?: string;
  readonly descriptionLines?: readonly string[];
  readonly descriptionTestId?: string;
  readonly visibleGuard?: (ctx: TCtx) => boolean;
  readonly fields: readonly ConfigFormFieldRow<TCtx>[];
}

export function clampConfigFormNumber(
  rawInput: string,
  fallback: number,
  min: number,
  max?: number,
): number {
  const parsed = Number.parseInt(rawInput, 10);
  const base = Number.isFinite(parsed) ? parsed : fallback;
  const value = Math.max(min, base);
  return max === undefined ? value : Math.min(max, value);
}

export function evaluateVisibleFormSections<TCategory extends string, TCtx>(
  table: readonly ConfigFormSectionRow<TCategory, TCtx>[],
  activeCategory: TCategory | 'all',
  groupCategory: TCategory,
  ctx: TCtx,
): ConfigFormSectionRow<TCategory, TCtx>[] {
return (activeCategory !== 'all' && activeCategory !== groupCategory) ? (() => {
    return [];
  })() : (() => {
return table.filter(
    (row) => row.category === groupCategory && (!row.visibleGuard || row.visibleGuard(ctx)),
  );
})();
}
