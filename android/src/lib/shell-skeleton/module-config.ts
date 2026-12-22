// @policy-table
import type { ReactElement } from 'react';
import type { ShellControlEventMap, TypedEventBus } from './event-bus';
import type { ModuleOperator } from './operator-contract';
import type { ShellViewportProfile } from './viewport-profile';

export type DomainModuleId = 'tui' | 'stream' | 'monitor';

export type CornerSlotId = 'tl' | 'tr' | 'bl' | 'br';

export type OverlayKind =
  | 'popover'
  | 'drawer-left'
  | 'drawer-right'
  | 'sheet-bottom'
  | 'floating-bar';

export type CornerTriggerStatusTone =
  | 'neutral'
  | 'ok'
  | 'active'
  | 'warn'
  | 'danger';

export const ALL_DOMAIN_MODULES: readonly DomainModuleId[] = Object.freeze([
  'tui',
  'stream',
  'monitor',
]);

export const ALL_CORNER_SLOTS: readonly CornerSlotId[] = Object.freeze([
  'tl',
  'tr',
  'bl',
  'br',
]);

export const VALID_OVERLAY_KINDS: readonly OverlayKind[] = Object.freeze([
  'popover',
  'drawer-left',
  'drawer-right',
  'sheet-bottom',
  'floating-bar',
]);

export interface CornerTriggerProjection {
  readonly label: string;
  readonly icon?: string;
  readonly statusTone?: CornerTriggerStatusTone;
  readonly badgeCount?: number;
  readonly visible: boolean;
}

export interface CornerSlotConfig<TProjection> {
  readonly slot: CornerSlotId;
  readonly overlayKind: OverlayKind;
  readonly autoDismissOnCommit: boolean;
  projectTrigger(projection: TProjection): CornerTriggerProjection;
}

export interface OperatorRuntimeContext {
  readonly eventBus: TypedEventBus<ShellControlEventMap>;
  readonly getViewportProfile: () => ShellViewportProfile;
  readonly services?: Readonly<Record<string, unknown>>;
}

export interface StageComponentProps<TProjection, TIntent> {
  readonly windowId: string;
  readonly focused: boolean;
  readonly projection: TProjection;
  readonly viewportProfile: ShellViewportProfile;
  dispatchIntent(intent: TIntent): void;
}

export interface CornerPanelComponentProps<TProjection, TIntent> {
  readonly windowId: string;
  readonly slot: CornerSlotId;
  readonly projection: TProjection;
  readonly viewportProfile: ShellViewportProfile;
  dispatchIntent(intent: TIntent): void;
  requestDismiss(reason?: 'commit' | 'manual'): void;
}

export type StageComponentType<TProjection, TIntent> = (
  props: StageComponentProps<TProjection, TIntent>,
) => ReactElement | null;

export type CornerPanelComponentType<TProjection, TIntent> = (
  props: CornerPanelComponentProps<TProjection, TIntent>,
) => ReactElement | null;

