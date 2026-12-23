// @policy-table
import React from 'react';
import ReactDOM from 'react-dom/client';
import { WindowsDesktopApp } from './WindowsDesktopApp';
import { followSystemShellPalette } from '@zterm/shared/react/shell-palette';
import './styles.css';

const stopFollowing = followSystemShellPalette(document.documentElement, window.matchMedia('(prefers-color-scheme: light)'));
((import.meta.hot) ? (() => { import.meta.hot.dispose(stopFollowing); })() : undefined);

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode><WindowsDesktopApp /></React.StrictMode>,
);
