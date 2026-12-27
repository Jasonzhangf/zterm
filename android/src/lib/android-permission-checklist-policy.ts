// @policy-table
import type { PermissionCheckResult } from '@zterm/shared';
import { decideWorkspaceOrdered } from '@zterm/shared/workspace/workspace-policy-wasm';

export interface NotificationPermissionStatusRule {
  readonly display?: string;
  readonly result: PermissionCheckResult;
}

export const NOTIFICATION_PERMISSION_STATUS_RULES: readonly NotificationPermissionStatusRule[] = Object.freeze([
  { display: 'granted', result: { status: 'granted' } },
  { display: 'denied', result: { status: 'denied', detail: '可在系统通知设置中重新开启' } },
  { result: { status: 'missing' } },
]);

export function decideNotificationPermissionStatus(
  display: string | undefined,
  rules: readonly NotificationPermissionStatusRule[] = NOTIFICATION_PERMISSION_STATUS_RULES,
): PermissionCheckResult {
  return decideWorkspaceOrdered(rules, { display: display ?? '' }).result;
}

export type BatteryOptimizationCheckAction =
  | 'unsupported'
  | 'granted'
  | 'missing-with-rom-hint'
  | 'missing-default';

export interface BatteryOptimizationCheckRule {
  readonly hasRomChecklist?: boolean;
  readonly hasBatteryItem?: boolean;
  readonly batteryOk?: boolean;
  readonly hasRomHint?: boolean;
  readonly action: BatteryOptimizationCheckAction;
}

export const BATTERY_OPTIMIZATION_CHECK_RULES: readonly BatteryOptimizationCheckRule[] = Object.freeze([
  { hasRomChecklist: false, action: 'unsupported' },
  { hasBatteryItem: false, action: 'unsupported' },
  { batteryOk: true, action: 'granted' },
  { hasRomHint: true, action: 'missing-with-rom-hint' },
  { action: 'missing-default' },
]);

export function decideBatteryOptimizationCheck(
  facts: {
    readonly hasRomChecklist: boolean;
    readonly hasBatteryItem: boolean;
    readonly batteryOk: boolean;
    readonly hasRomHint: boolean;
  },
  rules: readonly BatteryOptimizationCheckRule[] = BATTERY_OPTIMIZATION_CHECK_RULES,
): BatteryOptimizationCheckAction {
  return decideWorkspaceOrdered(rules, {
    hasRomChecklist: facts.hasRomChecklist,
    hasBatteryItem: facts.hasBatteryItem,
    batteryOk: facts.batteryOk,
    hasRomHint: facts.hasRomHint,
  }).action;
}

export type BatteryOptimizationRequestAction = 'unsupported' | 'granted' | 'missing';

export interface BatteryOptimizationRequestRule {
  readonly hasRomChecklist?: boolean;
  readonly batteryOk?: boolean;
  readonly action: BatteryOptimizationRequestAction;
}

export const BATTERY_OPTIMIZATION_REQUEST_RULES: readonly BatteryOptimizationRequestRule[] = Object.freeze([
  { hasRomChecklist: false, action: 'unsupported' },
  { batteryOk: true, action: 'granted' },
  { action: 'missing' },
]);

export function decideBatteryOptimizationRequest(
  facts: { readonly hasRomChecklist: boolean; readonly batteryOk: boolean },
  rules: readonly BatteryOptimizationRequestRule[] = BATTERY_OPTIMIZATION_REQUEST_RULES,
): BatteryOptimizationRequestAction {
  return decideWorkspaceOrdered(rules, {
    hasRomChecklist: facts.hasRomChecklist,
    batteryOk: facts.batteryOk,
  }).action;
}

export type HostCheckAction = 'unsupported' | 'granted' | 'missing';

export interface HostCaptureCheckRule {
  readonly hasGetHostStatus?: boolean;
  readonly hostActive?: boolean;
  readonly hasCaptureReady?: boolean;
  readonly action: HostCheckAction;
}

export const HOST_CAPTURE_CHECK_RULES: readonly HostCaptureCheckRule[] = Object.freeze([
  { hasGetHostStatus: false, action: 'unsupported' },
  { hostActive: false, action: 'unsupported' },
  { hasCaptureReady: true, action: 'granted' },
  { action: 'missing' },
]);

export function decideHostCaptureCheck(
  facts: {
    readonly hasGetHostStatus: boolean;
    readonly hostActive: boolean;
    readonly hasCaptureReady: boolean;
  },
  rules: readonly HostCaptureCheckRule[] = HOST_CAPTURE_CHECK_RULES,
): HostCheckAction {
  return decideWorkspaceOrdered(rules, {
    hasGetHostStatus: facts.hasGetHostStatus,
    hostActive: facts.hostActive,
    hasCaptureReady: facts.hasCaptureReady,
  }).action;
}

export type HostCaptureRequestStrategy =
  | 'unsupported'
  | 'try-root-then-projection'
  | 'try-shizuku-then-projection'
  | 'try-projection-only';

export interface HostCaptureRequestStrategyRule {
  readonly hasGetHostStatus?: boolean;
  readonly prefersRoot?: boolean;
  readonly prefersShizukuReady?: boolean;
  readonly strategy: HostCaptureRequestStrategy;
}

export const HOST_CAPTURE_REQUEST_STRATEGY_RULES: readonly HostCaptureRequestStrategyRule[] = Object.freeze([
  { hasGetHostStatus: false, strategy: 'unsupported' },
  { prefersRoot: true, strategy: 'try-root-then-projection' },
  { prefersShizukuReady: true, strategy: 'try-shizuku-then-projection' },
  { strategy: 'try-projection-only' },
]);

export function decideHostCaptureRequestStrategy(
  facts: {
    readonly hasGetHostStatus: boolean;
    readonly prefersRoot: boolean;
    readonly prefersShizukuReady: boolean;
  },
  rules: readonly HostCaptureRequestStrategyRule[] = HOST_CAPTURE_REQUEST_STRATEGY_RULES,
): HostCaptureRequestStrategy {
  return decideWorkspaceOrdered(rules, {
    hasGetHostStatus: facts.hasGetHostStatus,
    prefersRoot: facts.prefersRoot,
    prefersShizukuReady: facts.prefersShizukuReady,
  }).strategy;
}

export interface HostAccessibilityCheckRule {
  readonly hasGetHostStatus?: boolean;
  readonly hostActive?: boolean;
  readonly privilegedWorkerConnected?: boolean;
  readonly accessibilityEnabled?: boolean;
  readonly action: HostCheckAction;
}

export const HOST_A11Y_CHECK_RULES: readonly HostAccessibilityCheckRule[] = Object.freeze([
  { hasGetHostStatus: false, action: 'unsupported' },
  { hostActive: false, action: 'unsupported' },
  { privilegedWorkerConnected: true, action: 'unsupported' },
  { accessibilityEnabled: true, action: 'granted' },
  { action: 'missing' },
]);

export function decideHostAccessibilityCheck(
  facts: {
    readonly hasGetHostStatus: boolean;
    readonly hostActive: boolean;
    readonly privilegedWorkerConnected: boolean;
    readonly accessibilityEnabled: boolean;
  },
  rules: readonly HostAccessibilityCheckRule[] = HOST_A11Y_CHECK_RULES,
): HostCheckAction {
  return decideWorkspaceOrdered(rules, {
    hasGetHostStatus: facts.hasGetHostStatus,
    hostActive: facts.hostActive,
    privilegedWorkerConnected: facts.privilegedWorkerConnected,
    accessibilityEnabled: facts.accessibilityEnabled,
  }).action;
}
