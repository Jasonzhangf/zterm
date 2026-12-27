// Canonical zterm design tokens (single truth, see DESIGN.md §3).
// Dark values mirror the global baseline in ~/.agents/DESIGN.md; light status
// roles are the documented zterm extension. design-tokens.test.ts keeps this
// table, DESIGN.md, and the contrast rules aligned.
export const DESIGN_TOKENS = {
  dark: {
    primary: '#eceef0',
    onPrimary: '#0d0f11',
    background: '#0d0f11',
    surface: '#14171a',
    surfaceRaised: '#1b1f24',
    outline: '#252a30',
    outlineStrong: '#3b434c',
    text: '#eceef0',
    textMuted: '#9aa1aa',
    selection: '#25282b',
    selectedStrong: '#2c3034',
    accent: '#7fa8cc',
    focus: '#9ec0df',
    success: '#63c79b',
    warning: '#e0b35e',
    danger: '#ee8178',
    info: '#86b8dc',
    waiting: '#c0a2e6',
    neutral: '#858d96',
  },
  light: {
    primary: '#1a1c1e',
    onPrimary: '#ffffff',
    background: '#f5f5f2',
    surface: '#ffffff',
    surfaceRaised: '#ffffff',
    outline: '#e2e2dc',
    outlineStrong: '#c8c8c0',
    text: '#1a1c1e',
    textMuted: '#656b72',
    selection: '#e3e4e0',
    selectedStrong: '#d8dad4',
    accent: '#3f6f95',
    focus: '#3f6f95',
    success: '#116337',
    warning: '#784b00',
    danger: '#b4233a',
    info: '#3f6f95',
    waiting: '#5f4b93',
    neutral: '#656b72',
  },
} as const;

export type DesignSkin = keyof typeof DESIGN_TOKENS;
export type DesignTokenRole = keyof (typeof DESIGN_TOKENS)['dark'];

export const DESIGN_SKIN_BY_SHELL_SKIN = {
  light: 'light',
  black: 'dark',
} as const satisfies Record<'light' | 'black', DesignSkin>;

// Legacy --shell-* role -> baseline role. Migration ledger lives in DESIGN.md §6.
export const SHELL_ROLE_TO_DESIGN_ROLE = {
  panelBg: 'background',
  panelSurface: 'surface',
  panelText: 'text',
  panelMuted: 'textMuted',
  panelActive: 'selection',
  panelActiveText: 'text',
} as const satisfies Record<string, DesignTokenRole>;

export function designTokenCssVar(role: DesignTokenRole) {
  return `--design-${role.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;
}

export function applyDesignTokens(root: HTMLElement, skin: DesignSkin) {
  Object.entries(DESIGN_TOKENS[skin]).forEach(([role, value]) => {
    root.style.setProperty(designTokenCssVar(role as DesignTokenRole), value);
  });
}