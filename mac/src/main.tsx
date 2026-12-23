// @policy-table
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { loadMacAppPreferences } from './app/workspace/layout-profile-operator';
import { followMacShellTheme } from './lib/mac-theme';
import './styles.css';

const stopFollowing = followMacShellTheme(loadMacAppPreferences().themeMode);
((import.meta.hot) ? (() => { import.meta.hot.dispose(stopFollowing); })() : undefined);

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
