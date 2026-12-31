/**
 * Single typed native-to-WebView signal bridge for Android & HarmonyOS shell events.
 *
 * Replaces raw DOM `CustomEvent` / `Event` dispatches in `MainActivity.java` and
 * HarmonyOS `Index.ets` with typed zero-DOM signal channels.
 */
import { createTypedSignalChannel } from './storage-schema-table';

export interface AndroidPipStateSignalPayload {
  readonly active: boolean;
}

export interface NativeSafeAreaSignalPayload {
  readonly safeTopPx: number;
}

export interface NativeImeInsetsSignalPayload {
  readonly bottomPx: number;
  readonly source: 'android' | 'harmony';
}

export interface ZtermAndroidNativeBridge {
  emitPipState(active: boolean): void;
  emitRemoteAndroidBack(): void;
  emitSafeAreaChange(safeTopPx: number): void;
  emitImeInsetsChange(bottomPx: number): void;
  emitHarmonyDeviceProfile(profile: Record<string, unknown>): void;
  emitHarmonyKeyboardInset(heightVp: number): void;
  emitHarmonyContinuation(): void;
}

type NativeBridgeWindow = {
  __ztermPipActive?: boolean;
  __ztermNativeSafeTopPx?: number;
  __ztermNativeImeBottomPx?: number;
  __ZTERM_HARMONY_DEVICE_PROFILE?: Record<string, unknown>;
  __ZTERM_HARMONY_KEYBOARD_INSET_PX?: number;
  __ztermNativeBridge?: ZtermAndroidNativeBridge;
  addEventListener?: (type: string, listener: (event: Event) => void) => void;
};

const boundLegacyWindows = new WeakSet<object>();

type NativeBridgeDocument = {
  documentElement?: {
    dataset?: Record<string, string | undefined>;
    style?: { setProperty(name: string, value: string): void };
  } | null;
};

export const androidPipStateSignalChannel = createTypedSignalChannel<AndroidPipStateSignalPayload>();
export const androidRemoteBackSignalChannel = createTypedSignalChannel<void>();
export const nativeSafeAreaChangeSignalChannel = createTypedSignalChannel<NativeSafeAreaSignalPayload>();
export const nativeImeInsetsChangeSignalChannel = createTypedSignalChannel<NativeImeInsetsSignalPayload>();
export const harmonyDeviceProfileSignalChannel = createTypedSignalChannel<Record<string, unknown>>();
export const harmonyContinuationSignalChannel = createTypedSignalChannel<void>();

function defaultWindow(): NativeBridgeWindow | undefined {
  return typeof window !== 'undefined'
    ? (window as unknown as NativeBridgeWindow)
    : undefined;
}

function defaultDocument(): NativeBridgeDocument | undefined {
  return typeof document !== 'undefined'
    ? (document as unknown as NativeBridgeDocument)
    : undefined;
}

function clampCssPx(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
}

export function dispatchAndroidPipState(
  active: boolean,
  targetWindow: NativeBridgeWindow | undefined = defaultWindow(),
  targetDocument: NativeBridgeDocument | undefined = defaultDocument(),
): void {
  const normalized = Boolean(active);
  if (targetWindow) {
    targetWindow.__ztermPipActive = normalized;
  }
  const dataset = targetDocument?.documentElement?.dataset;
  if (dataset) {
    if (normalized) {
      dataset.ztermPip = '1';
    } else {
      delete dataset.ztermPip;
    }
  }
  androidPipStateSignalChannel.publish({ active: normalized });
}

export function dispatchAndroidRemoteBack(): void {
  androidRemoteBackSignalChannel.publish(undefined);
}

export function dispatchNativeSafeAreaChange(
  safeTopPx: number,
  targetWindow: NativeBridgeWindow | undefined = defaultWindow(),
  targetDocument: NativeBridgeDocument | undefined = defaultDocument(),
): void {
  const clamped = clampCssPx(safeTopPx);
  if (targetWindow && clamped > 0) {
    targetWindow.__ztermNativeSafeTopPx = clamped;
  }
  if (clamped > 0) {
    targetDocument?.documentElement?.style?.setProperty('--zterm-native-safe-top', `${clamped}px`);
  }
  nativeSafeAreaChangeSignalChannel.publish({ safeTopPx: clamped });
}

