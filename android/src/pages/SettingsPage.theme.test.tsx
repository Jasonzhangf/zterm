// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsPage } from './SettingsPage';
import { AppUpdateSection } from '../components/settings/AppUpdateSection';
import { normalizeBridgeSettings, type BridgeSettings } from '../lib/bridge-settings';
import type { AppUpdatePreferences } from '../lib/app-update';
import { DEFAULT_TERMINAL_CACHE_LINES } from '../lib/mobile-config';
import { RUNTIME_DEBUG_STORAGE_KEY } from '../lib/runtime-debug';
import { resolveSettingsTheme } from '../lib/mobile-ui';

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
  terminalFontSize: 'minimum',
  terminalWidthMode: 'mirror-fixed',
  terminalSessionGroupLayoutMode: 'auto',
  shortcutSmartSort: true,
  servers: [],
  defaultServerId: undefined,
  traversalRelay: undefined,
};

const baseUpdatePreferences: AppUpdatePreferences = {
  manifestUrl: '',
  autoCheckOnLaunch: false,
  skippedVersionCode: undefined,
  ignoreUntilManualCheck: false,
  lastCheckedAt: undefined,
  lastSeenVersionCode: undefined,
};

const successfulBridgeSettings = () => ({
  ok: true as const,
  settings: baseSettings,
  persistedKeys: [],
});

const successfulUpdatePreferences = () => ({
  ok: true as const,
  preferences: baseUpdatePreferences,
  persistedKeys: [],
});

