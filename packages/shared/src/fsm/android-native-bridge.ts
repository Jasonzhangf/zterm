/**
 * Single typed native-to-WebView signal bridge for Android shell events.
 *
 * Replaces raw DOM `CustomEvent('zterm-pip-change')` and
 * `CustomEvent('zterm-remote-android-back')` dispatches in `MainActivity.java`
 * with typed zero-DOM signal channels.
 */
import { createTypedSignalChannel } from './storage-schema-table';

export interface AndroidPipStateSignalPayload {
  readonly active: boolean;
}

export interface ZtermAndroidNativeBridge {
  emitPipState(active: boolean): void;
  emitRemoteAndroidBack(): void;
}

type AndroidNativeBridgeWindow = {
  __ztermPipActive?: boolean;
  __ztermNativeBridge?: ZtermAndroidNativeBridge;
};

type AndroidNativeBridgeDocument = {
  documentElement?: { dataset: Record<string, string | undefined> } | null;
};

export const androidPipStateSignalChannel = createTypedSignalChannel<AndroidPipStateSignalPayload>();
export const androidRemoteBackSignalChannel = createTypedSignalChannel<void>();

function defaultWindow(): AndroidNativeBridgeWindow | undefined {
  return typeof window !== 'undefined'
    ? (window as unknown as AndroidNativeBridgeWindow)
    : undefined;
}

function defaultDocument(): AndroidNativeBridgeDocument | undefined {
  return typeof document !== 'undefined'
    ? (document as unknown as AndroidNativeBridgeDocument)
    : undefined;
}

export function dispatchAndroidPipState(
  active: boolean,
  targetWindow: AndroidNativeBridgeWindow | undefined = defaultWindow(),
  targetDocument: AndroidNativeBridgeDocument | undefined = defaultDocument(),
): void {
  const normalized = Boolean(active);
  if (targetWindow) {
    targetWindow.__ztermPipActive = normalized;
  }
  const root = targetDocument?.documentElement;
  if (root?.dataset) {
    if (normalized) {
      root.dataset.ztermPip = '1';
    } else {
      delete root.dataset.ztermPip;
    }
  }
  androidPipStateSignalChannel.publish({ active: normalized });
}

export function dispatchAndroidRemoteBack(): void {
  androidRemoteBackSignalChannel.publish(undefined);
}

export function installAndroidNativeBridge(
  targetWindow: AndroidNativeBridgeWindow | undefined = defaultWindow(),
  targetDocument: AndroidNativeBridgeDocument | undefined = defaultDocument(),
): ZtermAndroidNativeBridge {
  const bridge: ZtermAndroidNativeBridge = {
    emitPipState: (active: boolean) => dispatchAndroidPipState(active, targetWindow, targetDocument),
    emitRemoteAndroidBack: () => dispatchAndroidRemoteBack(),
  };
  if (targetWindow) {
    targetWindow.__ztermNativeBridge = bridge;
  }
  return bridge;
}
