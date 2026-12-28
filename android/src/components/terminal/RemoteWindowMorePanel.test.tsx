// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RemoteWindowMorePanel } from './RemoteWindowMorePanel';
import type { RemoteWindowVideoQualitySettings } from '../../lib/remote-window-video-quality';

afterEach(cleanup);

const committed: RemoteWindowVideoQualitySettings = {
  preference: 'smooth',
  maxBitrateCapMbps: null,
  maxFrameRateFps: 30,
};

function renderPanel(overrides: Partial<Parameters<typeof RemoteWindowMorePanel>[0]> = {}) {
  const onQualityApply = vi.fn();
  const onDismiss = vi.fn();
  render(<RemoteWindowMorePanel
    fullscreen
    streamStatusText="串流：已连接"
    networkStatusText="网络：4g · RTT 20ms"
    developerDiagnostics={<div data-testid="diagnostics-slot" />}
    onToggleFullscreenDisplayMode={vi.fn()}
    onDismiss={onDismiss}
    qualitySettings={committed}
    onQualityApply={onQualityApply}
    {...overrides}
  />);
  return { onQualityApply, onDismiss };
}

describe('RemoteWindowMorePanel live quality apply', () => {
  it('applies quality preference, bitrate cap, and frame rate immediately on change', () => {
    const { onQualityApply } = renderPanel();

    fireEvent.change(screen.getByTestId('remote-window-video-preference-select'), { target: { value: 'quality' } });
    expect(onQualityApply).toHaveBeenLastCalledWith({
      preference: 'quality',
      maxBitrateCapMbps: null,
      maxFrameRateFps: 30,
    });

    fireEvent.change(screen.getByTestId('remote-window-bitrate-cap-input'), { target: { value: '12.5' } });
    expect(onQualityApply).toHaveBeenLastCalledWith({
      preference: 'quality',
      maxBitrateCapMbps: 12.5,
      maxFrameRateFps: 30,
    });

    fireEvent.change(screen.getByTestId('remote-window-max-frame-rate-select'), { target: { value: '60' } });
    expect(onQualityApply).toHaveBeenLastCalledWith({
      preference: 'quality',
      maxBitrateCapMbps: 12.5,
      maxFrameRateFps: 60,
    });
  });

  it('resets drafts to committed settings on Cancel', () => {
    const { onDismiss } = renderPanel();
    fireEvent.change(screen.getByTestId('remote-window-bitrate-cap-input'), { target: { value: '31' } });
    fireEvent.click(screen.getByTestId('remote-window-quality-cancel'));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect((screen.getByTestId('remote-window-bitrate-cap-input') as HTMLInputElement).value).toBe('');
  });

  it('disables Apply and surfaces a range hint for an out-of-range Mbps cap', () => {
    const { onQualityApply } = renderPanel();
    fireEvent.change(screen.getByTestId('remote-window-bitrate-cap-input'), { target: { value: '46' } });
    expect((screen.getByTestId('remote-window-quality-apply') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('请输入 0.5-45 Mbps')).toBeTruthy();

    fireEvent.click(screen.getByTestId('remote-window-quality-apply'));
    expect(onQualityApply).not.toHaveBeenCalled();
  });

  it('toggles game mode with 144 FPS adaptive ceiling preset and renders gamepad status', () => {
    const { onQualityApply } = renderPanel();
    expect(screen.getByTestId('remote-window-gamepad-status')).toBeTruthy();
    fireEvent.click(screen.getByTestId('remote-window-game-mode-toggle'));
    expect(onQualityApply).toHaveBeenLastCalledWith({
      preference: 'smooth',
      maxBitrateCapMbps: null,
      maxFrameRateFps: 144,
    });
  });

  it('keeps Apply disabled until a draft actually differs from committed settings', () => {
    renderPanel();
    expect((screen.getByTestId('remote-window-quality-apply') as HTMLButtonElement).disabled).toBe(true);
  });

  it('resyncs drafts when the committed settings change from outside', () => {
    const { rerender } = render(<RemoteWindowMorePanel
      fullscreen
      streamStatusText="串流：已连接"
      networkStatusText="网络：4g"
      developerDiagnostics={null}
      onToggleFullscreenDisplayMode={vi.fn()}
      qualitySettings={committed}
      onQualityApply={vi.fn()}
    />);
    fireEvent.change(screen.getByTestId('remote-window-bitrate-cap-input'), { target: { value: '8' } });
    rerender(<RemoteWindowMorePanel
      fullscreen
      streamStatusText="串流：已连接"
      networkStatusText="网络：4g"
      developerDiagnostics={null}
      onToggleFullscreenDisplayMode={vi.fn()}
      qualitySettings={{ preference: 'quality', maxBitrateCapMbps: 5, maxFrameRateFps: 15 }}
      onQualityApply={vi.fn()}
    />);
    expect((screen.getByTestId('remote-window-bitrate-cap-input') as HTMLInputElement).value).toBe('5');
    expect((screen.getByTestId('remote-window-video-preference-select') as HTMLSelectElement).value).toBe('quality');
  });

  it('keeps the orientation select available and the fullscreen display toggle hidden in floating mode', () => {
    renderPanel({ fullscreen: false });
    expect(screen.getByTestId('remote-window-display-orientation-select')).toBeTruthy();
    expect(screen.queryByTestId('remote-window-fullscreen-display-toggle')).toBeNull();
  });

  it('shows the dangerous remote-close entry only when the handler is wired', () => {
    const onRemoteClose = vi.fn();
    renderPanel({ onRemoteClose });
    expect(screen.getByText('此操作会关闭所选远端窗口')).toBeTruthy();
    fireEvent.click(screen.getByTestId('remote-window-remote-close'));
    expect(onRemoteClose).toHaveBeenCalledTimes(1);
  });

  it('shows browser UA control only for a browser target', () => {
    const onBrowserUserAgentChange = vi.fn();
    const view = render(<RemoteWindowMorePanel
      fullscreen
      streamStatusText="串流：已连接"
      networkStatusText="网络：4g"
      developerDiagnostics={null}
      onToggleFullscreenDisplayMode={vi.fn()}
      qualitySettings={committed}
      onQualityApply={vi.fn()}
      browserMode
      browserUserAgent="desktop"
      browserUserAgentStatus="idle"
      onBrowserUserAgentChange={onBrowserUserAgentChange}
    />);
    fireEvent.change(screen.getByTestId('remote-window-browser-user-agent-select'), { target: { value: 'mobile' } });
    expect(onBrowserUserAgentChange).toHaveBeenCalledWith('mobile');
    view.rerender(<RemoteWindowMorePanel
      fullscreen
      streamStatusText="串流：已连接"
      networkStatusText="网络：4g"
      developerDiagnostics={null}
      onToggleFullscreenDisplayMode={vi.fn()}
      qualitySettings={committed}
      onQualityApply={vi.fn()}
    />);
    expect(screen.queryByTestId('remote-window-browser-user-agent-select')).toBeNull();
  });

  it('filters categorized settings sections, defaults workspace mode to quick tab, and layers advanced controls in details', async () => {
    const onUseAuto = vi.fn();
    const onForceRelay = vi.fn();
    const onUseWebSocket = vi.fn();
    const onWorkspaceAction = vi.fn();
    const onNetworkHudOpenChange = vi.fn();
    const onDismiss = vi.fn();

    renderPanel({
      onDismiss,
      onNetworkHudOpenChange,
      networkRouteControls: {
        resolvedPath: 'lan',
        onUseAuto,
        onForceRelay,
        onUseWebSocket,
      },
      workspaceMenuActions: (
        <button type="button" onClick={onWorkspaceAction}>
          关闭当前面板
        </button>
      ),
    });

    // Workspace mode opens on curated high-frequency quick tab first.
    expect(screen.getByTestId('remote-window-section-quick')).toBeTruthy();
    expect(screen.queryByTestId('remote-window-section-performance')).toBeNull();
    expect(screen.getByTestId('remote-window-audio-enabled-toggle')).toBeTruthy();
    expect(screen.getByTestId('remote-window-game-mode-toggle')).toBeTruthy();

    // Clicking "查看全部设置" transitions to all categorized sections with inner <details>.
    fireEvent.click(screen.getByTestId('remote-window-quick-open-all'));
    expect(screen.queryByTestId('remote-window-section-quick')).toBeNull();
    expect(screen.getByTestId('remote-window-section-performance')).toBeTruthy();
    expect(screen.getByTestId('remote-window-section-network')).toBeTruthy();
    expect(screen.getByTestId('remote-window-section-input')).toBeTruthy();
    expect(screen.getByTestId('remote-window-section-display')).toBeTruthy();
    expect(screen.getByTestId('remote-window-section-system')).toBeTruthy();

    expect(screen.getByTestId('remote-window-advanced-performance').tagName).toBe('DETAILS');
    expect(screen.getByTestId('remote-window-advanced-network').tagName).toBe('DETAILS');
    expect(screen.getByTestId('remote-window-advanced-input').tagName).toBe('DETAILS');
    expect(screen.getByTestId('remote-window-advanced-display').tagName).toBe('DETAILS');
    expect(screen.getByTestId('remote-window-advanced-system').tagName).toBe('DETAILS');

    fireEvent.click(screen.getByTestId('remote-window-settings-tab-network'));
    expect(screen.queryByTestId('remote-window-section-performance')).toBeNull();
    expect(screen.queryByTestId('remote-window-network-hud-select')).toBeNull();
    expect(screen.getByTestId('remote-window-network-route-current').textContent).toContain('直连 (LAN)');
    fireEvent.click(screen.getByTestId('remote-window-more-open-network-hud'));
    expect(onNetworkHudOpenChange).toHaveBeenCalledWith(true);
    expect(onDismiss).toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('remote-window-route-relay'));
    fireEvent.click(screen.getByTestId('remote-window-route-auto'));
    fireEvent.click(screen.getByTestId('remote-window-route-ws'));
    expect(onForceRelay).toHaveBeenCalledTimes(1);
    expect(onUseAuto).toHaveBeenCalledTimes(1);
    expect(onUseWebSocket).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('remote-window-settings-tab-input'));
    expect(screen.getByTestId('remote-window-keyboard-mode-toggle')).toBeTruthy();
    expect(screen.getByTestId('remote-window-touch-gesture-guide').tagName).toBe('DETAILS');
    expect(screen.queryByTestId('remote-window-section-network')).toBeNull();

    fireEvent.click(screen.getByTestId('remote-window-settings-tab-display'));
    const audioToggle = screen.getByTestId('remote-window-audio-enabled-toggle');
    expect(audioToggle).toBeTruthy();
    const { readAutoRemoteAudioEnabled, writeAutoRemoteAudioEnabled } = await import('@zterm/shared');
    writeAutoRemoteAudioEnabled(true);
    fireEvent.click(audioToggle);
    expect(readAutoRemoteAudioEnabled()).toBe(false);
    writeAutoRemoteAudioEnabled(true);

    fireEvent.click(screen.getByTestId('remote-window-settings-tab-system'));
    fireEvent.click(screen.getByText('关闭当前面板'));
    expect(onWorkspaceAction).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('remote-window-settings-tab-all'));
    expect(screen.getByTestId('remote-window-section-performance')).toBeTruthy();
  });

  it('shows always-visible 基础配置 and 系统升级 buttons with a complete 4-sided border', () => {
    const onOpenAppSettings = vi.fn();
    const onDismiss = vi.fn();
    renderPanel({ onOpenAppSettings, onDismiss });

    const panel = screen.getByTestId('remote-window-stream-status-panel');
    expect(panel.style.border).toContain('1px solid');
    expect(panel.style.boxSizing).toBe('border-box');

    const entries = screen.getByTestId('remote-window-more-system-entries');
    expect(within(entries).getByTestId('remote-window-more-open-settings').textContent).toBe('基础配置');
    expect(within(entries).getByTestId('remote-window-more-open-upgrade').textContent).toBe('系统升级');

    fireEvent.click(within(entries).getByTestId('remote-window-more-open-settings'));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onOpenAppSettings).toHaveBeenCalledWith('all');

    fireEvent.click(within(entries).getByTestId('remote-window-more-open-upgrade'));
    expect(onDismiss).toHaveBeenCalledTimes(2);
    expect(onOpenAppSettings).toHaveBeenCalledWith('connection');
  });
});