describe('SettingsPage terminal theme selection', () => {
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
  });

  afterEach(() => {
    cleanup();
  });

  it('keeps the dark shell accent monochrome', () => {
    expect(resolveSettingsTheme('black').accent).toBe('#f2f5fa');
    expect(resolveSettingsTheme('blue').accent).toBe('#f2f5fa');
  });

  it('renders update version metadata with settings tokens in the dark shell', () => {
    render(
      <SettingsPage
        settings={{ ...baseSettings, terminalShellSkin: 'black' }}
        currentVersionName="0.1.1.1590"
        currentVersionCode={1011590}
        updatePreferences={baseUpdatePreferences}
        latestManifest={{
          versionName: '0.1.1.1591',
          versionCode: 1011591,
          apkUrl: 'zterm-0.1.1.1591.apk',
          sha256: 'abc',
          notes: [],
          publishedAt: '2026-09-16T10:00:00.000Z',
        }}
        updateChecking={false}
        updateInstalling={false}
        updateError="更新检查失败"
        hasNewVersion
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

    const versionInfo = screen.getByTestId('settings-update-version-info');
    expect(versionInfo.style.color).toBe('var(--zterm-settings-muted)');
    expect(versionInfo.style.backgroundColor).toBe('var(--zterm-settings-field)');
    expect(versionInfo.style.fontSize).toBe('12px');
    expect(within(versionInfo).getByText('发布时间 2026-09-16T10:00:00.000Z')).toBeTruthy();

    const updateError = screen.getByTestId('settings-update-error');
    expect(updateError.style.color).toBe('var(--zterm-settings-danger)');
    expect(updateError.style.fontSize).toBe('12px');
  });

  it('renders exactly the three public terminal themes', () => {
    const { container } = render(
      <SettingsPage
        settings={baseSettings}
        currentVersionName="0.1.1.1590"
        currentVersionCode={1011590}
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
        onSave={() => ({ ok: true as const, settings: baseSettings, persistedKeys: [] })}
        onUpdatePreferencesChange={vi.fn(successfulUpdatePreferences)}
        onCheckForUpdate={vi.fn()}
        onInstallUpdate={vi.fn()}
        onResetUpdateIgnorePolicy={vi.fn()}
        onTerminalThemeChange={vi.fn()}
        onBack={vi.fn()}
        renderSettingsUpdate={(props) => <AppUpdateSection {...props} />}
      />,
    );

    fireEvent.click(screen.getByText(/展开 ▾/));
    const publicThemeNames = ['跟随外观', 'GitHub Light', 'Cobalt2'];
    const themeCards = Array.from(container.querySelectorAll('button[aria-pressed]')).filter(
      (button) => publicThemeNames.some((name) => button.textContent?.includes(name)),
    );

    expect(themeCards).toHaveLength(3);
    expect(themeCards.map((button) => button.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false']);
    expect(screen.queryByText('Dracula')).toBeNull();
    expect(screen.queryByText('Homebrew')).toBeNull();
  });

  it('persists terminal theme immediately when a theme card is selected', () => {
    const onTerminalThemeChange = vi.fn();

    const { container } = render(
      <SettingsPage
        settings={baseSettings}
        currentVersionName="0.1.1.1590"
        currentVersionCode={1011590}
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
        onSave={() => ({ ok: true as const, settings: baseSettings, persistedKeys: [] })}
        onUpdatePreferencesChange={vi.fn(successfulUpdatePreferences)}
        onCheckForUpdate={vi.fn()}
        onInstallUpdate={vi.fn()}
        onResetUpdateIgnorePolicy={vi.fn()}
        onTerminalThemeChange={onTerminalThemeChange}
        onBack={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByText(/展开 ▾/));
    const cobalt2 = Array.from(container.querySelectorAll('button[aria-pressed]')).find(
      (button) => button.textContent?.includes('Cobalt2'),
    );
    expect(cobalt2).toBeTruthy();
    fireEvent.click(cobalt2!);
    expect(onTerminalThemeChange).toHaveBeenCalledWith('tabby-cobalt2');
    expect(onTerminalThemeChange).toHaveBeenCalledTimes(1);

    const selected = Array.from(container.querySelectorAll('button[data-theme-id][aria-pressed="true"]'));
    expect(selected.map((button) => button.textContent)).toEqual([
      expect.stringContaining('Cobalt2'),
    ]);
  });

  it('keeps a saved legacy theme readable without rewriting it', () => {
    const onTerminalThemeChange = vi.fn();
    const onSave = vi.fn(successfulBridgeSettings);

    const { container } = render(
      <SettingsPage
        settings={{ ...baseSettings, terminalThemeId: 'dracula' }}
        currentVersionName="0.1.1.1590"
        currentVersionCode={1011590}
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
        onSave={onSave}
        onUpdatePreferencesChange={vi.fn(successfulUpdatePreferences)}
        onCheckForUpdate={vi.fn()}
        onInstallUpdate={vi.fn()}
        onResetUpdateIgnorePolicy={vi.fn()}
        onTerminalThemeChange={onTerminalThemeChange}
        onBack={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByText(/展开 ▾/));
    expect(screen.getByText(/Dracula/)).toBeTruthy();

    const publicThemeCards = Array.from(container.querySelectorAll('button[aria-pressed]')).filter(
      (button) => ['跟随外观', 'GitHub Light', 'Cobalt2'].some((name) => button.textContent?.includes(name)),
    );
    expect(publicThemeCards).toHaveLength(3);
    expect(publicThemeCards.every((button) => button.getAttribute('aria-pressed') === 'false')).toBe(true);
    expect(onTerminalThemeChange).not.toHaveBeenCalled();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('persists terminal width mode through settings save', () => {
    const onSave = vi.fn(successfulBridgeSettings);

    render(
      <SettingsPage
        settings={baseSettings}
        currentVersionName="0.1.1.1590"
        currentVersionCode={1011590}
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
        onSave={onSave}
        onUpdatePreferencesChange={vi.fn(successfulUpdatePreferences)}
        onCheckForUpdate={vi.fn()}
        onInstallUpdate={vi.fn()}
        onResetUpdateIgnorePolicy={vi.fn()}
        onTerminalThemeChange={vi.fn()}
        onBack={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '适应手机屏宽' }));
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      terminalWidthMode: 'adaptive-phone',
    }));
  });

  it.each(['0', '-1', '199', '5000', '6000'])('persists terminal font size and normalized cache %s through settings save', (value) => {
    const onSave = vi.fn(successfulBridgeSettings);
    render(
      <SettingsPage
        settings={baseSettings}
        currentVersionName="0.1.1.1590"
        currentVersionCode={1011590}
        updatePreferences={{
          manifestUrl: '', autoCheckOnLaunch: false, skippedVersionCode: undefined,
          ignoreUntilManualCheck: false, lastCheckedAt: undefined, lastSeenVersionCode: undefined,
        }}
        latestManifest={null}
        updateChecking={false}
        updateInstalling={false}
        updateError={null}
        hasNewVersion={false}
        hasUpdateIgnorePolicy={false}
        onSave={onSave}
        onUpdatePreferencesChange={vi.fn(successfulUpdatePreferences)}
        onCheckForUpdate={vi.fn()}
        onInstallUpdate={vi.fn()}
        onResetUpdateIgnorePolicy={vi.fn()}
        onBack={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByTestId('settings-terminal-font-size'), { target: { value: 'large' } });
    const cache = screen.getByLabelText('缓存行数') as HTMLInputElement;
    fireEvent.change(cache, { target: { value: '' } });
    for (const digit of value.startsWith('-') ? [value] : value) {
      fireEvent.change(cache, { target: { value: cache.value + digit } });
    }
    expect(cache.value).toBe(value);
    fireEvent.blur(cache);
    const expected = Math.max(200, Number(value));
    expect(cache.value).toBe(String(expected));
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ terminalFontSize: 'large', terminalCacheLines: expected }));
  });

  it('persists terminal shell skin through settings save', () => {
    const onSave = vi.fn(successfulBridgeSettings);
    const onTerminalShellSkinChange = vi.fn();
    const onRaisedControlsChange = vi.fn();
    const renderSettingsPage = (settings: BridgeSettings) => (
      <SettingsPage
        settings={settings}
        currentVersionName="0.1.1.1590"
        currentVersionCode={1011590}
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
        onSave={onSave}
        onUpdatePreferencesChange={vi.fn(successfulUpdatePreferences)}
        onCheckForUpdate={vi.fn()}
        onInstallUpdate={vi.fn()}
        onResetUpdateIgnorePolicy={vi.fn()}
        onTerminalThemeChange={vi.fn()}
        onTerminalShellSkinChange={onTerminalShellSkinChange}
        onRaisedControlsChange={onRaisedControlsChange}
        onBack={vi.fn()}
      />
    );

    const view = render(renderSettingsPage(baseSettings));

    fireEvent.click(screen.getByRole('button', { name: '适应手机屏宽' }));
    expect(screen.getByRole('button', { name: '平面' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: '立体' }));
    expect(onRaisedControlsChange).toHaveBeenCalledWith(true);
    expect(normalizeBridgeSettings({ ...baseSettings, raisedControls: true }).raisedControls).toBe(true);
    expect(normalizeBridgeSettings(baseSettings).raisedControls).toBe(false);
    expect(screen.getByText('全白底')).toBeTruthy();
    expect(screen.getByText('全黑底')).toBeTruthy();
    expect(screen.queryByText('全蓝底')).toBeNull();
    const blackSkinButton = screen.getByText('全黑底').closest('button');
    expect(blackSkinButton).toBeTruthy();
    fireEvent.click(blackSkinButton!);
    expect(onTerminalShellSkinChange).toHaveBeenCalledWith('black');

    view.rerender(renderSettingsPage({
      ...baseSettings,
      terminalShellSkin: 'black',
      raisedControls: true,
    }));

    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      terminalWidthMode: 'adaptive-phone',
      terminalShellSkin: 'black',
      raisedControls: true,
    }));
  });

  it('persists session group layout mode through settings save', () => {
    const onSave = vi.fn(successfulBridgeSettings);

    render(
      <SettingsPage
        settings={baseSettings}
        currentVersionName="0.1.1.1590"
        currentVersionCode={1011590}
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
        onSave={onSave}
        onUpdatePreferencesChange={vi.fn(successfulUpdatePreferences)}
        onCheckForUpdate={vi.fn()}
        onInstallUpdate={vi.fn()}
        onResetUpdateIgnorePolicy={vi.fn()}
        onTerminalThemeChange={vi.fn()}
        onBack={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '上下布局' }));
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      terminalSessionGroupLayoutMode: 'vertical',
    }));
  });

  it('toggles daemon debug through the runtime debug storage truth', () => {
    render(
      <SettingsPage
        settings={baseSettings}
        currentVersionName="0.1.1.1590"
        currentVersionCode={1011590}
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
        onSave={() => ({ ok: true as const, settings: baseSettings, persistedKeys: [] })}
        onUpdatePreferencesChange={vi.fn(successfulUpdatePreferences)}
        onCheckForUpdate={vi.fn()}
        onInstallUpdate={vi.fn()}
        onResetUpdateIgnorePolicy={vi.fn()}
        onTerminalThemeChange={vi.fn()}
        onBack={vi.fn()}
      />,
    );

    const button = screen.getByRole('button', { name: '调试日志（daemon）已关闭' });
    fireEvent.click(button);
    expect(window.localStorage.getItem(RUNTIME_DEBUG_STORAGE_KEY)).toBe('1');
    expect(screen.getByRole('button', { name: '调试日志（daemon）已开启' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '调试日志（daemon）已开启' }));
    expect(window.localStorage.getItem(RUNTIME_DEBUG_STORAGE_KEY)).toBe(null);
    expect(screen.getByRole('button', { name: '调试日志（daemon）已关闭' })).toBeTruthy();
  });

  it('progressively discloses advanced settings instead of stacking every card', () => {
    render(
      <SettingsPage
        settings={baseSettings}
        currentVersionName="0.0.0"
        currentVersionCode={0}
        updatePreferences={{
          manifestUrl: '',
          manifestSource: 'none',
          autoCheckOnLaunch: true,
          ignoreUntilManualCheck: false,
          lastSeenVersionCode: undefined,
        }}
        latestManifest={null}
        updateChecking={false}
        updateInstalling={false}
        updateError={null}
        hasNewVersion={false}
        hasUpdateIgnorePolicy={false}
        onSave={() => ({ ok: true as const, settings: baseSettings, persistedKeys: [] })}
        onUpdatePreferencesChange={vi.fn(successfulUpdatePreferences)}
        onCheckForUpdate={vi.fn()}
        onInstallUpdate={vi.fn()}
        onResetUpdateIgnorePolicy={vi.fn()}
        onBack={vi.fn()}
      />,
    );

    const groups = screen.getAllByTestId('settings-group');
    expect(groups.map((group) => group.hasAttribute('open'))).toEqual([
      false,
      false,
      false,
      false,
      false,
    ]);

    fireEvent.click(within(groups[0]!).getByText('连接与升级'));
    expect(groups[0]!.hasAttribute('open')).toBe(true);
    fireEvent.click(within(groups[0]!).getByText('连接与升级'));
    expect(groups[0]!.hasAttribute('open')).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: '调试日志（daemon）已关闭' }));
    expect(groups[0]!.hasAttribute('open')).toBe(false);
    expect(groups[2]!.hasAttribute('open')).toBe(false);
  });

  it('hides Android host, permission checklist, and voice PTT key on HarmonyOS runtime', () => {
    const win = window as Window & { ZTermHarmonyOta?: unknown };
    win.ZTermHarmonyOta = { getStatusJson: () => '{}' };
    try {
      render(
        <SettingsPage
          settings={baseSettings}
          currentVersionName="0.1.6.3805"
          currentVersionCode={1100038050}
          updatePreferences={baseUpdatePreferences}
          latestManifest={null}
          updateChecking={false}
          updateInstalling={false}
          updateError={null}
          hasNewVersion={false}
          hasUpdateIgnorePolicy={false}
          permissionPendingCount={2}
          onOpenPermissionChecklist={vi.fn()}
          onSave={vi.fn(successfulBridgeSettings)}
          onUpdatePreferencesChange={vi.fn(successfulUpdatePreferences)}
          onCheckForUpdate={vi.fn()}
          onInstallUpdate={vi.fn()}
          onResetUpdateIgnorePolicy={vi.fn()}
          onBack={vi.fn()}
        />,
      );
      expect(screen.queryByTestId('settings-android-host-disclosure')).toBeNull();
      expect(screen.queryByTestId('settings-open-permission-checklist')).toBeNull();
      expect(screen.queryByText('语音输入快捷键')).toBeNull();
      expect(screen.getByRole('button', { name: '快捷键' })).toBeTruthy();
    } finally {
      delete win.ZTermHarmonyOta;
    }
  });

  it('shows the fixed Relay service without exposing a configurable base-url field', () => {
    render(
      <SettingsPage
        settings={{
          ...baseSettings,
          traversalRelay: {
            relayBaseUrl: 'https://claw.codewhisper.cc:18443/relay/',
            accessToken: 'token',
            userId: 'u1',
            username: 'jason',
            deviceId: 'tablet-1',
            deviceName: 'Jason Tablet',
            platform: 'android',
            wsDevicesUrl: 'wss://claw.codewhisper.cc:18443/relay/ws/devices',
            wsHostUrl: 'wss://claw.codewhisper.cc:18443/relay/ws/host',
            wsClientUrl: 'wss://claw.codewhisper.cc:18443/relay/ws/client',
            turnUrl: '',
            turnUsername: '',
            turnCredential: '',
            updatedAt: 1,
          },
        }}
        currentVersionName="0.1.1.1590"
        currentVersionCode={1011590}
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
        onSave={() => ({ ok: true as const, settings: baseSettings, persistedKeys: [] })}
        onUpdatePreferencesChange={vi.fn(successfulUpdatePreferences)}
        onCheckForUpdate={vi.fn()}
        onInstallUpdate={vi.fn()}
        onResetUpdateIgnorePolicy={vi.fn()}
        onTerminalThemeChange={vi.fn()}
        onBack={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('settings-connection-config-expand'));
    expect(screen.getByTestId('settings-relay-fixed-host').textContent).toBe('relay.codewhisper.cc');
    expect(screen.queryByPlaceholderText('https://your-relay.example.com/relay/')).toBeNull();
  });

  it('preserves Relay, Tailscale, and LAN update manifest candidates', () => {
    const onUpdatePreferencesChange = vi.fn(successfulUpdatePreferences);

    render(
      <SettingsPage
        settings={{
          ...baseSettings,
          targetHost: '192.168.0.3',
          targetPort: 3333,
          servers: [{
            id: 'mac-studio-direct',
            name: 'Mac Studio',
            targetHost: '100.66.1.82',
            targetPort: 3333,
            authToken: 'token',
          }],
          defaultServerId: 'mac-studio-direct',
          traversalRelay: {
            relayBaseUrl: 'https://relay.codewhisper.cc:18443/relay/',
            accessToken: 'token',
            userId: 'u1',
            username: 'jason',
            deviceId: 'tablet-1',
            deviceName: 'Jason Tablet',
            platform: 'android',
            wsDevicesUrl: 'wss://relay.codewhisper.cc:18443/relay/ws/devices',
            wsHostUrl: 'wss://relay.codewhisper.cc:18443/relay/ws/host',
            wsClientUrl: 'wss://relay.codewhisper.cc:18443/relay/ws/client',
            turnUrl: '',
            turnUsername: '',
            turnCredential: '',
            updatedAt: 1,
          },
        }}
        currentVersionName="0.1.1.1590"
        currentVersionCode={1011590}
        updatePreferences={{
          manifestUrl: 'http://100.66.1.82:3333/updates/latest.json',
          manifestSource: 'server-connected',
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
        onSave={() => ({ ok: true as const, settings: baseSettings, persistedKeys: [] })}
        onUpdatePreferencesChange={onUpdatePreferencesChange}
        onCheckForUpdate={vi.fn()}
        onInstallUpdate={vi.fn()}
        onResetUpdateIgnorePolicy={vi.fn()}
        onTerminalThemeChange={vi.fn()}
        onBack={vi.fn()}
        renderSettingsUpdate={(props) => <AppUpdateSection {...props} />}
      />,
    );

    expect(screen.getByRole('button', { name: '使用 Relay 公网' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '使用 Mac Studio' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '使用当前 daemon 地址' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '使用 Relay 公网' }));
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    expect(onUpdatePreferencesChange).toHaveBeenCalledWith(expect.objectContaining({
      manifestUrl: 'https://relay.codewhisper.cc:18443/relay/updates/latest.json',
      manifestSource: 'relay-injected',
    }));
  });

  it('keeps a Tailscale and LAN candidate selectable without Relay', () => {
    render(
      <SettingsPage
        settings={{
          ...baseSettings,
          targetHost: '192.168.0.3',
          targetPort: 3333,
          servers: [
            {
              id: 'tailscale',
              name: 'Tailscale daemon',
              targetHost: '100.66.1.82',
              targetPort: 3333,
              authToken: 'token',
            },
          ],
        }}
        currentVersionName="0.1.1.1590"
        currentVersionCode={1011590}
        updatePreferences={{
          manifestUrl: '',
          manifestSource: 'none',
          autoCheckOnLaunch: false,
          ignoreUntilManualCheck: false,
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

    expect(screen.getByRole('button', { name: '使用 Tailscale daemon' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '使用当前 daemon 地址' })).toBeTruthy();
  });

  it('defaults a stale server-connected LAN draft to Tailscale when both routes exist', () => {
    const onUpdatePreferencesChange = vi.fn(successfulUpdatePreferences);

    render(
      <SettingsPage
        settings={{
          ...baseSettings,
          targetHost: '192.168.0.3',
          servers: [{
            id: 'tailscale',
            name: 'Tailscale daemon',
            targetHost: '100.66.1.82',
            targetPort: 3333,
            authToken: 'token',
          }],
        }}
        currentVersionName="0.1.1.1590"
        currentVersionCode={1011590}
        updatePreferences={{
          manifestUrl: 'http://192.168.0.3:3333/updates/latest.json',
          manifestSource: 'server-connected',
          autoCheckOnLaunch: false,
          ignoreUntilManualCheck: false,
        }}
        latestManifest={null}
        updateChecking={false}
        updateInstalling={false}
        updateError={null}
        hasNewVersion={false}
        hasUpdateIgnorePolicy={false}
        onSave={() => ({ ok: true as const, settings: baseSettings, persistedKeys: [] })}
        onUpdatePreferencesChange={onUpdatePreferencesChange}
        onCheckForUpdate={vi.fn()}
        onInstallUpdate={vi.fn()}
        onResetUpdateIgnorePolicy={vi.fn()}
        onBack={vi.fn()}
        renderSettingsUpdate={(props) => <AppUpdateSection {...props} />}
      />,
    );

    expect(screen.getByDisplayValue('http://100.66.1.82:3333/updates/latest.json')).toBeTruthy();
    expect(screen.queryByDisplayValue('http://192.168.0.3:3333/updates/latest.json')).toBeNull();
  });

  it('resyncs an in-place Relay preference update instead of saving a stale LAN draft', () => {
    const onUpdatePreferencesChange = vi.fn(successfulUpdatePreferences);
    const updatePreferences: AppUpdatePreferences = {
      manifestUrl: 'http://192.168.0.3:3333/updates/latest.json',
      manifestSource: 'server-connected' as const,
      autoCheckOnLaunch: false,
      skippedVersionCode: undefined,
      ignoreUntilManualCheck: false,
      lastCheckedAt: undefined,
      lastSeenVersionCode: undefined,
    };
    const relaySettings = {
      relayBaseUrl: 'https://relay.codewhisper.cc:18443/relay/',
      accessToken: 'token',
      userId: 'u1',
      username: 'jason',
      deviceId: 'tablet-1',
      deviceName: 'Jason Tablet',
      platform: 'android' as const,
      wsDevicesUrl: 'wss://relay.codewhisper.cc:18443/relay/ws/devices',
      wsHostUrl: 'wss://relay.codewhisper.cc:18443/relay/ws/host',
      wsClientUrl: 'wss://relay.codewhisper.cc:18443/relay/ws/client',
      turnUrl: '',
      turnUsername: '',
      turnCredential: '',
      updatedAt: 1,
    };
    const renderPage = () => (
      <SettingsPage
        settings={{ ...baseSettings, targetHost: '192.168.0.3', traversalRelay: relaySettings }}
        currentVersionName="0.1.1.1590"
        currentVersionCode={1011590}
        updatePreferences={updatePreferences}
        latestManifest={null}
        updateChecking={false}
        updateInstalling={false}
        updateError={null}
        hasNewVersion={false}
        hasUpdateIgnorePolicy={false}
        onSave={() => ({ ok: true as const, settings: baseSettings, persistedKeys: [] })}
        onUpdatePreferencesChange={onUpdatePreferencesChange}
        onCheckForUpdate={vi.fn()}
        onInstallUpdate={vi.fn()}
        onResetUpdateIgnorePolicy={vi.fn()}
        onBack={vi.fn()}
        renderSettingsUpdate={(props) => <AppUpdateSection {...props} />}
      />
    );

    const view = render(renderPage());
    expect(screen.getByRole('button', { name: '使用当前 daemon 地址' })).toBeTruthy();

    updatePreferences.manifestUrl = 'https://relay.codewhisper.cc:18443/relay/updates/latest.json';
    updatePreferences.manifestSource = 'relay-injected';
    view.rerender(renderPage());

    expect(screen.getByDisplayValue('https://relay.codewhisper.cc:18443/relay/updates/latest.json')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(onUpdatePreferencesChange).toHaveBeenCalledWith(expect.objectContaining({
      manifestUrl: 'https://relay.codewhisper.cc:18443/relay/updates/latest.json',
      manifestSource: 'relay-injected',
    }));
  });

  it('preserves an explicitly selected direct candidate across Relay refresh', () => {
    const onUpdatePreferencesChange = vi.fn(successfulUpdatePreferences);
    const relaySettings = {
      relayBaseUrl: 'https://relay.codewhisper.cc:18443/relay/',
      accessToken: 'token',
      userId: 'u1',
      username: 'jason',
      deviceId: 'tablet-1',
      deviceName: 'Jason Tablet',
      platform: 'android' as const,
      wsDevicesUrl: 'wss://relay.codewhisper.cc:18443/relay/ws/devices',
      wsHostUrl: 'wss://relay.codewhisper.cc:18443/relay/ws/host',
      wsClientUrl: 'wss://relay.codewhisper.cc:18443/relay/ws/client',
      turnUrl: '',
      turnUsername: '',
      turnCredential: '',
      updatedAt: 1,
    };
    const updatePreferences: AppUpdatePreferences = {
      manifestUrl: '',
      manifestSource: 'none',
      autoCheckOnLaunch: false,
      ignoreUntilManualCheck: false,
    };
    const renderPage = (nextRelay = relaySettings) => (
      <SettingsPage
        settings={{
          ...baseSettings,
          targetHost: '192.168.0.3',
          servers: [{
            id: 'tailscale',
            name: 'Tailscale daemon',
            targetHost: '100.66.1.82',
            targetPort: 3333,
            authToken: 'token',
          }],
          traversalRelay: nextRelay,
        }}
        currentVersionName="0.1.1.1590"
        currentVersionCode={1011590}
        updatePreferences={updatePreferences}
        latestManifest={null}
        updateChecking={false}
        updateInstalling={false}
        updateError={null}
        hasNewVersion={false}
        hasUpdateIgnorePolicy={false}
        onSave={() => ({ ok: true as const, settings: baseSettings, persistedKeys: [] })}
        onUpdatePreferencesChange={onUpdatePreferencesChange}
        onCheckForUpdate={vi.fn()}
        onInstallUpdate={vi.fn()}
        onResetUpdateIgnorePolicy={vi.fn()}
        onBack={vi.fn()}
        renderSettingsUpdate={(props) => <AppUpdateSection {...props} />}
      />
    );

    const view = render(renderPage());
    fireEvent.click(screen.getByRole('button', { name: '使用 Tailscale daemon' }));
    expect(screen.getByDisplayValue('http://100.66.1.82:3333/updates/latest.json')).toBeTruthy();

    view.rerender(renderPage({ ...relaySettings, updatedAt: 2 }));

    expect(screen.getByDisplayValue('http://100.66.1.82:3333/updates/latest.json')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(onUpdatePreferencesChange).toHaveBeenCalledWith(expect.objectContaining({
      manifestUrl: 'http://100.66.1.82:3333/updates/latest.json',
      manifestSource: 'server-connected',
    }));
  });

  it('keeps a manually saved manifest when Relay preferences refresh', () => {
    const onUpdatePreferencesChange = vi.fn(successfulUpdatePreferences);
    const updatePreferences: AppUpdatePreferences = {
      manifestUrl: 'https://relay.codewhisper.cc:18443/relay/updates/latest.json',
      manifestSource: 'relay-injected' as const,
      autoCheckOnLaunch: false,
      skippedVersionCode: undefined,
      ignoreUntilManualCheck: false,
      lastCheckedAt: undefined,
      lastSeenVersionCode: undefined,
    };
    const relaySettings = {
      relayBaseUrl: 'https://relay.codewhisper.cc:18443/relay/',
      accessToken: 'token',
      userId: 'u1',
      username: 'jason',
      deviceId: 'tablet-1',
      deviceName: 'Jason Tablet',
      platform: 'android' as const,
      wsDevicesUrl: 'wss://relay.codewhisper.cc:18443/relay/ws/devices',
      wsHostUrl: 'wss://relay.codewhisper.cc:18443/relay/ws/host',
      wsClientUrl: 'wss://relay.codewhisper.cc:18443/relay/ws/client',
      turnUrl: '',
      turnUsername: '',
      turnCredential: '',
      updatedAt: 1,
    };
    const view = render(
      <SettingsPage
        settings={{ ...baseSettings, traversalRelay: relaySettings }}
        currentVersionName="0.1.1.1590"
        currentVersionCode={1011590}
        updatePreferences={updatePreferences}
        latestManifest={null}
        updateChecking={false}
        updateInstalling={false}
        updateError={null}
        hasNewVersion={false}
        hasUpdateIgnorePolicy={false}
        onSave={() => ({ ok: true as const, settings: baseSettings, persistedKeys: [] })}
        onUpdatePreferencesChange={onUpdatePreferencesChange}
        onCheckForUpdate={vi.fn()}
        onInstallUpdate={vi.fn()}
        onResetUpdateIgnorePolicy={vi.fn()}
        onBack={vi.fn()}
        renderSettingsUpdate={(props) => <AppUpdateSection {...props} />}
      />,
    );

    fireEvent.change(screen.getByDisplayValue(updatePreferences.manifestUrl), {
      target: { value: 'https://updates.example.com/latest.json' },
    });
    updatePreferences.manifestUrl = 'https://relay.codewhisper.cc:19443/relay/updates/latest.json';
    updatePreferences.manifestSource = 'relay-injected';
    view.rerender(
      <SettingsPage
        settings={{ ...baseSettings, traversalRelay: { ...relaySettings, updatedAt: 2 } }}
        currentVersionName="0.1.1.1590"
        currentVersionCode={1011590}
        updatePreferences={updatePreferences}
        latestManifest={null}
        updateChecking={false}
        updateInstalling={false}
        updateError={null}
        hasNewVersion={false}
        hasUpdateIgnorePolicy={false}
        onSave={() => ({ ok: true as const, settings: baseSettings, persistedKeys: [] })}
        onUpdatePreferencesChange={onUpdatePreferencesChange}
        onCheckForUpdate={vi.fn()}
        onInstallUpdate={vi.fn()}
        onResetUpdateIgnorePolicy={vi.fn()}
        onBack={vi.fn()}
        renderSettingsUpdate={(props) => <AppUpdateSection {...props} />}
      />,
    );

    expect(screen.getByDisplayValue('https://updates.example.com/latest.json')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(onUpdatePreferencesChange).toHaveBeenCalledWith(expect.objectContaining({
      manifestUrl: 'https://updates.example.com/latest.json',
      manifestSource: 'user-saved',
    }));
  });

  it('keeps the explicit LAN route when no Relay source exists', () => {
    const onUpdatePreferencesChange = vi.fn(successfulUpdatePreferences);

    render(
      <SettingsPage
        settings={{ ...baseSettings, targetHost: '192.168.0.3' }}
        currentVersionName="0.1.1.1590"
        currentVersionCode={1011590}
        updatePreferences={{
          manifestUrl: 'http://192.168.0.3:3333/updates/latest.json',
          manifestSource: 'server-connected',
          autoCheckOnLaunch: false,
          ignoreUntilManualCheck: false,
        }}
        latestManifest={null}
        updateChecking={false}
        updateInstalling={false}
        updateError={null}
        hasNewVersion={false}
        hasUpdateIgnorePolicy={false}
        onSave={() => ({ ok: true as const, settings: baseSettings, persistedKeys: [] })}
        onUpdatePreferencesChange={onUpdatePreferencesChange}
        onCheckForUpdate={vi.fn()}
        onInstallUpdate={vi.fn()}
        onResetUpdateIgnorePolicy={vi.fn()}
        onBack={vi.fn()}
        renderSettingsUpdate={(props) => <AppUpdateSection {...props} />}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(onUpdatePreferencesChange).toHaveBeenCalledWith(expect.objectContaining({
      manifestUrl: 'http://192.168.0.3:3333/updates/latest.json',
      manifestSource: 'server-connected',
    }));
  });

  it('defaults to the previously selected upgrade server even when preferred tailscale candidate differs', () => {
    const onUpdatePreferencesChange = vi.fn(successfulUpdatePreferences);

    render(
      <SettingsPage
        settings={{
          ...baseSettings,
          targetHost: '192.168.0.3',
          servers: [
            {
              id: 'mac-studio',
              name: 'Mac Studio',
              targetHost: '100.66.1.82',
              targetPort: 3333,
              authToken: 'token',
            },
            {
              id: 'macbookair',
              name: 'MacBook Air',
              targetHost: '100.66.1.99',
              targetPort: 3333,
              authToken: 'token',
            },
          ],
        }}
        currentVersionName="0.1.1.1590"
        currentVersionCode={1011590}
        updatePreferences={{
          manifestUrl: 'http://100.66.1.99:3333/updates/latest.json',
          manifestSource: 'server-connected',
          explicitlySelected: true,
          autoCheckOnLaunch: false,
          ignoreUntilManualCheck: false,
        }}
        latestManifest={null}
        updateChecking={false}
        updateInstalling={false}
        updateError={null}
        hasNewVersion={false}
        hasUpdateIgnorePolicy={false}
        onSave={() => ({ ok: true as const, settings: baseSettings, persistedKeys: [] })}
        onUpdatePreferencesChange={onUpdatePreferencesChange}
        onCheckForUpdate={vi.fn()}
        onInstallUpdate={vi.fn()}
        onResetUpdateIgnorePolicy={vi.fn()}
        onBack={vi.fn()}
        renderSettingsUpdate={(props) => <AppUpdateSection {...props} />}
      />,
    );

    expect(screen.getByDisplayValue('http://100.66.1.99:3333/updates/latest.json')).toBeTruthy();
  });
});
