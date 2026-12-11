import { desktopCapturer, shell, systemPreferences } from 'electron';

export const MAC_PERMISSION_IDS = ['screen-recording', 'accessibility', 'microphone'] as const;
export type MacPermissionId = (typeof MAC_PERMISSION_IDS)[number];

export interface MacPermissionCheckResult {
  status: 'granted' | 'missing' | 'denied' | 'unsupported';
  detail?: string;
}

const SCREEN_CAPTURE_SETTINGS_URL =
  'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture';
const ACCESSIBILITY_SETTINGS_URL =
  'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility';
const MICROPHONE_SETTINGS_URL =
  'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone';

function mapMediaStatus(raw: string, settingsHint: string): MacPermissionCheckResult {
  if (raw === 'granted') return { status: 'granted' };
  if (raw === 'denied' || raw === 'restricted') return { status: 'denied', detail: settingsHint };
  return { status: 'missing', detail: settingsHint };
}

interface MacPermissionSpecRow {
  readonly check: () => MacPermissionCheckResult;
  readonly request: () => Promise<MacPermissionCheckResult>;
}

export const MAC_PERMISSION_SPEC_TABLE: Readonly<Record<MacPermissionId, MacPermissionSpecRow>> = {
  'screen-recording': {
    check: () => {
      const status = typeof systemPreferences.getMediaAccessStatus === 'function'
        ? systemPreferences.getMediaAccessStatus('screen')
        : 'unknown';
      return mapMediaStatus(status, '需在系统设置 → 隐私与安全性 → 屏幕录制 中勾选 ZTerm');
    },
    request: async () => {
      if (checkMacPermission('screen-recording').status === 'granted') return { status: 'granted' };
      try {
        await desktopCapturer.getSources({
          types: ['screen'],
          thumbnailSize: { width: 1, height: 1 },
        });
      } catch {
        // Expected before user grants permission.
      }
      const afterProbe = checkMacPermission('screen-recording');
      if (afterProbe.status !== 'granted') {
        await shell.openExternal(SCREEN_CAPTURE_SETTINGS_URL).catch(() => {});
      }
      return afterProbe;
    },
  },
  accessibility: {
    check: () => {
      const trusted = typeof systemPreferences.isTrustedAccessibilityClient === 'function'
        ? systemPreferences.isTrustedAccessibilityClient(false)
        : false;
      return trusted
        ? { status: 'granted' }
        : { status: 'missing', detail: '需在系统设置 → 隐私与安全性 → 辅助功能 中勾选 ZTerm' };
    },
    request: async () => {
      if (checkMacPermission('accessibility').status === 'granted') return { status: 'granted' };
      const trusted = typeof systemPreferences.isTrustedAccessibilityClient === 'function'
        ? systemPreferences.isTrustedAccessibilityClient(true)
        : false;
      if (trusted) return { status: 'granted' };
      await shell.openExternal(ACCESSIBILITY_SETTINGS_URL).catch(() => {});
      return checkMacPermission('accessibility');
    },
  },
  microphone: {
    check: () => {
      const status = typeof systemPreferences.getMediaAccessStatus === 'function'
        ? systemPreferences.getMediaAccessStatus('microphone')
        : 'unknown';
      return mapMediaStatus(status, '需在系统设置 → 隐私与安全性 → 麦克风 中允许 ZTerm');
    },
    request: async () => {
      const before = typeof systemPreferences.getMediaAccessStatus === 'function'
        ? systemPreferences.getMediaAccessStatus('microphone')
        : 'unknown';
      if (before === 'granted') return { status: 'granted' };
      if (before === 'not-determined' && typeof systemPreferences.askForMediaAccess === 'function') {
        if (await systemPreferences.askForMediaAccess('microphone')) return { status: 'granted' };
      } else {
        await shell.openExternal(MICROPHONE_SETTINGS_URL).catch(() => {});
      }
      return checkMacPermission('microphone');
    },
  },
};

export function checkMacPermission(id: MacPermissionId): MacPermissionCheckResult {
  if (process.platform !== 'darwin' || !Object.prototype.hasOwnProperty.call(MAC_PERMISSION_SPEC_TABLE, id)) {
    return { status: 'unsupported' };
  }
  return MAC_PERMISSION_SPEC_TABLE[id].check();
}

export function checkAllMacPermissions(): Record<MacPermissionId, MacPermissionCheckResult> {
  return Object.fromEntries(
    MAC_PERMISSION_IDS.map((id) => [id, checkMacPermission(id)]),
  ) as Record<MacPermissionId, MacPermissionCheckResult>;
}

export async function requestMacPermission(id: MacPermissionId): Promise<MacPermissionCheckResult> {
  if (process.platform !== 'darwin' || !Object.prototype.hasOwnProperty.call(MAC_PERMISSION_SPEC_TABLE, id)) {
    return { status: 'unsupported' };
  }
  return MAC_PERMISSION_SPEC_TABLE[id].request();
}
