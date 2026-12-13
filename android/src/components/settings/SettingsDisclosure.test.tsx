// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SettingsPage } from '../../pages/SettingsPage';
import type { BridgeSettings } from '../../lib/bridge-settings';

vi.mock('../../hooks/useTraversalRelayAccount', () => ({
  useTraversalRelayAccount: () => ({
    account: null, relayDevices: [], relayStatus: '', relayBusy: null,
    syncRelay: vi.fn(), logoutRelay: vi.fn(),
  }),
}));

const settings: BridgeSettings = {
  targetHost: '', targetPort: 3333, targetAuthToken: '', signalUrl: '',
  turnServerUrl: '', turnUsername: '', turnCredential: '', transportMode: 'auto',
  terminalCacheLines: 2000, terminalThemeId: 'solarized-light',
  terminalWidthMode: 'mirror-fixed', terminalSessionGroupLayoutMode: 'auto',
  shortcutSmartSort: true,
  defaultServerId: 'long-name',
  servers: [{
    id: 'long-name', name: 'VeryLongUnbrokenConnectionName'.repeat(8),
    targetHost: '192.0.2.1', targetPort: 3333, authToken: '',
  }],
};

afterEach(cleanup);

describe('settings disclosures through SettingsPage', () => {
  it.each(['light', 'black'] as const)('keeps long summaries adaptable and expandable in %s skin', (skin) => {
    render(<SettingsPage
      settings={{ ...settings, terminalShellSkin: skin }}
      relayDevices={[]}
      currentVersionName="0.1.6" currentVersionCode={1060000}
      updatePreferences={{ manifestUrl: '', autoCheckOnLaunch: false, ignoreUntilManualCheck: false }}
      latestManifest={null} updateChecking={false} updateInstalling={false}
      updateError={null} hasNewVersion={false} hasUpdateIgnorePolicy={false}
      onSave={vi.fn()} onUpdatePreferencesChange={vi.fn()}
      onCheckForUpdate={vi.fn()} onInstallUpdate={vi.fn()}
      onResetUpdateIgnorePolicy={vi.fn()} onBack={vi.fn()}
    />);

    const connection = screen.getByTestId('settings-connection-config-expand');
    const theme = screen.getByRole('button', { name: /Terminal Theme/ });
    for (const disclosure of [connection, theme]) {
      // These properties must survive AmbientButton's inline style precedence.
      expect(disclosure.style.height).toBe('auto');
      expect(disclosure.style.minHeight).toBe('44px');
      expect(disclosure.style.minWidth).toBe('0px');
      expect(disclosure.style.flexWrap).toBe('wrap');
      expect(disclosure.style.overflowWrap).toBe('anywhere');
      expect(disclosure.style.whiteSpace).toBe('normal');
      expect(disclosure.style.color).toBe('var(--zterm-settings-text)');
      expect(disclosure.getAttribute('aria-expanded')).toBe('false');
      fireEvent.click(disclosure);
      expect(disclosure.getAttribute('aria-expanded')).toBe('true');
      fireEvent.click(disclosure);
      expect(disclosure.getAttribute('aria-expanded')).toBe('false');
    }
    const summary = screen.getByTestId('settings-connection-config-summary');
    expect(summary.textContent).toContain(settings.servers[0].name);
    expect(summary.style.color).toBe('var(--zterm-settings-muted)');
  });
});
