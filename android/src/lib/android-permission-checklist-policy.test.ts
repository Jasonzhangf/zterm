import { describe, expect, it } from 'vitest';
import {
  BATTERY_OPTIMIZATION_CHECK_RULES,
  BATTERY_OPTIMIZATION_REQUEST_RULES,
  HOST_A11Y_CHECK_RULES,
  HOST_CAPTURE_CHECK_RULES,
  HOST_CAPTURE_REQUEST_STRATEGY_RULES,
  NOTIFICATION_PERMISSION_STATUS_RULES,
  decideBatteryOptimizationCheck,
  decideBatteryOptimizationRequest,
  decideHostAccessibilityCheck,
  decideHostCaptureCheck,
  decideHostCaptureRequestStrategy,
  decideNotificationPermissionStatus,
} from './android-permission-checklist-policy';

describe('android-permission-checklist-policy', () => {
  it('maps notification permission display states and supports table swap', () => {
    expect(decideNotificationPermissionStatus('granted')).toEqual({ status: 'granted' });
    expect(decideNotificationPermissionStatus('denied')).toEqual({
      status: 'denied',
      detail: '可在系统通知设置中重新开启',
    });
    expect(decideNotificationPermissionStatus('prompt')).toEqual({ status: 'missing' });
    expect(decideNotificationPermissionStatus(undefined)).toEqual({ status: 'missing' });

    const swapped = NOTIFICATION_PERMISSION_STATUS_RULES.map((row) => (
      row.display === 'granted' ? { ...row, result: { status: 'missing' as const } } : row
    ));
    expect(decideNotificationPermissionStatus('granted', swapped)).toEqual({ status: 'missing' });
  });

  it('decides battery optimization check and request actions with table swap', () => {
    expect(decideBatteryOptimizationCheck({
      hasRomChecklist: false,
      hasBatteryItem: false,
      batteryOk: false,
      hasRomHint: false,
    })).toBe('unsupported');
    expect(decideBatteryOptimizationCheck({
      hasRomChecklist: true,
      hasBatteryItem: true,
      batteryOk: true,
      hasRomHint: true,
    })).toBe('granted');
    expect(decideBatteryOptimizationCheck({
      hasRomChecklist: true,
      hasBatteryItem: true,
      batteryOk: false,
      hasRomHint: true,
    })).toBe('missing-with-rom-hint');
    expect(decideBatteryOptimizationCheck({
      hasRomChecklist: true,
      hasBatteryItem: true,
      batteryOk: false,
      hasRomHint: false,
    })).toBe('missing-default');

    const swappedCheck = BATTERY_OPTIMIZATION_CHECK_RULES.map((row) => (
      row.hasRomHint === true ? { ...row, action: 'missing-default' as const } : row
    ));
    expect(decideBatteryOptimizationCheck({
      hasRomChecklist: true,
      hasBatteryItem: true,
      batteryOk: false,
      hasRomHint: true,
    }, swappedCheck)).toBe('missing-default');

    expect(decideBatteryOptimizationRequest({ hasRomChecklist: false, batteryOk: false })).toBe('unsupported');
    expect(decideBatteryOptimizationRequest({ hasRomChecklist: true, batteryOk: true })).toBe('granted');
    expect(decideBatteryOptimizationRequest({ hasRomChecklist: true, batteryOk: false })).toBe('missing');

    const swappedReq = BATTERY_OPTIMIZATION_REQUEST_RULES.map((row) => (
      row.batteryOk === true ? { ...row, action: 'missing' as const } : row
    ));
    expect(decideBatteryOptimizationRequest({ hasRomChecklist: true, batteryOk: true }, swappedReq)).toBe('missing');
  });

  it('decides host capture check and request strategy with table swap', () => {
    expect(decideHostCaptureCheck({
      hasGetHostStatus: true,
      hostActive: true,
      hasCaptureReady: true,
    })).toBe('granted');
    expect(decideHostCaptureCheck({
      hasGetHostStatus: true,
      hostActive: true,
      hasCaptureReady: false,
    })).toBe('missing');
    expect(decideHostCaptureCheck({
      hasGetHostStatus: true,
      hostActive: false,
      hasCaptureReady: true,
    })).toBe('unsupported');

    const swappedCapCheck = HOST_CAPTURE_CHECK_RULES.map((row) => (
      row.hasCaptureReady === true ? { ...row, action: 'missing' as const } : row
    ));
    expect(decideHostCaptureCheck({
      hasGetHostStatus: true,
      hostActive: true,
      hasCaptureReady: true,
    }, swappedCapCheck)).toBe('missing');

    expect(decideHostCaptureRequestStrategy({
      hasGetHostStatus: true,
      prefersRoot: true,
      prefersShizukuReady: false,
    })).toBe('try-root-then-projection');
    expect(decideHostCaptureRequestStrategy({
      hasGetHostStatus: true,
      prefersRoot: false,
      prefersShizukuReady: true,
    })).toBe('try-shizuku-then-projection');
    expect(decideHostCaptureRequestStrategy({
      hasGetHostStatus: true,
      prefersRoot: false,
      prefersShizukuReady: false,
    })).toBe('try-projection-only');

    const swappedStrategy = HOST_CAPTURE_REQUEST_STRATEGY_RULES.map((row) => (
      row.prefersRoot === true ? { ...row, strategy: 'try-projection-only' as const } : row
    ));
    expect(decideHostCaptureRequestStrategy({
      hasGetHostStatus: true,
      prefersRoot: true,
      prefersShizukuReady: false,
    }, swappedStrategy)).toBe('try-projection-only');
  });

  it('decides host accessibility check with table swap', () => {
    expect(decideHostAccessibilityCheck({
      hasGetHostStatus: true,
      hostActive: true,
      privilegedWorkerConnected: true,
      accessibilityEnabled: true,
    })).toBe('unsupported');
    expect(decideHostAccessibilityCheck({
      hasGetHostStatus: true,
      hostActive: true,
      privilegedWorkerConnected: false,
      accessibilityEnabled: true,
    })).toBe('granted');
    expect(decideHostAccessibilityCheck({
      hasGetHostStatus: true,
      hostActive: true,
      privilegedWorkerConnected: false,
      accessibilityEnabled: false,
    })).toBe('missing');

    const swappedA11y = HOST_A11Y_CHECK_RULES.map((row) => (
      row.accessibilityEnabled === true ? { ...row, action: 'missing' as const } : row
    ));
    expect(decideHostAccessibilityCheck({
      hasGetHostStatus: true,
      hostActive: true,
      privilegedWorkerConnected: false,
      accessibilityEnabled: true,
    }, swappedA11y)).toBe('missing');
  });
});
