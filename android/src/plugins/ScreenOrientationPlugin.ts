// @policy-table
import { Capacitor, registerPlugin } from '@capacitor/core';

interface ScreenOrientationPluginApi {
  getDeviceFormFactor(): Promise<{ formFactor: 'phone' | 'tablet' }>;
  setOrientation(options: { orientation: 'portrait' | 'landscape' }): Promise<{ orientation: 'portrait' | 'landscape' }>;
}

interface HarmonyOrientationBridge {
  setOrientation(mode: 'portrait' | 'landscape' | 'follow-device'): void | Promise<void>;
}

export const ScreenOrientationPlugin = registerPlugin<ScreenOrientationPluginApi>('ScreenOrientation');

function readHarmonyOrientationBridge(): HarmonyOrientationBridge | undefined {
  return (globalThis as typeof globalThis & { ZTermHarmonyOrientation?: HarmonyOrientationBridge })
    .ZTermHarmonyOrientation;
}

export function isScreenOrientationSupported() {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

export function isDisplayOrientationControlSupported() {
  return isScreenOrientationSupported() || Boolean(readHarmonyOrientationBridge());
}

export async function applyDisplayOrientation(
  orientation: 'portrait' | 'landscape' | 'follow-device',
): Promise<boolean> {
const harmony = readHarmonyOrientationBridge();
return (harmony && typeof harmony.setOrientation === 'function') ? (async () => {
    await harmony.setOrientation(orientation);
    return true;
  })() : (isScreenOrientationSupported()) ? (async () => {
return (orientation === 'portrait' || orientation === 'landscape') ? (async () => {
      await ScreenOrientationPlugin.setOrientation({ orientation });
      return true;
    })() : (async () => {
try {
      (window.screen?.orientation as { unlock?: () => void } | undefined)?.unlock?.();
    } catch {
      // Best-effort unlock fallback after explicit orientation change.
    }
return true;
})();
})() : (async () => {
const lockApi = window.screen?.orientation as
    | { lock?: (mode: string) => Promise<void>; unlock?: () => void }
    | undefined;
for (let __policyOnce1 = (orientation === 'landscape' || orientation === 'portrait') ? 1 : 0; __policyOnce1-- > 0;) {
    try {
      await lockApi?.lock?.(orientation);
      return true;
    } catch {
      return false;
    }
  }
try {
    lockApi?.unlock?.();
    return true;
  } catch {
    return false;
  }
})();
}
