import { useLayoutEffect } from 'react';
import { SHELL_PALETTE } from '@zterm/shared/react/shell-palette';
import { applyDesignTokens } from '@zterm/shared/react/design-tokens';
import { useEffectiveTerminalShellSkin } from '../lib/terminal-shell-skin';
import { resolveSettingsTheme } from '../lib/mobile-ui';

const statusText = (dark: boolean) => dark
  ? { success: '#d9f0e4', warning: '#ffb454' }
  : { success: '#116337', warning: '#784b00' };

/**
 * Single owner for deriving the active app theme from `terminalShellSkin`,
 * writing root CSS custom properties, and syncing Android system bar light mode.
 */
export function useAppThemeCssVars(terminalShellSkin: Parameters<typeof resolveSettingsTheme>[0], raisedControls = false) {
  const appTheme = resolveSettingsTheme(useEffectiveTerminalShellSkin(terminalShellSkin));

  useLayoutEffect(() => {
    const root = document.documentElement;
    for (const [skin, palette] of Object.entries(SHELL_PALETTE)) for (const [role, value] of Object.entries(palette)) root.style.setProperty(`--${skin}-${role}`, value);
    const isBlack = appTheme.isDark;
    applyDesignTokens(root, isBlack ? 'dark' : 'light');
    const themeVariables: Record<string, string> = {
      '--zterm-settings-background': appTheme.background,
      '--zterm-settings-surface': appTheme.surface,
      '--zterm-settings-field': appTheme.field,
      '--zterm-settings-text': appTheme.text,
      '--zterm-settings-muted': appTheme.muted,
      '--zterm-settings-border': appTheme.border,
      '--zterm-settings-accent': appTheme.accent,
      '--zterm-settings-accent-text': appTheme.accentText,
      '--zterm-settings-accent-soft': `color-mix(in srgb, ${appTheme.accent} 14%, transparent)`,
      '--zterm-settings-accent-border': `color-mix(in srgb, ${appTheme.accent} 38%, transparent)`,
      '--zterm-settings-success': statusText(isBlack).success,
      '--zterm-settings-success-soft': isBlack
        ? 'rgba(217,240,228,0.14)'
        : 'rgba(31,143,85,0.12)',
      '--zterm-settings-warning': statusText(isBlack).warning,
      '--zterm-settings-warning-soft': isBlack
        ? 'rgba(255,180,84,0.14)'
        : 'rgba(143,91,0,0.12)',
      '--zterm-settings-danger': appTheme.danger,
      '--zterm-settings-danger-soft': isBlack
        ? 'rgba(255,122,134,0.14)'
        : 'rgba(180,35,58,0.10)',
      '--zterm-settings-danger-border': isBlack
        ? 'rgba(255,122,134,0.38)'
        : 'rgba(180,35,58,0.30)',
      '--zterm-settings-video-bg': isBlack ? '#10141a' : '#050608',
      '--zterm-settings-shadow': appTheme.shadow,
      '--zterm-dialog-info': appTheme.accent,
      '--zterm-dialog-info-soft': `color-mix(in srgb, ${appTheme.accent} 14%, transparent)`,
      '--zterm-dialog-info-border': `color-mix(in srgb, ${appTheme.accent} 38%, transparent)`,
      '--zterm-dialog-success': statusText(isBlack).success,
      '--zterm-dialog-success-soft': isBlack
        ? 'rgba(217,240,228,0.14)'
        : 'rgba(31,143,85,0.12)',
      '--zterm-dialog-success-border': isBlack
        ? 'rgba(217,240,228,0.38)'
        : 'rgba(31,143,85,0.30)',
      '--zterm-dialog-warning': statusText(isBlack).warning,
      '--zterm-dialog-warning-soft': isBlack
        ? 'rgba(255,180,84,0.14)'
        : 'rgba(143,91,0,0.12)',
      '--zterm-dialog-warning-border': isBlack
        ? 'rgba(255,180,84,0.38)'
        : 'rgba(143,91,0,0.30)',
      '--zterm-dialog-error': appTheme.danger,
      '--zterm-dialog-error-soft': isBlack
        ? 'rgba(255,122,134,0.14)'
        : 'rgba(180,35,58,0.10)',
      '--zterm-dialog-error-border': isBlack
        ? 'rgba(255,122,134,0.38)'
        : 'rgba(180,35,58,0.30)',
      '--zterm-dialog-accent-text': isBlack ? '#111315' : '#ffffff',
    };
    for (const [name, value] of Object.entries(themeVariables)) root.style.setProperty(name, value);
    root.style.colorScheme = isBlack ? 'dark' : 'light';
    root.dataset.terminalShellSkin = isBlack ? 'black' : 'light';
    root.dataset.controlDepth = raisedControls ? 'raised' : 'flat';
    try {
      (window as unknown as { ZTermSystemBars?: { setLight?: (light: boolean) => void } })
        .ZTermSystemBars?.setLight?.(!isBlack);
    } catch {
      // ignore outside Android WebView
    }
  }, [appTheme, raisedControls]);

  return appTheme;
}

export function buildAppRootContainerStyle(
  appTheme: ReturnType<typeof useAppThemeCssVars>,
): Record<string, string | number> {
  return {
    position: 'fixed',
    inset: 0,
    backgroundColor: appTheme.background,
    color: appTheme.text,
    '--zterm-settings-background': appTheme.background,
    '--zterm-settings-surface': appTheme.surface,
    '--zterm-settings-field': appTheme.field,
    '--zterm-settings-text': appTheme.text,
    '--zterm-settings-muted': appTheme.muted,
    '--zterm-settings-border': appTheme.border,
    '--zterm-settings-accent': appTheme.accent,
    '--zterm-settings-accent-text': appTheme.accentText,
    '--zterm-settings-accent-soft': `color-mix(in srgb, ${appTheme.accent} 14%, transparent)`,
    '--zterm-settings-accent-border': `color-mix(in srgb, ${appTheme.accent} 38%, transparent)`,
    '--zterm-settings-success': statusText(appTheme.isDark).success,
    '--zterm-settings-success-soft': appTheme.isDark
      ? 'rgba(217,240,228,0.14)'
      : 'rgba(31,143,85,0.12)',
    '--zterm-settings-warning': statusText(appTheme.isDark).warning,
    '--zterm-settings-warning-soft': appTheme.isDark
      ? 'rgba(255,180,84,0.14)'
      : 'rgba(143,91,0,0.12)',
    '--zterm-settings-danger': appTheme.danger,
    '--zterm-settings-danger-soft': appTheme.isDark
      ? 'rgba(255,122,134,0.14)'
      : 'rgba(180,35,58,0.10)',
    '--zterm-settings-danger-border': appTheme.isDark
      ? 'rgba(255,122,134,0.38)'
      : 'rgba(180,35,58,0.30)',
    '--zterm-settings-video-bg': appTheme.isDark ? '#10141a' : '#050608',
    '--zterm-settings-shadow': appTheme.shadow,
    display: 'flex',
    justifyContent: 'center',
    overflow: 'hidden',
    overscrollBehavior: 'none',
  };
}
