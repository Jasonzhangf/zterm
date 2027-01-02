import React from 'react';
import ReactDOM from 'react-dom/client';
import { WindowsDesktopApp } from './WindowsDesktopApp';
import { WindowsFileHubPopover } from './components/WindowsFileHubPopover';
import { followSystemShellPalette } from '@zterm/shared/react/shell-palette';
import './styles.css';

const stopFollowing = followSystemShellPalette(document.documentElement, window.matchMedia('(prefers-color-scheme: light)'));
if ((import.meta.hot)) import.meta.hot.dispose(stopFollowing);

const isHubPopover = new URLSearchParams(window.location.search).get('mode') === 'hub-popover';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {isHubPopover ? <WindowsFileHubPopover /> : <WindowsDesktopApp />}
  </React.StrictMode>,
);
