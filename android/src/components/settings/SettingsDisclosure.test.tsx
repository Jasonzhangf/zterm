// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TERMINAL_THEME_OPTIONS, getTerminalThemePreset } from '@zterm/shared';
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

function renderSettingsPage(overrides: Partial<BridgeSettings> = {}) {
  return render(<SettingsPage
    settings={{ ...settings, ...overrides }}
    relayDevices={[]}
    currentVersionName="0.1.6" currentVersionCode={1060000}
    updatePreferences={{ manifestUrl: '', autoCheckOnLaunch: false, ignoreUntilManualCheck: false }}
    latestManifest={null} updateChecking={false} updateInstalling={false}
    updateError={null} hasNewVersion={false} hasUpdateIgnorePolicy={false}
    onSave={vi.fn()} onUpdatePreferencesChange={vi.fn()}
    onCheckForUpdate={vi.fn()} onInstallUpdate={vi.fn()}
    onResetUpdateIgnorePolicy={vi.fn()} onBack={vi.fn()}
    onTerminalThemeChange={vi.fn()}
  />);
}

function parseCssColor(value: string): [number, number, number] {
  const hex = value.trim().match(/^#([0-9a-f]{6})$/i);
  if (hex) {
    const n = Number.parseInt(hex[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const rgb = value.trim().match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  throw new Error(`Unsupported test color: ${value}`);
}

function contrastRatio(foreground: string, background: string): number {
  const luminance = (value: string) => {
    const channels = parseCssColor(value).map((channel) => {
      const normalized = channel / 255;
      return normalized <= 0.04045
        ? normalized / 12.92
        : ((normalized + 0.055) / 1.055) ** 2.4;
    });
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  };
  const a = luminance(foreground);
  const b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function themeCards(section: HTMLElement): HTMLElement[] {
  return within(section).getAllByRole('button')
    .filter((button) => button.hasAttribute('aria-pressed')) as HTMLElement[];
}

describe('settings disclosures through SettingsPage', () => {
  it.each(['light', 'black'] as const)('keeps long summaries adaptable and expandable in %s skin', (skin) => {
    renderSettingsPage({ terminalShellSkin: skin });

    const connection = screen.getByTestId('settings-connection-config-expand');
    const fileHub = screen.getByTestId('settings-file-hub-expand');
    const theme = screen.getByRole('button', { name: /终端配色/ });
    for (const disclosure of [connection, fileHub, theme]) {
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
      if (disclosure === connection) {
        const preset = screen.getByText(settings.servers[0].name).closest('button')!;
        expect(preset.style.height).toBe('auto');
        expect(preset.style.overflowWrap).toBe('anywhere');
      }
      fireEvent.click(disclosure);
      expect(disclosure.getAttribute('aria-expanded')).toBe('false');
    }
    const summary = screen.getByTestId('settings-connection-config-summary');
    expect(summary.textContent).toContain(settings.servers[0].name);
    expect(summary.style.color).toBe('var(--zterm-settings-muted)');
  });
});

describe('terminal theme cards through SettingsPage', () => {
  it('maps every shared option to one compact card with an explicit selected state', () => {
    renderSettingsPage({ terminalThemeId: 'classic-dark' });
    const section = screen.getByTestId('terminal-theme-section');
    expect(within(section).getByText('终端配色')).toBeTruthy();

    const disclosure = within(section).getByRole('button', { name: /终端配色/ });
    expect(disclosure.textContent).toContain('跟随外观');
    expect(disclosure.textContent).toContain('展开 ▾');
    fireEvent.click(disclosure);

    const cards = themeCards(section);
    expect(cards.map((card) => card.getAttribute('data-theme-id'))).toEqual(
      TERMINAL_THEME_OPTIONS.map((theme) => theme.id),
    );
    for (const theme of TERMINAL_THEME_OPTIONS) {
      const card = within(section).getByTestId(`terminal-theme-card-${theme.id}`);
      expect(card.getAttribute('aria-pressed')).toBe(String(theme.id === 'classic-dark'));
      expect(card.textContent).toContain(theme.id === 'classic-dark' ? '跟随外观' : theme.name);
      expect(card.textContent).not.toContain(theme.description);
      expect(card.style.height).toBe('auto');
      expect(card.style.minHeight).toBe('44px');
      expect(card.style.minWidth).toBe('0px');
      expect(card.style.width).toBe('100%');
      expect(card.style.whiteSpace).toBe('normal');
      expect(card.style.overflowWrap).toBe('anywhere');
      expect(card.style.border).toContain('var(--zterm-settings-');
      expect(card.style.backgroundColor).toContain('var(--zterm-settings-');
      const header = within(card).getByTestId(`terminal-theme-card-header-${theme.id}`);
      expect(header.style.flexWrap).toBe('wrap');
    }
    expect(within(section).getByTestId('terminal-theme-card-classic-dark').textContent).toContain('已选中');
    expect(within(section).getByTestId('terminal-theme-card-tabby-cobalt2').textContent).not.toContain('已选中');
    expect(within(section).getByTestId('terminal-theme-grid').style.gridTemplateColumns)
      .toBe('repeat(auto-fit, minmax(min(220px, 100%), 1fr))');
    expect(section.textContent).not.toContain('ANSI');
  });

  it('shows a legacy theme name without selecting or replacing it', () => {
    const onTerminalThemeChange = vi.fn();
    render(<SettingsPage
      settings={{ ...settings, terminalThemeId: 'solarized-light' }}
      relayDevices={[]}
      currentVersionName="0.1.6" currentVersionCode={1060000}
      updatePreferences={{ manifestUrl: '', autoCheckOnLaunch: false, ignoreUntilManualCheck: false }}
      latestManifest={null} updateChecking={false} updateInstalling={false}
      updateError={null} hasNewVersion={false} hasUpdateIgnorePolicy={false}
      onSave={vi.fn()} onUpdatePreferencesChange={vi.fn()}
      onCheckForUpdate={vi.fn()} onInstallUpdate={vi.fn()}
      onResetUpdateIgnorePolicy={vi.fn()} onBack={vi.fn()}
      onTerminalThemeChange={onTerminalThemeChange}
    />);
    const section = screen.getByTestId('terminal-theme-section');
    const disclosure = within(section).getByRole('button', { name: /终端配色/ });
    const legacyName = getTerminalThemePreset('solarized-light').name;
    expect(disclosure.textContent).toContain(legacyName);
    expect(disclosure.textContent).toContain('展开 ▾');
    fireEvent.click(disclosure);

    const legacyIsStillAnOption = TERMINAL_THEME_OPTIONS.some((theme) => theme.id === 'solarized-light');
    const selected = themeCards(section).filter((card) => card.getAttribute('aria-pressed') === 'true');
    expect(selected).toHaveLength(legacyIsStillAnOption ? 1 : 0);
    expect(onTerminalThemeChange).not.toHaveBeenCalled();

    fireEvent.click(within(section).getByTestId('terminal-theme-card-tabby-cobalt2'));
    expect(onTerminalThemeChange).toHaveBeenCalledWith('tabby-cobalt2');
  });

  it.each([['light', 'tabby-pencil-light'], ['black', 'one-dark']] as const)('previews the active terminal renderer in %s mode', (skin, automatic) => {
    renderSettingsPage({ terminalThemeId: 'classic-dark', terminalShellSkin: skin });
    const section = screen.getByTestId('terminal-theme-section');
    fireEvent.click(within(section).getByRole('button', { name: /终端配色/ }));

    for (const id of ['classic-dark', 'tabby-github-light', 'tabby-cobalt2'] as const) {
      const theme = getTerminalThemePreset(id === 'classic-dark' ? automatic : id);
      const sample = within(section).getByTestId(`terminal-theme-sample-${id}`);
      expect(sample.textContent).toContain('ls ~/workspace$');
      expect(parseCssColor(sample.style.color)).toEqual(parseCssColor(theme.foreground));
      expect(parseCssColor(sample.style.backgroundColor)).toEqual(parseCssColor(theme.background));
      expect(contrastRatio(sample.style.color, sample.style.backgroundColor)).toBeGreaterThanOrEqual(4.5);

      const colorBar = within(section).getByTestId(`terminal-theme-colors-${id}`);
      const swatches = Array.from(colorBar.children) as HTMLElement[];
      expect(swatches).toHaveLength(16);
      swatches.forEach((swatch, index) => {
        expect(parseCssColor(swatch.style.backgroundColor)).toEqual(parseCssColor(theme.colors[index]));
      });
      for (const element of Array.from(sample.querySelectorAll<HTMLElement>('*'))) {
        if (element.style.color) {
          expect(contrastRatio(element.style.color, sample.style.backgroundColor)).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });
});
