// @policy-table
import {
  classifyViewportFormFactor,
  normalizeHarmonyDeviceType,
  type HarmonyDeviceFormFactor,
  type HarmonyDeviceProfile,
  type VirtualDisplayResizeSource,
} from './harmony-continuation-policy';

export interface HarmonyContinuationBridge {
  publishSnapshot(snapshotJson: string): void;
  consumePending(): string;
  getDeviceProfileJson?(): string;
}

declare global {
  interface Window {
    ZTermHarmonyContinuation?: HarmonyContinuationBridge;
    __ZTERM_HARMONY_DEVICE_PROFILE?: HarmonyDeviceProfile;
  }
}

const VALID_FORM_FACTORS = new Set<HarmonyDeviceFormFactor>(['phone', 'foldable-wide', 'tablet', 'desktop']);

export function sanitizeHarmonyDeviceProfile(raw: unknown): HarmonyDeviceProfile | undefined {
  const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  const widthVp = record && typeof record.widthVp === 'number' && Number.isFinite(record.widthVp) && record.widthVp > 0
    ? Math.round(record.widthVp)
    : 0;
  const heightVp = record && typeof record.heightVp === 'number' && Number.isFinite(record.heightVp) && record.heightVp > 0
    ? Math.round(record.heightVp)
    : 0;
  const deviceType = record ? normalizeHarmonyDeviceType(record.deviceType) : 'default';
  const rawFormFactor = record && typeof record.formFactor === 'string'
    ? (record.formFactor as HarmonyDeviceFormFactor)
    : undefined;
  const formFactor = rawFormFactor && VALID_FORM_FACTORS.has(rawFormFactor)
    ? rawFormFactor
    : classifyViewportFormFactor(widthVp, heightVp, deviceType);
  return record
    ? {
      deviceType,
      formFactor,
      widthVp,
      heightVp,
      landscape: typeof record.landscape === 'boolean' ? record.landscape : widthVp > heightVp,
      ...(typeof record.windowStatus === 'string' && record.windowStatus ? { windowStatus: record.windowStatus } : {}),
    }
    : undefined;
}

export function readHarmonyJsonRecord(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Read live HarmonyOS device/window profile, falling back to viewport dimensions on non-Harmony hosts. */
export function readHarmonyDeviceProfile(): HarmonyDeviceProfile {
  const hasWindow = typeof window !== 'undefined';
  const bridgeRaw = hasWindow ? (window.ZTermHarmonyContinuation?.getDeviceProfileJson?.() ?? '') : '';
  const fromBridge = bridgeRaw ? sanitizeHarmonyDeviceProfile(readHarmonyJsonRecord(bridgeRaw)) : undefined;
  const fromGlobal = hasWindow ? sanitizeHarmonyDeviceProfile(window.__ZTERM_HARMONY_DEVICE_PROFILE) : undefined;
  const widthVp = hasWindow && Number.isFinite(window.innerWidth) && window.innerWidth > 0 ? Math.round(window.innerWidth) : 390;
  const heightVp = hasWindow && Number.isFinite(window.innerHeight) && window.innerHeight > 0 ? Math.round(window.innerHeight) : 844;
  const fallback: HarmonyDeviceProfile = {
    deviceType: 'default',
    formFactor: classifyViewportFormFactor(widthVp, heightVp),
    widthVp,
    heightVp,
    landscape: widthVp > heightVp,
  };
  const preferred = fromBridge && fromBridge.widthVp > 0
    ? fromBridge
    : fromGlobal && fromGlobal.widthVp > 0
      ? fromGlobal
      : fromBridge ?? fromGlobal;
  return preferred
    ? {
      ...preferred,
      widthVp: preferred.widthVp > 0 ? preferred.widthVp : fallback.widthVp,
      heightVp: preferred.heightVp > 0 ? preferred.heightVp : fallback.heightVp,
      formFactor: classifyViewportFormFactor(
        preferred.widthVp > 0 ? preferred.widthVp : fallback.widthVp,
        preferred.heightVp > 0 ? preferred.heightVp : fallback.heightVp,
        preferred.deviceType,
      ),
      landscape: (preferred.widthVp > 0 ? preferred.widthVp : fallback.widthVp)
        > (preferred.heightVp > 0 ? preferred.heightVp : fallback.heightVp),
    }
    : fallback;
}

/** Subscribe to live HarmonyOS device/window size changes and standard browser resize events. */
export function subscribeHarmonyDeviceProfile(
  listener: (profile: HarmonyDeviceProfile, source: VirtualDisplayResizeSource) => void,
): () => void {
  const hasWindow = typeof window !== 'undefined';
  const notifyDeviceProfile = () => listener(readHarmonyDeviceProfile(), 'device-profile');
  const notifyWindowResize = () => listener(readHarmonyDeviceProfile(), 'window-resize');
  void (hasWindow && window.addEventListener('zterm-harmony-device-profile', notifyDeviceProfile));
  void (hasWindow && window.addEventListener('resize', notifyWindowResize));
  return () => {
    void (hasWindow && window.removeEventListener('zterm-harmony-device-profile', notifyDeviceProfile));
    void (hasWindow && window.removeEventListener('resize', notifyWindowResize));
  };
}
