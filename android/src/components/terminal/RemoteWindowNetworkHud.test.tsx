// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RemoteWindowNetworkHud } from './RemoteWindowNetworkHud';

describe('RemoteWindowNetworkHud quick controls', () => {
  afterEach(() => cleanup());

  it('switches quality tier, preference, transport route, and opens full settings', () => {
    const onBitrateTierChange = vi.fn();
    const onPreferenceChange = vi.fn();
    const onUseAuto = vi.fn();
    const onForceRelay = vi.fn();
    const onUseWebSocket = vi.fn();
    const onOpenSettings = vi.fn();
    const onClose = vi.fn();

    render(
      <RemoteWindowNetworkHud
        transportLabel="直连 (LAN)"
        streamStatusText="已连接"
        sample={{ sampledAtMs: 1_000, receivedBitrateBps: 8_000_000, receivedPacketLossRatio: 0, framesPerSecond: 60, rttMs: 3 }}
        frameSize={{ width: 1920, height: 1080 }}
        targetBitrateBps={16_000_000}
        preference="quality"
        onPreferenceChange={onPreferenceChange}
        bitrateTier="ok"
        onBitrateTierChange={onBitrateTierChange}
        networkRouteControls={{
          resolvedPath: 'lan',
          onUseAuto,
          onForceRelay,
          onUseWebSocket,
        }}
        onOpenSettings={onOpenSettings}
        onClose={onClose}
      />,
    );

    const hud = screen.getByTestId('remote-window-network-hud');
    expect(hud.style.zIndex).toBe('142');
    expect(screen.getByTestId('remote-window-network-hud-tier-good').getAttribute('aria-pressed')).toBe('true');
    const advanced = screen.getByTestId('remote-window-network-hud-advanced') as HTMLDetailsElement;
    expect(advanced.tagName).toBe('DETAILS');
    expect(advanced.open).toBe(false);
    expect(advanced.contains(screen.getByTestId('remote-window-network-hud-control-path'))).toBe(true);
    expect(advanced.contains(screen.getByTestId('remote-window-network-hud-route-relay'))).toBe(true);

    fireEvent.click(screen.getByTestId('remote-window-network-hud-tier-ultra-good'));
    expect(onBitrateTierChange).toHaveBeenCalledWith('ultra-good');

    fireEvent.click(screen.getByTestId('remote-window-network-hud-pref-smooth'));
    expect(onPreferenceChange).toHaveBeenCalledWith('smooth');

    fireEvent.click(screen.getByTestId('remote-window-network-hud-route-relay'));
    expect(onForceRelay).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('remote-window-network-hud-route-ws'));
    expect(onUseWebSocket).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('remote-window-network-hud-route-auto'));
    expect(onUseAuto).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('remote-window-network-hud-open-settings'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it('displays control and video ICE paths accurately, highlights rtc-relay, and switches video route mode', () => {
    const onVideoRouteModeChange = vi.fn();

    render(
      <RemoteWindowNetworkHud
        transportLabel="WebRTC"
        streamStatusText="已连接"
        sample={{
          sampledAtMs: 2_000,
          receivedBitrateBps: 5_000_000,
          receivedPacketLossRatio: 0,
          framesPerSecond: 60,
          rttMs: 28,
          icePathKind: 'relay',
          localCandidateType: 'relay',
          remoteCandidateType: 'srflx',
        }}
        targetBitrateBps={10_000_000}
        networkRouteControls={{
          resolvedPath: 'rtc-relay',
          onUseAuto: vi.fn(),
          onForceRelay: vi.fn(),
          onUseWebSocket: vi.fn(),
        }}
        videoRouteMode="relay"
        onVideoRouteModeChange={onVideoRouteModeChange}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByTestId('remote-window-network-hud-control-path').textContent).toContain('WebRTC 中继');
    expect(screen.getByTestId('remote-window-network-hud-video-path').textContent).toContain('TURN 中继 (relay → srflx)');
    expect(screen.getByTestId('remote-window-network-hud-route-relay').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('remote-window-network-hud-route-auto').getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByTestId('remote-window-network-hud-video-route-relay').getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByTestId('remote-window-network-hud-video-route-auto'));
    expect(onVideoRouteModeChange).toHaveBeenCalledWith('auto');
  });

  it('reports rendered vs decoded FPS when MediaCodec drops frames', () => {
    const { rerender } = render(
      <RemoteWindowNetworkHud
        transportLabel="WebRTC"
        streamStatusText="已连接"
        sample={{ sampledAtMs: 1_000, receivedBitrateBps: 2_210_000, receivedPacketLossRatio: 0, framesPerSecond: 74, rttMs: 4 }}
        renderedFps={31}
        targetBitrateBps={null}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText(/渲染 31 FPS \(解码 74\)/)).toBeTruthy();

    rerender(
      <RemoteWindowNetworkHud
        transportLabel="WebRTC"
        streamStatusText="已连接"
        sample={{ sampledAtMs: 2_000, receivedBitrateBps: 2_210_000, receivedPacketLossRatio: 0, framesPerSecond: 60, rttMs: 4 }}
        renderedFps={58}
        targetBitrateBps={null}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText(/58 FPS/)).toBeTruthy();
    expect(screen.queryByText(/解码 60/)).toBeNull();
  });

  it('renders global network priority segmented switch with unambiguous active state', () => {
    const onSelectNetworkPriority = vi.fn();
    const { rerender } = render(
      <RemoteWindowNetworkHud
        transportLabel="WebRTC"
        streamStatusText="已连接"
        sample={null}
        targetBitrateBps={null}
        activeNetworkPriority="wan"
        onSelectNetworkPriority={onSelectNetworkPriority}
        onClose={vi.fn()}
      />,
    );

    const lanBtn = screen.getByTestId('remote-window-network-hud-priority-lan');
    const wanBtn = screen.getByTestId('remote-window-network-hud-priority-wan');
    expect(lanBtn.textContent).toBe('局域网优先');
    expect(wanBtn.textContent).toBe('广域网优先');
    expect(lanBtn.getAttribute('aria-pressed')).toBe('false');
    expect(wanBtn.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(lanBtn);
    expect(onSelectNetworkPriority).toHaveBeenCalledWith('lan');

    rerender(
      <RemoteWindowNetworkHud
        transportLabel="WebRTC"
        streamStatusText="已连接"
        sample={null}
        targetBitrateBps={null}
        activeNetworkPriority="lan"
        onSelectNetworkPriority={onSelectNetworkPriority}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByTestId('remote-window-network-hud-priority-lan').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('remote-window-network-hud-priority-wan').getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(screen.getByTestId('remote-window-network-hud-priority-wan'));
    expect(onSelectNetworkPriority).toHaveBeenCalledWith('wan');
  });

  it('renders stream isolation segmented switch in network menu and toggles only on inactive option click', () => {
    const onToggle = vi.fn();
    const { rerender } = render(
      <RemoteWindowNetworkHud
        transportLabel="WebRTC"
        streamStatusText="已连接"
        sample={null}
        targetBitrateBps={null}
        networkRouteControls={{
          streamIsolation: { isSolo: false, onToggle },
        }}
        onClose={vi.fn()}
      />,
    );

    const sharedBtn = screen.getByTestId('remote-window-network-hud-isolation-shared');
    const soloBtn = screen.getByTestId('remote-window-network-hud-isolation-solo');
    expect(sharedBtn.getAttribute('aria-pressed')).toBe('true');
    expect(soloBtn.getAttribute('aria-pressed')).toBe('false');

    // Clicking the already active option does not toggle.
    fireEvent.click(sharedBtn);
    expect(onToggle).not.toHaveBeenCalled();

    fireEvent.click(soloBtn);
    expect(onToggle).toHaveBeenCalledTimes(1);

    rerender(
      <RemoteWindowNetworkHud
        transportLabel="WebRTC"
        streamStatusText="已连接"
        sample={null}
        targetBitrateBps={null}
        networkRouteControls={{
          streamIsolation: { isSolo: true, onToggle },
        }}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByTestId('remote-window-network-hud-isolation-shared').getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByTestId('remote-window-network-hud-isolation-solo').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByTestId('remote-window-network-hud-isolation-shared'));
    expect(onToggle).toHaveBeenCalledTimes(2);
  });

  it('shows Tailscale, LAN, and public IPs both before connecting (compact) and after connecting', () => {
    const onOpenSettings = vi.fn();
    const endpoints = {
      online: true,
      connectionType: 'wifi',
      tailscaleIps: ['100.77.11.8'],
      lanIps: ['192.168.0.56'],
      publicIps: ['159.75.134.56'],
      probing: false,
      updatedAt: 1000,
    };
    const { rerender } = render(
      <RemoteWindowNetworkHud
        connected={false}
        localNetworkEndpoints={endpoints}
        transportLabel="网络状态"
        streamStatusText="未连接主机"
        sample={null}
        targetBitrateBps={null}
        onOpenSettings={onOpenSettings}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByTestId('remote-window-network-hud-connection-status').textContent).toContain('未连接主机');
    expect(screen.getByTestId('remote-window-network-hud-local-ips').textContent).toContain('Wi-Fi');
    expect(screen.getByTestId('remote-window-network-hud-ip-tailscale').textContent).toContain('100.77.11.8');
    expect(screen.getByTestId('remote-window-network-hud-ip-lan').textContent).toContain('192.168.0.56');
    expect(screen.getByTestId('remote-window-network-hud-ip-public').textContent).toContain('159.75.134.56');
    expect(screen.queryByTestId('remote-window-network-hud-advanced')).toBeNull();
    expect(screen.getByTestId('remote-window-network-hud').textContent).not.toContain('接收：--');

    fireEvent.click(screen.getByTestId('remote-window-network-hud-open-settings'));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);

    rerender(
      <RemoteWindowNetworkHud
        connected
        localNetworkEndpoints={endpoints}
        transportLabel="WebRTC"
        streamStatusText="已连接"
        sample={{ rttMs: 28, receivedBitrateBps: 2_500_000, framesPerSecond: 60, receivedPacketLossRatio: 0 } as never}
        targetBitrateBps={4_000_000}
        onOpenSettings={onOpenSettings}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByTestId('remote-window-network-hud-ip-tailscale').textContent).toContain('100.77.11.8');
    expect(screen.getByTestId('remote-window-network-hud-ip-lan').textContent).toContain('192.168.0.56');
    expect(screen.getByTestId('remote-window-network-hud-ip-public').textContent).toContain('159.75.134.56');
    expect(screen.getByTestId('remote-window-network-hud').textContent).toContain('2.50 Mbps');
    expect(screen.getByTestId('remote-window-network-hud-advanced')).toBeTruthy();
  });
});
