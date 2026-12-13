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

export function followSystemShellPalette(root: HTMLElement, media: MediaQueryList) {
  const apply = () => {
    const skin = media.matches ? 'light' : 'black';
    root.dataset.shellTheme = skin;
    root.style.colorScheme = media.matches ? 'light' : 'dark';
    for (const [role, value] of Object.entries(SHELL_PALETTE[skin])) {
      root.style.setProperty(`--shell-${role}`, value);
    }
  };
  apply();
  media.addEventListener('change', apply);
  return () => media.removeEventListener('change', apply);
}
