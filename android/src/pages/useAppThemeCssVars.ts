import { useLayoutEffect } from 'react';
import { SHELL_PALETTE } from '@zterm/shared/react/shell-palette';
import { applyDesignTokens, DESIGN_TOKENS, type DesignTokenRole } from '@zterm/shared/react/design-tokens';
import { useEffectiveTerminalShellSkin } from '../lib/terminal-shell-skin';
import { resolveSettingsTheme } from '../lib/mobile-ui';

function hexToRgba(hex: string, alpha: number): string {
  const value = hex.replace('#', '');
  const r = parseInt(value.slice(0, 2), 16);
  const g = parseInt(value.slice(2, 4), 16);
  const b = parseInt(value.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

function buildThemeVariables(appTheme: ReturnType<typeof resolveSettingsTheme>): Record<string, string> {
  const tokens = DESIGN_TOKENS[appTheme.isDark ? 'dark' : 'light'];
  const statusEntries = (['success', 'warning', 'danger'] as const).flatMap((role) => {
    const color: string = tokens[role as DesignTokenRole];
    return [
      [`--zterm-settings-${role}`, color],
      [`--zterm-settings-${role}-soft`, hexToRgba(color, 0.14)],
      [`--zterm-dialog-${role}`, color],
      [`--zterm-dialog-${role}-soft`, hexToRgba(color, 0.14)],
      [`--zterm-dialog-${role}-border`, hexToRgba(color, 0.38)],
    ] as const;
  });
  // Flat baseline (DESIGN.md §2): selection is a neutral fill, never an accent wash.
  const selectionFill = `color-mix(in srgb, ${tokens.text} 8%, transparent)`;
  const infoEntries = [
    ['--zterm-dialog-info', tokens.accent],
    ['--zterm-dialog-info-soft', `color-mix(in srgb, ${tokens.accent} 14%, transparent)`],
    ['--zterm-dialog-info-border', `color-mix(in srgb, ${tokens.accent} 38%, transparent)`],
  ] as const;
  return {
    '--zterm-settings-background': appTheme.background,
    '--zterm-settings-surface': appTheme.surface,
    '--zterm-settings-field': appTheme.field,
    '--zterm-settings-text': appTheme.text,
    '--zterm-settings-muted': appTheme.muted,
    '--zterm-settings-border': appTheme.border,
    '--zterm-settings-accent': appTheme.accent,
    '--zterm-settings-accent-text': appTheme.accentText,
    '--zterm-settings-accent-soft': selectionFill,
    '--zterm-settings-accent-border': tokens.outlineStrong,
    '--zterm-settings-danger-border': hexToRgba(tokens.danger, 0.38),
    '--zterm-settings-video-bg': '#000000',
    '--zterm-settings-shadow': 'none',
    '--zterm-dialog-error': tokens.danger,
    '--zterm-dialog-error-soft': hexToRgba(tokens.danger, 0.14),
    '--zterm-dialog-error-border': hexToRgba(tokens.danger, 0.38),
    '--zterm-dialog-accent-text': tokens.onPrimary,
    ...Object.fromEntries(statusEntries),
    ...Object.fromEntries(infoEntries) };
}

/**
 * Single owner for deriving the active app theme from `terminalShellSkin`,
 * writing root CSS custom properties (legacy --zterm-settings-* plus canonical
 * --design-*), and syncing Android system bar light mode.
 */
export function useAppThemeCssVars(terminalShellSkin: Parameters<typeof resolveSettingsTheme>[0]) {
  const appTheme = resolveSettingsTheme(useEffectiveTerminalShellSkin(terminalShellSkin));

  useLayoutEffect(() => {
    const root = document.documentElement;
    for (const [skin, palette] of Object.entries(SHELL_PALETTE)) for (const [role, value] of Object.entries(palette)) root.style.setProperty(`--${skin}-${role}`, value);
    applyDesignTokens(root, appTheme.isDark ? 'dark' : 'light');
    for (const [name, value] of Object.entries(buildThemeVariables(appTheme))) root.style.setProperty(name, value);
    root.style.colorScheme = appTheme.isDark ? 'dark' : 'light';
    root.dataset.terminalShellSkin = appTheme.isDark ? 'black' : 'light';
    try {
      (window as unknown as { ZTermSystemBars?: { setLight?: (light: boolean) => void } })
        .ZTermSystemBars?.setLight?.(!appTheme.isDark);
    } catch {
      // ignore outside Android WebView
    }
  }, [appTheme]);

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
    ...buildThemeVariables(appTheme),
    display: 'flex',
    justifyContent: 'center',
    overflow: 'hidden',
    overscrollBehavior: 'none' };
}