export interface ShellModuleConfig<TState = unknown, TIntent = unknown, TProjection = unknown> {
  readonly moduleId: DomainModuleId;
  readonly displayName: string;
  readonly requiredCapabilities: readonly string[];
  readonly corners: Readonly<Record<CornerSlotId, CornerSlotConfig<TProjection>>>;
  createOperator(
    context: OperatorRuntimeContext,
  ): ModuleOperator<TState, TIntent, TProjection>;
  readonly StageComponent: StageComponentType<TProjection, TIntent>;
  readonly CornerPanelComponent: CornerPanelComponentType<TProjection, TIntent>;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyShellModuleConfig = ShellModuleConfig<any, any, any>;

export interface ShellModuleValidationResult {
  readonly valid: boolean;
  readonly errors: readonly string[];
}

export function validateShellModuleConfig(
  config: AnyShellModuleConfig,
): ShellModuleValidationResult {
const errors: string[] = [];
return (!config || typeof config !== 'object') ? (() => {
    return { valid: false, errors: ['Module config must be a non-null object.'] };
  })() : (() => {
((!ALL_DOMAIN_MODULES.includes(config.moduleId)) ? (() => {
    errors.push(`Invalid moduleId "${String(config.moduleId)}". Expected one of: ${ALL_DOMAIN_MODULES.join(', ')}.`);
  })() : undefined);
((typeof config.displayName !== 'string' || config.displayName.trim().length === 0) ? (() => {
    errors.push('displayName must be a non-empty string.');
  })() : undefined);
for (const __policyCond1 of [(!Array.isArray(config.requiredCapabilities))]) { for (let __policyOnce1 = __policyCond1 ? 1 : 0; __policyOnce1-- > 0;) {
    errors.push('requiredCapabilities must be an array of capability identifiers.');
  } for (let __policyElse1 = __policyCond1 ? 0 : 1; __policyElse1-- > 0;) {
    __policyT1: for (const cap of config.requiredCapabilities) {
      for (let __policyOnce3 = (typeof cap !== 'string' || cap.trim().length === 0) ? 1 : 0; __policyOnce3-- > 0;) {
        errors.push('requiredCapabilities entries must be non-empty strings.');
        break __policyT1;
      }
    }
  } }
((typeof config.createOperator !== 'function') ? (() => {
    errors.push('createOperator must be a factory function.');
  })() : undefined);
((typeof config.StageComponent !== 'function') ? (() => {
    errors.push('StageComponent must be a stateless component function.');
  })() : undefined);
((typeof config.CornerPanelComponent !== 'function') ? (() => {
    errors.push('CornerPanelComponent must be a stateless component function.');
  })() : undefined);
for (const __policyCond2 of [(!config.corners || typeof config.corners !== 'object')]) { for (let __policyOnce2 = __policyCond2 ? 1 : 0; __policyOnce2-- > 0;) {
    errors.push('corners map must define tl, tr, bl, and br.');
  } for (let __policyElse2 = __policyCond2 ? 0 : 1; __policyElse2-- > 0;) {
    __policyT2: for (const slot of ALL_CORNER_SLOTS) {
      const slotCfg = config.corners[slot];
      for (let __policyOnce7 = (!slotCfg) ? 1 : 0; __policyOnce7-- > 0;) {
        errors.push(`Missing corner configuration for slot "${slot}".`);
        continue __policyT2;
      }
      ((slotCfg.slot !== slot) ? (() => {
        errors.push(`Corner slot mismatch: key "${slot}" declared slot="${String(slotCfg.slot)}".`);
      })() : undefined);
      ((!VALID_OVERLAY_KINDS.includes(slotCfg.overlayKind)) ? (() => {
        errors.push(`Invalid overlayKind "${String(slotCfg.overlayKind)}" on corner "${slot}".`);
      })() : undefined);
      ((typeof slotCfg.autoDismissOnCommit !== 'boolean') ? (() => {
        errors.push(`Corner "${slot}" autoDismissOnCommit must be a boolean.`);
      })() : undefined);
      ((typeof slotCfg.projectTrigger !== 'function') ? (() => {
        errors.push(`Corner "${slot}" projectTrigger must be a pure function.`);
      })() : undefined);
    }
  } }
return {
    valid: errors.length === 0,
    errors,
  };
})();
}

export function assertValidShellModuleConfig<TState, TIntent, TProjection>(
  config: ShellModuleConfig<TState, TIntent, TProjection>,
): ShellModuleConfig<TState, TIntent, TProjection> {
const result = validateShellModuleConfig(config);
return (!result.valid) ? (() => {
    throw new Error(
      `[ShellModuleConfig:${String(config?.moduleId ?? 'unknown')}] Invalid module config: ${result.errors.join(' ')}`,
    );
  })() : (() => {
return config;
})();
}
