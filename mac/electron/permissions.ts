import { desktopCapturer, shell, systemPreferences } from 'electron';

export type MacPermissionId = 'screen-recording' | 'accessibility' | 'microphone';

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

function mapMediaStatus(
  raw: string,
  settingsHint: string,
): MacPermissionCheckResult {
  if (raw === 'granted') {
    return { status: 'granted' };
  }
  if (raw === 'denied' || raw === 'restricted') {
    return { status: 'denied', detail: settingsHint };
  }
  return { status: 'missing', detail: settingsHint };
}

export function checkMacPermission(id: MacPermissionId): MacPermissionCheckResult {
  if (process.platform !== 'darwin') {
    return { status: 'unsupported' };
  }
  switch (id) {
    case 'screen-recording': {
      const status = typeof systemPreferences.getMediaAccessStatus === 'function'
        ? systemPreferences.getMediaAccessStatus('screen')
        : 'unknown';
      return mapMediaStatus(status, '需在系统设置 → 隐私与安全性 → 屏幕录制 中勾选 ZTerm');
    }
    case 'accessibility': {
      const trusted = typeof systemPreferences.isTrustedAccessibilityClient === 'function'
        ? systemPreferences.isTrustedAccessibilityClient(false)
        : false;
      return trusted
        ? { status: 'granted' }
        : { status: 'missing', detail: '需在系统设置 → 隐私与安全性 → 辅助功能 中勾选 ZTerm' };
    }
    case 'microphone': {
      const status = typeof systemPreferences.getMediaAccessStatus === 'function'
        ? systemPreferences.getMediaAccessStatus('microphone')
        : 'unknown';
      return mapMediaStatus(status, '需在系统设置 → 隐私与安全性 → 麦克风 中允许 ZTerm');
    }
    default:
      return { status: 'unsupported' };
  }
}

export function checkAllMacPermissions(): Record<MacPermissionId, MacPermissionCheckResult> {
  return {
    'screen-recording': checkMacPermission('screen-recording'),
    accessibility: checkMacPermission('accessibility'),
    microphone: checkMacPermission('microphone'),
  };
}

export async function requestMacPermission(
  id: MacPermissionId,
): Promise<MacPermissionCheckResult> {
  if (process.platform !== 'darwin') {
    return { status: 'unsupported' };
  }

  switch (id) {
    case 'screen-recording': {
      if (checkMacPermission('screen-recording').status === 'granted') {
        return { status: 'granted' };
      }
      // Trigger a lightweight desktopCapturer probe so macOS registers ZTerm in TCC Screen Recording list.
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
    }

    case 'accessibility': {
      if (checkMacPermission('accessibility').status === 'granted') {
        return { status: 'granted' };
      }
      // Passing true prompts macOS and registers ZTerm in the Accessibility TCC list.
      const trusted = typeof systemPreferences.isTrustedAccessibilityClient === 'function'
        ? systemPreferences.isTrustedAccessibilityClient(true)
        : false;
      if (trusted) {
        return { status: 'granted' };
      }
      await shell.openExternal(ACCESSIBILITY_SETTINGS_URL).catch(() => {});
      return checkMacPermission('accessibility');
    }

    case 'microphone': {
      const before = typeof systemPreferences.getMediaAccessStatus === 'function'
        ? systemPreferences.getMediaAccessStatus('microphone')
        : 'unknown';
      if (before === 'granted') {
        return { status: 'granted' };
      }
      if (before === 'not-determined' && typeof systemPreferences.askForMediaAccess === 'function') {
        const granted = await systemPreferences.askForMediaAccess('microphone');
        if (granted) {
          return { status: 'granted' };
        }
      } else {
        await shell.openExternal(MICROPHONE_SETTINGS_URL).catch(() => {});
      }
      return checkMacPermission('microphone');
    }

    default:
      return { status: 'unsupported' };
  }
}
