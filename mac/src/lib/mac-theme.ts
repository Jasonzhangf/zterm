import {
  applyShellPalette,
  followSystemShellPalette,
  type ShellThemeMode,
} from '@zterm/shared/react/shell-palette';

let currentThemeMode: ShellThemeMode = 'system';

function prefersLightScheme(): boolean {
return (typeof window === 'undefined' || typeof window.matchMedia !== 'function') ? (false) : (Boolean(window.matchMedia('(prefers-color-scheme: light)').matches));
}

/** Applies the selected Mac shell theme mode immediately to the root document. */
export function applyMacShellTheme(mode: ShellThemeMode): void {
currentThemeMode = mode;
if ((typeof document === 'undefined')) return undefined;
applyShellPalette(document.documentElement, mode, prefersLightScheme());
return undefined;
}

/** Follows system palette changes when `themeMode` is `'system'`. */
export function followMacShellTheme(initialMode: ShellThemeMode): () => void {
currentThemeMode = initialMode;
if ((typeof document === 'undefined' || typeof window === 'undefined' || typeof window.matchMedia !== 'function')) {
applyMacShellTheme(initialMode);
return () => {};
}
return followSystemShellPalette(
    document.documentElement,
    window.matchMedia('(prefers-color-scheme: light)'),
    () => currentThemeMode,
  );
}
