// Runtime browser/native platform detection for settings; capability rules live in settings-page-policy.ts.
import type { DetectSettingsPlatformInput, SettingsPlatformKind } from './settings-page-policy';

export function detectSettingsPlatform(input: DetectSettingsPlatformInput): SettingsPlatformKind {
  const ua = input.userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '');
  const win = typeof window !== 'undefined'
    ? (window as Window & { ZTermHarmonyOta?: unknown; ZTermHarmonySystemBars?: unknown })
    : undefined;
  const hasOta = input.hasHarmonyOtaBridge ?? Boolean(win?.ZTermHarmonyOta);
  const hasBars = input.hasHarmonySystemBarsBridge ?? Boolean(win?.ZTermHarmonySystemBars);
  const isHarmony = hasOta
    || hasBars
    || /OpenHarmony|HarmonyOS/i.test(ua)
    || input.appPackageName === 'com.zterm.mobile';
  return isHarmony ? 'harmony' : input.isNativeAndroid ? 'android-native' : 'web';
}

