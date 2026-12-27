import { applyDesignTokens, DESIGN_SKIN_BY_SHELL_SKIN } from './design-tokens';

// Legacy --shell-* roles. Values migrate to the DESIGN.md baseline roles
// (react/design-tokens.ts) per DESIGN.md §6; applyShellPalette already emits
// the canonical --design-* variables alongside the legacy --shell-* ones.
export const SHELL_PALETTE = {
  light: {
    panelBg: '#f6f8fa',
    panelSurface: '#eef1f4',
    panelText: '#1f2328',
    panelMuted: '#57606a',
    panelActive: '#ffffff',
    panelActiveText: '#111315',
  },
  black: {
    panelBg: '#12151a',
    panelSurface: '#191d24',
    panelText: '#eef2f7',
    panelMuted: '#9aa3b1',
    panelActive: '#232832',
    panelActiveText: '#ffffff',
  },
} as const;

export type ShellThemeMode = 'system' | 'black' | 'light';

export function resolveShellThemeSkin(
  mode: ShellThemeMode,
  prefersLight: boolean,
): keyof typeof SHELL_PALETTE {
return (mode === 'light' || mode === 'black') ? (mode) : (prefersLight ? 'light' : 'black');
}

export function applyShellPalette(
  root: HTMLElement,
  mode: ShellThemeMode,
  prefersLight: boolean,
) {
  const skin = resolveShellThemeSkin(mode, prefersLight);
  root.dataset.shellTheme = skin;
  root.style.colorScheme = skin === 'light' ? 'light' : 'dark';
  for (const [role, value] of Object.entries(SHELL_PALETTE[skin])) root.style.setProperty(`--shell-${role}`, value);
  applyDesignTokens(root, DESIGN_SKIN_BY_SHELL_SKIN[skin]);
}

export function followSystemShellPalette(
  root: HTMLElement,
  media: MediaQueryList,
  getMode: () => ShellThemeMode = () => 'system',
) {
  const apply = () => applyShellPalette(root, getMode(), media.matches);
  apply();
  media.addEventListener('change', apply);
  return () => media.removeEventListener('change', apply);
}