export function dispatchNativeImeInsetsChange(
  bottomPx: number,
  source: 'android' | 'harmony' = 'android',
  targetWindow: NativeBridgeWindow | undefined = defaultWindow(),
  targetDocument: NativeBridgeDocument | undefined = defaultDocument(),
): void {
  const clamped = clampCssPx(bottomPx);
  if (source === 'harmony') {
    if (targetWindow) {
      targetWindow.__ZTERM_HARMONY_KEYBOARD_INSET_PX = clamped;
    }
  } else {
    if (targetWindow) {
      targetWindow.__ztermNativeImeBottomPx = clamped;
    }
    targetDocument?.documentElement?.style?.setProperty('--zterm-native-ime-bottom', `${clamped}px`);
  }
  nativeImeInsetsChangeSignalChannel.publish({ bottomPx: clamped, source });
}

export function dispatchHarmonyDeviceProfile(
  profile: Record<string, unknown>,
  targetWindow: NativeBridgeWindow | undefined = defaultWindow(),
): void {
  if (targetWindow) {
    targetWindow.__ZTERM_HARMONY_DEVICE_PROFILE = profile;
  }
  harmonyDeviceProfileSignalChannel.publish(profile);
}

export function dispatchHarmonyKeyboardInset(
  heightVp: number,
  targetWindow: NativeBridgeWindow | undefined = defaultWindow(),
): void {
  dispatchNativeImeInsetsChange(heightVp, 'harmony', targetWindow);
}

export function dispatchHarmonyContinuation(): void {
  harmonyContinuationSignalChannel.publish(undefined);
}

export function installAndroidNativeBridge(
  targetWindow: NativeBridgeWindow | undefined = defaultWindow(),
  targetDocument: NativeBridgeDocument | undefined = defaultDocument(),
): ZtermAndroidNativeBridge {
  const bridge: ZtermAndroidNativeBridge = {
    emitPipState: (active: boolean) => dispatchAndroidPipState(active, targetWindow, targetDocument),
    emitRemoteAndroidBack: () => dispatchAndroidRemoteBack(),
    emitSafeAreaChange: (safeTopPx: number) => dispatchNativeSafeAreaChange(safeTopPx, targetWindow, targetDocument),
    emitImeInsetsChange: (bottomPx: number) => dispatchNativeImeInsetsChange(bottomPx, 'android', targetWindow, targetDocument),
    emitHarmonyDeviceProfile: (profile: Record<string, unknown>) => dispatchHarmonyDeviceProfile(profile, targetWindow),
    emitHarmonyKeyboardInset: (heightVp: number) => dispatchHarmonyKeyboardInset(heightVp, targetWindow),
    emitHarmonyContinuation: () => dispatchHarmonyContinuation(),
  };
  if (targetWindow) {
    targetWindow.__ztermNativeBridge = bridge;
    if (typeof targetWindow.addEventListener === 'function' && !boundLegacyWindows.has(targetWindow)) {
      boundLegacyWindows.add(targetWindow);
      // Compatibility boundary for already-installed HarmonyOS HAP / Android APK shells
      // that emit legacy DOM events while running a newer Web-OTA bundle.
      targetWindow.addEventListener('zterm-harmony-keyboard-inset', (event: Event) => {
        const detail = (event as CustomEvent<{ height?: number }>)?.detail;
        const rawHeight = detail?.height ?? targetWindow.__ZTERM_HARMONY_KEYBOARD_INSET_PX ?? 0;
        dispatchHarmonyKeyboardInset(Number(rawHeight) || 0, targetWindow);
      });
      targetWindow.addEventListener('zterm-harmony-device-profile', (event: Event) => {
        const profile = (event as CustomEvent<Record<string, unknown>>)?.detail ?? targetWindow.__ZTERM_HARMONY_DEVICE_PROFILE;
        if (profile && typeof profile === 'object') {
          dispatchHarmonyDeviceProfile(profile, targetWindow);
        }
      });
      targetWindow.addEventListener('zterm-harmony-continuation', () => {
        dispatchHarmonyContinuation();
      });
      targetWindow.addEventListener('zterm-remote-android-back', () => {
        dispatchAndroidRemoteBack();
      });
      targetWindow.addEventListener('zterm-ime-insets-change', () => {
        dispatchNativeImeInsetsChange(Number(targetWindow.__ztermNativeImeBottomPx || 0), 'android', targetWindow, targetDocument);
      });
      targetWindow.addEventListener('zterm-safe-area-change', () => {
        dispatchNativeSafeAreaChange(Number(targetWindow.__ztermNativeSafeTopPx || 0), targetWindow, targetDocument);
      });
      targetWindow.addEventListener('zterm-pip-state', (event: Event) => {
        const detail = (event as CustomEvent<{ active?: boolean }>)?.detail;
        const active = Boolean(detail?.active ?? targetWindow.__ztermPipActive);
        dispatchAndroidPipState(active, targetWindow, targetDocument);
      });
    }
  }
  return bridge;
}
