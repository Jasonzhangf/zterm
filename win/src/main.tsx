import React from 'react';
import ReactDOM from 'react-dom/client';
import { WindowsDesktopApp } from './WindowsDesktopApp';
import { SHELL_PALETTE } from '@zterm/shared/react/shell-palette';
import './styles.css';

const media = window.matchMedia('(prefers-color-scheme: light)');
const applyShellPalette = () => {
  const palette = SHELL_PALETTE[media.matches ? 'light' : 'black'];
  const root = document.documentElement;
  root.dataset.shellTheme = media.matches ? 'light' : 'black';
  root.style.colorScheme = media.matches ? 'light' : 'dark';
  for (const [role, value] of Object.entries(palette)) root.style.setProperty(`--shell-${role}`, value);
};
applyShellPalette();
media.addEventListener('change', applyShellPalette);

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode><WindowsDesktopApp /></React.StrictMode>,
);
