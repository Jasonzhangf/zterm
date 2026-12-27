// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsPage } from './SettingsPage';
import { AppUpdateSection } from '../components/settings/AppUpdateSection';
import {
  settingsCardPadding,
  settingsViewportPadding,
  settingsSectionStyle,
  settingsInputStyle,
} from '../components/settings/SettingsSection';
import type { BridgeSettings } from '../lib/bridge-settings';
import { DEFAULT_TERMINAL_CACHE_LINES } from '../lib/mobile-config';

const baseSettings: BridgeSettings = {
  targetHost: '',
  targetPort: 3333,
  targetAuthToken: '',
  signalUrl: '',
  turnServerUrl: '',
  turnUsername: '',
  turnCredential: '',
  transportMode: 'auto',
  terminalCacheLines: DEFAULT_TERMINAL_CACHE_LINES,
  terminalThemeId: 'classic-dark',
  terminalWidthMode: 'mirror-fixed',
  terminalSessionGroupLayoutMode: 'auto',
  shortcutSmartSort: true,
  servers: [],
  defaultServerId: undefined,
  traversalRelay: undefined,
};
const successfulBridgeSettings = () => ({
  ok: true as const,
  settings: baseSettings,
  persistedKeys: [],
});
const successfulUpdatePreferences = () => ({
  ok: true as const,
  preferences: {
    manifestUrl: '',
    autoCheckOnLaunch: false,
    skippedVersionCode: undefined,
    ignoreUntilManualCheck: false,
    lastCheckedAt: undefined,
    lastSeenVersionCode: undefined,
  },
  persistedKeys: [],
});

function renderSettings() {
  return render(
    <SettingsPage
      settings={baseSettings}
      currentVersionName="0.1.3.2726"
      currentVersionCode={1100027260}
      updatePreferences={{
        manifestUrl: '',
        autoCheckOnLaunch: false,
        skippedVersionCode: undefined,
        ignoreUntilManualCheck: false,
        lastCheckedAt: undefined,
        lastSeenVersionCode: undefined,
      }}
      latestManifest={null}
      updateChecking={false}
      updateInstalling={false}
      updateError={null}
      hasNewVersion={false}
      hasUpdateIgnorePolicy={false}
      onSave={vi.fn(successfulBridgeSettings)}
      onUpdatePreferencesChange={vi.fn(successfulUpdatePreferences)}
      onCheckForUpdate={vi.fn()}
      onInstallUpdate={vi.fn()}
      onResetUpdateIgnorePolicy={vi.fn()}
      onBack={vi.fn()}
      renderSettingsUpdate={(props) => <AppUpdateSection {...props} />}
    />,
  );
}

describe('SettingsPage responsive width', () => {
  beforeEach(() => {
    const storage = new Map<string, string>();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storage.set(key, String(value));
        },
        removeItem: (key: string) => {
          storage.delete(key);
        },
        clear: () => {
          storage.clear();
        },
      },
    });
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 320,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('uses dynamic viewport padding for the settings scroll container', () => {
    renderSettings();

    const scroll = screen.getByTestId('settings-scroll');
    expect(scroll.style.width).toBe('');
    expect(scroll.style.maxWidth).toBe('');

    expect(settingsViewportPadding).toContain('clamp(');
    expect(settingsViewportPadding).toContain('vw');
    expect(settingsCardPadding).toContain('clamp(');
    expect(settingsCardPadding).toContain('vw');
  });

  it('does not pin the update card to a fixed desktop width', () => {
    renderSettings();

    const updateSection = screen.getByTestId('settings-update-section');
    expect(updateSection.style.width).toBe('100%');
    expect(settingsSectionStyle().padding).toBe(settingsCardPadding);
    expect(settingsSectionStyle().minWidth).toBe(0);
    expect(settingsInputStyle().padding).toContain('clamp(');
  });

  it('keeps every category reachable in a single-row horizontally scrollable nav and opens the selected group', () => {
    renderSettings();
    const navigation = screen.getByRole('navigation', { name: '设置分类' });
    expect(navigation.className).toContain('zterm-settings-category-nav');
    const system = within(navigation).getByRole('button', { name: '系统诊断' });
    expect(system.style.flex).toBe('0 0 auto');
    expect(system.style.whiteSpace).toBe('nowrap');
    fireEvent.click(system);
    expect(system.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getAllByTestId('settings-group')).toHaveLength(1);
    expect(screen.getByTestId('settings-group').hasAttribute('open')).toBe(true);
    expect(screen.getByRole('button', { name: '返回连接列表' })).toBeTruthy();
  });

  it('bounds group summaries and wraps complete subtitles at narrow widths', () => {
    renderSettings();
    const group = screen.getAllByTestId('settings-group')[0]!;
    expect(group.style.minWidth).toBe('0px');
    const summary = group.querySelector('summary')!;
    expect(summary.style.minWidth).toBe('0px');
    expect(summary.style.boxSizing).toBe('border-box');
    const subtitle = within(summary).getByText(/台服务器 · 版本/);
    expect(subtitle.style.whiteSpace).toBe('normal');
    expect(subtitle.style.overflowWrap).toBe('anywhere');
  });

  it('fits cards and width choices to the group and exposes both live appearance selections', () => {
    renderSettings();
    fireEvent.click(screen.getByRole('button', { name: '终端外观' }));
    const group = screen.getByTestId('settings-group');
    const cards = group.querySelector<HTMLElement>('[data-settings-group-content]')!;
    expect(cards.style.gridTemplateColumns).toContain('auto-fit');
    expect(cards.style.gridTemplateColumns).toContain('100%');
    const width = screen.getByRole('button', { name: '保持远端宽度' });
    expect(width.parentElement!.style.flexWrap).toBe('wrap');
    for (const name of ['全白底', '全黑底']) {
      expect(screen.getByRole('button', { name: new RegExp(name) })).toBeTruthy();
    }
    fireEvent.click(screen.getByRole('button', { name: /全黑底/ }));
    expect(screen.getByRole('button', { name: /全黑底/, pressed: true })).toBeTruthy();
    expect(screen.getByRole('button', { name: /全白底/, pressed: false })).toBeTruthy();
  });
});
