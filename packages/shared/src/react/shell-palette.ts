import { applyDesignTokens, DESIGN_SKIN_BY_SHELL_SKIN, DESIGN_TOKENS, type DesignSkin, type DesignTokenRole, SHELL_ROLE_TO_DESIGN_ROLE } from './design-tokens';

function shellPaletteFromDesign(skin: DesignSkin) {
  const tokens = DESIGN_TOKENS[skin];
  return Object.fromEntries(
    Object.entries(SHELL_ROLE_TO_DESIGN_ROLE).map(([shellRole, designRole]) => [shellRole, tokens[designRole as DesignTokenRole]]),
  ) as unknown as {
    panelBg: string;
    panelSurface: string;
    panelText: string;
    panelMuted: string;
    panelActive: string;
    panelActiveText: string;
  };
}

// Legacy --shell-* roles derived from the DESIGN.md baseline roles (DESIGN.md §3/§6).
export const SHELL_PALETTE = {
  light: shellPaletteFromDesign('light'),
  black: shellPaletteFromDesign('dark'),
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
